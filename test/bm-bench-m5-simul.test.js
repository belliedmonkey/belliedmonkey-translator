// test/bm-bench-m5-simul.test.js — BM-Bench v2 Wave 3 · BEL-395 (BM-Model M5) regression & integrity gate.
// Covers: M5 --dry-run across modes, 48h --candidate fast-track parsing & free-credit block,
// deterministic zh-TW script/lexical/echo purity gate, Papi et al. (2022) LAAL/StreamLAAL math,
// schema/provenance/falsification guards in validateModelSimulLedger(), SVG determinism,
// archive SHA256SUMS & index registration, and China compliance projection.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { describe, test, ok, eq, run } = require('./harness');
const {
  checkTextHygiene,
  validateLedger,
  validateModelSimulLedger,
  resolveActiveLedgerPath,
} = require('../eval/bench/validate.js');
const Byok = require('../eval/bench/lib/byok.js');
const ExportSiteData = require('../eval/bench/report/export-site-data.js');
const M5 = require('../eval/bench/runners/model-simul.js');

const ROOT = path.join(__dirname, '..');

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

describe('BM-Model M5 — Frozen Dataset, Dry-Run & 48h Flagship Fast-Track (BEL-395)', () => {
  test('model-simul-v1.json has 24 frozen CC0 items across 6 exact pairs (4 each) with verified SHA-256', () => {
    const ds = M5.loadDataset();
    const errs = M5.verifyDataset(ds);
    eq(errs.length, 0, errs.join('\n'));
    eq(ds.id, 'model-simul-v1');
    eq(ds.track, 'Track-P');
    eq(ds.itemCount, 24);
    eq(ds.license.spdx, 'CC0-1.0');
    eq(ds.items.filter((x) => x.pair === 'de->zh-CN').length, 2);
    eq(ds.items.filter((x) => x.pair === 'fr->zh-CN').length, 2);
    eq(ds.items.filter((x) => x.targetLang === 'zh-TW').length, 4);
  });

  test('buildDryRunPlan enforces $0 free credit, compositeScore=null, cap <= $0.35 across mt|s2s|all modes', () => {
    const allPlan = M5.buildDryRunPlan({ mode: 'all', capUsd: 0.35 });
    eq(allPlan.ok, true);
    eq(allPlan.mode, 'dry-run');
    eq(allPlan.compositeScore, null);
    eq(allPlan.semanticHumanReview, 0);
    eq(allPlan.qualityPass, false);
    eq(allPlan.freeCreditSpendUsd, 0);
    eq(allPlan.m5aPlan.liveCandidates, 8);
    eq(allPlan.m5aPlan.archivalControls, 2);
    eq(allPlan.m5aPlan.translationCalls, 192);
    eq(allPlan.m5bPlan.included, true);
    eq(allPlan.estimatedCostUsd.withinCap, true);

    const s2sPlan = M5.buildDryRunPlan({ mode: 's2s', capUsd: 0.35 });
    eq(s2sPlan.m5aPlan.liveCandidates, 0);
    eq(s2sPlan.m5bPlan.included, true);
    eq(s2sPlan.estimatedCostUsd.totalUsd, 0);
  });

  test('48h fast-track --candidate <provider:model> resolves dedicated MT, Ark, Chat LLM, Google, S2S & blocks free-credit', () => {
    const qPlus = M5.parseCandidateSpec('qwen_mt:qwen-mt-plus', { mode: 'mt' });
    eq(qPlus.provider, 'qwen_mt');
    eq(qPlus.model, 'qwen-mt-plus');
    eq(qPlus.format, 'translate-compat');
    eq(qPlus.chinaReachable, true);

    const ark = M5.parseCandidateSpec('ark:doubao-seed-translation-250915', { mode: 'mt' });
    eq(ark.provider, 'ark');
    eq(ark.format, 'ark-responses-translation');
    ok(ark.url.includes('ark.cn-beijing.volces.com/api/v3/responses'));

    const ds = M5.parseCandidateSpec('deepseek:deepseek-v4-flash', { mode: 'mt' });
    eq(ds.format, 'chat-compat');
    eq(ds.chinaReachable, true);

    const goog = M5.parseCandidateSpec('google:free', { mode: 'mt' });
    eq(goog.format, 'google');
    eq(goog.chinaReachable, false);

    const rt = M5.parseCandidateSpec('openai:gpt-realtime', { mode: 's2s' });
    eq(rt.category, 's2s-realtime');

    const singlePlan = M5.buildDryRunPlan({ mode: 'mt', candidate: 'ark:doubao-seed-translation-250915' });
    eq(singlePlan.m5aPlan.liveCandidates, 1);
    eq(singlePlan.m5aPlan.translationCalls, 24);
    eq(singlePlan.candidateFastTrack.model, 'doubao-seed-translation-250915');

    // Free-credit hard-block verification
    let blocked = 0;
    for (const bad of ['grant:qwen3.7-plus', 'bmg_live_token', 'openrouter:key_openrouter_grant']) {
      try { M5.parseCandidateSpec(bad, { mode: 'mt' }); }
      catch (e) { if (/FREE_CREDIT_FORBIDDEN/.test(String(e.message))) blocked++; }
    }
    try { Byok.assertNotFreeCredit('bmg_secret', 'https://api.deepseek.com/v1/chat/completions', 'deepseek'); }
    catch (e) { if (/FREE_CREDIT_FORBIDDEN/.test(String(e.message))) blocked++; }
    try { Byok.assertNotFreeCredit('sk-ok', 'https://api.belliedmonkey.com/functions/v1/bt-relay/chat', 'grant'); }
    catch (e) { if (/FREE_CREDIT_FORBIDDEN/.test(String(e.message))) blocked++; }
    eq(blocked, 5, 'all 5 free-credit / grant vectors must throw FREE_CREDIT_FORBIDDEN');
  });
});

