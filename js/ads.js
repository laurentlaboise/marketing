/**
 * WordsThatSells — AdSense unit initialiser.
 *
 * Injected once per monetized page by scripts/inject-adsense.js.
 * Responsibilities:
 *   - Hide any unit whose data-ad-slot is still a REPLACE_ME_* placeholder
 *     (slots not yet created in the AdSense dashboard) so no broken grey
 *     boxes render in production.
 *   - Request every visible configured unit in document order.
 *
 * adsbygoogle.push({}) fills the next unprocessed <ins class="adsbygoogle">
 * in DOM order. It does not target the container that triggered the call.
 * A display:none sidebar never becomes visible, so leaving its <ins> in the
 * document lets a later push get consumed by the hidden unit. Hidden units
 * therefore drop their <ins> and are not requested. Visible units are
 * requested up front, in DOM order, so each placed slot gets its own request.
 *
 * No document.write, no inline script, CSP-safe. The adsbygoogle loader is
 * loaded async from <head>; pushes below just queue until it arrives.
 */
(function () {
  'use strict';

  function initUnit(container) {
    if (container.getAttribute('data-wts-init') === '1') return;
    container.setAttribute('data-wts-init', '1');
    try {
      (window.adsbygoogle = window.adsbygoogle || []).push({});
    } catch (e) {
      /* an ad-blocker removing the loader must never break the page */
    }
  }

  function hideUnit(container) {
    var ins = container.querySelector('ins.adsbygoogle');
    if (ins && ins.parentNode) ins.parentNode.removeChild(ins);
    container.style.display = 'none';
    container.setAttribute('data-wts-init', '1');
  }

  function init() {
    var containers = document.querySelectorAll('.ad-container');
    if (!containers.length) return;

    for (var i = 0; i < containers.length; i++) {
      var c = containers[i];
      var ins = c.querySelector('ins.adsbygoogle');
      var slot = ins ? ins.getAttribute('data-ad-slot') || '' : '';
      if (!ins || slot.indexOf('REPLACE_ME') === 0) {
        hideUnit(c); // unit not configured yet — render nothing
        continue;
      }
      if (window.getComputedStyle(c).display === 'none') {
        hideUnit(c); // hidden sidebar on small screens must not take a later push
        continue;
      }
      initUnit(c);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
