const express = require('express');
const https = require('https');
const { ensureAuthenticated, logActivity } = require('../middleware/auth');
const { body, validationResult } = require('express-validator');
const db = require('../../database/db');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { parse } = require('csv-parse/sync');
const striptags = require('striptags');

const router = express.Router();
router.use(ensureAuthenticated);

const contentLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // limit each authenticated IP/user to 100 requests per windowMs
});

router.use(contentLimiter);

// Helper to create slug. Edge dashes are trimmed with a linear scan —
// an anchored `-+` regex backtracks polynomially on dash-heavy input,
// and this now runs on the user-supplied slug field (CodeQL js/polynomial-redos).
const createSlug = (title) => {
  const s = String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-');
  let start = 0;
  let end = s.length;
  while (start < end && s[start] === '-') start++;
  while (end > start && s[end - 1] === '-') end--;
  return s.slice(start, end);
};

// Listing/sidemenu teaser HTML from Content Labels (single source of truth).
// Regenerated on every article save — admin form and machine API alike — so
// the listing modal never drifts from Advanced → Chapters / Quick Facts / Sources.
const { buildArticleListingTeaserHtml, stripTeaserCtaButtons } = require('../lib/article-teaser');
const { articleBodyForAi, truncateArticleBodyForAi } = require('../lib/article-ai-body');
const { publishBlockedReason } = require('../lib/article-adsense-gate');
const { syncArticleKeywordLinks } = require('../lib/article-keyword-sync');
const { rewriteSiteUrl } = require('../lib/canonical-site-url');
const { sanitizeFeaturedImage, publishAiToolFeaturedImage } = require('../lib/ai-tool-featured');
const interlinkLib = require('../lib/interlink');

// The teaser is derived data; an article is savable as long as there is a
// real body (Full Article) or Content Labels to regenerate the teaser from.
const hasArticleContent = (body) => {
  const { content, text_article, content_labels } = body || {};
  if (text_article && String(text_article).trim()) return true;
  if (content && String(content).trim()) return true;
  if (content_labels) {
    try {
      const cl = typeof content_labels === 'string' ? JSON.parse(content_labels) : content_labels;
      if (cl && typeof cl === 'object' && Object.keys(cl).length) return true;
    } catch (e) { /* invalid JSON → treated as absent */ }
  }
  return false;
};
const ARTICLE_CONTENT_REQUIRED_MSG = 'Add the Full Article text or Content Labels — the listing teaser is generated automatically';

// Multer config for CSV/XLSX file uploads (shared temp dir from storage module)
const { UPLOAD_TEMP_DIR, ensureDirs } = require('../utils/storage');
ensureDirs();

const csvUpload = multer({
  dest: UPLOAD_TEMP_DIR,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB max
  fileFilter: (req, file, cb) => {
    const allowed = /\.(csv)$/i;
    if (allowed.test(path.extname(file.originalname))) {
      cb(null, true);
    } else {
      cb(new Error('Only CSV files are allowed'));
    }
  },
});

// ==================== ARTICLES ====================

// List articles
router.get('/articles', async (req, res) => {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = 20;
    const offset = (page - 1) * limit;
    const search = req.query.search || '';
    const status = req.query.status || '';
    const category = req.query.category || '';

    let query = 'SELECT * FROM articles';
    let countQuery = 'SELECT COUNT(*) FROM articles';
    const params = [];
    const conditions = [];

    if (search) {
      conditions.push(`(title ILIKE $${params.length + 1} OR content ILIKE $${params.length + 1})`);
      params.push(`%${search}%`);
    }

    if (status) {
      conditions.push(`status = $${params.length + 1}`);
      params.push(status);
    }

    if (category) {
      conditions.push(`category = $${params.length + 1}`);
      params.push(category);
    }

    if (conditions.length > 0) {
      query += ' WHERE ' + conditions.join(' AND ');
      countQuery += ' WHERE ' + conditions.join(' AND ');
    }

    query += ` ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;

    const [articles, count] = await Promise.all([
      db.query(query, [...params, limit, offset]),
      db.query(countQuery, params)
    ]);

    const totalPages = Math.ceil(count.rows[0].count / limit);

    res.render('content/articles/list', {
      title: 'Articles - WTS Admin',
      articles: articles.rows,
      currentPage: 'articles',
      pagination: { page, totalPages, search, status, category }
    });
  } catch (error) {
    console.error('Articles list error:', error);
    res.render('content/articles/list', {
      title: 'Articles - WTS Admin',
      articles: [],
      currentPage: 'articles',
      pagination: { page: 1, totalPages: 0, search: '', status: '', category: '' },
      error: 'Failed to load articles'
    });
  }
});

// New article form
router.get('/articles/new', (req, res) => {
  res.render('content/articles/form', {
    title: 'New Article - WTS Admin',
    article: null,
    articleId: null,
    currentPage: 'articles'
  });
});

// Create article
router.post('/articles', [
  body('title').trim().notEmpty().withMessage('Title is required'),
  body().custom((_, { req }) => {
    if (!hasArticleContent(req.body)) throw new Error(ARTICLE_CONTENT_REQUIRED_MSG);
    return true;
  })
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.render('content/articles/form', {
      title: 'New Article - WTS Admin',
      article: req.body,
      articleId: null,
      currentPage: 'articles',
      error: errors.array()[0].msg
    });
  }

  try {
    const { title, content, excerpt, category, tags, seo_title, seo_description, seo_keywords, status, featured_image, published_url, article_code, featured, published_at, updated_at, time_to_read, article_images, og_title, og_description, og_image, og_type, twitter_card, twitter_title, twitter_description, twitter_image, twitter_site, twitter_creator, canonical_url, robots_meta, schema_markup, citations, content_labels, text_article, audio_files, author_type, author_name, author_job_title, author_url } = req.body;
    // Explicit slug from the form wins; otherwise derive from the title.
    // Suffix on collision — slug is UNIQUE and a raw insert failure would
    // surface as an unhelpful "Failed to create article".
    let slug = (req.body.slug && String(req.body.slug).trim()) ? createSlug(String(req.body.slug)) : createSlug(title);
    const slugBase = slug;
    for (let n = 2; (await db.query('SELECT 1 FROM articles WHERE slug = $1 LIMIT 1', [slug])).rows.length; n++) {
      slug = `${slugBase}-${n}`;
    }
    const tagsArray = tags ? tags.split(',').map(t => t.trim()).filter(t => t) : [];
    const keywordsArray = seo_keywords ? seo_keywords.split(',').map(k => k.trim()).filter(k => k) : [];
    const isFeatured = featured === 'true' || featured === true;
    const timeToRead = time_to_read ? parseInt(time_to_read, 10) : null;
    const publishedAtValue = published_at ? new Date(published_at) : (status === 'published' ? new Date() : null);
    const updatedAtValue = updated_at ? new Date(updated_at) : new Date();
    // Safe JSON parses — broken hidden fields must not block admin create
    const safeJsonParse = (raw, fallback) => {
      if (raw == null || raw === '') return fallback;
      if (typeof raw === 'object') return raw;
      try { return JSON.parse(raw); } catch (e) {
        console.warn('Article create: invalid JSON field, using fallback:', e.message);
        return fallback;
      }
    };
    const articleImagesArray = safeJsonParse(article_images, []);
    let schemaMarkupJson = null;
    if (schema_markup && String(schema_markup).trim()) {
      schemaMarkupJson = safeJsonParse(schema_markup, null);
    }
    const citationsArray = safeJsonParse(citations, []);
    const contentLabelsJson = safeJsonParse(content_labels, {});
    const audioFilesJson = safeJsonParse(audio_files, {});

    // Normalize twitter:creator format (must start with @)
    let normalizedTwitterCreator = twitter_creator ? twitter_creator.trim() : '';
    if (normalizedTwitterCreator && !normalizedTwitterCreator.startsWith('@')) {
      normalizedTwitterCreator = '@' + normalizedTwitterCreator;
    }

    // Normalize twitter:site format
    let normalizedTwitterSite = twitter_site ? twitter_site.trim() : '';
    if (normalizedTwitterSite && !normalizedTwitterSite.startsWith('@')) {
      normalizedTwitterSite = '@' + normalizedTwitterSite;
    }

    // Auto-populate canonical URL from slug if empty
    const resolvedCanonical = rewriteSiteUrl(canonical_url) || `https://wordsthatsells.com/en/articles/${slug}.html`;
    const resolvedPublishedUrl = rewriteSiteUrl(published_url) || resolvedCanonical;

    // Keep listing teaser in sync with Content Labels (chapters/facts/sources)
    const regeneratedTeaser = buildArticleListingTeaserHtml({
      title,
      featured_image,
      author_name,
      time_to_read: timeToRead,
      published_url: resolvedPublishedUrl,
      slug,
      category,
      content_labels: contentLabelsJson,
    });
    // Falling back to the posted teaser: strip any CTA button it still
    // carries, so a legacy card can't survive a save.
    const contentToSave = regeneratedTeaser || stripTeaserCtaButtons(content);

    // Compute word count from full article text (not the teaser)
    const rawText = (text_article || contentToSave || '').replace(/<[^>]*>/g, '');
    const wordCount = rawText.split(/\s+/).filter(w => w.length > 0).length || null;
    const publishBlock = publishBlockedReason(status, text_article || contentToSave, wordCount);
    if (publishBlock) {
      req.session.errorMessage = publishBlock;
      return res.status(400).render('content/articles/form', {
        title: 'New Article - WTS Admin',
        article: req.body,
        articleId: null,
        currentPage: 'articles',
        error: publishBlock
      });
    }

    // Normalize tags to human-readable names
    const normalizedTags = tagsArray.map(t => t.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()));

    await db.query(
      `INSERT INTO articles (title, slug, content, excerpt, category, tags, seo_title, seo_description, seo_keywords, status, featured_image, published_url, article_code, featured, author_id, published_at, updated_at, time_to_read, article_images, og_title, og_description, og_image, og_type, twitter_card, twitter_title, twitter_description, twitter_image, twitter_site, twitter_creator, canonical_url, robots_meta, schema_markup, citations, content_labels, text_article, audio_files, word_count, author_type, author_name, author_job_title, author_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19::jsonb, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32::jsonb, $33::jsonb, $34::jsonb, $35, $36::jsonb, $37, $38, $39, $40, $41)`,
      [title, slug, contentToSave, excerpt, category, normalizedTags, seo_title, seo_description, keywordsArray, status || 'draft', featured_image, resolvedPublishedUrl, article_code, isFeatured, req.user.id, publishedAtValue, updatedAtValue, timeToRead, JSON.stringify(articleImagesArray), og_title, og_description, og_image, og_type || 'article', twitter_card || 'summary_large_image', twitter_title, twitter_description, twitter_image, normalizedTwitterSite, normalizedTwitterCreator, resolvedCanonical, robots_meta || 'index, follow', schemaMarkupJson ? JSON.stringify(schemaMarkupJson) : null, JSON.stringify(citationsArray), JSON.stringify(contentLabelsJson), text_article || null, JSON.stringify(audioFilesJson), wordCount, author_type || 'organization', author_name || null, author_job_title || null, author_url || null]
    );

    if ((status || 'draft') === 'published') {
      try {
        await syncArticleKeywordLinks({ slug, keywords: keywordsArray });
      } catch (syncErr) {
        console.warn('[article-keyword-sync] create skipped:', syncErr.message);
      }
    }

    req.session.successMessage = 'Article created successfully';
    res.redirect('/content/articles');
  } catch (error) {
    console.error('Create article error:', error);
    res.render('content/articles/form', {
      title: 'New Article - WTS Admin',
      article: req.body,
      articleId: null,
      currentPage: 'articles',
      // 23505 = a concurrent save took the deduplicated slug first
      error: error.code === '23505'
        ? 'That URL slug was taken a moment ago — save again to get a fresh one'
        : 'Failed to create article'
    });
  }
});

