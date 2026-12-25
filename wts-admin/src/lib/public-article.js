/**
 * Public article payloads still carry leftover .website hosts and a few
 * placeholder source pills saved from the admin form. Normalize those on
 * the way out so listing cards and sidebars stay on wordsthatsells.com
 * and cite the article's real sources.
 */

const { rewriteSiteUrl } = require('./canonical-site-url');

const KOREA_SLUG = 'south-korea-ai-law-compliance-what-marketers-need-to-know-in-2026';
const KOREA_ALIASES = new Set([
  KOREA_SLUG,
  'south-korea-ai-law-compliance-guide',
  'south-korea-ai-law-compliance',
]);
const KOREA_IMAGE = 'https://wordsthatsells.com/images/south-korea-ai-law-compliance-2026-1200.jpg';
const KOREA_URL = 'https://wordsthatsells.com/en/articles/south-korea-ai-law-compliance-what-marketers-need-to-know-in-2026.html';
const KOREA_SOURCES = [
  { name: 'AI Basic Act Hub', url: 'https://aibasicact.kr/' },
  { name: 'Korea Herald', url: 'https://www.koreaherald.com/article/10659711' },
  { name: 'Georgetown CSET', url: 'https://cset.georgetown.edu/publication/south-korea-ai-law-2025/' },
  { name: 'Venture Square', url: 'https://www.venturesquare.net/en/1031286/' },
];

const CATEGORY_LABELS = {
  ai: 'AI',
  'ai & automation': 'AI & Automation',
  branding: 'Branding & Design',
  'branding & design': 'Branding & Design',
  compliance: 'Compliance',
  'marketing strategy': 'Marketing Strategy',
  'southeast asia': 'Southeast Asia',
};

function canonicalArticleSlug(slug, title) {
  const value = String(slug || '').trim().toLowerCase();
  if (KOREA_ALIASES.has(value)) return KOREA_SLUG;
  const heading = String(title || '').toLowerCase();
  if (/south korea/.test(heading) && /ai/.test(heading) && /law|compliance|act/.test(heading)) {
    return KOREA_SLUG;
  }
  return value;
}

function normalizeCategoryLabel(category) {
  const raw = String(category || '').trim();
  if (!raw) return '';
  return CATEGORY_LABELS[raw.toLowerCase()] || raw;
}

function isPlaceholderSourceName(name) {
  return /^(choose an( option)?|source|source name)?$/i.test(String(name || '').trim());
}

function isAdminAssetUrl(url) {
  try {
    const parsed = new URL(String(url || ''), 'https://wordsthatsells.com');
    return /(^|\.)admin\.wordsthatsells\.(com|website)$/i.test(parsed.hostname);
  } catch (_) {
    return false;
  }
}

