const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const passport = require('passport');
const db = require('../../database/db');
const { sendMagicLink, notifyFormSubmission } = require('../utils/mailer');
const { portalOAuthEnabled } = require('../utils/portal-oauth');
const { isDisposableEmail } = require('../lib/disposable-emails');
const {
  captureQrStash,
  restoreQrStash,
  consumeQrAndRedirect,
  findProductByQrToken,
  stashQrProduct,
  normalizeQrToken,
  addProductToCart,
} = require('../lib/portal-qr-cart');

const router = express.Router();

// ── Customer portal ─────────────────────────────────────────────
//
// Passwordless magic-link auth, completely separate from the admin's
// passport session: a signed-in customer is req.session.customerId and
// nothing else — no passport user is ever set here, and admin guards
// (ensureAuthenticated/ensureAdmin) never accept a customer session.

const PORTAL_BASE = (req) => {
  // Prefer the host the visitor is already on, so a magic link opened from
  // the Railway URL or a later .com subdomain lands on that same host.
  // Public-site signup posts to this app, so req.host is still the portal.
  if (req && typeof req.get === 'function' && req.get('host')) {
    return `${req.protocol}://${req.get('host')}`.replace(/\/$/, '');
  }
  return (process.env.PORTAL_URL || process.env.APP_ADMIN_URL || 'https://marketing-production-c961.up.railway.app').replace(/\/$/, '');
};
const TOKEN_TTL_MS = 15 * 60 * 1000;

const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');

const normalizeEmail = (raw) => {
  const email = String(raw || '').trim().toLowerCase();
  // Pragmatic shape check; real verification is the emailed link itself.
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 255 ? email : null;
};

// Find-or-create the account for an email. Used by login and by checkout
// flows (Stripe webhook / BCEL email capture) so a purchase creates the
// account automatically.
async function upsertCustomer(email, name) {
  const result = await db.query(
    `INSERT INTO customers (email, name)
     VALUES ($1, $2)
     ON CONFLICT (email) DO UPDATE
       SET name = COALESCE(customers.name, EXCLUDED.name), updated_at = CURRENT_TIMESTAMP
     RETURNING *`,
    [email, name || null]
  );
  return result.rows[0];
}

// Attach any orders placed with this email before the account existed.
async function linkOrdersByEmail(customerId, email) {
  await db.query(
    'UPDATE orders SET customer_id = $1 WHERE customer_id IS NULL AND LOWER(customer_email) = $2',
    [customerId, email]
  );
}

// Fresh session id on privilege change (session-fixation hygiene), and a
// 30-day cookie so customers stay signed in on each device they use.
// (The admin's own sessions keep the global 24h default — this override
// only applies to sessions minted here.)
// Pass { persist: false } for a browser-session cookie instead (e.g. a
// "remember me" checkbox left unticked); the default keeps the 30 days.
const CUSTOMER_SESSION_MS = 30 * 24 * 60 * 60 * 1000;
async function establishCustomerSession(req, customer, opts = {}) {
  const persist = opts.persist !== false;
  // Session regeneration wipes everything, including the locale a visitor
  // picked before signing in — capture it first, then restore/persist it.
  const preLoginLocale = req.session.locale;
  const pendingQr = captureQrStash(req.session);
  const pendingPlan = req.session.pendingPlan;
  const portalReturnTo = req.session.portalReturnTo;
  await new Promise((resolve, reject) => req.session.regenerate((err) => err ? reject(err) : resolve()));
  req.session.customerId = customer.id;
  req.session.customerEmail = customer.email;
  req.session.locale = customer.preferred_language || preLoginLocale || undefined;
  restoreQrStash(req.session, pendingQr);
  if (pendingPlan) req.session.pendingPlan = pendingPlan;
  if (portalReturnTo) req.session.portalReturnTo = portalReturnTo;
  req.session.cookie.maxAge = persist ? CUSTOMER_SESSION_MS : null;
  await db.query('UPDATE customers SET last_login_at = CURRENT_TIMESTAMP WHERE id = $1', [customer.id]);
  if (!customer.preferred_language && preLoginLocale) {
    // First sign-in with a pre-login language choice: make it the account
    // preference. Non-fatal — login must never fail over this.
    try {
      await db.query('UPDATE customers SET preferred_language = $1 WHERE id = $2', [preLoginLocale, customer.id]);
    } catch (e) {
      console.warn('Portal: failed to persist language preference:', e.message);
    }
  }
  await linkOrdersByEmail(customer.id, customer.email);
  // Persist before the caller redirects: express-session's end-of-response
  // auto-save is fire-and-forget, so without this the browser can follow
  // the redirect and hit requireCustomer before the store write lands —
  // bouncing a freshly signed-in customer back to the login page.
  await new Promise((resolve, reject) => req.session.save((err) => err ? reject(err) : resolve()));
}

