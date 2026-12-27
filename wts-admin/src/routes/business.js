const express = require('express');
const { ensureAuthenticated } = require('../middleware/auth');
const db = require('../../database/db');
const rateLimit = require('express-rate-limit');
const taxonomy = require('../config/product-taxonomy');
const slugify = require('../utils/slugify');
const { parseProductListings, parseSeedProducts } = require('../utils/product-import-parser');
const { insertSeedProduct } = require('../utils/product-seeder');
const { normalizeTiers, normalizePriceOptions } = require('../utils/pricing');
const { upsertCustomer, linkOrdersByEmail, issueLoginLink } = require('./portal');
const { sendEmail } = require('../utils/mailer');
const { translate } = require('../lib/i18n');
const billingDocuments = require('../lib/billing-documents');
const finance = require('../lib/finance');
const { formatMoney } = require('../lib/format');
const multer = require('multer');
const escapeHtml = require('escape-html');

const router = express.Router();

const businessLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // limit each IP to 100 requests per windowMs
});

router.use(ensureAuthenticated);
router.use(businessLimiter);

// ==================== AFFILIATE SOLUTIONS ====================

router.get('/affiliates', async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM affiliate_solutions ORDER BY name ASC');
    res.render('business/affiliates/list', {
      title: 'Affiliate Solutions - WTS Admin',
      affiliates: result.rows,
      currentPage: 'affiliates'
    });
  } catch (error) {
    res.render('business/affiliates/list', {
      title: 'Affiliate Solutions - WTS Admin',
      affiliates: [],
      currentPage: 'affiliates',
      error: 'Failed to load affiliate solutions'
    });
  }
});

router.get('/affiliates/new', (req, res) => {
  res.render('business/affiliates/form', {
    title: 'New Affiliate Solution - WTS Admin',
    affiliate: null,
    currentPage: 'affiliates'
  });
});

router.post('/affiliates', async (req, res) => {
  try {
    const { name, description, commission_rate, cookie_duration, payout_threshold, affiliate_url, category, status } = req.body;

    await db.query(
      'INSERT INTO affiliate_solutions (name, description, commission_rate, cookie_duration, payout_threshold, affiliate_url, category, status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [name, description, commission_rate, cookie_duration, payout_threshold || null, affiliate_url, category, status || 'active']
    );
    req.session.successMessage = 'Affiliate solution created successfully';
    res.redirect('/business/affiliates');
  } catch (error) {
    console.error('Create affiliate error:', error);
    res.render('business/affiliates/form', {
      title: 'New Affiliate Solution - WTS Admin',
      affiliate: req.body,
      currentPage: 'affiliates',
      error: 'Failed to create affiliate solution'
    });
  }
});

router.get('/affiliates/:id/edit', async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM affiliate_solutions WHERE id = $1', [req.params.id]);
    if (result.rows.length === 0) {
      return res.redirect('/business/affiliates');
    }
    res.render('business/affiliates/form', {
      title: 'Edit Affiliate Solution - WTS Admin',
      affiliate: result.rows[0],
      currentPage: 'affiliates'
    });
  } catch (error) {
    res.redirect('/business/affiliates');
  }
});

router.post('/affiliates/:id', async (req, res) => {
  try {
    const { name, description, commission_rate, cookie_duration, payout_threshold, affiliate_url, category, status } = req.body;

    await db.query(
      'UPDATE affiliate_solutions SET name = $1, description = $2, commission_rate = $3, cookie_duration = $4, payout_threshold = $5, affiliate_url = $6, category = $7, status = $8, updated_at = CURRENT_TIMESTAMP WHERE id = $9',
      [name, description, commission_rate, cookie_duration, payout_threshold || null, affiliate_url, category, status, req.params.id]
    );
    req.session.successMessage = 'Affiliate solution updated successfully';
    res.redirect('/business/affiliates');
  } catch (error) {
    req.session.errorMessage = 'Failed to update affiliate solution';
    res.redirect(`/business/affiliates/${req.params.id}/edit`);
  }
});

router.post('/affiliates/:id/delete', async (req, res) => {
  try {
    await db.query('DELETE FROM affiliate_solutions WHERE id = $1', [req.params.id]);
    req.session.successMessage = 'Affiliate solution deleted successfully';
  } catch (error) {
    req.session.errorMessage = 'Failed to delete affiliate solution';
  }
  res.redirect('/business/affiliates');
});

// ==================== AGENCIES ====================

router.get('/agencies', async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM agencies ORDER BY name ASC');
    res.render('business/agencies/list', {
      title: 'Agency Management - WTS Admin',
      agencies: result.rows,
      currentPage: 'agencies'
    });
  } catch (error) {
    res.render('business/agencies/list', {
      title: 'Agency Management - WTS Admin',
      agencies: [],
      currentPage: 'agencies',
      error: 'Failed to load agencies'
    });
  }
});

router.get('/agencies/new', (req, res) => {
  res.render('business/agencies/form', {
    title: 'New Agency - WTS Admin',
    agency: null,
    currentPage: 'agencies'
  });
});

router.post('/agencies', async (req, res) => {
  try {
    const { name, description, services, contact_email, contact_phone, website_url, logo_url, location, status } = req.body;
    const servicesArray = services ? services.split('\n').map(s => s.trim()).filter(s => s) : [];

    await db.query(
      'INSERT INTO agencies (name, description, services, contact_email, contact_phone, website_url, logo_url, location, status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [name, description, servicesArray, contact_email, contact_phone, website_url, logo_url, location, status || 'active']
    );
    req.session.successMessage = 'Agency created successfully';
    res.redirect('/business/agencies');
  } catch (error) {
    console.error('Create agency error:', error);
    res.render('business/agencies/form', {
      title: 'New Agency - WTS Admin',
      agency: req.body,
      currentPage: 'agencies',
      error: 'Failed to create agency'
    });
  }
});

router.get('/agencies/:id/edit', async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM agencies WHERE id = $1', [req.params.id]);
    if (result.rows.length === 0) {
      return res.redirect('/business/agencies');
    }
    res.render('business/agencies/form', {
      title: 'Edit Agency - WTS Admin',
      agency: result.rows[0],
      currentPage: 'agencies'
    });
  } catch (error) {
    res.redirect('/business/agencies');
  }
});

router.post('/agencies/:id', async (req, res) => {
  try {
    const { name, description, services, contact_email, contact_phone, website_url, logo_url, location, status } = req.body;
    const servicesArray = services ? services.split('\n').map(s => s.trim()).filter(s => s) : [];

    await db.query(
      'UPDATE agencies SET name = $1, description = $2, services = $3, contact_email = $4, contact_phone = $5, website_url = $6, logo_url = $7, location = $8, status = $9, updated_at = CURRENT_TIMESTAMP WHERE id = $10',
      [name, description, servicesArray, contact_email, contact_phone, website_url, logo_url, location, status, req.params.id]
    );
    req.session.successMessage = 'Agency updated successfully';
    res.redirect('/business/agencies');
  } catch (error) {
    req.session.errorMessage = 'Failed to update agency';
    res.redirect(`/business/agencies/${req.params.id}/edit`);
  }
});

router.post('/agencies/:id/delete', async (req, res) => {
  try {
    await db.query('DELETE FROM agencies WHERE id = $1', [req.params.id]);
    req.session.successMessage = 'Agency deleted successfully';
  } catch (error) {
    req.session.errorMessage = 'Failed to delete agency';
  }
  res.redirect('/business/agencies');
});


// ==================== PRODUCTS ====================

