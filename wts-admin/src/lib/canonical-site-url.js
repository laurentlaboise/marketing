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

module.exports = { rewriteSiteUrl, rewriteMenuTree };