// AI analyze article from form data (for new articles not yet saved)
router.post('/articles/ai-analyze-draft', async (req, res) => {
  try {
    const { title, content, text_article, excerpt } = req.body;
    const body = articleBodyForAi({ text_article, content });
    if (!title && !body) {
      return res.status(400).json({ error: 'Provide at least a title or the full article for AI analysis' });
    }

    const analysis = await analyzeArticleWithAI(title || '', body, excerpt || '');
    res.json({ success: true, ...analysis });
  } catch (error) {
    console.error('Article AI draft analysis error:', error);
    res.status(500).json({ error: error.message || 'Failed to analyze article' });
  }
});

// ==================== ARTICLE CREATOR API ====================

// Fetch all linkable terms for auto-hyperlinking: glossary, SEO terms,
// AI tools, other published articles, and real site pages (services,
// affiliate, automations, glossary index). The form button inserts the
// first mention of each phrase as an internal link in the Full Article.
router.get('/articles/api/link-terms', async (req, res) => {
  try {
    const excludeSlug = String(req.query.exclude_slug || '').trim();
    const [glossary, seoTerms, aiTools, articles, sitePages] = await Promise.all([
      db.query('SELECT id, term, definition, slug, category FROM glossary ORDER BY LENGTH(term) DESC'),
      db.query('SELECT id, term, short_definition, definition, category, slug, article_link, glossary_link FROM seo_terms ORDER BY LENGTH(term) DESC'),
      db.query("SELECT id, name, slug, description, category, website_url FROM ai_tools WHERE status = 'active' ORDER BY LENGTH(name) DESC"),
      db.query("SELECT id, title, excerpt, slug FROM articles WHERE status = 'published' AND slug IS NOT NULL AND slug <> ''"),
      db.query(
        `SELECT id, path, title FROM site_pages
         WHERE COALESCE(title, '') <> ''
           AND path <> '/'
           AND COALESCE(status, 'active') = 'active'
           AND segments::text <> '{}'
           AND path NOT LIKE '/checkout/%'
           AND path NOT LIKE '/company/legal%'`
      ).catch(() => ({ rows: [] }))
    ]);

    const pageAliases = [
      { term: 'affiliate program', link: '/en/company/affiliate-sales/', definition: 'Words That Sells affiliate program' },
      { term: 'affiliate sales', link: '/en/company/affiliate-sales/', definition: 'Words That Sells affiliate program' },
      { term: 'content creation', link: '/en/digital-marketing-services/content-creation/', definition: 'SEO content creation services' },
      { term: 'web development', link: '/en/digital-marketing-services/web-development/', definition: 'Web development services' },
      { term: 'social media management', link: '/en/digital-marketing-services/social-media-management/', definition: 'Social media management services' },
      { term: 'digital agencies', link: '/en/company/digital-agencies/', definition: 'White-label digital agency program' },
      { term: 'AI tools', link: '/en/resources/ai-tools/', definition: 'AI tools and automations directory' },
      { term: 'automations', link: '/en/resources/ai-tools/', definition: 'AI tools and automations directory' },
      { term: 'glossary', link: '/en/resources/glossary/', definition: 'SEO glossary' },
      { term: 'AI terms', link: '/en/resources/glossary/', definition: 'SEO glossary' }
    ];

    // site_pages stores English paths without the /en prefix
    // (/company/affiliate-sales/). Public article links need /en/...
    const publicPageLink = (sitePath) => {
      const p = String(sitePath || '');
      if (!p) return '';
      if (p.startsWith('/en/')) return p;
      return '/en' + (p.startsWith('/') ? p : '/' + p);
    };
    const decodeTitle = (title) => String(title || '')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");

    const seenPageLinks = new Set(pageAliases.map((p) => p.term.toLowerCase()));
    const sitePageTerms = sitePages.rows
      .map((p) => {
        const term = interlinkLib.titlePhrase(decodeTitle(p.title));
        return {
          id: p.id,
          term,
          definition: '',
          link: publicPageLink(p.path),
          type: 'page'
        };
      })
      .filter((p) => {
        if (!p.term || p.term.length < 8 || !p.link) return false;
        if (/^moved permanently/i.test(p.term)) return false;
        if (seenPageLinks.has(p.term.toLowerCase())) return false;
        return !/\/(login|checkout|cart|account|404|privacy|terms|cookie)/i.test(p.link);
      });

    res.json({
      glossary: glossary.rows.map(g => ({
        id: g.id,
        term: g.term,
        definition: g.definition ? g.definition.substring(0, 200) : '',
        slug: g.slug,
        category: g.category,
        link: g.slug ? ('/en/resources/glossary/' + g.slug + '.html') : '',
        type: 'glossary'
      })),
      seo_terms: seoTerms.rows.map(s => ({
        id: s.id,
        term: s.term,
        definition: (s.short_definition || s.definition || '').substring(0, 200),
        slug: s.slug,
        category: s.category,
        link: s.article_link || s.glossary_link || '',
        type: 'seo'
      })),
      // Tools link to their OWN page on this site (never the vendor's
      // domain), and only when that static page actually exists — the
      // client-side linker skips entries with an empty link. Tool names are
      // proper nouns that collide with plain English (Type, Durable…), so
      // the client matches them case-sensitively via these flags.
      ai_tools: (() => {
        const toolPages = interlinkLib.aiToolPageSet();
        return aiTools.rows.map(t => ({
          id: t.id,
          term: t.name,
          definition: (t.description || '').substring(0, 200),
          category: t.category,
          link: toolPages.has(t.slug) ? interlinkLib.aiToolPageUrl(t.slug) : '',
          type: 'ai-tool',
          caseSensitive: true,
          properNoun: true
        }));
      })(),
      articles: articles.rows
        .filter((a) => a.slug !== excludeSlug)
        .map((a) => ({
          id: a.id,
          term: interlinkLib.titlePhrase(a.title),
          definition: (a.excerpt || '').substring(0, 200),
          slug: a.slug,
          link: '/en/articles/' + a.slug + '.html',
          type: 'article'
        }))
        .filter((a) => a.term && a.term.length >= 8),
      pages: pageAliases.map((p) => ({ ...p, type: 'page' })).concat(sitePageTerms)
    });
  } catch (error) {
    console.error('Link terms fetch error:', error);
    res.status(500).json({ error: 'Failed to fetch link terms' });
  }
});

// ── Internal-link injection (one click per article, or the whole site) ──
//
// Same engine as the translation pipeline's "Link SEO Terms" button
// (src/lib/interlink.js): hyperlink first mentions of glossary terms, SEO
// terms, OTHER published articles' titles, and imported site pages inside
// the article body — descriptive anchors, capped density, never inside
// headings or existing links, idempotent on re-runs. This is internal
// linking (site authority + crawl paths + the topic clusters AI search
// engines read); links FROM other domains can't be manufactured here.
const ARTICLE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The whole library in one pass: articles, glossary definitions, SEO-term
// definitions, guides and products, all cross-linked into one mesh.
// Published translations keep their source_hash refreshed inside the
// sweep, so linking never re-opens paid translation work.
router.post('/interlink-library', logActivity('interlink_library'), async (req, res) => {
  try {
    const stats = await interlinkLib.interlinkLibrary();
    const totals = Object.values(stats).reduce(
      (acc, s) => ({ records: acc.records + s.records, updated: acc.updated + s.updated, links: acc.links + s.links }),
      { records: 0, updated: 0, links: 0 }
    );
    res.json({ success: true, totals, byType: stats });
  } catch (error) {
    if (error.status === 409) {
      return res.status(409).json({ success: false, error: error.message });
    }
    console.error('Library interlink error:', error);
    res.status(500).json({ success: false, error: 'Library interlink failed' });
  }
});

