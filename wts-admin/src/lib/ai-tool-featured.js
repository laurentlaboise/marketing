/**
 * AI tool featured images come from the Image Library. Public pages and
 * share cards read the stored URL; GitHub Pages HTML is updated on save
 * so crawlers see the same picture without a hardcoded one-off file.
 */
const githubContent = require('./github-content');
const { rewriteGlossaryAsset } = require('./canonical-site-url');

const LANGS = ['en', 'fr', 'th'];
const FEATURED_SCRIPT = '/js/ai-tool-featured.js?v=20261226seo';
const FEATURED_CSS = '    .featured-image { display:block; width:100%; height:auto; border-radius:16px; margin:0 0 1.5rem; border:1px solid var(--border); }';

function sanitizeFeaturedImage(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.startsWith('/images/') && !raw.startsWith('//')) return raw.slice(0, 2000);
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return rewriteGlossaryAsset(parsed.toString()).slice(0, 2000);
  } catch (_) {
    return '';
  }
}

function publicFeaturedImage(value) {
  const clean = sanitizeFeaturedImage(value);
  if (!clean) return '';
  if (clean.startsWith('/images/')) return 'https://wordsthatsells.com' + clean;
  return rewriteGlossaryAsset(clean) || clean;
}

function imageType(url) {
  if (/\.webp($|\?)/i.test(url)) return 'image/webp';
  if (/\.png($|\?)/i.test(url)) return 'image/png';
  if (/\.gif($|\?)/i.test(url)) return 'image/gif';
  return 'image/jpeg';
}