describe('BM-Model M5a — Deterministic zh-TW Traditional Purity Gate (BEL-395)', () => {
  const ds = M5.loadDataset();
  const tw01 = ds.items.find((x) => x.id === 'm5-en-zhtw-01');
  const tw04 = ds.items.find((x) => x.id === 'm5-en-zhtw-04');

  test('passes pure Taiwan Traditional Chinese with zero simplified chars and zero Mainland lexical leaks', () => {
    const res = M5.checkZhTwPurity(
      '企業軟體在台北伺服器建立 250,000 筆資料庫索引時因 64 GB 記憶體不足而當機。',
      tw01
    );
    eq(res.applicable, true);
    eq(res.echo, false);
    eq(res.scriptPure, true);
    eq(res.lexicalPure, true);
    eq(res.strictPass, true);
    eq(res.simplifiedCharsFound.length, 0);
    eq(res.mainlandLeaksFound.length, 0);
    eq(res.twTermHitPct, 100);
  });

  test('catches Mainland Simplified character leakage inside Traditional output (Doubao defect shape)', () => {
    const res = M5.checkZhTwPurity(
      '企业软件在台北伺服器在索引 25 萬個資料庫記錄時，因記憶體使用超過 64GB 而崩溃了。',
      tw01
    );
    eq(res.scriptPure, false);
    eq(res.lexicalPure, false);
    eq(res.strictPass, false);
    ok(res.simplifiedCharsFound.includes('软'), 'must detect simplified 软');
    ok(res.simplifiedCharsFound.includes('溃'), 'must detect simplified 溃');
    ok(res.simplifiedCharsFound.includes('业'), 'must detect simplified 业');
  });

  test('catches Mainland IT lexical leakage written in Traditional glyphs (Google Web Translate defect shape)', () => {
    const res = M5.checkZhTwPurity(
      '該工作室花費 18,500 新台幣升級了視頻捕獲硬件，以提高 60 fps 的流質量，但並未更換辦公室激光印表機。',
      tw04
    );
    eq(res.scriptPure, true);
    eq(res.lexicalPure, false);
    eq(res.strictPass, false);
    ok(res.mainlandLeaksFound.includes('視頻'));
    ok(res.mainlandLeaksFound.includes('硬件'));
    ok(res.mainlandLeaksFound.includes('質量'));
  });

  test('catches HTTP 200 silent English source echo (qwen-mt-uni defect shape)', () => {
    const res = M5.checkZhTwPurity(tw01.authoritativeSource, tw01);
    eq(res.echo, true);
    eq(res.scriptPure, false);
    eq(res.lexicalPure, false);
    eq(res.strictPass, false);
  });
});