// Publish a static article HTML file to GitHub Pages using the SERVER's
// GITHUB_TOKEN (same credential path as the image library and footer
// publish). Replaces the old client-side flow that kept a repo-write
// personal access token in browser localStorage. Registered before the
// /:id routes so 'publish-github' is never captured as an id.
const githubContent = require('../lib/github-content');
const { CDN_CONFIG } = require('../utils/storage');
router.post('/articles/publish-github', logActivity('article_publish_github'), async (req, res) => {
  try {
    if (!process.env.GITHUB_TOKEN) {
      return res.status(503).json({ success: false, error: 'GITHUB_TOKEN is not configured on the server (Railway → Variables).' });
    }
    const html = typeof req.body.html === 'string' ? req.body.html : '';
    if (!html.trim()) {
      return res.status(400).json({ success: false, error: 'html is required' });
    }
    if (Buffer.byteLength(html, 'utf8') > 2 * 1024 * 1024) {
      return res.status(413).json({ success: false, error: 'Article HTML exceeds the 2MB publish limit' });
    }
    // Path stays constrained to article pages — this route must never
    // become an arbitrary-repo-write primitive.
    const repoPath = String(req.body.path || '').trim();
    if (!/^en\/articles\/[a-z0-9][a-z0-9-]*\.html$/.test(repoPath)) {
      return res.status(400).json({ success: false, error: 'path must look like en/articles/<slug>.html' });
    }
    const bodyHtml = (html.match(/<div class="article-content"[\s\S]*?<\/div>/i) || html.match(/<article[\s\S]*?<\/article>/i) || [html])[0];
    const githubBlock = publishBlockedReason('published', bodyHtml, null);
    if (githubBlock) {
      return res.status(400).json({ success: false, error: githubBlock });
    }

    let htmlToPublish = html;
    try {
      let injectHtml;
      try {
        ({ injectHtml } = require('../../../scripts/inject-adsense'));
      } catch (_) {
        ({ injectHtml } = require('../lib/adsense-inject'));
      }
      const ads = injectHtml(html, repoPath);
      if (ads && ads.html) {
        htmlToPublish = ads.html;
        console.log('[adsense]', repoPath, ads.status, (ads.injected || []).join(','));
      }
    } catch (adsErr) {
      console.warn('[adsense] inject skipped:', adsErr.message);
    }

    const existing = await githubContent.getFile(repoPath);
    const message = `${existing ? 'Update' : 'Add'} article: ${String(req.body.title || repoPath).slice(0, 120)}`;
    const result = await githubContent.putFile(repoPath, htmlToPublish, message, existing ? existing.sha : undefined);
    if (!result.ok) {
      const why = result.reason === 'auth'
        ? 'GitHub rejected the server token — check the GITHUB_TOKEN permissions on Railway'
        : result.reason === 'no_token'
          ? 'GITHUB_TOKEN is not configured on the server'
          : `GitHub push failed (${result.reason})`;
      return res.status(502).json({ success: false, error: why });
    }

    const publishedUrl = `https://wordsthatsells.com/${repoPath}`;
    let sitemap = null;
    try {
      sitemap = await githubContent.upsertArticleSitemap(publishedUrl);
    } catch (smErr) {
      console.warn('[article-sitemap] skipped:', smErr.message);
    }
    try {
      await githubContent.dispatchWorkflow('localize-site.yml');
    } catch (wfErr) {
      console.warn('[article-localize] dispatch skipped:', wfErr.message);
    }

    res.json({
      success: true,
      path: repoPath,
      updated: !!existing,
      published_url: publishedUrl,
      sitemap,
      github_url: `https://github.com/${CDN_CONFIG.user}/${CDN_CONFIG.repo}/blob/${CDN_CONFIG.branch}/${repoPath}`,
    });
  } catch (error) {
    console.error('Article GitHub publish error:', error);
    res.status(500).json({ success: false, error: 'Publish failed: ' + error.message });
  }
});

// Bulk over published articles only. Registered before the /:id routes so
// 'interlink-all' is never captured as an id.
router.post('/articles/interlink-all', logActivity('articles_interlink_all'), async (req, res) => {
  try {
    const stats = (await interlinkLib.interlinkLibrary({ types: ['article'] })).article;
    res.json({ success: true, articles: stats.records, updated: stats.updated, links: stats.links });
  } catch (error) {
    console.error('Bulk interlink error:', error);
    res.status(500).json({ success: false, error: 'Bulk interlink failed' });
  }
});

router.post('/articles/:id/interlink', logActivity('article_interlink'), async (req, res) => {
  try {
    if (!ARTICLE_UUID_RE.test(req.params.id)) {
      return res.status(400).json({ success: false, error: 'Invalid article id' });
    }
    const exists = (await db.query('SELECT 1 FROM articles WHERE id = $1', [req.params.id])).rows[0];
    if (!exists) return res.status(404).json({ success: false, error: 'Article not found' });

    const stats = (await interlinkLib.interlinkLibrary({ types: ['article'], onlyId: req.params.id })).article;
    const linked = (stats.details && stats.details[0] && stats.details[0].linked) || [];
    res.json({ success: true, count: linked.length, linked });
  } catch (error) {
    console.error('Article interlink error:', error);
    res.status(500).json({ success: false, error: 'Interlink failed' });
  }
});

// Edit article form
router.get('/articles/:id/edit', async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM articles WHERE id = $1', [req.params.id]);
    if (result.rows.length === 0) {
      req.session.errorMessage = 'Article not found';
      return res.redirect('/content/articles');
    }
    // Teasers saved before the CTA button was dropped still carry it; strip it
    // so the preview matches what the site renders (and what the next save
    // regenerates).
    const article = result.rows[0];
    article.content = stripTeaserCtaButtons(article.content);
    res.render('content/articles/form', {
      title: 'Edit Article - WTS Admin',
      article,
      articleId: article.id,
      currentPage: 'articles'
    });
  } catch (error) {
    console.error('Edit article error:', error);
    res.redirect('/content/articles');
  }
});

// Update article
router.post('/articles/:id', async (req, res) => {
  try {
    const { title, content, excerpt, category, tags, seo_title, seo_description, seo_keywords, status, featured_image, published_url, article_code, featured, published_at, updated_at, time_to_read, article_images, og_title, og_description, og_image, og_type, twitter_card, twitter_title, twitter_description, twitter_image, twitter_site, twitter_creator, canonical_url, robots_meta, schema_markup, citations, content_labels, text_article, audio_files, author_type, author_name, author_job_title, author_url } = req.body;

    // Validate required fields
    if (!title || !title.trim()) {
      req.session.errorMessage = 'Title is required';
      return res.redirect(`/content/articles/${req.params.id}/edit`);
    }
    if (!hasArticleContent(req.body)) {
      req.session.errorMessage = ARTICLE_CONTENT_REQUIRED_MSG;
      return res.redirect(`/content/articles/${req.params.id}/edit`);
    }

    // Load the current slug — renames must record the old slug so the public
    // API keeps answering on the old URL (previous_slugs fallback lookup).
    const currentResult = await db.query('SELECT slug, previous_slugs, updated_at FROM articles WHERE id = $1', [req.params.id]);
    if (currentResult.rows.length === 0) {
      req.session.errorMessage = 'Article not found';
      return res.redirect('/content/articles');
    }
    const currentSlug = currentResult.rows[0].slug;
    const priorSlugs = Array.isArray(currentResult.rows[0].previous_slugs) ? currentResult.rows[0].previous_slugs : [];

    // Explicit slug field wins; blank keeps the current slug (title edits
    // never silently move the article URL).
    const requestedSlug = (req.body.slug && String(req.body.slug).trim()) ? createSlug(String(req.body.slug)) : '';
    const slug = requestedSlug || currentSlug;
    let nextPreviousSlugs = priorSlugs;
    if (slug !== currentSlug) {
      const clash = await db.query('SELECT 1 FROM articles WHERE slug = $1 AND id <> $2 LIMIT 1', [slug, req.params.id]);
      if (clash.rows.length) {
        req.session.errorMessage = `Slug already in use: ${slug}`;
        return res.redirect(`/content/articles/${req.params.id}/edit`);
      }
      nextPreviousSlugs = [...new Set([...priorSlugs, currentSlug])].filter((s) => s && s !== slug);
    }
    const tagsArray = tags ? tags.split(',').map(t => t.trim()).filter(t => t) : [];
    const keywordsArray = seo_keywords ? seo_keywords.split(',').map(k => k.trim()).filter(k => k) : [];
    const isFeatured = featured === 'true' || featured === true;
    const timeToRead = time_to_read ? parseInt(time_to_read, 10) : null;
    // The edit form echoes the row's updated_at back on every save, so only a
    // deliberately changed value is honored — otherwise stamp the save time.
    // A real timestamp keeps the live "Updated" date honest and lets the
    // machine API's base_updated_at guard see admin edits.
    let updatedAtValue = new Date();
    if (updated_at) {
      const posted = new Date(updated_at);
      const current = currentResult.rows[0].updated_at ? new Date(currentResult.rows[0].updated_at) : null;
      const echoedBack = current && Math.abs(posted.getTime() - current.getTime()) < 60 * 1000;
      if (!Number.isNaN(posted.getTime()) && !echoedBack) updatedAtValue = posted;
    }
    const publishedAtValue = published_at ? new Date(published_at) : null;
    // Safe JSON parses — broken hidden fields must not block admin save/publish
    const safeJsonParse = (raw, fallback) => {
      if (raw == null || raw === '') return fallback;
      if (typeof raw === 'object') return raw;
      try { return JSON.parse(raw); } catch (e) {
        console.warn('Article update: invalid JSON field, using fallback:', e.message);
        return fallback;
      }
    };
    const articleImagesArray = safeJsonParse(article_images, []);
    let schemaMarkupJson = null;
    if (schema_markup && String(schema_markup).trim()) {
      schemaMarkupJson = safeJsonParse(schema_markup, null);
    }
    const citationsArray = safeJsonParse(citations, []);
    const contentLabelsJson = safeJsonParse(content_labels, {});
    const audioFilesJson = safeJsonParse(audio_files, {});

    // Normalize twitter:creator format (must start with @)
    let normalizedTwitterCreator = twitter_creator ? twitter_creator.trim() : '';
    if (normalizedTwitterCreator && !normalizedTwitterCreator.startsWith('@')) {
      normalizedTwitterCreator = '@' + normalizedTwitterCreator;
    }

    // Normalize twitter:site format
    let normalizedTwitterSite = twitter_site ? twitter_site.trim() : '';
    if (normalizedTwitterSite && !normalizedTwitterSite.startsWith('@')) {
      normalizedTwitterSite = '@' + normalizedTwitterSite;
    }

    // Auto-populate canonical URL from slug if empty
    const resolvedCanonical = rewriteSiteUrl(canonical_url) || `https://wordsthatsells.com/en/articles/${slug}.html`;
    const resolvedPublishedUrl = rewriteSiteUrl(published_url) || resolvedCanonical;

    // Keep listing teaser in sync with Content Labels on every Update Article
    const regeneratedTeaser = buildArticleListingTeaserHtml({
      title,
      featured_image,
      author_name,
      time_to_read: timeToRead,
      published_url: resolvedPublishedUrl,
      slug,
      category,
      content_labels: contentLabelsJson,
    });
    // Falling back to the posted teaser: strip any CTA button it still
    // carries, so a legacy card can't survive a save.
    const contentToSave = regeneratedTeaser || stripTeaserCtaButtons(content);

    // Compute word count from full article text (not the teaser)
    const rawTextSource = text_article || contentToSave || '';
    const rawText = striptags(rawTextSource);
    const wordCount = rawText.split(/\s+/).filter(w => w.length > 0).length || null;
    const publishBlock = publishBlockedReason(status, rawTextSource, wordCount);
    if (publishBlock) {
      req.session.errorMessage = publishBlock;
      return res.redirect(`/content/articles/${req.params.id}/edit`);
    }

    // Normalize tags to human-readable names
    const normalizedTags = tagsArray.map(t => t.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()));

    const result = await db.query(
      `UPDATE articles
       SET title = $1, content = $2, excerpt = $3, category = $4, tags = $5,
           seo_title = $6, seo_description = $7, seo_keywords = $8,
           status = $9::VARCHAR, featured_image = $10, published_url = $11,
           featured = $12, updated_at = $13,
           published_at = CASE WHEN $14::TIMESTAMP IS NOT NULL THEN $14::TIMESTAMP
                               WHEN $9::VARCHAR = 'published' AND published_at IS NULL THEN CURRENT_TIMESTAMP
                               ELSE published_at END,
           time_to_read = $15, article_code = $16, article_images = $17::jsonb,
           og_title = $19, og_description = $20, og_image = $21, og_type = $22,
           twitter_card = $23, twitter_title = $24, twitter_description = $25,
           twitter_image = $26, twitter_site = $27, twitter_creator = $28,
           canonical_url = $29, robots_meta = $30, schema_markup = $31::jsonb,
           citations = $32::jsonb, content_labels = $33::jsonb, text_article = $34,
           audio_files = $35::jsonb, word_count = $36,
           author_type = $37, author_name = $38, author_job_title = $39, author_url = $40,
           slug = $41, previous_slugs = $42
       WHERE id = $18 RETURNING id`,
      [title, contentToSave, excerpt, category, normalizedTags, seo_title, seo_description, keywordsArray, status, featured_image, resolvedPublishedUrl, isFeatured, updatedAtValue, publishedAtValue, timeToRead, article_code, JSON.stringify(articleImagesArray), req.params.id, og_title, og_description, og_image, og_type || 'article', twitter_card || 'summary_large_image', twitter_title, twitter_description, twitter_image, normalizedTwitterSite, normalizedTwitterCreator, resolvedCanonical, robots_meta || 'index, follow', schemaMarkupJson ? JSON.stringify(schemaMarkupJson) : null, JSON.stringify(citationsArray), JSON.stringify(contentLabelsJson), text_article || null, JSON.stringify(audioFilesJson), wordCount, author_type || 'organization', author_name || null, author_job_title || null, author_url || null, slug, nextPreviousSlugs]
    );

    if (result.rowCount === 0) {
      req.session.errorMessage = 'Article not found';
      return res.redirect('/content/articles');
    }

    if (status === 'published') {
      try {
        await syncArticleKeywordLinks({ slug, keywords: keywordsArray });
      } catch (syncErr) {
        console.warn('[article-keyword-sync] update skipped:', syncErr.message);
      }
    }

    req.session.successMessage = 'Article updated successfully';
    res.redirect('/content/articles');
  } catch (error) {
    console.error('Update article error:', error.message, error.stack);
    req.session.errorMessage = `Failed to update article: ${error.message}`;
    res.redirect(`/content/articles/${req.params.id}/edit`);
  }
});

