const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { startServer, Session, TEST_DB_URL } = require('./helpers');

const PORT = 3217;
let server;
let pool;
let pendingId;
let paidId;

before(async () => {
  server = await startServer(PORT);
  pool = new Pool({ connectionString: TEST_DB_URL });
  const pending = await pool.query(
    `INSERT INTO orders (customer_email, customer_name, amount, currency, status, payment_method, stripe_session_id, sku, quantity)
     VALUES ('buyer@example.com', 'Buyer', 49.00, 'USD', 'pending', 'stripe', 'cs_test_invoice_order', 'LOGO', 1)
     RETURNING id`
  );
  const paid = await pool.query(
    `INSERT INTO orders (customer_email, customer_name, amount, currency, status, payment_method, metadata)
     VALUES ('buyer@example.com', 'Buyer', 60.00, 'USD', 'completed', 'bcel_qr', '{"reference":"WTS-TESTDOC"}')
     RETURNING id`
  );
  pendingId = pending.rows[0].id;
  paidId = paid.rows[0].id;
});

after(async () => {
  if (pool) await pool.end();
  if (server) await server.stop();
});

test('orders list links each order to its invoice and payment record', async () => {
  const session = new Session(server.base);
  await session.login('admin@test.local');
  const res = await session.fetch('/business/orders');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, new RegExp(`/business/orders/${pendingId}/invoice`));
  assert.match(html, new RegExp(`/business/orders/${paidId}/receipt`));
  assert.match(html, /INV-\d{4}-\d{6}/);
  assert.match(html, /RCT-\d{4}-\d{6}/);
});

test('invoice is generated for an unpaid order and receipt waits until payment', async () => {
  const session = new Session(server.base);
  await session.login('admin@test.local');

  const invoice = await session.fetch(`/business/orders/${pendingId}/invoice`);
  assert.equal(invoice.status, 200);
  const invoiceHtml = await invoice.text();
  assert.match(invoiceHtml, /Invoice/);
  assert.match(invoiceHtml, /INV-\d{4}-\d{6}/);
  assert.match(invoiceHtml, /275618471000/);
  assert.match(invoiceHtml, /cs_test_invoice_order/);

  const receipt = await session.fetch(`/business/orders/${pendingId}/receipt`);
  assert.equal(receipt.status, 302);
  assert.match(receipt.headers.get('location') || '', new RegExp(`/business/orders/${pendingId}`));
});

test('completed payment opens a receipt with the BCEL record', async () => {
  const session = new Session(server.base);
  await session.login('admin@test.local');
  const res = await session.fetch(`/business/orders/${paidId}/receipt`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Receipt/);
  assert.match(html, /RCT-\d{4}-\d{6}/);
  assert.match(html, /WTS-TESTDOC/);
  assert.match(html, /PAID/);
});
