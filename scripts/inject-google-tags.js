#!/usr/bin/env node
/**
 * Build-time Google tag upgrade for the published site.
 *
 * Adds GA4 G-LMRKC1VBBB to public pages that are missing it, then applies
 * Consent Mode v2 defaults and the sitewide consent banner. Default target is
 * ./dist after webpack. Safe to re-run.
 *
 * Usage:
 *   node scripts/inject-google-tags.js
 *   node scripts/inject-google-tags.js --base <dir>
 *   node scripts/inject-google-tags.js --dry-run
 */

'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const DRY_RUN = argv.includes('--dry-run');
let ROOT = path.join(DEFAULT_ROOT, 'dist');
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--base' && argv[i + 1]) ROOT = path.resolve(argv[i + 1]);
}

const MARKER_START = '<!-- wts-consent:start -->';
const MARKER_END = '<!-- wts-consent:end -->';
const CONSENT_SCRIPT = '<script src="/js/google-consent.js" defer></script>';
const SNIPPET_PATH = path.join(DEFAULT_ROOT, 'partials', 'gtag.html');

const CONSENT_BLOCK = [
  MARKER_START,
  '<script>',
  '  window.dataLayer = window.dataLayer || [];',
  '  function gtag(){dataLayer.push(arguments);}',
  "  gtag('consent', 'default', {",
  "    ad_storage: 'denied',",
  "    ad_user_data: 'denied',",
  "    ad_personalization: 'denied',",
  "    analytics_storage: 'denied',",
  "    functionality_storage: 'granted',",
  "    security_storage: 'granted',",
  '    wait_for_update: 500',
  '  });',
  "  gtag('set', 'ads_data_redaction', true);",
  "  gtag('set', 'url_passthrough', true);",
  '</script>',
  MARKER_END,
].join('\n');

function officialSnippet() {
  return fs.readFileSync(SNIPPET_PATH, 'utf8').trim();
}

function walkHtml(dir) {
  if (!fs.existsSync(dir)) return [];
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'wts-admin' || entry.name === 'js') continue;
      files.push(...walkHtml(full));
    } else if (entry.name.endsWith('.html')) {
      files.push(full);
    }
  }
  return files;
}

function isVerificationFile(abs) {
  return /^google[a-z0-9]+\.html$/i.test(path.basename(abs));
}

function hasGoogleTag(html) {
  return /googletagmanager\.com\/gtag\/js\?id=G-LMRKC1VBBB/.test(html) ||
    /gtag\(\s*['"]config['"]\s*,\s*['"]G-LMRKC1VBBB['"]/.test(html);
}

function upgradeHtml(html) {
  if (!/<head[\s>]/i.test(html) || !/<\/head>/i.test(html)) {
    return { html, changed: false, reason: 'not-a-page' };
  }

  let out = html;
  let changed = false;
  let addedTag = false;

  if (!hasGoogleTag(out)) {
    out = out.replace(/<\/head>/i, officialSnippet() + '\n</head>');
    changed = true;
    addedTag = true;
  }

  if (!out.includes(MARKER_START)) {
    const headOpen = out.search(/<head[^>]*>/i);
    if (headOpen >= 0) {
      const insertAt = out.indexOf('>', headOpen) + 1;
      out = out.slice(0, insertAt) + '\n' + CONSENT_BLOCK + '\n' + out.slice(insertAt);
      changed = true;
    }
  }

  if (!out.includes('/js/google-consent.js')) {
    if (/<\/body>/i.test(out)) {
      out = out.replace(/<\/body>/i, CONSENT_SCRIPT + '\n</body>');
    } else if (/<\/html>/i.test(out)) {
      out = out.replace(/<\/html>/i, CONSENT_SCRIPT + '\n</html>');
    } else {
      out += '\n' + CONSENT_SCRIPT + '\n';
    }
    changed = true;
  }

  return {
    html: out,
    changed,
    reason: changed ? (addedTag ? 'added-tag' : 'upgraded') : 'already-current',
  };
}

function processFile(abs) {
  if (isVerificationFile(abs)) {
    return { html: '', changed: false, reason: 'verification-file' };
  }
  const html = fs.readFileSync(abs, 'utf8');
  const result = upgradeHtml(html);
  if (result.changed && !DRY_RUN) fs.writeFileSync(abs, result.html);
  return result;
}

function main() {
  if (!fs.existsSync(ROOT)) {
    console.error('[inject-google-tags] target not found:', ROOT);
    process.exitCode = 1;
    return;
  }

  const files = walkHtml(ROOT);
  const counts = { upgraded: 0, added: 0, unchanged: 0, skipped: 0 };

  for (const abs of files) {
    const result = processFile(abs);
    if (result.reason === 'added-tag') counts.added += 1;
    else if (result.changed) counts.upgraded += 1;
    else if (result.reason === 'already-current') counts.unchanged += 1;
    else counts.skipped += 1;
  }

  console.log('[inject-google-tags]', DRY_RUN ? 'dry-run' : 'write', ROOT);
  console.log('  added Google tag:', counts.added);
  console.log('  upgraded existing tag:', counts.upgraded);
  console.log('  already current:', counts.unchanged);
  console.log('  skipped:', counts.skipped);
}

if (require.main === module) main();

module.exports = {
  CONSENT_BLOCK,
  MARKER_START,
  upgradeHtml,
  hasGoogleTag,
  processFile,
};