// Delete article
router.post('/articles/:id/delete', async (req, res) => {
  try {
    await db.query('DELETE FROM articles WHERE id = $1', [req.params.id]);
    req.session.successMessage = 'Article deleted successfully';
  } catch (error) {
    console.error('Delete article error:', error);
    req.session.errorMessage = 'Failed to delete article';
  }
  res.redirect('/content/articles');
});

// ==================== AI ARTICLE ANALYSIS ====================

// Model is env-configurable so a retired snapshot needs a config change, not a
// deploy. claude-sonnet-5 is the current Sonnet-tier alias (same tier as the
// previously hardcoded Sonnet 4.5 snapshot) and matches the image route.
const ARTICLE_AI_MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5';

const ARTICLE_CATEGORIES = [
  'Digital Marketing', 'SEO', 'AI & Automation', 'Social Media Marketing',
  'Content Strategy', 'Business Growth', 'Web Development', 'E-Commerce',
  'Analytics & Data', 'Email Marketing', 'PPC & Paid Advertising', 'Branding & Design',
];

// Forced tool call: the model must "call" this tool, so the reply arrives as a
// schema-validated tool_use block instead of free-form JSON we strip fences off
// and JSON.parse by hand - the old path failed whenever the model added any
// prose or the reply was truncated mid-object. Enum on category guarantees a
// value the form dropdown accepts.
const ARTICLE_SEO_TOOL = {
  name: 'record_article_seo',
  description: 'Record the SEO-optimized metadata generated for the article.',
  strict: true,
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: [
      'excerpt', 'seo_title', 'seo_description', 'seo_keywords', 'tags', 'category',
      'og_title', 'og_description', 'twitter_title', 'twitter_description', 'content_labels',
    ],
    properties: {
      excerpt: { type: 'string', description: 'A compelling 1-2 sentence summary of the article (150-200 chars). Hook the reader.' },
      seo_title: { type: 'string', description: 'SEO-optimized page title (50-60 chars). Include the primary keyword near the start.' },
      seo_description: { type: 'string', description: 'Meta description for search results (150-160 chars). Include a call-to-action.' },
      seo_keywords: { type: 'array', items: { type: 'string' }, description: '5 relevant SEO keywords for digital marketing.' },
      tags: { type: 'array', items: { type: 'string' }, description: '4-6 lowercase tags.' },
      category: { type: 'string', enum: ARTICLE_CATEGORIES, description: 'The single best-fitting category from the allowed list.' },
      og_title: { type: 'string', description: 'Engaging social share title (40-60 chars), optimized for clicks on Facebook/LinkedIn.' },
      og_description: { type: 'string', description: 'Social sharing description (100-200 chars). Compelling and actionable.' },
      twitter_title: { type: 'string', description: 'X/Twitter optimized title (max 70 chars). Punchy and attention-grabbing.' },
      twitter_description: { type: 'string', description: 'X/Twitter description (max 200 chars). Concise with a value proposition.' },
      content_labels: {
        type: 'object',
        additionalProperties: false,
        required: ['description', 'who_should_read', 'key_points'],
        properties: {
          description: { type: 'string', description: 'A short sidebar card description (2-3 sentences) explaining what the reader will gain.' },
          who_should_read: { type: 'array', items: { type: 'string' }, description: '3 audience types who should read this.' },
          key_points: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['title', 'description'],
              properties: {
                title: { type: 'string' },
                description: { type: 'string' },
              },
            },
            description: '3 key takeaways, each a title plus a brief explanation.',
          },
        },
      },
    },
  },
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Build a user-facing error: `message` is shown in the status box; `retryable`
// drives the single automatic retry below.
function articleAiError(message, retryable) {
  const err = new Error(message);
  err.retryable = !!retryable;
  return err;
}

// Helper: call the Anthropic Claude API to analyze article content and return
// schema-validated SEO metadata. One automatic retry for transient failures.
async function analyzeArticleWithAI(title, content, excerpt) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    throw new Error('ANTHROPIC_API_KEY is not configured. Add it to your environment variables.');
  }

  // Keep enough of a long-form article for SEO labels without sending raw HTML.
  const truncatedContent = truncateArticleBodyForAi(content);

  const requestBody = JSON.stringify({
    model: ARTICLE_AI_MODEL,
    // Roomy budget: this tool returns a large payload (SEO + OG + Twitter +
    // nested content labels) and, on current models, adaptive thinking shares
    // max_tokens with the tool call, so a tight cap could truncate mid-object.
    max_tokens: 8192,
    tools: [ARTICLE_SEO_TOOL],
    tool_choice: { type: 'tool', name: ARTICLE_SEO_TOOL.name },
    messages: [
      {
        role: 'user',
        content: `You are an SEO and content marketing expert for WordsThatSells.com, a digital marketing agency. Analyze this article and generate optimized metadata, then record it with the ${ARTICLE_SEO_TOOL.name} tool.

Article Title: "${title}"
${excerpt ? `Excerpt: "${excerpt}"` : ''}
Content:
${truncatedContent || '(No content provided)'}

Focus on:
- Natural keyword integration for Google, Bing, ChatGPT, and Perplexity
- Compelling copy that drives clicks and engagement
- Accurate representation of the article's content
- Tags should be lowercase`,
      },
    ],
  });

  // One automatic retry for transient failures (network, timeout, rate limit,
  // 5xx, truncation); permanent failures (bad key, refusal) surface at once.
  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await requestArticleSeo(requestBody, apiKey);
    } catch (err) {
      lastErr = err;
      if (!err.retryable || attempt === 2) break;
      await sleep(2000);
    }
  }
  throw lastErr;
}

// One POST /v1/messages attempt; resolves with the validated tool input.
function requestArticleSeo(requestBody, apiKey) {
  return new Promise((resolve, reject) => {
    const apiReq = https.request({
      hostname: 'api.anthropic.com',
      port: 443,
      path: '/v1/messages',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'Content-Length': Buffer.byteLength(requestBody),
      },
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let body;
        try {
          body = JSON.parse(data);
        } catch (e) {
          return reject(articleAiError('The AI service returned an unreadable response. Try again.', true));
        }

        const apiDetail = body.error && body.error.message;
        if (res.statusCode === 401 || res.statusCode === 403) {
          return reject(articleAiError('The AI service rejected the credentials. Check ANTHROPIC_API_KEY in the environment settings.'));
        }
        if (res.statusCode === 404) {
          return reject(articleAiError(`The configured AI model "${ARTICLE_AI_MODEL}" was not found - it may have been retired. Set ANTHROPIC_MODEL to a current model.`));
        }
        if (res.statusCode === 429) {
          return reject(articleAiError('The AI service is rate-limited right now. Wait a minute and try again.', true));
        }
        if (res.statusCode >= 500) {
          return reject(articleAiError('The AI service is temporarily unavailable. Try again shortly.', true));
        }
        if (res.statusCode !== 200 || body.error) {
          return reject(articleAiError(apiDetail || `The AI service rejected the request (HTTP ${res.statusCode}).`));
        }

        if (body.stop_reason === 'refusal') {
          return reject(articleAiError('The AI declined to analyze this article.'));
        }
        if (body.stop_reason === 'max_tokens') {
          return reject(articleAiError('The AI response was cut off before it finished. Try again.', true));
        }

        const toolBlock = (body.content || []).find((b) => b.type === 'tool_use' && b.name === ARTICLE_SEO_TOOL.name);
        const input = toolBlock && toolBlock.input;
        if (!input || typeof input.seo_title !== 'string' || typeof input.seo_description !== 'string') {
          return reject(articleAiError('The AI returned an unexpected response format. Try again.', true));
        }
        resolve(input);
      });
    });

    apiReq.on('error', (e) => reject(articleAiError('Could not reach the AI service. Check the network and try again.', true)));
    apiReq.setTimeout(120000, () => { apiReq.destroy(); reject(articleAiError('AI analysis timed out. Try again.', true)); });
    apiReq.write(requestBody);
    apiReq.end();
  });
}