// Normalize flexible-pricing form fields into clean DB values.
// Subscription products must keep at least one billing period; otherwise we
// fall back to one-time pricing so the product still has a usable price.
function normalizePricing(body) {
  const toNum = (v) => {
    if (v === undefined || v === null || v === '') return null;
    const n = parseFloat(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const toInt = (v) => {
    if (v === undefined || v === null || v === '') return null;
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null;
  };

  let pricingType = 'one_time';
  if (body.pricing_type === 'subscription') pricingType = 'subscription';
  else if (body.pricing_type === 'tiered') pricingType = 'tiered';
  else if (body.pricing_type === 'options') pricingType = 'options';
  const monthly = toNum(body.monthly_price);
  const yearly = toNum(body.yearly_price);

  // Volume-discount tiers come from parallel form arrays tier_min_qty[] /
  // tier_unit_price[]. A tiered product with no valid tiers falls back to
  // one-time so it can never end up unsellable/blank.
  let quantityTiers = [];
  if (pricingType === 'tiered') {
    const mins = Array.isArray(body.tier_min_qty) ? body.tier_min_qty : (body.tier_min_qty != null ? [body.tier_min_qty] : []);
    const prices = Array.isArray(body.tier_unit_price) ? body.tier_unit_price : (body.tier_unit_price != null ? [body.tier_unit_price] : []);
    quantityTiers = normalizeTiers(mins.map((m, i) => ({ min_qty: m, unit_price: prices[i] })));
    if (quantityTiers.length === 0) pricingType = 'one_time';
  }

  // Named options (one product, multiple price points / SKUs)
  let priceOptions = [];
  if (pricingType === 'options') {
    if (body.price_options_json && String(body.price_options_json).trim()) {
      priceOptions = normalizePriceOptions(body.price_options_json);
    } else {
      const keys = Array.isArray(body.opt_key) ? body.opt_key : (body.opt_key != null ? [body.opt_key] : []);
      const labels = Array.isArray(body.opt_label) ? body.opt_label : (body.opt_label != null ? [body.opt_label] : []);
      const prices = Array.isArray(body.opt_price) ? body.opt_price : (body.opt_price != null ? [body.opt_price] : []);
      const skus = Array.isArray(body.opt_sku) ? body.opt_sku : (body.opt_sku != null ? [body.opt_sku] : []);
      const strategies = Array.isArray(body.opt_strategy) ? body.opt_strategy : (body.opt_strategy != null ? [body.opt_strategy] : []);
      const stripePrices = Array.isArray(body.opt_stripe_price_id)
        ? body.opt_stripe_price_id
        : (body.opt_stripe_price_id != null ? [body.opt_stripe_price_id] : []);
      priceOptions = normalizePriceOptions(
        keys.map((k, i) => ({
          key: k,
          label: labels[i],
          price: prices[i],
          sku: skus[i],
          strategy: strategies[i],
          stripe_price_id: stripePrices[i],
        }))
      );
    }
    if (priceOptions.length === 0) pricingType = 'one_time';
  }

  // A subscription with no monthly or yearly price isn't sellable — treat as one-time.
  if (pricingType === 'subscription' && monthly === null && yearly === null) {
    pricingType = 'one_time';
  }

  let defaultBilling = body.default_billing === 'yearly' ? 'yearly' : 'monthly';
  // Keep the default billing on a period that actually has a price.
  if (pricingType === 'subscription') {
    if (defaultBilling === 'monthly' && monthly === null) defaultBilling = 'yearly';
    if (defaultBilling === 'yearly' && yearly === null) defaultBilling = 'monthly';
  }

  // Checkbox: present (or "true") => allow toggling between monthly/yearly.
  const allowToggle = body.allow_billing_toggle === undefined
    ? true
    : (Array.isArray(body.allow_billing_toggle)
        ? body.allow_billing_toggle.includes('true')
        : (body.allow_billing_toggle === 'true' || body.allow_billing_toggle === 'on'));

  // LAK has no decimals; accept whole kip only.
  const toKip = (v) => {
    if (v === undefined || v === null || v === '') return null;
    const n = Math.round(parseFloat(v));
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  // Only a real http(s) URL may be stored for the QR image — it is rendered
  // into an <img src> in the admin and on the public site.
  const toHttpUrl = (v) => {
    if (!v || !String(v).trim()) return null;
    try {
      const u = new URL(String(v).trim());
      if (u.protocol === 'https:' || u.protocol === 'http:') return u.href;
    } catch (e) { /* not a URL */ }
    return null;
  };

  // Assemble the BCEL QR price points (see return value below).
  const toArr = (v) => Array.isArray(v) ? v : (v !== undefined && v !== null ? [v] : []);
  const bcelLabels = toArr(body.bcel_label);
  const bcelLaks = toArr(body.bcel_lak);
  const bcelOptions = toArr(body.bcel_qr)
    .map((qr, i) => ({
      label: (bcelLabels[i] || '').toString().trim().slice(0, 80),
      lak: toKip(bcelLaks[i]),
      qr_url: toHttpUrl(qr)
    }))
    .filter((o) => o.qr_url);

  // Optional one-time setup fee charged with the first subscription payment
  // (e.g. custom design). Only meaningful on subscriptions; the label is only
  // kept when there's a fee to label.
  const setupFee = pricingType === 'subscription' ? toNum(body.setup_fee) : null;
  const setupFeeLabel = (setupFee !== null && body.setup_fee_label && body.setup_fee_label.trim())
    ? body.setup_fee_label.trim().slice(0, 120)
    : null;

  return {
    pricing_type: pricingType,
    monthly_price: pricingType === 'subscription' ? monthly : null,
    yearly_price: pricingType === 'subscription' ? yearly : null,
    annual_discount_pct: pricingType === 'subscription' ? toInt(body.annual_discount_pct) : null,
    default_billing: defaultBilling,
    allow_billing_toggle: allowToggle,
    quantity_tiers: quantityTiers,
    price_options: priceOptions,
    // Display price for options products = lowest option (from / starting at)
    options_from_price: priceOptions.length
      ? Math.min.apply(null, priceOptions.map((o) => o.price))
      : null,
    setup_fee: setupFee,
    setup_fee_label: setupFeeLabel,
    // BCEL OnePay (Laos): manual QR price points from parallel form arrays
    // bcel_label[] / bcel_lak[] / bcel_qr[]. Rows without a valid http(s) QR
    // URL are dropped. Legacy single-QR columns mirror the first row.
    bcel_options: bcelOptions,
    bcel_qr_url: bcelOptions.length ? bcelOptions[0].qr_url : null,
    price_lak: bcelOptions.length ? bcelOptions[0].lak : null
  };
}

// Keep only recognized industry tags. Accepts a single value or an array
// (express.urlencoded parses repeated checkbox names as arrays).
function normalizeIndustries(raw) {
  if (!raw) return [];
  const arr = Array.isArray(raw) ? raw : [raw];
  return arr
    .map((v) => String(v).trim())
    .filter((v) => taxonomy.INDUSTRY_VALUES.includes(v));
}

// Server-side validation gate. Returns an array of human-readable errors;
// empty means valid. Enforces the metadata standard so a bulk load can't
// create products with no category, no subcategory, or an unsellable price.
function validateProduct(body) {
  const errors = [];
  const name = (body.name || '').trim();
  if (name.length < 3 || name.length > 80) errors.push('Name must be 3–80 characters.');

  const desc = (body.description || '').trim();
  if (desc.length < 20) errors.push('Description should be at least 20 characters.');
  if (desc.length > 2000) errors.push('Description is too long (max 2000 characters).');

  const sp = body.service_page || '';
  if (!taxonomy.SERVICE_PAGE_VALUES.includes(sp)) {
    errors.push('Select a valid Service Page.');
  } else if (!taxonomy.isValidSubcategory(sp, body.subcategory)) {
    errors.push('Select a Subcategory that belongs to the chosen Service Page.');
  }

  const mode = body.purchase_mode || 'consult';
  if (!taxonomy.PURCHASE_MODE_VALUES.includes(mode)) errors.push('Invalid purchase mode.');

  // Self-serve "Buy now" products must have something to charge.
  if (mode === 'buy') {
    const isSub = body.pricing_type === 'subscription';
    const isTiered = body.pricing_type === 'tiered';
    const isOptions = body.pricing_type === 'options';
    const hasOneTime = parseFloat(body.price) > 0;
    const hasSub = parseFloat(body.monthly_price) > 0 || parseFloat(body.yearly_price) > 0;
    const tierPrices = Array.isArray(body.tier_unit_price) ? body.tier_unit_price : (body.tier_unit_price != null ? [body.tier_unit_price] : []);
    const hasTier = tierPrices.some((v) => parseFloat(v) > 0);
    const optPrices = Array.isArray(body.opt_price) ? body.opt_price : (body.opt_price != null ? [body.opt_price] : []);
    const hasOptions = isOptions && (
      optPrices.some((v) => parseFloat(v) > 0)
      || (body.price_options_json && String(body.price_options_json).includes('"price"'))
    );
    const ok = isSub ? hasSub : (isTiered ? hasTier : (isOptions ? hasOptions : hasOneTime));
    if (!ok) {
      errors.push('Buy-now products need a price (one-time, subscription periods, quantity tiers, or at least two named options).');
    }
  }
  return errors;
}

router.get('/products', async (req, res) => {
  try {
    const { service_page, status } = req.query;
    let query = 'SELECT * FROM products';
    const params = [];
    const conditions = [];

    if (service_page) {
      conditions.push(`service_page = $${params.length + 1}`);
      params.push(service_page);
    }
    if (status) {
      conditions.push(`status = $${params.length + 1}`);
      params.push(status);
    }

    if (conditions.length > 0) {
      query += ' WHERE ' + conditions.join(' AND ');
    }
    query += ' ORDER BY sort_order ASC, name ASC';

    const result = await db.query(query, params);
    res.render('business/products/list', {
      title: 'Products - WTS Admin',
      products: result.rows,
      currentPage: 'products',
      filter_service_page: service_page || '',
      filter_status: status || ''
    });
  } catch (error) {
    res.render('business/products/list', {
      title: 'Products - WTS Admin',
      products: [],
      currentPage: 'products',
      filter_service_page: '',
      filter_status: '',
      error: 'Failed to load products'
    });
  }
});

// Active form templates offered in the product editor's "Request-a-Quote form"
// dropdown. Each product can point its consult CTA at one of these; the front
// end falls back to the generic 'consultation' form when none is set.
async function getActiveFormTemplates() {
  try {
    const r = await db.query(
      "SELECT form_type, title FROM form_templates WHERE status = 'active' ORDER BY title ASC"
    );
    return r.rows;
  } catch (e) {
    return [];
  }
}

router.get('/products/new', async (req, res) => {
  res.render('business/products/form', {
    title: 'New Product - WTS Admin',
    product: null,
    currentPage: 'products',
    taxonomy,
    formTemplates: await getActiveFormTemplates(),
    qrImages: []
  });
});

// Quick Add — a trimmed-down create form (the six essentials); POSTs to the
// existing POST /products handler. Registered before the /products/:id routes.
router.get('/products/quick', async (req, res) => {
  res.render('business/products/quick', {
    title: 'Quick Add Product - WTS Admin',
    currentPage: 'products',
    taxonomy
  });
});

// ---- Bulk import (must be registered before the /products/:id routes) ----

const IMPORT_ICON_BY_PAGE = {
  'content-creation': 'fas fa-pen-nib',
  'social-media-management': 'fas fa-hashtag',
  'web-development': 'fas fa-code',
  'business-tools': 'fas fa-briefcase',
};

router.get('/products/import', (req, res) => {
  res.render('business/products/import', {
    title: 'Import Products - WTS Admin',
    currentPage: 'products',
    results: null
  });
});

// Parse the product-listings document and create each entry as a draft.
// Idempotent: existing slugs are skipped, so re-running is safe. Each row is
// inserted independently so one bad entry can't abort the whole batch.
router.post('/products/import', async (req, res) => {
  let parsed;
  try {
    const text = req.body.text || '';
    // Curated seed JSON (database/seed/*.json) or the original listings doc.
    parsed = text.trim().startsWith('[') ? parseSeedProducts(text) : parseProductListings(text);
  } catch (e) {
    return res.render('business/products/import', {
      title: 'Import Products - WTS Admin',
      currentPage: 'products',
      results: null,
      error: 'Could not parse the document: ' + e.message
    });
  }

  const items = [];
  let created = 0, skipped = 0, failed = 0;
  for (const p of parsed.products) {
    try {
      if (!p.name) { failed++; items.push({ name: '(unnamed)', status: 'error', message: 'Missing name', warnings: [] }); continue; }
      const existing = await db.query('SELECT id FROM products WHERE slug = $1', [p.slug]);
      if (existing.rows.length) {
        skipped++;
        items.push({ name: p.name, status: 'skipped', message: 'A product with this slug already exists', warnings: p.warnings });
        continue;
      }
      await insertSeedProduct(p);
      created++;
      items.push({ name: p.name, status: 'created', message: `${p.service_page || '?'} / ${p.subcategory || '?'}`, warnings: p.warnings });
    } catch (e) {
      failed++;
      items.push({ name: p.name, status: 'error', message: e.message, warnings: p.warnings || [] });
    }
  }

  req.session.successMessage = `Import complete: ${created} created, ${skipped} skipped, ${failed} failed.`;
  res.render('business/products/import', {
    title: 'Import Products - WTS Admin',
    currentPage: 'products',
    results: { items, created, skipped, failed, total: parsed.products.length }
  });
});

router.post('/products', async (req, res) => {
  try {
    const {
      name, slug, description, price, currency, category, features, image_url, status,
      service_page, icon_class, animation_class, sort_order, product_type, download_url,
      slide_in_title, slide_in_subtitle, slide_in_content, slide_in_image, slide_in_video,
      article_url, article_title, article_chapters, article_facts, article_sources,
      stripe_product_id, stripe_price_id, is_featured,
      pricing_type, monthly_price, yearly_price, annual_discount_pct, default_billing,
      allow_billing_toggle, stripe_price_id_monthly, stripe_price_id_yearly,
      subcategory, purchase_mode, price_unit, industries, sku, stripe_payment_link,
      cta_form_type, stripe_price_id_setup
    } = req.body;

    const errors = validateProduct(req.body);
    if (errors.length) {
      req.body.industries = normalizeIndustries(industries);
      return res.render('business/products/form', {
        title: 'New Product - WTS Admin',
        product: req.body,
        currentPage: 'products',
        taxonomy,
        formTemplates: await getActiveFormTemplates(),
        error: errors.join(' ')
      });
    }

    const featuresArray = features ? features.split('\n').map(f => f.trim()).filter(f => f) : [];
    const linesArr = (v) => (v ? String(v).split('\n').map((x) => x.trim()).filter(Boolean) : []);
    const productSlug = slug && slug.trim() ? slugify(slug) : slugify(name);
    // Pass the whole body so normalizePricing can also read the tier arrays.
    const pricing = normalizePricing(req.body);
    const mode = taxonomy.PURCHASE_MODE_VALUES.includes(purchase_mode) ? purchase_mode : 'consult';
    const unit = taxonomy.PRICE_UNIT_VALUES.includes(price_unit) ? price_unit : 'fixed';

    await db.query(
      `INSERT INTO products (
        name, slug, description, price, currency, category, features, image_url, status,
        service_page, icon_class, animation_class, sort_order, product_type, download_url,
        slide_in_title, slide_in_subtitle, slide_in_content, slide_in_image, slide_in_video,
        article_url, article_title, article_chapters, article_facts, article_sources,
        stripe_product_id, stripe_price_id, is_featured,
        pricing_type, monthly_price, yearly_price, annual_discount_pct, default_billing,
        allow_billing_toggle, stripe_price_id_monthly, stripe_price_id_yearly,
        subcategory, purchase_mode, price_unit, industries, sku, stripe_payment_link,
        cta_form_type, quantity_tiers, setup_fee, setup_fee_label, stripe_price_id_setup,
        bcel_qr_url, price_lak, bcel_options, price_options
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41,$42,$43,$44,$45,$46,$47,$48,$49,$50,$51)`,
      [
        name, productSlug,
        description,
        // Options products: store "from" price for listings
        (pricing.pricing_type === 'options' && pricing.options_from_price != null)
          ? pricing.options_from_price
          : (price || null),
        currency || 'USD', category, featuresArray, image_url, status || 'active',
        service_page || null, icon_class || 'fas fa-box', animation_class || 'kinetic-pulse-float',
        parseInt(sort_order) || 0, product_type || 'service', download_url || null,
        slide_in_title || null, slide_in_subtitle || null, slide_in_content || null,
        slide_in_image || null, slide_in_video || null,
        (article_url && String(article_url).trim()) || null,
        (article_title && String(article_title).trim()) || null,
        linesArr(article_chapters), linesArr(article_facts), linesArr(article_sources),
        stripe_product_id || null, stripe_price_id || null, is_featured === 'true',
        pricing.pricing_type, pricing.monthly_price, pricing.yearly_price, pricing.annual_discount_pct,
        pricing.default_billing, pricing.allow_billing_toggle,
        stripe_price_id_monthly || null, stripe_price_id_yearly || null,
        subcategory || null, mode, unit, normalizeIndustries(industries), sku || null, stripe_payment_link || null,
        (cta_form_type && cta_form_type.trim()) ? cta_form_type.trim() : null,
        JSON.stringify(pricing.quantity_tiers || []),
        pricing.setup_fee, pricing.setup_fee_label, stripe_price_id_setup || null,
        pricing.bcel_qr_url, pricing.price_lak, JSON.stringify(pricing.bcel_options || []),
        JSON.stringify(pricing.price_options || [])
      ]
    );
    req.session.successMessage = 'Product created successfully';
    res.redirect('/business/products');
  } catch (error) {
    console.error('Create product error:', error);
    req.body.industries = normalizeIndustries(req.body.industries);
    res.render('business/products/form', {
      title: 'New Product - WTS Admin',
      product: req.body,
      currentPage: 'products',
      taxonomy,
      formTemplates: await getActiveFormTemplates(),
      error: 'Failed to create product'
    });
  }
});

router.get('/products/:id/edit', async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM products WHERE id = $1', [req.params.id]);
    if (result.rows.length === 0) {
      return res.redirect('/business/products');
    }
    const qrImages = (await db.query(
      'SELECT id, label, mime, created_at FROM product_qr_images WHERE product_id = $1 ORDER BY created_at',
      [req.params.id]
    ).catch(() => ({ rows: [] }))).rows;
    res.render('business/products/form', {
      title: 'Edit Product - WTS Admin',
      product: result.rows[0],
      currentPage: 'products',
      taxonomy,
      formTemplates: await getActiveFormTemplates(),
      qrImages
    });
  } catch (error) {
    res.redirect('/business/products');
  }
});

router.post('/products/:id', async (req, res) => {
  try {
    const {
      name, slug, description, price, currency, category, features, image_url, status,
      service_page, icon_class, animation_class, sort_order, product_type, download_url,
      slide_in_title, slide_in_subtitle, slide_in_content, slide_in_image, slide_in_video,
      article_url, article_title, article_chapters, article_facts, article_sources,
      stripe_product_id, stripe_price_id, is_featured,
      pricing_type, monthly_price, yearly_price, annual_discount_pct, default_billing,
      allow_billing_toggle, stripe_price_id_monthly, stripe_price_id_yearly,
      subcategory, purchase_mode, price_unit, industries, sku, stripe_payment_link,
      cta_form_type, stripe_price_id_setup
    } = req.body;

    const errors = validateProduct(req.body);
    if (errors.length) {
      req.body.id = req.params.id;
      req.body.industries = normalizeIndustries(industries);
      return res.render('business/products/form', {
        title: 'Edit Product - WTS Admin',
        product: req.body,
        currentPage: 'products',
        taxonomy,
        formTemplates: await getActiveFormTemplates(),
        error: errors.join(' ')
      });
    }

    const featuresArray = features ? features.split('\n').map(f => f.trim()).filter(f => f) : [];
    const linesArr = (v) => (v ? String(v).split('\n').map((x) => x.trim()).filter(Boolean) : []);
    const productSlug = slug && slug.trim() ? slugify(slug) : slugify(name);
    // Pass the whole body so normalizePricing can also read the tier arrays.
    const pricing = normalizePricing(req.body);
    const mode = taxonomy.PURCHASE_MODE_VALUES.includes(purchase_mode) ? purchase_mode : 'consult';
    const unit = taxonomy.PRICE_UNIT_VALUES.includes(price_unit) ? price_unit : 'fixed';

    await db.query(
      `UPDATE products SET
        name=$1, slug=$2, description=$3, price=$4, currency=$5, category=$6, features=$7,
        image_url=$8, status=$9, service_page=$10, icon_class=$11, animation_class=$12,
        sort_order=$13, product_type=$14, download_url=$15, slide_in_title=$16,
        slide_in_subtitle=$17, slide_in_content=$18, slide_in_image=$19, slide_in_video=$20,
        article_url=$21, article_title=$22, article_chapters=$23, article_facts=$24, article_sources=$25,
        stripe_product_id=$26, stripe_price_id=$27, is_featured=$28,
        pricing_type=$29, monthly_price=$30, yearly_price=$31, annual_discount_pct=$32,
        default_billing=$33, allow_billing_toggle=$34,
        stripe_price_id_monthly=$35, stripe_price_id_yearly=$36,
        subcategory=$37, purchase_mode=$38, price_unit=$39, industries=$40, sku=$41,
        stripe_payment_link=$42, cta_form_type=$43, quantity_tiers=$44,
        setup_fee=$45, setup_fee_label=$46, stripe_price_id_setup=$47,
        bcel_qr_url=$48, price_lak=$49, bcel_options=$50, price_options=$51,
        updated_at=CURRENT_TIMESTAMP
      WHERE id=$52`,
      [
        name, productSlug, description,
        (pricing.pricing_type === 'options' && pricing.options_from_price != null)
          ? pricing.options_from_price
          : (price || null),
        currency, category, featuresArray,
        image_url, status, service_page || null, icon_class || 'fas fa-box',
        animation_class || 'kinetic-pulse-float', parseInt(sort_order) || 0,
        product_type || 'service', download_url || null,
        slide_in_title || null, slide_in_subtitle || null, slide_in_content || null,
        slide_in_image || null, slide_in_video || null,
        (article_url && String(article_url).trim()) || null,
        (article_title && String(article_title).trim()) || null,
        linesArr(article_chapters), linesArr(article_facts), linesArr(article_sources),
        stripe_product_id || null, stripe_price_id || null, is_featured === 'true',
        pricing.pricing_type, pricing.monthly_price, pricing.yearly_price, pricing.annual_discount_pct,
        pricing.default_billing, pricing.allow_billing_toggle,
        stripe_price_id_monthly || null, stripe_price_id_yearly || null,
        subcategory || null, mode, unit, normalizeIndustries(industries), sku || null,
        stripe_payment_link || null,
        (cta_form_type && cta_form_type.trim()) ? cta_form_type.trim() : null,
        JSON.stringify(pricing.quantity_tiers || []),
        pricing.setup_fee, pricing.setup_fee_label, stripe_price_id_setup || null,
        pricing.bcel_qr_url, pricing.price_lak, JSON.stringify(pricing.bcel_options || []),
        JSON.stringify(pricing.price_options || []),
        req.params.id
      ]
    );
    req.session.successMessage = 'Product updated successfully';
    res.redirect('/business/products');
  } catch (error) {
    req.session.errorMessage = 'Failed to update product';
    res.redirect(`/business/products/${req.params.id}/edit`);
  }
});

router.post('/products/:id/delete', async (req, res) => {
  try {
    await db.query('DELETE FROM products WHERE id = $1', [req.params.id]);
    req.session.successMessage = 'Product deleted successfully';
  } catch (error) {
    req.session.errorMessage = 'Failed to delete product';
  }
  res.redirect('/business/products');
});

// Clone a product to speed up entering a catalog of similar items. The copy
// starts as a draft with a fresh name/slug and never inherits Stripe IDs —
// pointing two products at one Stripe price would be a billing hazard.
// ── BCEL OnePay QR uploads ──────────────────────────────────────
//
// The admin uploads the QR image itself (no external hosting needed): the
// image is stored in Postgres, served publicly at /api/public/qr/:id, and
// that URL is appended to the product's bcel_options — so the payment modal
// and payments routes consume it with zero changes. The CSRF token rides
// the form-action query string because multer parses the body after the
// CSRF check runs (same pattern as the deliverables upload).
const qrUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 }
});
const QR_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const publicApiBase = () =>
  (process.env.APP_ADMIN_URL || process.env.PORTAL_URL || 'https://admin.wordsthatsells.com').replace(/\/$/, '');

