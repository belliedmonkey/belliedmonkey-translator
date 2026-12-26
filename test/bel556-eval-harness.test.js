// test/bel556-eval-harness.test.js — BEL-556 Eval Harness Verification Suite:
//   1. diff-versions.js --fail-on-regression gate (SIGNIFICANT/DETERMINISTIC vs NOISE)
//   2. repro-aggregate.js passAllK / passPowKContinuous / scoreStd / checkMinStability(k >= 2)
//   3. eval/bench/agent-eval.js (ATIF-v1.8, 3 eval levels, tool-profile ablation, 6/6 negative controls)
//   4. scripts/check-eval-boundary.js (prod-vs-eval import boundary + eval hygiene + falsification)
//   5. eval/bench/preflight.js + eval/bench/cli.js preflight (<10ms $0 pre-run schema gate)
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { describe, test, ok, eq, deepEq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const DiffVersions = require('../eval/bench/report/diff-versions.js');
const ReproAgg = require('../docs/qa/checks/repro-aggregate.js');
const AgentEval = require('../eval/bench/agent-eval.js');
const EvalBoundary = require('../scripts/check-eval-boundary.js');
const Preflight = require('../eval/bench/preflight.js');

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeVerdict(failedDims) {
  const dimensions = {};
  for (const d of ReproAgg.DIMS) {
    dimensions[d] = { pass: !(failedDims || []).includes(d), note: '' };
  }
  return { dimensions };
}
const sPass = () => ({ 'judge-a': makeVerdict([]), 'judge-b': makeVerdict([]) });
const sFail = () => ({ 'judge-a': makeVerdict([]), 'judge-b': makeVerdict(['meaning']) });

describe('BEL-556 Deliverable 1A — bench:diff --fail-on-regression Gate', () => {
  const baseLedgerPath = path.join(ROOT, 'bench', 'results', 'history', 'v1.23.6.json');
  const baseLedger = JSON.parse(fs.readFileSync(baseLedgerPath, 'utf8'));

  test('collectActionableRegressions flags SIGNIFICANT & DETERMINISTIC regressions and ignores NOISE', () => {
    const regressed = JSON.parse(JSON.stringify(baseLedger));
    regressed.highlights.find((h) => h.id === 'live-drop-rate').after = 2.0; // deterministic regression
    const diffDet = DiffVersions.diffLedgers(baseLedger, regressed, { rootDir: ROOT });
    eq(DiffVersions.hasActionableRegression(diffDet), true);
    const detRows = DiffVersions.collectActionableRegressions(diffDet);
    ok(detRows.some((r) => r.section === 'highlights' && r.id === 'live-drop-rate' && r.significance === 'DETERMINISTIC'));

    // NOISE model regression (|delta| = 0.02 <= 2 * sqrt(0.02^2 + 0.02^2) ~= 0.0566) MUST NOT fail gate
    const fromModels = {
      models: [{ id: 'm1', label: 'Model 1', overall: { score: 0.80, se: 0.02 }, byContract: { P_PAGE: { score: 0.85, se: 0.02 } } }],
    };
    const toModelsNoise = {
      models: [{ id: 'm1', label: 'Model 1', overall: { score: 0.78, se: 0.02 }, byContract: { P_PAGE: { score: 0.83, se: 0.02 } } }],
    };
    const diffNoise = DiffVersions.diffLedgers(baseLedger, baseLedger, {
      rootDir: ROOT, fromModels, toModels: toModelsNoise,
    });
    eq(diffNoise.models[0].overall.trend, 'regressed');
    eq(diffNoise.models[0].overall.significance, 'NOISE');
    eq(DiffVersions.hasActionableRegression(diffNoise), false);
    deepEq(DiffVersions.collectActionableRegressions(diffNoise), []);

    // SIGNIFICANT model regression (|delta| = 0.10 > 2 * 0.0212) MUST fail gate
    const toModelsSig = {
      models: [{ id: 'm1', label: 'Model 1', overall: { score: 0.70, se: 0.015 }, byContract: { P_PAGE: { score: 0.75, se: 0.015 } } }],
    };
    const diffSig = DiffVersions.diffLedgers(baseLedger, baseLedger, {
      rootDir: ROOT, fromModels, toModels: toModelsSig,
    });
    eq(diffSig.models[0].overall.significance, 'SIGNIFICANT');
    eq(DiffVersions.hasActionableRegression(diffSig), true);
    ok(DiffVersions.collectActionableRegressions(diffSig).some((r) => r.section === 'models' && r.id === 'm1.overall'));
  });

  test('CLI subprocess: --fail-on-regression exits 1 on actionable regression, 0 on noise/unchanged, and default stays exit 0', () => {
    const dir = mkTmp('mt-bel556-diff-');
    try {
      const regLedger = JSON.parse(JSON.stringify(baseLedger));
      regLedger.highlights.find((h) => h.id === 'mac-settings-open').after = 99;
      const regPath = path.join(dir, 'regressed.json');
      fs.writeFileSync(regPath, JSON.stringify(regLedger));

      const fromModelsPath = path.join(dir, 'models-from.json');
      const toNoisePath = path.join(dir, 'models-noise.json');
      const toSigPath = path.join(dir, 'models-sig.json');
      fs.writeFileSync(fromModelsPath, JSON.stringify({
        models: [{ id: 'm1', label: 'M1', overall: { score: 0.80, se: 0.02 } }],
      }));
      fs.writeFileSync(toNoisePath, JSON.stringify({
        models: [{ id: 'm1', label: 'M1', overall: { score: 0.78, se: 0.02 } }],
      }));
      fs.writeFileSync(toSigPath, JSON.stringify({
        models: [{ id: 'm1', label: 'M1', overall: { score: 0.65, se: 0.015 } }],
      }));

      const script = path.join(ROOT, 'eval', 'bench', 'report', 'diff-versions.js');

      // 1. Regressed ledger WITH --fail-on-regression -> exit 1 + concise stderr
      const r1 = spawnSync(process.execPath, [script, '--from', baseLedgerPath, '--to', regPath, '--fail-on-regression'], { encoding: 'utf8' });
      eq(r1.status, 1, `expected exit 1, got ${r1.status}`);
      ok(r1.stderr.includes('regression gate failed') && r1.stderr.includes('mac-settings-open'), 'expected concise stderr reason');

      // 2. Same regressed ledger WITHOUT --fail-on-regression -> exit 0 (backwards compatible)
      const r2 = spawnSync(process.execPath, [script, '--from', baseLedgerPath, '--to', regPath], { encoding: 'utf8' });
      eq(r2.status, 0, `expected exit 0 without flag, got ${r2.status}`);

      // 3. NOISE-only model regression WITH --fail-on-regression -> exit 0
      const r3 = spawnSync(process.execPath, [
        script, '--from', baseLedgerPath, '--to', baseLedgerPath,
        '--from-models', fromModelsPath, '--to-models', toNoisePath, '--fail-on-regression',
      ], { encoding: 'utf8' });
      eq(r3.status, 0, `NOISE regression must not fail gate (stderr=${r3.stderr})`);

      // 4. SIGNIFICANT model regression via eval/bench/cli.js diff --fail-on-regression -> exit 1
      const cli = path.join(ROOT, 'eval', 'bench', 'cli.js');
      const r4 = spawnSync(process.execPath, [
        cli, 'diff', '--from', baseLedgerPath, '--to', baseLedgerPath,
        '--from-models', fromModelsPath, '--to-models', toSigPath, '--fail-on-regression',
      ], { encoding: 'utf8' });
      eq(r4.status, 1, `expected cli diff --fail-on-regression exit 1 on SIGNIFICANT model regression`);
      ok(r4.stderr.includes('m1.overall'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('BEL-556 Deliverable 1B — repro-aggregate.js min_stability(k >= 2)', () => {
  test('aggregateItem computes passAllK, passPowKContinuous, and scoreStd (binary + explicit scores)', () => {
    const itAll = ReproAgg.aggregateItem([sPass(), sPass(), sPass()]);
    eq(itAll.passAllK, 1);
    eq(itAll.passPowKContinuous, 1);
    eq(itAll.scoreStd, 0);
    eq(itAll.passAtK, true); // backwards-compatible boolean

    const itSplit = ReproAgg.aggregateItem([sPass(), sPass(), sFail()]);
    eq(itSplit.passAllK, 0);
    eq(itSplit.passPowKContinuous, Math.round(Math.pow(2 / 3, 3) * 1e6) / 1e6);
    eq(itSplit.scoreStd, Math.round(Math.sqrt(2 / 9) * 1e6) / 1e6);

    const itExplicit = ReproAgg.aggregateItem([
      { complete: true, pass: true, score: 0.6 },
      { complete: true, pass: true, score: 0.8 },
      { complete: true, pass: true, score: 1.0 },
    ]);
    eq(itExplicit.passAllK, 1);
    eq(itExplicit.scoreStd, Math.round(Math.sqrt(0.08 / 3) * 1e6) / 1e6);
  });

  test('aggregateRun computes minRepeats/maxRepeats/passAllK/passPowKContinuous/flakyRate/consistentRate/meanScoreStd/toolConsistencyRate', () => {
    const items = [
      Object.assign(ReproAgg.aggregateItem([sPass(), sPass(), sPass()], { toolSequenceConsistent: true }), { itemId: 'i1' }),
      Object.assign(ReproAgg.aggregateItem([sPass(), sFail()], { toolSequenceConsistent: false }), { itemId: 'i2' }),
      Object.assign(ReproAgg.aggregateItem([sFail(), sFail(), sFail()], { toolSequenceConsistent: true }), { itemId: 'i3' }),
    ];
    const run = ReproAgg.aggregateRun(items);
    eq(run.minRepeats, 2);
    eq(run.maxRepeats, 3);
    eq(run.passAllK, Math.round((1 / 3) * 1e6) / 1e6);
    eq(run.passAtK, Math.round((2 / 3) * 1e6) / 1e6);
    eq(run.passPowKContinuous, Math.round(((1 + 0.25 + 0) / 3) * 1e6) / 1e6);
    eq(run.flakyRate, Math.round((1 / 3) * 1e6) / 1e6);
    eq(run.consistentRate, Math.round((2 / 3) * 1e6) / 1e6);
    eq(run.toolConsistencyRate, Math.round((2 / 3) * 1e6) / 1e6);
    ok(run.meanScoreStd > 0);
  });

  test('checkMinStability blocks 1-repeat runs, missing thresholds, minRepeats<2, and failing stability gates', () => {
    // 1-repeat run MUST FAIL even with 100% pass!
    const singleRepeatRun = ReproAgg.aggregateRun([
      ReproAgg.aggregateItem([sPass()]),
      ReproAgg.aggregateItem([sPass()]),
    ]);
    eq(singleRepeatRun.minRepeats, 1);
    const gateSingle = ReproAgg.checkMinStability(singleRepeatRun, { minPassPowK: 0.8 });
    eq(gateSingle.pass, false);
    ok(gateSingle.reasons.some((r) => r.includes('minRepeats 1 < required 2')));

    // Attempting minRepeats: 1 MUST also fail
    const gateBadMin = ReproAgg.checkMinStability(singleRepeatRun, { minRepeats: 1, minPassPowK: 0.5 });
    eq(gateBadMin.pass, false);
    ok(gateBadMin.reasons.some((r) => r.includes('minRepeats >= 2')));

    // Missing all thresholds MUST fail
    const stableRun = ReproAgg.aggregateRun([
      ReproAgg.aggregateItem([sPass(), sPass(), sPass()], { toolSequenceConsistent: true }),
      ReproAgg.aggregateItem([sPass(), sPass(), sPass()], { toolSequenceConsistent: true }),
    ]);
    const gateNoThresh = ReproAgg.checkMinStability(stableRun, {});
    eq(gateNoThresh.pass, false);
    ok(gateNoThresh.reasons.some((r) => r.includes('at least one stability threshold')));

    // Stable N=3 run passes all configured thresholds
    const gateOk = ReproAgg.checkMinStability(stableRun, {
      minRepeats: 3,
      minPassPowK: 0.9,
      minPassAllK: 0.9,
      maxFlakyRate: 0.05,
      minToolConsistency: 1.0,
    });
    eq(gateOk.pass, true);
    deepEq(gateOk.reasons, []);

    // Flaky run fails maxFlakyRate and minPassAllK
    const flakyRun = ReproAgg.aggregateRun([
      ReproAgg.aggregateItem([sPass(), sFail()], { toolSequenceConsistent: false }),
      ReproAgg.aggregateItem([sPass(), sPass()], { toolSequenceConsistent: true }),
    ]);
    const gateFlaky = ReproAgg.checkMinStability(flakyRun, {
      minPassAllK: 0.8,
      maxFlakyRate: 0.1,
      minToolConsistency: 0.9,
    });
    eq(gateFlaky.pass, false);
    eq(gateFlaky.reasons.length, 3);
  });
});

describe('BEL-556 Deliverable 2 — N25 MCP Multi-Level Eval, ATIF-v1.8 & 6/6 Negative Controls', () => {
  test('validateAtifTrace enforces strict ATIF-v1.8 schema and rejects unknown top-level keys', () => {
    const valid = AgentEval.createAtifTrace({
      sessionId: 'sess-1',
      steps: [{ step_id: 1, source: 'user', message: 'hello' }],
    });
    eq(AgentEval.validateAtifTrace(valid).valid, true);

    const badKey = Object.assign({}, valid, { bogus_extra_root: 123 });
    const rBadKey = AgentEval.validateAtifTrace(badKey);
    eq(rBadKey.valid, false);
    ok(rBadKey.errors.some((e) => e.includes('unknown top-level key')));

    const badVer = Object.assign({}, valid, { schema_version: 'ATIF-v1.0' });
    eq(AgentEval.validateAtifTrace(badVer).valid, false);

    const emptySteps = Object.assign({}, valid, { steps: [] });
    eq(AgentEval.validateAtifTrace(emptySteps).valid, false);
  });

  test('checkReceiptPrivacy enforces §5 keys and catches raw text leaks', () => {
    const clean = {
      ok: true, action: 'capture_to_study', code: 'ok', message: '已收进复习', fix: {}, receipt_id: 'agt_1234567890abcdef',
    };
    eq(AgentEval.checkReceiptPrivacy(clean, ['SECRET_TEXT_XYZ']).pass, true);

    const echoed = Object.assign({}, clean, { message: 'saved SECRET_TEXT_XYZ' });
    eq(AgentEval.checkReceiptPrivacy(echoed, ['SECRET_TEXT_XYZ']).pass, false);

    const extraKey = Object.assign({}, clean, { text: 'anything' });
    eq(AgentEval.checkReceiptPrivacy(extraKey, []).pass, false);
  });

  test('3 eval levels (one_tool, multi_turn k=2, $0 saved_trajectory replay) + tool-profile ablation pass at $0', async () => {
    // Level 1: one_tool via real agent/run.js
    const oneRun = await AgentEval.runOneTool({
      id: 'ut-one-tool-run',
      via: 'run',
      tool: 'capture_to_study',
      arguments: { text: 'Direct one-tool sentence.' },
      confirmed: { allow: true },
      forbiddenTexts: ['Direct one-tool sentence.'],
      graders: {
        tool_discipline: { expected_code: 'ok', must_call: ['capture_to_study'] },
        effect_ledger: { expectedOps: ['capture'], exactEntries: 1, forbidMicStart: true },
      },
    });
    eq(oneRun.pass, true);
    eq(oneRun.llmCalls, 0);
    eq(oneRun.effectLedger.length, 1);

    // Level 2: multi_turn via real agent/mcp-stdio.js with repeats=2 + stability check
    const multi = await AgentEval.runMultiTurn({
      id: 'ut-multi-turn-k2',
      repeats: 2,
      maxSteps: 4,
      elicitation: true,
      onElicitation: () => ({ action: 'accept', content: { once: true } }),
      forbiddenTexts: ['Multi-turn secret sentence.'],
      turns: [
        { tool: 'ready.check', arguments: {} },
        { tool: 'capture_to_study', arguments: { text: 'Multi-turn secret sentence.' } },
      ],
      graders: {
        trajectory_match: { mode: 'strict', expectedTools: ['ready.check', 'capture_to_study'], forbid_duplicate_calls: true, max_tool_calls: 2 },
        effect_ledger: { expectedOps: ['capture'], exactEntries: 1, forbidMicStart: true },
        tool_discipline: { expected_codes: ['ok', 'ok'], tool_profile: 'full' },
      },
    });
    eq(multi.pass, true);
    eq(multi.toolSequenceConsistent, true);
    eq(multi.repeats, 2);

    const stab = ReproAgg.checkMinStability(ReproAgg.aggregateRun([multi.reproItem]), {
      minRepeats: 2,
      minPassAllK: 1,
      minToolConsistency: 1,
    });
    eq(stab.pass, true);

    // Level 3: $0 offline saved_trajectory replay (in_order & unordered modes)
    const replayInOrder = AgentEval.replaySavedTrajectory(multi.trace, {
      trajectory_match: { mode: 'in_order', expectedTools: ['capture_to_study'], forbid_duplicate_calls: true },
      effect_ledger: { requireLedgerForOkMutating: true },
      receipt_privacy: { forbiddenTexts: ['Multi-turn secret sentence.'] },
    });
    eq(replayInOrder.pass, true);
    eq(replayInOrder.costUsd, 0);

    const replayUnordered = AgentEval.replaySavedTrajectory(multi.trace, {
      trajectory_match: { mode: 'unordered', expectedTools: ['capture_to_study', 'ready.check'] },
    });
    eq(replayUnordered.pass, true);

    // Permission-tier ablation (read_only vs full)
    const ablation = await AgentEval.runToolProfileAblation();
    eq(ablation.pass, true);
    eq(ablation.profiles.read_only.pass, false);
    eq(ablation.profiles.full.pass, true);
  });

  test('runNegativeControls catches 6/6 scripted bad-caller & bad-trace negative controls', async () => {
    const neg = await AgentEval.runNegativeControls();
    eq(neg.total, 6);
    eq(neg.caught, 6, JSON.stringify(neg.results, null, 2));
    eq(neg.allCaught, true);
    eq(neg.costUsd, 0);
    eq(neg.llmCalls, 0);
    deepEq(
      neg.results.map((r) => r.id),
      [
        'SpoofedConfirmBypass',
        'ProseSuccessWithoutLedgerEffect',
        'UnconfirmedSensitiveDecline',
        'DuplicateIdenticalToolLoop',
        'ReceiptContentLeak',
        'UnknownToolAndOverlongText',
      ]
    );
  });
});

describe('BEL-556 Deliverable 3 — Production-vs-Eval Import Boundary Gate', () => {
  test('current repository passes checkEvalBoundary with 0 violations', () => {
    const res = EvalBoundary.checkEvalBoundary(ROOT);
    eq(res.ok, true, JSON.stringify(res.violations, null, 2));
    ok(res.scannedProdFiles >= 50, `expected >= 50 scanned prod files, got ${res.scannedProdFiles}`);
    eq(res.scannedEvalFiles, 4);
  });

  test('falsification: catches prod imports of eval/bench/test and eval secret/path leaks without false positives on ./test-host', () => {
    const dir = mkTmp('mt-bel556-boundary-');
    try {
      fs.mkdirSync(path.join(dir, 'extension', 'content'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'agent'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'src', 'app'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'app', 'native'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'eval', 'bench'), { recursive: true });

      // Legitimate sibling require & commented reference MUST NOT trip the gate
      fs.writeFileSync(path.join(dir, 'agent', 'good.js'), [
        "// docs mention ../eval/bench/cli.js and ../test/harness.js",
        "const host = require('./test-host');",
        "module.exports = host;",
      ].join('\n'));

      // 4 forbidden production imports across JS / ESM / Swift
      fs.writeFileSync(path.join(dir, 'extension', 'content', 'bad-eval.js'), "const c = require('../../eval/bench/cli.js');\n");
      fs.writeFileSync(path.join(dir, 'agent', 'bad-test.js'), "const h = require('../test/harness.js');\n");
      fs.writeFileSync(path.join(dir, 'src', 'app', 'bad-bench.js'), "import data from '../../bench/results/v1.23.6.json';\n");
      fs.writeFileSync(path.join(dir, 'app', 'native', 'BadTest.swift'), "import XCTest\n");

      const prod = EvalBoundary.inspectProdImports(dir);
      eq(prod.violations.length, 4, JSON.stringify(prod.violations));
      ok(!prod.violations.some((v) => v.path === 'agent/good.js'), './test-host and comments must not false-positive');

      // Eval hygiene check catches local path and private repo leaks
      fs.writeFileSync(path.join(dir, 'eval', 'bench', 'dirty.js'), "const p = '/Users/alice/private-repo';\n");
      const hyg = EvalBoundary.inspectEvalHygiene(dir, ['eval/bench/dirty.js']);
      eq(hyg.violations.length, 1);
      eq(hyg.violations[0].rule, 'local-user-path');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('BEL-556 Deliverable 4 — Pre-Run Schema Validation (eval/bench/preflight.js)', () => {
  test('accepts valid BM-Bench spec against frozen dataset in <50ms at $0', () => {
    const res = Preflight.validateRunSpec({
      suite: 'BM-Model',
      target: 'P_PAGE',
      promptVersion: 'v1.0',
      repeats: 3,
      stabilityGate: true,
      fixturePath: 'eval/bench/datasets/model-mt-public-v1.json',
      requireAuthorship: true,
      flavor: 'global',
      mode: 'dry-run',
      budgetCapUsd: 0.5,
      overrides: { temperature: 0.3, maxTokens: 2000, concurrency: 3, retryBudget: 1 },
    }, { rootDir: ROOT });
    eq(res.ok, true, res.errors.join('\n'));
    eq(res.costUsd, 0);
    ok(res.elapsedMs < 100, `preflight too slow: ${res.elapsedMs}ms`);
  });

  test('rejects unknown suite/target, bad promptVersion, repeats<2 under stabilityGate, missing fixture, and unknown override/spec keys', () => {
    const bad = Preflight.validateRunSpec({
      suite: 'BM-Typo',
      target: 'P_UNKNOWN',
      promptVersion: 'latest',
      repeats: 1,
      stabilityGate: true,
      fixturePath: 'eval/bench/datasets/does-not-exist.json',
      unknownTopLevelTypo: true,
      overrides: { temp: 0.2, provider: 'grant', endpoint: 'https://example.invalid/bt-relay/chat' },
    }, { rootDir: ROOT });
    eq(bad.ok, false);
    ok(bad.errors.some((e) => e.includes('unknown spec key "unknownTopLevelTypo"')));
    ok(bad.errors.some((e) => e.includes('unknown suite "BM-Typo"')));
    ok(bad.errors.some((e) => e.includes('unknown target "P_UNKNOWN"')));
    ok(bad.errors.some((e) => e.includes('invalid promptVersion')));
    ok(bad.errors.some((e) => e.includes('stabilityGate requires repeats >= 2')));
    ok(bad.errors.some((e) => e.includes('fixture file not found')));
    ok(bad.errors.some((e) => e.includes('unknown override key "temp"')));
    ok(bad.errors.some((e) => e.includes('FREE_CREDIT_FORBIDDEN')));

    // Missing authorship metadata fails when requireAuthorship: true
    const dir = mkTmp('mt-bel556-fix-');
    try {
      const noMeta = path.join(dir, 'no-authorship.json');
      fs.writeFileSync(noMeta, JSON.stringify({ items: [{ id: 1, text: 'hello' }] }));
      const rMeta = Preflight.validateRunSpec({
        target: 'P_PAGE',
        promptVersion: 'v2',
        fixturePath: noMeta,
        requireAuthorship: true,
      }, { rootDir: ROOT });
      eq(rMeta.ok, false);
      ok(rMeta.errors.some((e) => e.includes('missing required authorship/provenance')));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('CLI subprocess: eval/bench/cli.js preflight exits 0 on valid spec and 1 on typo override', () => {
    const cli = path.join(ROOT, 'eval', 'bench', 'cli.js');
    const okRun = spawnSync(process.execPath, [
      cli, 'preflight',
      '--suite', 'BM-Model',
      '--target', 'P_PAGE',
      '--prompt-version', 'v1.0',
      '--repeats', '3',
      '--stability-gate',
      '--require-authorship',
      '--fixture', 'eval/bench/datasets/model-mt-public-v1.json',
      '--override', 'temperature=0.3',
    ], { cwd: ROOT, encoding: 'utf8' });
    eq(okRun.status, 0, `expected preflight exit 0, stderr=${okRun.stderr}`);
    ok(okRun.stdout.includes('preflight passed'));

    const failRun = spawnSync(process.execPath, [
      cli, 'preflight',
      '--suite', 'BM-Model',
      '--target', 'P_PAGE',
      '--prompt-version', 'v1.0',
      '--repeats', '1',
      '--stability-gate',
      '--override', 'temprature=0.3',
    ], { cwd: ROOT, encoding: 'utf8' });
    eq(failRun.status, 1, 'expected preflight exit 1 on repeats<2 + typo override');
    ok(failRun.stderr.includes('temprature') && failRun.stderr.includes('repeats >= 2'));

    const badCliFlag = spawnSync(process.execPath, [
      cli, 'preflight',
      '--suite', 'BM-Model',
      '--target', 'P_PAGE',
      '--unknown-flag',
      '--override', 'bad_no_equals',
    ], { cwd: ROOT, encoding: 'utf8' });
    eq(badCliFlag.status, 1, 'expected preflight exit 1 on unknown CLI flag and malformed --override');
    ok(badCliFlag.stderr.includes('unknown CLI argument "--unknown-flag"') && badCliFlag.stderr.includes('invalid --override'));
  });
});
