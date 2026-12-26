#!/usr/bin/env node
/**
 * Give every AI tool page a featured-image shell that hydrates from the
 * public API / Image Library. Removes one-off hardcoded NotebookLM art.
 */
const fs = require('fs');
const path = require('path');
const { applyFeaturedImageToHtml } = require('../wts-admin/src/lib/ai-tool-featured');

const ROOT = path.resolve(__dirname, '..');
const LANGS = ['en', 'fr', 'th'];

function toolNameFromHtml(html, slug) {
  const h1 = html.match(/<h1>([^<]+)<\/h1>/i);
  return (h1 && h1[1].trim()) || slug;
}

let updated = 0;
for (const lang of LANGS) {
  const dir = path.join(ROOT, lang, 'resources', 'ai-tools');
  if (!fs.existsSync(dir)) continue;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const file = path.join(dir, ent.name, 'index.html');
    if (!fs.existsSync(file)) continue;
    const html = fs.readFileSync(file, 'utf8');
    const next = applyFeaturedImageToHtml(html, {
      url: '',
      alt: toolNameFromHtml(html, ent.name),
    });
    if (next !== html) {
      fs.writeFileSync(file, next);
      updated += 1;
    }
  }
}

console.log(`[patch-ai-tool-featured-shell] updated ${updated} pages`);
