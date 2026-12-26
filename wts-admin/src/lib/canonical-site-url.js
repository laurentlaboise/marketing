/**
 * Keep public URLs on the live .com domain. Older admin rows still store
 * wordsthatsells.website links from the previous domain.
 */

function canonicalHostname(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (host === 'wordsthatsells.website' || host === 'www.wordsthatsells.website') {
    return 'wordsthatsells.com';
  }
  if (host.endsWith('.wordsthatsells.website')) {
    return host.slice(0, -'.wordsthatsells.website'.length) + '.wordsthatsells.com';
  }
  return host;
}

function rewriteEmbeddedSiteHosts(value) {
  return String(value)
    .replace(/(^|[^a-z0-9.-])((?:[a-z0-9-]+\.)*)wordsthatsells\.website(?![a-z0-9.-])/gi, (full, prefix, subdomain) => {
      const sub = String(subdomain || '').toLowerCase();
      if (!sub || sub === 'www.') return `${prefix}wordsthatsells.com`;
      return `${prefix}${sub}wordsthatsells.com`;
    })
    .replace(/@wordsthatsells\.website\b/gi, '@wordsthatsells.com');
}

function rewriteSiteUrl(value) {
  if (value == null) return value;
  const str = String(value);
  if (/^https?:\/\//i.test(str)) {
    try {
      const parsed = new URL(str);
      const nextHost = canonicalHostname(parsed.hostname);
      if (nextHost !== parsed.hostname.toLowerCase()) {
        parsed.protocol = 'https:';
        parsed.hostname = nextHost;
        return parsed.toString();
      }
      return str;
    } catch (_) {
      return rewriteEmbeddedSiteHosts(str);
    }
  }
  return rewriteEmbeddedSiteHosts(str);
}

function rewriteMenuTree(nodes) {
  if (!Array.isArray(nodes)) return nodes;
  return nodes.map((node) => ({
    ...node,
    url: rewriteSiteUrl(node.url),
    children: rewriteMenuTree(node.children || []),
  }));
}

// Glossary images were stored on the old domain or on jsDelivr. The public
// site already hosts the same files under /images/.
function rewriteGlossaryAsset(value) {
  const rewritten = rewriteSiteUrl(value);
  if (rewritten == null) return rewritten;
  const str = String(rewritten);
  const hosted = str.match(/^https:\/\/cdn\.jsdelivr\.net\/gh\/laurentlaboise\/marketing@[^/]+\/(images\/[^?#]+)/i);
  if (hosted) return 'https://wordsthatsells.com/' + hosted[1];
  return str;
}

// Two glossary rows share another term's guide. Read Full Article must open
// the page that actually belongs to that term.
const GLOSSARY_ARTICLE_BY_SLUG = {
  'progressive-web-apps': 'https://wordsthatsells.com/en/resources/glossary/progressive-web-apps.html',
  'structured-data': 'https://wordsthatsells.com/en/resources/glossary/structured-data-implementation-2026.html',
  'structured-data-implementation-2026': 'https://wordsthatsells.com/en/resources/glossary/structured-data-implementation-2026.html',
};

function rewriteGlossaryArticleLink(link, slug) {
  if (slug && GLOSSARY_ARTICLE_BY_SLUG[slug]) return GLOSSARY_ARTICLE_BY_SLUG[slug];
  return rewriteGlossaryAsset(link) || '';
}

// Glossary cards and search use plain text. The definition panel renders
// the stored auto-links, so the public API keeps safe anchors.
function plainGlossaryText(value) {
  if (value == null) return '';
  return String(value)
    .replace(/<a\b[^>]*>/gi, '')
    .replace(/<\/a>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeGlossaryHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeGlossaryHref(href) {
  const rewritten = rewriteSiteUrl(String(href || '').trim());
  if (!rewritten) return '';
  if (rewritten.startsWith('/') && !rewritten.startsWith('//')) return rewritten;
  try {
    const parsed = new URL(rewritten, 'https://wordsthatsells.com');
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    if (parsed.hostname === 'wordsthatsells.com' || parsed.hostname === 'www.wordsthatsells.com') {
      return parsed.pathname + parsed.search + parsed.hash;
    }
  } catch (_) {}
  return '';
}

function glossaryFragmentText(value) {
  const str = String(value || '');
  if (!str) return '';
  const leading = /^\s/.test(str) ? ' ' : '';
  const trailing = /\s$/.test(str) ? ' ' : '';
  const core = plainGlossaryText(str);
  if (!core) return leading || trailing ? ' ' : '';
  return leading + core + trailing;
}

function sanitizeGlossaryHtml(value) {
  const src = String(value || '');
  if (!src) return '';
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let out = '';
  let last = 0;
  let match;
  while ((match = anchorRe.exec(src))) {
    out += escapeGlossaryHtml(glossaryFragmentText(src.slice(last, match.index)));
    const attrs = match[1] || '';
    const hrefMatch = attrs.match(/\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const href = safeGlossaryHref(hrefMatch ? (hrefMatch[2] || hrefMatch[3] || hrefMatch[4] || '') : '');
    const label = plainGlossaryText(match[2]);
    const typeMatch = attrs.match(/\bdata-type\s*=\s*("([^"]*)"|'([^']*)')/i);
    const type = typeMatch ? String(typeMatch[2] || typeMatch[3] || '').replace(/[^a-z0-9_-]/gi, '') : '';
    if (href && label) {
      out += `<a href="${escapeGlossaryHtml(href)}" class="auto-linked${type ? ` auto-linked-${type}` : ''}"${type ? ` data-type="${escapeGlossaryHtml(type)}"` : ''}>${escapeGlossaryHtml(label)}</a>`;
    } else {
      out += escapeGlossaryHtml(label);
    }
    last = match.index + match[0].length;
  }
  out += escapeGlossaryHtml(glossaryFragmentText(src.slice(last)));
  return out;
}

module.exports = {
  rewriteSiteUrl,
  rewriteMenuTree,
  rewriteGlossaryAsset,
  rewriteGlossaryArticleLink,
  plainGlossaryText,
  sanitizeGlossaryHtml,
};
