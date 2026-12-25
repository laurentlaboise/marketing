const { test } = require('node:test');
const assert = require('node:assert/strict');
const { rewriteSiteUrl, rewriteMenuTree, rewriteGlossaryAsset, rewriteGlossaryArticleLink } = require('../src/lib/canonical-site-url');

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

test('glossary article links leave .website and land on the term page', () => {
  assert.equal(
    rewriteGlossaryArticleLink(
      'https://wordsthatsells.website/en/resources/glossary/amp-accelerated-mobile-pages-guide-2026.html',
      'amp-accelerated-mobile-pages-guide-2026'
    ),
    'https://wordsthatsells.com/en/resources/glossary/amp-accelerated-mobile-pages-guide-2026.html'
  );
  assert.equal(
    rewriteGlossaryArticleLink(
      'https://wordsthatsells.website/en/resources/glossary/onpage-optimization-checklist-2026.html',
      'progressive-web-apps'
    ),
    'https://wordsthatsells.com/en/resources/glossary/progressive-web-apps.html'
  );
  assert.equal(
    rewriteGlossaryArticleLink(
      'https://wordsthatsells.website/en/resources/glossary/rich-snippets-with-structured-data-2026.html',
      'structured-data-implementation-2026'
    ),
    'https://wordsthatsells.com/en/resources/glossary/structured-data-implementation-2026.html'
  );
  assert.equal(
    rewriteGlossaryAsset('https://cdn.jsdelivr.net/gh/laurentlaboise/marketing@main/images/user-experience.webp'),
    'https://wordsthatsells.com/images/user-experience.webp'
  );
  assert.equal(
    rewriteGlossaryAsset('https://wordsthatsells.website/images/backlinks-seo-link-building-guide.webp'),
    'https://wordsthatsells.com/images/backlinks-seo-link-building-guide.webp'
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