function escapeAttr(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function setMeta(html, attr, key, value) {
  const re = new RegExp(`<meta\\s+${attr}=["']${key}["']\\s+content=["'][^"']*["']\\s*/?>`, 'i');
  const tag = `<meta ${attr}="${key}" content="${escapeAttr(value)}">`;
  if (re.test(html)) return html.replace(re, tag);
  return html.replace(/<\/head>/i, `  ${tag}\n</head>`);
}

function setLink(html, rel, href) {
  const re = new RegExp(`<link\\s+rel=["']${rel}["']\\s+href=["'][^"']*["']\\s*/?>`, 'i');
  const tag = `<link rel="${rel}" href="${escapeAttr(href)}">`;
  if (re.test(html)) return html.replace(re, tag);
  return html.replace(/<\/head>/i, `  ${tag}\n</head>`);
}

function ensureFeaturedCss(html) {
  if (html.includes('.featured-image')) return html;
  return html.replace(/<\/style>/i, `${FEATURED_CSS}\n  </style>`);
}

function ensureFeaturedScript(html) {
  if (html.includes('/js/ai-tool-featured.js')) {
    return html.replace(/\/js\/ai-tool-featured\.js(?:\?[^"']*)?/g, FEATURED_SCRIPT);
  }
  if (html.includes('/js/share-dock.js')) {
    return html.replace(
      /<script src="\/js\/share-dock\.js[^"]*"[^>]*><\/script>/i,
      `<script src="${FEATURED_SCRIPT}" defer></script>\n  <script src="/js/share-dock.js?v=20261226lib" defer></script>`
    );
  }
  return html.replace(/<\/body>/i, `  <script src="${FEATURED_SCRIPT}" defer></script>\n</body>`);
}

function featuredImgTag({ url, alt, title, width, height }) {
  if (!url) {
    return '    <img class="featured-image" alt="" width="1200" height="630" hidden>';
  }
  const titleAttr = title ? ` title="${escapeAttr(title)}"` : '';
  return `    <img class="featured-image" src="${escapeAttr(url)}" alt="${escapeAttr(alt)}"${titleAttr} width="${width || 1200}" height="${height || 630}" loading="eager" decoding="async">`;
}

function setSchemaImage(html, url, seo = {}) {
  if (!url) return html;
  return html.replace(
    /(<script type="application\/ld\+json">)([\s\S]*?)(<\/script>)/i,
    (full, open, json, close) => {
      try {
        const data = JSON.parse(json);
        data.image = {
          '@type': 'ImageObject',
          url,
          contentUrl: url,
          name: seo.title || seo.alt || '',
          description: seo.description || seo.alt || '',
          caption: seo.description || seo.alt || '',
          width: seo.width || 1200,
          height: seo.height || 630,
        };
        return `${open}${JSON.stringify(data)}${close}`;
      } catch (_) {
        return full;
      }
    }
  );
}

function applyFeaturedImageToHtml(html, options = {}) {
  const url = publicFeaturedImage(options.url || '');
  const alt = options.alt || '';
  const width = options.width || 1200;
  const height = options.height || 630;
  let next = ensureFeaturedCss(String(html || ''));
  next = ensureFeaturedScript(next);

  const img = featuredImgTag({ url, alt, title: options.title, width, height });
  if (/<img\b[^>]*class=["'][^"']*featured-image[^"']*["'][^>]*>/i.test(next)) {
    next = next.replace(/<img\b[^>]*class=["'][^"']*featured-image[^"']*["'][^>]*>/i, img.trim());
  } else if (/<\/header>/i.test(next)) {
    next = next.replace(/<\/header>/i, `</header>\n\n${img}`);
  }

  if (url) {
    next = setMeta(next, 'property', 'og:image', url);
    next = setMeta(next, 'property', 'og:image:secure_url', url);
    next = setMeta(next, 'property', 'og:image:type', imageType(url));
    next = setMeta(next, 'property', 'og:image:width', String(width));
    next = setMeta(next, 'property', 'og:image:height', String(height));
    next = setMeta(next, 'property', 'og:image:alt', alt);
    next = setMeta(next, 'name', 'twitter:image', url);
    next = setLink(next, 'image_src', url);
    next = setSchemaImage(next, url, {
      alt,
      title: options.title,
      description: options.description,
      width,
      height,
    });
  } else if (options.slug) {
    const fallback = `https://wordsthatsells.com/images/ai-tools/share/${options.slug}.png`;
    next = setMeta(next, 'property', 'og:image', fallback);
    next = setMeta(next, 'property', 'og:image:secure_url', fallback);
    next = setMeta(next, 'property', 'og:image:type', 'image/png');
    next = setMeta(next, 'property', 'og:image:width', '1200');
    next = setMeta(next, 'property', 'og:image:height', '1200');
    next = setMeta(next, 'property', 'og:image:alt', `${alt || options.slug} logo`);
    next = setMeta(next, 'name', 'twitter:image', fallback);
    next = setLink(next, 'image_src', fallback);
  }
  return next;
}

async function publishAiToolFeaturedImage(tool, meta = {}) {
  const slug = String(tool && tool.slug || '').toLowerCase().replace(/[^a-z0-9-]/g, '');
  if (!slug) return { ok: false, reason: 'bad_slug' };
  if (!process.env.GITHUB_TOKEN) return { ok: false, reason: 'no_token' };

  const url = publicFeaturedImage(tool.featured_image || '');
  let library = {};
  if (url && !(meta.alt || meta.alt_text)) {
    try {
      const { lookupLibraryImage, seoFromImage } = require('./image-seo-publish');
      library = seoFromImage(await lookupLibraryImage(url), tool.name || slug);
    } catch (_) {
      library = {};
    }
  }
  const results = {};
  for (const lang of LANGS) {
    const repoPath = `${lang}/resources/ai-tools/${slug}/index.html`;
    const existing = await githubContent.getFile(repoPath);
    if (!existing) {
      results[repoPath] = 'missing';
      continue;
    }
    const html = applyFeaturedImageToHtml(existing.content, {
      url,
      alt: meta.alt || meta.alt_text || library.alt || tool.name || slug,
      title: meta.title || library.title || meta.alt || meta.alt_text || tool.name || slug,
      description: meta.description || library.description || meta.alt || meta.alt_text || tool.name || slug,
      slug,
      width: meta.width || library.width,
      height: meta.height || library.height,
    });
    if (html === existing.content) {
      results[repoPath] = 'unchanged';
      continue;
    }
    const put = await githubContent.putFile(
      repoPath,
      html,
      `Publish ${tool.name || slug} featured image`,
      existing.sha
    );
    results[repoPath] = put.ok ? 'updated' : (put.reason || 'failed');
  }
  const failed = Object.values(results).some((status) => !['updated', 'unchanged', 'missing'].includes(status));
  return { ok: !failed, results };
}

module.exports = {
  sanitizeFeaturedImage,
  publicFeaturedImage,
  applyFeaturedImageToHtml,
  publishAiToolFeaturedImage,
};
