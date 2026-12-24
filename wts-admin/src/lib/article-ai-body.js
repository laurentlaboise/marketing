/**
 * Body text sent to Claude for article SEO / social / content-label fill.
 * Readers see text_article. The content column is only the listing teaser,
 * so analysis must prefer the full article and fall back to the teaser
 * only when an older row has no body yet.
 */

const ARTICLE_AI_BODY_LIMIT = 24000;

function stripTagBlocks(html, tagName) {
  const lower = html.toLowerCase();
  const open = '<' + tagName;
  const close = '</' + tagName + '>';
  let out = '';
  let i = 0;
  while (i < html.length) {
    const start = lower.indexOf(open, i);
    if (start === -1) {
      out += html.slice(i);
      break;
    }
    const next = html.charAt(start + open.length);
    if (next && next !== '>' && next !== ' ' && next !== '\n' && next !== '\t' && next !== '/') {
      out += html.slice(i, start + 1);
      i = start + 1;
      continue;
    }
    out += html.slice(i, start) + ' ';
    const end = lower.indexOf(close, start + open.length);
    if (end === -1) {
      break;
    }
    i = end + close.length;
  }
  return out;
}

function stripTags(html) {
  let out = '';
  let inTag = false;
  for (let i = 0; i < html.length; i += 1) {
    const ch = html.charAt(i);
    if (ch === '<') {
      inTag = true;
      out += ' ';
      continue;
    }
    if (ch === '>' && inTag) {
      inTag = false;
      continue;
    }
    if (!inTag) out += ch;
  }
  return out;
}

function decodeEntities(text) {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function stripArticleHtml(html) {
  let text = String(html == null ? '' : html);
  text = stripTagBlocks(text, 'script');
  text = stripTagBlocks(text, 'style');
  text = stripTags(text);
  text = decodeEntities(text);
  return text.replace(/\s+/g, ' ').trim();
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
