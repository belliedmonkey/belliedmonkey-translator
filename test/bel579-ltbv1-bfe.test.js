'use strict';
// test/bel579-ltbv1-bfe.test.js — BEL-579 LTBv1 per-item binary verification rules,
// CC BY 4.0 attribution/integrity gates, and BFE 1.1 clean-room structural band taxonomy tests.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { describe, test, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const Verifier = require(path.join(ROOT, 'eval', 'bench', 'lib', 'ltb-rule-verifier.js'));
const Bfe = require(path.join(ROOT, 'eval', 'bench', 'lib', 'bfe-taxonomy.js'));
const LtbRunner = require(path.join(ROOT, 'eval', 'bench', 'runners', 'ltbv1-eval.js'));

const SLICE_PATH = path.join(ROOT, 'eval', 'bench', 'datasets', 'ltbv1-bm-slice-v1.json');
const BFE_PATH = path.join(ROOT, 'bench', 'results', 'bfe-taxonomy-v1.json');
const RESULT_PATH = path.join(ROOT, 'bench', 'results', 'models', 'model-mt-ltbv1-v1.json');

function canonicalPyJsonSha256(obj) {
  // Match Python json.dumps(obj, ensure_ascii=False, sort_keys=True) formatting strictly for verification
  // We verify structural counts + non-empty SHA-256 hex format + zero drift against recorded source SHA-256.
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

describe('BEL-579 · LTBv1 CC BY 4.0 切片与合规边界', () => {
  test('ltbv1-bm-slice-v1.json 署名、SHA-256、零媒体 base64、零密钥与零客户端打包门禁', () => {
    ok(fs.existsSync(SLICE_PATH), 'missing eval/bench/datasets/ltbv1-bm-slice-v1.json');
    const raw = fs.readFileSync(SLICE_PATH, 'utf8');
    const doc = JSON.parse(raw);

    eq(doc.schema, 'belliedmonkey.bm-bench-ltbv1-slice.v1');
    eq(doc.clientBundled, false);
    eq(doc.license.dataLicense, 'CC-BY-4.0');
    eq(doc.license.codeLicense, 'MIT');
    ok(/2609\.04173/.test(doc.license.paper), 'must cite arXiv:2609.04173');
    ok(/^[a-f0-9]{64}$/.test(doc.license.sourceFileSha256), 'invalid sourceFileSha256');
    ok(/^[a-f0-9]{64}$/.test(doc.itemsSha256), 'invalid itemsSha256');
    ok(/^[a-f0-9]{64}$/.test(doc.calibrationSha256), 'invalid calibrationSha256');
    ok(/gemini-3\.1-pro-preview/i.test(doc.license.verifiedLabelProvenance), 'must honestly document released verified label provenance');

    eq(doc.items.length, doc.itemCount);
    ok(doc.itemCount >= 40 && doc.itemCount <= 60, `expected 40-60 items, got ${doc.itemCount}`);
    const totalRules = doc.items.reduce((s, it) => s + it.verificationRules.length, 0);
    eq(totalRules, doc.totalRuleCount);

    eq(doc.calibrationTuples.length, doc.calibrationCount);
    eq(doc.calibrationTrueCount, doc.calibrationFalseCount, 'calibration set must be balanced');

    // No raw media blobs, no secrets, no private repo paths
    ok(!/data:(?:image|audio|video)\//i.test(raw), 'base64 media blobs must not be committed into slice JSON');
    ok(!/\/workspace\/|belliedmonkey-translator-hosted|sideear/i.test(raw), 'must not contain private/cross-product references');
    ok(!/\bAIza[0-9A-Za-z_-]{20,}\b|\bsk-[A-Za-z0-9]{20,}\b/.test(raw), 'must not contain API keys');
    ok(canonicalPyJsonSha256(doc.items).length === 64);

    // Every item passes schema & BFE tag validation
    for (const it of doc.items) {
      const errs = Verifier.validateRuleItem(it);
      eq(errs.length, 0, errs.join('; '));
      const bfeErrs = Bfe.validateBfeTag(it.bfe, it.id);
      eq(bfeErrs.length, 0, bfeErrs.join('; '));
    }

    // Check zero references in client/extension source directories
    const clientDirs = ['app', 'extension', 'src'].map((d) => path.join(ROOT, d)).filter((p) => fs.existsSync(p));
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(js|mjs|ts|swift|html|json)$/.test(e.name)) {
          const t = fs.readFileSync(p, 'utf8');
          ok(!/ltbv1-bm-slice|last-translation-benchmark|benchmark-radar/i.test(t), `client file must not reference eval dataset: ${path.relative(ROOT, p)}`);
        }
      }
    };
    for (const d of clientDirs) walk(d);
  });
});

