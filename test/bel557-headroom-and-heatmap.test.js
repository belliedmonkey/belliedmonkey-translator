// test/bel557-headroom-and-heatmap.test.js — BEL-557 Part B unit tests:
// BM-Bench Saturation Detector, Pilot Headroom Gate, Shrinking Time-Budget Pareto Cutoff,
// Scale/Noise Degradation Matrix & Deterministic Heatmap SVG grounded in real repo ledgers.
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq } = require('./harness');
const Headroom = require('../eval/bench/headroom-and-heatmap.js');
const { checkTextHygiene, auditSaturationSummary } = require('../eval/bench/validate.js');

const ROOT = path.join(__dirname, '..');

describe('BM-Bench BEL-557 — Saturation Detector & Pilot Headroom Gate (Principle 5)', () => {
  test('detectSaturation catches real historical M2b v1 3-way 100% ceiling and distinguishes M2b v2 Real-SA & M3 5 dB', () => {
    const nf1 = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench/results/models/model-mt-nonfleurs-v1.json'), 'utf8'));
    const nf2 = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench/results/models/model-mt-nonfleurs-v2.json'), 'utf8'));
    const asr = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench/results/models/model-asr-v1.json'), 'utf8'));

    const satV1 = Headroom.detectSaturation(
      nf1.models.map((m) => ({ id: m.id, score: m.overall.score })),
      { suiteId: 'M2b_v1_synthetic', metricType: 'pass_rate', minModels: 3 },
    );
    eq(satV1.saturated, true);
    eq(satV1.saturatedCount, 3);
    eq(satV1.totalModels, 4);
    eq(satV1.topClusterSpreadPp, 0);
    eq(satV1.headroomStatus, 'saturated_needs_headroom');

    const satV2 = Headroom.detectSaturation(
      nf2.models.map((m) => ({ id: m.id, score: m.overall.score })),
      { suiteId: 'M2b_v2_realSA', metricType: 'pass_rate', minModels: 3 },
    );
    eq(satV2.saturated, false);
    eq(satV2.saturatedCount, 0);
    eq(satV2.headroomStatus, 'healthy_headroom');
    ok(satV2.maxSpreadPp >= 15, `expected real M2b v2 spread >= 15pp, got ${satV2.maxSpreadPp}`);

    // Real M3 5 dB noisy ASR is NOT saturated; M3 vol58 (4/8 at 0.0%) IS saturated
    const m3Snr5Rows = asr.engines
      .filter((e) => e.status === 'measured')
      .map((e) => ({
        id: e.id,
        errorRatePct: (e.buckets.B3_snr_noise_ladder.en.snr5.ratePct + e.buckets.B3_snr_noise_ladder.zh.snr5.ratePct) / 2,
      }));
    const satM3Snr5 = Headroom.detectSaturation(m3Snr5Rows, {
      suiteId: 'M3_snr5',
      metricType: 'error_rate',
      minModels: 3,
    });
    eq(satM3Snr5.saturated, false);
    eq(satM3Snr5.saturatedCount, 0);
    eq(satM3Snr5.headroomStatus, 'healthy_headroom');

    const repoAudit = auditSaturationSummary(ROOT);
    ok(repoAudit.summary.totalAudited >= 12, 'expected >= 12 audited real ledger slices');
    ok(repoAudit.summary.saturatedSuiteIds.includes('M2b_v1_synthetic'), 'audit must flag M2b_v1_synthetic');
    ok(repoAudit.summary.saturatedSuiteIds.includes('M4_TTS_v2_enWer'), 'audit must flag M4_TTS_v2_enWer');
    ok(!repoAudit.summary.saturatedSuiteIds.includes('M2b_v2_realSA'), 'M2b_v2_realSA must remain non-saturated');
    ok(!repoAudit.summary.saturatedSuiteIds.includes('m3-asr-noise-degradation:snr5'), 'M3 snr5 must remain non-saturated');
  });

  test('evaluatePilotHeadroom blocks tasks missing difficulty levers or with 0 reference failures, and passes valid pilots', () => {
    const missingLever = Headroom.evaluatePilotHeadroom({
      suiteId: 'pilot-missing-lever',
      tasks: [
        {
          id: 't1',
          difficultyLevers: [],
          referenceResults: [{ modelId: 'deepseek-v4-flash', pass: false }],
        },
      ],
    });
    eq(missingLever.pass, false);
    eq(missingLever.readyToScale, false);
    ok(missingLever.tasksMissingLevers.includes('t1'));

    const zeroHeadroom = Headroom.evaluatePilotHeadroom({
      suiteId: 'pilot-too-easy',
      tasks: [
        {
          id: 't1',
          difficultyLevers: ['noisy_snr'],
          referenceResults: [
            { modelId: 'deepseek-v4-flash', pass: true },
            { modelId: 'gemini-3.7-flash', pass: true },
          ],
        },
        {
          id: 't2',
          difficultyLevers: ['code_switch'],
          referenceResults: [
            { modelId: 'deepseek-v4-flash', pass: true },
            { modelId: 'gemini-3.7-flash', pass: true },
          ],
        },
      ],
    });
    eq(zeroHeadroom.pass, false);
    eq(zeroHeadroom.tasksWithReferenceFailures.length, 0);
    ok(zeroHeadroom.reasons.some((r) => r.includes('Zero/insufficient headroom')));

    const validPilot = Headroom.evaluatePilotHeadroom({
      suiteId: 'pilot-valid-v1',
      tasks: [
        {
          id: 't1',
          difficultyLevers: ['low_volume', 'code_switch'],
          referenceResults: [
            { modelId: 'deepseek-v4-flash', pass: false },
            { modelId: 'gemini-3.7-flash', pass: true },
          ],
        },
        {
          id: 't2',
          difficultyLevers: ['long_stream', 'noisy_snr'],
          referenceResults: [
            { modelId: 'deepseek-v4-flash', pass: true },
            { modelId: 'gemini-3.7-flash', pass: true },
          ],
        },
      ],
    }, { requireKnownLevers: true });
    eq(validPilot.pass, true);
    eq(validPilot.readyToScale, true);
    eq(validPilot.tasksWithLeversCount, 2);
    eq(validPilot.tasksWithReferenceFailures.length, 1);
    eq(validPilot.reasons.length, 0);
  });
});