router.post('/products/:id/bcel-qr', qrUpload.single('qr_image'), async (req, res) => {
  const backTo = `/business/products/${req.params.id}/edit`;
  try {
    const product = (await db.query('SELECT id, bcel_options, bcel_qr_url, price_lak FROM products WHERE id = $1', [req.params.id])).rows[0];
    if (!product) {
      req.session.errorMessage = 'Product not found';
      return res.redirect('/business/products');
    }
    if (!req.file || !QR_MIMES.has(req.file.mimetype)) {
      req.session.errorMessage = 'Please choose a PNG, JPEG or WebP image (max 2 MB).';
      return res.redirect(backTo);
    }
    const label = String(req.body.label || '').trim().slice(0, 80);
    const lakNum = Math.round(parseFloat(String(req.body.lak || '').replace(/[,\s]/g, '')));
    const lak = Number.isFinite(lakNum) && lakNum > 0 ? lakNum : null;

    const inserted = (await db.query(
      'INSERT INTO product_qr_images (product_id, label, mime, data) VALUES ($1, $2, $3, $4) RETURNING id',
      [product.id, label || null, req.file.mimetype, req.file.buffer]
    )).rows[0];
    const qrUrl = `${publicApiBase()}/api/public/qr/${inserted.id}`;

    let options = Array.isArray(product.bcel_options) ? product.bcel_options.slice() : [];
    options.push({ label, lak, qr_url: qrUrl });
    await db.query(
      `UPDATE products SET
         bcel_options = $1,
         bcel_qr_url = COALESCE(bcel_qr_url, $2),
         price_lak = COALESCE(price_lak, $3),
         updated_at = CURRENT_TIMESTAMP
       WHERE id = $4`,
      [JSON.stringify(options), qrUrl, lak, product.id]
    );
    req.session.successMessage = 'QR uploaded — it is now a BCEL price point on this product.';
    res.redirect(backTo);
  } catch (error) {
    console.error('BCEL QR upload error:', error);
    req.session.errorMessage = 'Failed to upload the QR image.';
    res.redirect(backTo);
  }
});

