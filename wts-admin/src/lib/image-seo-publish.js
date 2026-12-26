/**
 * Push Image Library alt/title/description into crawlable public HTML
 * and the image sitemap so Google can index the pictures.
 */
const githubContent = require('./github-content');

function db() {
  return require('../../database/db');
}
const {
  publicFeaturedImage,
  applyFeaturedImageToHtml,
} = require('./ai-tool-featured');

const LANGS = ['en', 'fr', 'th'];

function escapeXml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function filenameFromUrl(url) {
  const clean = String(url || '').split('?')[0];
  const parts = clean.split('/');
  return parts[parts.length - 1] || '';
}

async function lookupLibraryImage(urlOrPath) {
  const raw = String(urlOrPath || '').trim();
  if (!raw) return null;
  const publicUrl = publicFeaturedImage(raw) || raw;
  const filePath = publicUrl.replace(/^https:\/\/wordsthatsells\.com\//, '');
  const filename = filenameFromUrl(publicUrl);
  try {
    const result = await db().query(
      `SELECT id, filename, file_path, cdn_url, alt_text, title, description, width, height, mime_type
       FROM images
       WHERE status = 'active'
         AND (
           cdn_url = $1
           OR cdn_url = $2
           OR file_path = $3
           OR file_path = $4
           OR LOWER(filename) = LOWER($5)
         )
       ORDER BY CASE WHEN cdn_url = $1 OR cdn_url = $2 THEN 0 ELSE 1 END, updated_at DESC NULLS LAST
       LIMIT 1`,
      [raw, publicUrl, raw.replace(/^\/+/, ''), filePath, filename]
    );
    return result.rows[0] || null;
  } catch (_) {
    return null;
  }
}

function seoFromImage(image, fallbackAlt) {
  const alt = String((image && image.alt_text) || '').trim() || fallbackAlt || '';
  const title = String((image && image.title) || '').trim() || alt;
  const description = String((image && image.description) || '').trim() || alt;
  return {
    alt,
    title,
    description,
    width: (image && image.width) || 1200,
    height: (image && image.height) || 630,
  };
}

function patchSitemapImage(xml, pageLoc, image) {
  if (!xml || !pageLoc || !image || !image.loc) return xml;
  const locTag = `<loc>${pageLoc}</loc>`;
  const start = xml.indexOf(locTag);
  if (start === -1) return xml;
  const urlStart = xml.lastIndexOf('<url>', start);
  const urlEnd = xml.indexOf('</url>', start);
  if (urlStart === -1 || urlEnd === -1) return xml;
  const block = xml.slice(urlStart, urlEnd + 6);
  const nextBlock = [
    '  <url>',
    `    <loc>${pageLoc}</loc>`,
    '    <image:image>',
    `      <image:loc>${escapeXml(image.loc)}</image:loc>`,
    `      <image:title>${escapeXml(image.title || image.caption || '')}</image:title>`,
    `      <image:caption>${escapeXml(image.caption || image.title || '')}</image:caption>`,
    '    </image:image>',
    '  </url>',
  ].join('\n');
  if (block === nextBlock) return xml;
  return xml.slice(0, urlStart) + nextBlock + xml.slice(urlEnd + 6);
}

async function toolsUsingImage(image) {
  if (!image) return [];
  const urls = [
    image.cdn_url,
    image.file_path,
    image.filename,
    publicFeaturedImage(image.cdn_url || ''),
    image.file_path ? `https://wordsthatsells.com/${String(image.file_path).replace(/^\/+/, '')}` : '',
  ].filter(Boolean);
  const result = await db().query(
    `SELECT id, name, slug, featured_image
     FROM ai_tools
     WHERE featured_image IS NOT NULL
       AND featured_image <> ''
       AND (
         featured_image = ANY($1::text[])
         OR featured_image LIKE '%' || $2
       )`,
    [urls, image.filename]
  );
  return result.rows;
}

async function publishImageSeo(image) {
  if (!image) return { ok: false, reason: 'no_image' };
  if (!process.env.GITHUB_TOKEN) return { ok: false, reason: 'no_token' };

  const tools = await toolsUsingImage(image);
  if (!tools.length) return { ok: true, results: {}, skipped: 'unused' };

  const files = [];
  const seo = seoFromImage(image, tools[0].name);
  const imageUrl = publicFeaturedImage(image.cdn_url || image.file_path || '');

  for (const tool of tools) {
    const slug = String(tool.slug || '').toLowerCase().replace(/[^a-z0-9-]/g, '');
    if (!slug) continue;
    const url = publicFeaturedImage(tool.featured_image || imageUrl);
    for (const lang of LANGS) {
      const repoPath = `${lang}/resources/ai-tools/${slug}/index.html`;
      const existing = await githubContent.getFile(repoPath);
      if (!existing) continue;
      const html = applyFeaturedImageToHtml(existing.content, {
        url,
        alt: seo.alt || tool.name || slug,
        title: seo.title,
        description: seo.description,
        slug,
        width: seo.width,
        height: seo.height,
      });
      if (html !== existing.content) files.push({ path: repoPath, content: html });
    }
  }

  const sitemap = await githubContent.getFile('sitemap-images.xml');
  if (sitemap && imageUrl) {
    let nextXml = sitemap.content;
    for (const tool of tools) {
      const slug = String(tool.slug || '').toLowerCase().replace(/[^a-z0-9-]/g, '');
      if (!slug) continue;
      nextXml = patchSitemapImage(nextXml, `https://wordsthatsells.com/en/resources/ai-tools/${slug}/`, {
        loc: imageUrl,
        title: seo.title,
        caption: seo.description,
      });
    }
    if (nextXml !== sitemap.content) files.push({ path: 'sitemap-images.xml', content: nextXml });
  }

  if (!files.length) return { ok: true, results: {}, skipped: 'unchanged' };
  const pushed = await githubContent.putManyFiles(
    files,
    `Publish image SEO for ${image.filename || image.id}`
  );
  return { ok: !!pushed.ok, results: pushed, files: files.map((f) => f.path) };
}

async function publishImageSeoById(id) {
  const result = await db().query('SELECT * FROM images WHERE id = $1', [id]);
  if (!result.rows.length) return { ok: false, reason: 'not_found' };
  return publishImageSeo(result.rows[0]);
}

module.exports = {
  lookupLibraryImage,
  seoFromImage,
  patchSitemapImage,
  publishImageSeo,
  publishImageSeoById,
};
