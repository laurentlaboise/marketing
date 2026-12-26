/**
 * Sticky share dock for glossary and article pages.
 * Uses the same navy/magenta controls as the glossary, opens real share
 * destinations, copies a trackable link, and records the share in GA4.
 */
(function () {
  'use strict';

  if (window.wtsRefreshShareDock) return;
  window.wtsShareDock = true;

  var PLATFORMS = [
    { id: 'facebook', className: 'fb', label: 'Share on Facebook', title: 'Facebook', icon: 'fab fa-facebook-f' },
    { id: 'x', className: 'x', label: 'Share on X', title: 'X', icon: 'fab fa-x-twitter' },
    { id: 'linkedin', className: 'li', label: 'Share on LinkedIn', title: 'LinkedIn', icon: 'fab fa-linkedin-in' },
    { id: 'whatsapp', className: 'wa', label: 'Share on WhatsApp', title: 'WhatsApp', icon: 'fab fa-whatsapp' },
    { id: 'telegram', className: 'tg', label: 'Share on Telegram', title: 'Telegram', icon: 'fab fa-telegram-plane' }
  ];

  function pathName() {
    return location.pathname || '';
  }

  function isGlossaryArticle() {
    return /\/resources\/glossary\/[^/]+\.html$/i.test(pathName());
  }

  function isArticlePage() {
    var path = pathName();
    if (/\/articles\/?$/i.test(path) || /\/articles\/index\.html$/i.test(path)) {
      return !!document.querySelector('article .featured-image, article .article-content');
    }
    if (!/\/articles\/[^/]+\.html$/i.test(path)) return false;
    if (/\/articles\/index\.html$/i.test(path)) return false;
    if (/\/articles\/(logo-design|example-article)\.html$/i.test(path)) return false;
    return true;
  }

  function isAutomationPage() {
    return /\/resources\/ai-tools\/[^/]+\/?$/i.test(pathName());
  }

  function isAutomationIndex() {
    return /\/resources\/ai-tools\/?$/i.test(pathName());
  }

  function contentType() {
    if (isGlossaryArticle()) return 'glossary';
    if (isAutomationPage() || isAutomationIndex()) return 'automation';
    return 'article';
  }

  function metaContent(selector) {
    var el = document.querySelector(selector);
    return el ? (el.getAttribute('content') || '').trim() : '';
  }

  function canonicalUrl() {
    var link = document.querySelector('link[rel="canonical"]');
    var raw = (link && link.href) || metaContent('meta[property="og:url"]') || location.href;
    try {
      var parsed = new URL(raw, location.origin);
      parsed.hash = '';
      parsed.search = '';
      if (parsed.hostname === 'wordsthatsells.website' || parsed.hostname === 'www.wordsthatsells.website') {
        parsed.protocol = 'https:';
        parsed.hostname = 'wordsthatsells.com';
      }
      return parsed.toString();
    } catch (e) {
      return raw;
    }
  }

  function absoluteUrl(value) {
    if (!value) return '';
    try {
      var parsed = new URL(value, 'https://wordsthatsells.com');
      if (parsed.hostname === 'cdn.jsdelivr.net') {
        var hosted = parsed.pathname.match(/\/gh\/[^/]+\/[^@]+@[^/]+\/(images\/.+)$/i);
        if (hosted) return 'https://wordsthatsells.com/' + hosted[1];
        var file = parsed.pathname.split('/').pop();
        if (file) return 'https://wordsthatsells.com/images/' + file;
      }
      if (parsed.hostname === 'wordsthatsells.website' || parsed.hostname === 'www.wordsthatsells.website') {
        parsed.protocol = 'https:';
        parsed.hostname = 'wordsthatsells.com';
      }
      return parsed.toString();
    } catch (e) {
      return value;
    }
  }

  function isWeakShareImage(url) {
    return !url
      || /google\.com\/s2\/favicons/i.test(url)
      || /\.svg($|\?)/i.test(url);
  }

  function toolShareImage() {
    var match = pathName().match(/\/resources\/ai-tools\/([^/]+)\/?$/i);
    if (!match) return '';
    return 'https://wordsthatsells.com/images/ai-tools/share/' + match[1] + '.png';
  }

  function featuredImageSrc() {
    var featured = document.querySelector('img.featured-image');
    if (!featured || featured.hidden) return '';
    return featured.currentSrc || featured.getAttribute('src') || '';
  }

  function shareImageUrl() {
    var featuredSrc = featuredImageSrc();
    if (isAutomationPage()) {
      if (featuredSrc) return absoluteUrl(featuredSrc);
      var toolOg = metaContent('meta[property="og:image"]');
      if (toolOg && !/\/images\/ai-tools\/share\//i.test(toolOg) && !isWeakShareImage(toolOg)) {
        return absoluteUrl(toolOg);
      }
      return toolShareImage();
    }
    var og = metaContent('meta[property="og:image"]');
    var chosen = absoluteUrl(og || featuredSrc);
    if (isWeakShareImage(chosen)) {
      chosen = absoluteUrl(featuredSrc);
    }
    if (/\.webp($|\?)/i.test(chosen)) {
      chosen = chosen.replace(/\.webp($|\?)/i, '.jpg$1');
    }
    return chosen;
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

  function syncShareImage() {
    var image = shareImageUrl();
    if (!image || isWeakShareImage(image)) return;
    setMeta('meta[property="og:image"]', 'property', 'og:image', image);
    setMeta('meta[property="og:image:secure_url"]', 'property', 'og:image:secure_url', image);
    setMeta('meta[name="twitter:image"]', 'name', 'twitter:image', image);
    var imageType = /\.png($|\?)/i.test(image) ? 'image/png' : (/\.webp($|\?)/i.test(image) ? 'image/webp' : 'image/jpeg');
    setMeta('meta[property="og:image:type"]', 'property', 'og:image:type', imageType);
    var featured = document.querySelector('img.featured-image');
    var featuredReady = isAutomationPage() && featured && !featured.hidden && featured.getAttribute('src');
    setMeta('meta[property="og:image:width"]', 'property', 'og:image:width', featuredReady ? String(featured.getAttribute('width') || '1200') : (isAutomationPage() ? '1200' : '1280'));
    setMeta('meta[property="og:image:height"]', 'property', 'og:image:height', featuredReady ? String(featured.getAttribute('height') || '630') : (isAutomationPage() ? '1200' : '853'));
    if (isAutomationPage()) {
      var toolName = pageTitle().split('—')[0].trim() || 'AI tool';
      setMeta('meta[property="og:image:alt"]', 'property', 'og:image:alt', featuredReady ? toolName : toolName + ' logo');
    }
  }

  function pageTitle() {
    return metaContent('meta[property="og:title"]')
      || metaContent('meta[name="twitter:title"]')
      || (document.title || '').replace(/\s*\|\s*WordsThatSells.*$/i, '').trim()
      || 'WordsThatSells';
  }

  function pageDescription() {
    return metaContent('meta[property="og:description"]')
      || metaContent('meta[name="description"]')
      || '';
  }

  function shareText(url) {
    var title = pageTitle();
    var desc = pageDescription();
    var link = url || canonicalUrl();
    var parts = [title];
    if (desc && desc !== title) parts.push(desc);
    var text = parts.join('\n\n');
    if (text.indexOf(link) === -1) text += '\n\n' + link;
    return text;
  }

  function trackedUrl(platform) {
    try {
      var parsed = new URL(canonicalUrl());
      parsed.searchParams.set('utm_source', platform);
      parsed.searchParams.set('utm_medium', 'share');
      parsed.searchParams.set('utm_campaign', contentType() + '_share');
      return parsed.toString();
    } catch (e) {
      return canonicalUrl();
    }
  }

  function shareHref(platform) {
    var rawUrl = trackedUrl(platform);
    var url = encodeURIComponent(rawUrl);
    var text = encodeURIComponent(shareText(rawUrl));
    if (platform === 'facebook') {
      return 'https://www.facebook.com/sharer/sharer.php?u=' + url + '&quote=' + text;
    }
    if (platform === 'x') return 'https://twitter.com/intent/tweet?url=' + url + '&text=' + text;
    if (platform === 'linkedin') return 'https://www.linkedin.com/sharing/share-offsite/?url=' + url;
    if (platform === 'whatsapp') return 'https://api.whatsapp.com/send?text=' + text;
    if (platform === 'telegram') return 'https://t.me/share/url?url=' + url + '&text=' + text;
    return rawUrl;
  }

  function trackShare(platform) {
    var payload = {
      method: platform,
      content_type: contentType(),
      item_id: canonicalUrl(),
      page_path: pathName()
    };
    if (typeof gtag === 'function') gtag('event', 'share', payload);
  }

  function ensureStyles() {
    if (document.querySelector('link[href^="/css/share-dock.css"]')) return;
    var link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = '/css/share-dock.css?v=20261225share6';
    document.head.appendChild(link);
  }

  function ensureIcons() {
    if (document.querySelector('link[href*="font-awesome/6.5.1"]')) return;
    var link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css';
    document.head.appendChild(link);
  }

  function showToast(message) {
    var toast = document.querySelector('.share-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.className = 'share-toast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.add('is-visible');
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(function () {
      toast.classList.remove('is-visible');
    }, 1800);
  }

  function copyText(value) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(value);
    }
    return new Promise(function (resolve, reject) {
      var input = document.createElement('textarea');
      input.value = value;
      input.setAttribute('readonly', '');
      input.style.position = 'fixed';
      input.style.left = '-9999px';
      document.body.appendChild(input);
      input.select();
      try {
        if (document.execCommand('copy')) resolve();
        else reject(new Error('copy failed'));
      } catch (err) {
        reject(err);
      }
      document.body.removeChild(input);
    });
  }

  function markCopied(button) {
    var icon = button.querySelector('i');
    if (icon) icon.className = 'fas fa-check';
    button.setAttribute('aria-label', 'Link copied');
    showToast('Link copied');
    setTimeout(function () {
      if (icon) icon.className = 'fas fa-link';
      button.setAttribute('aria-label', 'Copy link');
    }, 1600);
  }

  function replaceButton(button) {
    if (!button || !button.parentNode) return button;
    var clone = button.cloneNode(true);
    button.parentNode.replaceChild(clone, button);
    return clone;
  }

  function bindCopy(button) {
    if (!button) return;
    button.addEventListener('click', function (event) {
      event.preventDefault();
      var url = trackedUrl('copy');
      copyText(url).then(function () {
        markCopied(button);
        trackShare('copy');
      }).catch(function () {
        window.prompt('Copy this link:', url);
      });
    });
  }

  function bindNative(button) {
    if (!button) return;
    button.style.display = '';
    button.addEventListener('click', function (event) {
      event.preventDefault();
      var url = trackedUrl('native');
      var title = pageTitle();
      var text = shareText(url);
      if (navigator.share) {
        var payload = { title: title, text: text, url: url };
        var image = shareImageUrl();
        var shareNow = function (data) {
          navigator.share(data).then(function () {
            trackShare('native');
          }).catch(function () {});
        };
        if (image && navigator.canShare) {
          fetch(image).then(function (res) { return res.blob(); }).then(function (blob) {
            var file = new File([blob], 'wordsthatsells-share.jpg', { type: blob.type || 'image/jpeg' });
            if (navigator.canShare({ files: [file] })) payload.files = [file];
            shareNow(payload);
          }).catch(function () { shareNow(payload); });
          return;
        }
        shareNow(payload);
        return;
      }
      copyText(url).then(function () {
        markCopied(button);
        trackShare('native');
      }).catch(function () {
        window.prompt('Copy this link:', url);
      });
    });
  }

  function makeIcon(className) {
    var icon = document.createElement('i');
    icon.className = className;
    icon.setAttribute('aria-hidden', 'true');
    return icon;
  }

  function makeLink(platform) {
    var link = document.createElement('a');
    link.className = 'share-btn ' + platform.className;
    link.href = shareHref(platform.id);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.setAttribute('aria-label', platform.label);
    link.title = platform.title;
    link.appendChild(makeIcon(platform.icon));
    var span = document.createElement('span');
    span.textContent = platform.title;
    link.appendChild(span);
    link.addEventListener('click', function () {
      trackShare(platform.id);
    });
    return link;
  }

  function makeButton(className, id, label, title, iconClass) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'share-btn ' + className;
    button.id = id;
    button.setAttribute('aria-label', label);
    button.title = title;
    button.appendChild(makeIcon(iconClass));
    var span = document.createElement('span');
    span.textContent = title;
    button.appendChild(span);
    return button;
  }

  function buildDock() {
    var nav = document.createElement('nav');
    nav.className = 'share-dock';
    nav.setAttribute('aria-label', 'Share this article');
    var label = document.createElement('span');
    label.className = 'share-label';
    label.textContent = 'Share';
    nav.appendChild(label);
    PLATFORMS.forEach(function (platform) {
      nav.appendChild(makeLink(platform));
    });
    nav.appendChild(makeButton('copy', 'copy-link-btn', 'Copy link', 'Copy link', 'fas fa-link'));
    nav.appendChild(makeButton('native', 'native-share-btn', 'More share options', 'More', 'fas fa-share-alt'));
    return nav;
  }

  function refreshDock(dock) {
    PLATFORMS.forEach(function (platform) {
      var link = dock.querySelector('a.share-btn.' + platform.className + ', a.share-btn[aria-label="' + platform.label + '"]');
      if (!link) {
        link = dock.querySelector('a.share-btn[href*="' + platform.id + '"], a.share-btn[title="' + platform.title + '"]');
      }
      if (!link && platform.id === 'facebook') link = dock.querySelector('a.share-btn.fb');
      if (!link && platform.id === 'x') link = dock.querySelector('a.share-btn.x');
      if (!link && platform.id === 'linkedin') link = dock.querySelector('a.share-btn.li');
      if (!link && platform.id === 'whatsapp') link = dock.querySelector('a.share-btn.wa');
      if (!link && platform.id === 'telegram') link = dock.querySelector('a.share-btn.tg');
      if (!link) {
        var copyBtn = dock.querySelector('.share-btn.copy, #copy-link-btn');
        dock.insertBefore(makeLink(platform), copyBtn || null);
        return;
      }
      link.href = shareHref(platform.id);
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.addEventListener('click', function () {
        trackShare(platform.id);
      });
    });

    var copyBtn = replaceButton(dock.querySelector('#copy-link-btn, .share-btn.copy'));
    var nativeBtn = replaceButton(dock.querySelector('#native-share-btn, .share-btn.native'));
    bindCopy(copyBtn);
    bindNative(nativeBtn);
  }

  function init() {
    if (!isGlossaryArticle() && !isArticlePage() && !isAutomationPage() && !isAutomationIndex()) return;
    ensureStyles();
    ensureIcons();
    syncShareImage();

    document.querySelectorAll('.share-buttons').forEach(function (row) {
      row.parentNode.removeChild(row);
    });

    var dock = document.querySelector('nav.share-dock');
    if (!dock) {
      dock = buildDock();
      document.body.appendChild(dock);
    }
    refreshDock(dock);
  }

  window.wtsRefreshShareDock = init;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
