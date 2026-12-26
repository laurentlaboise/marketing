/**
 * Sitewide journey events for the existing Google tag.
 * Records clicks, destinations, and time on page so Analytics can build
 * glossary and article audiences. Consent Mode still decides whether
 * analytics cookies are stored.
 */
(function () {
  'use strict';

  if (window.wtsJourneyTracker) return;
  window.wtsJourneyTracker = true;

  var startedAt = Date.now();
  var glossaryCache = null;
  var panel = null;
  var overlay = null;
  var panelOpenedAt = 0;
  var panelTerm = '';

  function track(name, params) {
    var payload = params || {};
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push(Object.assign({ event: name }, payload));
    if (typeof gtag === 'function') gtag('event', name, payload);
  }

  function trackViaManager(name, params) {
    var payload = params || {};
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push(Object.assign({ event: name }, payload));
  }

  function labelOf(el) {
    return String(
      (el.textContent || '').trim() ||
      (el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('data-plan') || el.getAttribute('name'))) ||
      el.value ||
      ''
    ).replace(/\s+/g, ' ').trim().slice(0, 100);
  }

  function contactKind(href) {
    var value = String(href || '').toLowerCase();
    if (value.indexOf('mailto:') === 0) return 'email';
    if (value.indexOf('tel:') === 0) return 'phone';
    if (value.indexOf('wa.me/') !== -1 || value.indexOf('whatsapp.com') !== -1) return 'whatsapp';
    if (value.indexOf('facebook.com') !== -1) return 'facebook';
    if (value.indexOf('instagram.com') !== -1) return 'instagram';
    if (value.indexOf('linkedin.com') !== -1) return 'linkedin';
    if (value.indexOf('x.com/') !== -1 || value.indexOf('twitter.com') !== -1) return 'x';
    if (value.indexOf('youtube.com') !== -1) return 'youtube';
    return '';
  }

  function pathLang() {
    var path = location.pathname || '';
    if (path.indexOf('/th/') === 0) return 'th';
    if (path.indexOf('/fr/') === 0) return 'fr';
    return 'en';
  }

  function glossaryArticlePath(slug) {
    return '/' + pathLang() + '/resources/glossary/' + slug + '.html';
  }

  function isGlossaryIndexPage() {
    return /\/resources\/glossary\/?$/i.test(location.pathname || '')
      || /\/resources\/glossary\/index\.html$/i.test(location.pathname || '');
  }

  function glossaryTermPath(href) {
    var path = href || '';
    try { path = new URL(href, location.origin).pathname; } catch (e) {}
    return /\/resources\/glossary\/[^/]+\.html$/i.test(path) ? path : '';
  }

  function escapeHtml(value) {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function plainText(value) {
    var raw = String(value || '');
    if (!raw) return '';
    if (raw.indexOf('<') === -1) return raw.replace(/\s+/g, ' ').trim();
    var parsed = new DOMParser().parseFromString('<div>' + raw + '</div>', 'text/html');
    return String((parsed.body && parsed.body.textContent) || '').replace(/\s+/g, ' ').trim();
  }

  function safeHref(href) {
    var next = String(href || '').trim();
    if (!next) return '';
    if (next.charAt(0) === '/' && next.charAt(1) !== '/') return next;
    try {
      var parsed = new URL(next, 'https://wordsthatsells.com');
      if (parsed.hostname === 'wordsthatsells.com' || parsed.hostname === 'www.wordsthatsells.com'
          || parsed.hostname === 'wordsthatsells.website' || parsed.hostname === 'www.wordsthatsells.website') {
        return parsed.pathname + parsed.search + parsed.hash;
      }
    } catch (e) {}
    return '';
  }

  function safeHtml(value) {
    var raw = String(value || '');
    if (!raw) return '';
    var doc = new DOMParser().parseFromString('<div>' + raw + '</div>', 'text/html');
    var root = doc.body && doc.body.firstChild;
    if (!root) return escapeHtml(plainText(raw));
    var out = '';
    Array.prototype.forEach.call(root.childNodes, function walk(node) {
      if (node.nodeType === 3) {
        out += escapeHtml(node.textContent || '');
        return;
      }
      if (node.nodeType !== 1) return;
      if (node.tagName === 'A') {
        var href = safeHref(node.getAttribute('href') || '');
        var label = plainText(node.textContent || '');
        var type = String(node.getAttribute('data-type') || '').replace(/[^a-z0-9_-]/gi, '');
        if (href && label) {
          out += '<a href="' + escapeHtml(href) + '" class="auto-linked' + (type ? ' auto-linked-' + type : '') + '"'
            + (type ? ' data-type="' + escapeHtml(type) + '"' : '') + '>' + escapeHtml(label) + '</a>';
        } else {
          out += escapeHtml(label);
        }
        return;
      }
      Array.prototype.forEach.call(node.childNodes, walk);
    });
    return out;
  }

  function sendDwell() {
    track('page_dwell', {
      page_path: location.pathname,
      engagement_time_msec: Date.now() - startedAt
    });
    if (panelTerm && panelOpenedAt) {
      track('glossary_panel_dwell', {
        term: panelTerm,
        engagement_time_msec: Date.now() - panelOpenedAt
      });
    }
  }

  document.addEventListener('click', function (e) {
    if (!e.target || !e.target.closest) return;
    var button = e.target.closest('button, [role="button"], input[type="submit"], input[type="button"]');
    var link = e.target.closest('a[href]');
    if (button) {
      var buttonText = labelOf(button);
      trackViaManager('button_click', {
        button_text: buttonText,
        button_id: button.id || '',
        button_class: String(button.className || '').slice(0, 80),
        page_path: location.pathname
      });
      if (/get started|see plans|talk to us|contact|consult|apply|portal|pricing|book/i.test(buttonText)) {
        trackViaManager('cta_click', {
          cta_text: buttonText,
          page_path: location.pathname
        });
      }
    }
    if (!link) return;
    var href = link.getAttribute('href') || '';
    var text = (link.textContent || '').trim().slice(0, 100);
    var contact = contactKind(href);
    if (contact) {
      trackViaManager('contact_click', {
        contact_method: contact,
        link_url: href,
        link_text: text,
        page_path: location.pathname
      });
    }
    if (link.classList.contains('wts-read-full')) {
      track('glossary_read_full_article', {
        term: panelTerm || '',
        link_url: href
      });
      return;
    }
    if (link.closest('.lang-switcher, nav[aria-label="Language"]') || link.hasAttribute('hreflang')) {
      track('journey_click', {
        link_url: href,
        link_text: text,
        page_path: location.pathname
      });
      return;
    }
    if (glossaryTermPath(href) && !isGlossaryIndexPage()) {
      e.preventDefault();
      openGlossaryPanel(href, text);
      return;
    }
    track('journey_click', {
      link_url: href,
      link_text: text,
      page_path: location.pathname
    });
    if (/get started|see plans|talk to us|contact|consult|apply|portal|pricing|book/i.test(text)) {
      trackViaManager('cta_click', {
        cta_text: text,
        link_url: href,
        page_path: location.pathname
      });
    }
  }, true);

  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (!form || !form.tagName || form.tagName.toLowerCase() !== 'form') return;
    trackViaManager('form_submit_click', {
      form_id: form.id || '',
      form_action: form.getAttribute('action') || '',
      page_path: location.pathname
    });
  }, true);

  window.addEventListener('pagehide', sendDwell);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') sendDwell();
  });

  function ensurePanel() {
    if (panel) return;
    overlay = document.createElement('div');
    overlay.id = 'wts-glossary-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.35);z-index:1200;display:none;';
    panel = document.createElement('aside');
    panel.id = 'wts-glossary-panel';
    panel.setAttribute('role', 'dialog');
    panel.style.cssText = 'position:fixed;top:0;right:0;width:min(440px,100vw);height:100%;background:#fff;z-index:1201;box-shadow:-8px 0 24px rgba(15,23,42,.18);transform:translateX(100%);transition:transform .2s ease;overflow:auto;padding:20px;';
    document.body.appendChild(overlay);
    document.body.appendChild(panel);
    overlay.addEventListener('click', closeGlossaryPanel);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeGlossaryPanel();
    });
  }

  function closeGlossaryPanel() {
    if (!panel) return;
    if (panelTerm && panelOpenedAt) {
      track('glossary_panel_dwell', {
        term: panelTerm,
        engagement_time_msec: Date.now() - panelOpenedAt
      });
    }
    panelTerm = '';
    panelOpenedAt = 0;
    panel.style.transform = 'translateX(100%)';
    overlay.style.display = 'none';
  }

  function loadGlossary() {
    if (glossaryCache) return Promise.resolve(glossaryCache);
    return fetch('https://admin.wordsthatsells.com/api/public/glossary')
      .then(function (res) { return res.json(); })
      .then(function (rows) {
        glossaryCache = Array.isArray(rows) ? rows : [];
        return glossaryCache;
      });
  }

  function findTerm(href, rows) {
    var path = glossaryTermPath(href) || href;
    var slug = path.split('/').pop().replace(/\.html$/i, '');
    return rows.find(function (row) {
      return row.slug === slug || String(row.article_link || '').indexOf('/' + slug + '.html') !== -1;
    }) || null;
  }

  function openGlossaryPanel(href, linkText) {
    ensurePanel();
    loadGlossary().then(function (rows) {
      var term = findTerm(href, rows);
      if (!term) {
        location.href = href;
        return;
      }
      if (panelTerm && panelOpenedAt) {
        track('glossary_panel_dwell', {
          term: panelTerm,
          engagement_time_msec: Date.now() - panelOpenedAt
        });
      }
      panelTerm = term.term;
      panelOpenedAt = Date.now();
      track('glossary_term_open', {
        term: term.term,
        slug: term.slug || '',
        source: 'article_link'
      });
      track('glossary_link_click', {
        link_text: linkText || '',
        link_url: href,
        page_path: location.pathname
      });
      var article = glossaryArticlePath(term.slug || '');
      panel.innerHTML = '';
      var close = document.createElement('button');
      close.type = 'button';
      close.textContent = 'Close';
      close.style.cssText = 'float:right;border:0;background:transparent;font-size:16px;cursor:pointer;';
      close.addEventListener('click', closeGlossaryPanel);
      var title = document.createElement('h2');
      title.textContent = term.term;
      title.style.cssText = 'margin:0 0 12px;font-size:22px;';
      var def = document.createElement('p');
      def.innerHTML = safeHtml(term.definition || term.definition_text || '');
      def.style.cssText = 'line-height:1.55;';
      var more = document.createElement('a');
      more.href = article;
      more.className = 'wts-read-full';
      more.textContent = 'Read Full Article';
      more.style.cssText = 'display:inline-block;margin-top:12px;color:#d62b83;font-weight:600;';
      panel.appendChild(close);
      panel.appendChild(title);
      panel.appendChild(def);
      var exampleHtml = term.example || term.example_text || '';
      if (plainText(exampleHtml)) {
        var exTitle = document.createElement('h3');
        exTitle.textContent = 'Example';
        var ex = document.createElement('p');
        ex.innerHTML = safeHtml(exampleHtml);
        ex.style.cssText = 'line-height:1.55;';
        panel.appendChild(exTitle);
        panel.appendChild(ex);
      }
      panel.appendChild(more);
      Array.prototype.forEach.call(panel.querySelectorAll('a.auto-linked'), function (anchor) {
        anchor.style.color = '#d62b83';
      });
      overlay.style.display = 'block';
      panel.style.transform = 'translateX(0)';
    }).catch(function () {
      location.href = href;
    });
  }
})();
