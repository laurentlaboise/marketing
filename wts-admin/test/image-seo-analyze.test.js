const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeSeoAnalysis,
  inferImageFolder,
  commaTags,
} = require('../src/lib/image-seo-analyze');

test('normalizeSeoAnalysis writes comma tags, category, and a folder name', () => {
  const result = normalizeSeoAnalysis({
    alt_text: 'SEO.ai featured share card with a dark analytics dashboard and ranking chart',
    title: 'SEO.ai featured image',
    description: 'Share card for the SEO.ai review on WordsThatSells.',
    tags: ['SEO.ai', 'AI SEO', 'featured image'],
    category: 'og',
    folder: '',
  }, {
    filePath: 'images/og/seo-ai-featured.webp',
    filename: 'seo-ai-featured.webp',
    folders: [{ id: 'folder-1', name: 'Brand ID' }],
  });

  assert.equal(result.category, 'og');
  assert.equal(result.folder, 'AI Tool Share Images');
  assert.equal(result.tags_text, 'seo.ai, ai seo, featured image');
  assert.ok(result.alt_text.length <= 125);
});

test('normalizeSeoAnalysis reuses an existing folder when the name matches', () => {
  const result = normalizeSeoAnalysis({
    alt_text: 'Brand mark',
    title: 'Brand ID',
    description: 'WordsThatSells brand mark.',
    tags: 'logo, brand',
    category: 'logos',
    folder: 'Brand ID',
  }, {
    folders: [{ id: 'folder-1', name: 'Brand ID' }],
  });

  assert.equal(result.folder, 'Brand ID');
  assert.equal(result.folder_id, 'folder-1');
  assert.deepEqual(commaTags(result.tags), ['logo', 'brand']);
});

test('inferImageFolder creates a necessary folder name for share images', () => {
  assert.equal(inferImageFolder('images/og/seo-ai-featured.webp', 'seo-ai-featured.webp', 'og'), 'AI Tool Share Images');
});
