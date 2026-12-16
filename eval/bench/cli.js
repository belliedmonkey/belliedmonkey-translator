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

  const readOpt = (rel) => {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) return null;
    try { return JSON.parse(fs.readFileSync(abs, 'utf8')); } catch (_) { return null; }
  };

  const p2Lines = [];
  const web = readOpt('bench/results/web-v1.json');
  if (web && web.summary) {
    p2Lines.push(`  BM-Web (web-v1.json): steady 60s hit=${web.summary.steadyPreTranslationHitRateFastPct}%/${web.summary.steadyPreTranslationHitRateMediumPct}%, seekRecovery=${web.summary.seekJumpRecoveryFastMs}ms, silentDrops=${web.summary.totalSilentDrops}, lineBudget=${web.summary.lineBudgetCompliancePct}% (${web.summary.totalRenderedLineChecks} checks), layout=${web.summary.layoutFixtureCount}/45, cost=$${web.costUsd}`);
  }
  const docs = readOpt('bench/results/docs-v1.json');
  if (docs && docs.translationPass) {
    const tp = docs.translationPass;
    p2Lines.push(`  BM-Docs (docs-v1.json): extract=${docs.frozenSet.liveVerifiedDocs}/${docs.frozenSet.totalCatalogDocs} docs (${docs.extraction.totalExtractedUnits} units), live MT (${tp.modelId})=${tp.translatedOkCount}/${tp.sampleCount} (${tp.unitCountParityPct}% parity, cells=${tp.tableCellAlignmentPct}%, lists=${tp.listMarkerPreservationPct}%, entityNoFail=${tp.entityCheckNoFailPct}%, cost=$${tp.costUsd}, semanticHumanReview=${docs.semanticHumanReview})`);
  }
  const tts = readOpt('bench/results/models/model-tts-v1.json');
  if (tts && Array.isArray(tts.channels)) {
    const liveOk = tts.channels.filter((c) => c.callsOk > 0).length;
    p2Lines.push(`  BM-Model M4 TTS (model-tts-v1.json): ${liveOk}/${tts.channels.length} channels ok (${(tts.probedUnavailable || []).length} unavailable), cost=$${tts.costLedgerUsd.totalUsd}, mosHumanReview=${tts.mosHumanReview}`);
  }
  const nf = readOpt('bench/results/models/model-mt-nonfleurs-v1.json');
  if (nf && nf.hypothesisResult) {
    p2Lines.push(`  BM-Model M2b Non-FLEURS Control (model-mt-nonfleurs-v1.json): ${nf.protocol.modelsEvaluated} models x ${nf.dataset.itemCount} items x N=${nf.protocol.repeatsPerItem} (${nf.asrSource}), verdict=${nf.hypothesisResult.verdictCode}, cost=$${nf.costLedgerUsd.totalUsd}, semanticHumanReview=${nf.semanticHumanReview}`);
  }
  if (p2Lines.length) {
    console.log('\nPhase 2 Detailed Result Ledgers:');
    for (const ln of p2Lines) console.log(ln);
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
