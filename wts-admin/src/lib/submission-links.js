/**
 * Resolve notification and search links to the submission a person needs
 * to read. Older form alerts only stored /webdev/submissions, which opens
 * the list and hides the message behind a blocked expand button.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DETAIL_RE = /^\/webdev\/submissions\/([0-9a-f-]{36})$/i;

function isUuid(value) {
  return UUID_RE.test(String(value || ''));
}

function submissionPath(id) {
  return isUuid(id) ? `/webdev/submissions/${id}` : '/webdev/submissions';
}

function emailFromNotification(message) {
  const match = String(message || '').match(/\(([^)\s]+@[^)\s]+)\)/);
  return match ? match[1] : '';
}

async function resolveSubmissionLink(db, notification) {
  const link = String((notification && notification.link) || '');
  if (DETAIL_RE.test(link)) return link;
  if (link && link !== '/webdev/submissions') return link;

  const email = emailFromNotification(notification && notification.message);
  if (!email) return '/webdev/submissions';

  const createdAt = notification && notification.created_at ? notification.created_at : new Date();
  const result = await db.query(
    `SELECT id
       FROM form_submissions
      WHERE lower(email) = lower($1)
      ORDER BY ABS(EXTRACT(EPOCH FROM (created_at - $2::timestamp))) ASC
      LIMIT 1`,
    [email, createdAt]
  );
  return result.rows[0] ? submissionPath(result.rows[0].id) : '/webdev/submissions';
}

async function withResolvedSubmissionLinks(db, notifications) {
  const rows = Array.isArray(notifications) ? notifications : [];
  const resolved = [];
  for (const row of rows) {
    const link = await resolveSubmissionLink(db, row);
    resolved.push({ ...row, link });
  }
  return resolved;
}

module.exports = {
  isUuid,
  submissionPath,
  emailFromNotification,
  resolveSubmissionLink,
  withResolvedSubmissionLinks,
};