// Mint a single-use magic-link token and email it. The one token path for
// self-serve login, admin invites and public portal signups alike.
async function issueLoginLink(customer, locale = 'en', addToken = null, req = null) {
  const token = crypto.randomBytes(32).toString('hex');
  await db.query(
    'INSERT INTO customer_login_tokens (customer_id, token_hash, expires_at) VALUES ($1, $2, $3)',
    [customer.id, hashToken(token), new Date(Date.now() + TOKEN_TTL_MS)]
  );
  let url = `${PORTAL_BASE(req)}/portal/auth?token=${token}`;
  const add = normalizeQrToken(addToken);
  if (add) url += `&add=${encodeURIComponent(add)}`;
  return sendMagicLink(customer.email, url, locale);
}

const requireCustomer = (req, res, next) => {
  if (req.session && req.session.customerId) return next();
  return res.redirect('/portal/login');
};

const PLAN_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function stashPendingPlan(req) {
  const raw = String((req.query && (req.query.plan || req.query.add)) || '').trim().toLowerCase()
    .replace(/\s+/g, '-');
  if (PLAN_SLUG_RE.test(raw) && raw.length <= 80) req.session.pendingPlan = raw;
}

async function consumePendingPlan(req) {
  const slug = req.session && req.session.pendingPlan;
  if (!slug || !req.session.customerId) return null;
  delete req.session.pendingPlan;
  const product = (await db.query(
    "SELECT id, slug FROM products WHERE status = 'active' AND (slug = $1 OR LOWER(name) = LOWER($2)) LIMIT 1",
    [slug, slug.replace(/-/g, ' ')]
  )).rows[0];
  if (!product) return null;
  await addProductToCart(db, req.session.customerId, product.id);
  return product;
}

function stashPortalReturn(req) {
  const raw = String((req.query && req.query.return) || '').trim();
  if (!raw || raw.length > 800) return;
  let parsed;
  try { parsed = new URL(raw); } catch (_) { return; }
  if (parsed.protocol !== 'https:') return;
  const host = parsed.hostname.toLowerCase();
  if (host !== 'wordsthatsells.com' && host !== 'www.wordsthatsells.com') return;
  req.session.portalReturnTo = parsed.origin + parsed.pathname + parsed.search;
}

function consumePortalReturn(req) {
  const back = req.session && req.session.portalReturnTo;
  if (typeof back !== 'string') return null;
  delete req.session.portalReturnTo;
  try {
    const parsed = new URL(back);
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol === 'https:' && (host === 'wordsthatsells.com' || host === 'www.wordsthatsells.com')) {
      return parsed.origin + parsed.pathname + parsed.search;
    }
  } catch (_) {}
  return null;
}

async function redirectAfterLogin(req, res) {
  const dest = await consumeQrAndRedirect(req, db);
  const added = await consumePendingPlan(req);
  if (added) return res.redirect('/portal/cart?added=1');
  const back = consumePortalReturn(req);
  if (back) return res.redirect(back);
  return res.redirect(dest);
}

// Scoped id checks — used by deliverable download and action-item mark-done.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ── Cart (plan §5 1.0–1.5) ─────────────────────────────────────
//
// Every portal render learns whether the cart is enabled and how many lines
// the signed-in customer has, so the nav can show the badge. Kill-switch:
// FEATURE_CART=0 hides the nav item and the /portal/cart routes redirect.
router.use(async (req, res, next) => {
  res.locals.featureCart = process.env.FEATURE_CART !== '0';
  res.locals.qrPendingName = (req.session && req.session.qrAddName) || null;
  res.locals.qrUnknown = req.query.qr === 'unknown';
  res.locals.cartCount = 0;
  if (res.locals.featureCart && req.session && req.session.customerId) {
    try {
      const c = await db.query(
        'SELECT COUNT(*)::int AS n FROM saved_services WHERE customer_id = $1',
        [req.session.customerId]
      );
      res.locals.cartCount = c.rows[0].n;
    } catch (e) { /* the badge is best-effort — never block a page on it */ }
  }
  next();
});
router.use('/cart', require('./portal-cart'));

// Tight limit on the endpoints that send email / mint sessions.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.PORTAL_RATE_LIMIT_MAX) || 8,
  standardHeaders: true,
  legacyHeaders: false,
  message: (req) => req.t('login.rateLimited')
});

// ── Login ───────────────────────────────────────────────────────

// Social buttons render only for providers whose portal strategy is
// registered (env credentials present) — never dead decoration.
const socialFlags = () => ({
  googleEnabled: portalOAuthEnabled('google'),
  facebookEnabled: portalOAuthEnabled('facebook'),
});

router.use((req, res, next) => {
  stashPendingPlan(req);
  stashPortalReturn(req);
  next();
});

router.get('/login', async (req, res) => {
  if (req.session.customerId) return redirectAfterLogin(req, res);
  // Bot timing base: humans read the form before submitting; the POST
  // treats a near-instant magic-link submit as automation.
  req.session.portalFormAt = Date.now();
  res.render('portal/login', { title: req.t('login.title'), sent: false, email: '', ...socialFlags() });
});

