const { test } = require('node:test');
const assert = require('node:assert/strict');
const { formNotifyRecipients, notifyFormSubmission } = require('../src/utils/mailer');

test('formNotifyRecipients prefers FORM_NOTIFY_EMAIL over ADMIN_EMAILS', () => {
  const previousNotify = process.env.FORM_NOTIFY_EMAIL;
  const previousAdmin = process.env.ADMIN_EMAILS;
  process.env.FORM_NOTIFY_EMAIL = 'Owner@Example.com, owner@example.com, sales@example.com';
  process.env.ADMIN_EMAILS = 'admin@example.com';
  try {
    assert.deepEqual(formNotifyRecipients(), ['owner@example.com', 'sales@example.com']);
  } finally {
    if (previousNotify === undefined) delete process.env.FORM_NOTIFY_EMAIL;
    else process.env.FORM_NOTIFY_EMAIL = previousNotify;
    if (previousAdmin === undefined) delete process.env.ADMIN_EMAILS;
    else process.env.ADMIN_EMAILS = previousAdmin;
  }
});

test('notifyFormSubmission skips sending when no recipient is configured', async () => {
  const previousNotify = process.env.FORM_NOTIFY_EMAIL;
  const previousAdmin = process.env.ADMIN_EMAILS;
  delete process.env.FORM_NOTIFY_EMAIL;
  delete process.env.ADMIN_EMAILS;
  try {
    const result = await notifyFormSubmission({
      form_type: 'contact',
      name: 'Test',
      email: 'test@example.com',
      message: 'Hello'
    });
    assert.equal(result.sent, false);
    assert.equal(result.reason, 'no_recipient');
  } finally {
    if (previousNotify === undefined) delete process.env.FORM_NOTIFY_EMAIL;
    else process.env.FORM_NOTIFY_EMAIL = previousNotify;
    if (previousAdmin === undefined) delete process.env.ADMIN_EMAILS;
    else process.env.ADMIN_EMAILS = previousAdmin;
  }
});
