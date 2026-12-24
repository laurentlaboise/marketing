const { test } = require('node:test');
const assert = require('node:assert/strict');
const { rewriteSiteUrl, rewriteMenuTree } = require('../src/lib/canonical-site-url');

test('old .website URLs rewrite to the live .com domain', () => {
  assert.equal(
    rewriteSiteUrl('https://wordsthatsells.website/en/articles/logo.html'),
    'https://wordsthatsells.com/en/articles/logo.html'
  );
  assert.equal(
    rewriteSiteUrl('https://www.wordsthatsells.website/en/'),
    'https://wordsthatsells.com/en/'
  );
});

test('old .website emails rewrite to the live .com mailbox', () => {
  assert.equal(rewriteSiteUrl('info@wordsthatsells.website'), 'info@wordsthatsells.com');
});

test('Instagram handle that contains .website stays unchanged', () => {
  assert.equal(
    rewriteSiteUrl('https://www.instagram.com/wordsthatsells.website.laos/'),
    'https://www.instagram.com/wordsthatsells.website.laos/'
  );
});

test('menu trees rewrite nested footer links', () => {
  const tree = rewriteMenuTree([
    { label: 'Services', url: 'https://wordsthatsells.website/en/digital-marketing-services/', children: [
      { label: 'SEO', url: '/en/digital-marketing-services/', children: [] },
    ] },
  ]);
  assert.equal(tree[0].url, 'https://wordsthatsells.com/en/digital-marketing-services/');
  assert.equal(tree[0].children[0].url, '/en/digital-marketing-services/');
});
