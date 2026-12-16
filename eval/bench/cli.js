#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { ROOT, validateLedger } = require('./validate.js');
const { buildCharts, summarizePerfLedger } = require('./report/build-scorecards.js');

function loadCurrentLedger(rootDir = ROOT) {
  const pkgVersion = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')).version;
  const ledgerPath = path.join(rootDir, 'bench', 'results', `v${pkgVersion}.json`);
  return {
    pkgVersion,
    ledgerPath,
    ledger: JSON.parse(fs.readFileSync(ledgerPath, 'utf8')),
  };
}

function cmdValidate() {
  const { ledger, ledgerPath } = loadCurrentLedger();
  const errors = validateLedger(ledger);
  if (errors.length) {
    for (const e of errors) console.error('✗', e);
    console.error(`BM-Bench validation failed (${errors.length} error(s))`);
    process.exit(1);
  }
  const { charts } = buildCharts(ROOT, { write: false });
  const chartDir = path.join(ROOT, 'bench', 'results', 'charts');
  for (const [name, expected] of Object.entries(charts)) {
    const abs = path.join(chartDir, name);
    if (!fs.existsSync(abs)) {
      console.error(`✗ missing chart: bench/results/charts/${name} (run npm run bench:build)`);
      process.exit(1);
    }
    const actual = fs.readFileSync(abs, 'utf8');
    if (actual !== expected) {
      console.error(`✗ stale chart: bench/results/charts/${name} (run npm run bench:build)`);
      process.exit(1);
    }
  }
  console.log(`✓ BM-Bench ledger & charts valid (${path.relative(ROOT, ledgerPath)})`);
}

function cmdBuild() {
  const { ledger } = loadCurrentLedger();
  const errors = validateLedger(ledger);
  if (errors.length) {
    for (const e of errors) console.error('✗', e);
    process.exit(1);
  }
  const { charts, perfStats, layoutFixtureCount } = buildCharts(ROOT, { write: true });
  console.log(`✓ Generated ${Object.keys(charts).length} SVG charts in bench/results/charts/`);
  console.log(`  perf-ledger: ${perfStats.totalRows} probes / ${perfStats.hostCount} hosts | layout fixtures: ${layoutFixtureCount}`);
}

function cmdStatus() {
  const { ledger } = loadCurrentLedger();
  const perfStats = summarizePerfLedger(ROOT);
  const layoutFixtureCount = fs.readdirSync(path.join(ROOT, 'test', 'layout', 'fixtures'))
    .filter((f) => f.endsWith('.html')).length;
  console.log(`BM-Bench ${ledger.benchVersion} · App v${ledger.appVersion} (${ledger.generatedOn})`);
  console.log(`Composite score: ${ledger.compositeScore} (by design: never blended across tracks)`);
  console.log(`Live endpoint ledger: ${perfStats.totalRows} probes across ${perfStats.hostCount} hosts (${perfStats.verdicts.adopted} adopted / ${perfStats.verdicts.rejected} rejected)`);
  console.log(`Layout fixtures: ${layoutFixtureCount}`);
  console.log('');
  for (const [id, s] of Object.entries(ledger.suites)) {
    console.log(`- ${id} [${s.status}] (${s.tracks.join(', ')} · ${s.provenance} · humanAudit=${s.humanAuditCount}): ${s.summary}`);
  }
}

const cmd = process.argv[2] || 'status';
if (cmd === 'validate') cmdValidate();
else if (cmd === 'build') cmdBuild();
else if (cmd === 'status') cmdStatus();
else {
  console.error('Usage: node eval/bench/cli.js <validate|build|status>');
  process.exit(2);
}
