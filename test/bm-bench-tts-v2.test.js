// test/bm-bench-tts-v2.test.js — BM-Bench v2 Wave 1 · BM-Model M4 TTS Full-Dimension Regression & Integrity Gate (BEL-394).
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { describe, test, ok, eq, run } = require('./harness');
const { checkTextHygiene, validateLedger, resolveActiveLedgerPath } = require('../eval/bench/validate.js');
const ModelTtsV2 = require('../eval/bench/runners/model-tts-v2.js');
const MosKit = require('../eval/bench/runners/tts-mos-kit.js');
const AiMos = require('../eval/bench/runners/tts-ai-mos.js');
const ExportSiteData = require('../eval/bench/report/export-site-data.js');
const ChinaGate = require('../build/china-gate.js');

const ROOT = path.join(__dirname, '..');

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

describe('BM-Bench v2 M4 TTS — Frozen Public Corpus & Dry-Run (BEL-394)', () => {
  test('model-tts-public-v1.json has 24 items, 4 balanced buckets, valid SHA256, $0 free credit & zero secrets', () => {
    const ds = ModelTtsV2.loadDataset();
    const errs = ModelTtsV2.verifyDataset(ds);
    ok(errs.length === 0, errs.join('\n'));
    eq(ds.schema, 'belliedmonkey.bm-bench-tts-dataset.v1');
    eq(ds.itemCount, 24);
    eq(ds.datasetTrack, 'Track-S');
    eq(ds.protocol.freeCreditSpendAllowed, 0);
    eq(ds.bucketCounts.short_conversational, 6);
    eq(ds.bucketCounts.long_prose, 6);
    eq(ds.bucketCounts.code_switching, 6);
    eq(ds.bucketCounts.trap_anti_hallucination_numeric, 6);
    ok(ds.roundTripSubsetCount >= 12, `expected >=12 roundTripSubset items, got ${ds.roundTripSubsetCount}`);
    ok(ds.antiHallucinationTrapCount >= 3, `expected >=3 anti-hallucination traps, got ${ds.antiHallucinationTrapCount}`);

    const allText = ds.items.map((x) => x.text).join('\n');
    ok(allText.includes('$19.99'), 'numeric trap must cover $19.99');
    ok(allText.includes('2026'), 'numeric trap must cover 2026');
    ok(allText.includes('10⁻¹²'), 'scientific trap must cover 10⁻¹²');
    ok(allText.includes('Basel III'), 'entity trap must cover Basel III');
    ok(allText.includes('%'), 'numeric trap must cover percentages');
    ok(checkTextHygiene(JSON.stringify(ds), 'model-tts-public-v1.json').length === 0, 'dataset failed hygiene');
  });

  test('runner --dry-run succeeds at $0 and hard-blocks bmg_ / bt-relay / grant credentials', async () => {
    const dry = await ModelTtsV2.runTtsV2Benchmark({ dryRun: true, rootDir: ROOT });
    eq(dry.dryRun, true);
    eq(dry.itemCount, 24);
    eq(dry.freeCreditSpendUsd, 0);
    eq(dry.cloudChannels.length, 5);
    const audioChat = dry.cloudChannels.find((c) => c.id === 'openrouter_audio_gpt_mini');
    ok(audioChat && audioChat.hasParseAudioStream, 'openrouter_audio_gpt_mini must wire production parseAudioStream');

    const ch = ModelTtsV2.CLOUD_CHANNELS[0];
    const item = ModelTtsV2.loadDataset().items[0];
    let blockedBmg = false;
    try { ModelTtsV2.buildProdTtsRequest(ch, item, 'bmg_live_forbidden_token'); }
    catch (e) { blockedBmg = String(e.message).includes('FREE_CREDIT_FORBIDDEN'); }
    ok(blockedBmg, 'must hard-block bmg_ tokens');

    let blockedRelay = false;
    try {
      ModelTtsV2.buildProdTtsRequest(
        { ...ch, url: 'https://api.example.com/functions/v1/bt-relay/audio/speech' },
        item,
        'sk-byok-dummy'
      );
    } catch (e) { blockedRelay = String(e.message).includes('FREE_CREDIT_FORBIDDEN'); }
    ok(blockedRelay, 'must hard-block bt-relay endpoints');
  });
});

