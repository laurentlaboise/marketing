#!/usr/bin/env node
/**
 * Generate SEO detail pages for each AI tool.
 *
 * URL pattern (like aitoolsdirectory.com/tool/{slug}):
 *   /en/resources/ai-tools/{slug}/index.html
 *
 * Data source: wts-admin/database/seed/top-100-ai-tools.json
 * (same seed used by admin — frontend still hydrates from public API)
 *
 * Usage:
 *   node scripts/generate-ai-tool-pages.js
 *   node scripts/generate-ai-tool-pages.js --clean
 *   node scripts/generate-ai-tool-pages.js --skip-slugs dora-ai,groq
 *
 * Pages listed in config/ai-tool-handwritten.js are localized reviews.
 * This script only writes English; skip those slugs if you later add EN
 * handwritten copies so a regenerate cannot wipe them.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SEED = path.join(ROOT, 'wts-admin/database/seed/top-100-ai-tools.json');
const OUT_DIR = path.join(ROOT, 'en/resources/ai-tools');
const SITE = 'https://wordsthatsells.com';
const GTAG = fs.readFileSync(path.join(ROOT, 'partials/gtag.html'), 'utf8').trim();
const CLEAN = process.argv.includes('--clean');

function parseSkipSlugs(argv) {
  const skip = new Set();
  const addHandwritten = argv.includes('--skip-handwritten') || argv.includes('--skip-slugs');
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--skip-slugs' && argv[i + 1]) {
      String(argv[++i]).split(',').map((s) => s.trim()).filter(Boolean).forEach((s) => skip.add(s));
    }
  }
  if (addHandwritten && !skip.size) {
    try {
      const handwritten = require(path.join(ROOT, 'config/ai-tool-handwritten.js'));
      for (const rel of handwritten.pages || []) {
        const m = rel.match(/resources\/ai-tools\/([^/]+)\//);
        if (m) skip.add(m[1]);
      }
    } catch {
      /* optional */
    }
  }
  return skip;
}

const SKIP_SLUGS = parseSkipSlugs(process.argv);

/**
 * Seed rows were bulk-filled with identical clone bullets. Future pages
 * should only render fields that look tool-specific. Generic lines are dropped.
 */
const GENERIC_SEED_LINE = /(?:capabilities for teams|Web access for collaboration|Fits marketing|Integrates into modern SaaS|Actively maintained product|Regular product updates from the vendor|Widely recognized in the AI ecosystem|Strong product momentum|Useful for SEA digital marketing|Recognized among top tools|Useful for digital marketing and ops|Scales from individual to team|Pricing can (?:increase|grow)|May need onboarding|Advanced features may need onboarding|Outputs still need human|AI outputs still need human review)/i;

function seedSpecific(items) {
  const arr = Array.isArray(items) ? items.filter(Boolean) : [];
  return arr.filter((item) => !GENERIC_SEED_LINE.test(String(item)));
}