// AI analyze article endpoint
router.post('/articles/:id/ai-analyze', async (req, res) => {
  try {
    const result = await db.query('SELECT title, content, text_article, excerpt FROM articles WHERE id = $1', [req.params.id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Article not found' });
    }

    const article = result.rows[0];
    const body = articleBodyForAi(article);
    if (!article.title && !body) {
      return res.status(400).json({ error: 'Article needs at least a title or the full article for AI analysis' });
    }

    const analysis = await analyzeArticleWithAI(article.title, body, article.excerpt);
    res.json({ success: true, ...analysis });
  } catch (error) {
    console.error('Article AI analysis error:', error);
    res.status(500).json({ error: error.message || 'Failed to analyze article' });
  }
});

// ==================== SEO TERMS ====================

router.get('/seo-terms', async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM seo_terms ORDER BY term ASC');
    res.render('content/seo-terms/list', {
      title: 'SEO Terms - WTS Admin',
      terms: result.rows,
      currentPage: 'seo-terms'
    });
  } catch (error) {
    res.render('content/seo-terms/list', {
      title: 'SEO Terms - WTS Admin',
      terms: [],
      currentPage: 'seo-terms',
      error: 'Failed to load SEO terms'
    });
  }
});

router.get('/seo-terms/new', (req, res) => {
  res.render('content/seo-terms/form', {
    title: 'New SEO Term - WTS Admin',
    term: null,
    currentPage: 'seo-terms'
  });
});

router.post('/seo-terms', async (req, res) => {
  try {
    const { term, definition, short_definition, category, related_terms, examples, bullets, video_url, featured_image, article_link, glossary_link } = req.body;
    const relatedArray = related_terms ? related_terms.split(',').map(t => t.trim()).filter(t => t) : [];
    const slug = term.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    let bulletsArray = [];
    if (bullets && bullets.trim()) {
      try { bulletsArray = JSON.parse(bullets); } catch(e) { bulletsArray = bullets.split('\n').map(b => b.trim()).filter(b => b); }
    }

    await db.query(
      `INSERT INTO seo_terms (term, definition, short_definition, category, related_terms, examples, slug, bullets, video_url, featured_image, article_link, glossary_link)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [term, definition, short_definition || null, category, relatedArray, examples, slug, JSON.stringify(bulletsArray), video_url || null, featured_image || null, article_link || null, glossary_link || null]
    );
    req.session.successMessage = 'SEO term created successfully';
    res.redirect('/content/seo-terms');
  } catch (error) {
    console.error('Create SEO term error:', error);
    res.render('content/seo-terms/form', {
      title: 'New SEO Term - WTS Admin',
      term: req.body,
      currentPage: 'seo-terms',
      error: 'Failed to create SEO term'
    });
  }
});

router.get('/seo-terms/:id/edit', async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM seo_terms WHERE id = $1', [req.params.id]);
    if (result.rows.length === 0) {
      return res.redirect('/content/seo-terms');
    }
    res.render('content/seo-terms/form', {
      title: 'Edit SEO Term - WTS Admin',
      term: result.rows[0],
      currentPage: 'seo-terms'
    });
  } catch (error) {
    res.redirect('/content/seo-terms');
  }
});

router.post('/seo-terms/:id', async (req, res) => {
  try {
    const { term, definition, short_definition, category, related_terms, examples, bullets, video_url, featured_image, article_link, glossary_link } = req.body;
    const relatedArray = related_terms ? related_terms.split(',').map(t => t.trim()).filter(t => t) : [];
    const slug = term.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    let bulletsArray = [];
    if (bullets && bullets.trim()) {
      try { bulletsArray = JSON.parse(bullets); } catch(e) { bulletsArray = bullets.split('\n').map(b => b.trim()).filter(b => b); }
    }

    await db.query(
      `UPDATE seo_terms SET term = $1, definition = $2, short_definition = $3, category = $4, related_terms = $5, examples = $6, slug = $7, bullets = $8, video_url = $9, featured_image = $10, article_link = $11, glossary_link = $12, updated_at = CURRENT_TIMESTAMP WHERE id = $13`,
      [term, definition, short_definition || null, category, relatedArray, examples, slug, JSON.stringify(bulletsArray), video_url || null, featured_image || null, article_link || null, glossary_link || null, req.params.id]
    );
    req.session.successMessage = 'SEO term updated successfully';
    res.redirect('/content/seo-terms');
  } catch (error) {
    req.session.errorMessage = 'Failed to update SEO term';
    res.redirect(`/content/seo-terms/${req.params.id}/edit`);
  }
});

router.post('/seo-terms/:id/delete', async (req, res) => {
  try {
    await db.query('DELETE FROM seo_terms WHERE id = $1', [req.params.id]);
    req.session.successMessage = 'SEO term deleted successfully';
  } catch (error) {
    req.session.errorMessage = 'Failed to delete SEO term';
  }
  res.redirect('/content/seo-terms');
});

// SEO Terms JSON API (for autocomplete in article form)
router.get('/seo-terms/api/list', async (req, res) => {
  try {
    const result = await db.query('SELECT id, term, category, short_definition FROM seo_terms ORDER BY term ASC');
    res.json({ terms: result.rows });
  } catch (error) {
    res.status(500).json({ error: 'Failed to load SEO terms' });
  }
});

// ==================== AI TOOLS ====================

// The form caps ratings at 0–5 client-side, but the column accepts up to
// 9.99 — clamp server-side so a hand-crafted request can't skew the public
// directory's rating sort. Preserves an explicit 0; anything else invalid → null.
const clampToolRating = (raw) => {
  if (raw == null || String(raw).trim() === '') return null;
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) && n >= 0 && n <= 5 ? n : null;
};

async function featuredImageMeta(url) {
  if (!url) return {};
  try {
    const result = await db.query(
      `SELECT width, height, alt_text, title, description FROM images
       WHERE status = 'active'
         AND (cdn_url = $1 OR $1 LIKE '%' || filename OR file_path = $2)
       ORDER BY CASE WHEN cdn_url = $1 THEN 0 ELSE 1 END
       LIMIT 1`,
      [url, String(url).replace(/^https:\/\/wordsthatsells\.com\//, '')]
    );
    return result.rows[0] || {};
  } catch (_) {
    return {};
  }
}

async function publishToolFeatured(tool) {
  if (!tool || !tool.slug) return;
  try {
    const meta = await featuredImageMeta(tool.featured_image);
    const published = await publishAiToolFeaturedImage(tool, {
      ...meta,
      alt: meta.alt_text,
    });
    if (!published.ok && published.reason !== 'no_token') {
      console.warn('[ai-tool-featured] publish skipped:', published.reason || published.results);
    }
  } catch (err) {
    console.warn('[ai-tool-featured] publish failed:', err.message);
  }
}

router.get('/ai-tools', async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM ai_tools ORDER BY name ASC');
    res.render('content/ai-tools/list', {
      title: 'AI Tools - WTS Admin',
      tools: result.rows,
      currentPage: 'ai-tools'
    });
  } catch (error) {
    res.render('content/ai-tools/list', {
      title: 'AI Tools - WTS Admin',
      tools: [],
      currentPage: 'ai-tools',
      error: 'Failed to load AI tools'
    });
  }
});

router.get('/ai-tools/new', (req, res) => {
  res.render('content/ai-tools/form', {
    title: 'New AI Tool - WTS Admin',
    tool: null,
    currentPage: 'ai-tools'
  });
});

router.post('/ai-tools', async (req, res) => {
  try {
    const {
      name, description, category, website_url, pricing_model, features, pros, cons,
      rating, logo_url, featured_image, status, app_store_url, play_store_url
    } = req.body;
    const featuredImage = sanitizeFeaturedImage(featured_image);
    if (!name || !String(name).trim()) {
      return res.render('content/ai-tools/form', {
        title: 'New AI Tool - WTS Admin',
        tool: req.body,
        currentPage: 'ai-tools',
        error: 'Name is required'
      });
    }
    const featuresArray = features ? features.split('\n').map(f => f.trim()).filter(f => f) : [];
    const prosArray = pros ? pros.split('\n').map(p => p.trim()).filter(p => p) : [];
    const consArray = cons ? cons.split('\n').map(c => c.trim()).filter(c => c) : [];
    const ratingValue = clampToolRating(rating);

    // Freeze the public detail URL at creation: the slug is stored once and
    // never re-derived, so renaming a tool later can't move its URL (the
    // public API and directory prefer the stored slug over the name).
    // Retry on unique-violation: a concurrent create with the same name can
    // land between the dedup check and the insert.
    const slugBase = String(name).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join('-').slice(0, 80) || 'tool';
    for (let attempt = 1; ; attempt++) {
      let slug = slugBase;
      for (let n = 2; (await db.query('SELECT 1 FROM ai_tools WHERE slug = $1 LIMIT 1', [slug])).rows.length; n++) {
        slug = `${slugBase}-${n}`;
      }
      try {
        await db.query(
          `INSERT INTO ai_tools
            (name, description, category, website_url, pricing_model, features, pros, cons, rating, logo_url, featured_image, status, app_store_url, play_store_url, slug)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
          [
            name, description, category, website_url, pricing_model, featuresArray, prosArray, consArray,
            ratingValue, logo_url, featuredImage || null, status || 'active', app_store_url || null, play_store_url || null, slug
          ]
        );
        await publishToolFeatured({ name, slug, featured_image: featuredImage });
        break;
      } catch (e) {
        if (e.code === '23505' && attempt < 3) continue;
        throw e;
      }
    }
    req.session.successMessage = 'AI tool created successfully';
    res.redirect('/content/ai-tools');
  } catch (error) {
    console.error('Create AI tool error:', error);
    res.render('content/ai-tools/form', {
      title: 'New AI Tool - WTS Admin',
      tool: req.body,
      currentPage: 'ai-tools',
      error: 'Failed to create AI tool'
    });
  }
});

router.get('/ai-tools/:id/edit', async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM ai_tools WHERE id = $1', [req.params.id]);
    if (result.rows.length === 0) {
      return res.redirect('/content/ai-tools');
    }
    res.render('content/ai-tools/form', {
      title: 'Edit AI Tool - WTS Admin',
      tool: result.rows[0],
      currentPage: 'ai-tools'
    });
  } catch (error) {
    res.redirect('/content/ai-tools');
  }
});