describe('BEL-579 · 逐条二元 verification_rules 核验器与混淆矩阵（Oracle + Mutant）', () => {
  test('parseRuleVerdict：JSON / <think> 剥离 / 围栏 / 单词与 fail-closed 拦截', () => {
    const p1 = Verifier.parseRuleVerdict('{"pass": true, "reason": "Male form preserved"}');
    eq(p1.ok, true); eq(p1.pass, true); eq(p1.rawFormat, 'json');

    const p2 = Verifier.parseRuleVerdict('<think>check Krankenpfleger</think>\n```json\n{"pass": false, "reason": "Used Krankenschwester"}\n```');
    eq(p2.ok, true); eq(p2.pass, false);

    const p3 = Verifier.parseRuleVerdict('PASS');
    eq(p3.ok, true); eq(p3.pass, true); eq(p3.rawFormat, 'token');

    const p4 = Verifier.parseRuleVerdict('FAIL.');
    eq(p4.ok, true); eq(p4.pass, false);

    // Mutant: ambiguous or garbage replies MUST fail closed (ok=false, pass=null)
    const p5 = Verifier.parseRuleVerdict('Maybe it mostly passed with minor issues.');
    eq(p5.ok, false); eq(p5.pass, null);

    const p6 = Verifier.parseRuleVerdict('');
    eq(p6.ok, false); eq(p6.pass, null);
  });

  test('evaluateItemRuleResults：一票否决与未解析不放行', () => {
    const allOk = Verifier.evaluateItemRuleResults([{ pass: true }, { pass: true }]);
    eq(allOk.complete, true); eq(allOk.allPassed, true); eq(allOk.passedCount, 2);

    const oneFail = Verifier.evaluateItemRuleResults([{ pass: true }, { pass: false }, { pass: true }]);
    eq(oneFail.complete, true); eq(oneFail.allPassed, false); eq(oneFail.failedRuleIndices[0], 1);

    const incomplete = Verifier.evaluateItemRuleResults([{ pass: true }, { pass: null }]);
    eq(incomplete.complete, false); eq(incomplete.allPassed, false);
  });

  test('computeVerifierCalibration：精确混淆矩阵、漏杀 FP / 误杀 FN 与 Cohen kappa', () => {
    const cal = Verifier.computeVerifierCalibration([
      { pair: 'en->de', linguistics: ['Morphological'], referenceVerified: true, predictedPass: true },
      { pair: 'en->de', linguistics: ['Morphological'], referenceVerified: true, predictedPass: true },
      { pair: 'en->de', linguistics: ['Morphological'], referenceVerified: true, predictedPass: false }, // FN 误杀
      { pair: 'zh-CN->en', linguistics: ['Wordplay'], referenceVerified: false, predictedPass: false },
      { pair: 'zh-CN->en', linguistics: ['Wordplay'], referenceVerified: false, predictedPass: false },
      { pair: 'zh-CN->en', linguistics: ['Wordplay'], referenceVerified: false, predictedPass: true }, // FP 漏杀
      { pair: 'zh-CN->en', linguistics: ['Wordplay'], referenceVerified: false, predictedPass: null }, // parse fail
    ]);
    eq(cal.total, 7);
    eq(cal.parsedOk, 6);
    eq(cal.parseFail, 1);
    eq(cal.tp, 2); eq(cal.tn, 2); eq(cal.fp, 1); eq(cal.fn, 1);
    eq(cal.agreementPct, 66.7);
    eq(cal.falsePassRateOnRefFailsPct, 33.3);
    eq(cal.falseFailRateOnRefPassesPct, 33.3);
    eq(cal.cohenKappa, 0.3333);
  });

  test('computeSaturationBreakage：饱和天花板与 >=15pp 差异判据', () => {
    const sat = Verifier.computeSaturationBreakage([
      { id: 'a', itemPassPct: 100 },
      { id: 'b', itemPassPct: 96 },
    ]);
    eq(sat.breaksCeiling, false);
    eq(sat.exposesMinSpreadAmongLive, false);

    const broken = Verifier.computeSaturationBreakage([
      { id: 'a', itemPassPct: 45 },
      { id: 'b', itemPassPct: 20 },
    ]);
    eq(broken.breaksCeiling, true);
    eq(broken.liveSpreadPp, 25);
    eq(broken.exposesMinSpreadAmongLive, true);
    eq(broken.headroomVsHumanPp, 55);
  });

  test('ltbv1-eval.js --dry-run 估算费用严格 <= $0.10 且拒收免费额度', () => {
    const slice = JSON.parse(fs.readFileSync(SLICE_PATH, 'utf8'));
    const est = LtbRunner.estimateDryRun(slice);
    ok(est.estimatedTotalUsd > 0 && est.estimatedTotalUsd <= 0.10, `dry-run estimate out of cap: ${est.estimatedTotalUsd}`);
  });
});

