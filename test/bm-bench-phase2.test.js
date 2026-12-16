// test/bm-bench-phase2.test.js — BM-Bench v1 Phase 2 dedicated regression & integrity gate (BEL-384).
// Covers: BM-Web offline simulator determinism, BM-Docs extraction/MT ledger, BM-Model M4 TTS decode &
// $0 free-credit guard, BM-Model M2b Non-FLEURS held-out control set, archive SHA256SUMS, and secret hygiene.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { describe, test, ok, eq } = require('./harness');
const { checkTextHygiene, validateLedger } = require('../eval/bench/validate.js');
const Byok = require('../eval/bench/lib/byok.js');
const WebSub = require('../eval/bench/runners/web-subtitle.js');
const ModelTts = require('../eval/bench/runners/model-tts.js');
const ModelMt = require('../eval/bench/runners/model-mt.js');
const ModelMtNf = require('../eval/bench/runners/model-mt-nonfleurs.js');

const ROOT = path.join(__dirname, '..');

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

describe('BM-Bench Phase 2 — BM-Web offline determinism & UX invariants (BEL-384)', () => {
  test('web-context-public-v1.json passes SHA256 integrity, CC BY-SA 4.0 license & track checks', () => {
    const ds = WebSub.loadDataset();
    const errs = WebSub.verifyDataset(ds);
    ok(errs.length === 0, errs.join('\n'));
    eq(ds.schema, 'belliedmonkey.bm-bench-web-dataset.v1');
    eq(ds.articleCount, 12);
    eq(ds.subtitleTrackCount, 3);
    eq(ds.protocol.freeCreditSpendAllowed, 0);
  });

  test('YouTube 60s sliding-window simulator runs deterministically at $0 and matches bench/results/web-v1.json', async () => {
    const live = await WebSub.runBenchmark({ rootDir: ROOT, write: false });
    const archivedPath = path.join(ROOT, 'bench', 'results', 'web-v1.json');
    ok(fs.existsSync(archivedPath), 'missing bench/results/web-v1.json');
    const archived = JSON.parse(fs.readFileSync(archivedPath, 'utf8'));

    eq(live.freeCreditSpendUsd, 0);
    eq(live.costUsd, 0);
    eq(live.summary.steadyPreTranslationHitRateFastPct, 100);
    eq(live.summary.steadyPreTranslationHitRateMediumPct, 100);
    eq(live.summary.totalSilentDrops, 0);
    eq(live.summary.lineBudgetCompliancePct, 100);
    ok(live.summary.totalRenderedLineChecks > 5000, 'must exercise thousands of real rendered caption checks');
    eq(live.summary.sameLanguageSkippedApiCalls, 0);
    eq(live.summary.transientHttp500RetryRecoveredAll, true);
    eq(live.summary.starvationVisibleErrorSurfacedAll, true);
    eq(live.layoutGate.fixtureCount, 45);
    eq(live.layoutGate.zeroPerSiteSelectors, true);

    eq(JSON.stringify(live.summary), JSON.stringify(archived.summary), 'live BM-Web simulation drifted from bench/results/web-v1.json');
    ok(checkTextHygiene(JSON.stringify(archived), 'web-v1.json').length === 0, 'web-v1.json failed secret hygiene');
  });

  test('terminology consistency checker distinguishes consistent vs drifted cross-paragraph terms', () => {
    const ds = WebSub.loadDataset();
    const basel = ds.articles.find((a) => a.title === 'Basel III');
    ok(basel, 'missing Basel III article');
    const consistent = WebSub.evaluateTerminologyConsistency(basel, [
      '巴塞尔协议 III 由银行监管委员会发布。',
      '它为银行资本要求设定国际标准。',
      '巴塞尔协议 III 建立在巴塞尔协议 II 之上。',
    ]);
    eq(consistent.consistencyPct, 100);
    const drifted = WebSub.evaluateTerminologyConsistency(basel, [
      '巴塞尔协议 III 由银行监管委员会发布。',
      '它为金融机构资本要求设定国际标准。',
      'Basel III 建立在 Basel II 之上。',
    ]);
    ok(drifted.consistencyPct < 100, 'must catch inconsistent Basel/bank rendering across paragraphs');
  });
});

describe('BM-Bench Phase 2 — BM-Docs extraction & sampled live MT ledger (BEL-384)', () => {
  test('bench/results/docs-v1.json obeys schema, parity, entity-check, $0 free-credit & semanticHumanReview=0', () => {
    const p = path.join(ROOT, 'bench', 'results', 'docs-v1.json');
    ok(fs.existsSync(p), 'missing bench/results/docs-v1.json');
    const docs = JSON.parse(fs.readFileSync(p, 'utf8'));
    eq(docs.schema, 'belliedmonkey.bm-bench-docs.v1');
    eq(docs.freeCreditSpendUsd, 0);
    eq(docs.semanticHumanReview, 0);
    eq(docs.qualityPass, false);
    eq(docs.officialRun, false);
    eq(docs.extraction.allLiveAnchorsMatch, true);
    eq(docs.extraction.allUnitCountsMatch, true);
    ok(docs.extraction.totalExtractedUnits >= 900, 'expected >=900 live extracted OGL units');

    const tp = docs.translationPass;
    eq(tp.sampleCount, 16);
    eq(tp.translatedOkCount, 16);
    eq(tp.unitCountParityPct, 100);
    eq(tp.zeroDroppedUnits, true);
    eq(tp.tableCellAlignmentPct, 100);
    eq(tp.listMarkerPreservationPct, 100);
    eq(tp.entityCheckNoFailPct, 100);
    ok(tp.costUsd > 0 && tp.costUsd <= 0.05, `BM-Docs BYOK spend must be >0 and <=$0.05, got ${tp.costUsd}`);
    ok(checkTextHygiene(JSON.stringify(docs), 'docs-v1.json').length === 0, 'docs-v1.json failed hygiene');
  });
});

