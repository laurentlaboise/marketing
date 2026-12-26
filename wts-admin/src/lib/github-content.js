/**
 * Minimal GitHub Contents API helper for committing text files (e.g. the
 * build-time footers.json) to the marketing repo. Mirrors the proven push
 * mechanism in routes/images.js (same repo config + GITHUB_TOKEN), kept here as
 * a small, dependency-free module the footer "Publish" action can reuse.
 */
const https = require('https');
const { CDN_CONFIG } = require('../utils/storage');

function request(options, body) {
  return new Promise((resolve) => {
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ statusCode: res.statusCode, data }));
    });
    req.on('error', (err) => resolve({ networkError: err.message }));
    if (body) req.write(body);
    req.end();
  });
}

function authHeaders(token, extra) {
  return Object.assign({
    'Authorization': `Bearer ${token}`,
    'User-Agent': 'WTS-Admin-FooterPublish',
    'Accept': 'application/vnd.github.v3+json',
  }, extra || {});
}

// Fetch a file's current content + sha. Returns { sha, content } (content is the
// decoded UTF-8 string), or null if the file does not exist / on error.
async function getFile(repoPath) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) return null;
  const res = await request({
    hostname: 'api.github.com',
    path: `/repos/${CDN_CONFIG.user}/${CDN_CONFIG.repo}/contents/${repoPath}?ref=${CDN_CONFIG.branch}`,
    method: 'GET',
    headers: authHeaders(token),
  });
  if (res.statusCode !== 200) return null;
  try {
    const json = JSON.parse(res.data);
    const content = Buffer.from(json.content || '', 'base64').toString('utf8');
    return { sha: json.sha, content };
  } catch (e) {
    return null;
  }
}

// Create or update a text file. Pass sha to update an existing file.
// Returns { ok, reason, statusCode }.
async function putFile(repoPath, contentString, message, sha) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) return { ok: false, reason: 'no_token' };

  const payload = {
    message,
    content: Buffer.from(contentString, 'utf8').toString('base64'),
    branch: CDN_CONFIG.branch,
  };
  if (sha) payload.sha = sha;
  const body = JSON.stringify(payload);

  const res = await request({
    hostname: 'api.github.com',
    path: `/repos/${CDN_CONFIG.user}/${CDN_CONFIG.repo}/contents/${repoPath}`,
    method: 'PUT',
    headers: authHeaders(token, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }),
  }, body);

  if (res.networkError) return { ok: false, reason: 'network', detail: res.networkError };
  if (res.statusCode === 200 || res.statusCode === 201) return { ok: true, statusCode: res.statusCode };
  if (res.statusCode === 401 || res.statusCode === 403) return { ok: false, reason: 'auth', statusCode: res.statusCode };
  if (res.statusCode === 409) return { ok: false, reason: 'conflict', statusCode: res.statusCode };
  return { ok: false, reason: 'http_' + res.statusCode, statusCode: res.statusCode };
}

// Fire a workflow_dispatch event (e.g. localize-site.yml regenerating the
// /th /la /fr mirrors after a translation publishes). 204 = accepted.
// Returns { ok, reason?, statusCode? } and never throws — callers treat
// regeneration as best-effort.
async function dispatchWorkflow(workflowFile, inputs) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) return { ok: false, reason: 'no_token' };

  const body = JSON.stringify({ ref: CDN_CONFIG.branch, inputs: inputs || {} });
  const res = await request({
    hostname: 'api.github.com',
    path: `/repos/${CDN_CONFIG.user}/${CDN_CONFIG.repo}/actions/workflows/${workflowFile}/dispatches`,
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }),
  }, body);

  if (res.networkError) return { ok: false, reason: 'network', detail: res.networkError };
  if (res.statusCode === 204) return { ok: true, statusCode: 204 };
  if (res.statusCode === 401 || res.statusCode === 403) return { ok: false, reason: 'auth', statusCode: res.statusCode };
  if (res.statusCode === 404) return { ok: false, reason: 'workflow_not_found', statusCode: 404 };
  return { ok: false, reason: 'http_' + res.statusCode, statusCode: res.statusCode };
}

/**
 * After a static article lands on GitHub, make sure both sitemaps name it.
 * Railway does not have the marketing generate-sitemap.js tree, so we patch
 * the committed XML via the Contents API. Best-effort — never fail publish.
 */
