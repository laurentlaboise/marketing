const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { startServer, Session, TEST_DB_URL } = require('./helpers');

const PORT = 3232;
let server;
let pool;
let orderId;

before(async () => {
  server = await startServer(PORT);
  pool = new Pool({ connectionString: TEST_DB_URL });
  const order = await pool.query(
    `INSERT INTO orders (customer_email, customer_name, amount, currency, status, payment_method, stripe_session_id, sku, quantity)
     VALUES ('finance@example.com', 'Finance Buyer', 129.00, 'USD', 'completed', 'stripe', 'cs_test_finance_board', 'GROWTH', 1)
     RETURNING id`
  );
  orderId = order.rows[0].id;
});

after(async () => {
  if (pool) await pool.end();
  if (server) await server.stop();
});

test('finance board lists the invoice created from a paid order', async () => {
  const session = new Session(server.base);
  await session.login('admin@test.local');
  const res = await session.fetch('/business/finance?tab=invoices');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Finance/);
  assert.match(html, /Finance Buyer|finance@example.com/);
  assert.match(html, /paid/);
  assert.match(html, /Charge automatically/);
  assert.match(html, /\/business\/finance\/invoices\//);
  assert.doesNotMatch(html, /tab=customers/);
  assert.doesNotMatch(html, /tab=catalog/);
  assert.match(html, /tab=stripe/);
});

test('finance invoice detail shows line items and the payment record', async () => {
  const session = new Session(server.base);
  await session.login('admin@test.local');
  await session.fetch('/business/finance?tab=invoices');
  const row = await pool.query('SELECT id FROM finance_invoices WHERE order_id = $1', [orderId]);
  assert.equal(row.rows.length, 1);
  const res = await session.fetch('/business/finance/invoices/' + row.rows[0].id);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Line items/);
  assert.match(html, /Payment record/);
  assert.match(html, /GROWTH|Finance Buyer|129/);
});