router.post('/login', loginLimiter, async (req, res) => {
  const email = normalizeEmail(req.body.email);
  const password = typeof req.body.password === 'string' ? req.body.password : '';

  // Password sign-in — only possible once the customer set a password in
  // their profile. A wrong/unset password never reveals which it was.
  if (password) {
    try {
      if (email) {
        const result = await db.query('SELECT * FROM customers WHERE email = $1', [email]);
        const customer = result.rows[0];
        if (customer && customer.status === 'active' && customer.password_hash &&
            await bcrypt.compare(password, customer.password_hash)) {
          await establishCustomerSession(req, customer);
          return redirectAfterLogin(req, res);
        }
      }
    } catch (e) {
      console.error('Portal password login error:', e);
    }
    return res.status(401).render('portal/login', {
      title: req.t('login.title'), sent: false, email: email || '',
      error: req.t('login.errorInvalidCreds'), ...socialFlags()
    });
  }

  // Magic-link flow. Always render the same "check your email" page — never
  // reveal whether an address exists (no account enumeration).
  if (!email) {
    return res.render('portal/login', { title: req.t('login.title'), sent: true, email: String(req.body.email || '').slice(0, 100) });
  }
  // Bot filters get the same neutral page — a filled honeypot, a submit
  // faster than any human reads a form, or a throwaway inbox creates no
  // account and sends no email, and the response never says so. This is
  // the account-creation path, so it carries the friction; password
  // sign-in above can't create anything.
  const tooFast = typeof req.session.portalFormAt === 'number' &&
    Date.now() - req.session.portalFormAt < 1500;
  if (req.body.website || tooFast || isDisposableEmail(email)) {
    return res.render('portal/login', { title: req.t('login.title'), sent: true, email });
  }
  try {
    const customer = await upsertCustomer(email, null);
    await issueLoginLink(customer, req.locale, req.session.qrAddToken, req);
  } catch (e) {
    console.error('Portal login error:', e);
    // Fall through to the neutral response.
  }
  res.render('portal/login', { title: req.t('login.title'), sent: true, email });
});

// ── Magic-link verification ─────────────────────────────────────

router.get('/auth', loginLimiter, async (req, res) => {
  const token = String(req.query.token || '');
  if (!/^[a-f0-9]{64}$/.test(token)) {
    return res.status(400).render('portal/login', { title: req.t('login.title'), sent: false, email: '', error: req.t('login.errorLinkInvalid') });
  }
  try {
    // Single-use: claim the token atomically so a link can never mint two sessions.
    const result = await db.query(
      `UPDATE customer_login_tokens
         SET used_at = CURRENT_TIMESTAMP
       WHERE token_hash = $1 AND used_at IS NULL AND expires_at > CURRENT_TIMESTAMP
       RETURNING customer_id`,
      [hashToken(token)]
    );
    if (result.rows.length === 0) {
      return res.status(400).render('portal/login', { title: req.t('login.title'), sent: false, email: '', error: req.t('login.errorLinkExpired') });
    }
    const customerId = result.rows[0].customer_id;
    const customer = (await db.query('SELECT * FROM customers WHERE id = $1', [customerId])).rows[0];
    if (!customer || customer.status !== 'active') {
      return res.status(403).render('portal/login', { title: req.t('login.title'), sent: false, email: '', error: req.t('login.errorInactive') });
    }

    await establishCustomerSession(req, customer);
    if (req.query.add) {
      const product = await findProductByQrToken(db, req.query.add);
      if (product) stashQrProduct(req, product);
    }
    return redirectAfterLogin(req, res);
  } catch (e) {
    console.error('Portal auth error:', e);
    res.status(500).render('portal/login', { title: req.t('login.title'), sent: false, email: '', error: req.t('login.errorGeneric') });
  }
});

// ── Social sign-in (optional, beside the magic link) ────────────
//
// { session:false } throughout: portal identity is req.session.customerId,
// never a passport user — a client can never surface inside the admin.
// The provider proves mailbox/account ownership (its own bot defenses
// included); account rules stay here: disposable domains are refused and
// deactivated customers stay out.

const PORTAL_OAUTH_PROVIDERS = ['google', 'facebook'];
const OAUTH_SCOPES = { google: ['profile', 'email'], facebook: ['email', 'public_profile'] };

router.get('/auth/:provider', loginLimiter, (req, res, next) => {
  const provider = req.params.provider;
  if (!PORTAL_OAUTH_PROVIDERS.includes(provider) || !portalOAuthEnabled(provider)) {
    return res.redirect('/portal/login');
  }
  passport.authenticate(`portal-${provider}`, { session: false, scope: OAUTH_SCOPES[provider] })(req, res, next);
});