async function upsertArticleSitemap(publicUrl) {
  const loc = String(publicUrl || '').trim();
  if (!/^https:\/\/wordsthatsells\.(?:com|website)\/[a-z]{2}\/articles\/[a-z0-9-]+\.html$/.test(loc)) {
    return { ok: false, reason: 'bad_url' };
  }
  const today = new Date().toISOString().slice(0, 10);
  const entry = [
    '  <url>',
    `    <loc>${loc}</loc>`,
    `    <lastmod>${today}</lastmod>`,
    '    <changefreq>weekly</changefreq>',
    '    <priority>0.6</priority>',
    '  </url>',
    '',
  ].join('\n');
  const results = {};
  for (const repoPath of ['sitemap-google.xml', 'sitemap.xml']) {
    const file = await getFile(repoPath);
    if (!file) {
      results[repoPath] = 'missing';
      continue;
    }
    if (file.content.includes(`<loc>${loc}</loc>`)) {
      results[repoPath] = 'already';
      continue;
    }
    if (!/<\/urlset>/i.test(file.content)) {
      results[repoPath] = 'malformed';
      continue;
    }
    const next = file.content.replace(/<\/urlset>/i, `${entry}</urlset>`);
    const put = await putFile(
      repoPath,
      next,
      `seo: add ${loc} to ${repoPath}`,
      file.sha,
    );
    results[repoPath] = put.ok ? 'updated' : (put.reason || 'failed');
  }
  return { ok: true, results };
}

function githubJson(method, apiPath, payload) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) return Promise.resolve({ statusCode: 0, body: null, raw: 'no_token' });
  const body = payload ? JSON.stringify(payload) : null;
  return request({
    hostname: 'api.github.com',
    path: apiPath,
    method,
    headers: authHeaders(token, body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}),
  }, body).then((res) => {
    if (res.networkError) return { statusCode: 0, body: null, raw: res.networkError };
    let parsed = null;
    try { parsed = JSON.parse(res.data); } catch (_) { parsed = null; }
    return { statusCode: res.statusCode, body: parsed, raw: String(res.data || '').slice(0, 300) };
  });
}

// Commit many text files in one Git Data API commit so a metadata save does
// not trigger a Pages deploy per language file.
async function putManyFiles(files, message) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) return { ok: false, reason: 'no_token' };
  if (!Array.isArray(files) || files.length === 0) return { ok: true, skipped: 'empty' };

  const base = `/repos/${CDN_CONFIG.user}/${CDN_CONFIG.repo}`;
  const treeEntries = [];
  for (const file of files) {
    const blob = await githubJson('POST', `${base}/git/blobs`, {
      content: Buffer.from(String(file.content || ''), 'utf8').toString('base64'),
      encoding: 'base64',
    });
    if (blob.statusCode !== 201 || !blob.body || !blob.body.sha) {
      return { ok: false, reason: 'blob', statusCode: blob.statusCode };
    }
    treeEntries.push({ path: file.path, mode: '100644', type: 'blob', sha: blob.body.sha });
  }

  for (let attempt = 1; attempt <= 2; attempt++) {
    const ref = await githubJson('GET', `${base}/git/ref/heads/${CDN_CONFIG.branch}`);
    if (ref.statusCode !== 200 || !ref.body || !ref.body.object) {
      return { ok: false, reason: 'ref', statusCode: ref.statusCode };
    }
    const headCommit = await githubJson('GET', `${base}/git/commits/${ref.body.object.sha}`);
    if (headCommit.statusCode !== 200 || !headCommit.body || !headCommit.body.tree) {
      return { ok: false, reason: 'head', statusCode: headCommit.statusCode };
    }
    const tree = await githubJson('POST', `${base}/git/trees`, {
      base_tree: headCommit.body.tree.sha,
      tree: treeEntries,
    });
    if (tree.statusCode !== 201 || !tree.body || !tree.body.sha) {
      return { ok: false, reason: 'tree', statusCode: tree.statusCode };
    }
    const commit = await githubJson('POST', `${base}/git/commits`, {
      message: message || 'Publish image SEO',
      tree: tree.body.sha,
      parents: [ref.body.object.sha],
    });
    if (commit.statusCode !== 201 || !commit.body || !commit.body.sha) {
      return { ok: false, reason: 'commit', statusCode: commit.statusCode };
    }
    const updated = await githubJson('PATCH', `${base}/git/refs/heads/${CDN_CONFIG.branch}`, {
      sha: commit.body.sha,
    });
    if (updated.statusCode === 200) return { ok: true, sha: commit.body.sha };
    if (updated.statusCode !== 422 || attempt === 2) {
      return { ok: false, reason: 'ref_update', statusCode: updated.statusCode };
    }
  }
  return { ok: false, reason: 'ref_update' };
}

module.exports = { getFile, putFile, putManyFiles, dispatchWorkflow, upsertArticleSitemap };
