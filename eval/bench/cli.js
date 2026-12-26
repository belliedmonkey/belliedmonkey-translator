#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const {
  ROOT,
  validateLedger,
  validateModelSimulLedger,
  validateQuarantineRegistry,
  validateEvalHardeningLedger,
  auditSaturationSummary,
  checkTextHygiene,
  resolveActiveLedgerPath,
} = require('./validate.js');
const { buildCharts, summarizePerfLedger } = require('./report/build-scorecards.js');
const HeadroomAndHeatmap = require('./headroom-and-heatmap.js');
const DiffVersions = require('./report/diff-versions.js');
const ExportSiteData = require('./report/export-site-data.js');
const MarketingKit = require('./report/build-marketing-kit.js');
const ExportPng = require('./report/export-png.js');
const CandidateModel = require('./runners/candidate-model.js');
const Preflight = require('./preflight.js');

function loadCurrentLedger(rootDir = ROOT) {
  const pkgVersion = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')).version;
  const ledgerPath = resolveActiveLedgerPath(rootDir);
  return {
    pkgVersion,
    ledgerPath,
    ledger: JSON.parse(fs.readFileSync(ledgerPath, 'utf8')),
  };
}

function cmdValidate(rootDir = ROOT, args = []) {
  const { ledger, ledgerPath } = loadCurrentLedger(rootDir);
  const errors = validateLedger(ledger, rootDir);

  // Check frozen historical baseline exists & passes hygiene
  const historyBaseline = path.join(rootDir, 'bench', 'results', 'history', 'v1.23.6.json');
  if (!fs.existsSync(historyBaseline)) {
    errors.push('missing frozen history baseline: bench/results/history/v1.23.6.json');
  } else {
    try {
      const histRaw = fs.readFileSync(historyBaseline, 'utf8');
      const hist = JSON.parse(histRaw);
      if (hist.schema !== 'belliedmonkey.bm-bench.v1') {
        errors.push('bench/results/history/v1.23.6.json: invalid schema');
      }
      if (hist.compositeScore !== null) {
        errors.push('bench/results/history/v1.23.6.json: compositeScore must be null');
      }
      errors.push(...checkTextHygiene(histRaw, 'history/v1.23.6.json'));
    } catch (e) {
      errors.push(`bench/results/history/v1.23.6.json: invalid JSON (${e.message})`);
    }
  }

  // Check SVG scorecards freshness
  const { charts } = buildCharts(rootDir, { write: false });
  const chartDir = path.join(rootDir, 'bench', 'results', 'charts');
  for (const [name, expected] of Object.entries(charts)) {
    const abs = path.join(chartDir, name);
    if (!fs.existsSync(abs)) {
      errors.push(`missing chart: bench/results/charts/${name} (run npm run bench:build)`);
      continue;
    }
    const actual = fs.readFileSync(abs, 'utf8');
    if (actual !== expected) {
      errors.push(`stale chart: bench/results/charts/${name} (run npm run bench:build)`);
    }
  }

  const m5Path = path.join(rootDir, 'bench', 'results', 'models', 'model-simul-v1.json');
  if (fs.existsSync(m5Path)) {
    const m5 = JSON.parse(fs.readFileSync(m5Path, 'utf8'));
    errors.push(...validateModelSimulLedger(m5, rootDir));
  }

  const quarantinePath = path.join(rootDir, 'eval', 'bench', 'datasets', 'quarantined-items.json');
  if (fs.existsSync(quarantinePath)) {
    const q = JSON.parse(fs.readFileSync(quarantinePath, 'utf8'));
    errors.push(...validateQuarantineRegistry(q, rootDir));
  }

  const hardeningPath = path.join(rootDir, 'bench', 'results', 'eval-hardening-v1.json');
  if (fs.existsSync(hardeningPath)) {
    const h = JSON.parse(fs.readFileSync(hardeningPath, 'utf8'));
    errors.push(...validateEvalHardeningLedger(h, rootDir));
  }

  // Check dual-site JSON bundles freshness & strict China compliance
  const siteErrors = ExportSiteData.checkSiteData(rootDir);
  errors.push(...siteErrors);

  if (args.includes('--check-saturation') || args.includes('--strict-saturation')) {
    const sat = auditSaturationSummary(rootDir);
    if (sat.historicalSaturated.length > 0) {
      console.log(`ℹ saturation audit: ${sat.historicalSaturated.length} historical ceiling slice(s) flagged (${sat.historicalSaturated.map((s) => s.suiteId).join(', ')})`);
    }
    if (sat.activeSaturated.length > 0) {
      const msg = `saturation audit: ${sat.activeSaturated.length} active suite(s) saturated (${sat.activeSaturated.map((s) => s.suiteId).join(', ')})`;
      if (args.includes('--strict-saturation')) errors.push(msg);
      else console.log(`⚠ ${msg}`);
    }
  }

  if (errors.length) {
    for (const e of errors) console.error('✗', e);
    console.error(`BM-Bench validation failed (${errors.length} error(s))`);
    process.exit(1);
  }
  console.log(`✓ BM-Bench ledger, history baseline, SVG charts & dual-site bundles valid (${path.relative(rootDir, ledgerPath)})`);
}

