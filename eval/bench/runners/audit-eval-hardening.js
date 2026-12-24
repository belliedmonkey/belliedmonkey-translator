#!/usr/bin/env node
'use strict';
// eval/bench/runners/audit-eval-hardening.js — Zero-cost offline replay of BM-Bench
// archived ledgers for BEL-530 (Pass^k consecutive reliability, N=100 session
// snowball risk, bidirectional FP/FN judge calibration, 6-tuple decision cards,
// quarantined-items registry, and single-variable harness ablation verification).
//
// Zero network calls, $0.00 API spend, $0.00 free credit spend.
// Usage:
//   node eval/bench/runners/audit-eval-hardening.js          # regenerate bench/results/eval-hardening-v1.json
//   node eval/bench/runners/audit-eval-hardening.js --stdout # print summary without writing

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const ReproAgg = require(path.join(ROOT, 'docs', 'qa', 'checks', 'repro-aggregate.js'));
const ReconcileAudit = require(path.join(__dirname, 'reconcile-audit.js'));

function round4(v) { return Math.round(v * 1e4) / 1e4; }
function pct(v) { return v === null || v === undefined ? null : Math.round(v * 1000) / 10; }

function replayNonFleursV2(rootDir = ROOT) {
  const filePath = path.join(rootDir, 'bench', 'results', 'models', 'model-mt-nonfleurs-v2.json');
  const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const rows = [];
  for (const m of data.models) {
    const items = (m.items || []).map((it) => ({
      itemId: it.itemId,
      judged: it.judged,
      passCount: it.passCount,
      passRate: it.passRate,
      passPowK: it.judged > 0 ? it.passCount === it.judged : null,
      passAtK: it.judged > 0 ? it.passCount > 0 : null,
      unstable: Boolean(it.unstable),
      unanimous: it.judged > 0 && (it.passCount === it.judged || it.passCount === 0),
    }));
    const agg = ReproAgg.aggregateRun(items);
    const errRate = 1 - agg.score;
    const snowball100 = ReproAgg.sessionSnowballRisk(errRate, 100);
    rows.push({
      id: m.id,
      label: m.label,
      items: agg.items,
      repeats: data.protocol.repeatsPerItem,
      meanPassRatePct: pct(agg.score),
      passPowKPct: pct(agg.passPowK),
      passAtKPct: pct(agg.passAtK),
      gapMeanMinusPassPowKPp: round4((agg.score - agg.passPowK) * 100),
      unstableCount: agg.unstableItems.length,
      unstableItems: agg.unstableItems,
      latencyP50Ms: m.latencyMs.p50,
      costUsdPer10kChars: m.cost.usdPer10kChars,
      entityFailRatePct: m.entityCheck.failRatePct,
      session100FailureProbPct: pct(snowball100.atLeastOneFailureProb),
      sixTupleCard: {
        taskSuccessPct: pct(agg.score),
        consecutivePassPowKPct: pct(agg.passPowK),
        unitCostUsdPer10kChars: m.cost.usdPer10kChars,
        latencyP50Ms: m.latencyMs.p50,
        sideEffects: {
          entityFailRatePct: m.entityCheck.failRatePct,
          formatOkPct: m.formatOkPct,
          thinkingTokensTotal: m.thinkingTokensTotal,
        },
        humanFallbackNote: `semanticHumanReview=${data.semanticHumanReview} (calibrated dual judges; blind human audit pending)`,
      },
    });
  }
  const byMean = [...rows].sort((a, b) => b.meanPassRatePct - a.meanPassRatePct).map((r) => r.id);
  const byPassPowK = [...rows].sort((a, b) => b.passPowKPct - a.passPowKPct || b.meanPassRatePct - a.meanPassRatePct).map((r) => r.id);
  return {
    sourceLedger: 'bench/results/models/model-mt-nonfleurs-v2.json',
    datasetId: data.dataset.id,
    repeatsPerItem: data.protocol.repeatsPerItem,
    provenance: 'self-measured-offline-replay',
    rankByMeanPassRate: byMean,
    rankByPassPowK: byPassPowK,
    rankChangedUnderPassPowK: JSON.stringify(byMean) !== JSON.stringify(byPassPowK),
    models: rows,
  };
}

