/**
 * Keep public URLs on the live .com domain. Older admin rows still store
 * wordsthatsells.website links from the previous domain.
 */

function rewriteSiteUrl(value) {
  if (value == null) return value;
  const str = String(value);
  if (/^https?:\/\//i.test(str)) {
    try {
      const parsed = new URL(str);
      if (parsed.hostname === 'wordsthatsells.website' || parsed.hostname === 'www.wordsthatsells.website') {
        parsed.protocol = 'https:';
        parsed.hostname = 'wordsthatsells.com';
        return parsed.toString();
      }
      return str;
    } catch (_) {
      return str;
    }
  }
  return str
    .replace(/(^|[\s"'<(])(?:www\.)?wordsthatsells\.website(?=\/|$)/gi, '$1wordsthatsells.com')
    .replace(/@wordsthatsells\.website\b/gi, '@wordsthatsells.com');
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

// Glossary cards and the definition panel render plain text. Auto-link
// markup stored on the term would otherwise appear as raw HTML.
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

module.exports = {
  rewriteSiteUrl,
  rewriteMenuTree,
  rewriteGlossaryAsset,
  rewriteGlossaryArticleLink,
  plainGlossaryText,
};