router.post('/products/:id/bcel-qr/:qrId/delete', async (req, res) => {
  const backTo = `/business/products/${req.params.id}/edit`;
  try {
    const removed = (await db.query(
      'DELETE FROM product_qr_images WHERE id = $1 AND product_id = $2 RETURNING id',
      [req.params.qrId, req.params.id]
    )).rows[0];
    if (removed) {
      const qrUrl = `${publicApiBase()}/api/public/qr/${removed.id}`;
      const product = (await db.query('SELECT bcel_options, bcel_qr_url FROM products WHERE id = $1', [req.params.id])).rows[0];
      if (product) {
        const options = (Array.isArray(product.bcel_options) ? product.bcel_options : [])
          .filter((o) => o && o.qr_url !== qrUrl);
        await db.query(
          `UPDATE products SET
             bcel_options = $1,
             bcel_qr_url = CASE WHEN bcel_qr_url = $2 THEN $3 ELSE bcel_qr_url END,
             price_lak = CASE WHEN bcel_qr_url = $2 THEN $4 ELSE price_lak END,
             updated_at = CURRENT_TIMESTAMP
           WHERE id = $5`,
          [
            JSON.stringify(options),
            qrUrl,
            options.length ? options[0].qr_url : null,
            options.length && options[0].lak != null ? options[0].lak : null,
            req.params.id
          ]
        );
      }
      req.session.successMessage = 'QR removed.';
    }
    res.redirect(backTo);
  } catch (error) {
    console.error('BCEL QR delete error:', error);
    req.session.errorMessage = 'Failed to remove the QR image.';
    res.redirect(backTo);
  }
});

router.post('/products/:id/duplicate', async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM products WHERE id = $1', [req.params.id]);
    if (result.rows.length === 0) {
      req.session.errorMessage = 'Product not found';
      return res.redirect('/business/products');
    }
    const src = { ...result.rows[0] };
    const originalName = src.name;
    delete src.id;
    delete src.created_at;
    delete src.updated_at;
    src.name = `${originalName} (Copy)`;
    src.slug = slugify(`${originalName}-copy-${Date.now().toString(36)}`);
    src.status = 'draft';
    src.is_featured = false;
    src.stripe_product_id = null;
    src.stripe_price_id = null;
    src.stripe_price_id_monthly = null;
    src.stripe_price_id_yearly = null;
    src.stripe_price_id_setup = null;
    src.stripe_payment_link = null;

    const cols = Object.keys(src);
    const placeholders = cols.map((_, i) => `$${i + 1}`).join(',');
    const values = cols.map((c) => src[c]);
    const insert = await db.query(
      `INSERT INTO products (${cols.join(',')}) VALUES (${placeholders}) RETURNING id`,
      values
    );
    req.session.successMessage = 'Product duplicated as a draft. Review and publish when ready.';
    res.redirect(`/business/products/${insert.rows[0].id}/edit`);
  } catch (error) {
    console.error('Duplicate product error:', error);
    req.session.errorMessage = 'Failed to duplicate product';
    res.redirect('/business/products');
  }
});

// ==================== ORDERS ====================

// Orders inbox — built for the manual BCEL OnePay workflow: awaiting_payment
// orders show the transfer reference to match against the bank statement,
// then get marked paid (or cancelled) here. Stripe orders appear read-only
// alongside for one view of everything sold.
const ORDER_STATUSES = ['pending', 'awaiting_payment', 'completed', 'expired', 'cancelled'];

async function loadPaymentsHealth() {
  const key = process.env.STRIPE_SECRET_KEY || '';
  const whsec = process.env.STRIPE_WEBHOOK_SECRET || '';
  // Publishable key powers the cart's in-page payment panel. It is public
  // by design (it ships to every browser), so a DB-backed setting the
  // admin pastes here is fine — the env var, when set AND valid, wins.
  // A malformed env value (e.g. a secret key pasted by mistake) is never
  // used or echoed; the panel calls it out so it gets fixed.
  const PK_RE = /^pk_(live|test)_[A-Za-z0-9]{10,}$/;
  const envPkRaw = process.env.STRIPE_PUBLISHABLE_KEY || '';
  const envPk = PK_RE.test(envPkRaw) ? envPkRaw : '';
  let dbPk = '';
  try {
    const r = await db.query("SELECT value FROM site_settings WHERE key = 'stripe_publishable_key'");
    const v = (r.rows[0] && r.rows[0].value) || '';
    if (PK_RE.test(v)) dbPk = v;
  } catch (e) { /* settings table missing = not configured */ }
  const stripeLive = await billingDocuments.checkStripeConnection();
  const stripe = {
    keyPresent: !!key,
    keyMode: key.startsWith('sk_live') ? 'live' : (key.startsWith('sk_test') ? 'test' : (key ? 'unknown' : null)),
    keyLast4: key ? key.slice(-4) : null,
    webhookSecretPresent: !!whsec,
    webhookSecretLast4: whsec ? whsec.slice(-4) : null,
    apiReachable: stripeLive.apiReachable,
    apiLivemode: stripeLive.livemode,
    apiError: stripeLive.error,
    publishable: {
      value: envPk || dbPk,
      source: envPk ? 'env' : (dbPk ? 'admin' : null),
      envInvalid: !!envPkRaw && !envPk
    }
  };

  const lastEvents = (await db.query(
    'SELECT event_type, stripe_session_id, outcome, received_at FROM payment_webhook_events ORDER BY received_at DESC LIMIT 10'
  )).rows;

  const funnel = (await db.query(
    `SELECT status, COUNT(*)::int AS n, COALESCE(SUM(amount), 0) AS total
     FROM orders
     WHERE metadata->>'kind' = 'board_asset' AND created_at > NOW() - INTERVAL '30 days'
     GROUP BY status`
  )).rows;

  const pendingBank = (await db.query(
    `SELECT id, customer_email, customer_name, amount, currency, created_at,
            metadata->>'reference' AS reference, metadata->>'title' AS asset_title,
            metadata->>'board_asset_id' AS board_asset_id
     FROM orders
     WHERE payment_method = 'bcel_qr' AND status = 'awaiting_payment'
       AND metadata->>'kind' = 'board_asset'
     ORDER BY created_at DESC LIMIT 50`
  )).rows;

  const recent = (await db.query(
    `SELECT id, customer_email, amount, currency, status, payment_method, created_at, updated_at,
            stripe_session_id, metadata->>'title' AS asset_title, metadata->>'reference' AS reference
     FROM orders
     WHERE metadata->>'kind' = 'board_asset'
     ORDER BY created_at DESC LIMIT 15`
  )).rows;

  return {
    stripe, lastEvents, funnel, pendingBank, recent,
    bcelConfigured: !!(process.env.BCEL_QR_URL || process.env.BCEL_ACCOUNT_NOTE)
  };
}