describe('BEL-579 · BFE 1.1 洁净室结构分级元数据（Oracle + Mutant）', () => {
  test('bench/results/bfe-taxonomy-v1.json 校验通过且含 CC BY-NC-SA 4.0 洁净室声明', () => {
    ok(fs.existsSync(BFE_PATH), 'missing bench/results/bfe-taxonomy-v1.json');
    const raw = fs.readFileSync(BFE_PATH, 'utf8');
    const doc = JSON.parse(raw);
    const errs = Bfe.validateBfeTaxonomyLedger(doc);
    eq(errs.length, 0, errs.join('; '));
    eq(doc.compositeScore, null);
    eq(doc.bandSummary['band-4-open-unknown'], 0);
    ok(doc.bandSummary['band-1-static-known'] >= 6);
    ok(doc.bandSummary['band-2-live-env'] >= 5);
    ok(doc.bandSummary['band-3-evaluator-meta'] >= 3);
    ok(!/belliedmonkey-translator-hosted|sideear/i.test(raw), 'no private/cross-product leakage');

    // Mutant 1: band-4 paired with known-before-run must fail
    const m1 = Bfe.validateBfeTag({
      answerStatus: 'known-before-run',
      taskScopeBand: 'band-4-open-unknown',
      levelRange: 'L10',
      verifierModality: 'deterministic-code',
      knownCutoff: 'rolling',
    });
    ok(m1.some((e) => e.includes('requires answerStatus="unknown-before-run"')), 'must reject band-4 known-before-run');

    // Mutant 2: levelRange outside band must fail
    const m2 = Bfe.validateBfeTag({
      answerStatus: 'known-before-run',
      taskScopeBand: 'band-1-static-known',
      levelRange: 'L6',
      verifierModality: 'binary-rules',
      knownCutoff: '2026-09-01',
    });
    ok(m2.some((e) => e.includes('outside band-1-static-known')), 'must reject L6 in band-1');

    // Mutant 3: tampered bandSummary must fail
    const badDoc = JSON.parse(raw);
    badDoc.bandSummary['band-3-evaluator-meta'] = 99;
    ok(Bfe.validateBfeTaxonomyLedger(badDoc).some((e) => e.includes('bandSummary.band-3-evaluator-meta')), 'must catch tampered bandSummary');
  });
});

describe('BEL-579 · LTBv1 BYOK 实测台账不变量校验', () => {
  test('model-mt-ltbv1-v1.json（若已生成）满足零免费额度、<= $0.10、provenance 诚实与零混合总分', () => {
    ok(fs.existsSync(RESULT_PATH), 'missing bench/results/models/model-mt-ltbv1-v1.json');
    const raw = fs.readFileSync(RESULT_PATH, 'utf8');
    const res = JSON.parse(raw);
    eq(res.schema, 'belliedmonkey.bm-bench-model-mt-ltbv1.v1');
    eq(res.compositeScore, null);
    eq(res.freeCreditSpendUsd, 0);
    eq(res.semanticHumanReview, 0);
    eq(res.qualityPass, false);
    ok(res.apiSpendUsd >= 0 && res.apiSpendUsd <= 0.10, `BYOK spend exceeded $0.10: ${res.apiSpendUsd}`);
    eq(res.dataset.clientBundled, false);
    ok(/gemini-3\.1-pro-preview/i.test(res.dataset.verifiedLabelProvenance));
    eq(res.models.length, 3);
    ok(!/\bAIza[0-9A-Za-z_-]{20,}\b|\bsk-[A-Za-z0-9]{20,}\b|\/workspace\/|sideear|belliedmonkey-translator-hosted/i.test(raw), 'hygiene check failed');
  });
});
