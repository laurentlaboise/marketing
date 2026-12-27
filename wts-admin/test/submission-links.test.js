const { test } = require('node:test');
const assert = require('node:assert/strict');
const { emailFromNotification, isUuid, submissionPath } = require('../src/lib/submission-links');

test('submission link helpers accept UUIDs and read the email from an alert', () => {
  assert.equal(isUuid('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'), true);
  assert.equal(isUuid('not-a-uuid'), false);
  assert.equal(submissionPath('nope'), '/webdev/submissions');
  assert.equal(
    submissionPath('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'),
    '/webdev/submissions/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
  );
  assert.equal(
    emailFromNotification('James Inbox (james.inbox@example.com) from Map My Biz submitted a form submission.'),
    'james.inbox@example.com'
  );
});
