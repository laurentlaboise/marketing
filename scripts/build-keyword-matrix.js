#!/usr/bin/env node
/**
 * Build a scored keyword-combination matrix from WordsThatSells site copy.
 *
 * Combination types follow searcher language, not raw token count:
 *   - two-keyword    service + location          e.g. "digital marketing laos"
 *   - three-keyword  service + role + location   e.g. "seo agency vientiane"
 *   - long-tail      question / audience / cost  e.g. "how to choose seo in laos"
 *
 * Score (0-100):
 *   O = 100 * (0.30*R + 0.25*I + 0.25*L + 0.20*S) * (1 - 0.55*C) * B
 *
 *   R relevance     token overlap with live site corpus + seed lexicon
 *   I intent        commercial / local / informational weights
 *   L locality      Vientiane > Laos > Thailand > SEA > broader
 *   S specificity   two-keyword 0.58, three-keyword 0.76, long-tail 0.90
 *   C competition   proxy: broader + unlocated queries score harder
 *   B observed      1.08 for queries already measured on live SERPs
 *
 * Usage:
 *   node scripts/build-keyword-matrix.js
 *   node scripts/build-keyword-matrix.js --min=500
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'seo', 'keyword-matrix');
const MIN_ROWS = Number((process.argv.find((a) => a.startsWith('--min=')) || '--min=500').split('=')[1]) || 500;

const CORPUS_PAGES = [
  'index.html',
  'en/index.html',
  'en/digital-marketing-services/index.html',
  'en/digital-marketing-services/content-creation/index.html',
  'en/digital-marketing-services/social-media-management/index.html',
  'en/digital-marketing-services/web-development/index.html',
  'en/digital-marketing-services/business-tools/index.html',
  'en/digital-marketing-services/prices/index.html',
  'en/company/about-us/index.html',
  'en/company/contact-us/index.html',
  'en/company/digital-agencies/index.html',
  'en/company/affiliate-sales/index.html',
  'llms.txt',
];

const STOP = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'for', 'on', 'with', 'from',
  'by', 'at', 'as', 'is', 'are', 'be', 'this', 'that', 'your', 'our', 'we',
  'you', 'it', 'its', 'into', 'over', 'after', 'more', 'most', 'can', 'will',
  'not', 'all', 'any', 'per', 'via', 'how', 'what', 'best',
]);

const SERVICES = [
  { phrase: 'seo', family: 'seo', commercial: 0.82 },
  { phrase: 'local seo', family: 'seo', commercial: 0.86 },
  { phrase: 'digital marketing', family: 'digital-marketing', commercial: 0.84 },
  { phrase: 'content marketing', family: 'content', commercial: 0.72 },
  { phrase: 'content creation', family: 'content', commercial: 0.74 },
  { phrase: 'seo content', family: 'content', commercial: 0.76 },
  { phrase: 'social media marketing', family: 'social', commercial: 0.72 },
  { phrase: 'social media management', family: 'social', commercial: 0.80 },
  { phrase: 'facebook marketing', family: 'social', commercial: 0.74 },
  { phrase: 'web development', family: 'web', commercial: 0.78 },
  { phrase: 'web design', family: 'web', commercial: 0.76 },
  { phrase: 'wordpress website', family: 'web', commercial: 0.74 },
  { phrase: 'landing page design', family: 'web', commercial: 0.72 },
  { phrase: 'ai marketing', family: 'ai', commercial: 0.80 },
  { phrase: 'ai automation', family: 'ai', commercial: 0.76 },
  { phrase: 'business automation', family: 'ai', commercial: 0.74 },
  { phrase: 'marketing automation', family: 'ai', commercial: 0.74 },
  { phrase: 'google business profile', family: 'local', commercial: 0.82 },
  { phrase: 'lead generation', family: 'leads', commercial: 0.78 },
  { phrase: 'graphic design', family: 'brand', commercial: 0.68 },
  { phrase: 'logo design', family: 'brand', commercial: 0.70 },
  { phrase: 'white label marketing', family: 'agency', commercial: 0.76 },
];

const LOCATIONS = [
  { phrase: 'vientiane', locality: 1.00 },
  { phrase: 'laos', locality: 0.95 },
  { phrase: 'luang prabang', locality: 0.88 },
  { phrase: 'thailand', locality: 0.76 },
  { phrase: 'bangkok', locality: 0.74 },
  { phrase: 'southeast asia', locality: 0.66 },
  { phrase: 'vietnam', locality: 0.58 },
  { phrase: 'cambodia', locality: 0.56 },
];

const ROLES = [
  { phrase: 'agency', intent: 0.92 },
  { phrase: 'services', intent: 0.88 },
  { phrase: 'company', intent: 0.84 },
  { phrase: 'consultant', intent: 0.80 },
  { phrase: 'packages', intent: 0.82 },
  { phrase: 'pricing', intent: 0.78 },
];

const AUDIENCES = [
  { phrase: 'smes', intent: 0.80 },
  { phrase: 'small businesses', intent: 0.80 },
  { phrase: 'hotels', intent: 0.72 },
  { phrase: 'restaurants', intent: 0.70 },
  { phrase: 'real estate companies', intent: 0.72 },
];

const OBSERVED = [
  { keyword: 'digital marketing agency laos', type: 'three-keyword', source: 'observed-serp-2026-12-27' },
  { keyword: 'digital marketing vientiane', type: 'two-keyword', source: 'observed-serp-2026-12-27' },
  { keyword: 'seo agency laos', type: 'three-keyword', source: 'observed-serp-2026-12-27' },
  { keyword: 'seo vientiane', type: 'two-keyword', source: 'observed-serp-2026-12-27' },
  { keyword: 'digital marketing thailand sme', type: 'three-keyword', source: 'observed-serp-2026-12-27' },
  { keyword: 'ai marketing agency southeast asia', type: 'three-keyword', source: 'observed-serp-2026-12-27' },
  { keyword: 'seo laos', type: 'two-keyword', source: 'site-meta' },
  { keyword: 'digital marketing laos', type: 'two-keyword', source: 'site-meta' },
  { keyword: 'vientiane seo', type: 'two-keyword', source: 'site-meta' },
  { keyword: 'content creation laos', type: 'two-keyword', source: 'site-meta' },
  { keyword: 'web development laos', type: 'two-keyword', source: 'site-meta' },
  { keyword: 'social media management laos', type: 'two-keyword', source: 'site-meta' },
];

function stripHtml(raw) {
  return String(raw || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;/gi, ' ')
    .toLowerCase();
}

function tokensOf(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9+\s-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function contentTokens(keyword) {
  return tokensOf(keyword).filter((t) => !STOP.has(t) && t.length > 1);
}

function articleFor(phrase) {
  const value = String(phrase || '');
  if (/^(seo|sme|smes|ngo|ai)\b/i.test(value)) return 'an';
  return /^[aeiou]/i.test(value) ? 'an' : 'a';
}

function comboTypeFromTokens(keyword) {
  const n = contentTokens(keyword).length;
  if (n <= 2) return 'two-keyword';
  if (n === 3) return 'three-keyword';
  return 'long-tail';
}

function loadCorpus() {
  const freq = new Map();
  let pages = 0;
  for (const rel of CORPUS_PAGES) {
    const fp = path.join(ROOT, rel);
    if (!fs.existsSync(fp)) continue;
    pages += 1;
    const text = stripHtml(fs.readFileSync(fp, 'utf8'));
    for (const tok of tokensOf(text)) {
      freq.set(tok, (freq.get(tok) || 0) + 1);
    }
  }
  return { freq, pages };
}

function corpusBoost(keyword, freq) {
  const toks = contentTokens(keyword);
  if (!toks.length) return 0;
  const max = Math.max(1, ...freq.values());
  const scores = toks.map((t) => {
    const f = freq.get(t) || 0;
    return f ? Math.log(1 + f) / Math.log(1 + max) : 0;
  });
  return scores.reduce((a, b) => a + b, 0) / scores.length;
}

function findLongest(list, keyword) {
  const k = ` ${keyword} `;
  return list
    .filter((item) => k.includes(` ${item.phrase} `))
    .sort((a, b) => b.phrase.length - a.phrase.length)[0] || null;
}

function findService(keyword) {
  return findLongest(SERVICES, keyword);
}

function findLocation(keyword) {
  return findLongest(LOCATIONS, keyword);
}

function findRole(keyword) {
  return findLongest(ROLES, keyword);
}

function findAudience(keyword) {
  return findLongest(AUDIENCES, keyword);
}

function relevance(keyword, freq) {
  const toks = contentTokens(keyword);
  if (!toks.length) return 0;
  const lexicon = new Set([
    ...SERVICES.flatMap((s) => tokensOf(s.phrase)),
    ...LOCATIONS.flatMap((s) => tokensOf(s.phrase)),
    ...ROLES.flatMap((s) => tokensOf(s.phrase)),
    ...AUDIENCES.flatMap((s) => tokensOf(s.phrase)),
    'seo', 'marketing', 'content', 'social', 'website', 'google', 'local',
    'sme', 'smes', 'agency', 'vientiane', 'laos', 'thailand', 'asia',
  ]);
  const hit = toks.filter((t) => lexicon.has(t) || (freq.get(t) || 0) > 0).length / toks.length;
  return Math.min(1, 0.55 * hit + 0.45 * corpusBoost(keyword, freq));
}

function intentScore(keyword) {
  const role = findRole(keyword);
  const audience = findAudience(keyword);
  const service = findService(keyword);
  let i = service ? service.commercial : 0.45;
  if (role) i = Math.max(i, role.intent);
  if (audience) i = Math.max(i, audience.intent);
  if (/\b(cost|price|pricing|packages|hire)\b/.test(keyword)) i = Math.max(i, 0.84);
  if (/\b(how to|what is|guide|checklist|examples|choose)\b/.test(keyword)) i = Math.max(i, 0.62);
  return Math.min(1, i);
}

function localityScore(keyword) {
  const loc = findLocation(keyword);
  return loc ? loc.locality : 0.28;
}

function specificityScore(type) {
  if (type === 'two-keyword') return 0.58;
  if (type === 'three-keyword') return 0.76;
  return 0.90;
}

function competitionScore(keyword, type) {
  const loc = findLocation(keyword);
  if (type === 'two-keyword' && loc && loc.locality >= 0.9) return 0.58;
  if (type === 'two-keyword' && loc) return 0.70;
  if (type === 'two-keyword') return 0.92;
  if (type === 'three-keyword' && loc && loc.locality >= 0.9) return 0.42;
  if (type === 'three-keyword' && loc) return 0.50;
  if (type === 'three-keyword') return 0.68;
  if (type === 'long-tail' && loc && loc.locality >= 0.9) return 0.24;
  if (type === 'long-tail' && loc) return 0.34;
  return 0.48;
}

function opportunity(keyword, freq, type = comboTypeFromTokens(keyword), source = '') {
  const R = relevance(keyword, freq);
  const I = intentScore(keyword);
  const L = localityScore(keyword);
  const S = specificityScore(type);
  const C = competitionScore(keyword, type);
  const B = String(source).startsWith('observed-serp') ? 1.08 : 1;
  const raw = 0.30 * R + 0.25 * I + 0.25 * L + 0.20 * S;
  const O = 100 * raw * (1 - 0.55 * C) * B;
  return {
    relevance: round(R),
    intent: round(I),
    locality: round(L),
    specificity: round(S),
    competition: round(C),
    opportunity: round(O),
  };
}

function round(n) {
  return Math.round(n * 1000) / 1000;
}

function pageTarget(keyword, type) {
  if (type === 'long-tail') return 'article';
  return 'location-service-page';
}

function clusterId(keyword, type) {
  const service = findService(keyword);
  const loc = findLocation(keyword);
  const family = service ? service.family : 'general';
  const place = loc ? loc.phrase.replace(/\s+/g, '-') : 'unlocated';
  const intent = type === 'long-tail' ? 'guide' : 'hire';
  return `${family}__${place}__${intent}`;
}

function addCombo(map, keyword, type, source) {
  const clean = keyword.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!clean || map.has(clean)) return;
  if (!findService(clean) && !/\bseo\b/.test(clean)) return;
  map.set(clean, { keyword: clean, type, source });
}

function generateCandidates() {
  const map = new Map();
  for (const row of OBSERVED) addCombo(map, row.keyword, row.type, row.source);

  for (const service of SERVICES) {
    for (const loc of LOCATIONS) {
      addCombo(map, `${service.phrase} ${loc.phrase}`, 'two-keyword', 'service-x-location');
      for (const role of ROLES) {
        addCombo(map, `${service.phrase} ${role.phrase} ${loc.phrase}`, 'three-keyword', 'service-x-role-x-location');
      }
      for (const audience of AUDIENCES) {
        addCombo(map, `${service.phrase} for ${audience.phrase} in ${loc.phrase}`, 'long-tail', 'service-audience-location');
        addCombo(map, `best ${service.phrase} agency for ${audience.phrase} in ${loc.phrase}`, 'long-tail', 'best-service-audience-location');
        addCombo(map, `${service.phrase} cost for ${audience.phrase} in ${loc.phrase}`, 'long-tail', 'cost-audience-location');
      }
      addCombo(map, `how to choose ${articleFor(service.phrase)} ${service.phrase} agency in ${loc.phrase}`, 'long-tail', 'how-to-choose');
      addCombo(map, `${service.phrase} checklist for businesses in ${loc.phrase}`, 'long-tail', 'checklist');
      addCombo(map, `what does ${service.phrase} cost in ${loc.phrase}`, 'long-tail', 'what-cost');
      addCombo(map, `${loc.phrase} ${service.phrase} guide for small businesses`, 'long-tail', 'location-guide');
    }
  }

  return [...map.values()];
}

function selectTop(scored, minRows) {
  const forced = scored.filter((r) => r.source.startsWith('observed-serp') || r.source === 'site-meta');
  const byType = {
    'two-keyword': scored.filter((r) => r.type === 'two-keyword'),
    'three-keyword': scored.filter((r) => r.type === 'three-keyword'),
    'long-tail': scored.filter((r) => r.type === 'long-tail'),
  };
  const quotas = {
    'two-keyword': Math.max(80, Math.round(minRows * 0.16)),
    'three-keyword': Math.max(160, Math.round(minRows * 0.32)),
    'long-tail': Math.max(260, Math.round(minRows * 0.52)),
  };
  const picked = [];
  const seen = new Set();
  for (const row of forced) {
    if (seen.has(row.keyword)) continue;
    picked.push(row);
    seen.add(row.keyword);
  }
  for (const type of ['two-keyword', 'three-keyword', 'long-tail']) {
    for (const row of byType[type]) {
      if (picked.filter((r) => r.type === type).length >= quotas[type]) break;
      if (seen.has(row.keyword)) continue;
      picked.push(row);
      seen.add(row.keyword);
    }
  }
  for (const row of scored) {
    if (picked.length >= minRows) break;
    if (seen.has(row.keyword)) continue;
    picked.push(row);
    seen.add(row.keyword);
  }
  return picked
    .slice(0, Math.max(minRows, picked.length))
    .sort((a, b) => b.opportunity - a.opportunity || a.keyword.localeCompare(b.keyword));
}

function csvEscape(value) {
  const s = String(value ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function writeCsv(file, rows) {
  const headers = [
    'rank', 'keyword', 'type', 'opportunity', 'relevance', 'intent', 'locality',
    'specificity', 'competition', 'page_target', 'cluster', 'source',
  ];
  const lines = [headers.join(',')];
  rows.forEach((row, i) => {
    lines.push(headers.map((h) => csvEscape(h === 'rank' ? i + 1 : row[h])).join(','));
  });
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
}

function slugify(keyword) {
  return keyword.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function buildArticleQueue(rows) {
  const clusters = new Map();
  for (const row of rows) {
    if (row.page_target !== 'article') continue;
    if (!clusters.has(row.cluster)) {
      clusters.set(row.cluster, {
        cluster: row.cluster,
        primary_keyword: row.keyword,
        page_target: 'article',
        supporting_keywords: [],
        max_opportunity: row.opportunity,
      });
    }
    const c = clusters.get(row.cluster);
    if (row.opportunity > c.max_opportunity) {
      c.supporting_keywords.unshift(c.primary_keyword);
      c.primary_keyword = row.keyword;
      c.max_opportunity = row.opportunity;
    } else if (c.supporting_keywords.length < 12 && row.keyword !== c.primary_keyword) {
      c.supporting_keywords.push(row.keyword);
    }
  }
  return [...clusters.values()]
    .sort((a, b) => b.max_opportunity - a.max_opportunity)
    .map((c, i) => ({
      queue_rank: i + 1,
      ...c,
      supporting_keywords: c.supporting_keywords.slice(0, 12),
      slug: slugify(c.primary_keyword),
      url: `/en/articles/${slugify(c.primary_keyword)}.html`,
      status: i < 8 ? 'ready-to-draft' : 'queued',
    }));
}

function buildMoneyPageQueue(rows) {
  const clusters = new Map();
  for (const row of rows) {
    if (row.page_target !== 'location-service-page') continue;
    if (!clusters.has(row.cluster)) {
      clusters.set(row.cluster, {
        cluster: row.cluster,
        primary_keyword: row.keyword,
        supporting_keywords: [],
        max_opportunity: row.opportunity,
      });
    }
    const c = clusters.get(row.cluster);
    if (row.opportunity > c.max_opportunity) {
      c.supporting_keywords.unshift(c.primary_keyword);
      c.primary_keyword = row.keyword;
      c.max_opportunity = row.opportunity;
    } else if (c.supporting_keywords.length < 10 && row.keyword !== c.primary_keyword) {
      c.supporting_keywords.push(row.keyword);
    }
  }
  return [...clusters.values()]
    .sort((a, b) => b.max_opportunity - a.max_opportunity)
    .map((c, i) => ({
      queue_rank: i + 1,
      ...c,
      supporting_keywords: c.supporting_keywords.slice(0, 10),
      suggested_path: `/${slugify(c.primary_keyword)}/`,
    }));
}

function main() {
  const { freq, pages } = loadCorpus();
  const candidates = generateCandidates();
  const scored = candidates.map((c) => {
    const scores = opportunity(c.keyword, freq, c.type, c.source);
    return {
      keyword: c.keyword,
      type: c.type,
      source: c.source,
      page_target: pageTarget(c.keyword, c.type),
      cluster: clusterId(c.keyword, c.type),
      ...scores,
    };
  }).sort((a, b) => b.opportunity - a.opportunity || a.keyword.localeCompare(b.keyword));

  const top = selectTop(scored, MIN_ROWS);
  if (top.length < MIN_ROWS) {
    throw new Error(`Only generated ${top.length} combinations; need ${MIN_ROWS}`);
  }

  const counts = top.reduce((acc, row) => {
    acc[row.type] = (acc[row.type] || 0) + 1;
    acc.targets[row.page_target] = (acc.targets[row.page_target] || 0) + 1;
    return acc;
  }, { targets: {} });

  const articleQueue = buildArticleQueue(top);
  const moneyQueue = buildMoneyPageQueue(top);
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const payload = {
    generated_at: new Date().toISOString(),
    corpus_pages: pages,
    candidate_count: scored.length,
    selected_count: top.length,
    formula: 'O = 100 * (0.30*R + 0.25*I + 0.25*L + 0.20*S) * (1 - 0.55*C) * B',
    counts: {
      two_keyword: counts['two-keyword'] || 0,
      three_keyword: counts['three-keyword'] || 0,
      long_tail: counts['long-tail'] || 0,
      article_targets: counts.targets.article || 0,
      location_service_targets: counts.targets['location-service-page'] || 0,
    },
    rows: top,
  };

  fs.writeFileSync(path.join(OUT_DIR, 'matrix.json'), `${JSON.stringify(payload, null, 2)}\n`);
  writeCsv(path.join(OUT_DIR, 'matrix.csv'), top);
  fs.writeFileSync(path.join(OUT_DIR, 'article-queue.json'), `${JSON.stringify({ generated_at: payload.generated_at, clusters: articleQueue }, null, 2)}\n`);
  fs.writeFileSync(path.join(OUT_DIR, 'money-page-queue.json'), `${JSON.stringify({ generated_at: payload.generated_at, clusters: moneyQueue }, null, 2)}\n`);

  const summary = {
    selected: top.length,
    candidates: scored.length,
    two_keyword: payload.counts.two_keyword,
    three_keyword: payload.counts.three_keyword,
    long_tail: payload.counts.long_tail,
    article_clusters: articleQueue.length,
    money_page_clusters: moneyQueue.length,
    top10: top.slice(0, 10).map((r) => ({
      keyword: r.keyword,
      type: r.type,
      opportunity: r.opportunity,
      page_target: r.page_target,
    })),
    first_articles: articleQueue.slice(0, 8).map((c) => ({
      primary_keyword: c.primary_keyword,
      slug: c.slug,
      opportunity: c.max_opportunity,
    })),
  };
  fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

if (require.main === module) main();

module.exports = {
  comboTypeFromTokens,
  opportunity,
  generateCandidates,
  selectTop,
  MIN_ROWS,
};
