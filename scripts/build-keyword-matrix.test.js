'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  comboTypeFromTokens,
  generateCandidates,
  selectTop,
  opportunity,
} = require('./build-keyword-matrix');

test('classifies two-keyword, three-keyword, and long-tail combinations', () => {
  assert.equal(comboTypeFromTokens('seo laos'), 'two-keyword');
  assert.equal(comboTypeFromTokens('digital marketing laos'), 'three-keyword');
  assert.equal(comboTypeFromTokens('seo agency laos'), 'three-keyword');
  assert.equal(comboTypeFromTokens('how to choose a seo agency in vientiane'), 'long-tail');
});

test('generator keeps natural English order and a mixed pool above 500', () => {
  const candidates = generateCandidates();
  assert.ok(candidates.length >= 500, `only ${candidates.length} candidates`);
  assert.ok(candidates.some((c) => c.keyword === 'digital marketing laos' && c.type === 'two-keyword'));
  assert.ok(candidates.some((c) => c.keyword === 'seo agency vientiane' && c.type === 'three-keyword'));
  assert.ok(!candidates.some((c) => c.keyword.startsWith('agency seo')));
  assert.ok(candidates.some((c) => c.keyword === 'how to choose an seo agency in vientiane'));
  assert.ok(candidates.some((c) => c.keyword === 'how to choose a digital marketing agency in vientiane'));
  const types = new Set(candidates.map((c) => c.type));
  assert.ok(types.has('two-keyword'));
  assert.ok(types.has('three-keyword'));
  assert.ok(types.has('long-tail'));
});

test('local commercial long-tail outranks a broad unlocated query', () => {
  const freq = new Map([['seo', 20], ['laos', 18], ['vientiane', 8], ['agency', 6], ['smes', 4]]);
  const local = opportunity('how to choose a seo agency in vientiane', freq, 'long-tail');
  const broad = opportunity('seo services', freq, 'two-keyword');
  assert.ok(local.opportunity > broad.opportunity);
});

test('top selection keeps at least 500 mixed combinations and observed money queries', () => {
  const freq = new Map();
  const scored = generateCandidates().map((c) => ({
    keyword: c.keyword,
    type: c.type,
    source: c.source,
    page_target: c.type === 'long-tail' ? 'article' : 'location-service-page',
    cluster: 'x',
    ...opportunity(c.keyword, freq, c.type, c.source),
  })).sort((a, b) => b.opportunity - a.opportunity);
  const top = selectTop(scored, 500);
  assert.ok(top.length >= 500);
  assert.ok(top.some((r) => r.type === 'two-keyword'));
  assert.ok(top.some((r) => r.type === 'three-keyword'));
  assert.ok(top.some((r) => r.type === 'long-tail'));
  assert.ok(top.some((r) => r.keyword === 'seo agency laos'));
  assert.ok(top.some((r) => r.keyword === 'digital marketing vientiane'));
});
