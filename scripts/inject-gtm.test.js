#!/usr/bin/env node
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { upgradeHtml, CONTAINER_ID } = require('./inject-gtm.js');

const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<!-- wts-consent:end -->
<title>Home</title>
</head>
<body><h1>Home</h1></body>
</html>
`;

test('installs the .com Tag Manager container after consent defaults', () => {
  const result = upgradeHtml(PAGE);
  assert.equal(result.changed, true);
  assert.match(result.html, new RegExp(CONTAINER_ID));
  assert.match(result.html, /wts-gtm:body:start/);
  assert.ok(result.html.indexOf('wts-consent:end') < result.html.indexOf(CONTAINER_ID));
});

test('is idempotent', () => {
  const first = upgradeHtml(PAGE);
  const second = upgradeHtml(first.html);
  assert.equal(second.changed, false);
  assert.equal((second.html.match(new RegExp(CONTAINER_ID, 'g')) || []).length, 2);
});
