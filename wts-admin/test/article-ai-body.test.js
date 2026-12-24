const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  articleBodyForAi,
  truncateArticleBodyForAi,
  ARTICLE_AI_BODY_LIMIT,
} = require('../src/lib/article-ai-body');

test('AI analysis prefers the full article over the listing teaser', () => {
  const body = articleBodyForAi({
    text_article: '<h2>1. Why logos matter</h2><p>Full reader body with sources.</p>',
    content: '<article class="preview-card">Short listing teaser only.</article>',
  });
  assert.match(body, /Full reader body with sources/);
  assert.doesNotMatch(body, /Short listing teaser only/);
});

test('AI analysis falls back to the teaser only when the body is empty', () => {
  const body = articleBodyForAi({
    text_article: '   ',
    content: '<p>Legacy teaser body</p>',
  });
  assert.equal(body, 'Legacy teaser body');
});

test('AI analysis strips scripts, styles, and tags from the article body', () => {
  const { stripArticleHtml } = require('../src/lib/article-ai-body');
  const body = stripArticleHtml('<style>p{color:red}</style><script>alert(1)</script><h2>Title</h2><p>Hello&nbsp;&amp; welcome</p>');
  assert.equal(body, 'Title Hello & welcome');
});

test('AI analysis keeps a long article past the old 8000-character teaser cap', () => {
  const longBody = 'word '.repeat(3000).trim();
  const truncated = truncateArticleBodyForAi(longBody);
  assert.ok(longBody.length > 8000);
  assert.ok(truncated.length > 8000);
  assert.ok(truncated.length <= ARTICLE_AI_BODY_LIMIT + 3);
});