describe('BM-Model M5b — Papi et al. (2022) LAAL / StreamLAAL Math & Cascade Derivation (BEL-395)', () => {
  test('computeLaal matches exact closed-form whole-sentence, streaming word-by-word, and over-generation cases', () => {
    // 1. Whole-sentence non-streaming cascade: all 20 tokens emitted at 4,273ms for a 3,000ms turn -> tau=1, LAAL=4,273ms
    const whole = M5.computeLaal({ durationMs: 3000, tokenDelaysMs: new Array(20).fill(4273), refTokenCount: 20 });
    eq(whole.tau, 1);
    eq(whole.laalMs, 4273);

    // 2. Constant-lag word-by-word streaming SimulMT: 4 tokens at [1200, 2200, 3200, 4200] over 4000ms -> gamma=1000, tau=4, LAAL=1200ms
    const stream = M5.computeLaal({ durationMs: 4000, tokenDelaysMs: [1200, 2200, 3200, 4200], refTokenCount: 4 });
    eq(stream.tau, 4);
    eq(stream.laalMs, 1200);

    // 3. Multi-segment StreamLAAL: 10s audio, 10 tokens @ 5000ms, 10 tokens @ 11000ms -> gamma=500, tau=11, sum=33500 -> 3045ms
    const multi = M5.computeStreamLaal({
      durationMs: 10000,
      segments: [{ emitAtMs: 5000, tokenCount: 10 }, { emitAtMs: 11000, tokenCount: 10 }],
      refTokenCount: 20,
    });
    eq(multi.tau, 11);
    eq(multi.laalMs, 3045);

    // 4. Over-generation adaptation: max(|Y|, |Y*|) prevents artificially lowering LAAL when |Y| < |Y*|
    const shortGen = M5.computeLaal({ durationMs: 4000, tokenDelaysMs: [1200, 2200], refTokenCount: 4 });
    eq(shortGen.gammaMsPerToken, 1000);
    eq(shortGen.laalMs, 1200);
  });

  test('deriveM5bCascade reads committed R1/R2/BEL-408 ledgers accurately', () => {
    const c = M5.deriveM5bCascade(ROOT);
    eq(c.r2ClipCount, 20);
    eq(c.r2PostBel408WholeSentenceLaalMs.e2eJudgePassPct, 85);
    eq(c.r2PostBel408WholeSentenceLaalMs.cleanJudgePassPct, 100);
    eq(c.r2PostBel408WholeSentenceLaalMs.blankBarFlashes, 0);
    eq(c.r2PostBel408WholeSentenceLaalMs.forcedGuillotineCuts15m, 0);
    eq(c.r2PostBel408WholeSentenceLaalMs.turn3sLaalMs, 4273);
    eq(c.r1ListenCascade.routes['deepseek-v4-flash'].turn3sLaalMs, 5000);
    eq(c.r1ListenCascade.routes['qwencloud-qwen3.7-plus'].turn3sLaalMs, 6914);
  });
});

