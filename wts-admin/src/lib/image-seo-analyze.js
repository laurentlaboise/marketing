const IMAGE_CATEGORIES = ['general', 'hero', 'portfolio', 'logos', 'articles', 'og', 'icons'];

function inferImageCategory(filePath, filename) {
  const haystack = `${filePath || ''} ${filename || ''}`.toLowerCase();
  if (/(^|\/)og(\/|$)|featured|share/.test(haystack)) return 'og';
  if (/logo/.test(haystack)) return 'logos';
  if (/icon|favicon/.test(haystack)) return 'icons';
  if (/hero|banner/.test(haystack)) return 'hero';
  if (/portfolio/.test(haystack)) return 'portfolio';
  if (/article|blog/.test(haystack)) return 'articles';
  return 'general';
}

function inferImageFolder(filePath, filename, category) {
  const haystack = `${filePath || ''} ${filename || ''}`.toLowerCase();
  if (category === 'og' || /(^|\/)og(\/|$)|featured|share/.test(haystack)) return 'AI Tool Share Images';
  if (category === 'logos' || /logo/.test(haystack)) return 'Logos';
  if (category === 'icons' || /icon|favicon/.test(haystack)) return 'Icons';
  if (category === 'hero' || /hero|banner/.test(haystack)) return 'Hero Images';
  if (category === 'articles' || /article|blog/.test(haystack)) return 'Articles';
  if (category === 'portfolio' || /portfolio/.test(haystack)) return 'Portfolio';
  return 'General';
}

function cleanFolderName(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').slice(0, 80);
}

function commaTags(tags) {
  const list = Array.isArray(tags)
    ? tags
    : String(tags || '').split(',');
  return list
    .map((tag) => String(tag || '').trim().toLowerCase())
    .filter(Boolean)
    .slice(0, 8);
}

function normalizeSeoAnalysis(input, context = {}) {
  const tags = commaTags(input && input.tags);
  const requestedCategory = String((input && input.category) || '').trim().toLowerCase();
  const category = IMAGE_CATEGORIES.includes(requestedCategory)
    ? requestedCategory
    : inferImageCategory(context.filePath, context.filename);
  const requestedFolder = cleanFolderName(input && input.folder);
  const folders = Array.isArray(context.folders) ? context.folders : [];
  const existing = folders.find((item) => String(item.name || '').trim().toLowerCase() === requestedFolder.toLowerCase()) || null;
  const folder = existing ? existing.name : (requestedFolder || inferImageFolder(context.filePath, context.filename, category));
  let alt = String((input && input.alt_text) || '').trim();
  if (alt.length > 125) alt = alt.slice(0, 125).replace(/\s+\S*$/, '').trim();
  return {
    alt_text: alt,
    title: String((input && input.title) || '').trim(),
    description: String((input && input.description) || '').trim(),
    tags,
    tags_text: tags.join(', '),
    category,
    folder,
    folder_id: existing ? existing.id : '',
  };
}

function slugifyFolder(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'folder';
}

async function ensureImageFolder(db, name) {
  const clean = cleanFolderName(name);
  if (!clean) return null;
  const existing = await db.query(
    'SELECT id, name FROM image_folders WHERE LOWER(name) = LOWER($1) ORDER BY created_at ASC LIMIT 1',
    [clean]
  );
  if (existing.rows[0]) return existing.rows[0];

  let slug = slugifyFolder(clean);
  const slugHit = await db.query('SELECT id FROM image_folders WHERE slug = $1 LIMIT 1', [slug]);
  if (slugHit.rows[0]) slug = `${slug}-${Date.now().toString(36)}`;

  try {
    const inserted = await db.query(
      `INSERT INTO image_folders (name, slug, parent_id, description)
       VALUES ($1, $2, NULL, $3)
       RETURNING id, name`,
      [clean, slug, 'Created by AI image SEO']
    );
    return inserted.rows[0];
  } catch (err) {
    const again = await db.query(
      'SELECT id, name FROM image_folders WHERE LOWER(name) = LOWER($1) ORDER BY created_at ASC LIMIT 1',
      [clean]
    );
    if (again.rows[0]) return again.rows[0];
    throw err;
  }
}

async function resolveAnalysisFolder(db, analysis, context = {}) {
  const folderName = cleanFolderName(analysis && analysis.folder)
    || inferImageFolder(context.filePath, context.filename, analysis && analysis.category);
  const folder = await ensureImageFolder(db, folderName);
  return {
    ...analysis,
    folder: folder ? folder.name : '',
    folder_id: folder ? folder.id : '',
  };
}

module.exports = {
  IMAGE_CATEGORIES,
  inferImageCategory,
  inferImageFolder,
  cleanFolderName,
  commaTags,
  normalizeSeoAnalysis,
  slugifyFolder,
  ensureImageFolder,
  resolveAnalysisFolder,
};
