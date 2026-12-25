const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizePublicArticle, KOREA_SOURCES, KOREA_IMAGE, KOREA_URL } = require('../src/lib/public-article');

const KOREA_TEASER = `<article class="preview-card" data-teaser-source="content_labels">
  <img src="https://wordsthatsells.website/images/South%20Korea%20AI%20Law%20Compliance%20What%20Marketers%20Need%20to%20Know%20in%202026.png" alt="South Korea">
  <div>
    <span style="display:inline-block;background:#1f85c9;color:#fff;padding:4px 12px;border-radius:999px;font-size:12px;font-weight:600;margin-bottom:10px;">ai</span>
    <h2>South Korea AI Law Compliance Guide</h2>
    <h3>Sources</h3><div style="margin:0 0 16px;"><a href="https://admin.wordsthatsells.website/images/2203c36e-49f6-481a-8c4f-db875a3c98e0" target="_blank" rel="noopener noreferrer">Choose an </a></div>
  </div>
</article>`;

test('Korea listing pills use the real sources, AI category, and .com article URL', () => {
  const article = normalizePublicArticle({
    title: 'South Korea AI Law Compliance Guide',
    slug: 'south-korea-ai-law-compliance-guide',
    category: 'ai',
    categories: ['ai'],
    featured_image_url: 'https://wordsthatsells.website/images/South%20Korea%20AI%20Law%20Compliance%20What%20Marketers%20Need%20to%20Know%20in%202026.png',
    published_url: 'https://wordsthatsells.com/en/articles/ai-in-southeast-asia-market-opportunities-and-business-transformation-in-2026',
    teaser_content: KOREA_TEASER,
    content: KOREA_TEASER,
    content_labels: {
      sources: [{ name: 'Choose an ', url: 'https://admin.wordsthatsells.website/images/2203c36e-49f6-481a-8c4f-db875a3c98e0' }],
    },
    social_meta: {
      og_image: 'https://wordsthatsells.website/images/South%20Korea%20AI%20Law%20Compliance%20What%20Marketers%20Need%20to%20Know%20in%202026.png',
      canonical_url: 'https://wordsthatsells.website/en/articles/south-korea-ai-law-compliance-guide',
    },
  });

  assert.equal(article.category, 'AI');
  assert.deepEqual(article.categories, ['AI']);
  assert.equal(article.featured_image_url, KOREA_IMAGE);
  assert.equal(article.published_url, KOREA_URL);
  assert.deepEqual(article.content_labels.sources, KOREA_SOURCES);
  assert.match(article.teaser_content, />AI</);
  assert.match(article.teaser_content, /https:\/\/aibasicact\.kr\//);
  assert.match(article.teaser_content, /https:\/\/www\.koreaherald\.com\/article\/10659711/);
  assert.doesNotMatch(article.teaser_content, /Choose an/);
  assert.doesNotMatch(article.teaser_content, /wordsthatsells\.website/);
  assert.doesNotMatch(article.teaser_content, /admin\.wordsthatsells/);
  assert.equal(article.social_meta.canonical_url, KOREA_URL);
});

test('logo article images leave the old .website host', () => {
  const article = normalizePublicArticle({
    title: 'Logo Design in Laos: The Data-Backed Guide for 2026',
    slug: 'logo-design-in-laos-the-data-backed-guide-for-2026',
    category: 'Branding & Design',
    featured_image_url: 'https://wordsthatsells.website/images/products/logo-design-featured.webp',
    published_url: 'https://wordsthatsells.com/en/articles/logo-design-in-laos-the-data-backed-guide-for-2026.html',
    teaser_content: '<article><img src="https://wordsthatsells.website/images/products/logo-design-featured.webp"><h3>Sources</h3><div><a href="https://doi.org/10.1080/01449290500330448">Lindgaard 2006</a></div></article>',
    content_labels: {
      sources: [{ name: 'Lindgaard 2006', url: 'https://doi.org/10.1080/01449290500330448' }],
    },
  });
  assert.equal(article.featured_image_url, 'https://wordsthatsells.com/images/products/logo-design-featured.webp');
  assert.match(article.teaser_content, /https:\/\/doi\.org\/10\.1080\/01449290500330448/);
  assert.doesNotMatch(article.teaser_content, /wordsthatsells\.website/);
});