function paymentsReturnPath(req) {
  const next = String(req.body.return_to || '');
  if (next === '/business/finance?tab=stripe') return next;
  return '/business/payments';
}

// Payments panel: is Stripe wired, what did the last webhook do, which bank
// transfers are waiting for confirmation, and how the deliverable funnel
// converts. Kept at the old URL; Commerce now opens this from Finance.
router.get('/payments', async (req, res) => {
  try {
    const health = await loadPaymentsHealth();
    res.render('business/payments/status', {
      title: 'Payments',
      currentPage: 'payments',
      user: req.user,
      ...health,
    });
  } catch (error) {
    console.error('Payments panel error:', error);
    res.status(500).send('Failed to load the payments panel');
  }
});

// Save (or clear) the Stripe publishable key from the payments panel, so
// the cart's embedded payment panel can be activated without touching the
// deploy environment. Format-checked; an empty submit clears it.
router.post('/payments/publishable-key', async (req, res) => {
  try {
    const value = String(req.body.publishable_key || '').trim();
    if (value && !/^pk_(live|test)_[A-Za-z0-9]{10,}$/.test(value)) {
      req.session.errorMessage = 'That does not look like a Stripe publishable key — it starts with pk_live_ or pk_test_ (the secret key sk_… does NOT belong here).';
      return res.redirect(paymentsReturnPath(req));
    }
    if (value) {
      await db.query(
        `INSERT INTO site_settings (key, value) VALUES ('stripe_publishable_key', $1)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = CURRENT_TIMESTAMP`,
        [value]
      );
      req.session.successMessage = `Publishable key saved (${value.startsWith('pk_live') ? 'live' : 'test'} mode) — the in-page payment panel is now active.`;
    } else {
      await db.query("DELETE FROM site_settings WHERE key = 'stripe_publishable_key'");
      // The env var (when valid) still powers the panel after the DB row is
      // gone — say so instead of promising a fallback that won't happen.
      req.session.successMessage = /^pk_(live|test)_[A-Za-z0-9]{10,}$/.test(process.env.STRIPE_PUBLISHABLE_KEY || '')
        ? 'Admin-saved key cleared — STRIPE_PUBLISHABLE_KEY from the environment is still active, so the in-page panel stays on.'
        : 'Publishable key cleared — checkout falls back to the Stripe-hosted page.';
    }
    res.redirect(paymentsReturnPath(req));
  } catch (error) {
    console.error('Publishable key save error:', error);
    req.session.errorMessage = 'Could not save the key — try again.';
    res.redirect(paymentsReturnPath(req));
  }
});

// Confirm a bank-transfer order: mark completed and unlock the deliverable
// it gates. The admin does this after matching the reference in the BCEL
// One statement.
router.post('/payments/orders/:id/confirm', async (req, res) => {
  try {
    const order = (await db.query(
      `UPDATE orders SET status = 'completed', updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND payment_method = 'bcel_qr' AND status = 'awaiting_payment'
       RETURNING id, metadata`,
      [req.params.id]
    )).rows[0];
    if (!order) {
      req.flash && req.flash('error', 'Order not found or already confirmed.');
      return res.redirect('/business/orders');
    }
    try {
      await billingDocuments.issueDocumentsForOrder(order.id);
    } catch (e) {
      console.warn('Receipt issue after BCEL confirm failed:', e.message);
    }
    try {
      await finance.upsertInvoiceFromOrder(order.id);
    } catch (e) {
      console.warn('Finance invoice after BCEL confirm failed:', e.message);
    }
    const meta = order.metadata || {};
    if (meta.kind === 'board_asset' && meta.board_asset_id && process.env.FEATURE_WHITEBOARD === '1') {
      try {
        const { unlockBoardAsset } = require('../modules/whiteboard/assets');
        await unlockBoardAsset(meta.board_asset_id);
      } catch (e) {
        console.warn('BCEL confirm: unlock failed:', e.message);
      }
    }
    req.flash && req.flash('success', 'Payment confirmed — the download is unlocked.');
    res.redirect('/business/orders');
  } catch (error) {
    console.error('BCEL confirm error:', error);
    res.status(500).send('Failed to confirm the payment');
  }
});

router.get('/orders', async (req, res) => {
  const { status, method } = req.query;
  try {
    const conditions = [];
    const params = [];
    if (status && ORDER_STATUSES.includes(status)) {
      conditions.push(`o.status = $${params.length + 1}`);
      params.push(status);
    }
    if (method === 'stripe' || method === 'bcel_qr') {
      conditions.push(`o.payment_method = $${params.length + 1}`);
      params.push(method);
    }
    const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : '';
    try {
      await billingDocuments.reconcilePendingStripeOrders(50);
    } catch (e) {
      console.warn('Stripe order reconcile failed:', e.message);
    }
    try {
      await billingDocuments.backfillRecentDocuments(200);
    } catch (e) {
      console.warn('Order document backfill failed:', e.message);
    }
    try {
      await finance.backfillFromCms();
    } catch (e) {
      console.warn('Finance backfill failed:', e.message);
    }
    const result = await db.query(
      `SELECT o.*, p.name AS product_name, p.slug AS product_slug
       FROM orders o LEFT JOIN products p ON o.product_id = p.id
       ${where}
       ORDER BY o.created_at DESC
       LIMIT 200`,
      params
    );
    let pendingBank = [];
    try {
      pendingBank = (await db.query(
        `SELECT id, customer_email, customer_name, amount, currency, created_at,
                metadata->>'reference' AS reference, metadata->>'title' AS asset_title
         FROM orders
         WHERE payment_method = 'bcel_qr' AND status = 'awaiting_payment'
           AND metadata->>'kind' = 'board_asset'
         ORDER BY created_at DESC LIMIT 50`
      )).rows;
    } catch (e) { /* board orders are optional */ }
    res.render('business/orders/list', {
      title: 'Orders - WTS Admin',
      orders: result.rows,
      currentPage: 'orders',
      filter_status: status || '',
      filter_method: method || '',
      pendingBank
    });
  } catch (error) {
    console.error('Orders list error:', error);
    res.render('business/orders/list', {
      title: 'Orders - WTS Admin',
      orders: [],
      currentPage: 'orders',
      filter_status: status || '',
      filter_method: method || '',
      pendingBank: [],
      error: 'Failed to load orders'
    });
  }
});

router.post('/orders/:id/status', async (req, res) => {
  const next = req.body.status;
  if (!ORDER_STATUSES.includes(next)) {
    req.session.errorMessage = 'Invalid order status';
    return res.redirect('/business/orders');
  }
  try {
    const updated = (await db.query(
      'UPDATE orders SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING id, metadata',
      [next, req.params.id]
    )).rows[0];
    try {
      await billingDocuments.issueDocumentsForOrder(req.params.id, { syncStripe: next === 'completed' });
    } catch (e) {
      console.warn('Billing documents after status change failed:', e.message);
    }
    try {
      await finance.upsertInvoiceFromOrder(req.params.id);
    } catch (e) {
      console.warn('Finance invoice after status change failed:', e.message);
    }
    const meta = (updated && updated.metadata) || {};
    if (next === 'completed' && meta.kind === 'board_asset' && meta.board_asset_id && process.env.FEATURE_WHITEBOARD === '1') {
      try {
        const { unlockBoardAsset } = require('../modules/whiteboard/assets');
        await unlockBoardAsset(meta.board_asset_id);
      } catch (e) {
        console.warn('Order mark-paid: board asset unlock failed:', e.message);
      }
    }
    req.session.successMessage = next === 'completed'
      ? 'Order marked as paid'
      : `Order marked as ${next.replace('_', ' ')}`;
  } catch (error) {
    console.error('Order status update error:', error);
    req.session.errorMessage = 'Failed to update order';
  }
  // Preserve the active filters on redirect.
  const qs = new URLSearchParams();
  if (req.body.filter_status) qs.set('status', req.body.filter_status);
  if (req.body.filter_method) qs.set('method', req.body.filter_method);
  res.redirect('/business/orders' + (qs.toString() ? '?' + qs.toString() : ''));
});

