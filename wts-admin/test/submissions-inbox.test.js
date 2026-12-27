const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const { startServer, Session, TEST_DB_URL } = require('./helpers');

const PORT = 3233;
const MARKER = 'zqinboxzq';
const FULL_MESSAGE = [
  'Hello team,',
  '',
  'I was going through your website and I personally see a lot of potential in your website and business.',
  '',
  'Please provide your name, contact information, and email.',
  '',
  'Well wishes,',
  'James Inbox',
].join('\n');

let server;
let pool;
let submissionId;

before(async () => {
  server = await startServer(PORT);
  pool = new Pool({ connectionString: TEST_DB_URL });
  const hash = await bcrypt.hash('Password123!', 10);
  await pool.query(
    `INSERT INTO users (email, password_hash, first_name, last_name, role)
     VALUES ('superadmin-inbox@test.local', $1, 'Super', 'Inbox', 'superadmin')
     ON CONFLICT (email) DO UPDATE SET password_hash = $1, role = 'superadmin'`,
    [hash]
  );
  await pool.query(`DELETE FROM leads WHERE name ILIKE $1`, [`%${MARKER}%`]);
  await pool.query(`DELETE FROM form_submissions WHERE name ILIKE $1`, [`%${MARKER}%`]);
  await pool.query(`DELETE FROM notifications WHERE message ILIKE $1`, [`%${MARKER}%`]);

  const inserted = await pool.query(
    `INSERT INTO form_submissions (form_type, name, email, company, phone, message, status, metadata)
     VALUES ('contact', $1, 'james.inbox@example.com', 'Map My Biz', '1201201200', $2, 'in-crm', $3)
     RETURNING id`,
    [`${MARKER} James Inbox`, FULL_MESSAGE, JSON.stringify({ goal: 'Partner as agency/affiliate' })]
  );
  submissionId = inserted.rows[0].id;
  await pool.query(
    `INSERT INTO leads (source, name, phone, email, company, interest, status, form_submission_id)
     VALUES ('form', $1, '1201201200', 'james.inbox@example.com', 'Map My Biz', $2, 'new', $3)`,
    [`${MARKER} James Inbox`, FULL_MESSAGE, submissionId]
  );
  const admin = await pool.query(`SELECT id FROM users WHERE email = 'superadmin-inbox@test.local'`);
  await pool.query(
    `INSERT INTO notifications (user_id, type, title, message, link, read)
     VALUES ($1, 'info', 'New Form Submission', $2, '/webdev/submissions', false)`,
    [admin.rows[0].id, `${MARKER} James Inbox (james.inbox@example.com) from Map My Biz submitted a form submission.`]
  );
});

after(async () => {
  if (pool) {
    await pool.query(`DELETE FROM leads WHERE name ILIKE $1`, [`%${MARKER}%`]);
    await pool.query(`DELETE FROM form_submissions WHERE name ILIKE $1`, [`%${MARKER}%`]);
    await pool.query(`DELETE FROM notifications WHERE message ILIKE $1`, [`%${MARKER}%`]);
    await pool.end();
  }
  if (server) await server.stop();
});

test('inbox list shows a readable preview and a working read link', async () => {
  const session = new Session(server.base);
  await session.login('superadmin-inbox@test.local');
  const res = await session.fetch('/webdev/submissions');
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.match(html, new RegExp(`/webdev/submissions/${submissionId}`));
  assert.match(html, /Hello team,/);
  assert.match(html, /Read/);
  assert.doesNotMatch(html, /onclick="toggleDetail/);
});

test('submission detail shows the whole message', async () => {
  const session = new Session(server.base);
  await session.login('superadmin-inbox@test.local');
  const res = await session.fetch(`/webdev/submissions/${submissionId}`);
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.match(html, /Please provide your name, contact information, and email/);
  assert.match(html, /Well wishes,/);
  assert.match(html, /Partner as agency\/affiliate/);
});

test('old inbox notifications open the matching submission', async () => {
  const session = new Session(server.base);
  await session.login('superadmin-inbox@test.local');
  const page = await session.fetch('/webdev/notifications');
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, new RegExp(`/webdev/submissions/${submissionId}`));

  const api = await session.fetch('/api/notifications');
  const body = await api.json();
  const item = (body.notifications || []).find((n) => String(n.message || '').includes(MARKER));
  assert.ok(item, 'seeded notification missing from bell feed');
  assert.equal(item.link, `/webdev/submissions/${submissionId}`);
});

test('leads CRM shows the full inquiry and a read-message link', async () => {
  const session = new Session(server.base);
  await session.login('superadmin-inbox@test.local');
  const res = await session.fetch('/workforce/leads');
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.match(html, /Please provide your name, contact information, and email/);
  assert.match(html, /Read message/);
  assert.match(html, /Pay worker/);
  assert.match(html, /Mark sale/);
  assert.doesNotMatch(html, /Approve &amp; credit/);
});