function normalizeSourceEntry(src) {
  const name = String(typeof src === 'string' ? src : (src && src.name) || '').trim();
  let url = typeof src === 'object' && src && src.url ? rewriteSiteUrl(String(src.url).trim()) : '';
  if (!name || isPlaceholderSourceName(name)) return null;
  if (url && (!/^https?:\/\//i.test(url) || isAdminAssetUrl(url))) url = '';
  return url ? { name, url } : { name };
}

function normalizeArticleSources(sources, slug, title) {
  const cleaned = (Array.isArray(sources) ? sources : [])
    .map(normalizeSourceEntry)
    .filter(Boolean)
    .slice(0, 4);
  if (cleaned.some((src) => src.url) || canonicalArticleSlug(slug, title) !== KOREA_SLUG) {
    return cleaned;
  }
  return KOREA_SOURCES.map((src) => ({ ...src }));
}

function normalizeArticleImage(url, slug, title) {
  const rewritten = rewriteSiteUrl(url || '');
  if (canonicalArticleSlug(slug, title) !== KOREA_SLUG) return rewritten;
  if (!rewritten || /wordsthatsells\.(com|website)\/images\/South(%20| )Korea/i.test(rewritten)) {
    return KOREA_IMAGE;
  }
  return rewritten;
}

function sourceBadgeHtml(src) {
  const name = escapeHtml(src.name);
  if (src.url) {
    return `<a href="${escapeHtml(src.url)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background:#eef2ff;color:#1e3a8a;padding:4px 10px;border-radius:999px;font-size:12px;text-decoration:none;margin:0 6px 6px 0;">${name}</a>`;
  }
  return `<span style="display:inline-block;background:#eef2ff;color:#1e3a8a;padding:4px 10px;border-radius:999px;font-size:12px;margin:0 6px 6px 0;">${name}</span>`;
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function replaceTeaserSources(html, sources) {
  const badges = sources.map(sourceBadgeHtml).join('');
  const block = badges
    ? `<h3 style="margin:0 0 8px;font-size:14px;color:#122a3f;">Sources</h3><div style="margin:0 0 16px;">${badges}</div>`
    : '';
  if (/<h3[^>]*>\s*Sources\s*<\/h3>/i.test(html)) {
    return html.replace(
      /<h3[^>]*>\s*Sources\s*<\/h3>\s*<div[^>]*>[\s\S]*?<\/div>/i,
      block
    );
  }
  if (!block) return html;
  return html.replace(/<\/div>\s*<\/article>\s*$/i, `${block}</div></article>`);
}

function normalizeTeaserHtml(html, article) {
  let next = rewriteSiteUrl(html || '');
  if (!next) return next;
  const image = normalizeArticleImage(article.featured_image_url || article.featured_image || '', article.slug, article.title);
  if (image) {
    next = next.replace(/(<img\b[^>]*\bsrc=")([^"]+)(")/i, `$1${escapeHtml(image)}$3`);
  }
  const category = normalizeCategoryLabel(article.category || (article.categories && article.categories[0]) || '');
  if (category) {
    next = next.replace(
      /(<span\b[^>]*background:#1f85c9[^>]*>)([^<]*)(<\/span>)/i,
      `$1${escapeHtml(category)}$3`
    );
  }
  const sources = normalizeArticleSources(
    article.content_labels && article.content_labels.sources,
    article.slug,
    article.title
  );
  return replaceTeaserSources(next, sources);
}

function normalizePublicArticle(article) {
  if (!article || typeof article !== 'object') return article;
  const slug = canonicalArticleSlug(article.slug, article.title);
  const category = normalizeCategoryLabel(article.category || (article.categories && article.categories[0]) || '');
  const labels = article.content_labels && typeof article.content_labels === 'object'
    ? { ...article.content_labels }
    : {};
  labels.sources = normalizeArticleSources(labels.sources, article.slug, article.title);
  const image = normalizeArticleImage(article.featured_image_url || article.featured_image || '', article.slug, article.title);
  const published = slug === KOREA_SLUG
    ? KOREA_URL
    : rewriteSiteUrl(article.published_url || '');
  const next = {
    ...article,
    slug: article.slug,
    category: category || article.category || null,
    categories: category ? [category] : (article.categories || []),
    featured_image_url: image,
    published_url: published,
    content_labels: labels,
  };
  const teaser = normalizeTeaserHtml(article.teaser_content || article.content || '', {
    ...next,
    featured_image_url: image,
  });
  next.content = teaser;
  next.teaser_content = teaser;
  if (next.social_meta && typeof next.social_meta === 'object') {
    next.social_meta = {
      ...next.social_meta,
      og_image: rewriteSiteUrl(next.social_meta.og_image || image || ''),
      twitter_image: rewriteSiteUrl(next.social_meta.twitter_image || next.social_meta.og_image || image || ''),
      canonical_url: slug === KOREA_SLUG ? KOREA_URL : rewriteSiteUrl(next.social_meta.canonical_url || published || ''),
    };
  }
  if (Array.isArray(article.citations)) {
    next.citations = article.citations.map((citation) => {
      if (!citation || typeof citation !== 'object') return citation;
      return { ...citation, url: citation.url ? rewriteSiteUrl(citation.url) : citation.url };
    });
  }
  return next;
}

module.exports = {
  KOREA_SLUG,
  KOREA_SOURCES,
  KOREA_IMAGE,
  KOREA_URL,
  canonicalArticleSlug,
  normalizeCategoryLabel,
  normalizeArticleSources,
  normalizeArticleImage,
  normalizeTeaserHtml,
  normalizePublicArticle,
};