function orderDocumentView(order) {
  const meta = order.metadata || {};
  const amountLabel = order.amount != null
    ? formatMoney(order.amount, order.currency || 'USD', 'en')
    : 'Amount confirmed by Stripe';
  const lakLabel = meta.price_lak
    ? formatMoney(meta.price_lak, 'LAK', 'en')
    : '';
  return {
    order,
    seller: billingDocuments.SELLER,
    customerLabel: billingDocuments.customerLabel(order),
    paymentMethodLabel: billingDocuments.paymentMethodLabel(order),
    amountLabel,
    lakLabel,
  };
}

async function loadOrderForDocuments(req, res, { receipt = false } = {}) {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) {
    res.status(404).send('Order not found');
    return null;
  }
  const order = await billingDocuments.issueDocumentsForOrder(req.params.id, { syncStripe: true });
  if (!order) {
    res.status(404).send('Order not found');
    return null;
  }
  if (receipt && !billingDocuments.canIssueReceipt(order)) {
    req.session.errorMessage = 'A receipt is issued after the payment is completed.';
    res.redirect('/business/orders/' + order.id);
    return null;
  }
  return order;
}

router.get('/orders/:id', async (req, res) => {
  try {
    const order = await loadOrderForDocuments(req, res);
    if (!order) return;
    res.render('business/orders/detail', {
      title: 'Order - WTS Admin',
      currentPage: 'orders',
      user: req.user,
      ...orderDocumentView(order),
    });
  } catch (error) {
    console.error('Order detail error:', error);
    req.session.errorMessage = 'Failed to load the order';
    res.redirect('/business/orders');
  }
});

router.get('/orders/:id/invoice', async (req, res) => {
  try {
    const order = await loadOrderForDocuments(req, res);
    if (!order) return;
    res.render('business/orders/document', {
      title: `${order.invoice_number || 'Invoice'} - WTS Admin`,
      kind: 'invoice',
      ...orderDocumentView(order),
    });
  } catch (error) {
    console.error('Invoice error:', error);
    res.status(500).send('Failed to load the invoice');
  }
});

router.get('/orders/:id/receipt', async (req, res) => {
  try {
    const order = await loadOrderForDocuments(req, res, { receipt: true });
    if (!order) return;
    res.render('business/orders/document', {
      title: `${order.receipt_number || 'Receipt'} - WTS Admin`,
      kind: 'receipt',
      ...orderDocumentView(order),
    });
  } catch (error) {
    console.error('Receipt error:', error);
    res.status(500).send('Failed to load the receipt');
  }
});

// ==================== CUSTOMERS (portal accounts) ====================

const normalizeCustomerEmail = (raw) => {
  const email = String(raw || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 255 ? email : null;
};

router.get('/customers', async (req, res) => {
  const q = (req.query.q || '').trim();
  try {
    const params = [];
    let where = '';
    if (q) {
      where = `WHERE c.email ILIKE $1 OR c.name ILIKE $1`;
      params.push(`%${q}%`);
    }
    const [list, stats] = await Promise.all([
      db.query(
        `SELECT c.*,
                COUNT(o.id) AS order_count,
                COUNT(o.id) FILTER (WHERE o.status = 'awaiting_payment') AS awaiting_count,
                COALESCE(SUM(o.amount) FILTER (WHERE o.status = 'completed'), 0) AS total_spent,
                (SELECT COUNT(*) FROM saved_services s WHERE s.customer_id = c.id) AS saved_count
         FROM customers c
         LEFT JOIN orders o ON o.customer_id = c.id
         ${where}
         GROUP BY c.id
         ORDER BY c.created_at DESC
         LIMIT 200`,
        params
      ),
      db.query(
        `SELECT
           COUNT(*) AS total,
           COUNT(*) FILTER (WHERE created_at > CURRENT_TIMESTAMP - INTERVAL '30 days') AS new_30d,
           COUNT(*) FILTER (WHERE last_login_at IS NOT NULL) AS signed_in,
           (SELECT COUNT(DISTINCT customer_id) FROM orders WHERE customer_id IS NOT NULL) AS with_orders
         FROM customers`
      )
    ]);
    res.render('business/customers/list', {
      title: 'Clients - WTS Admin',
      customers: list.rows,
      stats: stats.rows[0],
      currentPage: 'customers',
      q
    });
  } catch (error) {
    console.error('Customers list error:', error);
    res.render('business/customers/list', {
      title: 'Clients - WTS Admin',
      customers: [],
      stats: { total: 0, new_30d: 0, signed_in: 0, with_orders: 0 },
      currentPage: 'customers',
      q,
      error: 'Failed to load clients'
    });
  }
});

// Manually add a client (e.g. onboarding someone you met) and optionally
// send them a portal sign-in invite straight away.
router.post('/customers', async (req, res) => {
  const email = normalizeCustomerEmail(req.body.email);
  if (!email) {
    req.session.errorMessage = 'A valid email is required';
    return res.redirect('/business/customers');
  }
  try {
    const customer = await upsertCustomer(email, (req.body.name || '').trim().slice(0, 255) || null);
    await linkOrdersByEmail(customer.id, email);
    if (req.body.send_invite === 'true') {
      const sent = await issueLoginLink(customer, customer.preferred_language || 'en', null, req);
      req.session.successMessage = sent.sent
        ? `Client added — sign-in link emailed to ${email}`
        : `Client added, but the invite email could not be sent (check Brevo configuration)`;
    } else {
      req.session.successMessage = 'Client added';
    }
    res.redirect(`/business/customers/${customer.id}`);
  } catch (error) {
    console.error('Create customer error:', error);
    req.session.errorMessage = 'Failed to add client';
    res.redirect('/business/customers');
  }
});

router.get('/customers/:id', async (req, res) => {
  try {
    const customer = await db.query('SELECT * FROM customers WHERE id = $1', [req.params.id]);
    if (!customer.rows.length) {
      req.session.errorMessage = 'Client not found';
      return res.redirect('/business/customers');
    }
    const [orders, saved, deliverables, actionItems] = await Promise.all([
      db.query(
        `SELECT o.*, p.name AS product_name
         FROM orders o LEFT JOIN products p ON o.product_id = p.id
         WHERE o.customer_id = $1
         ORDER BY o.created_at DESC
         LIMIT 100`,
        [req.params.id]
      ),
      db.query(
        `SELECT s.billing_period, s.created_at, p.name, p.slug
         FROM saved_services s JOIN products p ON p.id = s.product_id
         WHERE s.customer_id = $1
         ORDER BY s.created_at DESC`,
        [req.params.id]
      ).catch(() => ({ rows: [] })),
      db.query(
        `SELECT id, title, description, external_url, file_name, file_size, created_at,
                COALESCE(category, 'file') AS category
         FROM deliverables
         WHERE customer_id = $1
         ORDER BY created_at DESC`,
        [req.params.id]
      ).catch(() => ({ rows: [] })),
      db.query(
        `SELECT id, title, notes, status, due_date, created_at, completed_at
         FROM client_action_items
         WHERE customer_id = $1
         ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, created_at DESC
         LIMIT 40`,
        [req.params.id]
      ).catch(() => ({ rows: [] }))
    ]);
    res.render('business/customers/detail', {
      title: `${customer.rows[0].email} - WTS Admin`,
      customer: customer.rows[0],
      orders: orders.rows,
      savedServices: saved.rows,
      deliverables: deliverables.rows,
      actionItems: actionItems.rows,
      currentPage: 'customers'
    });
  } catch (error) {
    console.error('Customer detail error:', error);
    req.session.errorMessage = 'Failed to load client';
    res.redirect('/business/customers');
  }
});

// Email the client a fresh portal sign-in link.
router.post('/customers/:id/send-login', async (req, res) => {
  try {
    const customer = await db.query('SELECT * FROM customers WHERE id = $1', [req.params.id]);
    if (!customer.rows.length) {
      req.session.errorMessage = 'Client not found';
      return res.redirect('/business/customers');
    }
    if (customer.rows[0].status !== 'active') {
      req.session.errorMessage = 'This account is disabled — enable it before sending a sign-in link';
      return res.redirect(`/business/customers/${req.params.id}`);
    }
    const sent = await issueLoginLink(customer.rows[0], customer.rows[0].preferred_language || 'en', null, req);
    req.session.successMessage = sent.sent
      ? `Sign-in link emailed to ${customer.rows[0].email}`
      : 'Could not send the email — check the Brevo configuration (BREVO_API_KEY / BREVO_FROM_EMAIL)';
  } catch (error) {
    console.error('Send login link error:', error);
    req.session.errorMessage = 'Failed to send sign-in link';
  }
  res.redirect(`/business/customers/${req.params.id}`);
});

// ── Deliverables: share files with a client ─────────────────────
//
// Small files are stored in Postgres (BYTEA) so they survive Railway's
// ephemeral filesystem; bigger things are shared as an external link.
// The CSRF token rides the form-action query string because multer parses
// the multipart body after the CSRF middleware has already run.

const deliverableUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 }
});