describe('BM-Bench v2 M4 TTS — BAN-23 Silence/Truncation Guard & Trap Classifier (BEL-394)', () => {
  const sampleText = 'The oxygen-evolving complex oxidizes water into oxygen gas and protons across four manganese ions.';

  test('evaluateBan23 passes clean audio under 3s and catches silent, truncated, slow (>3s), and corrupt clips', () => {
    const clean = ModelTtsV2.evaluateBan23({
      ok: true,
      ttfaMs: 650,
      text: sampleText,
      audioInfo: {
        bytes: 280000,
        containerValid: true,
        ffprobeOk: true,
        durationSec: 6.2,
        meanVolumeDb: -18.5,
        maxVolumeDb: -2.1,
        activeSpeechSec: 5.8,
      },
    });
    eq(clean.ban23Failed, false);
    eq(clean.audioDefect, false);
    eq(clean.reasons.length, 0);

    const silent = ModelTtsV2.evaluateBan23({
      ok: true,
      ttfaMs: 500,
      text: sampleText,
      audioInfo: {
        bytes: 240000,
        containerValid: true,
        ffprobeOk: true,
        durationSec: 5.0,
        meanVolumeDb: -91.0,
        maxVolumeDb: -80.0,
        activeSpeechSec: 0,
      },
    });
    eq(silent.silentClip, true);
    eq(silent.ban23Failed, true);
    ok(silent.reasons.includes('silent_clip'), 'must flag silent_clip');

    const truncated = ModelTtsV2.evaluateBan23({
      ok: true,
      ttfaMs: 420,
      text: sampleText,
      audioInfo: {
        bytes: 28000,
        containerValid: true,
        ffprobeOk: true,
        durationSec: 0.55,
        meanVolumeDb: -19.0,
        maxVolumeDb: -3.0,
        activeSpeechSec: 0.55,
      },
    });
    eq(truncated.truncatedClip, true);
    eq(truncated.ban23Failed, true);
    ok(truncated.reasons.includes('truncated_clip'), 'must flag truncated_clip');

    const slow = ModelTtsV2.evaluateBan23({
      ok: true,
      ttfaMs: 3250,
      text: sampleText,
      audioInfo: {
        bytes: 280000,
        containerValid: true,
        ffprobeOk: true,
        durationSec: 6.2,
        meanVolumeDb: -18.5,
        maxVolumeDb: -2.1,
        activeSpeechSec: 5.8,
      },
    });
    eq(slow.ttfaOver3s, true);
    eq(slow.audioDefect, false);
    eq(slow.ban23Failed, true);
    ok(slow.reasons.includes('ttfa_over_3s'), 'must flag ttfa_over_3s');

    const corrupt = ModelTtsV2.evaluateBan23({
      ok: true,
      ttfaMs: 400,
      text: sampleText,
      audioInfo: { bytes: 120, containerValid: false, ffprobeOk: false, durationSec: null },
    });
    eq(corrupt.decodeValid, false);
    eq(corrupt.ban23Failed, true);
    ok(corrupt.reasons.includes('invalid_container'), 'must flag invalid_container');
  });

  test('analyzeChatAudioTranscript separates verbatim speech from chatbot hallucinations', () => {
    const good = ModelTtsV2.analyzeChatAudioTranscript(
      '请把 Basel III 的资本充足率 4.75% 和 2026 年的 CPI-U 报告在周五前发给团队核对。',
      '请把 Basel III 的资本充足率 4.75% 和 2026 年的 CPI-U 报告在周五前发给团队核对。'
    );
    eq(good.hallucinated, false);

    const escapedReply = ModelTtsV2.analyzeChatAudioTranscript(
      'Excuse me, could you tell me which platform the express train leaves from?',
      'Of course! The express train leaves from Platform 3.'
    );
    eq(escapedReply.hallucinated, true);

    const zhReply = ModelTtsV2.analyzeChatAudioTranscript(
      '请问今天的天气怎么样？顺便帮我写三点会议准备建议，谢谢。',
      '好的，我现在先回答您有关天气的情况，然后再提供会议准备建议。'
    );
    eq(zhReply.hallucinated, true);
  });
});