router.post('/ai-tools/:id', async (req, res) => {
  try {
    const {
      name, description, category, website_url, pricing_model, features, pros, cons,
      rating, logo_url, featured_image, status, app_store_url, play_store_url
    } = req.body;
    const featuresArray = features ? features.split('\n').map(f => f.trim()).filter(f => f) : [];
    const prosArray = pros ? pros.split('\n').map(p => p.trim()).filter(p => p) : [];
    const consArray = cons ? cons.split('\n').map(c => c.trim()).filter(c => c) : [];
    const featuredImage = sanitizeFeaturedImage(featured_image);

    await db.query(
      `UPDATE ai_tools SET
        name = $1, description = $2, category = $3, website_url = $4, pricing_model = $5,
        features = $6, pros = $7, cons = $8, rating = $9, logo_url = $10, featured_image = $11, status = $12,
        app_store_url = $13, play_store_url = $14, updated_at = CURRENT_TIMESTAMP
       WHERE id = $15`,
      [
        name, description, category, website_url, pricing_model, featuresArray, prosArray, consArray,
        clampToolRating(rating), logo_url, featuredImage || null, status, app_store_url || null, play_store_url || null, req.params.id
      ]
    );
    const saved = await db.query('SELECT name, slug, featured_image FROM ai_tools WHERE id = $1', [req.params.id]);
    if (saved.rows[0]) await publishToolFeatured(saved.rows[0]);
    req.session.successMessage = 'AI tool updated successfully';
    res.redirect('/content/ai-tools');
  } catch (error) {
    req.session.errorMessage = 'Failed to update AI tool';
    res.redirect(`/content/ai-tools/${req.params.id}/edit`);
  }
});

router.post('/ai-tools/:id/delete', async (req, res) => {
  try {
    await db.query('DELETE FROM ai_tools WHERE id = $1', [req.params.id]);
    req.session.successMessage = 'AI tool deleted successfully';
  } catch (error) {
    req.session.errorMessage = 'Failed to delete AI tool';
  }
  res.redirect('/content/ai-tools');
});

// ==================== GLOSSARY ====================

router.get('/glossary', async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM glossary ORDER BY term ASC');
    res.render('content/glossary/list', {
      title: 'Glossary - WTS Admin',
      items: result.rows,
      currentPage: 'glossary'
    });
  } catch (error) {
    res.render('content/glossary/list', {
      title: 'Glossary - WTS Admin',
      items: [],
      currentPage: 'glossary',
      error: 'Failed to load glossary'
    });
  }
});

router.get('/glossary/new', (req, res) => {
  res.render('content/glossary/form', {
    title: 'New Glossary Term - WTS Admin',
    item: null,
    currentPage: 'glossary'
  });
});

router.post('/glossary', async (req, res) => {
  try {
    const { term, definition, category, related_terms, video_url, featured_image, article_link, bullets, example, categories: catList } = req.body;
    const relatedArray = related_terms ? related_terms.split(',').map(t => t.trim()).filter(t => t) : [];
    const categoriesArray = catList ? catList.split(',').map(c => c.trim()).filter(c => c) : (category ? [category] : []);
    const letter = term.charAt(0).toUpperCase();
    const slug = term.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    let bulletsArray = [];
    if (bullets && bullets.trim()) {
      try { bulletsArray = JSON.parse(bullets); } catch(e) { bulletsArray = bullets.split('\n').filter(b => b.trim()); }
    }

    await db.query(
      `INSERT INTO glossary (term, definition, category, related_terms, letter, slug, video_url, featured_image, article_link, bullets, example, categories)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [term, definition, category, relatedArray, letter, slug, video_url || null, featured_image || null, article_link || null, JSON.stringify(bulletsArray), example || null, categoriesArray]
    );
    req.session.successMessage = 'Glossary term created successfully';
    res.redirect('/content/glossary');
  } catch (error) {
    console.error('Create glossary error:', error);
    res.render('content/glossary/form', {
      title: 'New Glossary Term - WTS Admin',
      item: req.body,
      currentPage: 'glossary',
      error: 'Failed to create glossary term'
    });
  }
});

// Glossary bulk import from CSV (Google Sheets export)
router.post('/glossary/import', csvUpload.single('file'), async (req, res) => {
  let tempFilePath = null;
  try {
    if (!req.file) {
      req.session.errorMessage = 'Please select a CSV file to import';
      return res.redirect('/content/glossary');
    }

    tempFilePath = req.file.path;
    const fileContent = fs.readFileSync(tempFilePath, 'utf-8');

    // Parse CSV with flexible column detection
    const records = parse(fileContent, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
      bom: true,
      relax_column_count: true,
    });

    if (records.length === 0) {
      req.session.errorMessage = 'The CSV file is empty or has no data rows';
      return res.redirect('/content/glossary');
    }

    // Normalize column headers (case-insensitive matching)
    const normalizeHeader = (header) => header.toLowerCase().replace(/[^a-z0-9]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
    const mapRow = (row) => {
      const mapped = {};
      for (const [key, value] of Object.entries(row)) {
        mapped[normalizeHeader(key)] = value;
      }
      return mapped;
    };

    // Upsert by term (re-import updates existing rows)
    const existingResult = await db.query('SELECT id, term FROM glossary');
    const existingByTerm = new Map(
      existingResult.rows.map(r => [r.term.toLowerCase().trim(), r.id])
    );

    let imported = 0;
    let updated = 0;
    let skippedInvalid = 0;

    for (const rawRow of records) {
      const row = mapRow(rawRow);

      // Map columns (support multiple common header names)
      const term = (row.term || row.name || row.title || '').trim();
      const definition = (row.definition || row.description || row.meaning || '').trim();
      const category = (row.category || row.primary_category || '').trim();
      const categories = (row.categories || row.all_categories || row.tags || '').trim();
      const relatedTerms = (row.related_terms || row.related || '').trim();
      const example = (row.example || row.examples || '').trim();
      const videoUrl = (row.video_url || row.video || row.video_link || '').trim();
      const featuredImage = (row.featured_image || row.image || row.image_url || '').trim();
      const articleLink = (row.article_link || row.article || row.article_url || '').trim();
      const bulletsRaw = (row.bullets || row.key_concepts || row.key_points || '').trim();

      // Validate required fields
      if (!term || !definition) {
        skippedInvalid++;
        continue;
      }

      // Process fields
      const letter = term.charAt(0).toUpperCase();
      const slug = createSlug(term);
      const relatedArray = relatedTerms ? relatedTerms.split(',').map(t => t.trim()).filter(t => t) : [];
      const categoriesArray = categories ? categories.split(',').map(c => c.trim()).filter(c => c) : (category ? [category] : []);
      let bulletsArray = [];
      if (bulletsRaw) {
        // Support semicolon-separated or newline-separated bullets
        bulletsArray = bulletsRaw.split(/[;\n]/).map(b => b.trim()).filter(b => b);
      }

      const existingId = existingByTerm.get(term.toLowerCase());
      if (existingId) {
        await db.query(
          `UPDATE glossary SET term = $1, definition = $2, category = $3, related_terms = $4, letter = $5,
           slug = $6, video_url = $7, featured_image = $8, article_link = $9, bullets = $10, example = $11,
           categories = $12, updated_at = CURRENT_TIMESTAMP WHERE id = $13`,
          [term, definition, category || null, relatedArray, letter, slug, videoUrl || null, featuredImage || null, articleLink || null, JSON.stringify(bulletsArray), example || null, categoriesArray, existingId]
        );
        updated++;
      } else {
        await db.query(
          `INSERT INTO glossary (term, definition, category, related_terms, letter, slug, video_url, featured_image, article_link, bullets, example, categories)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [term, definition, category || null, relatedArray, letter, slug, videoUrl || null, featuredImage || null, articleLink || null, JSON.stringify(bulletsArray), example || null, categoriesArray]
        );
        existingByTerm.set(term.toLowerCase(), 'new');
        imported++;
      }
    }

    // Build result message
    const parts = [];
    if (imported > 0) parts.push(`${imported} term${imported !== 1 ? 's' : ''} imported`);
    if (updated > 0) parts.push(`${updated} term${updated !== 1 ? 's' : ''} updated`);
    if (parts.length === 0) parts.push('No terms changed');
    if (skippedInvalid > 0) {
      parts.push(`${skippedInvalid} invalid row${skippedInvalid !== 1 ? 's' : ''} skipped`);
    }
    req.session.successMessage = parts.join(', ');
    res.redirect('/content/glossary');
  } catch (error) {
    console.error('Glossary import error:', error);
    req.session.errorMessage = 'Failed to import glossary: ' + error.message;
    res.redirect('/content/glossary');
  } finally {
    // Clean up temp file
    if (tempFilePath) {
      try { fs.unlinkSync(tempFilePath); } catch (e) { console.error('Temp file cleanup error:', e.message); }
    }
  }
});

router.get('/glossary/:id/edit', async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM glossary WHERE id = $1', [req.params.id]);
    if (result.rows.length === 0) {
      return res.redirect('/content/glossary');
    }
    res.render('content/glossary/form', {
      title: 'Edit Glossary Term - WTS Admin',
      item: result.rows[0],
      currentPage: 'glossary'
    });
  } catch (error) {
    res.redirect('/content/glossary');
  }
});

router.post('/glossary/:id', async (req, res) => {
  try {
    const { term, definition, category, related_terms, video_url, featured_image, article_link, bullets, example, categories: catList } = req.body;
    const relatedArray = related_terms ? related_terms.split(',').map(t => t.trim()).filter(t => t) : [];
    const categoriesArray = catList ? catList.split(',').map(c => c.trim()).filter(c => c) : (category ? [category] : []);
    const letter = term.charAt(0).toUpperCase();
    const slug = term.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    let bulletsArray = [];
    if (bullets && bullets.trim()) {
      try { bulletsArray = JSON.parse(bullets); } catch(e) { bulletsArray = bullets.split('\n').filter(b => b.trim()); }
    }

    await db.query(
      `UPDATE glossary SET term = $1, definition = $2, category = $3, related_terms = $4, letter = $5,
       slug = $6, video_url = $7, featured_image = $8, article_link = $9, bullets = $10, example = $11,
       categories = $12, updated_at = CURRENT_TIMESTAMP WHERE id = $13`,
      [term, definition, category, relatedArray, letter, slug, video_url || null, featured_image || null, article_link || null, JSON.stringify(bulletsArray), example || null, categoriesArray, req.params.id]
    );
    req.session.successMessage = 'Glossary term updated successfully';
    res.redirect('/content/glossary');
  } catch (error) {
    req.session.errorMessage = 'Failed to update glossary term';
    res.redirect(`/content/glossary/${req.params.id}/edit`);
  }
});