router.post('/customers/:id/deliverables', (req, res) => {
  deliverableUpload.single('file')(req, res, async (uploadErr) => {
    const back = `/business/customers/${req.params.id}`;
    try {
      if (uploadErr) {
        req.session.errorMessage = uploadErr.code === 'LIMIT_FILE_SIZE'
          ? 'That file is over the 15 MB limit — share it as a link instead'
          : 'Upload failed — please try again';
        return res.redirect(back);
      }
      const customer = await db.query('SELECT * FROM customers WHERE id = $1', [req.params.id]);
      if (!customer.rows.length) {
        req.session.errorMessage = 'Client not found';
        return res.redirect('/business/customers');
      }

      const title = String(req.body.title || '').trim().slice(0, 200);
      const description = String(req.body.description || '').trim().slice(0, 500) || null;
      const orderId = /^[0-9a-f-]{36}$/i.test(String(req.body.order_id || '')) ? req.body.order_id : null;
      const catRaw = String(req.body.category || 'file').toLowerCase();
      const category = ['report', 'file', 'design', 'other'].includes(catRaw) ? catRaw : 'file';
      const file = req.file && req.file.size > 0 ? req.file : null;

      let externalUrl = null;
      if (req.body.external_url) {
        try {
          const url = new URL(String(req.body.external_url).trim());
          if (url.protocol === 'http:' || url.protocol === 'https:') externalUrl = url.href;
        } catch (_) { /* rejected below */ }
        if (!externalUrl) {
          req.session.errorMessage = 'That link is not a valid http(s) URL';
          return res.redirect(back);
        }
      }

      if (!title || (!file && !externalUrl) || (file && externalUrl)) {
        req.session.errorMessage = !title
          ? 'A title is required'
          : 'Add either a file or a link — exactly one of the two';
        return res.redirect(back);
      }

      const safeName = file ? String(file.originalname || 'file').split(/[\\/]/).pop().slice(0, 255) : null;
      await db.query(
        `INSERT INTO deliverables (customer_id, order_id, title, description, external_url, file_name, file_mime, file_size, file_data, category)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          customer.rows[0].id, orderId, title, description, externalUrl,
          safeName, file ? (file.mimetype || 'application/octet-stream').slice(0, 120) : null,
          file ? file.size : null, file ? file.buffer : null, category
        ]
      );

      // Best-effort notification — the share succeeds even if email doesn't.
      try {
        const portalUrl = `${(process.env.PORTAL_URL || process.env.APP_ADMIN_URL || 'https://admin.wordsthatsells.com').replace(/\/$/, '')}/portal/files`;
        const locale = customer.rows[0].preferred_language || 'en';
        await sendEmail({
          to: customer.rows[0].email,
          subject: translate(locale, 'emails.fileReady.subject', { title }),
          html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;">
            <h2 style="color:#1a1a2e;margin:0 0 12px;">${translate(locale, 'emails.fileReady.title')}</h2>
            <p style="color:#475569;line-height:1.6;"><strong>${escapeHtml(title)}</strong>${description ? ' — ' + escapeHtml(description) : ''}</p>
            <p style="margin:24px 0;"><a href="${portalUrl}" style="background:#d62b83;color:#fff;text-decoration:none;border-radius:8px;padding:12px 24px;font-weight:600;display:inline-block;">${translate(locale, 'emails.fileReady.button')}</a></p>
            <p style="color:#94a3b8;font-size:13px;">${translate(locale, 'emails.fileReady.footer', { brand: translate(locale, 'emails.shell.brand') })}</p>
          </div>`,
          text: translate(locale, 'emails.fileReady.text', { title, portalUrl })
        });
      } catch (e) {
        console.error('Deliverable notification email failed:', e.message);
      }

      req.session.successMessage = `Shared "${title}" with ${customer.rows[0].email}`;
      res.redirect(back);
    } catch (error) {
      console.error('Create deliverable error:', error);
      req.session.errorMessage = 'Failed to share the file';
      res.redirect(back);
    }
  });
});

router.post('/customers/:id/deliverables/:did/delete', async (req, res) => {
  try {
    await db.query(
      'DELETE FROM deliverables WHERE id = $1 AND customer_id = $2',
      [req.params.did, req.params.id]
    );
    req.session.successMessage = 'Deliverable removed';
  } catch (error) {
    console.error('Delete deliverable error:', error);
    req.session.errorMessage = 'Failed to remove the deliverable';
  }
  res.redirect(`/business/customers/${req.params.id}`);
});

// Client workspace action items (portal /workspace — staff creates, client marks done).
router.post('/customers/:id/actions', async (req, res) => {
  const back = `/business/customers/${req.params.id}`;
  try {
    const customer = await db.query('SELECT id FROM customers WHERE id = $1', [req.params.id]);
    if (!customer.rows.length) {
      req.session.errorMessage = 'Client not found';
      return res.redirect('/business/customers');
    }
    const title = String(req.body.title || '').trim().slice(0, 280);
    const notes = String(req.body.notes || '').trim().slice(0, 1000) || null;
    const dueRaw = String(req.body.due_date || '').trim();
    const dueDate = /^\d{4}-\d{2}-\d{2}$/.test(dueRaw) ? dueRaw : null;
    if (!title) {
      req.session.errorMessage = 'Action title is required';
      return res.redirect(back);
    }
    await db.query(
      `INSERT INTO client_action_items (customer_id, title, notes, due_date, created_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [req.params.id, title, notes, dueDate, req.user && req.user.id ? req.user.id : null]
    );
    req.session.successMessage = 'Action item added — client can see it under Workspace';
  } catch (error) {
    console.error('Create action item error:', error);
    req.session.errorMessage = 'Failed to add action item';
  }
  res.redirect(back);
});

router.post('/customers/:id/actions/:aid/delete', async (req, res) => {
  try {
    await db.query(
      'DELETE FROM client_action_items WHERE id = $1 AND customer_id = $2',
      [req.params.aid, req.params.id]
    );
    req.session.successMessage = 'Action item removed';
  } catch (error) {
    console.error('Delete action item error:', error);
    req.session.errorMessage = 'Failed to remove action item';
  }
  res.redirect(`/business/customers/${req.params.id}`);
});

// Enable / disable the account. Disabled customers cannot sign in (the
// portal checks status === 'active') but their history is kept.
router.post('/customers/:id/status', async (req, res) => {
  const next = req.body.status === 'disabled' ? 'disabled' : 'active';
  try {
    await db.query(
      'UPDATE customers SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
      [next, req.params.id]
    );
    req.session.successMessage = next === 'disabled' ? 'Account disabled — the client can no longer sign in' : 'Account enabled';
  } catch (error) {
    console.error('Customer status error:', error);
    req.session.errorMessage = 'Failed to update account';
  }
  res.redirect(`/business/customers/${req.params.id}`);
});

// Delete the account. Orders are kept for bookkeeping — they detach from
// the account but retain the customer email on the order row.
router.post('/customers/:id/delete', async (req, res) => {
  try {
    await db.query('UPDATE orders SET customer_id = NULL WHERE customer_id = $1', [req.params.id]);
    await db.query('DELETE FROM customers WHERE id = $1', [req.params.id]);
    req.session.successMessage = 'Client account deleted (orders kept for bookkeeping)';
  } catch (error) {
    console.error('Delete customer error:', error);
    req.session.errorMessage = 'Failed to delete client';
  }
  res.redirect('/business/customers');
});

// ==================== PRICE MODELS (Subscription Packages) ====================

/**
 * Seed Drive-backed default packages, feature catalog, and affiliate solutions.
 * Safe to re-run (upsert by slug / feature_key / name).
 */
router.post('/pricing/seed-defaults', async (req, res) => {
  try {
    const { seedPricingDefaults } = require('../lib/pricing-seed-data');
    const result = await seedPricingDefaults(db);
    req.session.successMessage =
      `Seeded ${result.plansUpserted} packages, ${result.featuresUpserted} features, ${result.affiliatesUpserted} affiliate products` +
      (result.agenciesUpserted ? `, ${result.agenciesUpserted} agency packages` : '');
  } catch (error) {
    console.error('Seed pricing defaults error:', error);
    req.session.errorMessage = 'Failed to seed defaults: ' + error.message;
  }
  res.redirect('/business/pricing');
});

router.get('/pricing', async (req, res) => {
  try {
    const [modelsResult, featuresResult] = await Promise.all([
      db.query('SELECT * FROM price_models ORDER BY sort_order ASC, name ASC'),
      db.query('SELECT * FROM pricing_features ORDER BY category_sort_order ASC, sort_order ASC')
    ]);
    const categories = {};
    featuresResult.rows.forEach(f => {
      if (!categories[f.category_name]) categories[f.category_name] = [];
      categories[f.category_name].push(f);
    });
    res.render('business/pricing/list', {
      title: 'Packages - WTS Admin',
      models: modelsResult.rows,
      features: featuresResult.rows,
      categories,
      currentPage: 'pricing'
    });
  } catch (error) {
    res.render('business/pricing/list', {
      title: 'Packages - WTS Admin',
      models: [],
      features: [],
      categories: {},
      currentPage: 'pricing',
      error: 'Failed to load packages'
    });
  }
});

router.get('/pricing/new', async (req, res) => {
  try {
    const featuresResult = await db.query('SELECT * FROM pricing_features WHERE status = $1 ORDER BY category_sort_order ASC, sort_order ASC', ['active']);
    const plansResult = await db.query('SELECT id, name FROM price_models ORDER BY name ASC');
    res.render('business/pricing/form', {
      title: 'New Pricing Package - WTS Admin',
      model: null,
      allFeatures: featuresResult.rows,
      allPlans: plansResult.rows,
      currentPage: 'pricing'
    });
  } catch (error) {
    res.render('business/pricing/form', {
      title: 'New Pricing Package - WTS Admin',
      model: null,
      allFeatures: [],
      allPlans: [],
      currentPage: 'pricing',
      error: 'Failed to load form data'
    });
  }
});

router.post('/pricing', async (req, res) => {
  try {
    const {
      name, slug, description, type, base_price, billing_cycle, status,
      highlight, badge_text, annual_discount_pct, sort_order,
      cta_text, cta_url, icon_class, upsell_text, upsell_target_id,
      pay_as_you_go_text, trial_days, currency,
      stripe_price_id_monthly, stripe_price_id_yearly
    } = req.body;

    // Build features JSONB from checkbox inputs (feature_<key> = "true")
    // Note: express.urlencoded({ extended: true }) parses duplicate keys as arrays
    // e.g. hidden "false" + checked checkbox "true" → ['false', 'true']
    const features = {};
    Object.keys(req.body).forEach(key => {
      if (key.startsWith('feature_')) {
        const featureKey = key.replace('feature_', '');
        const val = req.body[key];
        features[featureKey] = Array.isArray(val) ? val.includes('true') : val === 'true';
      }
    });

    const isHighlight = Array.isArray(highlight) ? highlight.includes('true') : highlight === 'true';
    const modelSlug = slug || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

    await db.query(
      `INSERT INTO price_models (
        name, slug, description, type, base_price, billing_cycle, features, status,
        highlight, badge_text, annual_discount_pct, sort_order,
        cta_text, cta_url, icon_class, upsell_text, upsell_target_id,
        pay_as_you_go_text, trial_days, currency,
        stripe_price_id_monthly, stripe_price_id_yearly
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
      [
        name, modelSlug, description, type, base_price || null, billing_cycle || 'monthly',
        JSON.stringify(features), status || 'active',
        isHighlight, badge_text || null,
        parseInt(annual_discount_pct) || 20, parseInt(sort_order) || 0,
        cta_text || 'Choose Plan', cta_url || null, icon_class || null,
        upsell_text || null, upsell_target_id || null,
        pay_as_you_go_text || null, parseInt(trial_days) || 0, currency || 'USD',
        stripe_price_id_monthly || null, stripe_price_id_yearly || null
      ]
    );
    req.session.successMessage = 'Pricing package created successfully';
    res.redirect('/business/pricing');
  } catch (error) {
    console.error('Create pricing package error:', error);
    req.session.errorMessage = 'Failed to create pricing package: ' + error.message;
    res.redirect('/business/pricing/new');
  }
});

router.get('/pricing/:id/edit', async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM price_models WHERE id = $1', [req.params.id]);
    if (result.rows.length === 0) {
      return res.redirect('/business/pricing');
    }
    const featuresResult = await db.query('SELECT * FROM pricing_features WHERE status = $1 ORDER BY category_sort_order ASC, sort_order ASC', ['active']);
    const plansResult = await db.query('SELECT id, name FROM price_models WHERE id != $1 ORDER BY name ASC', [req.params.id]);
    res.render('business/pricing/form', {
      title: 'Edit Pricing Package - WTS Admin',
      model: result.rows[0],
      allFeatures: featuresResult.rows,
      allPlans: plansResult.rows,
      currentPage: 'pricing'
    });
  } catch (error) {
    res.redirect('/business/pricing');
  }
});