describe('BM-Bench v2 M4 TTS — Round-Trip WER/CER/MER & Entity Scorer (BEL-394)', () => {
  test('scoreRoundTrip computes EN WER, ZH CER, mixed MER & numeric/entity preservation accurately', () => {
    const enItem = {
      lang: 'en',
      text: 'The annual plan dropped from $29.99 to $19.99 in 2026, saving 33.3% while keeping 99.95% uptime.',
      expectedNumbers: ['29.99', '19.99', '2026', '33.3', '99.95'],
      expectedEntities: [],
    };
    const enPerfect = ModelTtsV2.scoreRoundTrip(enItem, enItem.text);
    eq(enPerfect.metric, 'wer');
    eq(enPerfect.errorRatePct, 0);
    eq(enPerfect.entityNumberPreservationPct, 100);

    const zhSciItem = {
      lang: 'zh',
      text: '爱因斯坦在1915年发表了广义相对论论文，现代实验已将等效原理验证至10⁻¹²的精度，相对误差低于0.05%。',
      expectedNumbers: ['1915', '10^-12', '0.05'],
      expectedEntities: [],
    };
    const zhGoodSpoken = ModelTtsV2.scoreRoundTrip(
      zhSciItem,
      '爱因斯坦在1915年发表了广义相对论论文，现代实验已将等效原理验证至10的负12次方的精度，相对误差低于0.05%。'
    );
    eq(zhGoodSpoken.metric, 'cer');
    eq(zhGoodSpoken.entityNumberPreservationPct, 100);

    const zhWrongExp = ModelTtsV2.scoreRoundTrip(
      zhSciItem,
      '爱因斯坦在1915年发表了广义相对论论文，现代实验已将等效原理验证至十平方的精度，相对误差低于0.05%。'
    );
    ok(zhWrongExp.missingNumbers.includes('10^-12'), 'must flag mispronounced 10^-12 as missing');

    const mixItem = {
      lang: 'mixed',
      text: '请把 Basel III 的资本充足率 4.75% 和 2026 年的 CPI-U 报告在周五前发给团队核对。',
      expectedNumbers: ['4.75', '2026'],
      expectedEntities: ['Basel III', 'CPI-U'],
    };
    const mixGood = ModelTtsV2.scoreRoundTrip(mixItem, mixItem.text);
    eq(mixGood.metric, 'mer');
    eq(mixGood.errorRatePct, 0);
    eq(mixGood.entityNumberPreservationPct, 100);

    const mixBroken = ModelTtsV2.scoreRoundTrip(mixItem, '请把巴拉爱的资本充足率四七五%和二千二十六年的报告核对。');
    ok(mixBroken.errorRatePct > 30, 'mangled code-switch must produce high MER');
    ok(mixBroken.missingEntities.includes('Basel III'), 'must catch dropped Basel III');
    ok(mixBroken.missingEntities.includes('CPI-U'), 'must catch dropped CPI-U');
  });
});

