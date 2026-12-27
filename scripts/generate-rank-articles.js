#!/usr/bin/env node
/**
 * Bake the first ranking-article batch as static HTML, then link them
 * from the English articles listing. Sitemap regeneration is separate:
 *   node scripts/generate-sitemap.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const articles = require('./data/rank-articles');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'en', 'articles');
const LISTINGS = [
  path.join(ROOT, 'en', 'resources', 'articles', 'index.html'),
  path.join(ROOT, 'th', 'resources', 'articles', 'index.html'),
  path.join(ROOT, 'fr', 'resources', 'articles', 'index.html'),
];
const QUEUE = path.join(ROOT, 'seo', 'keyword-matrix', 'article-queue.json');
const PUBLISHED = '2026-12-27T00:00:00.000Z';
const OG_IMAGE = 'https://wordsthatsells.com/images/AIDigitalMarketingthailandlaossoutheastasia-1280.webp';

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function wordCount(html) {
  return String(html || '')
    .replace(/<[^>]+>/g, ' ')
    .split(/\s+/)
    .filter(Boolean).length;
}

function faqSchema(article, url) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    '@id': `${url}#faq`,
    mainEntity: article.faqs.map((faq) => ({
      '@type': 'Question',
      name: faq.q,
      acceptedAnswer: { '@type': 'Answer', text: faq.a },
    })),
  };
}

function renderArticle(article) {
  const url = `https://wordsthatsells.com/en/articles/${article.slug}.html`;
  const words = wordCount(article.body);
  const minutes = Math.max(4, Math.ceil(words / 200));
  const faqHtml = article.faqs.map((faq) => (
    `<h3>${escapeHtml(faq.q)}</h3><p>${escapeHtml(faq.a)}</p>`
  )).join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<!-- wts-consent:start -->
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('consent', 'default', {
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
    analytics_storage: 'denied',
    functionality_storage: 'granted',
    security_storage: 'granted',
    wait_for_update: 500
  });
  gtag('set', 'ads_data_redaction', true);
  gtag('set', 'url_passthrough', true);
</script>
<!-- wts-consent:end -->
<!-- Google Tag Manager -->
<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':
new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],
j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src=
'https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);
})(window,document,'script','dataLayer','GTM-MHF9BQ5D');</script>
<!-- End Google Tag Manager -->
<!-- GA4 G-LMRKC1VBBB -->
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${escapeHtml(article.seoTitle)}</title>
    <meta name="description" content="${escapeHtml(article.description)}">
    <meta name="robots" content="index, follow">
    <meta name="keywords" content="${escapeHtml(article.keywords.join(', '))}">
    <link rel="canonical" href="${url}">
    <link rel="alternate" hreflang="en" href="${url}">
    <link rel="alternate" hreflang="x-default" href="${url}">
    <link rel="stylesheet" href="/css/main.css">
    <link rel="stylesheet" href="/css/share-dock.css?v=20261225share6">
    <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0-beta3/css/all.min.css">
    <meta property="og:site_name" content="WordsThatSells.com">
    <meta property="og:type" content="article">
    <meta property="og:title" content="${escapeHtml(article.title)}">
    <meta property="og:description" content="${escapeHtml(article.description)}">
    <meta property="og:image" content="${OG_IMAGE}">
    <meta property="og:url" content="${url}">
    <meta property="article:published_time" content="${PUBLISHED}">
    <meta property="article:modified_time" content="${PUBLISHED}">
    <meta property="article:author" content="Laurent Laboise">
    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:title" content="${escapeHtml(article.title)}">
    <meta name="twitter:description" content="${escapeHtml(article.description)}">
    <meta name="twitter:image" content="${OG_IMAGE}">
    <script type="application/ld+json">
${JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Article',
        '@id': `${url}#article`,
        headline: article.title,
        description: article.description,
        image: OG_IMAGE,
        datePublished: PUBLISHED,
        dateModified: PUBLISHED,
        inLanguage: 'en',
        author: { '@type': 'Person', name: 'Laurent Laboise', url: 'https://wordsthatsells.com/en/company/about-us/' },
        publisher: { '@type': 'Organization', name: 'WordsThatSells', url: 'https://wordsthatsells.com/' },
        mainEntityOfPage: url,
        keywords: article.keywords.join(', '),
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://wordsthatsells.com/' },
          { '@type': 'ListItem', position: 2, name: 'Articles', item: 'https://wordsthatsells.com/en/resources/articles/' },
          { '@type': 'ListItem', position: 3, name: article.title },
        ],
      },
    ],
  }, null, 2)}
    </script>
    <script type="application/ld+json">
${JSON.stringify(faqSchema(article, url), null, 2)}
    </script>
    <style>
      body { font-family: Poppins, system-ui, sans-serif; color: #122a3f; background: #fff; margin: 0; }
      .container { width: min(100% - 2rem, 860px); margin: 0 auto; padding: 2rem 0 4rem; }
      .back-link { color: #d62b83; text-decoration: none; font-weight: 600; }
      .article-header h1 { font-size: clamp(1.8rem, 4vw, 2.4rem); line-height: 1.2; }
      .article-meta { display: flex; flex-wrap: wrap; gap: 1rem; color: #52606d; font-size: 0.95rem; }
      .article-content { font-size: 1.05rem; line-height: 1.7; }
      .article-content h2 { margin-top: 2rem; }
      .article-content a { color: #d62b83; }
      .featured-image { width: 100%; height: auto; border-radius: 12px; margin: 1.25rem 0; }
      .cta-box { background: #d62b83; color: #fff; padding: 2rem; border-radius: 12px; margin: 2rem 0; }
      .cta-box a { color: #fff; font-weight: 700; }
    </style>
</head>
<body>
<!-- Google Tag Manager (noscript) -->
<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-MHF9BQ5D"
height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>
<!-- End Google Tag Manager (noscript) -->
    <div class="container">
        <a href="/en/resources/articles/" class="back-link"><i class="fas fa-arrow-left"></i> Back to All Articles</a>
        <article id="article-container">
            <header class="article-header">
                <h1>${escapeHtml(article.title)}</h1>
                <div class="article-meta">
                    <span><i class="fas fa-calendar"></i> <time datetime="${PUBLISHED}">December 27, 2026</time></span>
                    <span><i class="fas fa-clock"></i> ${minutes} min read</span>
                    <span><i class="fas fa-user-edit"></i> Laurent Laboise · Founder</span>
                    <span>${escapeHtml(article.category)}</span>
                </div>
            </header>
            <img src="${OG_IMAGE}" alt="${escapeHtml(article.title)}" class="featured-image">
            <div class="article-content">
${article.body}
<h2 id="faq">Questions SMEs ask before they hire</h2>
${faqHtml}
<div class="cta-box">
  <h2>Talk through your shortlist</h2>
  <p>Bring the queries you want to earn and the offer you actually sell. We will say whether SEO, content, social, web, or automation should come first.</p>
  <p><a href="/en/company/contact-us/">Request a consultation</a> · <a href="/en/digital-marketing-services/prices/">See published plans</a></p>
</div>
            </div>
        </article>
    </div>
    <script src="/js/services/footer-loader.js"></script>
</body>
</html>
`;
}

function staticArticleBlock(article) {
  return `            {
                id: 'static-${article.slug}',
                title: '${article.title.replace(/'/g, "\\'")}',
                slug: '${article.slug}',
                categories: ['${article.category}', 'Vientiane', 'SME'],
                image: '${OG_IMAGE}',
                short_description: '${article.description.replace(/'/g, "\\'")}',
                date: '2026-12-27',
                featured: false,
                published_url: 'https://wordsthatsells.com/en/articles/${article.slug}.html',
                sidebar_content: '<p>${article.description.replace(/'/g, "\\'")}</p>',
                full_article_content: ''
            },
`;
}

function upsertListingFile(listingPath, article) {
  if (!fs.existsSync(listingPath)) return false;
  let html = fs.readFileSync(listingPath, 'utf8');
  const href = `/en/articles/${article.slug}.html`;
  let changed = false;
  if (!html.includes(href)) {
    const item = `                        <li><a href="${href}">${escapeHtml(article.title)}</a></li>\n`;
    html = html.split('<ul class="article-crawl-list">\n').join(`<ul class="article-crawl-list">\n${item}`);
    changed = true;
  }
  if (html.includes('const STATIC_ARTICLES = [') && !html.includes(`slug: '${article.slug}'`)) {
    html = html.replace('const STATIC_ARTICLES = [\n', `const STATIC_ARTICLES = [\n${staticArticleBlock(article)}`);
    changed = true;
  }
  if (changed) fs.writeFileSync(listingPath, html);
  return changed;
}

function upsertListing(article) {
  return LISTINGS.some((listingPath) => upsertListingFile(listingPath, article));
}

function markQueue() {
  if (!fs.existsSync(QUEUE)) return;
  const data = JSON.parse(fs.readFileSync(QUEUE, 'utf8'));
  data.clusters = data.clusters.map((cluster) => {
    const hit = articles.find((article) => (
      (cluster.cluster.includes('digital-marketing__vientiane') && article.slug.includes('digital-marketing'))
      || (cluster.cluster.includes('seo__vientiane') && article.slug.includes('seo-agency'))
      || (cluster.cluster.includes('social__vientiane') && article.slug.includes('social-media'))
      || (cluster.cluster.includes('ai__vientiane') && article.slug.includes('ai-marketing'))
      || (cluster.cluster.includes('content__vientiane') && article.slug.includes('content-marketing'))
      || (cluster.cluster.includes('web__vientiane') && article.slug.includes('web-development'))
    ));
    if (!hit) return cluster;
    return {
      ...cluster,
      status: 'published',
      published_slug: hit.slug,
      published_url: `/en/articles/${hit.slug}.html`,
    };
  });
  fs.writeFileSync(QUEUE, `${JSON.stringify(data, null, 2)}\n`);
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const written = [];
  for (const article of articles) {
    const words = wordCount(`${article.body} ${article.faqs.map((f) => `${f.q} ${f.a}`).join(' ')}`);
    if (words < 800) {
      throw new Error(`${article.slug} is only ${words} words; need 800+`);
    }
    const out = path.join(OUT_DIR, `${article.slug}.html`);
    fs.writeFileSync(out, renderArticle(article));
    upsertListing(article);
    written.push({ slug: article.slug, words, url: `/en/articles/${article.slug}.html` });
  }
  markQueue();
  process.stdout.write(`${JSON.stringify({ written }, null, 2)}\n`);
}

if (require.main === module) main();

module.exports = { renderArticle, wordCount };
