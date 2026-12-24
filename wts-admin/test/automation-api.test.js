const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { startServer, TEST_DB_URL } = require('./helpers');

const PORT = 3231;
const TOKEN = 'test-machine-token-32chars-minimum!!';
let server;

before(async () => {
  server = await startServer(PORT, {
    ADMIN_API_TOKEN: TOKEN,
    AUTOMATION_API_KEY: '',
  });
});

after(async () => {
  if (server) await server.stop();
});

const ping = (headers = {}) => fetch(`${server.base}/api/v1/ping`, { headers });

test('GET /api/v1/ping without a credential returns 401', async () => {
  const res = await ping();
  assert.equal(res.status, 401);
});

test('GET /api/v1/ping accepts ADMIN_API_TOKEN as Bearer', async () => {
  const res = await ping({ Authorization: `Bearer ${TOKEN}` });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.service, 'wts-automation-api');
});

test('GET /api/v1/ping accepts ADMIN_API_TOKEN as x-api-key', async () => {
  const res = await ping({ 'x-api-key': TOKEN });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
});

test('ADMIN_API_TOKEN can list and patch form-submissions on /api/v1', async () => {
  const pool = new Pool({ connectionString: TEST_DB_URL });
  const marker = `automation-api-${Date.now()}@example.test`;
  let id;
  try {
    const inserted = await pool.query(
      `INSERT INTO form_submissions (form_type, name, email, message, status)
       VALUES ('contact', 'Automation API Test', $1, 'hello', 'new')
       RETURNING id`,
      [marker]
    );
    id = inserted.rows[0].id;

    const list = await fetch(`${server.base}/api/v1/form-submissions?q=${encodeURIComponent(marker)}`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(list.status, 200);
    const listBody = await list.json();
    assert.ok(Array.isArray(listBody.form_submissions));
    assert.ok(listBody.form_submissions.some((row) => row.id === id));

    const patched = await fetch(`${server.base}/api/v1/form-submissions/${id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ status: 'contacted' }),
    });
    assert.equal(patched.status, 200);
    const patchedBody = await patched.json();
    assert.equal(patchedBody.updated, true);

    const fetched = await fetch(`${server.base}/api/v1/form-submissions/${id}`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(fetched.status, 200);
    const fetchedBody = await fetched.json();
    assert.equal(fetchedBody.status, 'contacted');
  } finally {
    if (id) await pool.query('DELETE FROM form_submissions WHERE id = $1', [id]);
    await pool.end();
  }
});