describe('BM-Bench Phase 2 — BM-Model M4 TTS decode, guard & ledger (BEL-384)', () => {
  test('inspectAudioBytes validates RIFF/WAVE headers, MP3 headers, mismatch detection & rejects garbage', () => {
    const pcm = Buffer.alloc(24000 * 2 * 2); // 2.0s of 24kHz 16-bit mono PCM
    const wav = ModelTts.wavFromPcm16(pcm, 24000);
    const wInfo = ModelTts.inspectAudioBytes(wav, 'audio/pcm;rate=24000');
    eq(wInfo.containerValid, true);
    eq(wInfo.sniffedType, 'audio/wav');
    eq(wInfo.declaredTypeMismatch, true);
    eq(wInfo.wavMeta.sampleRate, 24000);
    eq(wInfo.wavMeta.durationSec, 2);

    const mp3 = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xfb, 0x90, 0x00]);
    const mInfo = ModelTts.inspectAudioBytes(mp3, 'audio/mpeg');
    eq(mInfo.containerValid, true);
    eq(mInfo.sniffedType, 'audio/mpeg');
    eq(mInfo.declaredTypeMismatch, false);

    const garbage = Buffer.from('not-audio-at-all-1234567890');
    const gInfo = ModelTts.inspectAudioBytes(garbage, 'audio/mpeg');
    eq(gInfo.containerValid, false);
  });

  test('BYOK helper and TTS builder hard-block bmg_ tokens, bt-relay URLs & grant providers', () => {
    const ch = ModelTts.CHANNELS[0];
    let blockedKey = false;
    try { ModelTts.buildTtsRequest(ch, ModelTts.SENTENCES[0], 'bmg_live_grant_token'); }
    catch (e) { blockedKey = String(e.message).includes('FREE_CREDIT_FORBIDDEN'); }
    ok(blockedKey, 'TTS runner must hard-block bmg_ tokens');

    let blockedUrl = false;
    try { Byok.assertNotFreeCredit('sk-byok-dummy', 'https://api.example.com/functions/v1/bt-relay/chat', 'custom'); }
    catch (e) { blockedUrl = String(e.message).includes('FREE_CREDIT_FORBIDDEN'); }
    ok(blockedUrl, 'BYOK guard must hard-block bt-relay endpoints');

    let blockedProv = false;
    try { Byok.assertNotFreeCredit('sk-byok-dummy', 'https://example.com/v1/audio/speech', 'grant_speech'); }
    catch (e) { blockedProv = String(e.message).includes('FREE_CREDIT_FORBIDDEN'); }
    ok(blockedProv, 'BYOK guard must hard-block grant_speech provider');
  });

  test('bench/results/models/model-tts-v1.json obeys schema, $0 free-credit, mosHumanReview=0 & cap <= $0.20', () => {
    const p = path.join(ROOT, 'bench', 'results', 'models', 'model-tts-v1.json');
    ok(fs.existsSync(p), 'missing bench/results/models/model-tts-v1.json');
    const tts = JSON.parse(fs.readFileSync(p, 'utf8'));
    eq(tts.schema, 'belliedmonkey.bm-bench-model-tts.v1');
    eq(tts.freeCreditSpendUsd, 0);
    eq(tts.mosHumanReview, 0);
    ok(tts.costLedgerUsd.totalUsd > 0 && tts.costLedgerUsd.totalUsd <= 0.20, `M4 TTS spend must be <=$0.20, got ${tts.costLedgerUsd.totalUsd}`);
    ok(tts.channels.length >= 4, 'expected >= 4 TTS channel entries');
    ok(tts.channels.some((c) => c.callsOk === 6 && c.containerValidCount === 6), 'expected at least one 6/6 valid TTS channel');
    ok(checkTextHygiene(JSON.stringify(tts), 'model-tts-v1.json').length === 0, 'model-tts-v1.json failed hygiene');
  });
});

