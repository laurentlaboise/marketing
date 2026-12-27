/**
 * Central Google measurement configuration for wordsthatsells.com.
 *
 * GTM-MHF9BQ5D is the sitewide container. It loads GA4 G-LMRKC1VBBB.
 * GA_MEASUREMENT_ID remains the Analytics property used by reporting.
 * GTM_CONTAINER_ID wins over the hard-coded container default.
 */

const MEASUREMENT_ID = process.env.GA_MEASUREMENT_ID || 'G-LMRKC1VBBB';
const CONTAINER_ID = process.env.GTM_CONTAINER_ID || 'GTM-MHF9BQ5D';

const GA_ENABLED = true;

const LANGS = ['en', 'th', 'fr', 'la', 'lo'];
const LANG = LANGS.join('|');

/**
 * Pages that were missing the shared measurement snippet (tool slugs + glossary
 * terms). Category indexes, homepage, articles, and marketing chrome already
 * include the snippet in their templates — do not re-inject there.
 */
const INCLUDE_PATTERNS = [
  new RegExp(`^(?:${LANG})/resources/ai-tools/[^/]+/index\\.html$`),
  new RegExp(`^(?:${LANG})/resources/glossary/[^/]+\\.html$`),
];

const EXCLUDE_PATTERNS = [
  /(^|\/)(articles|glossary|ai-tools)\/index\.html$/,
  /^wts-admin(\/|$)/,
  /^forms(\/|$)/,
  /(^|\/)checkout(\/|$)/,
  /(^|\/)404\.html$/,
];

const WALK_ROOTS = LANGS;

module.exports = {
  MEASUREMENT_ID,
  CONTAINER_ID,
  GA_ENABLED,
  LANGS,
  INCLUDE_PATTERNS,
  EXCLUDE_PATTERNS,
  WALK_ROOTS,
};
