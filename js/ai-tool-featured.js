/**
 * Load the AI tool featured image from the admin public API.
 * The page HTML stays a shell; the Image Library URL is the source of truth.
 */
(function () {
  'use strict';

  var API = 'https://admin.wordsthatsells.com/api/public/ai-tools/by-slug/';

  function slugFromPath() {
    var match = (location.pathname || '').match(/\/resources\/ai-tools\/([^/]+)\/?$/i);
    return match ? match[1].toLowerCase() : '';
  }

  function setMeta(selector, attr, key, value) {
    if (!value) return;
    var el = document.querySelector(selector);
    if (!el) {
      el = document.createElement('meta');
      el.setAttribute(attr, key);
      document.head.appendChild(el);
    }
    el.setAttribute('content', value);
  }

  function imageType(url) {
    if (/\.webp($|\?)/i.test(url)) return 'image/webp';
    if (/\.png($|\?)/i.test(url)) return 'image/png';
    if (/\.gif($|\?)/i.test(url)) return 'image/gif';
    return 'image/jpeg';
  }

  function applyFeatured(tool) {
    var url = tool && tool.featured_image ? String(tool.featured_image).trim() : '';
    var img = document.querySelector('img.featured-image');
    if (!url) {
      if (img && !img.getAttribute('src')) img.hidden = true;
      return;
    }
    if (!img) {
      img = document.createElement('img');
      img.className = 'featured-image';
      var header = document.querySelector('header.hero');
      if (header && header.parentNode) header.parentNode.insertBefore(img, header.nextSibling);
      else document.body.insertBefore(img, document.body.firstChild);
    }
    img.hidden = false;
    img.removeAttribute('hidden');
    img.src = url;
    img.alt = tool.name || img.alt || '';
    img.width = img.width || 1200;
    img.height = img.height || 630;
    img.loading = 'eager';

    setMeta('meta[property="og:image"]', 'property', 'og:image', url);
    setMeta('meta[property="og:image:secure_url"]', 'property', 'og:image:secure_url', url);
    setMeta('meta[property="og:image:type"]', 'property', 'og:image:type', imageType(url));
    setMeta('meta[property="og:image:alt"]', 'property', 'og:image:alt', tool.name || '');
    setMeta('meta[name="twitter:image"]', 'name', 'twitter:image', url);
    var link = document.querySelector('link[rel="image_src"]');
    if (!link) {
      link = document.createElement('link');
      link.setAttribute('rel', 'image_src');
      document.head.appendChild(link);
    }
    link.setAttribute('href', url);

    var schema = document.querySelector('script[type="application/ld+json"]');
    if (schema) {
      try {
        var data = JSON.parse(schema.textContent);
        data.image = url;
        schema.textContent = JSON.stringify(data);
      } catch (e) { /* keep the published schema if it is not valid JSON */ }
    }

    if (window.wtsRefreshShareDock) window.wtsRefreshShareDock();
  }

  var slug = slugFromPath();
  if (!slug) return;
  fetch(API + encodeURIComponent(slug), { credentials: 'omit' })
    .then(function (res) { return res.ok ? res.json() : null; })
    .then(function (tool) { if (tool) applyFeatured(tool); })
    .catch(function () { /* keep the published fallback image if the API is unavailable */ });
})();
