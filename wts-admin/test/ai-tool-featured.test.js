const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  sanitizeFeaturedImage,
  publicFeaturedImage,
  applyFeaturedImageToHtml,
} = require('../src/lib/ai-tool-featured');

test('sanitizeFeaturedImage keeps library URLs and rejects junk', () => {
  assert.equal(
    sanitizeFeaturedImage('https://cdn.jsdelivr.net/gh/laurentlaboise/marketing@main/images/og/notebooklm-featured.webp'),
    'https://wordsthatsells.com/images/og/notebooklm-featured.webp'
  );
  assert.equal(sanitizeFeaturedImage('/images/og/notebooklm-featured.webp'), '/images/og/notebooklm-featured.webp');
  assert.equal(sanitizeFeaturedImage('javascript:alert(1)'), '');
  assert.equal(sanitizeFeaturedImage(''), '');
});

test('publicFeaturedImage serves the site-hosted library file', () => {
  assert.equal(
    publicFeaturedImage('https://cdn.jsdelivr.net/gh/laurentlaboise/marketing@main/images/og/notebooklm-featured.webp'),
    'https://wordsthatsells.com/images/og/notebooklm-featured.webp'
  );
});

test('applyFeaturedImageToHtml publishes the library image into the tool page', () => {
  const html = `<!DOCTYPE html><html><head>
  <meta property="og:image" content="https://wordsthatsells.com/images/ai-tools/share/notebooklm.png">
  <meta name="twitter:image" content="https://wordsthatsells.com/images/ai-tools/share/notebooklm.png">
  <style>
    .hero img { width:96px; }
  </style>
  <script type="application/ld+json">{"@context":"https://schema.org","@type":"SoftwareApplication","name":"NotebookLM","image":"https://wordsthatsells.com/images/ai-tools/notebooklm.png"}</script>
</head><body>
    <header class="hero"><h1>NotebookLM</h1></header>
    <img class="featured-image" src="/images/ai-tools/share/notebooklm.png?v=20261226featured" alt="NotebookLM">
    <script src="/js/share-dock.js?v=20261226featured" defer></script>
</body></html>`;
  const next = applyFeaturedImageToHtml(html, {
    url: 'https://wordsthatsells.com/images/og/notebooklm-featured.webp',
    alt: 'NotebookLM',
    width: 1200,
    height: 630,
  });
  assert.match(next, /src="https:\/\/wordsthatsells.com\/images\/og\/notebooklm-featured.webp"/);
  assert.match(next, /og:image" content="https:\/\/wordsthatsells.com\/images\/og\/notebooklm-featured.webp"/);
  assert.match(next, /ai-tool-featured\.js/);
  assert.match(next, /"contentUrl":"https:\/\/wordsthatsells.com\/images\/og\/notebooklm-featured.webp"/);
  assert.match(next, /"@type":"ImageObject"/);
  assert.doesNotMatch(next, /share\/notebooklm\.png\?v=20261226featured/);
});

test('AI tool form picker script carries the CSP nonce', () => {
  const form = fs.readFileSync(
    path.join(__dirname, '../src/views/content/ai-tools/form.ejs'),
    'utf8'
  );
  assert.match(form, /<script nonce="<%= cspNonce %>">/);
  assert.match(form, /openFeaturedImageBtn/);
});
