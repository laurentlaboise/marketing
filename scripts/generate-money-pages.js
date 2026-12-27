#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const pages = require('./data/money-pages');

const ROOT = path.resolve(__dirname, '..');
const OG = 'https://wordsthatsells.com/images/AIDigitalMarketingthailandlaossoutheastasia-1280.webp';

function esc(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function render(page) {
  const url = `https://wordsthatsells.com/en/${page.slug}/`;
  const faq = page.faqs.map((item) => `<h3>${esc(item.q)}</h3><p>${esc(item.a)}</p>`).join('\n');
  const sections = page.sections.map((item) => `<h2>${esc(item.h2)}</h2><p>${esc(item.body)}</p>`).join('\n');
  const related = page.related.map(([href, label]) => `<a href="${href}">${esc(label)}</a>`).join(' · ');

  return `<!DOCTYPE html>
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
    <title>${esc(page.seoTitle)}</title>
    <meta name="description" content="${esc(page.description)}">
    <meta name="keywords" content="${esc(page.keywords)}">
    <meta name="robots" content="index, follow">
    <link rel="canonical" href="${url}">
    <link rel="alternate" hreflang="en" href="${url}">
    <link rel="alternate" hreflang="x-default" href="${url}">
    <link rel="stylesheet" href="/css/main.css">
    <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0-beta3/css/all.min.css">
    <meta property="og:type" content="website">
    <meta property="og:url" content="${url}">
    <meta property="og:title" content="${esc(page.seoTitle)}">
    <meta property="og:description" content="${esc(page.description)}">
    <meta property="og:image" content="${OG}">
    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:title" content="${esc(page.seoTitle)}">
    <meta name="twitter:description" content="${esc(page.description)}">
    <meta name="twitter:image" content="${OG}">
    <script type="application/ld+json">
${JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'ProfessionalService',
        '@id': `${url}#service`,
        name: page.title,
        url,
        description: page.description,
        areaServed: page.slug.includes('vientiane') ? 'Vientiane, Laos' : 'Laos',
        provider: {
          '@type': 'LocalBusiness',
          name: 'WordsThatSells',
          url: 'https://wordsthatsells.com/',
          telephone: '+8562055528034',
          address: {
            '@type': 'PostalAddress',
            streetAddress: '20 Rue Samsenthai',
            addressLocality: 'Vientiane',
            addressCountry: 'LA',
          },
        },
      },
      {
        '@type': 'FAQPage',
        mainEntity: page.faqs.map((item) => ({
          '@type': 'Question',
          name: item.q,
          acceptedAnswer: { '@type': 'Answer', text: item.a },
        })),
      },
    ],
  }, null, 2)}
    </script>
    <style>
      body { font-family: Poppins, system-ui, sans-serif; color: #122a3f; margin: 0; }
      .wrap { width: min(100% - 2rem, 860px); margin: 0 auto; padding: 2.5rem 0 4rem; }
      h1 { font-size: clamp(1.8rem, 4vw, 2.5rem); line-height: 1.2; }
      p, li { line-height: 1.7; }
      a { color: #d62b83; }
      .cta { display: flex; flex-wrap: wrap; gap: 0.75rem; margin: 1.5rem 0; }
      .cta a { display: inline-block; padding: 0.7rem 1.1rem; border-radius: 8px; text-decoration: none; font-weight: 700; }
      .cta .primary { background: #d62b83; color: #fff; }
      .cta .secondary { border: 2px solid #d62b83; }
    </style>
</head>
<body>
<!-- Google Tag Manager (noscript) -->
<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-MHF9BQ5D" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>
<!-- End Google Tag Manager (noscript) -->
  <main class="wrap">
    <p><a href="/en/digital-marketing-services/">Digital marketing services</a></p>
    <h1>${esc(page.h1)}</h1>
    <p>${esc(page.lead)}</p>
    <div class="cta">
      <a class="primary" href="/en/company/contact-us/">Contact the Vientiane team</a>
      <a class="secondary" href="/en/digital-marketing-services/prices/">See published plans</a>
    </div>
    ${sections}
    <h2>Questions</h2>
    ${faq}
    <p>Related: ${related}</p>
    <p>Office: 20 Rue Samsenthai, Vientiane, Laos · WhatsApp +856 20 5552 8034 · <a href="mailto:info@wordsthatsells.com">info@wordsthatsells.com</a></p>
  </main>
  <script src="/js/services/footer-loader.js"></script>
</body>
</html>
`;
}

function main() {
  const written = [];
  for (const page of pages) {
    const dir = path.join(ROOT, 'en', page.slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), render(page));
    written.push(`/en/${page.slug}/`);
  }
  process.stdout.write(`${JSON.stringify({ written }, null, 2)}\n`);
}

if (require.main === module) main();