router.post('/glossary/:id/delete', async (req, res) => {
  try {
    await db.query('DELETE FROM glossary WHERE id = $1', [req.params.id]);
    req.session.successMessage = 'Glossary term deleted successfully';
  } catch (error) {
    req.session.errorMessage = 'Failed to delete glossary term';
  }
  res.redirect('/content/glossary');
});

// ==================== E-GUIDES ====================

router.get('/guides', async (req, res) => {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = 20;
    const offset = (page - 1) * limit;
    const search = req.query.search || '';
    const status = req.query.status || '';

    let query = 'SELECT * FROM guides';
    let countQuery = 'SELECT COUNT(*) FROM guides';
    const params = [];
    const conditions = [];

    if (search) {
      conditions.push(`(title ILIKE $${params.length + 1} OR short_description ILIKE $${params.length + 1})`);
      params.push(`%${search}%`);
    }

    if (status) {
      conditions.push(`status = $${params.length + 1}`);
      params.push(status);
    }

    if (conditions.length > 0) {
      query += ' WHERE ' + conditions.join(' AND ');
      countQuery += ' WHERE ' + conditions.join(' AND ');
    }

    query += ` ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;

    const [guides, count] = await Promise.all([
      db.query(query, [...params, limit, offset]),
      db.query(countQuery, params)
    ]);

    const totalPages = Math.ceil(count.rows[0].count / limit);

    res.render('content/guides/list', {
      title: 'E-Guides - WTS Admin',
      guides: guides.rows,
      currentPage: 'guides',
      pagination: { page, totalPages, search, status }
    });
  } catch (error) {
    console.error('Guides list error:', error);
    res.render('content/guides/list', {
      title: 'E-Guides - WTS Admin',
      guides: [],
      currentPage: 'guides',
      pagination: { page: 1, totalPages: 0, search: '', status: '' },
      error: 'Failed to load guides'
    });
  }
});

router.get('/guides/new', (req, res) => {
  res.render('content/guides/form', {
    title: 'New E-Guide - WTS Admin',
    guide: null,
    currentPage: 'guides'
  });
});

router.post('/guides', [
  body('title').trim().notEmpty().withMessage('Title is required'),
  body('short_description').trim().notEmpty().withMessage('Short description is required')
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.render('content/guides/form', {
      title: 'New E-Guide - WTS Admin',
      guide: req.body,
      currentPage: 'guides',
      error: errors.array()[0].msg
    });
  }

  try {
    const { title, short_description, long_content, category, icon, image_url, pdf_url, video_url, status } = req.body;
    const slug = createSlug(title);

    await db.query(
      `INSERT INTO guides (title, slug, short_description, long_content, category, icon, image_url, pdf_url, video_url, status, author_id, published_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [title, slug, short_description, long_content, category, icon, image_url, pdf_url, video_url, status || 'draft', req.user.id, status === 'published' ? new Date() : null]
    );

    req.session.successMessage = 'E-Guide created successfully';
    res.redirect('/content/guides');
  } catch (error) {
    console.error('Create guide error:', error);
    res.render('content/guides/form', {
      title: 'New E-Guide - WTS Admin',
      guide: req.body,
      currentPage: 'guides',
      error: 'Failed to create guide'
    });
  }
});

router.get('/guides/:id/edit', async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM guides WHERE id = $1', [req.params.id]);
    if (result.rows.length === 0) {
      req.session.errorMessage = 'Guide not found';
      return res.redirect('/content/guides');
    }
    res.render('content/guides/form', {
      title: 'Edit E-Guide - WTS Admin',
      guide: result.rows[0],
      currentPage: 'guides'
    });
  } catch (error) {
    console.error('Edit guide error:', error);
    res.redirect('/content/guides');
  }
});

router.post('/guides/:id', async (req, res) => {
  try {
    const { title, short_description, long_content, category, icon, image_url, pdf_url, video_url, status } = req.body;

    // Validate required fields
    if (!title || !title.trim()) {
      req.session.errorMessage = 'Title is required';
      return res.redirect(`/content/guides/${req.params.id}/edit`);
    }
    if (!short_description || !short_description.trim()) {
      req.session.errorMessage = 'Short description is required';
      return res.redirect(`/content/guides/${req.params.id}/edit`);
    }

    const result = await db.query(
      `UPDATE guides SET title = $1, short_description = $2, long_content = $3, category = $4, icon = $5, image_url = $6, pdf_url = $7, video_url = $8, status = $9::VARCHAR, updated_at = CURRENT_TIMESTAMP, published_at = CASE WHEN $9::VARCHAR = 'published' AND published_at IS NULL THEN CURRENT_TIMESTAMP ELSE published_at END
       WHERE id = $10 RETURNING id`,
      [title, short_description, long_content, category, icon, image_url, pdf_url, video_url, status, req.params.id]
    );

    if (result.rowCount === 0) {
      req.session.errorMessage = 'Guide not found';
      return res.redirect('/content/guides');
    }

    req.session.successMessage = 'E-Guide updated successfully';
    res.redirect('/content/guides');
  } catch (error) {
    console.error('Update guide error:', error.message, error.stack);
    req.session.errorMessage = `Failed to update guide: ${error.message}`;
    res.redirect(`/content/guides/${req.params.id}/edit`);
  }
});

router.post('/guides/:id/delete', async (req, res) => {
  try {
    await db.query('DELETE FROM guides WHERE id = $1', [req.params.id]);
    req.session.successMessage = 'E-Guide deleted successfully';
  } catch (error) {
    console.error('Delete guide error:', error);
    req.session.errorMessage = 'Failed to delete guide';
  }
  res.redirect('/content/guides');
});

// ==================== FAQS ====================

// Answer HTML is editor-authored rich text that later gets baked into the
// public site, so it is sanitized on every write: only these tags survive,
// and the only attribute that survives is a safe href on <a> (site-relative
// or https). striptags removes disallowed tags but keeps attributes, hence
// the second attribute-scrubbing pass.
const FAQ_ALLOWED_TAGS = ['a', 'p', 'ul', 'ol', 'li', 'strong', 'em', 'br'];
const sanitizeAnswerHtml = (html) => {
  let out = striptags(String(html || ''), FAQ_ALLOWED_TAGS);
  out = out.replace(/<a\b[^>]*>/gi, (tag) => {
    const m = /href\s*=\s*("([^"]*)"|'([^']*)')/i.exec(tag);
    const href = m ? (m[2] !== undefined ? m[2] : m[3]) : '';
    // Single-slash site-relative or absolute https — "//host" is
    // protocol-relative and therefore an external URL.
    const safe = /^(\/(?!\/)|https:\/\/)/i.test(href) && !/[<>"'\s]/.test(href);
    return safe ? `<a href="${href}">` : '<a>';
  });
  out = out.replace(/<(p|ul|ol|li|strong|em|br)\b[^>]*(\/)?>/gi, (t, name) => `<${name.toLowerCase()}>`);
  return out.trim();
};

// Page paths for placements are stored against the canonical /en/ tree; the
// localized mirrors are derived from it downstream, never stored.
const normalizePagePath = (raw) => {
  let p = String(raw || '').trim();
  if (!p) return null;
  if (!p.startsWith('/')) p = `/${p}`;
  if (!p.endsWith('/')) p = `${p}/`;
  if (!/^\/en\/[a-z0-9\-/]*$/.test(p) && p !== '/en/') return null;
  return p;
};

const renderFaqForm = async (res, faq, error) => {
  const categories = await db.query(
    `SELECT id, name FROM faq_categories WHERE status = 'active' ORDER BY sort_order ASC, name ASC`
  );
  let placements = { rows: [] };
  if (faq && faq.id) {
    placements = await db.query(
      `SELECT * FROM faq_placements WHERE faq_id = $1 ORDER BY page_path ASC, pinned DESC, sort_order ASC`,
      [faq.id]
    );
  }
  res.render('content/faqs/form', {
    title: faq && faq.id ? 'Edit FAQ - WTS Admin' : 'New FAQ - WTS Admin',
    faq,
    categories: categories.rows,
    placements: placements.rows,
    currentPage: 'faqs',
    ...(error ? { error } : {})
  });
};

router.get('/faqs', async (req, res) => {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = 20;
    const offset = (page - 1) * limit;
    const search = req.query.search || '';
    const status = req.query.status || '';
    const category = req.query.category || '';

    let query = `SELECT f.*, c.name AS category_name,
                        (SELECT COUNT(*) FROM faq_placements p WHERE p.faq_id = f.id) AS placement_count
                 FROM faqs f LEFT JOIN faq_categories c ON c.id = f.category_id`;
    let countQuery = 'SELECT COUNT(*) FROM faqs f';
    const params = [];
    const conditions = [];

    if (search) {
      conditions.push(`(f.question ILIKE $${params.length + 1} OR f.answer_html ILIKE $${params.length + 1})`);
      params.push(`%${search}%`);
    }
    if (status) {
      conditions.push(`f.status = $${params.length + 1}`);
      params.push(status);
    }
    if (category) {
      conditions.push(`f.category_id = $${params.length + 1}`);
      params.push(category);
    }

    if (conditions.length > 0) {
      query += ' WHERE ' + conditions.join(' AND ');
      countQuery += ' WHERE ' + conditions.join(' AND ');
    }

    query += ` ORDER BY f.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;

    const [faqs, count, categories] = await Promise.all([
      db.query(query, [...params, limit, offset]),
      db.query(countQuery, params),
      db.query(`SELECT id, name FROM faq_categories WHERE status = 'active' ORDER BY sort_order ASC, name ASC`)
    ]);

    const totalPages = Math.ceil(count.rows[0].count / limit);

    res.render('content/faqs/list', {
      title: 'FAQs - WTS Admin',
      faqs: faqs.rows,
      categories: categories.rows,
      currentPage: 'faqs',
      pagination: { page, totalPages, search, status, category }
    });
  } catch (error) {
    console.error('FAQ list error:', error);
    res.render('content/faqs/list', {
      title: 'FAQs - WTS Admin',
      faqs: [],
      categories: [],
      currentPage: 'faqs',
      pagination: { page: 1, totalPages: 0, search: '', status: '', category: '' },
      error: 'Failed to load FAQs'
    });
  }
});

router.get('/faqs/new', async (req, res) => {
  try {
    await renderFaqForm(res, null);
  } catch (error) {
    console.error('New FAQ form error:', error);
    res.redirect('/content/faqs');
  }
});

router.post('/faqs', [
  body('question').trim().notEmpty().withMessage('Question is required'),
  body('answer_html').trim().notEmpty().withMessage('Answer is required')
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return renderFaqForm(res, req.body, errors.array()[0].msg);
  }

  try {
    const { question, answer_html, category_id, status, sort_order } = req.body;
    const answer = sanitizeAnswerHtml(answer_html);
    if (!answer) {
      return renderFaqForm(res, req.body, 'Answer is empty after sanitization');
    }

    // Freeze the public anchor at creation (ai-tools slug convention):
    // renaming the question later never moves the #faq-<slug> anchor.
    // Retry on unique-violation: a concurrent create can land between the
    // dedup check and the insert.
    const slugBase = createSlug(question).slice(0, 150) || 'faq';
    for (let attempt = 1; ; attempt++) {
      let slug = slugBase;
      for (let n = 2; (await db.query('SELECT 1 FROM faqs WHERE slug = $1 LIMIT 1', [slug])).rows.length; n++) {
        slug = `${slugBase}-${n}`;
      }
      try {
        await db.query(
          `INSERT INTO faqs (slug, question, answer_html, category_id, status, sort_order, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [slug, question, answer, category_id || null, status || 'draft',
           Number.parseInt(sort_order, 10) || 0, req.user.id]
        );
        break;
      } catch (e) {
        if (e.code === '23505' && attempt < 3) continue;
        throw e;
      }
    }

    req.session.successMessage = 'FAQ created successfully';
    res.redirect('/content/faqs');
  } catch (error) {
    console.error('Create FAQ error:', error);
    renderFaqForm(res, req.body, 'Failed to create FAQ');
  }
});