router.post('/pricing/:id', async (req, res) => {
  try {
    const {
      name, slug, description, type, base_price, billing_cycle, status,
      highlight, badge_text, annual_discount_pct, sort_order,
      cta_text, cta_url, icon_class, upsell_text, upsell_target_id,
      pay_as_you_go_text, trial_days, currency,
      stripe_price_id_monthly, stripe_price_id_yearly
    } = req.body;

    // Build features JSONB from checkbox inputs
    // Note: express.urlencoded({ extended: true }) parses duplicate keys as arrays
    const features = {};
    Object.keys(req.body).forEach(key => {
      if (key.startsWith('feature_')) {
        const featureKey = key.replace('feature_', '');
        const val = req.body[key];
        features[featureKey] = Array.isArray(val) ? val.includes('true') : val === 'true';
      }
    });

    const isHighlight = Array.isArray(highlight) ? highlight.includes('true') : highlight === 'true';
    const modelSlug = slug || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

    await db.query(
      `UPDATE price_models SET
        name=$1, slug=$2, description=$3, type=$4, base_price=$5, billing_cycle=$6,
        features=$7, status=$8, highlight=$9, badge_text=$10,
        annual_discount_pct=$11, sort_order=$12, cta_text=$13, cta_url=$14,
        icon_class=$15, upsell_text=$16, upsell_target_id=$17,
        pay_as_you_go_text=$18, trial_days=$19, currency=$20,
        stripe_price_id_monthly=$21, stripe_price_id_yearly=$22,
        updated_at=CURRENT_TIMESTAMP
      WHERE id=$23`,
      [
        name, modelSlug, description, type, base_price || null, billing_cycle || 'monthly',
        JSON.stringify(features), status, isHighlight, badge_text || null,
        parseInt(annual_discount_pct) || 20, parseInt(sort_order) || 0,
        cta_text || 'Choose Plan', cta_url || null, icon_class || null,
        upsell_text || null, upsell_target_id || null,
        pay_as_you_go_text || null, parseInt(trial_days) || 0, currency || 'USD',
        stripe_price_id_monthly || null, stripe_price_id_yearly || null,
        req.params.id
      ]
    );
    req.session.successMessage = 'Pricing package updated successfully';
    res.redirect('/business/pricing');
  } catch (error) {
    req.session.errorMessage = 'Failed to update pricing package';
    res.redirect(`/business/pricing/${req.params.id}/edit`);
  }
});

router.post('/pricing/:id/delete', async (req, res) => {
  try {
    await db.query('DELETE FROM price_models WHERE id = $1', [req.params.id]);
    req.session.successMessage = 'Pricing package deleted successfully';
  } catch (error) {
    req.session.errorMessage = 'Failed to delete pricing package';
  }
  res.redirect('/business/pricing');
});

// ==================== PRICING FEATURES CATALOG ====================

router.get('/pricing-features', (req, res) => {
  res.redirect('/business/pricing?tab=features');
});

router.get('/pricing-features/new', (req, res) => {
  res.render('business/pricing/features-form', {
    title: 'New Pricing Feature - WTS Admin',
    feature: null,
    currentPage: 'pricing'
  });
});

router.post('/pricing-features', async (req, res) => {
  try {
    const { category_name, category_icon, feature_key, feature_name, feature_description, sort_order, category_sort_order, status } = req.body;

    await db.query(
      `INSERT INTO pricing_features (category_name, category_icon, feature_key, feature_name, feature_description, sort_order, category_sort_order, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [category_name, category_icon || 'fas fa-cog', feature_key, feature_name, feature_description || null,
       parseInt(sort_order) || 0, parseInt(category_sort_order) || 0, status || 'active']
    );
    req.session.successMessage = 'Pricing feature created successfully';
    res.redirect('/business/pricing?tab=features');
  } catch (error) {
    console.error('Create pricing feature error:', error);
    res.render('business/pricing/features-form', {
      title: 'New Pricing Feature - WTS Admin',
      feature: req.body,
      currentPage: 'pricing',
      error: 'Failed to create pricing feature. ' + (error.detail || error.message)
    });
  }
});

router.get('/pricing-features/:id/edit', async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM pricing_features WHERE id = $1', [req.params.id]);
    if (result.rows.length === 0) {
      return res.redirect('/business/pricing?tab=features');
    }
    res.render('business/pricing/features-form', {
      title: 'Edit Pricing Feature - WTS Admin',
      feature: result.rows[0],
      currentPage: 'pricing'
    });
  } catch (error) {
    res.redirect('/business/pricing?tab=features');
  }
});

router.post('/pricing-features/:id', async (req, res) => {
  try {
    const { category_name, category_icon, feature_key, feature_name, feature_description, sort_order, category_sort_order, status } = req.body;

    await db.query(
      `UPDATE pricing_features SET category_name=$1, category_icon=$2, feature_key=$3, feature_name=$4,
       feature_description=$5, sort_order=$6, category_sort_order=$7, status=$8, updated_at=CURRENT_TIMESTAMP
       WHERE id=$9`,
      [category_name, category_icon || 'fas fa-cog', feature_key, feature_name, feature_description || null,
       parseInt(sort_order) || 0, parseInt(category_sort_order) || 0, status, req.params.id]
    );
    req.session.successMessage = 'Pricing feature updated successfully';
    res.redirect('/business/pricing?tab=features');
  } catch (error) {
    req.session.errorMessage = 'Failed to update pricing feature';
    res.redirect(`/business/pricing-features/${req.params.id}/edit`);
  }
});

router.post('/pricing-features/:id/delete', async (req, res) => {
  try {
    await db.query('DELETE FROM pricing_features WHERE id = $1', [req.params.id]);
    req.session.successMessage = 'Pricing feature deleted successfully';
  } catch (error) {
    req.session.errorMessage = 'Failed to delete pricing feature';
  }
  res.redirect('/business/pricing?tab=features');
});

// ==================== FINANCE BOARD ====================

router.get('/finance', async (req, res) => {
  try {
    const board = await finance.loadBoard(req.query.tab);
    let health = {};
    if (board.tab === 'stripe' || board.tab === 'overview') {
      try {
        health = await loadPaymentsHealth();
      } catch (e) {
        console.warn('Stripe health for finance board failed:', e.message);
      }
    }
    res.render('business/finance/board', {
      title: 'Finance - WTS Admin',
      currentPage: 'finance',
      user: req.user,
      ...board,
      ...health,
    });
  } catch (error) {
    console.error('Finance board error:', error);
    res.status(500).send('Failed to load the finance board');
  }
});

router.post('/finance/sync', async (req, res) => {
  try {
    await finance.backfillFromCms();
    const result = await finance.syncFromStripe();
    if (result.ok) {
      req.session.successMessage = 'Finance board synced with Stripe.';
    } else {
      req.session.errorMessage = result.errors[0] || 'Stripe sync finished with errors.';
    }
  } catch (error) {
    console.error('Finance sync error:', error);
    req.session.errorMessage = 'Could not sync the finance board.';
  }
  res.redirect('/business/finance');
});

router.get('/finance/invoices/:id', async (req, res) => {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) {
    return res.status(404).send('Invoice not found');
  }
  try {
    const detail = await finance.loadInvoice(req.params.id);
    if (!detail) return res.status(404).send('Invoice not found');
    res.render('business/finance/invoice', {
      title: `${detail.invoice.invoice_number || 'Invoice'} - WTS Admin`,
      currentPage: 'finance',
      user: req.user,
      ...detail,
    });
  } catch (error) {
    console.error('Finance invoice error:', error);
    res.status(500).send('Failed to load the invoice');
  }
});

router.post('/finance/invoices/:id/status', async (req, res) => {
  try {
    const actor = req.user && req.user.email ? req.user.email : 'admin';
    await finance.setInvoiceStatus(req.params.id, req.body.status, actor);
    req.session.successMessage = 'Invoice status updated.';
  } catch (error) {
    req.session.errorMessage = error.message || 'Could not update the invoice.';
  }
  res.redirect('/business/finance/invoices/' + req.params.id);
});

module.exports = router;
