const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  invoiceStatusFromOrder,
  collectionMethodFromOrder,
  invoiceStatusFromStripe,
  isDunning,
  ledgerPair,
  moneyFromStripe,
  TABS,
} = require('../src/lib/finance');

test('order status maps onto the invoice lifecycle', () => {
  assert.equal(invoiceStatusFromOrder({ status: 'pending' }), 'open');
  assert.equal(invoiceStatusFromOrder({ status: 'awaiting_payment' }), 'open');
  assert.equal(invoiceStatusFromOrder({ status: 'completed' }), 'paid');
  assert.equal(invoiceStatusFromOrder({ status: 'expired' }), 'uncollectible');
  assert.equal(invoiceStatusFromOrder({ status: 'cancelled' }), 'void');
});

test('BCEL invoices are sent, Stripe invoices charge automatically', () => {
  assert.equal(collectionMethodFromOrder({ payment_method: 'bcel_qr' }), 'send_invoice');
  assert.equal(collectionMethodFromOrder({ payment_method: 'stripe' }), 'charge_automatically');
});

test('Stripe invoice statuses stay inside the board lifecycle', () => {
  assert.equal(invoiceStatusFromStripe('draft'), 'draft');
  assert.equal(invoiceStatusFromStripe('open'), 'open');
  assert.equal(invoiceStatusFromStripe('paid'), 'paid');
  assert.equal(invoiceStatusFromStripe('uncollectible'), 'uncollectible');
  assert.equal(invoiceStatusFromStripe('void'), 'void');
});

test('failed open invoices are treated as dunning', () => {
  assert.equal(isDunning({ status: 'open', attempt_count: 2 }), true);
  assert.equal(isDunning({ status: 'open', next_payment_attempt: new Date() }), true);
  assert.equal(isDunning({ status: 'paid', attempt_count: 2 }), false);
  assert.equal(isDunning({ status: 'open', attempt_count: 0 }), false);
});

test('ledger pairs keep debit and credit equal', () => {
  const lines = ledgerPair({
    debitAccount: 'stripe_clearing',
    creditAccount: 'revenue',
    amount: 649,
    currency: 'USD',
    description: 'Invoice paid',
    sourceType: 'invoice_paid',
    sourceId: 'inv-1',
  });
  assert.equal(lines.length, 2);
  assert.equal(lines[0].debit, 649);
  assert.equal(lines[1].credit, 649);
  assert.equal(lines[0].entry_group, lines[1].entry_group);
});

test('Stripe amounts convert from minor units except zero-decimal currencies', () => {
  assert.equal(moneyFromStripe(64900, 'usd'), 649);
  assert.equal(moneyFromStripe(150000, 'lak'), 150000);
});

test('finance tabs drop the duplicate customers and catalog views', () => {
  assert.deepEqual(TABS, ['overview', 'invoices', 'recurring', 'quotes', 'adjustments', 'ledger', 'stripe']);
});

test('commerce menu keeps finance, clients, and products', () => {
  const sidebar = fs.readFileSync(path.join(__dirname, '../src/views/partials/sidebar.ejs'), 'utf8');
  assert.match(sidebar, /href="\/business\/finance"/);
  assert.match(sidebar, /href="\/business\/customers"/);
  assert.match(sidebar, /href="\/business\/products"/);
  assert.doesNotMatch(sidebar, /href="\/business\/payments"/);
  assert.doesNotMatch(sidebar, /href="\/business\/pricing"/);
});