// Publish the FAQ content to the live site: export faqs.json from the
// database (published FAQs + published translations) and commit it to the
// repo. The commit triggers faq-sync.yml, which bakes the accordion items,
// FAQPage JSON-LD and question pools into the static pages.
// Registered before the /faqs/:id routes so "publish-site" is never
// captured as an id.
router.post('/faqs/publish-site', logActivity('faqs_publish_site'), async (req, res) => {
  try {
    const { publishFaqSnapshot } = require('../lib/faq-export');
    // Commit messages are public git history — identify the actor by id,
    // never by email (the activity log carries the full attribution).
    const result = await publishFaqSnapshot(`manual publish by admin ${req.user.id}`);
    if (result.ok && result.reason === 'unchanged') {
      req.session.successMessage = 'FAQs already up to date on the site — nothing to publish.';
    } else if (result.ok) {
      req.session.successMessage = 'FAQs published. The site will rebuild and update shortly.';
    } else if (result.reason === 'no_token') {
      req.session.errorMessage = 'FAQs not published: GITHUB_TOKEN is not configured on the server.';
    } else if (result.reason === 'auth') {
      req.session.errorMessage = 'FAQs not published: the GitHub token is invalid or lacks write access.';
    } else {
      req.session.errorMessage = 'FAQs not published: ' + (result.reason || 'unknown error') + '.';
    }
  } catch (error) {
    console.error('Publish FAQs error:', error);
    req.session.errorMessage = 'Failed to publish FAQs.';
  }
  res.redirect('/content/faqs');
});

router.get('/faqs/:id/edit', async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM faqs WHERE id = $1', [req.params.id]);
    if (result.rows.length === 0) {
      return res.redirect('/content/faqs');
    }
    await renderFaqForm(res, result.rows[0]);
  } catch (error) {
    console.error('Edit FAQ form error:', error);
    res.redirect('/content/faqs');
  }
});

router.post('/faqs/:id', async (req, res) => {
  try {
    const { question, answer_html, category_id, status, sort_order } = req.body;
    const answer = sanitizeAnswerHtml(answer_html);
    if (!String(question || '').trim() || !answer) {
      req.session.errorMessage = 'Question and answer are required';
      return res.redirect(`/content/faqs/${req.params.id}/edit`);
    }
    await db.query(
      `UPDATE faqs SET question = $1, answer_html = $2, category_id = $3, status = $4,
       sort_order = $5, updated_at = CURRENT_TIMESTAMP WHERE id = $6`,
      [question, answer, category_id || null, status || 'draft',
       Number.parseInt(sort_order, 10) || 0, req.params.id]
    );
    req.session.successMessage = 'FAQ updated successfully';
    res.redirect('/content/faqs');
  } catch (error) {
    console.error('Update FAQ error:', error);
    req.session.errorMessage = 'Failed to update FAQ';
    res.redirect(`/content/faqs/${req.params.id}/edit`);
  }
});

router.post('/faqs/:id/delete', async (req, res) => {
  try {
    await db.query('DELETE FROM faqs WHERE id = $1', [req.params.id]);
    req.session.successMessage = 'FAQ deleted successfully';
  } catch (error) {
    console.error('Delete FAQ error:', error);
    req.session.errorMessage = 'Failed to delete FAQ';
  }
  res.redirect('/content/faqs');
});

router.post('/faqs/:id/placements', async (req, res) => {
  try {
    const pagePath = normalizePagePath(req.body.page_path);
    if (!pagePath) {
      req.session.errorMessage = 'Page path must be a canonical /en/ path (e.g. /en/ or /en/resources/)';
      return res.redirect(`/content/faqs/${req.params.id}/edit`);
    }
    await db.query(
      `INSERT INTO faq_placements (page_path, faq_id, pinned, sort_order)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (page_path, faq_id)
       DO UPDATE SET pinned = EXCLUDED.pinned, sort_order = EXCLUDED.sort_order`,
      [pagePath, req.params.id, req.body.pinned === 'on' || req.body.pinned === 'true',
       Number.parseInt(req.body.sort_order, 10) || 0]
    );
    req.session.successMessage = 'Placement saved';
  } catch (error) {
    console.error('Add FAQ placement error:', error);
    req.session.errorMessage = 'Failed to save placement';
  }
  res.redirect(`/content/faqs/${req.params.id}/edit`);
});

router.post('/faqs/:id/placements/:placementId/delete', async (req, res) => {
  try {
    await db.query('DELETE FROM faq_placements WHERE id = $1 AND faq_id = $2',
      [req.params.placementId, req.params.id]);
    req.session.successMessage = 'Placement removed';
  } catch (error) {
    console.error('Delete FAQ placement error:', error);
    req.session.errorMessage = 'Failed to remove placement';
  }
  res.redirect(`/content/faqs/${req.params.id}/edit`);
});

// ==================== FAQ CATEGORIES ====================

router.get('/faq-categories', async (req, res) => {
  try {
    const result = await db.query(
      `SELECT c.*, (SELECT COUNT(*) FROM faqs f WHERE f.category_id = c.id) AS faq_count
       FROM faq_categories c ORDER BY c.sort_order ASC, c.name ASC`
    );
    res.render('content/faq-categories/list', {
      title: 'FAQ Categories - WTS Admin',
      items: result.rows,
      currentPage: 'faqs'
    });
  } catch (error) {
    console.error('FAQ categories list error:', error);
    res.render('content/faq-categories/list', {
      title: 'FAQ Categories - WTS Admin',
      items: [],
      currentPage: 'faqs',
      error: 'Failed to load FAQ categories'
    });
  }
});

router.get('/faq-categories/new', (req, res) => {
  res.render('content/faq-categories/form', {
    title: 'New FAQ Category - WTS Admin',
    item: null,
    currentPage: 'faqs'
  });
});

router.post('/faq-categories', [
  body('name').trim().notEmpty().withMessage('Name is required')
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.render('content/faq-categories/form', {
      title: 'New FAQ Category - WTS Admin',
      item: req.body,
      currentPage: 'faqs',
      error: errors.array()[0].msg
    });
  }
  try {
    const { name, description, sort_order, status } = req.body;
    const slugBase = createSlug(name).slice(0, 110) || 'category';
    for (let attempt = 1; ; attempt++) {
      let slug = slugBase;
      for (let n = 2; (await db.query('SELECT 1 FROM faq_categories WHERE slug = $1 LIMIT 1', [slug])).rows.length; n++) {
        slug = `${slugBase}-${n}`;
      }
      try {
        await db.query(
          `INSERT INTO faq_categories (slug, name, description, sort_order, status)
           VALUES ($1, $2, $3, $4, $5)`,
          [slug, name, description || null, Number.parseInt(sort_order, 10) || 0, status || 'active']
        );
        break;
      } catch (e) {
        if (e.code === '23505' && attempt < 3) continue;
        throw e;
      }
    }
    req.session.successMessage = 'FAQ category created successfully';
    res.redirect('/content/faq-categories');
  } catch (error) {
    console.error('Create FAQ category error:', error);
    res.render('content/faq-categories/form', {
      title: 'New FAQ Category - WTS Admin',
      item: req.body,
      currentPage: 'faqs',
      error: 'Failed to create FAQ category'
    });
  }
});

router.get('/faq-categories/:id/edit', async (req, res) => {
  try {
    const result = await db.query('SELECT * FROM faq_categories WHERE id = $1', [req.params.id]);
    if (result.rows.length === 0) {
      return res.redirect('/content/faq-categories');
    }
    res.render('content/faq-categories/form', {
      title: 'Edit FAQ Category - WTS Admin',
      item: result.rows[0],
      currentPage: 'faqs'
    });
  } catch (error) {
    res.redirect('/content/faq-categories');
  }
});

router.post('/faq-categories/:id', async (req, res) => {
  try {
    const { name, description, sort_order, status } = req.body;
    if (!String(name || '').trim()) {
      req.session.errorMessage = 'Name is required';
      return res.redirect(`/content/faq-categories/${req.params.id}/edit`);
    }
    await db.query(
      `UPDATE faq_categories SET name = $1, description = $2, sort_order = $3, status = $4,
       updated_at = CURRENT_TIMESTAMP WHERE id = $5`,
      [name, description || null, Number.parseInt(sort_order, 10) || 0, status || 'active', req.params.id]
    );
    req.session.successMessage = 'FAQ category updated successfully';
    res.redirect('/content/faq-categories');
  } catch (error) {
    console.error('Update FAQ category error:', error);
    req.session.errorMessage = 'Failed to update FAQ category';
    res.redirect(`/content/faq-categories/${req.params.id}/edit`);
  }
});

router.post('/faq-categories/:id/delete', async (req, res) => {
  try {
    // faqs.category_id is ON DELETE SET NULL — deleting a category keeps its FAQs.
    await db.query('DELETE FROM faq_categories WHERE id = $1', [req.params.id]);
    req.session.successMessage = 'FAQ category deleted (its FAQs are kept, uncategorized)';
  } catch (error) {
    console.error('Delete FAQ category error:', error);
    req.session.errorMessage = 'Failed to delete FAQ category';
  }
  res.redirect('/content/faq-categories');
});

module.exports = router;
