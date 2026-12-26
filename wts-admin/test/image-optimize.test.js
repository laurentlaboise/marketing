const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const {
  DEFAULT_QUALITY,
  clampQuality,
  writeSharpOutput,
  webpOptions,
} = require('../src/lib/image-optimize');
const { patchSitemapImage } = require('../src/lib/image-seo-publish');

test('clampQuality defaults to the stronger web ranking quality', () => {
  assert.equal(DEFAULT_QUALITY, 72);
  assert.equal(clampQuality(undefined), 72);
  assert.equal(clampQuality('60'), 60);
});

test('writeSharpOutput can recompress a WebP onto the same path', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-opt-'));
  const file = path.join(dir, 'same.webp');
  await sharp({
    create: { width: 40, height: 30, channels: 3, background: '#336699' },
  }).webp({ quality: 90 }).toFile(file);

  await writeSharpOutput(sharp(file).webp(webpOptions(72)), file);
  const meta = await sharp(file).metadata();
  assert.equal(meta.format, 'webp');
  assert.equal(meta.width, 40);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('patchSitemapImage points the tool page at the library featured image', () => {
  const xml = `<?xml version="1.0"?>
<urlset>
  <url>
    <loc>https://wordsthatsells.com/en/resources/ai-tools/notebooklm/</loc>
    <image:image>
      <image:loc>https://wordsthatsells.com/images/old.jpg</image:loc>
      <image:title>NotebookLM logo</image:title>
      <image:caption>NotebookLM logo</image:caption>
    </image:image>
  </url>
</urlset>`;
  const next = patchSitemapImage(xml, 'https://wordsthatsells.com/en/resources/ai-tools/notebooklm/', {
    loc: 'https://wordsthatsells.com/images/og/notebooklm-featured.webp',
    title: 'NotebookLM research notebook',
    caption: 'NotebookLM featured image for the WordsThatSells review',
  });
  assert.match(next, /notebooklm-featured\.webp/);
  assert.match(next, /NotebookLM research notebook/);
  assert.doesNotMatch(next, /old\.jpg/);
});
