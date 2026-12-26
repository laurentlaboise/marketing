#!/usr/bin/env node
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { upgradeHtml } = require('./inject-social-tags.js');

const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<title>Privacy Policy | WordsThatSells.com</title>
<meta name="description" content="Privacy Policy for WordsThatSells.com">
<link rel="canonical" href="https://wordsthatsells.com/en/company/legal/privacy-policy">
</head>
<body><h1>Privacy</h1></body>
</html>
`;

test('adds missing Open Graph and Twitter tags', () => {
  const result = upgradeHtml('/tmp/privacy-policy.html', PAGE);
  assert.equal(result.changed, true);
  assert.match(result.html, /og:title/);
  assert.match(result.html, /twitter:card/);
  assert.match(result.html, /og:image/);
});

test('skips language redirect stubs', () => {
  const redirect = `<!DOCTYPE html><html><head><title>Redirecting...</title>
<link rel="canonical" href="https://wordsthatsells.com/en">
<script>window.location.replace('/en/');</script></head><body></body></html>`;
  const result = upgradeHtml('/tmp/digital-marketing.html', redirect);
  assert.equal(result.changed, false);
  assert.equal(result.reason, 'skipped');
});

test('leaves pages that already have social tags unchanged', () => {
  const tagged = PAGE.replace('</head>', '<meta property="og:title" content="Privacy"><meta property="og:description" content="Privacy Policy for WordsThatSells.com"><meta property="og:url" content="https://wordsthatsells.com/en/company/legal/privacy-policy"><meta property="og:image" content="https://wordsthatsells.com/images/x.jpg"><meta property="og:type" content="website"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="Privacy"><meta name="twitter:description" content="Privacy Policy for WordsThatSells.com"><meta name="twitter:image" content="https://wordsthatsells.com/images/x.jpg"></head>');
  const result = upgradeHtml('/tmp/privacy-policy.html', tagged);
  assert.equal(result.changed, false);
});