describe('BM-Bench Phase 2 — BM-Model M2b Non-FLEURS P_CORRECT Control Set (BEL-384)', () => {
  test('p-correct-nonfleurs-v1.json has 12 items, ZERO FLEURS/ASCEND overlap & explicit synthetic provenance', () => {
    const ds = ModelMtNf.loadDataset();
    const errs = ModelMtNf.verifyDataset(ds);
    ok(errs.length === 0, errs.join('\n'));
    eq(ds.itemCount, 12);
    eq(ds.fleursItemCount, 0);
    eq(ds.ascendItemCount, 0);
    eq(ds.asrSource, 'synthetic-sa-homophone-noise');
    eq(ds.items.filter((x) => x.direction === 'en->zh-CN').length, 6);
    eq(ds.items.filter((x) => x.direction === 'zh-CN->en').length, 6);

    const m2 = ModelMt.loadDataset();
    const m2Pcorrect = new Set(m2.items.filter((x) => x.contract === 'P_CORRECT').map((x) => x.authoritativeSource));
    for (const it of ds.items) {
      ok(!m2Pcorrect.has(it.authoritativeSource), `non-FLEURS item ${it.id} overlapped Phase 1 P_CORRECT`);
    }
  });

  test('bench/results/models/model-mt-nonfleurs-v1.json obeys schema, unified-v1 judge SHA, $0 free-credit & cap <= $0.25', () => {
    const p = path.join(ROOT, 'bench', 'results', 'models', 'model-mt-nonfleurs-v1.json');
    ok(fs.existsSync(p), 'missing bench/results/models/model-mt-nonfleurs-v1.json');
    const nf = JSON.parse(fs.readFileSync(p, 'utf8'));
    eq(nf.schema, 'belliedmonkey.bm-bench-model-mt-nonfleurs.v1');
    eq(nf.freeCreditSpendUsd, 0);
    eq(nf.semanticHumanReview, 0);
    eq(nf.asrSource, 'synthetic-sa-homophone-noise');
    eq(nf.dataset.fleursItemCount, 0);
    eq(nf.dataset.ascendItemCount, 0);
    eq(nf.models.length, 4);
    eq(nf.protocol.translationCalls, 96);
    ok(nf.protocol.judgePromptSkeletonSha256.startsWith('2fa67bbe'), 'judge prompt skeleton must match unified-v1 SHA 2fa67bbe');
    ok(nf.costLedgerUsd.totalUsd > 0 && nf.costLedgerUsd.totalUsd <= 0.25, `M2b spend must be <=$0.25, got ${nf.costLedgerUsd.totalUsd}`);
    ok(nf.hypothesisResult && typeof nf.hypothesisResult.verdictCode === 'string', 'missing scientific hypothesis verdict');
    ok(checkTextHygiene(JSON.stringify(nf), 'model-mt-nonfleurs-v1.json').length === 0, 'model-mt-nonfleurs-v1.json failed hygiene');
  });
});

describe('BM-Bench Phase 2 — Archive integrity, budget ceiling & validator enforcement (BEL-384)', () => {
  test('total Phase 2 BYOK spend stays strictly <= $0.60 with $0.00 free credit', () => {
    const web = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'web-v1.json'), 'utf8'));
    const docs = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'docs-v1.json'), 'utf8'));
    const tts = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'models', 'model-tts-v1.json'), 'utf8'));
    const nf = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'models', 'model-mt-nonfleurs-v1.json'), 'utf8'));

    const totalByok = (web.costUsd || 0) + (docs.translationPass.costUsd || 0)
      + (tts.costLedgerUsd.totalUsd || 0) + (nf.costLedgerUsd.totalUsd || 0);
    ok(totalByok <= 0.60, `Total Phase 2 BYOK spend ($${totalByok.toFixed(6)}) exceeded $0.60 cap`);
    eq(web.freeCreditSpendUsd + docs.freeCreditSpendUsd + tts.freeCreditSpendUsd + nf.freeCreditSpendUsd, 0);
  });

  test('Phase 2 experiment archive has REPORT.md, MANIFEST.json & valid SHA256SUMS free of secrets', () => {
    const expDir = path.join(ROOT, 'docs', 'qa', 'experiments', 'bm-bench-phase2-20261216');
    for (const f of ['REPORT.md', 'MANIFEST.json', 'SHA256SUMS']) {
      const abs = path.join(expDir, f);
      ok(fs.existsSync(abs), `missing Phase 2 archive file ${f}`);
      ok(checkTextHygiene(fs.readFileSync(abs, 'utf8'), f).length === 0, `${f} failed secret hygiene`);
    }
    const sums = fs.readFileSync(path.join(expDir, 'SHA256SUMS'), 'utf8').trim().split(/\r?\n/).filter(Boolean);
    ok(sums.length >= 6, 'SHA256SUMS must pin Phase 2 reports, datasets, and result ledgers');
    for (const line of sums) {
      const m = line.match(/^([0-9a-f]{64})\s{2}(.+)$/);
      ok(m, `malformed SHA256SUMS line: ${line}`);
      const target = path.resolve(ROOT, m[2]);
      ok(fs.existsSync(target), `SHA256SUMS target missing: ${m[2]}`);
      eq(sha256File(target), m[1], `SHA256 mismatch for ${m[2]}`);
    }
  });

  test('validateLedger passes on the complete Phase 2 workspace', () => {
    const pkgVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
    const ledger = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', `v${pkgVersion}.json`), 'utf8'));
    const errs = validateLedger(ledger, ROOT);
    ok(errs.length === 0, errs.join('\n'));
  });
});