function cmdBuild(rootDir = ROOT) {
  const { ledger } = loadCurrentLedger(rootDir);
  const errors = validateLedger(ledger, rootDir);
  if (errors.length) {
    for (const e of errors) console.error('✗', e);
    process.exit(1);
  }
  const { charts, perfStats, layoutFixtureCount } = buildCharts(rootDir, { write: true });
  console.log(`✓ Generated ${Object.keys(charts).length} SVG charts in bench/results/charts/`);
  console.log(`  perf-ledger: ${perfStats.totalRows} probes / ${perfStats.hostCount} hosts | layout fixtures: ${layoutFixtureCount}`);
}

function cmdStatus(rootDir = ROOT) {
  const { ledger } = loadCurrentLedger(rootDir);
  const perfStats = summarizePerfLedger(rootDir);
  const layoutFixtureCount = fs.readdirSync(path.join(rootDir, 'test', 'layout', 'fixtures'))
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
    const abs = path.join(rootDir, rel);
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
  const m5 = readOpt('bench/results/models/model-simul-v1.json');
  if (m5 && m5.m5a_dedicatedTextMt && m5.m5b_realtimeSimulMtAndS2s) {
    p2Lines.push(`  BM-Model M5 Dedicated MT x SimulMT x S2S (model-simul-v1.json): M5a=${m5.m5a_dedicatedTextMt.liveModels.length} live + ${m5.m5a_dedicatedTextMt.archivalOnDeviceControls.length} archival (${m5.dataset.itemCount} items, 6 pairs), M5b=${m5.m5b_realtimeSimulMtAndS2s.entries.length} entries, cost=$${m5.costUsd}, semanticHumanReview=${m5.semanticHumanReview}`);
  }
  if (p2Lines.length) {
    console.log('\nPhase 2 Detailed Result Ledgers:');
    for (const ln of p2Lines) console.log(ln);
  }

  const histExists = fs.existsSync(path.join(rootDir, 'bench', 'results', 'history', 'v1.23.6.json'));
  const siteGlobal = fs.existsSync(path.join(rootDir, 'bench', 'results', 'site', 'bm-bench-global.json'));
  const siteChina = fs.existsSync(path.join(rootDir, 'bench', 'results', 'site', 'bm-bench-china.json'));
  console.log('\nPhase 3 Toolchain Status:');
  console.log(`  History baseline (v1.23.6.json): ${histExists ? 'present' : 'missing'}`);
  console.log(`  Dual-site bundles (global / china): ${siteGlobal ? 'present' : 'missing'} / ${siteChina ? 'present' : 'missing'}`);
}

async function runCli(argv = process.argv.slice(2), rootDir = ROOT) {
  const cmd = argv[0] || 'status';
  const rest = argv.slice(1);
  if (cmd === 'validate') return cmdValidate(rootDir, rest);
  if (cmd === 'build') return cmdBuild(rootDir);
  if (cmd === 'status') return cmdStatus(rootDir);
  if (cmd === 'headroom') {
    const code = HeadroomAndHeatmap.main(rest, rootDir);
    if (code !== 0) process.exit(code);
    return;
  }
  if (cmd === 'diff') return DiffVersions.main(rest, rootDir);
  if (cmd === 'site-data') return ExportSiteData.main(rest, rootDir);
  if (cmd === 'marketing') return MarketingKit.main(rest, rootDir);
  if (cmd === 'model') return CandidateModel.main(rest, rootDir);
  if (cmd === 'export-png') return ExportPng.main(rest);
  if (cmd === 'preflight') return Preflight.main(rest, rootDir);
  console.error('Usage: node eval/bench/cli.js <validate|build|status|headroom|diff|site-data|marketing|model|export-png|preflight> [options]');
  process.exit(2);
}

if (require.main === module) {
  runCli().catch((e) => {
    console.error('✗', e && e.message ? e.message : e);
    process.exit(1);
  });
}

module.exports = {
  loadCurrentLedger,
  cmdValidate,
  cmdBuild,
  cmdStatus,
  runCli,
};
