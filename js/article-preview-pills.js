/**
 * Listing and sidebar pills must stay on wordsthatsells.com and cite real
 * sources. Older article rows still store .website hosts and placeholder
 * source names such as "Choose an".
 */
(function (root) {
  'use strict';

  var KOREA_SLUG = 'south-korea-ai-law-compliance-what-marketers-need-to-know-in-2026';
  var KOREA_IMAGE = 'https://wordsthatsells.com/images/south-korea-ai-law-compliance-2026-1200.jpg';
  var KOREA_URL = 'https://wordsthatsells.com/en/articles/south-korea-ai-law-compliance-what-marketers-need-to-know-in-2026.html';
  var KOREA_SOURCES = [
    { name: 'AI Basic Act Hub', url: 'https://aibasicact.kr/' },
    { name: 'Korea Herald', url: 'https://www.koreaherald.com/article/10659711' },
    { name: 'Georgetown CSET', url: 'https://cset.georgetown.edu/publication/south-korea-ai-law-2025/' },
    { name: 'Venture Square', url: 'https://www.venturesquare.net/en/1031286/' }
  ];
  var CATEGORY_LABELS = {
    ai: 'AI',
    'ai & automation': 'AI & Automation',
    branding: 'Branding & Design',
    'branding & design': 'Branding & Design',
    compliance: 'Compliance',
    'marketing strategy': 'Marketing Strategy',
    'southeast asia': 'Southeast Asia'
  };

  function canonicalHostname(hostname) {
    var host = String(hostname || '').toLowerCase();
    if (host === 'wordsthatsells.website' || host === 'www.wordsthatsells.website') return 'wordsthatsells.com';
    if (host.slice(-'.wordsthatsells.website'.length) === '.wordsthatsells.website') {
      return host.slice(0, -'.wordsthatsells.website'.length) + '.wordsthatsells.com';
    }
    return host;
  }

  function rewritePublicUrl(value) {
    var str = String(value || '');
    if (!str) return str;
    if (/^https?:\/\//i.test(str)) {
      try {
        var parsed = new URL(str);
        var nextHost = canonicalHostname(parsed.hostname);
        if (nextHost !== parsed.hostname.toLowerCase()) {
          parsed.protocol = 'https:';
          parsed.hostname = nextHost;
          return parsed.toString();
        }
        return str;
      } catch (e) {}
    }
    return str.replace(/(^|[^a-z0-9.-])((?:[a-z0-9-]+\.)*)wordsthatsells\.website(?![a-z0-9.-])/gi, function (full, prefix, subdomain) {
      var sub = String(subdomain || '').toLowerCase();
      if (!sub || sub === 'www.') return prefix + 'wordsthatsells.com';
      return prefix + sub + 'wordsthatsells.com';
    });
  }

  function canonicalArticleSlug(slug, title) {
    var value = String(slug || '').trim().toLowerCase();
    if (value === KOREA_SLUG || value === 'south-korea-ai-law-compliance-guide' || value === 'south-korea-ai-law-compliance') {
      return KOREA_SLUG;
    }
    var heading = String(title || '').toLowerCase();
    if (/south korea/.test(heading) && /ai/.test(heading) && /law|compliance|act/.test(heading)) return KOREA_SLUG;
    return value;
  }

  function normalizeCategoryLabel(category) {
    var raw = String(category || '').trim();
    if (!raw) return '';
    return CATEGORY_LABELS[raw.toLowerCase()] || raw;
  }

  function isPlaceholderSourceName(name) {
    return /^(choose an( option)?|source|source name)?$/i.test(String(name || '').trim());
  }

  function isAdminAssetUrl(url) {
    try {
      var parsed = new URL(String(url || ''), 'https://wordsthatsells.com');
      return /(^|\.)admin\.wordsthatsells\.(com|website)$/i.test(parsed.hostname);
    } catch (e) {
      return false;
    }
  }

  function normalizeSourceEntry(src) {
    var name = String(typeof src === 'string' ? src : (src && src.name) || '').trim();
    var url = typeof src === 'object' && src && src.url ? rewritePublicUrl(String(src.url).trim()) : '';
    if (!name || isPlaceholderSourceName(name)) return null;
    if (url && (!/^https?:\/\//i.test(url) || isAdminAssetUrl(url))) url = '';
    return url ? { name: name, url: url } : { name: name };
  }

  function sourcesFromTeaser(html) {
    var found = [];
    var re = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    var match;
    while ((match = re.exec(String(html || '')))) {
      found.push({ name: String(match[2] || '').replace(/<[^>]+>/g, '').trim(), url: match[1] });
    }
    return found;
  }

  function normalizeArticleSources(sources, slug, title, teaserHtml) {
    var input = Array.isArray(sources) && sources.length ? sources : sourcesFromTeaser(teaserHtml);
    var cleaned = input.map(normalizeSourceEntry).filter(Boolean).slice(0, 4);
    if (cleaned.some(function (src) { return src.url; }) || canonicalArticleSlug(slug, title) !== KOREA_SLUG) {
      return cleaned;
    }
    return KOREA_SOURCES.map(function (src) { return { name: src.name, url: src.url }; });
  }

  function normalizeArticleImage(url, slug, title) {
    var rewritten = rewritePublicUrl(url || '');
    if (canonicalArticleSlug(slug, title) !== KOREA_SLUG) return rewritten;
    if (!rewritten || /wordsthatsells\.(com|website)\/images\/South(%20| )Korea/i.test(rewritten)) return KOREA_IMAGE;
    return rewritten;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function sourceBadgeHtml(src) {
    var name = escapeHtml(src.name);
    if (src.url) {
      return '<a href="' + escapeHtml(src.url) + '" target="_blank" rel="noopener noreferrer" style="display:inline-block;background:#eef2ff;color:#1e3a8a;padding:4px 10px;border-radius:999px;font-size:12px;text-decoration:none;margin:0 6px 6px 0;">' + name + '</a>';
    }
    return '<span style="display:inline-block;background:#eef2ff;color:#1e3a8a;padding:4px 10px;border-radius:999px;font-size:12px;margin:0 6px 6px 0;">' + name + '</span>';
  }

  function replaceTeaserSources(html, sources) {
    var badges = sources.map(sourceBadgeHtml).join('');
    var block = badges
      ? '<h3 style="margin:0 0 8px;font-size:14px;color:#122a3f;">Sources</h3><div style="margin:0 0 16px;">' + badges + '</div>'
      : '';
    if (/<h3[^>]*>\s*Sources\s*<\/h3>/i.test(html)) {
      return html.replace(/<h3[^>]*>\s*Sources\s*<\/h3>\s*<div[^>]*>[\s\S]*?<\/div>/i, block);
    }
    if (!block) return html;
    return html.replace(/<\/div>\s*<\/article>\s*$/i, block + '</div></article>');
  }

  function normalizeTeaserHtml(html, article) {
    var next = rewritePublicUrl(html || '');
    if (!next) return next;
    var image = normalizeArticleImage((article && (article.image || article.featured_image_url)) || '', article && article.slug, article && article.title);
    if (image) next = next.replace(/(<img\b[^>]*\bsrc=")([^"]+)(")/i, '$1' + escapeHtml(image) + '$3');
    var category = normalizeCategoryLabel(article && ((article.categories && article.categories[0]) || article.category) || '');
    if (category) {
      next = next.replace(/(<span\b[^>]*background:#1f85c9[^>]*>)([^<]*)(<\/span>)/i, '$1' + escapeHtml(category) + '$3');
    }
    var sources = normalizeArticleSources(
      article && article.content_labels && article.content_labels.sources,
      article && article.slug,
      article && article.title,
      next
    );
    return replaceTeaserSources(next, sources);
  }

  function normalizeListingArticle(article) {
    if (!article) return article;
    var slug = canonicalArticleSlug(article.slug, article.title);
    var categories = (article.categories || (article.category ? [article.category] : []))
      .map(normalizeCategoryLabel)
      .filter(Boolean);
    var image = normalizeArticleImage(article.image || article.featured_image_url || '', slug, article.title);
    var published = slug === KOREA_SLUG ? KOREA_URL : rewritePublicUrl(article.published_url || '');
    var labels = article.content_labels && typeof article.content_labels === 'object'
      ? Object.assign({}, article.content_labels)
      : {};
    labels.sources = normalizeArticleSources(labels.sources, slug, article.title, article.teaser_content || '');
    var next = Object.assign({}, article, {
      slug: slug || article.slug,
      categories: categories,
      image: image || article.image,
      published_url: published || article.published_url,
      content_labels: labels,
      read_more_link: published || article.published_url || article.read_more_link
    });
    next.teaser_content = normalizeTeaserHtml(article.teaser_content || '', next);
    return next;
  }

  root.WTSArticlePreview = {
    rewritePublicUrl: rewritePublicUrl,
    canonicalArticleSlug: canonicalArticleSlug,
    normalizeCategoryLabel: normalizeCategoryLabel,
    normalizeArticleSources: normalizeArticleSources,
    normalizeArticleImage: normalizeArticleImage,
    normalizeTeaserHtml: normalizeTeaserHtml,
    normalizeListingArticle: normalizeListingArticle,
    KOREA_URL: KOREA_URL
  };
}(typeof self !== 'undefined' ? self : this));
