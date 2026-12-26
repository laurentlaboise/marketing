#!/usr/bin/env node
/**
 * Backfill Open Graph and Twitter tags on indexable public pages.
 * Uses the page title, description, canonical URL, and the site share image.
 *
 * Usage:
 *   node scripts/inject-social-tags.js --base .
 *   node scripts/inject-social-tags.js --base . --dry-run
 */

'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_IMAGE = 'https://wordsthatsells.com/images/AIDigitalMarketingthailandlaossoutheastasia-1280.jpg';
const SKIP_NAME = /(backup|dynamic|upload|workboard|dashboards_|404\.html$)/i;

const argv = process.argv.slice(2);
const DRY_RUN = argv.includes('--dry-run');
let ROOT = path.resolve(__dirname, '..');
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--base' && argv[i + 1]) ROOT = path.resolve(argv[i + 1]);
}

function walkHtml(dir) {
  if (!fs.existsSync(dir)) return [];
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['node_modules', 'wts-admin', 'js', 'dist', '.git', 'forms', 'cdn'].includes(entry.name)) continue;
      files.push(...walkHtml(full));
    } else if (entry.name.endsWith('.html')) {
      files.push(full);
    }
  }
  return files;
}

function attr(html, pattern) {
  const match = html.match(pattern);
  return match ? match[1].trim() : '';
}

function escapeAttr(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;');
}

function pageUrl(abs, html) {
  const canonical = attr(html, /<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i)
    || attr(html, /<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["']/i);
  if (canonical) return canonical.replace('https://wordsthatsells.website', 'https://wordsthatsells.com');
  const rel = path.relative(ROOT, abs).replace(/\\/g, '/');
  if (rel === 'index.html') return 'https://wordsthatsells.com/';
  if (rel.endsWith('/index.html')) return 'https://wordsthatsells.com/' + rel.slice(0, -'index.html'.length);
  return 'https://wordsthatsells.com/' + rel;
}

function upgradeHtml(abs, html) {
  if (!/<head[\s>]/i.test(html) || !/<\/head>/i.test(html)) {
    return { html, changed: false, reason: 'not-a-page' };
  }
  if (/noindex/i.test(html) || /http-equiv=["']refresh["']/i.test(html)) {
    return { html, changed: false, reason: 'skipped' };
  }
  const title = attr(html, /<title>([^<]*)<\/title>/i);
  if (/^redirecting/i.test((title || '').trim()) || /window\.location\.replace\s*\(/i.test(html)) {
    return { html, changed: false, reason: 'skipped' };
  }
  if (SKIP_NAME.test(path.basename(abs)) || SKIP_NAME.test(abs)) {
    return { html, changed: false, reason: 'skipped' };
  }

  const description = attr(html, /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i)
    || attr(html, /<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i);
  if (!title) return { html, changed: false, reason: 'skipped' };

  const url = pageUrl(abs, html);
  const image = attr(html, /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) || DEFAULT_IMAGE;
  const tags = [];
  if (!/property=["']og:title["']/i.test(html)) tags.push(`<meta property="og:title" content="${escapeAttr(title)}">`);
  if (description && !/property=["']og:description["']/i.test(html)) tags.push(`<meta property="og:description" content="${escapeAttr(description)}">`);
  if (!/property=["']og:url["']/i.test(html)) tags.push(`<meta property="og:url" content="${escapeAttr(url)}">`);
  if (!/property=["']og:image["']/i.test(html)) tags.push(`<meta property="og:image" content="${escapeAttr(image)}">`);
  if (!/property=["']og:type["']/i.test(html)) tags.push('<meta property="og:type" content="website">');
  if (!/name=["']twitter:card["']/i.test(html)) tags.push('<meta name="twitter:card" content="summary_large_image">');
  if (!/name=["']twitter:title["']/i.test(html)) tags.push(`<meta name="twitter:title" content="${escapeAttr(title)}">`);
  if (description && !/name=["']twitter:description["']/i.test(html)) tags.push(`<meta name="twitter:description" content="${escapeAttr(description)}">`);
  if (!/name=["']twitter:image["']/i.test(html)) tags.push(`<meta name="twitter:image" content="${escapeAttr(image)}">`);
  if (!tags.length) return { html, changed: false, reason: 'already-current' };

  const block = '\n    ' + tags.join('\n    ') + '\n';
  return {
    html: html.replace(/<\/head>/i, block + '</head>'),
    changed: true,
    reason: 'injected',
  };
}

function main() {
  const files = walkHtml(ROOT);
  const counts = { injected: 0, unchanged: 0, skipped: 0 };
  for (const abs of files) {
    if (/^google[a-z0-9]+\.html$/i.test(path.basename(abs))) {
      counts.skipped += 1;
      continue;
    }
    const html = fs.readFileSync(abs, 'utf8');
    const result = upgradeHtml(abs, html);
    if (result.changed) {
      counts.injected += 1;
      if (!DRY_RUN) fs.writeFileSync(abs, result.html);
    } else if (result.reason === 'already-current') {
      counts.unchanged += 1;
    } else {
      counts.skipped += 1;
    }
  }
  console.log('[inject-social-tags]', DRY_RUN ? 'dry-run' : 'write', ROOT);
  console.log('  injected:', counts.injected);
  console.log('  already current:', counts.unchanged);
  console.log('  skipped:', counts.skipped);
}

if (require.main === module) main();

module.exports = { upgradeHtml };
