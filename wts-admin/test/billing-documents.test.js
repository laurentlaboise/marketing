const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  documentNumber,
  canIssueReceipt,
  stripeSessionOutcome,
  customerLabel,
  paymentMethodLabel,
  SELLER,
} = require('../src/lib/billing-documents');

test('invoice and receipt numbers are stable and padded', () => {
  assert.equal(documentNumber('INV', 2026, 7), 'INV-2026-000007');
  assert.equal(documentNumber('RCT', 2026, 12), 'RCT-2026-000012');
});

test('a receipt is issued only after the order is completed', () => {
  assert.equal(canIssueReceipt({ status: 'pending' }), false);
  assert.equal(canIssueReceipt({ status: 'awaiting_payment' }), false);
  assert.equal(canIssueReceipt({ status: 'completed' }), true);
});

test('Stripe session outcome completes paid checkouts and expires unpaid ones', () => {
  assert.equal(stripeSessionOutcome({ status: 'complete', payment_status: 'paid' }), 'completed');
  assert.equal(stripeSessionOutcome({ status: 'complete', payment_status: 'unpaid' }), null);
  assert.equal(stripeSessionOutcome({ status: 'expired', payment_status: 'unpaid' }), 'expired');
});

test('placeholder checkout emails are not printed as the customer', () => {
  assert.equal(customerLabel({ customer_email: 'pending@checkout.com' }), 'Customer');
  assert.equal(customerLabel({ customer_email: 'buyer@example.com', customer_name: 'Buyer' }), 'Buyer · buyer@example.com');
});

test('payment method labels distinguish Stripe and BCEL', () => {
  assert.equal(paymentMethodLabel({ payment_method: 'stripe' }), 'Stripe');
  assert.equal(paymentMethodLabel({ payment_method: 'bcel_qr' }), 'BCEL OnePay');
});

test('seller block uses the Words That Sells legal identity', () => {
  assert.equal(SELLER.taxId, '275618471000');
  assert.match(SELLER.address, /Vientiane/);
});