router.get('/auth/:provider/callback', loginLimiter, (req, res, next) => {
  const provider = req.params.provider;
  if (!PORTAL_OAUTH_PROVIDERS.includes(provider) || !portalOAuthEnabled(provider)) {
    return res.redirect('/portal/login');
  }
  passport.authenticate(`portal-${provider}`, { session: false }, async (err, identity) => {
    const fail = (msg) => res.status(401).render('portal/login', {
      title: req.t('login.title'), sent: false, email: '', error: msg, ...socialFlags(),
    });
    if (err) {
      console.error(`Portal ${provider} OAuth error:`, err.message || err);
      return fail(req.t('login.errorSocial'));
    }
    if (!identity || !identity.email) return fail(req.t('login.errorSocialEmail'));
    if (isDisposableEmail(identity.email)) return fail(req.t('login.errorSocial'));
    try {
      const customer = await upsertCustomer(identity.email, identity.name);
      if (customer.status !== 'active') return fail(req.t('login.errorInactive'));
      await establishCustomerSession(req, customer);
      return redirectAfterLogin(req, res);
    } catch (e) {
      console.error(`Portal ${provider} sign-in failed:`, e);
      return fail(req.t('login.errorGeneric'));
    }
  })(req, res, next);
});

// ── Dashboard ───────────────────────────────────────────────────

router.get('/', requireCustomer, async (req, res) => {
  try {
    const [customer, orders, saved, files] = await Promise.all([
      db.query('SELECT * FROM customers WHERE id = $1', [req.session.customerId]),
      db.query(
        `SELECT o.*, p.name AS product_name, p.download_url, p.product_type
         FROM orders o LEFT JOIN products p ON o.product_id = p.id
         WHERE o.customer_id = $1
         ORDER BY o.created_at DESC
         LIMIT 100`,
        [req.session.customerId]
      ),
      db.query(
        `SELECT s.billing_period, p.name, p.slug, p.service_page
         FROM saved_services s JOIN products p ON p.id = s.product_id
         WHERE s.customer_id = $1
         ORDER BY s.created_at DESC`,
        [req.session.customerId]
      ).catch(() => ({ rows: [] })),
      db.query(
        `SELECT id, title, description, external_url, file_name, file_size, created_at,
                COUNT(*) OVER() AS total
         FROM deliverables
         WHERE customer_id = $1
         ORDER BY created_at DESC
         LIMIT 5`,
        [req.session.customerId]
      ).catch(() => ({ rows: [] }))
    ]);
    if (!customer.rows.length) {
      req.session.destroy(() => {});
      return res.redirect('/portal/login');
    }
    res.render('portal/orders', {
      title: req.t('dashboard.title'),
      customer: customer.rows[0],
      hasPassword: !!customer.rows[0].password_hash,
      orders: orders.rows,
      savedServices: saved.rows,
      recentFiles: files.rows,
      fileCount: files.rows.length ? parseInt(files.rows[0].total, 10) : 0,
      requestSent: !!(req.query && req.query.sent === '1')
    });
  } catch (e) {
    console.error('Portal orders error:', e);
    res.status(500).render('portal/error', { title: req.t('errors.serverErrorTitle'), message: req.t('dashboard.loadError'), code: 500 });
  }
});

// ── Quick requests ("Request new content" / "Ask a question") ───
//
// Lands in the same form_submissions inbox the public site's forms use,
// so requests show up in the admin's existing submissions screen —
// tagged with the customer so context is never lost.

