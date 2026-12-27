/**
 * Financial board: one CMS view of customers, invoices, catalog, quotes,
 * subscriptions, settlement, and the ledger. Orders stay the sales record;
 * this module turns them into billing objects and pulls Stripe in when
 * the secret key can reach the API.
 */

const crypto = require('crypto');
const db = require('../../database/db');
const billingDocuments = require('./billing-documents');

const INVOICE_STATUSES = ['draft', 'open', 'paid', 'uncollectible', 'void'];
const TABS = ['overview', 'invoices', 'recurring', 'quotes', 'adjustments', 'ledger', 'stripe'];
const ZERO_DECIMAL = new Set(['lak', 'jpy', 'vnd', 'krw']);

function getStripe() {
  if (!process.env.STRIPE_SECRET_KEY) return null;
  return require('stripe')(process.env.STRIPE_SECRET_KEY);
}

function moneyFromStripe(amount, currency) {
  if (amount == null) return null;
  const code = String(currency || 'usd').toLowerCase();
  return ZERO_DECIMAL.has(code) ? Number(amount) : Number(amount) / 100;
}

function invoiceStatusFromOrder(order) {
  if (!order) return 'draft';
  if (order.status === 'completed') return 'paid';
  if (order.status === 'cancelled') return 'void';
  if (order.status === 'expired') return 'uncollectible';
  if (order.status === 'pending' || order.status === 'awaiting_payment') return 'open';
  return 'draft';
}

function collectionMethodFromOrder(order) {
  return order && order.payment_method === 'bcel_qr' ? 'send_invoice' : 'charge_automatically';
}

function invoiceStatusFromStripe(status) {
  if (status === 'paid') return 'paid';
  if (status === 'void') return 'void';
  if (status === 'uncollectible') return 'uncollectible';
  if (status === 'draft') return 'draft';
  return 'open';
}

function isDunning(invoice) {
  return Boolean(
    invoice
    && invoice.status === 'open'
    && (Number(invoice.attempt_count) > 0 || invoice.next_payment_attempt)
  );
}

function ledgerPair({ debitAccount, creditAccount, amount, currency, description, sourceType, sourceId, occurredAt }) {
  const value = Number(amount) || 0;
  const group = crypto.randomUUID();
  const when = occurredAt || new Date();
  return [
    { entry_group: group, account: debitAccount, debit: value, credit: 0, currency, description, source_type: sourceType, source_id: sourceId, occurred_at: when },
    { entry_group: group, account: creditAccount, debit: 0, credit: value, currency, description, source_type: sourceType, source_id: sourceId, occurred_at: when },
  ];
}

async function audit(entityType, entityId, action, details = {}, actor = 'system') {
  try {
    await db.query(
      `INSERT INTO finance_audit_log (entity_type, entity_id, action, actor, details)
       VALUES ($1, $2, $3, $4, $5)`,
      [entityType, entityId ? String(entityId) : null, action, actor, details]
    );
  } catch (error) {
    console.warn('Finance audit write failed:', error.message);
  }
}

async function postLedger(lines) {
  for (const line of lines) {
    try {
      await db.query(
        `INSERT INTO finance_ledger
           (entry_group, account, debit, credit, currency, description, source_type, source_id, occurred_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT DO NOTHING`,
        [
          line.entry_group,
          line.account,
          line.debit,
          line.credit,
          String(line.currency || 'USD').toUpperCase(),
          line.description,
          line.source_type,
          line.source_id,
          line.occurred_at,
        ]
      );
    } catch (error) {
      if (error.code !== '23505') console.warn('Finance ledger write failed:', error.message);
    }
  }
}

async function ensureFinanceCustomer({ customerId, email, name, company, phone, stripeCustomerId, billing, paymentMethod, metadata }) {
  const normalizedEmail = email ? String(email).trim().toLowerCase() : null;
  let existing = null;
  if (stripeCustomerId) {
    existing = (await db.query('SELECT * FROM finance_customers WHERE stripe_customer_id = $1', [stripeCustomerId])).rows[0];
  }
  if (!existing && customerId) {
    existing = (await db.query('SELECT * FROM finance_customers WHERE customer_id = $1', [customerId])).rows[0];
  }
  if (!existing && normalizedEmail) {
    existing = (await db.query(
      'SELECT * FROM finance_customers WHERE lower(email) = $1 ORDER BY created_at ASC LIMIT 1',
      [normalizedEmail]
    )).rows[0];
  }

  const brand = paymentMethod && paymentMethod.brand ? paymentMethod.brand : null;
  const last4 = paymentMethod && paymentMethod.last4 ? paymentMethod.last4 : null;
  const line1 = billing && billing.line1 ? billing.line1 : null;
  const city = billing && billing.city ? billing.city : null;
  const country = billing && billing.country ? billing.country : null;

  if (existing) {
    const updated = await db.query(
      `UPDATE finance_customers SET
         customer_id = COALESCE($1, customer_id),
         stripe_customer_id = COALESCE($2, stripe_customer_id),
         email = COALESCE($3, email),
         name = COALESCE($4, name),
         company = COALESCE($5, company),
         phone = COALESCE($6, phone),
         billing_line1 = COALESCE($7, billing_line1),
         billing_city = COALESCE($8, billing_city),
         billing_country = COALESCE($9, billing_country),
         payment_method_brand = COALESCE($10, payment_method_brand),
         payment_method_last4 = COALESCE($11, payment_method_last4),
         metadata = COALESCE(metadata, '{}'::jsonb) || $12::jsonb,
         updated_at = CURRENT_TIMESTAMP
       WHERE id = $13
       RETURNING *`,
      [
        customerId || null,
        stripeCustomerId || null,
        normalizedEmail,
        name || null,
        company || null,
        phone || null,
        line1,
        city,
        country,
        brand,
        last4,
        JSON.stringify(metadata || {}),
        existing.id,
      ]
    );
    return updated.rows[0];
  }

  const inserted = await db.query(
    `INSERT INTO finance_customers
       (customer_id, stripe_customer_id, email, name, company, phone,
        billing_line1, billing_city, billing_country,
        payment_method_brand, payment_method_last4, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     RETURNING *`,
    [
      customerId || null,
      stripeCustomerId || null,
      normalizedEmail,
      name || null,
      company || null,
      phone || null,
      line1,
      city,
      country,
      brand,
      last4,
      JSON.stringify(metadata || {}),
    ]
  );
  await audit('customer', inserted.rows[0].id, 'created', { email: normalizedEmail });
  return inserted.rows[0];
}

