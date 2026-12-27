#!/usr/bin/env node
/**
 * Human-readable sitemap at /en/sitemap/.
 * Lists every English URL from sitemap-google.xml so crawlers and visitors
 * can reach the same set Google is asked to index.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const GOOGLE = path.join(ROOT, 'sitemap-google.xml');
const OUT_DIR = path.join(ROOT, 'en', 'sitemap');
const OUT = path.join(OUT_DIR, 'index.html');

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function labelFor(url) {
  const pathName = url.replace('https://wordsthatsells.com', '') || '/';
  if (pathName === '/') return 'Home';
  return pathName.replace(/\/$/, '').split('/').filter(Boolean).pop()
    .replace(/\.html$/, '')
    .replace(/-/g, ' ');
}

function groupFor(url) {
  const pathName = url.replace('https://wordsthatsells.com', '') || '/';
  if (pathName === '/' || pathName === '/en/') return 'Home';
  if (pathName.includes('/articles/')) return 'Articles';
  if (/\/(digital-marketing-agency-laos|seo-agency-laos|digital-marketing-vientiane|seo-vientiane)\//.test(pathName)) {
    return 'Laos and Vientiane pages';
  }
  if (pathName.includes('/digital-marketing-services/')) return 'Services';
  if (pathName.includes('/company/')) return 'Company';
  if (pathName.includes('/resources/')) return 'Resources';
  return 'Other pages';
}

function main() {
  const xml = fs.readFileSync(GOOGLE, 'utf8');
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
  const groups = new Map();
  for (const url of urls) {
    const group = groupFor(url);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(url);
  }
  const order = ['Home', 'Laos and Vientiane pages', 'Services', 'Articles', 'Resources', 'Company', 'Other pages'];
  const sections = order.filter((name) => groups.has(name)).map((name) => {
    const items = groups.get(name).map((url) => (
      `      <li><a href="${escapeHtml(url.replace('https://wordsthatsells.com', '') || '/')}">${escapeHtml(labelFor(url))}</a></li>`
    )).join('\n');
    return `    <h2>${escapeHtml(name)}</h2>\n    <ul>\n${items}\n    </ul>`;
  }).join('\n');

  const html = `<!DOCTYPE html>
<html lang="en" id="top">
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
  <title>Sitemap | WordsThatSells</title>
  <meta name="description" content="HTML sitemap of WordsThatSells pages, including Laos and Vientiane SEO pages, services, articles, and resources.">
  <meta name="robots" content="index, follow">
  <link rel="canonical" href="https://wordsthatsells.com/en/sitemap/">
  <link rel="alternate" hreflang="en" href="https://wordsthatsells.com/en/sitemap/">
  <link rel="alternate" hreflang="x-default" href="https://wordsthatsells.com/en/sitemap/">
  <link rel="stylesheet" href="/css/main.css">
  <meta property="og:type" content="website">
  <meta property="og:url" content="https://wordsthatsells.com/en/sitemap/">
  <meta property="og:title" content="Sitemap | WordsThatSells">
  <meta property="og:description" content="HTML sitemap of WordsThatSells pages, including Laos and Vientiane SEO pages, services, articles, and resources.">
  <meta property="og:image" content="https://wordsthatsells.com/images/AIDigitalMarketingthailandlaossoutheastasia-1280.webp">
  <style>
    body { font-family: Poppins, system-ui, sans-serif; color: #122a3f; margin: 0; }
    .wrap { width: min(100% - 2rem, 920px); margin: 0 auto; padding: 2.5rem 0 4rem; }
    h1 { font-size: clamp(1.8rem, 4vw, 2.5rem); line-height: 1.2; }
    h2 { margin-top: 2rem; }
    li { margin: 0.35rem 0; line-height: 1.5; }
    a { color: #d62b83; }
  </style>
</head>
<body>
<!-- Google Tag Manager (noscript) -->
<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-MHF9BQ5D" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>
<!-- End Google Tag Manager (noscript) -->
  <main class="wrap">
    <p><a href="/">Home</a></p>
    <h1>Sitemap</h1>
    <p>This page lists the public English URLs from the Google sitemap. Machine-readable files: <a href="/sitemap-index.xml">sitemap index</a>, <a href="/sitemap-google.xml">Google sitemap</a>, <a href="/sitemap.xml">full sitemap</a>.</p>
${sections}
  </main>
  <script src="/js/google-consent.js" defer></script>
</body>
</html>
`;

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT, html);
  process.stdout.write(`[html-sitemap] ${urls.length} URLs → en/sitemap/index.html\n`);
}

if (require.main === module) main();

module.exports = { groupFor, labelFor };
