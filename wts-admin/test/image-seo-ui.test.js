const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const detail = fs.readFileSync(path.join(__dirname, '../src/views/images/detail.ejs'), 'utf8');
const upload = fs.readFileSync(path.join(__dirname, '../src/views/images/upload.ejs'), 'utf8');
const routes = fs.readFileSync(path.join(__dirname, '../src/routes/images.js'), 'utf8');

test('image detail AI and optimize controls are bound without inline handlers', () => {
  assert.match(detail, /id="aiAnalyzeBtn"/);
  assert.doesNotMatch(detail, /onclick="analyzeWithAI\(\)"/);
  assert.doesNotMatch(detail, /onclick="runOptimization\(\)"/);
  assert.doesNotMatch(detail, /onclick="previewOptimization\(\)"/);
  assert.doesNotMatch(detail, /onchange="previewOptimization\(\)"/);
  assert.match(detail, /getElementById\('aiAnalyzeBtn'\)\.addEventListener\('click', analyzeWithAI\)/);
  assert.match(detail, /aiFillField\('category', data\.category\)/);
  assert.match(detail, /aiFillFolder\(data\.folder_id, data\.folder\)/);
  assert.match(detail, /commaTags\(data\.tags\)/);
  assert.match(detail, /caption: document\.getElementById\('alt_text'\)\.value/);
});

test('upload AI button is bound without an inline handler', () => {
  assert.doesNotMatch(upload, /onclick="analyzeUploadWithAI\(\)"/);
  assert.match(upload, /getElementById\('aiAnalyzeUploadBtn'\)\.addEventListener\('click', analyzeUploadWithAI\)/);
  assert.match(upload, /aiFillField\('category', data\.category\)/);
  assert.match(upload, /aiFillFolder\(data\.folder_id, data\.folder\)/);
  assert.match(upload, /commaTags\(data\.tags\)/);
});

test('image SEO analysis asks for category and folder and persists them', () => {
  assert.match(routes, /required: \['alt_text', 'title', 'description', 'tags', 'category', 'folder'\]/);
  assert.match(routes, /category = \$5, folder_id = \$6/);
  assert.match(routes, /folder_id: nextFolderId \|\| ''/);
  assert.match(routes, /Look at the actual image/);
  assert.match(routes, /resolveAnalysisFolder/);
});