function replayM2FromCache(rootDir = ROOT) {
  const mtPath = path.join(rootDir, 'bench', 'results', 'models', 'model-mt-v1.json');
  const dsPath = path.join(rootDir, 'eval', 'bench', 'datasets', 'model-mt-public-v1.json');
  const mt = JSON.parse(fs.readFileSync(mtPath, 'utf8'));
  const ds = JSON.parse(fs.readFileSync(dsPath, 'utf8'));
  const cacheDir = path.join(ReconcileAudit.resolveMainRepoRoot(), '.local', 'bm-bench-m2-cache');
  if (!fs.existsSync(path.join(cacheDir, 'translations')) || !fs.existsSync(path.join(cacheDir, 'judges'))) {
    return null;
  }

  const rows = [];
  for (const m of mt.models) {
    const modelDir = path.join(cacheDir, 'translations', m.id);
    if (!fs.existsSync(modelDir)) continue;
    const itemAggs = [];
    for (const item of ds.items) {
      const samples = [];
      for (let rep = 1; rep <= mt.repeatsPerItem; rep++) {
        const recPath = path.join(modelDir, `${item.id}__r${rep}.json`);
        if (!fs.existsSync(recPath)) {
          samples.push(null);
          continue;
        }
        const rec = JSON.parse(fs.readFileSync(recPath, 'utf8'));
        if (!rec.ok || !rec.formatOk || !rec.candidateSha256) {
          samples.push({ complete: true, pass: false, failed: { format: [rec.formatReason || 'call_or_format_fail'] } });
          continue;
        }
        const hash16 = rec.candidateSha256.slice(0, 16);
        const jaPath = path.join(cacheDir, 'judges', 'judge-a', `${item.id}__${hash16}.json`);
        const jbPath = path.join(cacheDir, 'judges', 'judge-b', `${item.id}__${hash16}.json`);
        if (!fs.existsSync(jaPath) || !fs.existsSync(jbPath)) {
          samples.push(null);
          continue;
        }
        const ja = JSON.parse(fs.readFileSync(jaPath, 'utf8'));
        const jb = JSON.parse(fs.readFileSync(jbPath, 'utf8'));
        samples.push({ 'judge-a': ja.verdict, 'judge-b': jb.verdict });
      }
      const itAgg = ReproAgg.aggregateItem(samples);
      itAgg.itemId = item.id;
      itAgg.contract = item.contract;
      itemAggs.push(itAgg);
    }
    const overall = ReproAgg.aggregateRun(itemAggs);
    const byContract = {};
    for (const c of ['P_PAGE', 'P_CORRECT', 'P_SEG_PROMPT']) {
      const sub = ReproAgg.aggregateRun(itemAggs.filter((x) => x.contract === c));
      byContract[c] = {
        items: sub.items,
        meanPassRatePct: pct(sub.score),
        passPowKPct: pct(sub.passPowK),
        passAtKPct: pct(sub.passAtK),
      };
    }
    const pageScore = byContract.P_PAGE.meanPassRatePct / 100;
    const pageSnowball100 = ReproAgg.sessionSnowballRisk(1 - pageScore, 100);
    rows.push({
      id: m.id,
      label: m.label,
      items: overall.items,
      repeats: mt.repeatsPerItem,
      meanPassRatePct: pct(overall.score),
      recordedMeanPassRatePct: pct(m.overall.score),
      passPowKPct: pct(overall.passPowK),
      passAtKPct: pct(overall.passAtK),
      gapMeanMinusPassPowKPp: round4((overall.score - overall.passPowK) * 100),
      unstableCount: overall.unstableItems.length,
      pageP50Ms: m.latencyMs.pageP50,
      costUsdPer10kChars: m.cost.usdPer10kChars,
      entityFailRatePct: round4((m.deterministicChecks.entityFailRate || 0) * 100),
      formatCompliancePct: round4((m.formatComplianceRate || 0) * 100),
      page100ParagraphFailureProbPct: pct(pageSnowball100.atLeastOneFailureProb),
      byContract,
      sixTupleCard: {
        taskSuccessPct: pct(overall.score),
        consecutivePassPowKPct: pct(overall.passPowK),
        unitCostUsdPer10kChars: m.cost.usdPer10kChars,
        latencyPageP50Ms: m.latencyMs.pageP50,
        sideEffects: {
          entityFailRatePct: round4((m.deterministicChecks.entityFailRate || 0) * 100),
          formatCompliancePct: round4((m.formatComplianceRate || 0) * 100),
          reasoningTokens: m.cost.reasoningTokens,
        },
        humanFallbackNote: m.id === 'openrouter-gemini-helium'
          ? 'semanticHumanReview=0 (calibrated dual judges; incremental 2026-12-19)'
          : `semanticHumanReview=${mt.semanticHumanReview} (${mt.humanReviewProvenance})`,
      },
    });
  }
  const byMean = [...rows].sort((a, b) => b.meanPassRatePct - a.meanPassRatePct).map((r) => r.id);
  const byPassPowK = [...rows].sort((a, b) => b.passPowKPct - a.passPowKPct || b.meanPassRatePct - a.meanPassRatePct).map((r) => r.id);
  return {
    sourceLedger: 'bench/results/models/model-mt-v1.json',
    datasetId: mt.datasetId,
    repeatsPerItem: mt.repeatsPerItem,
    provenance: 'self-measured-offline-replay',
    rankByMeanPassRate: byMean,
    rankByPassPowK: byPassPowK,
    rankChangedUnderPassPowK: JSON.stringify(byMean) !== JSON.stringify(byPassPowK),
    maxGapMeanMinusPassPowKPp: Math.max(...rows.map((r) => r.gapMeanMinusPassPowKPp)),
    models: rows,
  };
}