router.post('/request', requireCustomer, async (req, res) => {
  const kind = req.body.kind === 'content' ? 'content' : (req.body.kind === 'question' ? 'question' : null);
  const message = String(req.body.message || '').trim().slice(0, 4000);
  if (!kind || !message) {
    return res.redirect('/portal/?sent=0');
  }
  try {
    const result = await db.query('SELECT * FROM customers WHERE id = $1', [req.session.customerId]);
    if (!result.rows.length) {
      req.session.destroy(() => {});
      return res.redirect('/portal/login');
    }
    const c = result.rows[0];
    await db.query(
      `INSERT INTO form_submissions (form_type, name, email, company, phone, message, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        'portal_request',
        c.name || c.email,
        c.email,
        c.company || null,
        c.phone || null,
        message,
        JSON.stringify({ kind, customer_id: c.id, source: 'portal' })
      ]
    );
    try {
      await notifyFormSubmission({
        form_type: 'portal_request',
        name: c.name || c.email,
        email: c.email,
        company: c.company || '',
        phone: c.phone || '',
        message,
        metadata: { kind, customer_id: c.id, source: 'portal' }
      });
    } catch (emailError) {
      console.error('Portal request notification email failed:', emailError);
    }
    res.redirect('/portal/?sent=1');
  } catch (e) {
    console.error('Portal request error:', e);
    res.redirect('/portal/?sent=0');
  }
});

// ── Billing ─────────────────────────────────────────────────────
//
// A money-focused view over the same orders data: what was paid, what's
// still awaiting a transfer, and which purchases are subscriptions.

router.get('/billing', requireCustomer, async (req, res) => {
  try {
    const orders = await db.query(
      `SELECT o.*, p.name AS product_name, p.pricing_type, p.monthly_price, p.yearly_price
       FROM orders o LEFT JOIN products p ON o.product_id = p.id
       WHERE o.customer_id = $1
       ORDER BY o.created_at DESC
       LIMIT 200`,
      [req.session.customerId]
    );
    const rows = orders.rows;
    const paid = rows.filter((o) => o.status === 'completed' && o.amount != null);
    const awaiting = rows.filter((o) => o.status === 'awaiting_payment');
    const totals = {};
    paid.forEach((o) => {
      const cur = o.currency || 'USD';
      totals[cur] = (totals[cur] || 0) + parseFloat(o.amount);
    });
    res.render('portal/billing', {
      title: req.t('billing.title'),
      orders: rows,
      totals,
      awaitingCount: awaiting.length,
      subscriptions: rows.filter((o) => o.pricing_type === 'subscription' && o.status === 'completed')
    });
  } catch (e) {
    console.error('Portal billing error:', e);
    res.status(500).render('portal/error', { title: req.t('errors.serverErrorTitle'), message: req.t('billing.loadError'), code: 500 });
  }
});

// ── Workspace (reports + action items + package scope) ──────────
// Thin WTS adaptation of NGO ops dashboard ideas (HITL reports, action
// items, program context) — not the full NGO product.

function inferScopeHints(productNames, t) {
  const joined = (productNames || []).join(' ').toLowerCase();
  const hints = [];
  if (/footprint|social foundation|social/.test(joined)) {
    hints.push(t('workspace.hintFootprint'));
  }
  if (/growth|seo|engine/.test(joined)) {
    hints.push(t('workspace.hintGrowth'));
  }
  if (/automation|crm|email/.test(joined)) {
    hints.push(t('workspace.hintAutomation'));
  }
  if (/landing|website|web|site|page/.test(joined)) {
    hints.push(t('workspace.hintWeb'));
  }
  return hints;
}

router.get('/services', requireCustomer, async (req, res) => {
  try {
    const products = (await db.query(
      `SELECT id, name, slug, description, price, currency, service_page, purchase_mode,
              pricing_type, product_type, monthly_price, yearly_price, price_unit, is_featured
         FROM products
        WHERE status = 'active'
        ORDER BY is_featured DESC, service_page ASC, name ASC`
    )).rows;
    const saved = (await db.query(
      'SELECT product_id FROM saved_services WHERE customer_id = $1',
      [req.session.customerId]
    )).rows;
    const inCart = new Set(saved.map((r) => String(r.product_id)));
    res.render('portal/services', {
      title: req.t('services.title'),
      products,
      inCart,
      added: req.query.added === '1',
    });
  } catch (e) {
    console.error('Portal services error:', e);
    res.status(500).render('portal/error', {
      title: req.t('errors.serverErrorTitle'),
      message: req.t('services.loadError'),
      code: 500,
    });
  }
});

router.post('/services/:productId/add', requireCustomer, async (req, res) => {
  try {
    if (!UUID_RE.test(req.params.productId)) return res.redirect('/portal/services');
    const product = (await db.query(
      "SELECT id FROM products WHERE id = $1 AND status = 'active'",
      [req.params.productId]
    )).rows[0];
    if (!product) return res.redirect('/portal/services');
    await addProductToCart(db, req.session.customerId, product.id);
    res.redirect('/portal/cart?added=1');
  } catch (e) {
    console.error('Portal services add error:', e);
    res.redirect('/portal/services');
  }
});

router.get('/brief', requireCustomer, async (req, res) => {
  try {
    const customer = (await db.query(
      'SELECT name, email, company FROM customers WHERE id = $1',
      [req.session.customerId]
    )).rows[0];
    const orders = (await db.query(
      `SELECT o.id, o.created_at, p.name AS product_name
         FROM orders o LEFT JOIN products p ON p.id = o.product_id
        WHERE o.customer_id = $1
        ORDER BY o.created_at DESC
        LIMIT 12`,
      [req.session.customerId]
    )).rows;
    res.render('portal/brief', {
      title: req.t('brief.title'),
      customer: customer || {},
      orders,
      sent: req.query.sent === '1',
      error: null,
    });
  } catch (e) {
    console.error('Portal brief error:', e);
    res.redirect('/portal/workspace');
  }
});

router.post('/brief', requireCustomer, async (req, res) => {
  try {
    const customer = (await db.query(
      'SELECT name, email, company FROM customers WHERE id = $1',
      [req.session.customerId]
    )).rows[0];
    const message = String(req.body.message || '').trim().slice(0, 4000);
    if (!customer || message.length < 8) {
      return res.status(400).render('portal/brief', {
        title: req.t('brief.title'),
        customer: customer || {},
        orders: [],
        sent: false,
        error: req.t('brief.needMessage'),
      });
    }
    await db.query(
      `INSERT INTO form_submissions (form_type, name, email, company, message, metadata)
       VALUES ('portal_brief', $1, $2, $3, $4, $5)`,
      [
        customer.name || customer.email,
        customer.email,
        customer.company || null,
        message,
        JSON.stringify({
          customer_id: req.session.customerId,
          order_ref: String(req.body.order_ref || '').slice(0, 80),
          source: 'portal_brief',
        }),
      ]
    );
    try {
      await notifyFormSubmission({
        form_type: 'portal_brief',
        name: customer.name || customer.email,
        email: customer.email,
        company: customer.company || '',
        message,
        metadata: {
          customer_id: req.session.customerId,
          order_ref: String(req.body.order_ref || '').slice(0, 80),
          source: 'portal_brief',
        }
      });
    } catch (emailError) {
      console.error('Portal brief notification email failed:', emailError);
    }
    res.redirect('/portal/brief?sent=1');
  } catch (e) {
    console.error('Portal brief submit error:', e);
    res.redirect('/portal/brief');
  }
});

router.get('/workspace', requireCustomer, async (req, res) => {
  try {
    const cid = req.session.customerId;
    const [reports, actions, saved, orders] = await Promise.all([
      db.query(
        `SELECT id, title, description, external_url, file_name, file_size, created_at, category
         FROM deliverables
         WHERE customer_id = $1
           AND (
             LOWER(COALESCE(category, 'file')) = 'report'
             OR title ILIKE '%report%'
             OR title ILIKE '%monthly%'
             OR title ILIKE '%performance%'
           )
         ORDER BY created_at DESC
         LIMIT 50`,
        [cid]
      ).catch(() => ({ rows: [] })),
      db.query(
        `SELECT id, title, notes, status, due_date, created_at, completed_at
         FROM client_action_items
         WHERE customer_id = $1
         ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, created_at DESC
         LIMIT 50`,
        [cid]
      ).catch(() => ({ rows: [] })),
      db.query(
        `SELECT p.name FROM saved_services s JOIN products p ON p.id = s.product_id
         WHERE s.customer_id = $1`,
        [cid]
      ).catch(() => ({ rows: [] })),
      db.query(
        `SELECT p.name AS product_name FROM orders o
         LEFT JOIN products p ON o.product_id = p.id
         WHERE o.customer_id = $1 AND o.status = 'completed'
         ORDER BY o.created_at DESC LIMIT 20`,
        [cid]
      ).catch(() => ({ rows: [] }))
    ]);
    const names = [
      ...saved.rows.map((r) => r.name),
      ...orders.rows.map((r) => r.product_name)
    ].filter(Boolean);
    res.render('portal/workspace', {
      title: req.t('workspace.title'),
      reports: reports.rows,
      actions: actions.rows,
      scopeHints: inferScopeHints(names, (key) => req.t(key)),
      markedDone: !!(req.query && req.query.done === '1')
    });
  } catch (e) {
    console.error('Portal workspace error:', e);
    res.status(500).render('portal/error', {
      title: req.t('errors.serverErrorTitle'),
      message: req.t('workspace.loadError'),
      code: 500
    });
  }
});

router.post('/workspace/actions/:id/done', requireCustomer, async (req, res) => {
  try {
    if (!UUID_RE.test(req.params.id)) {
      return res.redirect('/portal/workspace');
    }
    await db.query(
      `UPDATE client_action_items
         SET status = 'done', completed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND customer_id = $2 AND status = 'open'`,
      [req.params.id, req.session.customerId]
    );
    res.redirect('/portal/workspace?done=1');
  } catch (e) {
    console.error('Portal action done error:', e);
    res.redirect('/portal/workspace');
  }
});

// ── Files & deliverables ────────────────────────────────────────

router.get('/files', requireCustomer, async (req, res) => {
  try {
    const files = await db.query(
      `SELECT id, title, description, external_url, file_name, file_mime, file_size, created_at,
              COALESCE(category, 'file') AS category
       FROM deliverables
       WHERE customer_id = $1
       ORDER BY created_at DESC`,
      [req.session.customerId]
    );
    res.render('portal/files', {
      title: req.t('files.title'),
      files: files.rows
    });
  } catch (e) {
    console.error('Portal files error:', e);
    res.status(500).render('portal/error', { title: req.t('errors.serverErrorTitle'), message: req.t('files.loadError'), code: 500 });
  }
});

// Scoped to the signed-in customer — an id belonging to someone else 404s,
// so deliverable ids can never be enumerated across accounts.
router.get('/files/:id/download', requireCustomer, async (req, res) => {
  try {
    if (!UUID_RE.test(req.params.id)) {
      return res.status(404).render('portal/error', { title: req.t('errors.notFoundTitle'), message: req.t('files.notFound'), code: 404 });
    }
    const result = await db.query(
      'SELECT * FROM deliverables WHERE id = $1 AND customer_id = $2',
      [req.params.id, req.session.customerId]
    );
    const file = result.rows[0];
    if (!file) return res.status(404).render('portal/error', { title: req.t('errors.notFoundTitle'), message: req.t('files.notFound'), code: 404 });

    if (file.external_url) {
      try {
        const url = new URL(file.external_url);
        if (url.protocol === 'http:' || url.protocol === 'https:') return res.redirect(file.external_url);
      } catch (_) { /* fall through to 404 */ }
      return res.status(404).render('portal/error', { title: req.t('errors.notFoundTitle'), message: req.t('files.linkInvalid'), code: 404 });
    }

    if (!file.file_data) return res.status(404).render('portal/error', { title: req.t('errors.notFoundTitle'), message: req.t('files.noContent'), code: 404 });
    const safeName = String(file.file_name || 'download').replace(/[^\w.\- ]+/g, '_');
    res.set({
      'Content-Type': file.file_mime || 'application/octet-stream',
      'Content-Length': file.file_data.length,
      'Content-Disposition': `attachment; filename="${safeName}"`
    });
    res.send(file.file_data);
  } catch (e) {
    console.error('Portal file download error:', e);
    res.status(500).render('portal/error', { title: req.t('errors.serverErrorTitle'), message: req.t('files.downloadError'), code: 500 });
  }
});

// ── Profile ─────────────────────────────────────────────────────

router.get('/profile', requireCustomer, async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM customers WHERE id = $1', [req.session.customerId]);
    if (!result.rows.length) {
      req.session.destroy(() => {});
      return res.redirect('/portal/login');
    }
    res.render('portal/profile', {
      title: req.t('profile.title'),
      customer: result.rows[0],
      saved: false
    });
  } catch (e) {
    console.error('Portal profile error:', e);
    res.status(500).render('portal/error', { title: req.t('errors.serverErrorTitle'), message: req.t('profile.loadError'), code: 500 });
  }
});

router.post('/profile', requireCustomer, async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM customers WHERE id = $1', [req.session.customerId]);
    if (!result.rows.length) {
      req.session.destroy(() => {});
      return res.redirect('/portal/login');
    }
    const customer = result.rows[0];
    const clean = (v, max) => {
      const s = String(v || '').trim().slice(0, max);
      return s || null;
    };
    const name = clean(req.body.name, 255);
    const company = clean(req.body.company, 255);
    const phone = clean(req.body.phone, 50);

    // Language preference: only the two supported values are accepted;
    // anything else (or no select at all) leaves the stored preference alone.
    const language = (req.body.language === 'en' || req.body.language === 'th') ? req.body.language : null;

    // Optional password change: both fields must match, minimum 8 chars.
    // Leaving them blank keeps the current setting (including "no password").
    const newPassword = typeof req.body.new_password === 'string' ? req.body.new_password : '';
    const confirm = typeof req.body.confirm_password === 'string' ? req.body.confirm_password : '';
    let passwordHash;
    if (newPassword || confirm) {
      if (newPassword.length < 8) {
        return res.status(400).render('portal/profile', {
          title: req.t('profile.title'), customer: { ...customer, name, company, phone },
          saved: false, error: req.t('profile.passwordTooShort')
        });
      }
      if (newPassword !== confirm) {
        return res.status(400).render('portal/profile', {
          title: req.t('profile.title'), customer: { ...customer, name, company, phone },
          saved: false, error: req.t('profile.passwordMismatch')
        });
      }
      passwordHash = await bcrypt.hash(newPassword, 10);
    }

    const updated = await db.query(
      `UPDATE customers SET
         name = $1, company = $2, phone = $3,
         password_hash = COALESCE($4, password_hash),
         preferred_language = COALESCE($5, preferred_language),
         updated_at = CURRENT_TIMESTAMP
       WHERE id = $6
       RETURNING *`,
      [name, company, phone, passwordHash || null, language, customer.id]
    );
    if (language) req.session.locale = language;
    res.render('portal/profile', {
      title: req.t('profile.title'),
      customer: updated.rows[0],
      saved: true,
      passwordChanged: !!passwordHash
    });
  } catch (e) {
    console.error('Portal profile update error:', e);
    res.status(500).render('portal/error', { title: req.t('errors.serverErrorTitle'), message: req.t('profile.saveError'), code: 500 });
  }
});

// ── AI Marketing Strategist chat ────────────────────────────────
//
// Two interchangeable backends behind the same UI and history handling:
//  - legacy (default): the Anthropic strategist in src/utils/strategist.js
//  - odysseus: the self-hosted Help AI via src/lib/help-ai.js, selected
//    with HELP_AI_ENABLED=1 + HELP_AI_MODE=odysseus. Same customer-scoped
//    context, same "no actions, ask the team" rules — see
//    docs/ODYSSEUS-INTEGRATION.md in the repo root.
// Either way the backend can be down; the page renders and the POST
// answers a localized error instead of taking the portal with it.

const chatLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.PORTAL_CHAT_RATE_LIMIT_MAX) || 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: (req) => ({ error: req.t('chat.rateLimited') })
});

router.get('/chat', requireCustomer, (req, res) => {
  const strategist = require('../utils/strategist');
  const helpAi = require('../lib/help-ai');
  res.render('portal/chat', {
    title: req.t('chat.title'),
    enabled: helpAi.portalUsesOdysseus() || strategist.isConfigured(),
    history: (req.session.chatHistory || []).slice(-12)
  });
});

router.post('/chat', requireCustomer, chatLimiter, async (req, res) => {
  const strategist = require('../utils/strategist');
  const helpAi = require('../lib/help-ai');
  const useOdysseus = helpAi.portalUsesOdysseus();
  if (!useOdysseus && !strategist.isConfigured()) {
    return res.status(503).json({ error: req.t('chat.unavailable') });
  }
  const message = String(req.body.message || '').trim().slice(0, 2000);
  if (!message) return res.status(400).json({ error: req.t('chat.emptyMessage') });
  try {
    if (!Array.isArray(req.session.chatHistory)) req.session.chatHistory = [];
    // The strategist returns { text, suggestions } (catalog products for the
    // chat's add-to-cart cards); the odysseus backend stays text-only.
    const result = useOdysseus
      ? {
          text: await helpAi.portalReply({
            sessionID: req.sessionID,
            customerId: req.session.customerId,
            history: req.session.chatHistory,
            message
          }),
          suggestions: []
        }
      : await strategist.chatReply(req.session.customerId, req.session.chatHistory, message);
    req.session.chatHistory = req.session.chatHistory
      .concat([{ role: 'user', content: message }, { role: 'assistant', content: result.text }])
      .slice(-12);
    // Commit the history before replying: end-of-response auto-save is
    // fire-and-forget, and a quick next message must see this turn (the
    // odysseus backend replays session history after a backend restart).
    await new Promise((resolve) => req.session.save(resolve));
    res.json({ reply: result.text, suggestions: result.suggestions });
  } catch (e) {
    console.error('Portal chat error:', e.status || '', e.message);
    res.status(502).json({ error: req.t('chat.upstreamError') });
  }
});

// ── Partner programs (affiliate / dropship / white label) ───────
//
// Enrollment is self-serve but capability is not: applications land in
// 'pending' and a human approves them in the admin (/partners). Account
// creation stays cheap; anything that can earn money is gated on a person
// saying yes — that, not a CAPTCHA, is the real bot barrier.

const PARTNER_PROGRAMS = ['affiliate', 'dropship', 'white_label'];

router.get('/programs', requireCustomer, async (req, res) => {
  try {
    const rows = (await db.query(
      `SELECT program, status, note, admin_note, updated_at
       FROM partner_enrollments WHERE customer_id = $1`,
      [req.session.customerId]
    )).rows;
    res.render('portal/programs', {
      title: req.t('programs.title'),
      programs: PARTNER_PROGRAMS,
      byProgram: Object.fromEntries(rows.map((r) => [r.program, r])),
    });
  } catch (e) {
    console.error('Portal programs error:', e);
    res.status(500).render('portal/error', { title: req.t('errors.title'), message: req.t('errors.generic') });
  }
});

router.post('/programs/enroll', requireCustomer, async (req, res) => {
  const program = String(req.body.program || '');
  if (!PARTNER_PROGRAMS.includes(program)) return res.redirect('/portal/programs');
  const note = String(req.body.note || '').trim().slice(0, 1000) || null;
  try {
    // First application creates 'pending'; re-applying after a rejection
    // reopens it; active/suspended/pending states never self-serve flip.
    await db.query(
      `INSERT INTO partner_enrollments (customer_id, program, note)
       VALUES ($1, $2, $3)
       ON CONFLICT (customer_id, program) DO UPDATE
         SET note = COALESCE(EXCLUDED.note, partner_enrollments.note),
             status = CASE WHEN partner_enrollments.status = 'rejected' THEN 'pending'
                           ELSE partner_enrollments.status END,
             updated_at = CURRENT_TIMESTAMP`,
      [req.session.customerId, program, note]
    );
    try {
      const core = require('../lib/translation-core');
      await core.notifySuperAdmins(
        'Partner application',
        `${req.session.customerEmail} applied to the ${program.replace('_', ' ')} program.`,
        '/partners'
      );
    } catch (e) {
      console.warn('Partner application notification failed:', e.message);
    }
  } catch (e) {
    console.error('Partner enrollment failed:', e);
  }
  res.redirect('/portal/programs');
});

router.post('/logout', requireCustomer, (req, res) => {
  req.session.destroy(() => res.redirect('/portal/login'));
});

module.exports = router;
module.exports.upsertCustomer = upsertCustomer;
module.exports.linkOrdersByEmail = linkOrdersByEmail;
module.exports.issueLoginLink = issueLoginLink;
module.exports.establishCustomerSession = establishCustomerSession;
