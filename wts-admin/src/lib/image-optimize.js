/**
 * Shared Sharp write helpers for the Image Library.
 * Sharp refuses to read and write the same path, which is exactly what
 * Optimize Now does when a WebP file is recompressed in place.
 */
const fs = require('fs');

const DEFAULT_QUALITY = 72;
const DEFAULT_MAX_EDGE = 1920;

function clampQuality(value, fallback = DEFAULT_QUALITY) {
  const parsed = parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(100, Math.max(1, parsed));
}

function webpOptions(quality) {
  return { quality: clampQuality(quality), effort: 6 };
}

function jpegOptions(quality) {
  return { quality: clampQuality(quality), mozjpeg: true };
}

function avifOptions(quality) {
  return { quality: clampQuality(quality, 55), effort: 4 };
}

async function writeSharpOutput(pipeline, destPath) {
  const tmpPath = `${destPath}.opt-tmp`;
  try {
    await pipeline.toFile(tmpPath);
    fs.renameSync(tmpPath, destPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch (_) { /* ignore cleanup */ }
    throw err;
  }
}

module.exports = {
  DEFAULT_QUALITY,
  DEFAULT_MAX_EDGE,
  clampQuality,
  webpOptions,
  jpegOptions,
  avifOptions,
  writeSharpOutput,
};