function replayJudgeCalibrationBidirectional(rootDir = ROOT) {
  const csvPath = path.join(rootDir, 'docs', 'qa', 'experiments', 'bm-bench-m2-mt-pareto-20261216', 'human-audit.csv');
  const cacheDir = path.join(ReconcileAudit.resolveMainRepoRoot(), '.local', 'bm-bench-m2-cache');
  const keyPath = path.join(cacheDir, 'human-audit-key.json');
  if (!fs.existsSync(csvPath) || !fs.existsSync(keyPath)) return null;

  const rows = ReconcileAudit.loadAuditCsv(csvPath);
  const keys = JSON.parse(fs.readFileSync(keyPath, 'utf8'));
  const keyById = new Map(keys.map((k) => [k.auditId, k]));

  const recs = { dual: [], dualOrEntity: [], judgeA: [], judgeB: [] };
  for (const r of rows) {
    const refPass = r.human_pass === '1';
    const k = keyById.get(r.audit_id);
    const rec = JSON.parse(fs.readFileSync(path.join(cacheDir, 'translations', k.modelId, `${k.itemId}__r${k.rep}.json`), 'utf8'));
    const ja = JSON.parse(fs.readFileSync(path.join(cacheDir, 'judges', 'judge-a', `${k.itemId}__${rec.candidateSha256.slice(0, 16)}.json`), 'utf8'));
    const jb = JSON.parse(fs.readFileSync(path.join(cacheDir, 'judges', 'judge-b', `${k.itemId}__${rec.candidateSha256.slice(0, 16)}.json`), 'utf8'));
    const aPass = Object.values(ja.verdict.dimensions).every((v) => v.pass);
    const bPass = Object.values(jb.verdict.dimensions).every((v) => v.pass);
    const dualPass = aPass && bPass;
    const entFail = Boolean(rec.entityCheck && rec.entityCheck.status === 'fail');

    recs.dual.push({ id: r.audit_id, refPass, judgePass: dualPass });
    recs.dualOrEntity.push({ id: r.audit_id, refPass, judgePass: dualPass && !entFail });
    recs.judgeA.push({ id: r.audit_id, refPass, judgePass: aPass });
    recs.judgeB.push({ id: r.audit_id, refPass, judgePass: bPass });
  }

  return {
    sourceCsv: 'docs/qa/experiments/bm-bench-m2-mt-pareto-20261216/human-audit.csv',
    provenance: 'draft-derived-human-approved',
    semanticHumanReview: rows.length,
    evaluators: {
      dualBlindJudges: ReproAgg.auditJudgeBidirectional(recs.dual),
      dualJudgesOrEntityCheck: ReproAgg.auditJudgeBidirectional(recs.dualOrEntity),
      judgeAAlone: ReproAgg.auditJudgeBidirectional(recs.judgeA),
      judgeBAlone: ReproAgg.auditJudgeBidirectional(recs.judgeB),
    },
  };
}

