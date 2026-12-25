// test/bm-bench.test.js — BM-Bench v1 ledger, schema hygiene, and SVG scorecard determinism gate (BEL-381 / BEL-382).
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq } = require('./harness');
const {
  validateLedger,
  validateSuiteAuthorshipGate,
  validateDatasetAuthorshipEntry,
  validateAuthorshipManifest,
  evaluateInstructionRewriteDelta,
  checkTextHygiene,
  resolveActiveLedgerPath,
} = require('../eval/bench/validate.js');
const { buildCharts } = require('../eval/bench/report/build-scorecards.js');
const ModelMt = require('../eval/bench/runners/model-mt.js');

const ROOT = path.join(__dirname, '..');
const LEDGER_PATH = resolveActiveLedgerPath(ROOT);
const CHART_DIR = path.join(ROOT, 'bench', 'results', 'charts');

describe('BM-Bench v1 — ledger contract & SVG determinism (BEL-381)', () => {
  test('current version ledger exists and passes strict schema + evidence validation', () => {
    ok(fs.existsSync(LEDGER_PATH), `missing active BM-Bench ledger: ${path.relative(ROOT, LEDGER_PATH)}`);
    const ledger = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
    const errors = validateLedger(ledger, ROOT);
    ok(errors.length === 0, errors.join('\n'));
    eq(ledger.compositeScore, null);
  });

  test('validator rejects blended compositeScore, future appVersion, missing provenance, and private paths', () => {
    const base = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
    const blended = JSON.parse(JSON.stringify(base));
    blended.compositeScore = 95.5;
    ok(validateLedger(blended, ROOT).some((e) => e.includes('compositeScore')), 'must reject non-null compositeScore');

    const future = JSON.parse(JSON.stringify(base));
    future.appVersion = '99.0.0';
    ok(validateLedger(future, ROOT).some((e) => e.includes('appVersion')), 'must reject future appVersion');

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
    ok(names.length >= 4, 'expected at least 4 SVG charts including bm-bench-mt-pareto.svg');
    ok(names.includes('bm-bench-mt-pareto.svg'), 'missing bm-bench-mt-pareto.svg');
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

describe('BM-Bench M2 — frozen Track-P dataset & model-mt runner (BEL-383)', () => {
  test('frozen dataset passes SHA256 integrity, license, and 3-contract coverage checks', () => {
    const ds = ModelMt.loadDataset();
    const errs = ModelMt.verifyDataset(ds);
    ok(errs.length === 0, errs.join('\n'));
    eq(ds.track, 'Track-P');
    eq(ds.status, 'frozen');
    eq(ds.items.length, 36);
    eq(ds.items.filter((x) => x.contract === 'P_PAGE').length, 18);
    eq(ds.items.filter((x) => x.contract === 'P_CORRECT').length, 12);
    eq(ds.items.filter((x) => x.contract === 'P_SEG_PROMPT').length, 6);
    eq(ds.protocol.freeCreditSpendAllowed, 0);
  });

  test('runner mirrors build/model-params.config.js request shaping and hard-blocks free-credit bmg_ keys', () => {
    const ds = ModelMt.loadDataset();
    const pageItem = ds.items.find((x) => x.contract === 'P_PAGE');

    const dsCand = ModelMt.CANDIDATES.find((c) => c.id === 'deepseek-v4-flash');
    const dsReq = ModelMt.buildCandidateRequest(dsCand, pageItem, 'test-byok-key');
    eq(dsReq.caps.id, 'deepseek');
    eq(dsReq.body.temperature, 0.3);
    eq(dsReq.body.thinking.type, 'disabled');

    const orGpt = ModelMt.CANDIDATES.find((c) => c.id === 'openrouter-gpt-5-mini');
    const orReq = ModelMt.buildCandidateRequest(orGpt, pageItem, 'test-byok-key');
    eq(orReq.caps.id, 'openrouter-reasoning');
    eq(orReq.body.temperature, undefined);
    eq(orReq.body.reasoning.effort, 'low');

    const orHelium = ModelMt.CANDIDATES.find((c) => c.id === 'openrouter-gemini-helium');
    const heliumReq = ModelMt.buildCandidateRequest(orHelium, pageItem, 'test-byok-key');
    eq(heliumReq.caps.id, 'openrouter-gemini-minimal');
    eq(heliumReq.body.temperature, 0.3);
    eq(heliumReq.body.reasoning.effort, 'minimal');

    let blocked = false;
    try {
      ModelMt.buildCandidateRequest(dsCand, pageItem, 'bmg_secret_grant_token');
    } catch (e) {
      blocked = String(e.message).includes('FREE_CREDIT_FORBIDDEN');
    }
    ok(blocked, 'runner must hard-block bmg_ free-credit tokens');
  });

  test('judge prompt skeleton matches calibrated e2e-b1b unified-v1 SHA (2fa67bbe)', () => {
    const crypto = require('crypto');
    const skeleton = ModelMt.buildJudgePrompt('en', '{gold}', '{candidate}');
    const digest = crypto.createHash('sha256').update(skeleton).digest('hex');
    ok(digest.startsWith('2fa67bbe'), `expected unified-v1 judge prompt sha 2fa67bbe..., got ${digest}`);
  });

  test('parseContractOutput validates P_CORRECT tags and P_SEG_PROMPT JSON/force/remainder rules', () => {
    const ds = ModelMt.loadDataset();
    const corr = ds.items.find((x) => x.contract === 'P_CORRECT');
    const okCorr = ModelMt.parseContractOutput(corr, 'T: Corrected source\nX: 翻译结果');
    eq(okCorr.formatOk, true);
    eq(okCorr.translation, '翻译结果');
    const badCorr = ModelMt.parseContractOutput(corr, '只有译文没有标签');
    eq(badCorr.formatOk, false);

    const segForce = ds.items.find((x) => x.contract === 'P_SEG_PROMPT' && x.force === true);
    const segForceBad = ModelMt.parseContractOutput(segForce, JSON.stringify({
      segments: [{ source: segForce.inputText, translation: '译文' }],
      remainder: 'leftover',
    }));
    eq(segForceBad.formatOk, false);
    eq(segForceBad.formatReason, 'force_nonempty_remainder');

    const segHold = ds.items.find((x) => x.contract === 'P_SEG_PROMPT' && x.force === false);
    const segHoldOk = ModelMt.parseContractOutput(segHold, JSON.stringify({
      segments: [{ source: segHold.authoritativeSource, translation: '空中铁匠乐队已取消巡演剩余场次。' }],
      remainder: segHold.incompleteTail,
    }));
    eq(segHoldOk.formatOk, true);
    eq(segHoldOk.meta.remainderHeld, true);
  });

  test('measured M2 Pareto ledger exists, obeys $0 free-credit rule, and links clean experiment files', () => {
    const mtPath = path.join(ROOT, 'bench', 'results', 'models', 'model-mt-v1.json');
    ok(fs.existsSync(mtPath), 'missing bench/results/models/model-mt-v1.json');
    const mt = JSON.parse(fs.readFileSync(mtPath, 'utf8'));
    eq(mt.schema, 'belliedmonkey.bm-bench-model-mt.v1');
    eq(mt.freeCreditSpendUsd, 0);
    eq(mt.models.length, 9);
    ok(mt.models.some((m) => m.id === 'openrouter-gemini-helium'), 'expected openrouter-gemini-helium in model-mt-v1.json');
    ok(mt.costLedgerUsd.totalUsd < 2.8, 'M2 spend must remain under $2.80 cap');
    ok(checkTextHygiene(JSON.stringify(mt), 'model-mt-v1.json').length === 0, 'model-mt-v1.json failed hygiene');
    const expDir = path.join(ROOT, 'docs', 'qa', 'experiments', 'bm-bench-m2-mt-pareto-20261216');
    for (const f of ['REPORT.md', 'MANIFEST.json', 'SHA256SUMS', 'human-audit-worksheet.md', 'human-audit.csv']) {
      ok(fs.existsSync(path.join(expDir, f)), `missing experiment archive file ${f}`);
    }
    const ws = fs.readFileSync(path.join(expDir, 'human-audit-worksheet.md'), 'utf8');
    ok(!/deepseek-v4-flash|gpt-5-mini|gemini-3\.7-flash|qwen3\.8-max/.test(ws),
      'blind human audit worksheet must never leak model names');
  });
});

describe('BEL-550 — dataset authorship provenance gate & instruction rewrite-delta helper', () => {
  test('authorship.manifest.json covers all active datasets 1:1 with matching SHA-256 and passes hygiene', () => {
    const errs = validateAuthorshipManifest(ROOT);
    ok(errs.length === 0, errs.join('\n'));
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval', 'bench', 'datasets', 'authorship.manifest.json'), 'utf8'));
    eq(manifest.schema, 'belliedmonkey.bm-bench-authorship-manifest.v1');
    ok(manifest.datasets.length >= 15, `expected >= 15 dataset entries, got ${manifest.datasets.length}`);
    const learnRow = manifest.datasets.find((d) => d.datasetFile === 'eval/bench/datasets/learn-public-v1.json');
    ok(learnRow, 'missing learn-public-v1.json authorship row');
    eq(learnRow.authorship, 'ai_synthetic_unreviewed');
    eq(learnRow.productionAdmissionAllowed, false);
    eq(learnRow.qualityPass, false);
  });

  test('validator hard-blocks ai_synthetic_unreviewed from qualityPass=true or production admission', () => {
    const badQuality = {
      datasetFile: 'eval/bench/datasets/example.json',
      datasetSha256: '0'.repeat(64),
      authorship: 'ai_synthetic_unreviewed',
      humanLockedCriteria: { locked: false, summary: 'draft', criteriaRef: null, lockedBy: null, lockedOn: null },
      failureExemplars: { count: 0, sourceKind: 'none', refs: [] },
      productionAdmissionAllowed: false,
      qualityPass: true,
    };
    ok(validateDatasetAuthorshipEntry(badQuality, 'badQuality', ROOT, { checkFiles: false }).some((e) => e.includes('qualityPass=true')),
      'must reject ai_synthetic_unreviewed with qualityPass=true');

    const badAdmit = { ...badQuality, qualityPass: false, productionAdmissionAllowed: true };
    ok(validateDatasetAuthorshipEntry(badAdmit, 'badAdmit', ROOT, { checkFiles: false }).some((e) => e.includes('productionAdmissionAllowed=true')),
      'must reject ai_synthetic_unreviewed with productionAdmissionAllowed=true');

    const badEnum = { ...badQuality, authorship: 'llm_magic', qualityPass: false };
    ok(validateDatasetAuthorshipEntry(badEnum, 'badEnum', ROOT, { checkFiles: false }).some((e) => e.includes('invalid authorship')),
      'must reject unknown authorship enum');

    const badExpanded = {
      ...badQuality,
      authorship: 'human_locked_ai_expanded',
      qualityPass: false,
      humanLockedCriteria: { locked: false, summary: 'missing lock', criteriaRef: null, lockedBy: null, lockedOn: null },
      failureExemplars: { count: 0, sourceKind: 'none', refs: [] },
    };
    const expErrs = validateDatasetAuthorshipEntry(badExpanded, 'badExpanded', ROOT, { checkFiles: false });
    ok(expErrs.some((e) => e.includes('locked=true')), 'must require locked=true for human_locked_ai_expanded');
    ok(expErrs.some((e) => e.includes('failureExemplars.count >= 1')), 'must require failure exemplars for human_locked_ai_expanded');

    // Suite-level gate inside validateLedger
    const base = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
    const badLedger = JSON.parse(JSON.stringify(base));
    badLedger.suites['BM-Model'].authorship = 'ai_synthetic_unreviewed';
    badLedger.suites['BM-Model'].productionAdmission = 'pass';
    ok(validateLedger(badLedger, ROOT).some((e) => e.includes('productionAdmission="pass"')),
      'validateLedger must reject ai_synthetic_unreviewed suite claiming productionAdmission=pass');

    // Direct suite gate helper
    ok(validateSuiteAuthorshipGate({ authorship: 'ai_synthetic_unreviewed', qualityPass: true }, 's').length > 0);
  });

  test('evaluateInstructionRewriteDelta computes ΔpassRate, flips, rank flips, verdicts & human gold metrics', () => {
    const base = {
      label: 'ai_verbose_leading',
      promptSha256: 'aaa',
      items: [
        { id: 'i1', group: 'hard', rounds: [1, 1, 1] },
        { id: 'i2', group: 'hard', rounds: [1, 1, 0] },
        { id: 'i3', group: 'easy', rounds: [1, 1, 1] },
        { id: 'i4', group: 'easy', rounds: [0, 0, 0] },
      ],
    };
    const rewritten = {
      label: 'human_concise_spec',
      promptSha256: 'bbb',
      items: [
        { id: 'i1', group: 'hard', rounds: [0, 0, 0] }, // pass -> fail
        { id: 'i2', group: 'hard', rounds: [0, 0, 0] }, // pass -> fail
        { id: 'i3', group: 'easy', rounds: [1, 1, 1] },
        { id: 'i4', group: 'easy', rounds: [1, 1, 1] }, // fail -> pass
      ],
    };
    const gold = { i1: 0, i2: 0, i3: 1, i4: 1 };
    const d = evaluateInstructionRewriteDelta(base, rewritten, { thresholdPp: 5, noisePp: 2, humanGold: gold });
    // base mean = (3+2+3+0)/12 = 8/12 = 66.67%, rewritten = 6/12 = 50.00%, delta = -16.67pp
    eq(d.itemCount, 4);
    eq(d.roundsPerItem, 3);
    ok(Math.abs(d.deltaPp - (-16.67)) < 0.02, `expected deltaPp -16.67, got ${d.deltaPp}`);
    eq(d.flippedItems.length, 3);
    eq(d.passToFailCount, 2);
    eq(d.failToPassCount, 1);
    eq(d.bidirectionalItemFlips, true);
    eq(d.rankDirectionFlipped, true);
    eq(d.leakageDetected, true);
    eq(d.verdict, 'leaky_leading_instruction');
    eq(d.humanGoldCalibration.rewritten.agreement, 1);
    eq(d.humanGoldCalibration.rewritten.defectTpr, 1);
    eq(d.humanGoldCalibration.rewritten.falseFailRate, 0);
    eq(d.humanGoldCalibration.baseline.agreement, 0.25);

    const stable = evaluateInstructionRewriteDelta(
      { items: Array.from({ length: 10 }, (_, k) => ({ id: `x${k}`, rounds: [k < 5 ? 1 : 0, k < 5 ? 1 : 0, k < 5 ? 1 : 0] })) },
      { items: Array.from({ length: 10 }, (_, k) => ({ id: `x${k}`, rounds: [k < 5 ? 1 : 0, k < 5 ? 1 : 0, k < 5 ? 1 : 0] })) }
    );
    eq(stable.deltaPp, 0);
    eq(stable.leakageDetected, false);
    eq(stable.verdict, 'stable_aligned');

    const borderline = evaluateInstructionRewriteDelta(
      { items: Array.from({ length: 25 }, (_, k) => ({ id: `b${k}`, pass: k < 15 })) }, // 60%
      { items: Array.from({ length: 25 }, (_, k) => ({ id: `b${k}`, pass: k < 14 })) }  // 56% (-4pp)
    );
    eq(borderline.leakageDetected, false);
    eq(borderline.verdict, 'watch_borderline');
  });

  test('bel550-rewrite-delta-20261225 archive passes SHA256SUMS, budget <= $0.10, $0 free credit & anchor sheet honesty', () => {
    const crypto = require('crypto');
    const expDir = path.join(ROOT, 'docs', 'qa', 'experiments', 'bel550-rewrite-delta-20261225');
    for (const f of ['REPORT.md', 'MANIFEST.json', 'result.json', 'human-anchor-sheet-20.md', 'SHA256SUMS']) {
      const abs = path.join(expDir, f);
      ok(fs.existsSync(abs), `missing BEL-550 archive file ${f}`);
      ok(checkTextHygiene(fs.readFileSync(abs, 'utf8'), f).length === 0, `${f} failed hygiene check`);
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(expDir, 'MANIFEST.json'), 'utf8'));
    eq(manifest.freeCredit ?? manifest.costUsd.freeCredit, 0);
    ok(manifest.costUsd.total <= 0.10, `BEL-550 spend must stay <= $0.10, got ${manifest.costUsd.total}`);
    eq(manifest.semanticHumanReview, 0);
    eq(manifest.anchorSheetReview.reviewed, 20);
    eq(manifest.anchorSheetReview.total, 20);
    eq(manifest.anchorSheetReview.provenance, 'draft-derived-human-approved');

    const anchor = fs.readFileSync(path.join(expDir, 'human-anchor-sheet-20.md'), 'utf8');
    ok(anchor.includes('`20` / 20') && anchor.includes('draft-derived-human-approved'), 'anchor sheet must record signed-off 20/20 draft-derived-human-approved status');
    const anchorRows = (anchor.match(/^\|\s*\d+\s*\|\s*`(note-|ff-)/gm) || []).length;
    eq(anchorRows, 20, `expected 20 human anchor rows (10 BEL-549 + 10 BEL-548), got ${anchorRows}`);

    const sums = fs.readFileSync(path.join(expDir, 'SHA256SUMS'), 'utf8').trim().split(/\r?\n/).filter(Boolean);
    ok(sums.length >= 4, 'SHA256SUMS must pin BEL-550 artifacts');
    for (const ln of sums) {
      const m = /^([0-9a-f]{64})\s{2}(.+)$/.exec(ln);
      ok(m, `malformed SHA256SUMS line: ${ln}`);
      const target = path.resolve(ROOT, m[2]);
      ok(fs.existsSync(target), `SHA256SUMS target missing: ${m[2]}`);
      const actual = crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex');
      eq(actual, m[1], `SHA256 mismatch on ${m[2]}`);
    }
  });
});