describe('BM-Model M5 — Ledger Schema, Provenance, Falsification Guards, SVG, Archive & China Compliance (BEL-395)', () => {
  test('committed model-simul-v1.json passes validateModelSimulLedger & global validateLedger', () => {
    const p = path.join(ROOT, 'bench', 'results', 'models', 'model-simul-v1.json');
    ok(fs.existsSync(p), 'missing bench/results/models/model-simul-v1.json');
    const m5 = JSON.parse(fs.readFileSync(p, 'utf8'));
    const errs = validateModelSimulLedger(m5, ROOT);
    eq(errs.length, 0, errs.join('\n'));

    eq(m5.schema, 'belliedmonkey.bm-bench-model-simul.v1');
    eq(m5.subTablesStrictlySeparated, true);
    eq(m5.compositeScore, null);
    eq(m5.semanticHumanReview, 0);
    eq(m5.qualityPass, false);
    eq(m5.freeCreditSpendUsd, 0);
    ok(m5.costUsd > 0 && m5.costUsd <= 0.35, `costUsd out of (0, 0.35]: ${m5.costUsd}`);
    eq(m5.m5a_dedicatedTextMt.liveModels.length, 8);
    eq(m5.m5a_dedicatedTextMt.archivalOnDeviceControls.length, 2);
    eq(m5.m5b_realtimeSimulMtAndS2s.entries.length, 7);
    for (const row of m5.m5a_dedicatedTextMt.liveModels) {
      eq(row.overall.judged, 24, `${row.id} must have complete 24/24 dual-judge coverage`);
    }

    const active = JSON.parse(fs.readFileSync(resolveActiveLedgerPath(ROOT), 'utf8'));
    const allErrs = validateLedger(active, ROOT);
    eq(allErrs.length, 0, allErrs.join('\n'));
  });

  test('validateModelSimulLedger falsification: catches blended compositeScore, free-credit, cap breach, fabricated unreachable score & secret fields', () => {
    const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'models', 'model-simul-v1.json'), 'utf8'));
    const clone = () => JSON.parse(JSON.stringify(base));

    const mut1 = clone(); mut1.compositeScore = 91.5;
    ok(validateModelSimulLedger(mut1, ROOT).some((e) => e.includes('compositeScore')), 'must reject non-null compositeScore');

    const mut2 = clone(); mut2.subTablesStrictlySeparated = false;
    ok(validateModelSimulLedger(mut2, ROOT).some((e) => e.includes('subTablesStrictlySeparated')), 'must reject blended M5a/M5b');

    const mut3 = clone(); mut3.freeCreditSpendUsd = 0.01;
    ok(validateModelSimulLedger(mut3, ROOT).some((e) => e.includes('freeCreditSpendUsd')), 'must reject non-zero free credit');

    const mut4 = clone(); mut4.costUsd = 0.50;
    ok(validateModelSimulLedger(mut4, ROOT).some((e) => e.includes('cap')), 'must reject spend above $0.35 cap');

    const mut5 = clone(); mut5.qualityPass = true;
    ok(validateModelSimulLedger(mut5, ROOT).some((e) => e.includes('qualityPass')), 'must reject qualityPass=true');

    const mut6 = clone();
    const oai = mut6.m5b_realtimeSimulMtAndS2s.entries.find((x) => x.id === 'openai-realtime');
    oai.qualitySummary = '99% fabricated';
    ok(validateModelSimulLedger(mut6, ROOT).some((e) => e.includes('unreachable')), 'must reject fabricated score on unreachable system');

    const mut7 = clone(); mut7.dataset.dummyKeySha256 = 'deadbeef';
    ok(validateModelSimulLedger(mut7, ROOT).some((e) => e.includes('SHA-256')), 'must reject *KeySha256 field naming');

    const mut8 = clone(); mut8.limitations.push('leaked /workspace/private path');
    ok(validateModelSimulLedger(mut8, ROOT).some((e) => e.includes('forbidden private path')), 'must reject /workspace/ leak');
  });

  test('bm-model-m5-simul.svg is valid SVG, byte-deterministic from ledger, and hygiene-clean', () => {
    const m5 = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'models', 'model-simul-v1.json'), 'utf8'));
    const svgPath = path.join(ROOT, 'bench', 'results', 'charts', 'bm-model-m5-simul.svg');
    ok(fs.existsSync(svgPath), 'missing bench/results/charts/bm-model-m5-simul.svg');
    const onDisk = fs.readFileSync(svgPath, 'utf8');
    const rebuilt = M5.renderM5SimulChartSvg(m5);
    ok(onDisk.startsWith('<svg ') && onDisk.trim().endsWith('</svg>'), 'invalid SVG envelope');
    eq(onDisk, rebuilt, 'committed SVG drifted from renderM5SimulChartSvg(m5)');
    eq(checkTextHygiene(onDisk, 'bm-model-m5-simul.svg').length, 0);
  });

  test('China-flavor M5 projection passes ExportSiteData.assertChinaCompliant with zero foreign brands/hosts', () => {
    const m5 = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'models', 'model-simul-v1.json'), 'utf8'));
    const cnProjection = {
      schema: m5.schema,
      generatedOn: m5.generatedOn,
      m5aChinaModels: m5.m5a_dedicatedTextMt.liveModels
        .filter((m) => m.chinaReachable)
        .map((m) => ({
          id: m.id,
          label: m.label,
          model: m.model,
          judgePassPct: m.overall.judgePassPct,
          entityStrictOkPct: m.overall.entityStrictOkPct,
          zhTwStrictPassPct: m.zhTwGate.strictPassPct,
          p50Ms: m.latencyMs.p50,
          usdPer10kChars: m.cost.usdPer10kChars,
        })),
      m5bChinaEntries: m5.m5b_realtimeSimulMtAndS2s.entries
        .filter((e) => e.chinaReachable)
        .map((e) => ({
          id: e.id,
          label: e.label,
          provenance: e.provenance,
          ruling: e.ruling,
          longSession10mSurvivalPct: e.longSession10mSurvivalPct,
          hourlyCostUsd: e.hourlyCostUsd,
          audioLeavesDevice: e.audioLeavesDevice,
        })),
    };
    ok(cnProjection.m5aChinaModels.length >= 5, 'expected >=5 CN-reachable M5a models');
    ok(cnProjection.m5bChinaEntries.length >= 3, 'expected >=3 CN-reachable M5b entries');
    eq(ExportSiteData.assertChinaCompliant(JSON.stringify(cnProjection), 'model-simul-china-projection'), true);
  });

  test('docs/qa/experiments/bm-bench-m5-simul-20261217 archive SHA256SUMS, hygiene & docs indexes pass', () => {
    const expDir = path.join(ROOT, 'docs', 'qa', 'experiments', 'bm-bench-m5-simul-20261217');
    for (const f of ['REPORT.md', 'MANIFEST.json', 'SHA256SUMS']) {
      ok(fs.existsSync(path.join(expDir, f)), `missing archive file ${f}`);
    }
    const sums = fs.readFileSync(path.join(expDir, 'SHA256SUMS'), 'utf8').trim().split(/\r?\n/).filter(Boolean);
    ok(sums.length >= 6, 'expected >= 6 checksummed files in SHA256SUMS');
    for (const ln of sums) {
      const m = /^([0-9a-f]{64})  (.+)$/.exec(ln);
      ok(m, `malformed SHA256SUMS line: ${ln}`);
      const abs = path.join(ROOT, m[2]);
      ok(fs.existsSync(abs), `missing checksummed file: ${m[2]}`);
      eq(sha256File(abs), m[1], `SHA256 mismatch for ${m[2]}`);
      eq(checkTextHygiene(fs.readFileSync(abs, 'utf8'), m[2]).length, 0);
    }

    const expReadme = fs.readFileSync(path.join(ROOT, 'docs', 'qa', 'experiments', 'README.md'), 'utf8');
    const evalIndex = fs.readFileSync(path.join(ROOT, 'docs', 'evaluations.md'), 'utf8');
    const modelsReadme = fs.readFileSync(path.join(ROOT, 'models', 'README.md'), 'utf8');
    ok(expReadme.includes('bm-bench-m5-simul-20261217'), 'experiment missing in docs/qa/experiments/README.md');
    ok(evalIndex.includes('bm-bench-m5-simul-20261217'), 'experiment missing in docs/evaluations.md');
    ok(evalIndex.includes('models/doubao-seed-translation.md'), 'doubao-seed-translation missing in docs/evaluations.md');
    ok(modelsReadme.includes('doubao-seed-translation.md'), 'doubao-seed-translation missing in models/README.md');
  });
});

if (require.main === module) {
  run().then((pass) => { if (!pass) process.exit(1); });
}