function replayRealtimeSnowball(rootDir = ROOT) {
  const ledgerPath = path.join(rootDir, 'bench', 'results', 'v1.23.6.json');
  const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const rt = ledger.suites['BM-Realtime'].metrics;
  const project = (metricKey, label) => {
    const m = rt[metricKey];
    const before = ReproAgg.sessionSnowballRisk(m.before / 100, 100);
    const after = ReproAgg.sessionSnowballRisk(m.after / 100, 100);
    return {
      metric: metricKey,
      label,
      perUtteranceBeforePct: m.before,
      perUtteranceAfterPct: m.after,
      session100FailProbBeforePct: pct(before.atLeastOneFailureProb),
      session100FailProbAfterPct: pct(after.atLeastOneFailureProb),
      deltaSession100Pp: round4((after.atLeastOneFailureProb - before.atLeastOneFailureProb) * 100),
    };
  };
  return {
    sourceLedger: 'bench/results/v1.23.6.json',
    turnsAssumed: 100,
    note: 'Even low single-utterance rates compound over a 100-utterance live session via 1 - (1 - p)^100.',
    projections: [
      project('dropRatePct', 'Silent/emitted utterance drop'),
      project('badCutRatePct', 'Premature mid-clause bad cut'),
      project('fallbackRatePct', 'Unrepaired fallback'),
      project('dupRatePct', 'Duplicate utterance emission'),
    ],
  };
}

function buildHarnessAblationCaseStudy() {
  // Real measured BEL-386 single-variable ablation (narrowing openrouter-thinking prefix
  // on google/gemini-3.1-flash-lite): cost dropped $0.0248 -> $0.0109/10k (-56%),
  // P50 latency dropped -32%, thinking tokens 5,535 -> 0 with non-negative quality.
  const bel386ThinkingFix = ReproAgg.evaluateHarnessAblation(
    { passPowK: 0.666667, score: 0.740741, costUsd: 0.0248, latencyMs: 1786 },
    { passPowK: 0.666667, score: 0.740741, costUsd: 0.0109, latencyMs: 1214 },
  );
  // Counter-example demonstrating the anti-HarnessTax rejection gate (2.1x cost, +2pp gain -> reject).
  const harnessTaxCounterexample = ReproAgg.evaluateHarnessAblation(
    { passPowK: 0.75, score: 0.80, costUsd: 0.01, latencyMs: 1000 },
    { passPowK: 0.77, score: 0.82, costUsd: 0.021, latencyMs: 2100 },
  );
  return {
    gateRule: 'Fix model + corpus and toggle ONE prompt/harness/skill change. Reject if Pass^k regresses OR cost > 1.5x with Pass^k gain < +5 pp.',
    measuredBel386PrefixFix: {
      evidenceDoc: 'docs/qa/experiments/bel386-provider-fixes-20261216/REPORT.md',
      result: bel386ThinkingFix,
    },
    syntheticHarnessTaxGuardCheck: {
      provenance: 'unit-guard-example',
      result: harnessTaxCounterexample,
    },
  };
}