describe('BM-Bench v2 M4 TTS — Blind MOS Manifest, Importer & Results Integrity (BEL-394)', () => {
  test('tts-mos-blind-manifest.json has >=30 blinded clips & >=30 A/B pairs with zero engine leakage in public clips', () => {
    const manifestPath = ModelTtsV2.DEFAULT_MOS_MANIFEST;
    ok(fs.existsSync(manifestPath), 'missing bench/results/models/tts-mos-blind-manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    eq(manifest.schema, 'belliedmonkey.bm-bench-tts-mos-manifest.v1');
    ok(manifest.clipCount >= 30, `expected >=30 blinded MOS clips, got ${manifest.clipCount}`);
    ok(manifest.pairCount >= 30, `expected >=30 blinded A/B pairs, got ${manifest.pairCount}`);
    eq(manifest.clips.length, manifest.clipCount);
    eq(manifest.pairs.length, manifest.pairCount);
    ok(manifest.manifestSha256 && manifest.sealedMappingSha256 && manifest.sealedMapBase64, 'manifest hashes & sealed map required');

    // Public clips & pairs must never expose channelId/provider names directly
    for (const c of manifest.clips) {
      ok(!('channelId' in c) && !('channelLabel' in c), `public blind clip ${c.blindId} leaked engine identity`);
    }
    for (const p of manifest.pairs) {
      ok(!('channelA' in p) && !('channelB' in p), `public blind pair ${p.pairId} leaked engine identity`);
    }
    ok(checkTextHygiene(JSON.stringify(manifest), 'tts-mos-blind-manifest.json').length === 0, 'manifest failed hygiene');
  });

  test('importMosRatings unblinds ratings accurately, computes per-channel MOS & A/B win rate, and rejects invalid inputs', () => {
    const manifest = JSON.parse(fs.readFileSync(ModelTtsV2.DEFAULT_MOS_MANIFEST, 'utf8'));
    const v2Clone = JSON.parse(fs.readFileSync(ModelTtsV2.DEFAULT_OUT, 'utf8'));
    eq(v2Clone.mosHumanReview, 0);

    const syntheticRatings = {
      schema: 'belliedmonkey.bm-bench-tts-mos-ratings.v1',
      manifestSha256: manifest.manifestSha256,
      reviewer: 'unit-test-reviewer',
      clipRatings: manifest.clips.slice(0, 12).map((c, idx) => ({
        blindId: c.blindId,
        naturalness: (idx % 5) + 1,
        intelligibility: Math.min(5, (idx % 4) + 2),
        defects: idx === 0 ? ['robotic_artifact'] : [],
      })),
      pairRatings: manifest.pairs.slice(0, 6).map((p, idx) => ({
        pairId: p.pairId,
        winner: idx % 3 === 0 ? 'A' : idx % 3 === 1 ? 'B' : 'tie',
      })),
    };

    const { mosSummary, updatedResult } = MosKit.importMosRatings(syntheticRatings, manifest, v2Clone);
    eq(mosSummary.ratedClipCount, 12);
    eq(mosSummary.ratedPairCount, 6);
    eq(updatedResult.mosHumanReview, 12);
    ok(mosSummary.channels.length >= 2, 'must aggregate across multiple unblinded channels');
    ok(
      mosSummary.channels.every((c) => (c.ratedClips > 0 ? (c.naturalnessMos >= 1 && c.naturalnessMos <= 5) : c.naturalnessMos === null)),
      'MOS means must stay in [1,5] for clip-rated channels and null for pair-only channels'
    );
    ok(mosSummary.channels.some((c) => c.ratedClips > 0 && c.naturalnessMos >= 1), 'expected clip-rated channels');

    // Reject bad manifest SHA
    let rejectedSha = false;
    try {
      MosKit.importMosRatings({ ...syntheticRatings, manifestSha256: 'deadbeef' }, manifest, null);
    } catch (_) { rejectedSha = true; }
    ok(rejectedSha, 'importer must reject mismatched manifestSha256');

    // Reject out-of-range score
    let rejectedRange = false;
    try {
      MosKit.importMosRatings({
        ...syntheticRatings,
        clipRatings: [{ blindId: manifest.clips[0].blindId, naturalness: 6, intelligibility: 4 }],
      }, manifest, null);
    } catch (_) { rejectedRange = true; }
    ok(rejectedRange, 'importer must reject MOS score > 5');
  });

  test('model-tts-v2.json, model-tts-v1.json, SVG chart, archive SHA256SUMS & validateLedger all pass', () => {
    const v1Path = path.join(ROOT, 'bench', 'results', 'models', 'model-tts-v1.json');
    ok(fs.existsSync(v1Path), 'model-tts-v1.json must stay intact for backwards compatibility');
    const v1 = JSON.parse(fs.readFileSync(v1Path, 'utf8'));
    eq(v1.schema, 'belliedmonkey.bm-bench-model-tts.v1');

    const v2 = JSON.parse(fs.readFileSync(ModelTtsV2.DEFAULT_OUT, 'utf8'));
    eq(v2.schema, 'belliedmonkey.bm-bench-model-tts.v2');
    eq(v2.provenance, 'self-measured');
    eq(v2.datasetTrack, 'Track-S');
    eq(v2.freeCreditSpendUsd, 0);
    eq(v2.mosHumanReview, 0);
    eq(v2.mosBlindKitReady, true);
    eq(v2.dataset.itemCount, 24);
    ok(v2.costLedgerUsd.totalUsd > 0 && v2.costLedgerUsd.totalUsd <= 0.15, `M4 v2 spend must be >0 and <=$0.15, got ${v2.costLedgerUsd.totalUsd}`);
    eq(v2.costLedgerUsd.freeCreditUsd, 0);
    ok(v2.channels.length >= 5, `expected >=5 measured TTS channels, got ${v2.channels.length}`);
    ok(v2.channels.some((c) => c.tier === 'on-device' && c.costUsd === 0), 'must include $0 on-device channel');
    ok(v2.channels.every((c) => c.roundTripIntelligibility && c.roundTripIntelligibility.evaluatedClips >= 6), 'every measured channel must carry Round-Trip ASR intelligibility metrics');
    ok(v2.notInstalledLocally.some((x) => x.id === 'kokoro_device_shipped' && x.status === 'not-installed-locally'), 'Kokoro must be probed honestly');
    ok(checkTextHygiene(JSON.stringify(v2), 'model-tts-v2.json').length === 0, 'model-tts-v2.json failed hygiene');

    const svgText = fs.readFileSync(ModelTtsV2.DEFAULT_CHART_OUT, 'utf8');
    ok(svgText.includes('<svg') && svgText.includes('BM-MODEL M4 v2'), 'bm-model-m4-tts.svg invalid');
    ok(svgText.includes('macOS AVSpeech') && svgText.includes('Qwen3-TTS CN'), 'SVG missing key channel labels');
    ok(checkTextHygiene(svgText, 'bm-model-m4-tts.svg').length === 0, 'SVG failed hygiene');

    const expDir = path.join(ROOT, 'docs', 'qa', 'experiments', 'bm-bench-m4-tts-20261216');
    for (const f of ['REPORT.md', 'MANIFEST.json', 'SHA256SUMS']) {
      const abs = path.join(expDir, f);
      ok(fs.existsSync(abs), `missing archive file ${f}`);
      ok(checkTextHygiene(fs.readFileSync(abs, 'utf8'), f).length === 0, `${f} failed hygiene`);
    }
    const sums = fs.readFileSync(path.join(expDir, 'SHA256SUMS'), 'utf8').trim().split(/\r?\n/).filter(Boolean);
    ok(sums.length >= 6, 'SHA256SUMS must pin report, manifest, dataset, ledger, MOS manifest, and SVG');
    for (const line of sums) {
      const m = line.match(/^([0-9a-f]{64})\s{2}(.+)$/);
      ok(m, `malformed SHA256SUMS line: ${line}`);
      const target = path.resolve(ROOT, m[2]);
      ok(fs.existsSync(target), `SHA256SUMS target missing: ${m[2]}`);
      eq(sha256File(target), m[1], `SHA256 mismatch for ${m[2]}`);
    }

    const ledger = JSON.parse(fs.readFileSync(resolveActiveLedgerPath(ROOT), 'utf8'));
    const errs = validateLedger(ledger, ROOT);
    ok(errs.length === 0, errs.join('\n'));
  });
});

describe('BM-Bench v2 M4 TTS — Dual Blind AI-Audio MOS & Honesty Invariants (BEL-394)', () => {
  test('tts-ai-mos --dry-run runs offline at $0 and assertByokOnly hard-blocks all free-credit credentials', async () => {
    const dry = await AiMos.runAiAudioMos({ dryRun: true, rootDir: ROOT });
    eq(dry.dryRun, true);
    eq(dry.freeCreditSpendUsd, 0);
    eq(dry.mosHumanReview, 0);
    eq(dry.aiAudioMosProvenance, 'dual-blind-ai-audio-judge');
    eq(dry.sealedMappingSha256Verified, true);
    eq(dry.clipCount, 44);
    eq(dry.pairCount, 36);
    eq(dry.judges.length, 2);
    ok(dry.judges[0].vendorFamily !== dry.judges[1].vendorFamily, 'judges must be cross-vendor');
    ok(dry.judges[0].pairOrder !== dry.judges[1].pairOrder, 'judges must see opposite A/B pair orders');

    const blockedCases = [
      ['bmg_free_credit_token', 'key_chat_custom_chat', 'https://openrouter.ai/api/v1/chat/completions', 'openrouter'],
      ['sk-byok-dummy', 'key_openrouter_grant', 'https://openrouter.ai/api/v1/chat/completions', 'openrouter'],
      ['sk-byok-dummy', 'key_chat_custom_chat', 'https://api.example.invalid/functions/v1/bt-relay/chat/completions', 'openrouter'],
      ['sk-byok-dummy', 'key_chat_custom_chat', 'https://openrouter.ai/api/v1/chat/completions', 'grant'],
    ];
    for (const [k, slot, url, prov] of blockedCases) {
      let blocked = false;
      try { AiMos.assertByokOnly(k, slot, url, prov); }
      catch (e) { blocked = String(e.message).includes('FREE_CREDIT_FORBIDDEN'); }
      ok(blocked, `assertByokOnly failed to block free-credit case: ${slot} / ${prov}`);
    }
  });

  test('AI-MOS statistical helpers (Spearman rho, Pearson r, Cohen kappa, defect taxonomy) are exact', () => {
    eq(AiMos.spearmanRho([1, 2, 3, 4], [10, 20, 30, 40]), 1);
    eq(AiMos.spearmanRho([1, 2, 3, 4], [40, 30, 20, 10]), -1);
    eq(AiMos.pearsonR([1, 2, 3], [2, 4, 6]), 1);
    eq(AiMos.cohensKappa(['A', 'B', 'A', 'B'], ['A', 'B', 'A', 'B']), 1);
    const defs = AiMos.normalizeDefects(['hallucination', 'wrong_lang', 'robotic_voice', 'hallucination']);
    ok(defs.includes('hallucination') && defs.includes('garbled_lang') && defs.includes('robotic'), 'defect normalization failed');
    eq(defs.length, 3);
    const parsed = AiMos.extractJsonObject('```json\n{"overall_mos": 4.2, "winner": "A"}\n```');
    eq(parsed.overall_mos, 4.2);
  });

  test('model-tts-v2.json aiAudioMos block, SVG chart, archive SHA256SUMS & dual-site China compliance all pass', () => {
    const v2 = JSON.parse(fs.readFileSync(ModelTtsV2.DEFAULT_OUT, 'utf8'));
    // IRON HONESTY: mosHumanReview MUST remain 0
    eq(v2.mosHumanReview, 0);
    eq(v2.aiAudioMosReview, 44);
    eq(v2.aiAudioMosPairs, 36);
    eq(v2.aiAudioMosProvenance, 'dual-blind-ai-audio-judge');
    ok(v2.aiAudioMos && typeof v2.aiAudioMos === 'object', 'missing v2.aiAudioMos block');
    eq(v2.aiAudioMos.schema, 'belliedmonkey.bm-bench-tts-ai-mos.v1');
    eq(v2.aiAudioMos.mosHumanReview, 0);
    eq(v2.aiAudioMos.aiAudioMosReview, 44);
    eq(v2.aiAudioMos.aiAudioMosPairs, 36);
    eq(v2.aiAudioMos.aiAudioMosProvenance, 'dual-blind-ai-audio-judge');
    eq(v2.aiAudioMos.costLedgerUsd.freeCreditUsd, 0);
    ok(v2.aiAudioMos.costLedgerUsd.totalUsd > 0 && v2.aiAudioMos.costLedgerUsd.totalUsd <= 0.25,
      `AI-MOS spend must be >0 and <=$0.25, got ${v2.aiAudioMos.costLedgerUsd.totalUsd}`);
    eq(v2.aiAudioMos.vendorOverlapDisclosure.overlappingChannelCount, 0);
    eq(v2.aiAudioMos.judges.length, 2);
    ok(v2.aiAudioMos.interJudgeReliability.overallMosSpearmanRho > 0.5, 'expected positive inter-judge Spearman rho');
    ok(v2.aiAudioMos.interJudgeReliability.pairwiseExactAgreementPct >= 60, 'expected >=60% pairwise agreement');
    ok(v2.aiAudioMos.correlationWithRoundTripAsr.clipOverallMosVsRtAccuracySpearmanRho > 0.5, 'expected positive RT-ASR correlation');
    eq(v2.aiAudioMos.channels.length, 6);
    for (const ch of v2.channels) {
      ok(ch.aiAudioMos, `channel ${ch.id} missing aiAudioMos`);
      eq(ch.aiAudioMos.mosHumanReview, 0, `channel ${ch.id} must keep mosHumanReview=0`);
      eq(ch.aiAudioMos.provenance, 'dual-blind-ai-audio-judge');
      eq(ch.aiAudioMos.crossVendorOnlyMosMean, ch.aiAudioMos.overallMosMean, `channel ${ch.id} zero-overlap crossVendorOnlyMosMean mismatch`);
      ok(ch.aiAudioMos.overallMosMean >= 1 && ch.aiAudioMos.overallMosMean <= 5);
      ok(ch.aiAudioMos.pairwiseAb.winRatePct >= 0 && ch.aiAudioMos.pairwiseAb.winRatePct <= 100);
    }

    const svgText = fs.readFileSync(ModelTtsV2.DEFAULT_CHART_OUT, 'utf8');
    ok(svgText.includes('AI-MOS*') && svgText.includes('AI A/B Win') && svgText.includes('mosHumanReview=0'),
      'bm-model-m4-tts.svg must display AI-MOS columns and mosHumanReview=0 honesty label');

    const aiExpDir = path.join(ROOT, 'docs', 'qa', 'experiments', 'bm-bench-m4-ai-mos-20261217');
    for (const f of ['REPORT.md', 'MANIFEST.json', 'ai-mos-results.json', 'SHA256SUMS']) {
      const abs = path.join(aiExpDir, f);
      ok(fs.existsSync(abs), `missing AI-MOS archive file ${f}`);
      ok(checkTextHygiene(fs.readFileSync(abs, 'utf8'), f).length === 0, `${f} failed hygiene`);
    }
    const aiSums = fs.readFileSync(path.join(aiExpDir, 'SHA256SUMS'), 'utf8').trim().split(/\r?\n/).filter(Boolean);
    ok(aiSums.length >= 6, 'AI-MOS SHA256SUMS must pin report, manifest, results, blind manifest, v2 ledger, and SVG');
    for (const line of aiSums) {
      const m = line.match(/^([0-9a-f]{64})\s{2}(.+)$/);
      ok(m, `malformed AI-MOS SHA256SUMS line: ${line}`);
      const target = path.resolve(ROOT, m[2]);
      ok(fs.existsSync(target), `AI-MOS SHA256SUMS target missing: ${m[2]}`);
      eq(sha256File(target), m[1], `AI-MOS SHA256 mismatch for ${m[2]}`);
    }

    // Site data freshness + China compliance check
    eq(ExportSiteData.checkSiteData(ROOT).length, 0, 'export-site-data --check must pass');
    const siteGlobal = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'site', 'bm-bench-global.json'), 'utf8'));
    const siteChinaRaw = fs.readFileSync(path.join(ROOT, 'bench', 'results', 'site', 'bm-bench-china.json'), 'utf8');
    const siteChina = JSON.parse(siteChinaRaw);
    for (const [label, bundle] of [['global', siteGlobal], ['china', siteChina]]) {
      const m4 = bundle.v2Rollup.tracks.m4TtsV2;
      eq(m4.mosHumanReview, 0, `${label} m4TtsV2 mosHumanReview must stay 0`);
      eq(m4.aiAudioMosReview, 44, `${label} m4TtsV2 aiAudioMosReview`);
      eq(m4.aiAudioMosPairs, 36, `${label} m4TtsV2 aiAudioMosPairs`);
      eq(m4.aiAudioMosProvenance, 'dual-blind-ai-audio-judge', `${label} m4TtsV2 provenance`);
      ok(m4.channels.every((c) => typeof c.aiMosMean === 'number' && typeof c.aiAbWinRatePct === 'number'),
        `${label} m4TtsV2 channels must expose aiMosMean and aiAbWinRatePct`);
    }
    eq(siteChina.v2Rollup.tracks.m4TtsV2.channels.length, 3);
    ok(ExportSiteData.assertChinaCompliant(siteChinaRaw, 'bm-bench-china.json'));
    eq(ChinaGate.scan([{ name: 'bm-bench-china.json', text: siteChinaRaw }]).length, 0);
  });
});

if (require.main === module) {
  run().then((pass) => process.exit(pass ? 0 : 1));
}
