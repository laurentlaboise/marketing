/**
 * Sitewide Consent Mode v2 banner for WordsThatSells.
 * Defaults are denied in the Google tag snippet; this file restores a saved
 * choice or asks the visitor, then updates Google Analytics and AdSense.
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'wts_consent_v2';
  var COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

  function lang() {
    var htmlLang = (document.documentElement.getAttribute('lang') || 'en').toLowerCase();
    if (htmlLang.indexOf('fr') === 0) return 'fr';
    if (htmlLang.indexOf('th') === 0) return 'th';
    return 'en';
  }

  var COPY = {
    en: {
      title: 'Cookies and measurement',
      body: 'We use essential cookies to run the site. Analytics and advertising cookies stay off until you choose. This helps Google measure visits accurately and show relevant ads.',
      accept: 'Accept all',
      reject: 'Reject non-essential',
      manage: 'Cookie settings',
      save: 'Save choices',
      analytics: 'Analytics',
      marketing: 'Advertising',
      policy: 'Cookie policy'
    },
    fr: {
      title: 'Cookies et mesure',
      body: 'Nous utilisons des cookies essentiels pour faire fonctionner le site. Les cookies d’analyse et de publicité restent désactivés jusqu’à votre choix.',
      accept: 'Tout accepter',
      reject: 'Refuser le non essentiel',
      manage: 'Paramètres des cookies',
      save: 'Enregistrer',
      analytics: 'Analyse',
      marketing: 'Publicité',
      policy: 'Politique cookies'
    },
    th: {
      title: 'คุกกี้และการวัดผล',
      body: 'เราใช้คุกกี้ที่จำเป็นต่อการทำงานของเว็บไซต์ คุกกี้วิเคราะห์และโฆษณาจะปิดไว้จนกว่าคุณจะเลือก',
      accept: 'ยอมรับทั้งหมด',
      reject: 'ปฏิเสธที่ไม่จำเป็น',
      manage: 'ตั้งค่าคุกกี้',
      save: 'บันทึก',
      analytics: 'การวิเคราะห์',
      marketing: 'โฆษณา',
      policy: 'นโยบายคุกกี้'
    }
  };

  function policyHref() {
    var code = lang();
    return '/' + code + '/company/legal/cookie-policy.html';
  }

  function readChoice() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) return JSON.parse(raw);
    } catch (err) {}
    var match = document.cookie.match(/(?:^|; )wts_consent_v2=([^;]*)/);
    if (!match) return null;
    try {
      return JSON.parse(decodeURIComponent(match[1]));
    } catch (err) {
      return null;
    }
  }

  function writeChoice(choice) {
    var payload = JSON.stringify(choice);
    try { localStorage.setItem(STORAGE_KEY, payload); } catch (err) {}
    document.cookie = 'wts_consent_v2=' + encodeURIComponent(payload) +
      '; path=/; max-age=' + COOKIE_MAX_AGE + '; SameSite=Lax';
  }

  function applyConsent(choice) {
    if (typeof window.gtag !== 'function') return;
    var analytics = choice.analytics ? 'granted' : 'denied';
    var marketing = choice.marketing ? 'granted' : 'denied';
    window.gtag('consent', 'update', {
      analytics_storage: analytics,
      ad_storage: marketing,
      ad_user_data: marketing,
      ad_personalization: marketing
    });
    window.gtag('set', 'ads_data_redaction', !choice.marketing);
  }

  function ensureStyles() {
    if (document.getElementById('wts-consent-style')) return;
    var style = document.createElement('style');
    style.id = 'wts-consent-style';
    style.textContent = [
      '#wts-consent{position:fixed;z-index:2147483000;left:1rem;right:1rem;bottom:1rem;',
      'max-width:42rem;margin:0 auto;background:#111827;color:#f9fafb;border-radius:12px;',
      'box-shadow:0 12px 40px rgba(0,0,0,.28);padding:1rem 1.1rem;font:14px/1.45 Poppins,system-ui,sans-serif}',
      '#wts-consent h2{margin:0 0 .4rem;font-size:1rem}',
      '#wts-consent p{margin:0 0 .8rem;color:#e5e7eb}',
      '#wts-consent .wts-consent-actions{display:flex;flex-wrap:wrap;gap:.5rem}',
      '#wts-consent button{border:0;border-radius:8px;padding:.55rem .8rem;cursor:pointer;font:inherit}',
      '#wts-consent .wts-accept{background:#2563eb;color:#fff}',
      '#wts-consent .wts-reject,#wts-consent .wts-manage,#wts-consent .wts-save{background:#374151;color:#fff}',
      '#wts-consent label{display:flex;gap:.45rem;align-items:center;margin:.35rem 0}',
      '#wts-consent a{color:#93c5fd}',
      '#wts-consent-reopen{position:fixed;z-index:2147482999;left:1rem;bottom:1rem;',
      'background:#111827;color:#f9fafb;border:0;border-radius:999px;padding:.45rem .75rem;',
      'font:12px/1.2 Poppins,system-ui,sans-serif;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.2)}'
    ].join('');
    document.head.appendChild(style);
  }

  function removeBanner() {
    var existing = document.getElementById('wts-consent');
    if (existing) existing.remove();
  }

  function showReopen() {
    if (document.getElementById('wts-consent-reopen')) return;
    var btn = document.createElement('button');
    btn.id = 'wts-consent-reopen';
    btn.type = 'button';
    btn.textContent = COPY[lang()].manage;
    btn.addEventListener('click', function () {
      btn.remove();
      renderBanner(true);
    });
    document.body.appendChild(btn);
  }

  function renderBanner(forceManage) {
    ensureStyles();
    removeBanner();
    var t = COPY[lang()];
    var saved = readChoice() || { analytics: false, marketing: false };
    var box = document.createElement('div');
    box.id = 'wts-consent';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-live', 'polite');
    box.setAttribute('aria-label', t.title);
    box.innerHTML =
      '<h2>' + t.title + '</h2>' +
      '<p>' + t.body + ' <a href="' + policyHref() + '">' + t.policy + '</a></p>' +
      (forceManage
        ? '<label><input type="checkbox" id="wts-consent-analytics"' + (saved.analytics ? ' checked' : '') + '> ' + t.analytics + '</label>' +
          '<label><input type="checkbox" id="wts-consent-marketing"' + (saved.marketing ? ' checked' : '') + '> ' + t.marketing + '</label>'
        : '') +
      '<div class="wts-consent-actions">' +
      '<button type="button" class="wts-accept">' + t.accept + '</button>' +
      '<button type="button" class="wts-reject">' + t.reject + '</button>' +
      (forceManage
        ? '<button type="button" class="wts-save">' + t.save + '</button>'
        : '<button type="button" class="wts-manage">' + t.manage + '</button>') +
      '</div>';
    document.body.appendChild(box);

    function finish(choice) {
      writeChoice(choice);
      applyConsent(choice);
      removeBanner();
      showReopen();
    }

    box.querySelector('.wts-accept').addEventListener('click', function () {
      finish({ analytics: true, marketing: true, ts: Date.now() });
    });
    box.querySelector('.wts-reject').addEventListener('click', function () {
      finish({ analytics: false, marketing: false, ts: Date.now() });
    });
    var manage = box.querySelector('.wts-manage');
    if (manage) {
      manage.addEventListener('click', function () { renderBanner(true); });
    }
    var save = box.querySelector('.wts-save');
    if (save) {
      save.addEventListener('click', function () {
        finish({
          analytics: !!box.querySelector('#wts-consent-analytics').checked,
          marketing: !!box.querySelector('#wts-consent-marketing').checked,
          ts: Date.now()
        });
      });
    }
  }

  function boot() {
    var saved = readChoice();
    if (saved) {
      applyConsent(saved);
      showReopen();
      return;
    }
    renderBanner(false);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