function slugify(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'tool';
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escAttr(s) {
  return esc(s).replace(/'/g, '&#39;');
}

function paragraphs(text) {
  const raw = String(text || '').trim();
  if (!raw) return '<p>Details coming soon.</p>';
  return raw
    .split(/\n\s*\n|\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${esc(p)}</p>`)
    .join('\n');
}

function listHtml(items, empty = 'Details coming soon.') {
  const arr = Array.isArray(items) ? items.filter(Boolean) : [];
  if (!arr.length) return `<ul><li>${esc(empty)}</li></ul>`;
  return `<ul>${arr.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`;
}

function loadTools() {
  const raw = JSON.parse(fs.readFileSync(SEED, 'utf8'));
  const tools = Array.isArray(raw) ? raw : raw.tools || [];
  const used = new Set();
  return tools.map((t) => {
    let base = t.slug ? slugify(t.slug) : slugify(t.name);
    let slug = base;
    let n = 2;
    while (used.has(slug)) slug = `${base}-${n++}`;
    used.add(slug);
    return Object.assign({}, t, { slug });
  });
}

function clipMeta(text, limit = 158) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= limit) return clean;
  const cut = clean.slice(0, limit);
  const space = cut.lastIndexOf(' ');
  return `${(space > 80 ? cut.slice(0, space) : cut).replace(/[.,;:]+$/, '')}…`;
}

const SHARE_USE = {
  'Conversational AI': 'drafting, research, and day-to-day assistant work',
  'Research AI': 'source-backed research and briefings',
  'SEO AI': 'keyword, backlink, and content research',
  'Writing AI': 'clearer marketing and website copy',
  'Video AI': 'explainers, ads, and social video',
  'Image Generation': 'original images for campaigns and content',
  'Image Tools': 'cleaning up and preparing marketing images',
  'Design AI': 'layouts, mockups, and visual drafts',
  'Coding AI': 'writing, reviewing, and shipping code',
  'Automation': 'connecting apps and removing repetitive work',
  'Marketing Automation': 'campaign workflows and follow-up',
  'Sales AI': 'prospecting, outreach, and pipeline work',
  'Customer Service': 'support replies and customer conversations',
  'Voice AI': 'voiceovers, narration, and spoken content',
  'Transcription': 'turning calls and videos into searchable notes',
  'Analytics AI': 'reading performance data and finding patterns',
  'Email Marketing': 'email campaigns and audience follow-up',
  'Email AI': 'inbox triage and faster email replies',
  'Presentations': 'decks and client presentations',
  'Productivity': 'notes, planning, and everyday team work',
  'No-Code': 'building pages and apps without a developer',
  'AI Platform': 'running models and AI apps in production',
  'AI Frameworks': 'building custom AI apps and agents',
  'Vector DB': 'search and retrieval over your own content',
  'Backend': 'the data and auth layer behind an app'
};

function firstSentence(text) {
  const clean = String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/\.\s+[^.]+ sits in the .+$/i, '')
    .trim();
  const match = clean.match(/^(.+?[.!?])(?:\s|$)/);
  return (match ? match[1] : clean).replace(/[.…]+$/, '').trim();
}

const SHARE_FIT = {
  'Conversational AI': {
    need: 'you need a daily assistant for writing, research, or planning',
    skip: 'you only need one specialist tool such as SEO, video, or design'
  },
  'Research AI': {
    need: 'you need answers tied to sources or your own documents',
    skip: 'you only need image, video, or design generation'
  },
  'SEO AI': {
    need: 'you work on keywords, backlinks, or search content',
    skip: 'search visibility is not part of your work'
  },
  'Writing AI': {
    need: 'you publish marketing, website, or client copy',
    skip: 'you do not write or edit public-facing text'
  },
  'Video AI': {
    need: 'you need explainers, ads, or social video',
    skip: 'you do not produce video'
  },
  'Image Generation': {
    need: 'you need original campaign or content images',
    skip: 'you only need photo cleanup or layout tools'
  },
  'Image Tools': {
    need: 'you need to clean up or prepare marketing images',
    skip: 'you need a full image generator or design suite'
  },
  'Design AI': {
    need: 'you need layouts, mockups, or visual drafts quickly',
    skip: 'you already have a designer and a finished brand system'
  },
  'Coding AI': {
    need: 'you write, review, or ship code',
    skip: 'you do not work in a codebase'
  },
  'Automation': {
    need: 'you want apps connected and repetitive work removed',
    skip: 'your workflow is already simple and manual'
  },
  'Marketing Automation': {
    need: 'you run campaign follow-up and nurture sequences',
    skip: 'you do not send ongoing marketing campaigns'
  },
  'Sales AI': {
    need: 'you prospect, outreach, or manage a pipeline',
    skip: 'you do not sell or follow up with leads'
  },
  'Customer Service': {
    need: 'you handle support replies and customer conversations',
    skip: 'you do not run a support inbox'
  },
  'Voice AI': {
    need: 'you need voiceovers, narration, or spoken content',
    skip: 'you do not publish audio or video with voice'
  },
  'Transcription': {
    need: 'you need calls or videos turned into searchable notes',
    skip: 'you do not record meetings, interviews, or videos'
  },
  'Analytics AI': {
    need: 'you need to read performance data and spot patterns',
    skip: 'you do not track campaign or product metrics'
  },
  'Email Marketing': {
    need: 'you send campaigns and follow up with an audience',
    skip: 'you do not run email marketing'
  },
  'Email AI': {
    need: 'you want faster inbox triage and replies',
    skip: 'email is not a daily workload for you'
  },
  'Presentations': {
    need: 'you build decks for clients or internal reviews',
    skip: 'you rarely present slides'
  },
  'Productivity': {
    need: 'you need notes, planning, and everyday team work in one place',
    skip: 'your current notes and planning tools already cover this'
  },
  'No-Code': {
    need: 'you need pages or apps without hiring a developer',
    skip: 'you already have a developer and a finished site'
  },
  'AI Platform': {
    need: 'you run models or AI apps in production',
    skip: 'you only need a ready-made chat or marketing tool'
  },
  'AI Frameworks': {
    need: 'you are building custom AI apps or agents',
    skip: 'you want a finished tool rather than a developer kit'
  },
  'Vector DB': {
    need: 'you need search over your own documents or product content',
    skip: 'you do not store content that an app must retrieve'
  },
  'Backend': {
    need: 'you need the data and login layer behind an app',
    skip: 'you are choosing a marketing tool rather than building software'
  }
};

function shareDescription(tool) {
  const name = tool.name || 'This tool';
  const first = firstSentence(tool.description) || `${name} is an AI tool`;
  const fit = SHARE_FIT[tool.category] || {
    need: 'you need practical help with marketing or operations',
    skip: 'you already have a tool that covers this job'
  };
  const pricing = tool.pricing_model || tool.pricing || '';
  const priceBit = pricing ? ` Pricing: ${pricing}.` : '';
  return `${name}: ${first}. Use it if ${fit.need}. Skip it if ${fit.skip}.${priceBit} Full review on WordsThatSells.`;
}

function relatedTools(tool, all, limit = 6) {
  return all
    .filter((t) => t.slug !== tool.slug && t.category === tool.category)
    .slice(0, limit);
}

function renderPage(tool, related) {
  const slug = tool.slug;
  const name = tool.name;
  const category = tool.category || 'AI Tools';
  const pricing = tool.pricing_model || tool.pricing || 'Unknown';
  const logo = tool.logo_url || tool.logo || '';
  const logoSrc = logo.startsWith('https://wordsthatsells.com/images/')
    ? logo.replace('https://wordsthatsells.com', '')
    : logo;
  const website = tool.website_url || tool.website_link || '';
  const appStore = tool.app_store_url || tool.app_store_link || '';
  const playStore = tool.play_store_url || tool.play_store_link || '';
  const features = seedSpecific(tool.features || tool.key_features || []);
  const pros = seedSpecific(tool.pros || []);
  const cons = seedSpecific(tool.cons || []);
  const whoShouldUse = seedSpecific(tool.who_should_use || tool.whoShouldUse || []);
  const description = tool.description || '';
  const shareDesc = shareDescription(tool);
  const pageCopy = shareDesc.replace(/\s*Full review on WordsThatSells\.?$/i, '').trim() || firstSentence(description) || `${name} is an AI tool.`;
  const metaDesc = clipMeta(pageCopy);
  const fit = SHARE_FIT[category] || {
    need: 'you need practical help with marketing or operations',
    skip: 'you already have a tool that covers this job'
  };
  const whoLines = whoShouldUse.length
    ? whoShouldUse
    : [`Use it if ${fit.need}.`, `Skip it if ${fit.skip}.`];
  const shareImage = `https://wordsthatsells.com/images/ai-tools/share/${slug}.png`;
  const canonical = `${SITE}/en/resources/ai-tools/${slug}/`;
  const title = `${name}: AI Tool Review, Features & Pricing | WordsThatSells`;

  const schema = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name,
    description: pageCopy,
    applicationCategory: category,
    operatingSystem: 'Web',
    url: canonical,
    image: logo || undefined,
    offers: {
      '@type': 'Offer',
      price: pricing.toLowerCase() === 'free' ? '0' : undefined,
      priceCurrency: 'USD',
      description: pricing,
      url: website || canonical
    },
    author: {
      '@type': 'Person',
      name: 'Laurent Laboise',
      url: 'https://wordsthatsells.com/en/company/laurent-laboise/'
    }
  };

  const relatedHtml = related.length
    ? related
        .map(
          (r) => `
      <a class="related-card" href="/en/resources/ai-tools/${escAttr(r.slug)}/">
        <strong>${esc(r.name)}</strong>
        <span>${esc(r.category || '')}</span>
      </a>`
        )
        .join('')
    : '<p class="muted">Explore more tools on the <a href="/en/resources/ai-tools/">AI tools directory</a>.</p>';

  const websiteBtn = website
    ? `<a class="btn btn-primary" href="${escAttr(website)}" target="_blank" rel="noopener noreferrer"><i class="fas fa-globe"></i> Visit website</a>`
    : '';
  const appBtn = appStore
    ? `<a class="btn btn-store apple" href="${escAttr(appStore)}" target="_blank" rel="noopener noreferrer"><i class="fab fa-apple"></i> App Store</a>`
    : '';
  const playBtn = playStore
    ? `<a class="btn btn-store google" href="${escAttr(playStore)}" target="_blank" rel="noopener noreferrer"><i class="fab fa-google-play"></i> Google Play</a>`
    : '';
  const storeNote =
    !appStore && !playStore
      ? '<p class="store-note">This tool is primarily web-based — open the website to get started.</p>'
      : '<p class="store-note">Store buttons open official listings in a new tab.</p>';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(title)}</title>
  <meta name="description" content="${escAttr(metaDesc)}">
  <meta name="robots" content="index, follow">
  <meta name="keywords" content="${escAttr(`${name}, ${category}, AI tool, ${name} review, ${name} pricing, digital marketing AI`)}">
  <link rel="canonical" href="${escAttr(canonical)}">
  <link rel="alternate" hreflang="en" href="${escAttr(canonical)}">
  <link rel="alternate" hreflang="th" href="${SITE}/th/resources/ai-tools/${escAttr(slug)}/">
  <link rel="alternate" hreflang="fr" href="${SITE}/fr/resources/ai-tools/${escAttr(slug)}/">
  <link rel="alternate" hreflang="x-default" href="${escAttr(canonical)}">
  <meta property="og:type" content="article">
  <meta property="og:title" content="${escAttr(`${name} — AI Tool Guide | WordsThatSells`)}">
  <meta property="og:description" content="${escAttr(shareDesc)}">
  <meta property="og:url" content="${escAttr(canonical)}">
  <meta property="og:site_name" content="WordsThatSells">
  <meta property="og:image" content="${escAttr(shareImage)}">
  <meta property="og:image:secure_url" content="${escAttr(shareImage)}">
  <meta property="og:image:type" content="image/png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="1200">
  <meta property="og:image:alt" content="${escAttr(`${name} logo`)}">
  <link rel="image_src" href="${escAttr(shareImage)}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escAttr(`${name} — AI Tool Guide | WordsThatSells`)}">
  <meta name="twitter:description" content="${escAttr(shareDesc)}">
  <meta name="twitter:image" content="${escAttr(shareImage)}">
  <link rel="stylesheet" href="/css/share-dock.css?v=20261225share6">
  <link rel="icon" type="image/png" sizes="32x32" href="/favicon/favicon-32x32.png">
  ${GTAG}
  <link rel="stylesheet" href="/css/main.css">
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;600;700&display=swap">
  <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css">
  <script type="application/ld+json">${JSON.stringify(schema)}</script>
  <style>
    :root { --navy:#122a3f; --magenta:#d62b83; --muted:#64748b; --border:#e2e8f0; --surface:#f8fafc; }
    body { font-family: Poppins, system-ui, sans-serif; color:#0f172a; background:#fff; margin:0; line-height:1.7; }
    .wrap { max-width: 920px; margin: 0 auto; padding: 1.25rem 1.25rem 3rem; }
    .crumb { font-size: .88rem; color: var(--muted); margin: 1.25rem 0 1rem; }
    .crumb a { color: var(--magenta); text-decoration:none; font-weight:600; }
    .hero { display:grid; grid-template-columns: 96px 1fr; gap: 1.1rem; align-items:start; margin-bottom: 1.5rem; }
    .hero img { width:96px; height:96px; border-radius:18px; border:1px solid var(--border); object-fit:contain; background:#fff; }
    .featured-image { display:block; width:100%; height:auto; border-radius:16px; margin:0 0 1.5rem; border:1px solid var(--border); }
    .badge { display:inline-flex; align-items:center; gap:.35rem; background:#fdf2f8; color:#9d174d; border:1px solid #fbcfe8; border-radius:999px; padding:.25rem .7rem; font-size:.78rem; font-weight:700; margin:0 .35rem .35rem 0; }
    .badge.neutral { background:var(--surface); color:#334155; border-color:var(--border); }
    h1 { font-size: clamp(1.6rem, 3vw, 2.15rem); line-height:1.2; margin:.35rem 0 .65rem; color:var(--navy); }
    .lead { color:#334155; font-size:1.02rem; }
    .cta-bar { display:flex; flex-wrap:wrap; gap:.65rem; margin: 1.25rem 0 1.75rem; }
    .btn { display:inline-flex; align-items:center; justify-content:center; gap:.45rem; border-radius:12px; padding:.7rem 1.1rem; min-height:44px; font-weight:700; text-decoration:none; font-size:.92rem; transition:background-color .2s ease-in-out, transform .2s ease-in-out; }
    .btn:active { transform:scale(.98); }
    .btn-primary { background:var(--magenta); color:#fff; }
    .btn-primary:hover { background:#b91c6f; }
    .btn-primary:active { background:#a1185f; }
    .btn-store,
    .btn-store:link,
    .btn-store:visited,
    .btn-store:hover,
    .btn-store:focus,
    .btn-store:active { color:#fff; }
    .btn-store { background:#111827; }
    .btn-store:hover,
    .btn-store:focus,
    .btn-store:active { background:#000000; color:#fff; }
    .btn-store.google { background:#0b57d0; }
    .btn-store.google:hover,
    .btn-store.google:focus,
    .btn-store.google:active { background:#0842a0; color:#fff; }
    .store-note { font-size:.85rem; color:var(--muted); margin:.25rem 0 0; width:100%; }
    section { margin: 1.75rem 0; }
    h2 { font-size:1.25rem; color:var(--navy); margin:0 0 .75rem; padding-bottom:.4rem; border-bottom:3px solid var(--magenta); }
    .card { background:var(--surface); border:1px solid var(--border); border-radius:16px; padding:1.1rem 1.2rem; }
    ul { margin:.35rem 0 0 1.1rem; }
    li { margin:.35rem 0; }
    .cols { display:grid; grid-template-columns:1fr 1fr; gap:1rem; }
    @media (max-width:720px){ .hero{grid-template-columns:72px 1fr} .hero img{width:72px;height:72px} .cols{grid-template-columns:1fr} }
    .related { display:grid; grid-template-columns:repeat(auto-fill,minmax(180px,1fr)); gap:.75rem; }
    .related-card { display:block; border:1px solid var(--border); border-radius:12px; padding:.85rem 1rem; text-decoration:none; color:inherit; background:#fff; }
    .related-card:hover { border-color:#f9a8d4; box-shadow:0 6px 18px rgba(15,23,42,.06); }
    .related-card strong { display:block; color:var(--navy); margin-bottom:.2rem; }
    .related-card span { font-size:.8rem; color:var(--muted); font-weight:600; }
    .muted { color:var(--muted); }
    .back { display:inline-flex; gap:.4rem; align-items:center; color:var(--magenta); font-weight:700; text-decoration:none; margin-bottom:1rem; }
  </style>
</head>
<body>
  <main class="wrap">
    <nav class="crumb" aria-label="Breadcrumb">
      <a href="/en/">Home</a> ·
      <a href="/en/resources/ai-tools/">AI Tools</a> ·
      <span>${esc(name)}</span>
    </nav>
    <a class="back" href="/en/resources/ai-tools/"><i class="fas fa-arrow-left"></i> All AI tools</a>

    <header class="hero">
      ${logo ? `<img src="${escAttr(logoSrc)}" alt="${escAttr(name)} logo" width="96" height="96" loading="eager">` : '<div></div>'}
      <div>
        <div>
          <span class="badge neutral"><i class="fas fa-folder-open"></i> ${esc(category)}</span>
          <span class="badge"><i class="fas fa-tag"></i> ${esc(pricing)}</span>
        </div>
        <h1>${esc(name)}</h1>
        <p class="lead">${esc(pageCopy)}</p>
      </div>
    </header>

    <img class="featured-image" alt="${escAttr(name)}" width="1200" height="630" hidden>

    <div class="cta-bar" id="get-tool">
      ${websiteBtn}
      ${appBtn}
      ${playBtn}
      ${storeNote}
    </div>

    <section>
      <h2>What is ${esc(name)}?</h2>
      <div class="card">
        ${paragraphs(pageCopy)}
      </div>
    </section>

    ${features.length ? `<section>
      <h2>Key features</h2>
      <div class="card">${listHtml(features)}</div>
    </section>` : ''}

    ${pros.length || cons.length ? `<section class="cols">
      ${pros.length ? `<div>
        <h2>Pros</h2>
        <div class="card">${listHtml(pros)}</div>
      </div>` : ''}
      ${cons.length ? `<div>
        <h2>Cons</h2>
        <div class="card">${listHtml(cons)}</div>
      </div>` : ''}
    </section>` : ''}

    <section>
      <h2>Who should use ${esc(name)}?</h2>
      <div class="card">${listHtml(whoLines)}</div>
    </section>

    <section>
      <h2>Pricing</h2>
      <div class="card">
        <p><strong>Listed model:</strong> ${esc(pricing)}. Confirm current plans on the official site — tiers and limits change often.</p>
      </div>
    </section>

    <section>
      <h2>Review and sources</h2>
      <div class="card">
        <p>Curated and reviewed by <a href="/en/company/laurent-laboise/">Laurent Laboise</a>, founder of WordsThatSells. This listing is based on the vendor website and public documentation. It is not a hands-on lab test and it does not use a star rating. Outbound links are not affiliate links.</p>
      </div>
    </section>

    <section>
      <h2>Get ${esc(name)}</h2>
      <div class="cta-bar">
        ${websiteBtn}
        ${appBtn}
        ${playBtn}
      </div>
    </section>

    <section>
      <h2>Related ${esc(category)} tools</h2>
      <div class="related">${relatedHtml}</div>
    </section>
  </main>

  <footer class="footer" data-i18n-links>
    <div class="container">
      <div class="footer-top">
        <div class="footer-brand">
          <img src="/images/SEO_AI_Digital_Marketing_Agency_Laos_Thailand_Asia_logo_with-words_white_colour_SVG.svg" alt="WordsThatSells" class="footer-logo" width="200" height="50">
          <div class="footer-brand-divider"></div>
          <p class="footer-brand-text">Laboise eworker Laos enterprise<br>Empowering businesses in Southeast Asia with AI-driven marketing.</p>
        </div>
        <div class="footer-grid"></div>
      </div>
      <div class="footer-bottom"></div>
    </div>
  </footer>
  <script src="/js/ai-tool-featured.js?v=20261226lib" defer></script>
  <script src="/js/share-dock.js?v=20261226lib" defer></script>
  <script src="/js/services/footer-loader.js"></script>
</body>
</html>
`;
}

function cleanOldToolDirs(tools) {
  if (!fs.existsSync(OUT_DIR)) return;
  const keep = new Set([
    'index.html',
    ...tools.map((t) => t.slug),
    'v0',
    'bardeen-ai',
    'aider-cli',
    'frase-ai',
    'methodology',
  ]);
  for (const ent of fs.readdirSync(OUT_DIR, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    if (keep.has(ent.name)) continue;
    // only remove generated slug dirs (no dots / special)
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(ent.name)) continue;
    fs.rmSync(path.join(OUT_DIR, ent.name), { recursive: true, force: true });
  }
}

function main() {
  const DUPLICATE_SLUGS = new Set(['v0', 'bardeen-ai', 'aider-cli', 'frase-ai']);
  const tools = loadTools().filter((t) => !DUPLICATE_SLUGS.has(t.slug) && t.status !== 'inactive');
  if (CLEAN) cleanOldToolDirs(tools);

  let written = 0;
  let skipped = 0;
  for (const tool of tools) {
    if (SKIP_SLUGS.has(tool.slug)) {
      skipped += 1;
      continue;
    }
    const dir = path.join(OUT_DIR, tool.slug);
    fs.mkdirSync(dir, { recursive: true });
    const related = relatedTools(tool, tools);
    fs.writeFileSync(path.join(dir, 'index.html'), renderPage(tool, related), 'utf8');
    written += 1;
  }

  // SEO helper: inject crawlable link list into directory index if marker exists
  const indexPath = path.join(OUT_DIR, 'index.html');
  if (fs.existsSync(indexPath)) {
    let indexHtml = fs.readFileSync(indexPath, 'utf8');
    const seoList = tools
      .map((t) => `<li><a href="/en/resources/ai-tools/${t.slug}/">${esc(t.name)}</a> — ${esc(t.category || 'AI')}</li>`)
      .join('\n');
    const block = `<!-- AI_TOOLS_SEO_LINKS_START -->
<nav class="ai-tools-seo-links" aria-label="All AI tools" style="position:absolute;left:-10000px;top:auto;width:1px;height:1px;overflow:hidden;">
  <h2>All AI tools</h2>
  <ul>
${seoList}
  </ul>
</nav>
<!-- AI_TOOLS_SEO_LINKS_END -->`;
    if (indexHtml.includes('AI_TOOLS_SEO_LINKS_START')) {
      indexHtml = indexHtml.replace(
        /<!-- AI_TOOLS_SEO_LINKS_START -->[\s\S]*?<!-- AI_TOOLS_SEO_LINKS_END -->/,
        block
      );
    } else if (indexHtml.includes('<div id="ai-tools-container"')) {
      indexHtml = indexHtml.replace(
        '<div id="ai-tools-container"',
        `${block}\n                <div id="ai-tools-container"`
      );
    }
    fs.writeFileSync(indexPath, indexHtml, 'utf8');
  }

  console.log(`[generate-ai-tool-pages] wrote ${written} pages → en/resources/ai-tools/{slug}/${skipped ? ` (skipped ${skipped} handwritten slugs)` : ''}`);
}

main();