describe('BM-Bench BEL-557 — Shrinking Time-Budget Pareto & Degradation Heatmap SVG (Essay 7)', () => {
  test('computeTimeBudgetCurve detects real latency-budget Pareto crossover on M2b Real-SA v2', () => {
    const tb = Headroom.loadM2bTimeBudgetCurve(ROOT, [800, 1200, 1500, 2000, 2500, 3500]);
    ok(tb && Array.isArray(tb.series) && tb.series.length === 4, 'expected 4 models in M2b Real-SA v2');
    eq(tb.hasCrossover, true);

    const at1500 = tb.leadersByBudget.find((b) => b.budgetMs === 1500);
    const at2500 = tb.leadersByBudget.find((b) => b.budgetMs === 2500);
    const at3500 = tb.leadersByBudget.find((b) => b.budgetMs === 3500);
    const unlimited = tb.leadersByBudget.find((b) => b.budgetMs === null);

    // At tight interactive budgets (<= 1500ms and <= 2500ms), fast deepseek-v4-flash leads
    eq(at1500.winnerModelId, 'deepseek-v4-flash');
    eq(at2500.winnerModelId, 'deepseek-v4-flash');
    ok(at1500.passRatePct >= 60, `expected deepseek <=1500ms >= 60%, got ${at1500.passRatePct}`);

    // At 3500ms qwen3.8-max overtakes, and at Unlimited gemini-3.7-flash wins
    eq(at3500.winnerModelId, 'dashscope-qwen3.8-max');
    eq(unlimited.winnerModelId, 'openrouter-gemini-3.7-flash');
    ok(tb.crossovers.length >= 2, `expected >= 2 Pareto crossovers, got ${tb.crossovers.length}`);
  });

  test('buildDegradationMatrix & renderDegradationHeatmapSvg render valid deterministic dark-theme XML SVG', () => {
    const m2 = Headroom.loadM2ContractMatrix(ROOT);
    const m3 = Headroom.loadM3NoiseDegradationMatrix(ROOT);
    ok(m2 && m2.rows.length === 9 && m2.stages.length === 3, 'M2 contract matrix must cover 9 models x 3 contracts');
    ok(m3 && m3.rows.length === 8 && m3.stages.length === 6, 'M3 noise matrix must cover 8 measured engines x 6 stages');
    eq(m2.provenance, 'self-measured');
    eq(m3.provenance, 'self-measured');

    // Standalone heatmap SVG
    const svgSingle = Headroom.renderDegradationHeatmapSvg(m3);
    ok(svgSingle.startsWith('<svg ') && svgSingle.trim().endsWith('</svg>'), 'standalone heatmap must be valid SVG');
    ok(svgSingle.includes('#191513') && svgSingle.includes('SAT!'), 'standalone heatmap must use dark palette and SAT badge');
    eq(checkTextHygiene(svgSingle, 'standalone-heatmap.svg').length, 0);

    // Combined committed scorecard SVG
    const analysis = Headroom.analyzeRepoLedgers(ROOT);
    const svgCombined = Headroom.renderRepoHeadroomAndHeatmapSvg(analysis);
    ok(svgCombined.startsWith('<svg ') && svgCombined.trim().endsWith('</svg>'), 'combined SVG must be valid XML');
    ok(svgCombined.includes('M3 ASR Noise &amp; Duration Ladder'), 'combined SVG must include escaped M3 panel title');
    ok(svgCombined.includes('M2b Real-SA v2 Shrinking Time-Budget Pareto'), 'combined SVG must include time-budget panel');
    ok(svgCombined.includes('SATURATION AUDIT:'), 'combined SVG must include saturation audit callout');
    eq(checkTextHygiene(svgCombined, 'bm-bench-degradation-heatmap.svg').length, 0);

    const committedPath = path.join(ROOT, 'bench/results/charts/bm-bench-degradation-heatmap.svg');
    ok(fs.existsSync(committedPath), 'missing committed bench/results/charts/bm-bench-degradation-heatmap.svg');
    eq(fs.readFileSync(committedPath, 'utf8'), svgCombined, 'committed heatmap SVG drifted from deterministic builder');
  });
});
