// test/bm-bench.test.js — BM-Bench v1 ledger, schema hygiene, and SVG scorecard determinism gate (BEL-381 / BEL-382).
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq } = require('./harness');
const { validateLedger, checkTextHygiene, resolveActiveLedgerPath } = require('../eval/bench/validate.js');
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

    const claude = ModelMt.CANDIDATES.find((c) => c.id === 'anthropic-claude-haiku-4-5');
    const claudeReq = ModelMt.buildCandidateRequest(claude, pageItem, 'test-byok-key');
    ok(typeof claudeReq.body.system === 'string' && claudeReq.body.system.includes('professional translator'));
    eq(claudeReq.headers['anthropic-version'], '2023-06-01');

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
    eq(mt.models.length, 10);
    ok(mt.models.some((m) => m.id === 'openrouter-gemini-helium'), 'expected openrouter-gemini-helium in model-mt-v1.json');
    ok(mt.costLedgerUsd.totalUsd < 2.8, 'M2 spend must remain under $2.80 cap');
    ok(checkTextHygiene(JSON.stringify(mt), 'model-mt-v1.json').length === 0, 'model-mt-v1.json failed hygiene');
    const expDir = path.join(ROOT, 'docs', 'qa', 'experiments', 'bm-bench-m2-mt-pareto-20261216');
    for (const f of ['REPORT.md', 'MANIFEST.json', 'SHA256SUMS', 'human-audit-worksheet.md', 'human-audit.csv']) {
      ok(fs.existsSync(path.join(expDir, f)), `missing experiment archive file ${f}`);
    }
    const ws = fs.readFileSync(path.join(expDir, 'human-audit-worksheet.md'), 'utf8');
    ok(!/deepseek-v4-flash|gpt-5-mini|gemini-3\.7-flash|qwen3\.8-max|claude-haiku/.test(ws),
      'blind human audit worksheet must never leak model names');
  });
});
