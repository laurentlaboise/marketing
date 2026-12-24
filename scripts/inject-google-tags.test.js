#!/usr/bin/env node
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { upgradeHtml, MARKER_START } = require('./inject-google-tags.js');

const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Home</title>
<script async src="https://www.googletagmanager.com/gtag/js?id=G-LMRKC1VBBB"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', 'G-LMRKC1VBBB');
</script>
</head>
<body><h1>Home</h1></body>
</html>
`;

const MISSING = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Article</title>
</head>
<body><h1>Article</h1></body>
</html>
`;

test('adds Consent Mode defaults before the existing Google tag', () => {
  const result = upgradeHtml(PAGE);
  assert.equal(result.changed, true);
  assert.match(result.html, /wts-consent:start/);
  assert.match(result.html, /analytics_storage: 'denied'/);
  assert.match(result.html, /ad_user_data: 'denied'/);
  assert.match(result.html, /\/js\/google-consent\.js/);
  assert.ok(result.html.indexOf(MARKER_START) < result.html.indexOf('G-LMRKC1VBBB'));
  assert.match(result.html, /gtag\('config', 'G-LMRKC1VBBB'\)/);
});

test('adds the live Google tag to public pages that are missing it', () => {
  const result = upgradeHtml(MISSING);
  assert.equal(result.reason, 'added-tag');
  assert.match(result.html, /G-LMRKC1VBBB/);
  assert.match(result.html, /analytics_storage: 'denied'/);
  assert.match(result.html, /\/js\/google-consent\.js/);
});

test('is idempotent', () => {
  const first = upgradeHtml(PAGE);
  const second = upgradeHtml(first.html);
  assert.equal(second.changed, false);
  assert.equal((second.html.match(/wts-consent:start/g) || []).length, 1);
  assert.equal((second.html.match(/google-consent\.js/g) || []).length, 1);
});

test('leaves fragments without a head unchanged', () => {
  const html = '<div>widget</div>';
  const result = upgradeHtml(html);
  assert.equal(result.changed, false);
  assert.equal(result.reason, 'not-a-page');
});