async function replaceInvoiceItems(invoiceId, items) {
  await db.query('DELETE FROM finance_invoice_items WHERE invoice_id = $1', [invoiceId]);
  for (const item of items) {
    await db.query(
      `INSERT INTO finance_invoice_items
         (invoice_id, product_id, description, quantity, unit_amount, amount, tax_amount, discount_amount, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        invoiceId,
        item.product_id || null,
        item.description || 'Item',
        item.quantity || 1,
        item.unit_amount,
        item.amount,
        item.tax_amount || 0,
        item.discount_amount || 0,
        JSON.stringify(item.metadata || {}),
      ]
    );
  }
}

async function settlePaidInvoice(invoice) {
  if (!invoice || invoice.status !== 'paid' || invoice.total == null) return;
  const currency = invoice.currency || 'USD';
  await postLedger(ledgerPair({
    debitAccount: invoice.collection_method === 'send_invoice' ? 'bank_bcel' : 'stripe_clearing',
    creditAccount: 'revenue',
    amount: invoice.total,
    currency,
    description: `Invoice ${invoice.invoice_number || invoice.id} paid`,
    sourceType: 'invoice_paid',
    sourceId: invoice.id,
    occurredAt: invoice.updated_at || invoice.issue_date,
  }));
}

async function upsertInvoiceFromOrder(orderId) {
  const order = await billingDocuments.issueDocumentsForOrder(orderId);
  if (!order) return null;

  const financeCustomer = await ensureFinanceCustomer({
    customerId: order.customer_id || null,
    email: order.customer_email,
    name: order.customer_name,
    metadata: { cms_order_id: order.id },
  });

  const status = invoiceStatusFromOrder(order);
  const collection = collectionMethodFromOrder(order);
  const total = order.amount != null ? Number(order.amount) : null;
  const paid = status === 'paid' ? total : 0;
  const due = status === 'paid' || status === 'void' || status === 'uncollectible' ? 0 : total;
  const metadata = {
    cms_order_id: order.id,
    cms_customer_id: order.customer_id || null,
    product_id: order.product_id || null,
    sku: order.sku || null,
    stripe_session_id: order.stripe_session_id || null,
  };

  const existing = (await db.query('SELECT * FROM finance_invoices WHERE order_id = $1', [order.id])).rows[0];
  let invoice;
  if (existing) {
    const updated = await db.query(
      `UPDATE finance_invoices SET
         invoice_number = COALESCE($1, invoice_number),
         customer_id = COALESCE($2, customer_id),
         finance_customer_id = COALESCE($3, finance_customer_id),
         stripe_payment_intent = COALESCE($4, stripe_payment_intent),
         stripe_charge_id = COALESCE($5, stripe_charge_id),
         status = CASE WHEN stripe_invoice_id IS NULL THEN $6 ELSE status END,
         collection_method = $7,
         currency = COALESCE($8, currency),
         issue_date = COALESCE(issue_date, $9),
         due_date = COALESCE(due_date, $9),
         subtotal = COALESCE($10, subtotal),
         total = COALESCE($10, total),
         amount_paid = CASE WHEN $6 = 'paid' THEN COALESCE($10, amount_paid) ELSE amount_paid END,
         amount_due = CASE WHEN $6 IN ('paid', 'void', 'uncollectible') THEN 0 ELSE COALESCE($10, amount_due) END,
         receipt_number = COALESCE($11, receipt_number),
         receipt_url = COALESCE($12, receipt_url),
         metadata = COALESCE(metadata, '{}'::jsonb) || $13::jsonb,
         updated_at = CURRENT_TIMESTAMP
       WHERE id = $14
       RETURNING *`,
      [
        order.invoice_number,
        order.customer_id || null,
        financeCustomer.id,
        order.stripe_payment_intent || null,
        order.stripe_charge_id || null,
        status,
        collection,
        order.currency || 'USD',
        order.invoiced_at || order.created_at,
        total,
        order.receipt_number || null,
        order.stripe_receipt_url || null,
        JSON.stringify(metadata),
        existing.id,
      ]
    );
    invoice = updated.rows[0];
    if (existing.status !== invoice.status) {
      await audit('invoice', invoice.id, 'status_changed', { from: existing.status, to: invoice.status });
    }
  } else {
    const inserted = await db.query(
      `INSERT INTO finance_invoices
         (invoice_number, customer_id, finance_customer_id, order_id,
          stripe_payment_intent, stripe_charge_id, status, collection_method, currency,
          issue_date, due_date, payment_terms, subtotal, total, amount_paid, amount_due,
          receipt_number, receipt_url, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,'Due on receipt',$11,$11,$12,$13,$14,$15,$16)
       RETURNING *`,
      [
        order.invoice_number,
        order.customer_id || null,
        financeCustomer.id,
        order.id,
        order.stripe_payment_intent || null,
        order.stripe_charge_id || null,
        status,
        collection,
        order.currency || 'USD',
        order.invoiced_at || order.created_at,
        total,
        paid,
        due,
        order.receipt_number || null,
        order.stripe_receipt_url || null,
        JSON.stringify(metadata),
      ]
    );
    invoice = inserted.rows[0];
    await audit('invoice', invoice.id, 'created', { invoice_number: invoice.invoice_number, order_id: order.id });
  }

  const quantity = order.quantity || 1;
  const unit = order.unit_price != null ? Number(order.unit_price) : (total != null ? total / quantity : null);
  await replaceInvoiceItems(invoice.id, [{
    product_id: order.product_id,
    description: order.product_name || (order.metadata && order.metadata.title) || order.sku || 'Order item',
    quantity,
    unit_amount: unit,
    amount: total,
    metadata: { sku: order.sku || null },
  }]);

  await settlePaidInvoice(invoice);
  return invoice;
}

async function backfillFromCms(limit = 300) {
  const customers = await db.query(
    `SELECT id, email, name, company, phone FROM customers ORDER BY created_at DESC LIMIT $1`,
    [limit]
  );
  for (const customer of customers.rows) {
    await ensureFinanceCustomer({
      customerId: customer.id,
      email: customer.email,
      name: customer.name,
      company: customer.company,
      phone: customer.phone,
      metadata: { cms_customer_id: customer.id },
    });
  }

  const orders = await db.query(
    `SELECT id FROM orders ORDER BY created_at DESC LIMIT $1`,
    [limit]
  );
  for (const row of orders.rows) {
    try {
      await upsertInvoiceFromOrder(row.id);
    } catch (error) {
      console.warn('Finance invoice backfill failed:', error.message);
    }
  }

  const quotes = await db.query(
    `SELECT s.customer_id, s.product_id, s.quote_requested_at, s.quantity, s.billing_period,
            c.email, c.name, p.name AS product_name, p.price, p.currency
     FROM saved_services s
     JOIN customers c ON c.id = s.customer_id
     LEFT JOIN products p ON p.id = s.product_id
     WHERE s.quote_requested_at IS NOT NULL
     ORDER BY s.quote_requested_at DESC
     LIMIT $1`,
    [limit]
  );
  for (const quote of quotes.rows) {
    const financeCustomer = await ensureFinanceCustomer({
      customerId: quote.customer_id,
      email: quote.email,
      name: quote.name,
    });
    const key = `cms-quote:${quote.customer_id}:${quote.product_id}`;
    const existing = await db.query(
      `SELECT id FROM finance_quotes WHERE metadata->>'cms_key' = $1`,
      [key]
    );
    if (existing.rows[0]) continue;
    await db.query(
      `INSERT INTO finance_quotes
         (quote_number, customer_id, finance_customer_id, status, currency, amount, description, metadata, created_at)
       VALUES ($1, $2, $3, 'open', $4, $5, $6, $7, $8)`,
      [
        null,
        quote.customer_id,
        financeCustomer.id,
        quote.currency || 'USD',
        quote.price,
        quote.product_name || 'Quote request',
        JSON.stringify({
          cms_key: key,
          product_id: quote.product_id,
          quantity: quote.quantity || 1,
          billing_period: quote.billing_period || null,
        }),
        quote.quote_requested_at,
      ]
    );
    await audit('quote', key, 'created', { product: quote.product_name });
  }
}

async function safeStripe(label, fn, errors) {
  try {
    return await fn();
  } catch (error) {
    errors.push(`${label}: ${error.message}`);
    return null;
  }
}

function stripePaymentMethod(customer) {
  const pm = customer && customer.invoice_settings && customer.invoice_settings.default_payment_method;
  if (pm && typeof pm === 'object' && pm.card) {
    return { brand: pm.card.brand, last4: pm.card.last4 };
  }
  return null;
}

async function upsertStripeInvoice(stripeInvoice) {
  if (!stripeInvoice || !stripeInvoice.id) return null;
  const currency = (stripeInvoice.currency || 'usd').toUpperCase();
  const financeCustomer = stripeInvoice.customer
    ? await ensureFinanceCustomer({
      stripeCustomerId: typeof stripeInvoice.customer === 'string' ? stripeInvoice.customer : stripeInvoice.customer.id,
      email: stripeInvoice.customer_email,
      name: stripeInvoice.customer_name,
    })
    : null;
  const status = invoiceStatusFromStripe(stripeInvoice.status);
  const total = moneyFromStripe(stripeInvoice.total, stripeInvoice.currency);
  const tax = moneyFromStripe(stripeInvoice.tax, stripeInvoice.currency) || 0;
  const discount = Array.isArray(stripeInvoice.total_discount_amounts)
    ? stripeInvoice.total_discount_amounts.reduce((sum, row) => sum + (moneyFromStripe(row.amount, stripeInvoice.currency) || 0), 0)
    : 0;
  const metadata = {
    ...(stripeInvoice.metadata || {}),
    stripe_invoice_id: stripeInvoice.id,
  };
  const existing = (await db.query(
    'SELECT * FROM finance_invoices WHERE stripe_invoice_id = $1',
    [stripeInvoice.id]
  )).rows[0];

  const values = [
    stripeInvoice.number || null,
    financeCustomer ? financeCustomer.id : null,
    stripeInvoice.payment_intent
      ? (typeof stripeInvoice.payment_intent === 'string' ? stripeInvoice.payment_intent : stripeInvoice.payment_intent.id)
      : null,
    stripeInvoice.charge
      ? (typeof stripeInvoice.charge === 'string' ? stripeInvoice.charge : stripeInvoice.charge.id)
      : null,
    status,
    stripeInvoice.collection_method || 'charge_automatically',
    currency,
    stripeInvoice.status_transitions && stripeInvoice.status_transitions.finalized_at
      ? new Date(stripeInvoice.status_transitions.finalized_at * 1000)
      : (stripeInvoice.created ? new Date(stripeInvoice.created * 1000) : new Date()),
    stripeInvoice.due_date ? new Date(stripeInvoice.due_date * 1000) : null,
    moneyFromStripe(stripeInvoice.subtotal, stripeInvoice.currency),
    tax,
    discount,
    total,
    moneyFromStripe(stripeInvoice.amount_paid, stripeInvoice.currency) || 0,
    moneyFromStripe(stripeInvoice.amount_due, stripeInvoice.currency) || 0,
    stripeInvoice.hosted_invoice_url || null,
    stripeInvoice.invoice_pdf || null,
    stripeInvoice.attempt_count || 0,
    stripeInvoice.next_payment_attempt ? new Date(stripeInvoice.next_payment_attempt * 1000) : null,
    JSON.stringify(metadata),
    stripeInvoice.id,
  ];

  let invoice;
  if (existing) {
    invoice = (await db.query(
      `UPDATE finance_invoices SET
         invoice_number = COALESCE($1, invoice_number),
         finance_customer_id = COALESCE($2, finance_customer_id),
         stripe_payment_intent = COALESCE($3, stripe_payment_intent),
         stripe_charge_id = COALESCE($4, stripe_charge_id),
         status = $5,
         collection_method = $6,
         currency = $7,
         issue_date = COALESCE($8, issue_date),
         due_date = COALESCE($9, due_date),
         subtotal = $10,
         tax_amount = $11,
         discount_amount = $12,
         total = $13,
         amount_paid = $14,
         amount_due = $15,
         hosted_invoice_url = COALESCE($16, hosted_invoice_url),
         invoice_pdf = COALESCE($17, invoice_pdf),
         attempt_count = $18,
         next_payment_attempt = $19,
         metadata = COALESCE(metadata, '{}'::jsonb) || $20::jsonb,
         updated_at = CURRENT_TIMESTAMP
       WHERE stripe_invoice_id = $21
       RETURNING *`,
      values
    )).rows[0];
    if (existing.status !== invoice.status) {
      await audit('invoice', invoice.id, 'status_changed', { from: existing.status, to: invoice.status, source: 'stripe' });
    }
  } else {
    invoice = (await db.query(
      `INSERT INTO finance_invoices
         (invoice_number, finance_customer_id, stripe_invoice_id, stripe_payment_intent, stripe_charge_id,
          status, collection_method, currency, issue_date, due_date, payment_terms,
          subtotal, tax_amount, discount_amount, total, amount_paid, amount_due,
          hosted_invoice_url, invoice_pdf, attempt_count, next_payment_attempt, metadata)
       VALUES ($1,$2,$21,$3,$4,$5,$6,$7,$8,$9,'Due on receipt',$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
       RETURNING *`,
      values
    )).rows[0];
    await audit('invoice', invoice.id, 'created', { stripe_invoice_id: stripeInvoice.id, source: 'stripe' });
  }

  const lines = (stripeInvoice.lines && stripeInvoice.lines.data) || [];
  if (lines.length) {
    await replaceInvoiceItems(invoice.id, lines.map((line) => ({
      description: line.description || 'Item',
      quantity: line.quantity || 1,
      unit_amount: moneyFromStripe(line.price && line.price.unit_amount, stripeInvoice.currency),
      amount: moneyFromStripe(line.amount, stripeInvoice.currency),
      tax_amount: Array.isArray(line.tax_amounts)
        ? line.tax_amounts.reduce((sum, row) => sum + (moneyFromStripe(row.amount, stripeInvoice.currency) || 0), 0)
        : 0,
      discount_amount: Array.isArray(line.discount_amounts)
        ? line.discount_amounts.reduce((sum, row) => sum + (moneyFromStripe(row.amount, stripeInvoice.currency) || 0), 0)
        : 0,
      metadata: line.metadata || {},
    })));
  }

  await settlePaidInvoice(invoice);
  return invoice;
}

async function syncFromStripe() {
  const stripe = getStripe();
  const errors = [];
  const summary = { customers: 0, invoices: 0, subscriptions: 0, quotes: 0, adjustments: 0, ledger: 0, modifiers: 0 };
  if (!stripe) {
    errors.push('Stripe secret key is missing');
    return { ok: false, summary, errors };
  }

  const customers = await safeStripe('customers', () => stripe.customers.list({
    limit: 50,
    expand: ['data.invoice_settings.default_payment_method'],
  }), errors);
  for (const customer of (customers && customers.data) || []) {
    await ensureFinanceCustomer({
      stripeCustomerId: customer.id,
      email: customer.email,
      name: customer.name,
      phone: customer.phone,
      billing: customer.address || {},
      paymentMethod: stripePaymentMethod(customer),
      metadata: { ...(customer.metadata || {}), stripe_customer_id: customer.id },
    });
    summary.customers += 1;
  }

  const invoices = await safeStripe('invoices', () => stripe.invoices.list({
    limit: 50,
    expand: ['data.lines'],
  }), errors);
  for (const invoice of (invoices && invoices.data) || []) {
    await upsertStripeInvoice(invoice);
    summary.invoices += 1;
  }

  const subscriptions = await safeStripe('subscriptions', () => stripe.subscriptions.list({
    limit: 50,
    status: 'all',
  }), errors);
  for (const sub of (subscriptions && subscriptions.data) || []) {
    const item = sub.items && sub.items.data && sub.items.data[0];
    const price = item && item.price;
    const financeCustomer = sub.customer
      ? await ensureFinanceCustomer({
        stripeCustomerId: typeof sub.customer === 'string' ? sub.customer : sub.customer.id,
      })
      : null;
    await db.query(
      `INSERT INTO finance_subscriptions
         (finance_customer_id, stripe_subscription_id, status, interval, amount, currency,
          current_period_start, current_period_end, cancel_at_period_end, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (stripe_subscription_id) DO UPDATE SET
         finance_customer_id = COALESCE(EXCLUDED.finance_customer_id, finance_subscriptions.finance_customer_id),
         status = EXCLUDED.status,
         interval = EXCLUDED.interval,
         amount = EXCLUDED.amount,
         currency = EXCLUDED.currency,
         current_period_start = EXCLUDED.current_period_start,
         current_period_end = EXCLUDED.current_period_end,
         cancel_at_period_end = EXCLUDED.cancel_at_period_end,
         metadata = EXCLUDED.metadata,
         updated_at = CURRENT_TIMESTAMP`,
      [
        financeCustomer ? financeCustomer.id : null,
        sub.id,
        sub.status,
        price && price.recurring ? price.recurring.interval : null,
        price ? moneyFromStripe(price.unit_amount, price.currency) : null,
        price && price.currency ? price.currency.toUpperCase() : 'USD',
        sub.current_period_start ? new Date(sub.current_period_start * 1000) : null,
        sub.current_period_end ? new Date(sub.current_period_end * 1000) : null,
        Boolean(sub.cancel_at_period_end),
        JSON.stringify(sub.metadata || {}),
      ]
    );
    summary.subscriptions += 1;
  }

  const quotes = await safeStripe('quotes', () => stripe.quotes.list({ limit: 50 }), errors);
  for (const quote of (quotes && quotes.data) || []) {
    const financeCustomer = quote.customer
      ? await ensureFinanceCustomer({
        stripeCustomerId: typeof quote.customer === 'string' ? quote.customer : quote.customer.id,
      })
      : null;
    await db.query(
      `INSERT INTO finance_quotes
         (quote_number, finance_customer_id, stripe_quote_id, status, currency, amount, description, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (stripe_quote_id) DO UPDATE SET
         status = EXCLUDED.status,
         amount = EXCLUDED.amount,
         description = EXCLUDED.description,
         metadata = EXCLUDED.metadata,
         updated_at = CURRENT_TIMESTAMP`,
      [
        quote.number || null,
        financeCustomer ? financeCustomer.id : null,
        quote.id,
        quote.status,
        (quote.currency || 'usd').toUpperCase(),
        moneyFromStripe(quote.amount_total, quote.currency),
        quote.description || quote.header || 'Stripe quote',
        JSON.stringify(quote.metadata || {}),
      ]
    );
    summary.quotes += 1;
  }

  const creditNotes = await safeStripe('credit_notes', () => stripe.creditNotes.list({ limit: 50 }), errors);
  for (const note of (creditNotes && creditNotes.data) || []) {
    await upsertAdjustment({
      kind: 'credit_note',
      stripeId: note.id,
      amount: moneyFromStripe(note.total, note.currency),
      currency: (note.currency || 'usd').toUpperCase(),
      status: note.status,
      reason: note.reason || note.memo || null,
      metadata: { stripe_invoice_id: note.invoice || null },
    });
    summary.adjustments += 1;
  }

  const refunds = await safeStripe('refunds', () => stripe.refunds.list({ limit: 50 }), errors);
  for (const refund of (refunds && refunds.data) || []) {
    await upsertAdjustment({
      kind: 'refund',
      stripeId: refund.id,
      chargeId: typeof refund.charge === 'string' ? refund.charge : (refund.charge && refund.charge.id),
      amount: moneyFromStripe(refund.amount, refund.currency),
      currency: (refund.currency || 'usd').toUpperCase(),
      status: refund.status,
      reason: refund.reason || null,
    });
    if (refund.status === 'succeeded') {
      await postLedger(ledgerPair({
        debitAccount: 'revenue',
        creditAccount: 'stripe_clearing',
        amount: moneyFromStripe(refund.amount, refund.currency),
        currency: (refund.currency || 'usd').toUpperCase(),
        description: `Refund ${refund.id}`,
        sourceType: 'refund',
        sourceId: refund.id,
        occurredAt: refund.created ? new Date(refund.created * 1000) : new Date(),
      }));
    }
    summary.adjustments += 1;
  }

  const disputes = await safeStripe('disputes', () => stripe.disputes.list({ limit: 50 }), errors);
  for (const dispute of (disputes && disputes.data) || []) {
    await upsertAdjustment({
      kind: 'dispute',
      stripeId: dispute.id,
      chargeId: typeof dispute.charge === 'string' ? dispute.charge : (dispute.charge && dispute.charge.id),
      amount: moneyFromStripe(dispute.amount, dispute.currency),
      currency: (dispute.currency || 'usd').toUpperCase(),
      status: dispute.status,
      reason: dispute.reason || null,
      evidenceDueBy: dispute.evidence_details && dispute.evidence_details.due_by
        ? new Date(dispute.evidence_details.due_by * 1000)
        : null,
    });
    summary.adjustments += 1;
  }

  const taxRates = await safeStripe('tax_rates', () => stripe.taxRates.list({ limit: 50 }), errors);
  for (const rate of (taxRates && taxRates.data) || []) {
    await upsertModifier({
      kind: 'tax_rate',
      stripeId: rate.id,
      name: rate.display_name || rate.id,
      percent: rate.percentage,
      active: rate.active,
    });
    summary.modifiers += 1;
  }

  const coupons = await safeStripe('coupons', () => stripe.coupons.list({ limit: 50 }), errors);
  for (const coupon of (coupons && coupons.data) || []) {
    await upsertModifier({
      kind: 'coupon',
      stripeId: coupon.id,
      name: coupon.name || coupon.id,
      percent: coupon.percent_off,
      amount: coupon.amount_off != null ? moneyFromStripe(coupon.amount_off, coupon.currency) : null,
      currency: coupon.currency ? coupon.currency.toUpperCase() : null,
      active: coupon.valid,
    });
    summary.modifiers += 1;
  }

  const balanceTx = await safeStripe('balance_transactions', () => stripe.balanceTransactions.list({ limit: 50 }), errors);
  for (const tx of (balanceTx && balanceTx.data) || []) {
    const currency = (tx.currency || 'usd').toUpperCase();
    const gross = moneyFromStripe(tx.amount, tx.currency) || 0;
    const fee = moneyFromStripe(tx.fee, tx.currency) || 0;
    const net = moneyFromStripe(tx.net, tx.currency) || 0;
    if (gross) {
      await postLedger(ledgerPair({
        debitAccount: gross >= 0 ? 'stripe_clearing' : 'revenue',
        creditAccount: gross >= 0 ? 'revenue' : 'stripe_clearing',
        amount: Math.abs(gross),
        currency,
        description: tx.description || tx.type,
        sourceType: 'balance_gross',
        sourceId: tx.id,
        occurredAt: tx.created ? new Date(tx.created * 1000) : new Date(),
      }));
    }
    if (fee) {
      await postLedger(ledgerPair({
        debitAccount: 'stripe_fees',
        creditAccount: 'stripe_clearing',
        amount: fee,
        currency,
        description: `Stripe fee for ${tx.id}`,
        sourceType: 'balance_fee',
        sourceId: tx.id,
        occurredAt: tx.created ? new Date(tx.created * 1000) : new Date(),
      }));
    }
    if (net && tx.type === 'payout') {
      await postLedger(ledgerPair({
        debitAccount: 'bank_stripe',
        creditAccount: 'stripe_clearing',
        amount: Math.abs(net),
        currency,
        description: `Payout ${tx.id}`,
        sourceType: 'payout',
        sourceId: tx.id,
        occurredAt: tx.created ? new Date(tx.created * 1000) : new Date(),
      }));
    }
    summary.ledger += 1;
  }

  const payouts = await safeStripe('payouts', () => stripe.payouts.list({ limit: 20 }), errors);
  for (const payout of (payouts && payouts.data) || []) {
    await postLedger(ledgerPair({
      debitAccount: 'bank_stripe',
      creditAccount: 'stripe_clearing',
      amount: moneyFromStripe(payout.amount, payout.currency),
      currency: (payout.currency || 'usd').toUpperCase(),
      description: `Payout ${payout.id} · ${payout.status}`,
      sourceType: 'payout',
      sourceId: payout.id,
      occurredAt: payout.arrival_date ? new Date(payout.arrival_date * 1000) : new Date(),
    }));
    summary.ledger += 1;
  }

  await db.query(
    `INSERT INTO finance_sync_state (key, value, updated_at)
     VALUES ('stripe', $1, CURRENT_TIMESTAMP)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = CURRENT_TIMESTAMP`,
    [JSON.stringify({ summary, errors, synced_at: new Date().toISOString() })]
  );
  await audit('sync', 'stripe', 'synced', { summary, error_count: errors.length });
  return { ok: errors.length === 0, summary, errors };
}

async function upsertAdjustment({ kind, stripeId, chargeId, amount, currency, status, reason, evidenceDueBy, metadata }) {
  await db.query(
    `INSERT INTO finance_adjustments
       (kind, stripe_id, stripe_charge_id, amount, currency, status, reason, evidence_due_by, metadata)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (stripe_id) DO UPDATE SET
       stripe_charge_id = COALESCE(EXCLUDED.stripe_charge_id, finance_adjustments.stripe_charge_id),
       amount = EXCLUDED.amount,
       currency = EXCLUDED.currency,
       status = EXCLUDED.status,
       reason = EXCLUDED.reason,
       evidence_due_by = EXCLUDED.evidence_due_by,
       metadata = EXCLUDED.metadata,
       updated_at = CURRENT_TIMESTAMP`,
    [
      kind,
      stripeId,
      chargeId || null,
      amount,
      currency || 'USD',
      status || null,
      reason || null,
      evidenceDueBy || null,
      JSON.stringify(metadata || {}),
    ]
  );
}

async function upsertModifier({ kind, stripeId, name, percent, amount, currency, active }) {
  await db.query(
    `INSERT INTO finance_modifiers (kind, stripe_id, name, percent, amount, currency, active, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,CURRENT_TIMESTAMP)
     ON CONFLICT (stripe_id) DO UPDATE SET
       name = EXCLUDED.name,
       percent = EXCLUDED.percent,
       amount = EXCLUDED.amount,
       currency = EXCLUDED.currency,
       active = EXCLUDED.active,
       updated_at = CURRENT_TIMESTAMP`,
    [kind, stripeId, name, percent, amount, currency, active !== false]
  );
}

async function applyStripeEvent(event) {
  if (!event || !event.type) return null;
  const object = event.data && event.data.object;
  switch (event.type) {
    case 'invoice.finalized':
    case 'invoice.paid':
    case 'invoice.payment_failed':
    case 'invoice.voided':
    case 'invoice.marked_uncollectible':
      await upsertStripeInvoice(object);
      return event.type.replace('invoice.', 'invoice ');
    case 'charge.refunded':
      if (object && object.refunds && object.refunds.data) {
        for (const refund of object.refunds.data) {
          await upsertAdjustment({
            kind: 'refund',
            stripeId: refund.id,
            chargeId: object.id,
            amount: moneyFromStripe(refund.amount, refund.currency || object.currency),
            currency: String(refund.currency || object.currency || 'usd').toUpperCase(),
            status: refund.status,
            reason: refund.reason || null,
          });
        }
      }
      return 'charge refunded';
    case 'charge.dispute.created':
    case 'charge.dispute.updated':
    case 'charge.dispute.closed':
      await upsertAdjustment({
        kind: 'dispute',
        stripeId: object.id,
        chargeId: typeof object.charge === 'string' ? object.charge : null,
        amount: moneyFromStripe(object.amount, object.currency),
        currency: String(object.currency || 'usd').toUpperCase(),
        status: object.status,
        reason: object.reason || null,
        evidenceDueBy: object.evidence_details && object.evidence_details.due_by
          ? new Date(object.evidence_details.due_by * 1000)
          : null,
      });
      return event.type.replace(/\./g, ' ');
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      const item = object.items && object.items.data && object.items.data[0];
      const price = item && item.price;
      await db.query(
        `INSERT INTO finance_subscriptions
           (stripe_subscription_id, status, interval, amount, currency,
            current_period_start, current_period_end, cancel_at_period_end, metadata)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (stripe_subscription_id) DO UPDATE SET
           status = EXCLUDED.status,
           interval = EXCLUDED.interval,
           amount = EXCLUDED.amount,
           current_period_start = EXCLUDED.current_period_start,
           current_period_end = EXCLUDED.current_period_end,
           cancel_at_period_end = EXCLUDED.cancel_at_period_end,
           updated_at = CURRENT_TIMESTAMP`,
        [
          object.id,
          object.status,
          price && price.recurring ? price.recurring.interval : null,
          price ? moneyFromStripe(price.unit_amount, price.currency) : null,
          price && price.currency ? price.currency.toUpperCase() : 'USD',
          object.current_period_start ? new Date(object.current_period_start * 1000) : null,
          object.current_period_end ? new Date(object.current_period_end * 1000) : null,
          Boolean(object.cancel_at_period_end),
          JSON.stringify(object.metadata || {}),
        ]
      );
      return 'subscription updated';
    }
    case 'quote.accepted':
    case 'quote.canceled':
    case 'quote.finalized':
      await db.query(
        `INSERT INTO finance_quotes (stripe_quote_id, status, currency, amount, description, metadata)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (stripe_quote_id) DO UPDATE SET
           status = EXCLUDED.status,
           amount = EXCLUDED.amount,
           updated_at = CURRENT_TIMESTAMP`,
        [
          object.id,
          object.status,
          String(object.currency || 'usd').toUpperCase(),
          moneyFromStripe(object.amount_total, object.currency),
          object.description || 'Stripe quote',
          JSON.stringify(object.metadata || {}),
        ]
      );
      return 'quote updated';
    case 'customer.updated':
      await ensureFinanceCustomer({
        stripeCustomerId: object.id,
        email: object.email,
        name: object.name,
        phone: object.phone,
        billing: object.address || {},
        metadata: object.metadata || {},
      });
      return 'customer updated';
    case 'payout.paid':
    case 'payout.failed':
      await postLedger(ledgerPair({
        debitAccount: 'bank_stripe',
        creditAccount: 'stripe_clearing',
        amount: moneyFromStripe(object.amount, object.currency),
        currency: String(object.currency || 'usd').toUpperCase(),
        description: `Payout ${object.id} · ${object.status}`,
        sourceType: 'payout',
        sourceId: object.id,
      }));
      return event.type.replace('.', ' ');
    default:
      return null;
  }
}

async function setInvoiceStatus(invoiceId, status, actor) {
  if (!INVOICE_STATUSES.includes(status)) {
    throw new Error('Invalid invoice status');
  }
  const current = (await db.query('SELECT * FROM finance_invoices WHERE id = $1', [invoiceId])).rows[0];
  if (!current) return null;
  if (current.status === 'paid' && status !== 'paid') {
    throw new Error('A paid invoice stays paid. Use a credit note or refund to adjust it.');
  }
  if (current.status === 'void') {
    throw new Error('A void invoice cannot change status.');
  }
  const updated = (await db.query(
    `UPDATE finance_invoices
     SET status = $1,
         amount_due = CASE WHEN $1 IN ('paid', 'void', 'uncollectible') THEN 0 ELSE amount_due END,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $2
     RETURNING *`,
    [status, invoiceId]
  )).rows[0];
  await audit('invoice', invoiceId, 'status_changed', { from: current.status, to: status }, actor || 'admin');
  return updated;
}

async function loadBoard(tab = 'overview') {
  const activeTab = TABS.includes(tab) ? tab : 'overview';
  await backfillFromCms();

  const [
    stats,
    invoices,
    customers,
    catalog,
    subscriptions,
    quotes,
    adjustments,
    modifiers,
    ledger,
    auditRows,
    syncState,
    dunning,
  ] = await Promise.all([
    db.query(`
      SELECT
        COUNT(*) FILTER (WHERE status = 'open') AS open_count,
        COUNT(*) FILTER (WHERE status = 'paid') AS paid_count,
        COUNT(*) FILTER (WHERE status = 'uncollectible') AS uncollectible_count,
        COUNT(*) FILTER (WHERE status = 'void') AS void_count,
        COALESCE(SUM(amount_due) FILTER (WHERE status = 'open'), 0) AS open_amount,
        COALESCE(SUM(amount_paid) FILTER (WHERE status = 'paid'), 0) AS paid_amount
      FROM finance_invoices
    `),
    db.query(`
      SELECT i.*, c.email AS customer_email, c.name AS customer_name
      FROM finance_invoices i
      LEFT JOIN finance_customers c ON c.id = i.finance_customer_id
      ORDER BY i.issue_date DESC NULLS LAST, i.created_at DESC
      LIMIT 100
    `),
    db.query(`
      SELECT c.*,
             COUNT(i.id) AS invoice_count,
             COALESCE(SUM(i.amount_paid), 0) AS paid_total
      FROM finance_customers c
      LEFT JOIN finance_invoices i ON i.finance_customer_id = c.id
      GROUP BY c.id
      ORDER BY c.updated_at DESC
      LIMIT 100
    `),
    db.query(`
      SELECT id, name, sku, price, currency, pricing_type, monthly_price, yearly_price,
             stripe_product_id, stripe_price_id, stripe_price_id_monthly, stripe_price_id_yearly,
             purchase_mode, status
      FROM products
      ORDER BY name ASC
      LIMIT 200
    `),
    db.query(`
      SELECT s.*, c.email AS customer_email, c.name AS customer_name
      FROM finance_subscriptions s
      LEFT JOIN finance_customers c ON c.id = s.finance_customer_id
      ORDER BY s.updated_at DESC
      LIMIT 100
    `),
    db.query(`
      SELECT q.*, c.email AS customer_email, c.name AS customer_name
      FROM finance_quotes q
      LEFT JOIN finance_customers c ON c.id = q.finance_customer_id
      ORDER BY q.created_at DESC
      LIMIT 100
    `),
    db.query(`SELECT * FROM finance_adjustments ORDER BY created_at DESC LIMIT 100`),
    db.query(`SELECT * FROM finance_modifiers ORDER BY kind, name`),
    db.query(`SELECT * FROM finance_ledger ORDER BY occurred_at DESC, account ASC LIMIT 120`),
    db.query(`SELECT * FROM finance_audit_log ORDER BY created_at DESC LIMIT 40`),
    db.query(`SELECT value, updated_at FROM finance_sync_state WHERE key = 'stripe'`),
    db.query(`
      SELECT i.*, c.email AS customer_email
      FROM finance_invoices i
      LEFT JOIN finance_customers c ON c.id = i.finance_customer_id
      WHERE i.status = 'open' AND (i.attempt_count > 0 OR i.next_payment_attempt IS NOT NULL)
      ORDER BY i.next_payment_attempt NULLS LAST
      LIMIT 20
    `),
  ]);

  const ledgerTotals = await db.query(`
    SELECT account,
           COALESCE(SUM(debit), 0) AS debit,
           COALESCE(SUM(credit), 0) AS credit
    FROM finance_ledger
    GROUP BY account
    ORDER BY account
  `);

  return {
    tab: activeTab,
    stats: stats.rows[0],
    invoices: invoices.rows,
    customers: customers.rows,
    catalog: catalog.rows,
    subscriptions: subscriptions.rows,
    quotes: quotes.rows,
    adjustments: adjustments.rows,
    modifiers: modifiers.rows,
    ledger: ledger.rows,
    ledgerTotals: ledgerTotals.rows,
    audit: auditRows.rows,
    dunning: dunning.rows,
    sync: syncState.rows[0] || null,
  };
}

async function loadInvoice(invoiceId) {
  const invoice = (await db.query(
    `SELECT i.*, c.email AS customer_email, c.name AS customer_name, c.company AS customer_company,
            c.phone AS customer_phone, c.billing_line1, c.billing_city, c.billing_country,
            c.payment_method_brand, c.payment_method_last4, c.stripe_customer_id
     FROM finance_invoices i
     LEFT JOIN finance_customers c ON c.id = i.finance_customer_id
     WHERE i.id = $1`,
    [invoiceId]
  )).rows[0];
  if (!invoice) return null;
  const [items, adjustments, auditRows] = await Promise.all([
    db.query('SELECT * FROM finance_invoice_items WHERE invoice_id = $1 ORDER BY description', [invoiceId]),
    db.query(
      `SELECT * FROM finance_adjustments
       WHERE invoice_id = $1 OR stripe_charge_id = $2
       ORDER BY created_at DESC`,
      [invoiceId, invoice.stripe_charge_id]
    ),
    db.query(
      `SELECT * FROM finance_audit_log
       WHERE entity_type = 'invoice' AND entity_id = $1
       ORDER BY created_at DESC`,
      [String(invoiceId)]
    ),
  ]);
  return { invoice, items: items.rows, adjustments: adjustments.rows, audit: auditRows.rows };
}

module.exports = {
  INVOICE_STATUSES,
  TABS,
  invoiceStatusFromOrder,
  collectionMethodFromOrder,
  invoiceStatusFromStripe,
  isDunning,
  ledgerPair,
  moneyFromStripe,
  upsertInvoiceFromOrder,
  backfillFromCms,
  syncFromStripe,
  applyStripeEvent,
  setInvoiceStatus,
  loadBoard,
  loadInvoice,
};
