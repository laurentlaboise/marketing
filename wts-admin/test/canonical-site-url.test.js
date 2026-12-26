const { test } = require('node:test');
const assert = require('node:assert/strict');
const { rewriteSiteUrl, rewriteMenuTree, rewriteGlossaryAsset, rewriteGlossaryArticleLink, plainGlossaryText, sanitizeGlossaryHtml } = require('../src/lib/canonical-site-url');

test('old .website URLs rewrite to the live .com domain', () => {
  assert.equal(
    rewriteSiteUrl('https://wordsthatsells.website/en/articles/logo.html'),
    'https://wordsthatsells.com/en/articles/logo.html'
  );
  assert.equal(
    rewriteSiteUrl('https://www.wordsthatsells.website/en/'),
    'https://wordsthatsells.com/en/'
  );
  assert.equal(
    rewriteSiteUrl('https://admin.wordsthatsells.website/images/2203c36e-49f6-481a-8c4f-db875a3c98e0'),
    'https://admin.wordsthatsells.com/images/2203c36e-49f6-481a-8c4f-db875a3c98e0'
  );
  assert.equal(
    rewriteSiteUrl('<a href="https://admin.wordsthatsells.website/images/x">Choose an</a>'),
    '<a href="https://admin.wordsthatsells.com/images/x">Choose an</a>'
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

test('glossary copy drops auto-link markup and keeps the visible words', () => {
  assert.equal(
    plainGlossaryText('fast-loading mobile <a href="/en/resources/glossary/optimizing-web-pages-for-seo-2026.html" class="auto-linked auto-linked-glossary">web pages</a>, enhancing mobile SEO'),
    'fast-loading mobile web pages, enhancing mobile SEO'
  );
  assert.equal(plainGlossaryText('Speed'), 'Speed');
  assert.equal(plainGlossaryText(''), '');
});

test('glossary API keeps safe auto-links and drops unsafe markup', () => {
  assert.equal(
    sanitizeGlossaryHtml('A Laotian eco-tourism <a href="/company/" class="auto-linked auto-linked-page" data-type="page">company</a> optimizes their <a href="https://wordsthatsells.website/en/resources/glossary/website-seo-fundamentals-2026.html" class="auto-linked auto-linked-glossary" data-type="glossary">website</a>.'),
    'A Laotian eco-tourism <a href="/company/" class="auto-linked auto-linked-page" data-type="page">company</a> optimizes their <a href="/en/resources/glossary/website-seo-fundamentals-2026.html" class="auto-linked auto-linked-glossary" data-type="glossary">website</a>.'
  );
  assert.equal(
    sanitizeGlossaryHtml('See <a href="javascript:alert(1)">this</a> and <script>alert(1)</script> later.'),
    'See this and alert(1) later.'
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
