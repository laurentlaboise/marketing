/**
 * Invoices and receipts for admin orders.
 * An invoice is issued as soon as the order exists. A receipt is issued
 * only after the payment is completed. Stripe checkout details are copied
 * onto the order so the receipt keeps a durable payment record.
 */

const db = require('../../database/db');

const SELLER = {
  name: 'Laboise eworker Laos enterprise',
  brand: 'WordsThatSells.com',
  taxId: '275618471000',
  regId: '08/04 – 000001253',
  address: '20 Rue Samsenthai, Vientiane, Lao People\'s Democratic Republic',
  email: 'legal@wordsthatsells.com',
  site: 'https://wordsthatsells.com',
};

function getStripe() {
  if (!process.env.STRIPE_SECRET_KEY) return null;
  return require('stripe')(process.env.STRIPE_SECRET_KEY);
}

function documentNumber(prefix, year, sequence) {
  return `${prefix}-${year}-${String(sequence).padStart(6, '0')}`;
}

function yearOf(value) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return new Date().getUTCFullYear();
  return date.getUTCFullYear();
}

function customerLabel(order) {
  const email = String(order.customer_email || '');
  if (!email || /@(checkout\.com|bcel\.qr)$/.test(email)) return order.customer_name || 'Customer';
  return order.customer_name ? `${order.customer_name} · ${email}` : email;
}

function paymentMethodLabel(order) {
  return order.payment_method === 'bcel_qr' ? 'BCEL OnePay' : 'Stripe';
}

function canIssueReceipt(order) {
  return Boolean(order && order.status === 'completed');
}

function stripeSessionOutcome(session) {
  if (!session) return null;
  if (session.payment_status && session.payment_status !== 'unpaid') return 'completed';
  if (session.status === 'expired') return 'expired';
  return null;
}

async function nextNumber(sequenceName, prefix, when) {
  const result = await db.query(`SELECT nextval($1) AS n`, [sequenceName]);
  return documentNumber(prefix, yearOf(when), Number(result.rows[0].n));
}

async function loadOrder(orderId) {
  const result = await db.query(
    `SELECT o.*, p.name AS product_name, p.slug AS product_slug
     FROM orders o
     LEFT JOIN products p ON o.product_id = p.id
     WHERE o.id = $1`,
    [orderId]
  );
  return result.rows[0] || null;
}

async function ensureInvoice(orderId) {
  const order = await loadOrder(orderId);
  if (!order) return null;
  if (order.invoice_number) return order;
  const invoiceNumber = await nextNumber('order_invoice_seq', 'INV', order.created_at);
  const updated = await db.query(
    `UPDATE orders
     SET invoice_number = $1,
         invoiced_at = COALESCE(invoiced_at, created_at, CURRENT_TIMESTAMP),
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $2 AND invoice_number IS NULL
     RETURNING id`,
    [invoiceNumber, orderId]
  );
  if (!updated.rows[0]) return loadOrder(orderId);
  return loadOrder(orderId);
}

async function ensureReceipt(orderId) {
  const order = await ensureInvoice(orderId);
  if (!order || !canIssueReceipt(order)) return order;
  if (order.receipt_number) return order;
  const receiptNumber = await nextNumber('order_receipt_seq', 'RCT', order.updated_at || order.created_at);
  await db.query(
    `UPDATE orders
     SET receipt_number = $1,
         receipt_issued_at = COALESCE(receipt_issued_at, CURRENT_TIMESTAMP),
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $2 AND receipt_number IS NULL AND status = 'completed'`,
    [receiptNumber, orderId]
  );
  return loadOrder(orderId);
}

async function applyStripeSession(session) {
  if (!session || !session.id) return [];
  const intent = session.payment_intent && typeof session.payment_intent === 'object'
    ? session.payment_intent
    : null;
  const charge = intent && intent.latest_charge && typeof intent.latest_charge === 'object'
    ? intent.latest_charge
    : null;
  const paymentIntentId = intent
    ? intent.id
    : (typeof session.payment_intent === 'string' ? session.payment_intent : '');
  const outcome = stripeSessionOutcome(session);
  await db.query(
    `UPDATE orders
     SET stripe_payment_intent = COALESCE(NULLIF($1, ''), stripe_payment_intent),
         stripe_charge_id = COALESCE($2, stripe_charge_id),
         stripe_receipt_url = COALESCE($3, stripe_receipt_url),
         stripe_payment_status = COALESCE($4, stripe_payment_status),
         amount = COALESCE(amount, $5),
         customer_email = CASE
           WHEN customer_email IS NULL OR customer_email LIKE '%@checkout.com' THEN COALESCE($6, customer_email)
           ELSE customer_email
         END,
         customer_name = COALESCE(NULLIF(customer_name, ''), $7, customer_name),
         status = CASE
           WHEN $8 = 'completed' AND status IN ('pending', 'awaiting_payment') THEN 'completed'
           WHEN $8 = 'expired' AND status = 'pending' THEN 'expired'
           ELSE status
         END,
         updated_at = CURRENT_TIMESTAMP
     WHERE stripe_session_id = $9`,
    [
      paymentIntentId || '',
      charge ? charge.id : null,
      charge && charge.receipt_url ? charge.receipt_url : null,
      session.payment_status || null,
      session.amount_total != null ? session.amount_total / 100 : null,
      (session.customer_details && session.customer_details.email) || session.customer_email || null,
      (session.customer_details && session.customer_details.name) || null,
      outcome,
      session.id,
    ]
  );
  const result = await db.query('SELECT id FROM orders WHERE stripe_session_id = $1', [session.id]);
  return result.rows.map((row) => row.id);
}

