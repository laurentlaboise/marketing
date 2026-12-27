#!/usr/bin/env node
/**
 * Article listings must come from the WTS Admin CMS.
 * This script pulls published articles from the public API and writes
 * crawlable hrefs into the listing HTML. It does not invent articles.
 *
 * Usage: node scripts/sync-article-listing-from-cms.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const API_URL = process.env.WTS_ARTICLES_API || 'https://admin.wordsthatsells.com/api/public/articles';
const LISTINGS = [
  path.join(ROOT, 'en/resources/articles/index.html'),
  path.join(ROOT, 'th/resources/articles/index.html'),
  path.join(ROOT, 'fr/resources/articles/index.html'),
];
const HUBS = [
  path.join(ROOT, 'th/articles/index.html'),
  path.join(ROOT, 'fr/articles/index.html'),
];

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function publicPath(article) {
  const published = String(article.published_url || '').trim();
  try {
    if (published) return new URL(published).pathname;
  } catch (_) {}
  const slug = String(article.slug || '').replace(/\.html?$/i, '');
  return slug ? `/en/articles/${slug}.html` : '';
}

function crawlListHtml(articles, indent) {
  const items = articles.map((article) => {
    const href = publicPath(article);
    const title = escapeHtml(article.title || article.slug);
    return `${indent}<li><a href="${href}">${title}</a></li>`;
  }).join('\n');
  return `<ul class="article-crawl-list">\n${items}\n${indent.slice(0, -4)}</ul>`;
}

function replaceCrawlLists(html, articles, indent) {
  const block = crawlListHtml(articles, indent);
  return html.replace(/<ul class="article-crawl-list">[\s\S]*?<\/ul>/g, block);
}

function stripHardcodedListingJs(html) {
  let next = html.replace(
    /\n[ \t]*\/\/ STATIC FALLBACK[\s\S]*?const STATIC_ARTICLES = \[[\s\S]*?\n[ \t]*\];\n/,
    '\n',
  );
  next = next.replace(
    /\n[ \t]*function mergeStatic[\s\S]*?\n[ \t]*\/\/ Fetch data from API/,
    '\n        // Fetch data from API',
  );
  next = next.replace(
    /blogPosts = mergeStatic[^(]*\((list\.map\(article => transformArticle\(article\)\))\)\.map\(post => window\.WTSArticlePreview\.normalizeListingArticle\(post\)\);/g,
    'blogPosts = $1.map(post => window.WTSArticlePreview.normalizeListingArticle(post));',
  );
  next = next.replace(
    /[ \t]*\/\/ Fallback: still show static articles so the blog is never empty\n[ \t]*blogPosts = mergeStatic[^(]*\(\[\]\)\.map\(post => window\.WTSArticlePreview\.normalizeListingArticle\(post\)\);\n[ \t]*categories = \[\.\.\.new Set\(blogPosts\.flatMap\(post => post\.categories\)\)\]\.filter\(Boolean\)\.sort\(\);\n[ \t]*featuredPosts = blogPosts\.filter\(post => post\.featured\);\n[ \t]*isLoading = false;\n[ \t]*hasError = blogPosts\.length === 0;\n[ \t]*if \(hasError\) showErrorState\(error\.message\);/,
    `                blogPosts = [];
                categories = [];
                featuredPosts = [];
                isLoading = false;
                hasError = true;
                showErrorState(error.message);`,
  );
  next = next.replace(
    /\n[ \t]*if \(\/southeast asia\/\.test\(t\) && \/ai\/\.test\(t\) && \/opportunit\|transform\|2026\/\.test\(t\)\) \{\n[ \t]*return 'ai-in-southeast-asia-market-opportunities-and-business-transformation-in-2026';\n[ \t]*\}\n/,
    '\n',
  );
  next = next.replace(
    /(<div id="featured-posts-container" class="featured-blogs">)[\s\S]*?(<\/div>)/,
    '$1$2',
  );
  next = next.replace(
    /\n[ \t]*const featuredHeading = featuredContainer\.previousElementSibling;\n[ \t]*\}\n\n[ \t]*\/\/ Show error state/,
    '\n        }\n\n        // Show error state',
  );
  if (!next.includes('const featuredHeading = featuredContainer.previousElementSibling;')) {
    next = next.replace(
      /\/\/ Render featured posts\n[ \t]*featuredContainer\.innerHTML = '';/,
      `// Render featured posts
            featuredContainer.innerHTML = '';
            const featuredHeading = featuredContainer.previousElementSibling;`,
    );
  }
  if (!next.includes('featuredHeading.style.display')) {
    next = next.replace(
      /\/\/ Render all other posts/,
      `if (featuredHeading && featuredHeading.tagName === 'H2') {
                featuredHeading.style.display = featuredContainer.children.length ? '' : 'none';
            }

            // Render all other posts`,
    );
  }
  return next;
}

async function fetchArticles() {
  const res = await fetch(API_URL);
  if (!res.ok) throw new Error(`CMS articles API ${res.status}`);
  const data = await res.json();
  const list = Array.isArray(data) ? data : (data.articles || []);
  return list.filter((article) => article && (article.slug || article.published_url));
}

async function main() {
  const articles = await fetchArticles();
  if (!articles.length) throw new Error('CMS returned no published articles');

  const changed = [];
  for (const file of LISTINGS) {
    const before = fs.readFileSync(file, 'utf8');
    let html = stripHardcodedListingJs(before);
    html = replaceCrawlLists(html, articles, '                        ');
    if (/STATIC_ARTICLES|mergeStatic/.test(html)) {
      throw new Error(`${path.relative(ROOT, file)} still contains hardcoded article fallbacks`);
    }
    if (html !== before) {
      fs.writeFileSync(file, html);
      changed.push(path.relative(ROOT, file));
    }
  }
  for (const file of HUBS) {
    if (!fs.existsSync(file)) continue;
    const before = fs.readFileSync(file, 'utf8');
    const html = replaceCrawlLists(before, articles, '            ');
    if (html !== before) {
      fs.writeFileSync(file, html);
      changed.push(path.relative(ROOT, file));
    }
  }

  process.stdout.write(`${JSON.stringify({
    source: API_URL,
    count: articles.length,
    slugs: articles.map((article) => article.slug),
    changed,
  }, null, 2)}\n`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message || error);
    process.exit(1);
  });
}

module.exports = { stripHardcodedListingJs, publicPath };
