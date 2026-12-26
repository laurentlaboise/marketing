#!/usr/bin/env node
/**
 * Install the wordsthatsells.com Tag Manager container on public HTML.
 * Consent defaults stay above the container snippet. Safe to re-run.
 *
 * Usage:
 *   node scripts/inject-gtm.js --base .
 *   node scripts/inject-gtm.js --base . --dry-run
 */

'use strict';

const fs = require('fs');
const path = require('path');

const CONTAINER_ID = 'GTM-MHF9BQ5D';
const HEAD_START = '<!-- wts-gtm:head:start -->';
const HEAD_END = '<!-- wts-gtm:head:end -->';
const BODY_START = '<!-- wts-gtm:body:start -->';
const BODY_END = '<!-- wts-gtm:body:end -->';

const argv = process.argv.slice(2);
const DRY_RUN = argv.includes('--dry-run');
let ROOT = path.resolve(__dirname, '..');
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--base' && argv[i + 1]) ROOT = path.resolve(argv[i + 1]);
}

const HEAD_SNIPPET = [
  HEAD_START,
  '<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({\'gtm.start\':',
  'new Date().getTime(),event:\'gtm.js\'});var f=d.getElementsByTagName(s)[0],',
  'j=d.createElement(s),dl=l!=\'dataLayer\'?\'&l=\'+l:\'\';j.async=true;j.src=',
  '\'https://www.googletagmanager.com/gtm.js?id=\'+i+dl;f.parentNode.insertBefore(j,f);',
  '})(window,document,\'script\',\'dataLayer\',\'' + CONTAINER_ID + '\');</script>',
  HEAD_END,
].join('\n');

const BODY_SNIPPET = [
  BODY_START,
  '<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=' + CONTAINER_ID + '"',
  'height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>',
  BODY_END,
].join('\n');

function walkHtml(dir) {
  if (!fs.existsSync(dir)) return [];
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['node_modules', 'wts-admin', 'js', 'dist', '.git'].includes(entry.name)) continue;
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

function upgradeHtml(html) {
  if (!/<head[\s>]/i.test(html) || !/<\/head>/i.test(html)) {
    return { html, changed: false, reason: 'not-a-page' };
  }
  let out = html;
  let changed = false;

  if (!out.includes(CONTAINER_ID)) {
    const consentEnd = out.indexOf('<!-- wts-consent:end -->');
    if (consentEnd >= 0) {
      const insertAt = consentEnd + '<!-- wts-consent:end -->'.length;
      out = out.slice(0, insertAt) + '\n' + HEAD_SNIPPET + out.slice(insertAt);
    } else {
      const headOpen = out.search(/<head[^>]*>/i);
      const insertAt = out.indexOf('>', headOpen) + 1;
      out = out.slice(0, insertAt) + '\n' + HEAD_SNIPPET + out.slice(insertAt);
    }
    changed = true;
  }

  if (!out.includes(BODY_START) && /<body[^>]*>/i.test(out)) {
    out = out.replace(/<body[^>]*>/i, (match) => match + '\n' + BODY_SNIPPET);
    changed = true;
  }

  return { html: out, changed, reason: changed ? 'injected' : 'already-current' };
}

function main() {
  const files = walkHtml(ROOT);
  const counts = { injected: 0, unchanged: 0, skipped: 0 };
  for (const abs of files) {
    if (isVerificationFile(abs)) {
      counts.skipped += 1;
      continue;
    }
    const html = fs.readFileSync(abs, 'utf8');
    const result = upgradeHtml(html);
    if (result.changed) {
      counts.injected += 1;
      if (!DRY_RUN) fs.writeFileSync(abs, result.html);
    } else if (result.reason === 'already-current') {
      counts.unchanged += 1;
    } else {
      counts.skipped += 1;
    }
  }
  console.log('[inject-gtm]', DRY_RUN ? 'dry-run' : 'write', ROOT);
  console.log('  injected:', counts.injected);
  console.log('  already current:', counts.unchanged);
  console.log('  skipped:', counts.skipped);
}

if (require.main === module) main();

module.exports = { CONTAINER_ID, upgradeHtml, HEAD_SNIPPET, BODY_SNIPPET };