function buildReport(rootDir = ROOT) {
  const quarantinePath = path.join(rootDir, 'eval', 'bench', 'datasets', 'quarantined-items.json');
  const quarantine = JSON.parse(fs.readFileSync(quarantinePath, 'utf8'));
  const m2b = replayNonFleursV2(rootDir);
  const m2 = replayM2FromCache(rootDir);
  const judgeCalib = replayJudgeCalibrationBidirectional(rootDir);
  const rtSnowball = replayRealtimeSnowball(rootDir);
  const ablation = buildHarnessAblationCaseStudy();

  return {
    schema: 'belliedmonkey.bm-bench-eval-hardening.v1',
    generatedOn: '2026-12-24',
    issue: 'BEL-530',
    provenance: 'self-measured-offline-replay',
    compositeScore: null,
    freeCreditSpendUsd: 0,
    apiSpendUsd: 0,
    protocolsAdopted: {
      releaseGate: '7-dimension all-pass binary checklist + $0 deterministic entity-check.js (one-strike veto; never blended 1-5 mean)',
      subjectiveTieBreaker: 'Post-gate blind Pairwise comparison with mandatory A/B order swap (minConsistency >= 85%, position-biased flips discarded)',
      reliabilityMetric: 'Pass^k (all k repeats passing per item) reported alongside mean passRate +/- SE and N=100 session snowball risk 1-(1-p)^100',
      judgeCalibration: 'Stratified bidirectional audit reporting both ground-truth (False-Pass on defects, False-Fail on passes) and verdict-stratum error rates',
      corpusHygiene: 'eval/bench/datasets/quarantined-items.json machine-checked by eval/bench/validate.js',
      harnessAblationGate: 'Single-variable ablation at fixed model/corpus; reject_harness_tax if costRatio > 1.5x and deltaPassPowK < +5 pp',
    },
    m2_9ModelPassPow3Replay: m2,
    m2b_nonFleursV2PassPow2Replay: m2b,
    judgeCalibrationBidirectional40: judgeCalib,
    realtime100UtteranceSnowball: rtSnowball,
    harnessAblationGate: ablation,
    quarantinedItemsSummary: {
      registryPath: 'eval/bench/datasets/quarantined-items.json',
      entryCount: quarantine.entries.length,
      entries: quarantine.entries.map((e) => ({ id: e.id, datasetId: e.datasetId, status: e.status, itemCount: e.itemIds.length })),
    },
  };
}

function main(argv) {
  const report = buildReport(ROOT);
  const outPath = path.join(ROOT, 'bench', 'results', 'eval-hardening-v1.json');
  if (argv.includes('--stdout')) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`Wrote ${path.relative(ROOT, outPath)}`);
  if (report.m2_9ModelPassPow3Replay) {
    console.log('M2 9-model mean vs Pass^3:');
    for (const m of report.m2_9ModelPassPow3Replay.models) {
      console.log(`  ${m.id}: mean=${m.meanPassRatePct}% | Pass^3=${m.passPowKPct}% (gap -${m.gapMeanMinusPassPowKPp}pp) | Pass@3=${m.passAtKPct}% | unstable=${m.unstableCount}`);
    }
    console.log('  Rank changed under Pass^3:', report.m2_9ModelPassPow3Replay.rankChangedUnderPassPowK);
  }
  console.log('M2b v2 4-model mean vs Pass^2:');
  for (const m of report.m2b_nonFleursV2PassPow2Replay.models) {
    console.log(`  ${m.id}: mean=${m.meanPassRatePct}% | Pass^2=${m.passPowKPct}% (gap -${m.gapMeanMinusPassPowKPp}pp) | unstable=${m.unstableCount}`);
  }
  if (report.judgeCalibrationBidirectional40) {
    const d = report.judgeCalibrationBidirectional40.evaluators.dualBlindJudges;
    const de = report.judgeCalibrationBidirectional40.evaluators.dualJudgesOrEntityCheck;
    console.log(`Judge 40-item bidirectional: dual False-Pass=${d.fn}/${d.trueDefects} (${pct(d.falsePassRateOnDefects)}%), False-Fail=${d.fp}/${d.truePasses} (${pct(d.falseFailRateOnPasses)}%) | w/ entity-check False-Pass=${de.fn}/${de.trueDefects} (${pct(de.falsePassRateOnDefects)}%)`);
  }
}

module.exports = {
  replayNonFleursV2,
  replayM2FromCache,
  replayJudgeCalibrationBidirectional,
  replayRealtimeSnowball,
  buildHarnessAblationCaseStudy,
  buildReport,
};
if (require.main === module) main(process.argv.slice(2));
