/**
 * Body text sent to Claude for article SEO / social / content-label fill.
 * Readers see text_article. The content column is only the listing teaser,
 * so analysis must prefer the full article and fall back to the teaser
 * only when an older row has no body yet.
 */

const ARTICLE_AI_BODY_LIMIT = 24000;

function stripArticleHtml(html) {
  return String(html == null ? '' : html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function articleBodyForAi({ text_article, content } = {}) {
  const full = stripArticleHtml(text_article);
  if (full) return full;
  return stripArticleHtml(content);
}

function truncateArticleBodyForAi(body, limit = ARTICLE_AI_BODY_LIMIT) {
  const text = String(body || '');
  if (text.length <= limit) return text;
  return text.substring(0, limit) + '...';
}

module.exports = {
  ARTICLE_AI_BODY_LIMIT,
  articleBodyForAi,
  stripArticleHtml,
  truncateArticleBodyForAi,
};
