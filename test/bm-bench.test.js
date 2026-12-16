// test/bm-bench.test.js — BM-Bench v1 ledger, schema hygiene, and SVG scorecard determinism gate (BEL-381 / BEL-382).
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq } = require('./harness');
const { validateLedger, checkTextHygiene } = require('../eval/bench/validate.js');
const { buildCharts } = require('../eval/bench/report/build-scorecards.js');

const ROOT = path.join(__dirname, '..');
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const LEDGER_PATH = path.join(ROOT, 'bench', 'results', `v${PKG_VERSION}.json`);
const CHART_DIR = path.join(ROOT, 'bench', 'results', 'charts');

describe('BM-Bench v1 — ledger contract & SVG determinism (BEL-381)', () => {
  test('current version ledger exists and passes strict schema + evidence validation', () => {
    ok(fs.existsSync(LEDGER_PATH), `missing BM-Bench ledger for current version: bench/results/v${PKG_VERSION}.json`);
    const ledger = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
    const errors = validateLedger(ledger, ROOT);
    ok(errors.length === 0, errors.join('\n'));
    eq(ledger.compositeScore, null);
  });

  test('validator rejects blended compositeScore, missing provenance, and private paths', () => {
    const base = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
    const blended = JSON.parse(JSON.stringify(base));
    blended.compositeScore = 95.5;
    ok(validateLedger(blended, ROOT).some((e) => e.includes('compositeScore')), 'must reject non-null compositeScore');

    const leaky = JSON.parse(JSON.stringify(base));
    leaky.suites['BM-Model'].summary += ' /workspace/private-box';
    ok(validateLedger(leaky, ROOT).some((e) => e.includes('forbidden private path')), 'must reject /workspace/ path');

    const badTrack = JSON.parse(JSON.stringify(base));
    badTrack.suites['BM-Web'].tracks = ['Track-Fake'];
    ok(validateLedger(badTrack, ROOT).some((e) => e.includes('unknown track')), 'must reject unknown track');
  });

  test('generated SVG scorecards are fresh, valid XML, and free of private paths or secrets', () => {
    const { charts } = buildCharts(ROOT, { write: false });
    const names = Object.keys(charts);
    ok(names.length >= 3, 'expected at least 3 SVG charts');
    for (const name of names) {
      const abs = path.join(CHART_DIR, name);
      ok(fs.existsSync(abs), `missing SVG chart bench/results/charts/${name} — run npm run bench:build`);
      const actual = fs.readFileSync(abs, 'utf8');
      ok(actual.startsWith('<svg ') && actual.trim().endsWith('</svg>'), `${name} must be valid SVG`);
      eq(actual, charts[name], `${name} drifted from ledger/perf-ledger — run npm run bench:build`);
      const hygiene = checkTextHygiene(actual, name);
      ok(hygiene.length === 0, hygiene.join('\n'));
    }
  });

  test('docs/benchmarks.md exists and is linked from README.md, README.zh-CN.md, and docs/evaluations.md', () => {
    const hub = path.join(ROOT, 'docs', 'benchmarks.md');
    ok(fs.existsSync(hub), 'missing docs/benchmarks.md');
    const hubText = fs.readFileSync(hub, 'utf8');
    ok(checkTextHygiene(hubText, 'docs/benchmarks.md').length === 0, 'docs/benchmarks.md failed hygiene check');
    for (const rel of ['README.md', 'README.zh-CN.md', 'docs/evaluations.md']) {
      const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      ok(text.includes('benchmarks.md'), `${rel} must link to docs/benchmarks.md`);
    }
  });
});