async function syncStripePayment(order) {
  if (!order || order.payment_method === 'bcel_qr' || !order.stripe_session_id) return order;
  const stripe = getStripe();
  if (!stripe) return order;
  try {
    const session = await stripe.checkout.sessions.retrieve(order.stripe_session_id, {
      expand: ['payment_intent.latest_charge'],
    });
    await applyStripeSession(session);
  } catch (error) {
    console.warn('Stripe payment record sync failed:', error.message);
  }
  return loadOrder(order.id);
}

async function syncStripeSession(sessionId) {
  if (!sessionId) return [];
  const stripe = getStripe();
  if (!stripe) return [];
  try {
    const session = await stripe.checkout.sessions.retrieve(sessionId, {
      expand: ['payment_intent.latest_charge'],
    });
    const orderIds = await applyStripeSession(session);
    for (const orderId of orderIds) {
      await issueDocumentsForOrder(orderId);
    }
    return orderIds;
  } catch (error) {
    console.warn('Stripe session sync failed:', error.message);
    return [];
  }
}

async function reconcilePendingStripeOrders(limit = 50) {
  const result = await db.query(
    `SELECT DISTINCT stripe_session_id
     FROM orders
     WHERE payment_method = 'stripe'
       AND status = 'pending'
       AND stripe_session_id IS NOT NULL
     ORDER BY stripe_session_id
     LIMIT $1`,
    [limit]
  );
  for (const row of result.rows) {
    await syncStripeSession(row.stripe_session_id);
  }
}

async function issueDocumentsForOrder(orderId, { syncStripe = false } = {}) {
  let order = await ensureInvoice(orderId);
  if (!order) return null;
  if (syncStripe) order = await syncStripePayment(order);
  if (canIssueReceipt(order)) order = await ensureReceipt(orderId);
  return order;
}

async function issueDocumentsForSession(sessionId) {
  if (!sessionId) return [];
  const result = await db.query('SELECT id FROM orders WHERE stripe_session_id = $1', [sessionId]);
  const issued = [];
  for (const row of result.rows) {
    issued.push(await issueDocumentsForOrder(row.id, { syncStripe: true }));
  }
  return issued;
}

async function backfillRecentDocuments(limit = 200) {
  const result = await db.query(
    `SELECT id FROM orders
     WHERE invoice_number IS NULL
        OR (status = 'completed' AND receipt_number IS NULL)
     ORDER BY created_at DESC
     LIMIT $1`,
    [limit]
  );
  for (const row of result.rows) {
    try {
      await issueDocumentsForOrder(row.id);
    } catch (error) {
      console.warn('Billing document backfill failed:', error.message);
    }
  }
}

async function checkStripeConnection() {
  const key = process.env.STRIPE_SECRET_KEY || '';
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET || '';
  const status = {
    keyPresent: Boolean(key),
    webhookSecretPresent: Boolean(webhookSecret),
    apiReachable: false,
    livemode: null,
    accountName: null,
    error: null,
  };
  const stripe = getStripe();
  if (!stripe) {
    status.error = 'Stripe secret key is missing';
    return status;
  }
  try {
    const balance = await stripe.balance.retrieve();
    status.apiReachable = true;
    status.livemode = Boolean(balance.livemode);
  } catch (error) {
    status.error = error.message || 'Stripe API request failed';
  }
  return status;
}

module.exports = {
  SELLER,
  documentNumber,
  customerLabel,
  paymentMethodLabel,
  canIssueReceipt,
  stripeSessionOutcome,
  loadOrder,
  ensureInvoice,
  ensureReceipt,
  syncStripePayment,
  syncStripeSession,
  reconcilePendingStripeOrders,
  issueDocumentsForOrder,
  issueDocumentsForSession,
  backfillRecentDocuments,
  checkStripeConnection,
};
