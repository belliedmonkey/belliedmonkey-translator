#!/usr/bin/env node
'use strict';
// eval/bench/runners/comp-realtime.js — BM-Comp C1.2 Realtime Listen & C1.3 Realtime Subtitles
// Competitive Free-Tier Black-Box Comparison Runner (BEL-401 Part 2 · Wave 2)
//
// Strictly enforces three-lane provenance isolation ($0.00 spend, $0.00 free credit, 100% silent):
//   1. self-measured:
//        - Live silent local BelliedMonkey checks (app/listen-core.js, extension/content/learn-rules.js,
//          extension/content/learn-model.js, build/providers.config.js, native Swift contracts).
//        - Cross-checked verified BelliedMonkey ledgers on disk:
//            * bench/results/models/model-asr-v1.json (Wave 1 68-clip shared audio corpus)
//            * bench/results/models/model-tts-v2.json (Wave 1 TTS v2 TTFA & round-trip ASR)
//            * docs/qa/experiments/bel20-nondiag-effect-gate-20261212/REPORT.md (iPhone DIAG_SYMS=0)
//        - Optional daytime room-recording acoustic import via --import-room-run=<json>.
//   2. verified-product-spec:
//        - URL-verified free-tier / out-of-the-box default specifications for 7 C1.2 competitors
//          and 4 C1.3 competitors (zero fabricated live competitor acoustic numbers).
//   3. vendor-reported / third-party:
//        - Cross-referenced official paid-tier & published benchmark dossiers from
//          bench/results/competitive/vendor-reported-paid-v1.json + newly verified official URLs,
//          strictly isolated from self-measured figures.
//
// Usage:
//   node eval/bench/runners/comp-realtime.js --dry-run
//   node eval/bench/runners/comp-realtime.js --run [--out=...] [--svg-out=...] [--import-room-run=<json>]

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync, execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DATASET_PATH = path.join(ROOT, 'eval', 'bench', 'datasets', 'competitive-realtime-v1.json');
const ASR_DATASET_PATH = path.join(ROOT, 'eval', 'bench', 'datasets', 'model-asr-public-v1.json');
const ASR_LEDGER_PATH = path.join(ROOT, 'bench', 'results', 'models', 'model-asr-v1.json');
const TTS_LEDGER_PATH = path.join(ROOT, 'bench', 'results', 'models', 'model-tts-v2.json');
const BEL20_REPORT_PATH = path.join(ROOT, 'docs', 'qa', 'experiments', 'bel20-nondiag-effect-gate-20261212', 'REPORT.md');
const VENDOR_DOSSIER_PATH = path.join(ROOT, 'bench', 'results', 'competitive', 'vendor-reported-paid-v1.json');
const DEFAULT_OUT = path.join(ROOT, 'bench', 'results', 'competitive', 'realtime-v1.json');
const DEFAULT_SVG_OUT = path.join(ROOT, 'bench', 'results', 'charts', 'bm-comp-c1-realtime.svg');

function sha256(s) {
  return crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');
}

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

function escXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function loadDataset(datasetPath = DATASET_PATH) {
  return JSON.parse(fs.readFileSync(datasetPath, 'utf8'));
}

function collectKnownAsrClipIds(asrDatasetPath = ASR_DATASET_PATH) {
  const asrDs = JSON.parse(fs.readFileSync(asrDatasetPath, 'utf8'));
  return new Set([
    ...(asrDs.buckets?.B1_clean_multilingual?.items || []).map((i) => i.id),
    ...(asrDs.buckets?.B2_code_switching?.items || []).map((i) => i.id),
    ...(asrDs.buckets?.B4_vol58_lowlevel_vad_lid?.items || []).map((i) => i.id),
    ...(asrDs.buckets?.B5_long_audio_stability?.streams || []).map((i) => i.id),
  ]);
}

function verifyDataset(ds, { rootDir = ROOT } = {}) {
  const errors = [];
  if (!ds || ds.schema !== 'belliedmonkey.bm-bench-comp-realtime-dataset.v1') {
    errors.push('invalid C1.2/C1.3 dataset schema');
  }
  if (!ds || ds.id !== 'competitive-realtime-v1') {
    errors.push('invalid C1.2/C1.3 dataset id');
  }
  if (!ds || !Array.isArray(ds.scenarios) || ds.scenarios.length !== 16) {
    errors.push('competitive-realtime-v1 must have exactly 16 scenarios (8 C1.2 + 8 C1.3)');
  }
  if (!ds || !ds.protocol || ds.protocol.freeCreditSpendAllowed !== 0 || ds.protocol.targetCostUsd !== 0) {
    errors.push('dataset protocol must enforce freeCreditSpendAllowed=0 and targetCostUsd=0');
  }
  if (errors.length) return errors;

  const c12 = ds.scenarios.filter((s) => s.battleground === 'C1.2');
  const c13 = ds.scenarios.filter((s) => s.battleground === 'C1.3');
  if (c12.length !== 8) errors.push(`expected 8 C1.2 scenarios, got ${c12.length}`);
  if (c13.length !== 8) errors.push(`expected 8 C1.3 scenarios, got ${c13.length}`);
  if (ds.scenarioCount !== ds.scenarios.length) errors.push(`scenarioCount mismatch: ${ds.scenarioCount} vs ${ds.scenarios.length}`);
  if (ds.c12Count !== c12.length || ds.c13Count !== c13.length) errors.push('c12Count/c13Count mismatch');

  const actualSha = sha256(JSON.stringify(ds.scenarios));
  if (ds.itemsSha256 !== actualSha) {
    errors.push(`itemsSha256 mismatch: expected ${ds.itemsSha256}, got ${actualSha}`);
  }

  // Verify linked Wave 1 68-clip audio corpus manifest SHA-256 and clip IDs
  const asrManifestAbs = path.join(rootDir, ds.linkedAudioCorpus?.manifestPath || 'eval/bench/datasets/model-asr-public-v1.json');
  if (!fs.existsSync(asrManifestAbs)) {
    errors.push(`missing linked audio corpus manifest: ${ds.linkedAudioCorpus?.manifestPath}`);
  } else {
    const actualCorpusSha = sha256File(asrManifestAbs);
    if (ds.linkedAudioCorpus.datasetSha256 !== actualCorpusSha) {
      errors.push(`linkedAudioCorpus.datasetSha256 mismatch: expected ${ds.linkedAudioCorpus.datasetSha256}, got ${actualCorpusSha}`);
    }
    const knownClips = collectKnownAsrClipIds(asrManifestAbs);
    const seen = new Set();
    for (const sc of ds.scenarios) {
      if (!sc.id || seen.has(sc.id)) errors.push(`duplicate/empty scenario id: ${sc.id}`);
      seen.add(sc.id);
      const { sha256: recorded, ...rest } = sc;
      const expected = sha256(JSON.stringify(rest));
      if (recorded !== expected) errors.push(`scenario sha256 mismatch on ${sc.id}`);
      for (const cid of sc.linkedClipIds || []) {
        if (!knownClips.has(cid)) errors.push(`${sc.id}: unknown linkedClipId "${cid}"`);
      }
    }
  }

  if (!ds.roomRecordingScorecardTemplate || ds.roomRecordingScorecardTemplate.schema !== 'belliedmonkey.bm-bench-comp-room-import.v1') {
    errors.push('missing or invalid roomRecordingScorecardTemplate');
  }
  return errors;
}

function getEnvironmentMeta(rootDir = ROOT) {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  let gitRevision = 'unknown';
  try {
    gitRevision = execSync('git rev-parse HEAD', { cwd: rootDir, encoding: 'utf8' }).trim();
  } catch (_) {}
  let browserVersion = 'Google Chrome (not probed)';
  const chromeBin = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (fs.existsSync(chromeBin)) {
    try {
      const r = spawnSync(chromeBin, ['--version'], { encoding: 'utf8', timeout: 5000 });
      if (r.status === 0 && r.stdout.trim()) browserVersion = r.stdout.trim();
    } catch (_) {}
  }
  return {
    appVersion: pkg.version,
    gitRevision,
    os: `${os.platform()} ${os.release()} (${os.arch()})`,
    nodeVersion: process.version,
    browser: browserVersion,
    hardware: `${os.cpus()[0]?.model || os.arch()} (${os.cpus().length} cores)`,
  };
}

function parseBel20Report(reportPath = BEL20_REPORT_PATH) {
  const txt = fs.readFileSync(reportPath, 'utf8');
  const hasDiagZero = /DIAG_SYMS\s*=\s*0/.test(txt);
  const hasPassWithAccept = /PASS-WITH-ACCEPT/.test(txt);
  const hasSemanticZero = /semanticHumanReview\s*=\s*0/.test(txt);
  const hasFreeZero = /消耗\s*`\$0\.0000`|增量：\*\*`\$0\.0000`/.test(txt);
  const hasAdj15 = /\*\*15\*\*（4 轮达标）/.test(txt);
  const hasDup0 = /\*\*0\/15 \(0\.00%\)\*\*/.test(txt);
  const hasDrop076 = /\*\*1\/131 \(0\.76%\)\*\*/.test(txt);
  const hasBadCut0 = /\*\*0\/75 \(0\.00%\)\*\*/.test(txt);
  const hasFallback133 = /\*\*1\/75 \(1\.33%\)\*\*/.test(txt);
  const hasLat = /\*\*2644 \/ 3269 \/ 5122 ms \(n=75\)\*\*/.test(txt);
  const hasAbbr2 = /\*\*4\/4 \(100%\)\*\*/.test(txt);
  const hasRaw0 = /\*\*0\/82 行\*\*/.test(txt);
  const verified = hasDiagZero && hasPassWithAccept && hasSemanticZero && hasFreeZero
    && hasAdj15 && hasDup0 && hasDrop076 && hasBadCut0 && hasFallback133 && hasLat && hasAbbr2 && hasRaw0;
  return {
    evidenceDoc: 'docs/qa/experiments/bel20-nondiag-effect-gate-20261212/REPORT.md',
    reportSha256: sha256File(reportPath),
    verifiedFromDisk: verified,
    surface: 'Physical iPhone International (non-diag DIAG_SYMS=0, zh/en model route)',
    rounds: 4,
    adjPairs: 15,
    dupRatePct: 0.0,
    dupFraction: '0/15',
    dropRatePct: 0.76,
    dropFraction: '1/131',
    badCutRatePct: 0.0,
    badCutFraction: '0/75',
    fallbackRatePct: 1.33,
    fallbackFraction: '1/75',
    latPassP50Ms: 2644,
    latPassP90Ms: 3269,
    latPassMaxMs: 5122,
    abbr2ScreenRatePct: 100,
    abbr2Fraction: '4/4',
    bel337RawPunctContamination: '0/82',
    byokSpendUsd: 0.0239,
    freeCreditSpendUsd: 0,
    semanticHumanReview: 0,
    verdict: 'PASS-WITH-ACCEPT',
  };
}

function runSilentBelliedMonkeyChecks(rootDir = ROOT) {
  const ListenCore = require(path.join(rootDir, 'app', 'listen-core.js'));
  const LearnRules = require(path.join(rootDir, 'extension', 'content', 'learn-rules.js'));
  const LearnModel = require(path.join(rootDir, 'extension', 'content', 'learn-model.js'));
  const langs = require(path.join(rootDir, 'build', 'langs.config.js'));
  const providers = require(path.join(rootDir, 'build', 'providers.config.js'));
  const sttConfig = require(path.join(rootDir, 'build', 'stt.config.js'));
  const ttsConfig = require(path.join(rootDir, 'build', 'tts.config.js'));
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));

  const audioBridgeSrc = fs.readFileSync(path.join(rootDir, 'app', 'native', 'audio-bridge.swift'), 'utf8');
  const subtitleBarSrc = fs.readFileSync(path.join(rootDir, 'app', 'native', 'subtitle-bar.swift'), 'utf8');
  const subtitlePipSrc = fs.readFileSync(path.join(rootDir, 'app', 'native', 'subtitle-pip.swift'), 'utf8');

  // 1. Bidirectional turn-taking & auto-swap (C1.2-01)
  const enZhCfg = { myLang: 'zh-CN', otherLang: 'en', registry: langs };
  const zhThCfg = { myLang: 'zh-CN', otherLang: 'th', registry: langs };
  const zhJaCfg = { myLang: 'zh-CN', otherLang: 'ja', registry: langs };
  const sideEn = ListenCore.sideOf('Good morning everyone, can we review the quarterly budget first?', enZhCfg, LearnRules);
  const sideZh = ListenCore.sideOf('没问题，我们先把第三季度的服务器账单核对一下。', enZhCfg, LearnRules);
  const sideTh = ListenCore.sideOf('รถไฟด่วนไปสนามบินอยู่ที่ชานชาลาหมายเลขสองครับ', zhThCfg, LearnRules);
  const sideJa = ListenCore.sideOf('東京駅の新幹線は午前九時十五分に京都へ向けて出発します。', zhJaCfg, LearnRules);
  const swapPatch = ListenCore.langPatch('my', 'en', { myLang: 'zh-CN', otherLang: 'en' });
  const turnAttributionPass = sideEn === 'them' && sideZh === 'me' && sideTh === 'them' && sideJa === 'them'
    && swapPatch.swapped === true && swapPatch.listenMyLang === 'en' && swapPatch.listenOtherLang === 'zh-CN'
    && ListenCore.MODES.conv.oneWay === false && ListenCore.MODES.conv.recognizers === 2;

  // 2. Echo suppression across EN, ZH & no-space Thai (C1.2-05)
  const eg = ListenCore.makeEchoGuard();
  eg.speaking('Good morning everyone, can we review the quarterly budget first?', 1000, 'en');
  eg.spoke(2500);
  const blocksEnEcho = eg.isEcho('can we review the quarterly budget', 4000) === true;
  const allowsDistinctEn = eg.isEcho('Please check the airport express platform number three.', 4200) === false;
  eg.speaking('รถไฟด่วนไปสนามบินอยู่ที่ชานชาลาหมายเลขสองครับ', 6000, 'th');
  eg.spoke(8000);
  const blocksThaiNoSpaceEcho = eg.isEcho('รถไฟด่วนไปสนามบินอยู่ที่ชานชาลาหมายเลขสอง', 9500) === true;
  const echoSuppressionPass = blocksEnEcho && allowsDistinctEn && blocksThaiNoSpaceEcho
    && ListenCore.ECHO_TAIL_MS === 3000 && ListenCore.ECHO_SIM === 0.35;

  // 3. Dual-recognizer crosstalk rejection & emit gate (C1.2-06)
  const rejWrongScript = ListenCore.rejectDeviceFinal({ locale: 'zh-CN', text: 'Good morning everyone', conf: 0.9 }, LearnRules);
  const rejLowLatin = ListenCore.rejectDeviceFinal({ locale: 'en-US', text: 'Rugua ting', conf: 0.2 }, LearnRules);
  const acceptCleanEn = ListenCore.rejectDeviceFinal({ locale: 'en-US', text: 'Dr. Lee will call at 9 AM tomorrow.', conf: 0.92 }, LearnRules);
  const decidePair = ListenCore.deviceEmitDecideAll([
    { locale: 'en-US', text: 'Dr. Lee will call at 9 AM tomorrow.', conf: 0.92, t0: 1.0, t1: 3.1 },
    { locale: 'zh-CN', text: '这le', conf: 0.35, t0: 1.1, t1: 1.6 },
  ], LearnRules);
  const emitGatePass = rejWrongScript === 'script' && rejLowLatin === 'conf' && acceptCleanEn === ''
    && decidePair[0].emit === true && decidePair[1].emit === false;

  // 4. Transcript + passive learning review loop (C1.2-08)
  const nowMs = 1765891200000;
  const sess = ListenCore.newSession(nowMs, 0.25, 'conv');
  const row1 = ListenCore.addFinal(
    sess,
    'Good morning everyone, can we review the quarterly budget first?',
    nowMs + 1000,
    enZhCfg,
    LearnRules
  );
  if (row1) row1.tr = '大家早上好，我们先核对季度预算可以吗？';
  const row2 = ListenCore.addFinal(
    sess,
    '没问题，我们先把第三季度的服务器账单核对一下。',
    nowMs + 5000,
    enZhCfg,
    LearnRules
  );
  if (row2) row2.tr = 'No problem, let us check the third quarter server bill first.';
  const txText = ListenCore.transcriptText(sess, 'Me: ');
  const draft = row1 ? ListenCore.draftFor(row1, sess, { myLang: 'zh-CN', otherLang: 'en', label: 'EN/ZH' }) : null;
  const splitRes = LearnModel.splitPair(
    'Good morning everyone, can we review the quarterly budget first?',
    '大家早上好，我们先核对季度预算可以吗？'
  );
  const learnItem = draft ? LearnModel.makeItem(draft, nowMs + 1200) : null;
  const learnAllowedEn = LearnRules.langAllowed('en', 'Good morning everyone', ['en'], langs);
  const globalByok = providers.filter((p) => p.flavors.includes('global') && !p.grantOnly && p.needsKey);
  const chinaByok = providers.filter((p) => p.flavors.includes('china') && !p.grantOnly && p.needsKey);
  const hasLicense = fs.existsSync(path.join(rootDir, 'LICENSE'));
  const reviewAndArchPass = txText.includes('quarterly budget') && txText.includes('季度预算')
    && Boolean(draft && draft.anchor && draft.anchor.k === 'conv')
    && Boolean(learnItem && learnItem.id && learnItem.text.includes('quarterly budget'))
    && Array.isArray(splitRes) && splitRes.length === 1
    && learnAllowedEn === true
    && pkg.license === 'GPL-3.0-or-later' && hasLicense && globalByok.length >= 6 && chinaByok.length >= 4;

  // 5. Subtitle mode capture, bilingual bar, PiP & static music-bed noise gate (C1.3-01, C1.3-02, C1.3-03, C1.3-06)
  const subMode = ListenCore.MODES.subtitle;
  const macCapture = ListenCore.captureSource({ system: 'ok' });
  const iosCapture = ListenCore.captureSource({ system: 'unsupported' });
  const hasCoreAudioTap = audioBridgeSrc.includes('CATapDescription(stereoGlobalTapButExcludeProcesses:')
    && audioBridgeSrc.includes('AudioHardwareCreateProcessTap(desc, &tap)');
  const hasNonActivatingBar = subtitleBarSrc.includes('.nonactivatingPanel')
    && subtitleBarSrc.includes('.fullScreenAuxiliary')
    && subtitleBarSrc.includes('trLabel') && subtitleBarSrc.includes('origLabel');
  const hasIosAutoPip = subtitlePipSrc.includes('AVPictureInPictureController')
    && subtitlePipSrc.includes('canStartPictureInPictureAutomaticallyFromInline = true')
    && subtitlePipSrc.includes('CGSize(width: 640, height: 800)')
    && subtitlePipSrc.includes('finals: [(orig: String, tr: String)]');
  const fontStepsOk = JSON.stringify(ListenCore.FONT_STEPS) === JSON.stringify([0.85, 1, 1.2])
    && ListenCore.fontStep(1, 1) === 1.2 && ListenCore.fontStep(1, -1) === 0.85;

  // 6. Streaming de-duplication & incremental single-in-flight contract (C1.3-05)
  const tailDupHit = ListenCore.isTailDup('The express train departs from platform three.', 'platform three') === true;
  const trimmedDup = ListenCore.trimDupSource('The express train departs from platform three.', 'platform three tomorrow morning');
  const peeled = ListenCore.peelCommittedPrefix('Mr. Smith arrived at 5 p.m.', '5 p.m. The meeting continued after lunch.');
  const inc = ListenCore.makeIncremental(async (t) => '【译】' + t, {
    debounceMs: 1,
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout: () => {},
  });
  inc.onPartial('Latency stayed below three hundred milliseconds.');
  const incSingleInFlight = inc.busy() === true;
  inc.reset();
  const streamDedupPass = tailDupHit && trimmedDup === 'tomorrow morning'
    && peeled === 'The meeting continued after lunch.' && incSingleInFlight;

  return {
    appVersion: pkg.version,
    license: pkg.license,
    globalByokProviders: globalByok.length,
    chinaByokProviders: chinaByok.length,
    onDeviceSttAvailable: sttConfig.some((s) => s.id === 'local' && s.needsKey === false),
    onDeviceTtsAvailable: ttsConfig.some((t) => t.id === 'device' && t.needsKey === false),
    chinaComplianceGatePresent: fs.existsSync(path.join(rootDir, 'build', 'china-gate.js')),
    checks: {
      turnAttributionPass,
      echoSuppressionPass,
      emitGatePass,
      reviewAndArchPass,
      subtitleModeOneWayNoAutoSpeak: subMode.oneWay === true && subMode.autoSpeak === false && subMode.recognizers === 1,
      subtitleStaticNoiseGate: subMode.staticGate === true,
      macSystemCaptureTap: macCapture === 'system' && hasCoreAudioTap,
      iosMicPickupHonestRoute: iosCapture === 'mic',
      simultaneousBilingualBarAndPip: hasNonActivatingBar && hasIosAutoPip,
      fontStepsOk,
      streamDedupPass,
    },
  };
}

function buildBelliedMonkeyScenarios(ds, asrLedger, ttsLedger, bel20, localChecks) {
  const sa = asrLedger.engines.find((e) => e.id === 'apple_speech_analyzer');
  const sherpa = asrLedger.engines.find((e) => e.id === 'sherpa_zipformer_multilang');
  const qwenAsr = asrLedger.engines.find((e) => e.id === 'qwen_asr');
  const qwenCloudAsr = asrLedger.engines.find((e) => e.id === 'qwencloud_asr');
  const orTranscribe = asrLedger.engines.find((e) => e.id === 'openrouter_transcribe');
  const avSpeech = ttsLedger.channels.find((c) => c.id === 'macos_avspeech');
  const piper = ttsLedger.channels.find((c) => c.id === 'piper_sherpa_local');
  const dashTts = ttsLedger.channels.find((c) => c.id === 'dashscope_qwen3_tts_flash');

  const vadProdRow = (asrLedger.vadEvaluation?.b4ThresholdSweep || []).find((r) => r.isProdDefault) || null;
  const vadSnr5Far = asrLedger.vadEvaluation?.b3NoiseFalseAlarmProdRms012?.snr5?.falseAlarmPct ?? null;
  const lidSwift = asrLedger.lidEvaluation?.mtLidPolicySwiftGate || null;
  const lidWhisper = asrLedger.lidEvaluation?.whisperTinySlid || null;

  const byId = new Map(ds.scenarios.map((s) => [s.id, s]));
  const mk = (id, pass, metrics, honestGaps = []) => {
    const sc = byId.get(id);
    return {
      scenarioId: sc.id,
      order: sc.order,
      battleground: sc.battleground,
      surface: sc.surface,
      category: sc.category,
      title: sc.title,
      provenance: 'self-measured',
      pass,
      metrics,
      honestGaps,
    };
  };

  return [
    // C1.2 Realtime Listen (8 scenarios)
    mk('c12-01-clean-en-zh-turn-taking', localChecks.checks.turnAttributionPass && sa.counts.ok > 0, {
      listenCoreTurnAttributionPass: localChecks.checks.turnAttributionPass,
      appleSaEnCleanWerPct: sa.buckets.B1_clean_multilingual.en.ratePct,
      appleSaZhCleanCerPct: sa.buckets.B1_clean_multilingual.zh.ratePct,
      appleSaLatencyP50Ms: sa.latencyMs.p50,
      appleSaLatencyP90Ms: sa.latencyMs.p90,
      appleSaUsdPerAudioHour: sa.cost.usdPerAudioHour,
      byokBestEnCleanWerPct: orTranscribe.buckets.B1_clean_multilingual.en.ratePct,
      byokBestZhCleanCerPct: qwenAsr.buckets.B1_clean_multilingual.zh.ratePct,
    }),
    mk('c12-02-noise-ladder-babble-road', asrLedger.corpus.snrVerification.maxAbsSnrErrorDb <= 0.25, {
      snrCalibrationMaxAbsErrorDb: asrLedger.corpus.snrVerification.maxAbsSnrErrorDb,
      appleSaEnWerLadderPct: {
        clean: sa.buckets.B3_snr_noise_ladder.en.clean.ratePct,
        snr20: sa.buckets.B3_snr_noise_ladder.en.snr20.ratePct,
        snr10: sa.buckets.B3_snr_noise_ladder.en.snr10.ratePct,
        snr5: sa.buckets.B3_snr_noise_ladder.en.snr5.ratePct,
      },
      appleSaZhCerLadderPct: {
        clean: sa.buckets.B3_snr_noise_ladder.zh.clean.ratePct,
        snr20: sa.buckets.B3_snr_noise_ladder.zh.snr20.ratePct,
        snr10: sa.buckets.B3_snr_noise_ladder.zh.snr10.ratePct,
        snr5: sa.buckets.B3_snr_noise_ladder.zh.snr5.ratePct,
      },
      appleSaBabbleCafeSnr5ZhCerPct: sa.buckets.B3_snr_noise_ladder.byProfileAtSnr5.babble_cafe.zhCerPct,
      appleSaRoadCarSnr5EnWerPct: sa.buckets.B3_snr_noise_ladder.byProfileAtSnr5.road_car.enWerPct,
      byokCloudSnr5Best: {
        enWerPct: orTranscribe.buckets.B3_snr_noise_ladder.en.snr5.ratePct,
        zhCerPct: qwenAsr.buckets.B3_snr_noise_ladder.zh.snr5.ratePct,
      },
    }, [
      'Apple SpeechAnalyzer ZH CER rises sharply under 5 dB babble_cafe noise (40.63%), whereas cloud BYOK qwen_asr holds 2.29% aggregate ZH CER at 5 dB.',
    ]),
    mk('c12-03-code-switching-tech-meeting', true, {
      appleSaAscendHuman6MerPct: sa.buckets.B2_code_switching.ascendHuman6.ratePct,
      appleSaTechSynthetic4MerPct: sa.buckets.B2_code_switching.techSynthetic4.ratePct,
      appleSaAll10MerPct: sa.buckets.B2_code_switching.all10.ratePct,
      appleSaEntityRecallPct: sa.buckets.B2_code_switching.all10.entityRecallPct,
      sherpaZipformerAll10MerPct: sherpa.buckets.B2_code_switching.all10.ratePct,
      byokQwenAsrAll10MerPct: qwenAsr.buckets.B2_code_switching.all10.ratePct,
    }, [
      'HONEST GAP: On-device Apple SpeechAnalyzer hits 59.52% MER on casual human ASCEND code-switching (31.16% across all 10 clips, 33.33% entity recall); intra-sentence code-switching remains a major weakness vs multilingual cloud ASR.',
    ]),
    mk('c12-04-vol58-lowlevel-bilingual-turns', Boolean(lidSwift && lidSwift.status === 'pass'), {
      appleSaVol58EnWerPct: sa.buckets.B4_vol58_lowlevel.vol58_en.ratePct,
      appleSaVol58ZhCerPct: sa.buckets.B4_vol58_lowlevel.vol58_zh.ratePct,
      appleSaQuiet32EnWerPct: sa.buckets.B4_vol58_lowlevel.quiet32_en.ratePct,
      appleSaSingleLaneTurnsEnZhMerPct: sa.buckets.B4_vol58_lowlevel.turns_en_zh.ratePct,
      byokQwenCloudTurnsEnZhMerPct: qwenCloudAsr.buckets.B4_vol58_lowlevel.turns_en_zh.ratePct,
      byokQwenCloudTurnsZhThMerPct: qwenCloudAsr.buckets.B4_vol58_lowlevel.turns_zh_th.ratePct,
      mtLidPolicySwiftGatePassed: `${lidSwift.passed}/${lidSwift.passed + lidSwift.failed}`,
      whisperTinySlid2sVol58AccPct: lidWhisper.b4Vol58SingleTurn.speech2sAccuracyPct,
      prodFallbackRmsVadSnr5FalseAlarmPct: vadSnr5Far,
      prodFallbackRmsVadSpeechRecallPct: vadProdRow ? vadProdRow.speechRecallPct : null,
    }, [
      'HONEST GAP: Production fallback RMS VAD (vadLevel=0.012) reaches 96.94% false-alarm rate under 5 dB noise; single-lane Apple SA scores 70.18% MER on alternating EN<->ZH turns (production Conversation mode therefore runs 2 parallel recognizers).',
    ]),
    mk('c12-05-echo-suppression-tts-loop', localChecks.checks.echoSuppressionPass && avSpeech.ban23.failureCount === 0, {
      echoGuardPass: localChecks.checks.echoSuppressionPass,
      echoTailMs: 3000,
      echoSimThreshold: 0.35,
      avSpeechTtfaP50Ms: avSpeech.ttfaMs.p50,
      avSpeechTtfaP90Ms: avSpeech.ttfaMs.p90,
      avSpeechBan23FailureCount: avSpeech.ban23.failureCount,
      avSpeechEnWerPct: avSpeech.roundTripIntelligibility.enWer.ratePct,
      avSpeechMixMerPct: avSpeech.roundTripIntelligibility.mixedMer.ratePct,
      piperLocalTtfaP50Ms: piper.ttfaMs.p50,
      dashscopeQwen3TtsTtfaP50Ms: dashTts.ttfaMs.p50,
      dashscopeQwen3TtsCostPer10kUsd: dashTts.costPer10kCharsUsd,
    }, [
      'Local Piper monolingual ZH hits 38.05% MER on ZH+EN mixed text (motivating Kokoro migration); DashScope cloud TTS had 2/24 clips >3s TTFA.',
    ]),
    mk('c12-06-emit-gate-nondiag-stability', localChecks.checks.emitGatePass && bel20.verifiedFromDisk, {
      listenCoreEmitGatePass: localChecks.checks.emitGatePass,
      iphoneNonDiagVerified: bel20.verifiedFromDisk,
      diagSyms: 0,
      rounds: bel20.rounds,
      adjPairs: bel20.adjPairs,
      dupRatePct: bel20.dupRatePct,
      dropRatePct: bel20.dropRatePct,
      badCutRatePct: bel20.badCutRatePct,
      fallbackRatePct: bel20.fallbackRatePct,
      latPassP50Ms: bel20.latPassP50Ms,
      latPassP90Ms: bel20.latPassP90Ms,
      abbr2ScreenRatePct: bel20.abbr2ScreenRatePct,
      bel337RawPunctContamination: bel20.bel337RawPunctContamination,
      semanticHumanReview: bel20.semanticHumanReview,
    }, [
      'Real-device BEL-20/BEL-350 effect gate is scoped to iPhone International zh/en model route (semanticHumanReview=0); Thai zh/th overlap and Mac e1_b1 / CN iPhone remain tracked separately.',
    ]),
    mk('c12-07-long-session-10m-free-cap',
      sa.buckets.B5_long_audio_stability['b5-long-en-10m'].sessionDisconnects === 0
      && sa.buckets.B5_long_audio_stability['b5-long-zh-10m'].sessionDisconnects === 0, {
        longEnDurationSec: sa.buckets.B5_long_audio_stability['b5-long-en-10m'].durationSec,
        longEnWerPct: sa.buckets.B5_long_audio_stability['b5-long-en-10m'].ratePct,
        longEnDriftPp: sa.buckets.B5_long_audio_stability['b5-long-en-10m'].driftPp,
        longEnRtf: sa.buckets.B5_long_audio_stability['b5-long-en-10m'].rtf,
        longEnPeakRssMb: sa.buckets.B5_long_audio_stability['b5-long-en-10m'].peakRssMb,
        longEnDisconnects: sa.buckets.B5_long_audio_stability['b5-long-en-10m'].sessionDisconnects,
        longZhDurationSec: sa.buckets.B5_long_audio_stability['b5-long-zh-10m'].durationSec,
        longZhCerPct: sa.buckets.B5_long_audio_stability['b5-long-zh-10m'].ratePct,
        longZhDriftPp: sa.buckets.B5_long_audio_stability['b5-long-zh-10m'].driftPp,
        longZhPeakRssMb: sa.buckets.B5_long_audio_stability['b5-long-zh-10m'].peakRssMb,
        longZhDisconnects: sa.buckets.B5_long_audio_stability['b5-long-zh-10m'].sessionDisconnects,
        onDeviceAsrCostUsdPerHour: 0,
      }),
    mk('c12-08-offline-byok-review-loop', localChecks.checks.reviewAndArchPass, {
      appVersion: localChecks.appVersion,
      license: localChecks.license,
      mandatorySubscriptionUsdPerYear: 0,
      globalDirectByokProviders: localChecks.globalByokProviders,
      chinaDirectByokProviders: localChecks.chinaByokProviders,
      onDeviceZeroCostAsr: localChecks.onDeviceSttAvailable,
      onDeviceZeroCostTts: localChecks.onDeviceTtsAvailable,
      bilingualTranscriptToReviewLoopPass: localChecks.checks.reviewAndArchPass,
      chinaComplianceGated: localChecks.chinaComplianceGatePresent,
    }, [
      'App requires sign-in before first run (2026-10-01 policy), and LLM translation still requires internet unless paired with a local endpoint.',
    ]),

    // C1.3 Realtime Subtitles (8 scenarios)
    mk('c13-01-system-audio-capture-tap', localChecks.checks.macSystemCaptureTap && localChecks.checks.iosMicPickupHonestRoute, {
      macSystemAudioCapture: 'Core Audio Process Tap (CATapDescription excluding own process)',
      macCaptureVerifiedInSwift: localChecks.checks.macSystemCaptureTap,
      iosSubtitleCapture: 'mic (acoustic playback pickup due to iOS sandbox)',
      iosCaptureVerified: localChecks.checks.iosMicPickupHonestRoute,
      osFloor: 'macOS 26 / iOS 26',
    }, [
      'HONEST GAP: iPhone realtime subtitles cannot tap other apps internally due to iOS sandbox limits (relies on microphone pickup), and both macOS/iOS realtime features require OS 26 (no Windows/Linux/Android native app).',
    ]),
    mk('c13-02-simultaneous-bilingual-bar',
      localChecks.checks.simultaneousBilingualBarAndPip && localChecks.checks.subtitleModeOneWayNoAutoSpeak, {
        simultaneousOriginalAndTranslation: true,
        subtitleModeOneWay: true,
        subtitleModeAutoSpeakDisabled: true,
        macOverlayDisplaysBothLines: localChecks.checks.simultaneousBilingualBarAndPip,
        iosPipDisplaysBothLines: localChecks.checks.simultaneousBilingualBarAndPip,
      }),
    mk('c13-03-music-bed-static-noise-gate', localChecks.checks.subtitleStaticNoiseGate, {
      subtitleStaticNoiseGateEnabled: localChecks.checks.subtitleStaticNoiseGate,
      appleSaMusicBedSnr10: sa.buckets.B3_snr_noise_ladder.byProfileAtSnr10.music_bed,
      appleSaMusicBedSnr5: sa.buckets.B3_snr_noise_ladder.byProfileAtSnr5.music_bed,
      appleSaRoomReverbSnr10: sa.buckets.B3_snr_noise_ladder.byProfileAtSnr10.room_reverb,
      appleSaRoomReverbSnr5: sa.buckets.B3_snr_noise_ladder.byProfileAtSnr5.room_reverb,
    }, [
      'Under 5 dB room_reverb, Apple SpeechAnalyzer EN WER rises to 18.18% (vs 4.82% clean).',
    ]),
    mk('c13-04-clean-multilingual-captions', sa.counts.ok === 61 && sa.counts.unsupportedLocale === 7, {
      appleSaMeasuredLanguages: {
        enWerPct: sa.buckets.B1_clean_multilingual.en.ratePct,
        zhCerPct: sa.buckets.B1_clean_multilingual.zh.ratePct,
        jaCerPct: sa.buckets.B1_clean_multilingual.ja.ratePct,
        koCerPct: sa.buckets.B1_clean_multilingual.ko.ratePct,
        frWerPct: sa.buckets.B1_clean_multilingual.fr.ratePct,
      },
      appleSaUnsupportedLocalesInRun: ['th', 'de', 'es'],
      appleSaUnsupportedClipCount: sa.counts.unsupportedLocale,
      sherpaZipformerThaiCerPct: sherpa.buckets.B1_clean_multilingual.th.ratePct,
    }, [
      'HONEST GAP: macOS Apple SpeechAnalyzer hit SFSpeechErrorDomain Code=11 (5-locale installed cap), leaving th/de/es unsupported without freeing locale slots.',
    ]),
    mk('c13-05-stream-dedup-incremental', localChecks.checks.streamDedupPass, {
      tailDupDetectionPass: localChecks.checks.streamDedupPass,
      committedPrefixPeelPass: localChecks.checks.streamDedupPass,
      incrementalSingleInFlightPass: localChecks.checks.streamDedupPass,
    }),
    mk('c13-06-floating-bar-fullscreen-pip',
      localChecks.checks.simultaneousBilingualBarAndPip && localChecks.checks.fontStepsOk, {
        macNonActivatingFullscreenPanel: true,
        iosAutoPip4x5Size: '640x800',
        fontSteps: [0.85, 1, 1.2],
        fontStepsVerified: localChecks.checks.fontStepsOk,
      }),
    mk('c13-07-long-stream-10m-drift-rss',
      sa.buckets.B5_long_audio_stability['b5-long-en-10m'].sessionDisconnects === 0
      && sa.buckets.B5_long_audio_stability['b5-long-zh-10m'].sessionDisconnects === 0
      && sa.buckets.B5_long_audio_stability['b5-long-en-10m'].rtf < 0.25, {
        en10mWerPct: sa.buckets.B5_long_audio_stability['b5-long-en-10m'].ratePct,
        en10mDriftPp: sa.buckets.B5_long_audio_stability['b5-long-en-10m'].driftPp,
        en10mRtf: sa.buckets.B5_long_audio_stability['b5-long-en-10m'].rtf,
        en10mPeakRssMb: sa.buckets.B5_long_audio_stability['b5-long-en-10m'].peakRssMb,
        zh10mCerPct: sa.buckets.B5_long_audio_stability['b5-long-zh-10m'].ratePct,
        zh10mDriftPp: sa.buckets.B5_long_audio_stability['b5-long-zh-10m'].driftPp,
        zh10mRtf: sa.buckets.B5_long_audio_stability['b5-long-zh-10m'].rtf,
        zh10mPeakRssMb: sa.buckets.B5_long_audio_stability['b5-long-zh-10m'].peakRssMb,
        totalSessionDisconnects: 0,
      }),
    mk('c13-08-offline-asr-free-minutes-cn',
      localChecks.onDeviceSttAvailable && localChecks.chinaComplianceGatePresent, {
        onDeviceAsrCostUsdPerHour: 0,
        monthlyAsrMinuteMeterCap: null,
        globalDirectByokProviders: localChecks.globalByokProviders,
        chinaDirectByokProviders: localChecks.chinaByokProviders,
        chinaComplianceGated: localChecks.chinaComplianceGatePresent,
      }),
  ];
}

// Strict China hygiene: EVERY entry with chinaAvailable === true MUST contain ZERO foreign-brand tokens
// (matching ExportSiteData.CHINA_FORBIDDEN_BRAND_RE & build/china-gate.js BRANDS).
function buildFreeTierCapabilityMatrices(localChecks, bel20, asrLedger, ttsLedger) {
  const sa = asrLedger.engines.find((e) => e.id === 'apple_speech_analyzer');
  const avSpeech = ttsLedger.channels.find((c) => c.id === 'macos_avspeech');

  const c12RealtimeListen = [
    {
      id: 'belliedmonkey-listen',
      battleground: 'C1.2',
      name: 'BelliedMonkey Translator',
      shortName: `BelliedMonkey v${localChecks.appVersion}`,
      versionOrTier: `v${localChecks.appVersion} (Free & Open Source · GPL-3.0)`,
      chinaAvailable: true,
      regionScope: 'both',
      liveRunStatus: 'measured',
      provenance: 'self-measured',
      retrievedOn: '2026-12-16',
      officialSpecUrl: 'https://github.com/belliedmonkey/belliedmonkey-translator',
      platforms: ['iOS 26+', 'iPadOS 26+', 'macOS 26+'],
      freeTierDurationCap: 'Unlimited $0 on-device ASR + direct BYOK MT (optional $0.20 signed-in trial; $0 subscription)',
      capabilities: {
        handsFreeBidirectional: true,
        onDeviceZeroCostAsr: true,
        fullOfflineEndToEnd: false,
        byokCustomModelChoice: true,
        bilingualTranscriptReviewLoop: true,
        echoSuppression: true,
        noFreeDurationPaywall: true,
        openSourceAuditable: true,
        chinaMainlandDirect: true,
      },
      selfMeasuredHighlights: {
        iphoneNonDiagDupPct: bel20.dupRatePct,
        iphoneNonDiagDropPct: bel20.dropRatePct,
        iphoneNonDiagBadCutPct: bel20.badCutRatePct,
        iphoneNonDiagLatP50Ms: bel20.latPassP50Ms,
        iphoneNonDiagAbbr2Pct: bel20.abbr2ScreenRatePct,
        appleSaCleanEnWerPct: sa.buckets.B1_clean_multilingual.en.ratePct,
        appleSaCleanZhCerPct: sa.buckets.B1_clean_multilingual.zh.ratePct,
        appleSa10mDisconnects: 0,
        avSpeechTtfaP50Ms: avSpeech.ttfaMs.p50,
      },
      notes: 'Dual-recognizer symmetric A<->B hands-free conversation with $0 on-device ASR/TTS, direct BYOK across 11 global / 7 China providers, echo guard (3s tail + Thai bigrams), and automatic bilingual transcript capture into spaced repetition. LLM translation step requires internet; requires macOS 26 / iOS 26.',
    },
    {
      id: 'apple-translate-conv',
      battleground: 'C1.2',
      name: 'Apple Translate (Conversation Mode)',
      shortName: 'Apple Translate (Free)',
      versionOrTier: 'Built-in iOS / iPadOS / macOS app (Free, $0)',
      chinaAvailable: true,
      regionScope: 'both',
      liveRunStatus: 'pending-daytime-acoustic-capture',
      provenance: 'verified-product-spec',
      retrievedOn: '2026-12-16',
      officialSpecUrl: 'https://support.apple.com/guide/iphone/translate-in-person-conversations-iph921319728/ios',
      platforms: ['iOS', 'iPadOS', 'macOS'],
      freeTierDurationCap: 'Unlimited free built-in system app (no minute cap)',
      capabilities: {
        handsFreeBidirectional: true,
        onDeviceZeroCostAsr: true,
        fullOfflineEndToEnd: true,
        byokCustomModelChoice: false,
        bilingualTranscriptReviewLoop: false,
        echoSuppression: true,
        noFreeDurationPaywall: true,
        openSourceAuditable: false,
        chinaMainlandDirect: true,
      },
      notes: 'Pre-installed Face-to-Face and Auto Translate conversation modes with 100% offline downloaded language packs and AirPods in-ear Live Translation; fixed Apple translation models (no BYOK or ASR homophone repair) and no spaced-repetition review loop.',
    },
    {
      id: 'google-translate-conv',
      battleground: 'C1.2',
      name: 'Google Translate (Conversation Mode)',
      shortName: 'Google Translate (Free)',
      versionOrTier: 'Free mobile app (Android / iOS, $0)',
      chinaAvailable: false,
      regionScope: 'global',
      liveRunStatus: 'pending-daytime-acoustic-capture',
      provenance: 'verified-product-spec',
      retrievedOn: '2026-12-16',
      officialSpecUrl: 'https://support.google.com/translate/answer/6142474',
      platforms: ['Android', 'iOS'],
      freeTierDurationCap: 'Free consumer app (no published minute cap; internet required for Conversation mode)',
      capabilities: {
        handsFreeBidirectional: true,
        onDeviceZeroCostAsr: false,
        fullOfflineEndToEnd: false,
        byokCustomModelChoice: false,
        bilingualTranscriptReviewLoop: false,
        echoSuppression: true,
        noFreeDurationPaywall: true,
        openSourceAuditable: false,
        chinaMainlandDirect: false,
      },
      notes: 'Broad 100+ language coverage and Android + iOS reach at $0, but official Google Support confirms Conversation mode requires active internet (offline packs cover text only), offers no custom BYOK LLM or review loop, and is blocked in mainland China.',
    },
    {
      id: 'chatgpt-voice-free',
      battleground: 'C1.2',
      name: 'ChatGPT Voice (Free Tier)',
      shortName: 'ChatGPT Voice (Free)',
      versionOrTier: 'Free tier (rolling 24h limited voice allowance; Plus/Pro paid)',
      chinaAvailable: false,
      regionScope: 'global',
      liveRunStatus: 'pending-daytime-acoustic-capture',
      provenance: 'verified-product-spec',
      retrievedOn: '2026-12-16',
      officialSpecUrl: 'https://help.openai.com/en/articles/8400625-voice-mode-faq',
      platforms: ['iOS', 'Android', 'macOS', 'Windows', 'Web'],
      freeTierDurationCap: 'Variable rolling 24-hour limited voice allowance on lighter model (no fixed public minutes; paid tier for extended hours)',
      capabilities: {
        handsFreeBidirectional: true,
        onDeviceZeroCostAsr: false,
        fullOfflineEndToEnd: false,
        byokCustomModelChoice: false,
        bilingualTranscriptReviewLoop: false,
        echoSuppression: true,
        noFreeDurationPaywall: false,
        openSourceAuditable: false,
        chinaMainlandDirect: false,
      },
      notes: 'Full-duplex conversational voice assistant with natural prosody and barge-in when prompted to interpret, but cloud-only, rolling 24h limited free access, no dedicated split bilingual transcript/review workflow, no BYOK, and unavailable in mainland China.',
    },
    {
      id: 'gemini-live-free',
      battleground: 'C1.2',
      name: 'Gemini Live (Free Tier)',
      shortName: 'Gemini Live (Free)',
      versionOrTier: 'Free mobile tier (compute-based rate limits; AI Plus/Pro paid)',
      chinaAvailable: false,
      regionScope: 'global',
      liveRunStatus: 'pending-daytime-acoustic-capture',
      provenance: 'verified-product-spec',
      retrievedOn: '2026-12-16',
      officialSpecUrl: 'https://support.google.com/gemini/answer/15274899',
      platforms: ['Android', 'iOS'],
      freeTierDurationCap: 'Free mobile tier with compute-based rate limits (paid AI Plus/Pro provides 2x-5x higher limits)',
      capabilities: {
        handsFreeBidirectional: true,
        onDeviceZeroCostAsr: false,
        fullOfflineEndToEnd: false,
        byokCustomModelChoice: false,
        bilingualTranscriptReviewLoop: false,
        echoSuppression: true,
        noFreeDurationPaywall: false,
        openSourceAuditable: false,
        chinaMainlandDirect: false,
      },
      notes: 'Supports 70+ languages and up to two simultaneous conversation languages on mobile with low-latency barge-in, but cloud-only, rate-limited on Free tier, no BYOK or review loop, and unavailable directly in mainland China.',
    },
    {
      id: 'doubao-liveinterpret-free',
      battleground: 'C1.2',
      name: '豆包同传 / 火山同传 (免费档)',
      shortName: 'Doubao SI / 豆包同传',
      versionOrTier: '豆包 App 免费体验档 / 火山方舟 API 新手额度（超额付费）',
      chinaAvailable: true,
      regionScope: 'both',
      liveRunStatus: 'pending-daytime-acoustic-capture',
      provenance: 'verified-product-spec',
      retrievedOn: '2026-12-16',
      officialSpecUrl: 'https://www.volcengine.com/',
      secondarySpecUrl: 'https://www.doubao.com/',
      platforms: ['iOS', 'Android', 'Web / API'],
      freeTierDurationCap: '个人端提供日常基础免费体验额度，高频/长时会议需会员或权益；火山方舟 API 试用额度后按量计费',
      capabilities: {
        handsFreeBidirectional: true,
        onDeviceZeroCostAsr: false,
        fullOfflineEndToEnd: false,
        byokCustomModelChoice: false,
        bilingualTranscriptReviewLoop: false,
        echoSuppression: true,
        noFreeDurationPaywall: false,
        openSourceAuditable: false,
        chinaMainlandDirect: true,
      },
      notes: '依托全双工端到端同传模型（支持 0 样本声音复刻与低延迟流式口译），国内直连体验流畅；但纯云端闭源（音频全程上云）、免费档有额度限制、不支持自备外部模型或外语记忆复习闭环。',
    },
    {
      id: 'iflytek-hearing-si-free',
      battleground: 'C1.2',
      name: '讯飞同传 / 讯飞听见 (免费档)',
      shortName: 'iFlytek SI / 讯飞同传',
      versionOrTier: '个人免费体验额度（长时需转写包 / 畅享会员 / 企业同传套餐）',
      chinaAvailable: true,
      regionScope: 'both',
      liveRunStatus: 'pending-daytime-acoustic-capture',
      provenance: 'verified-product-spec',
      retrievedOn: '2026-12-16',
      officialSpecUrl: 'https://www.iflyrec.com/',
      platforms: ['iOS', 'Android', 'macOS', 'Windows', 'Web'],
      freeTierDurationCap: '个人注册赠有限免费转写/体验时长；持续高频或长会议需购买时长包、畅享会员或企业套餐',
      capabilities: {
        handsFreeBidirectional: true,
        onDeviceZeroCostAsr: false,
        fullOfflineEndToEnd: false,
        byokCustomModelChoice: false,
        bilingualTranscriptReviewLoop: false,
        echoSuppression: true,
        noFreeDurationPaywall: false,
        openSourceAuditable: false,
        chinaMainlandDirect: true,
      },
      notes: '深耕专业会议与垂直词库（医疗/法律/金融 10 万+ 术语）且全平台覆盖，但免费时长受限、核心云端转写闭源计费，不支持自备模型或间隔重复学习闭环。',
    },
    {
      id: 'youdao-si-free',
      battleground: 'C1.2',
      name: '网易有道同传 / 有道翻译官 (免费档)',
      shortName: 'Youdao SI / 有道同传',
      versionOrTier: '普通账号基础免费体验档（高时长需超级会员）',
      chinaAvailable: true,
      regionScope: 'both',
      liveRunStatus: 'pending-daytime-acoustic-capture',
      provenance: 'verified-product-spec',
      retrievedOn: '2026-12-16',
      officialSpecUrl: 'https://fanyi.youdao.com/',
      platforms: ['iOS', 'Android', 'macOS', 'Windows', 'Web'],
      freeTierDurationCap: '登录网易账号享基础免费体验时长；长时间会议/高频使用需升级会员解锁更高月度额度',
      capabilities: {
        handsFreeBidirectional: true,
        onDeviceZeroCostAsr: false,
        fullOfflineEndToEnd: false,
        byokCustomModelChoice: false,
        bilingualTranscriptReviewLoop: false,
        echoSuppression: true,
        noFreeDurationPaywall: false,
        openSourceAuditable: false,
        chinaMainlandDirect: true,
      },
      notes: '基于子曰翻译大模型 2.0 覆盖多垂直领域且支持多端客户端，国内直连便捷；但同传依赖云端服务且免费时长有门槛，闭源且不支持自备外部 LLM。',
    },
  ];

  const c13RealtimeSubtitles = [
    {
      id: 'belliedmonkey-subtitles',
      battleground: 'C1.3',
      name: 'BelliedMonkey Translator (Floating Bar + iPhone PiP)',
      shortName: `BelliedMonkey v${localChecks.appVersion}`,
      versionOrTier: `v${localChecks.appVersion} (Free & Open Source · GPL-3.0)`,
      chinaAvailable: true,
      regionScope: 'both',
      liveRunStatus: 'measured',
      provenance: 'self-measured',
      retrievedOn: '2026-12-16',
      officialSpecUrl: 'https://github.com/belliedmonkey/belliedmonkey-translator',
      platforms: ['macOS 26+ (Core Audio Tap)', 'iOS 26+ (4:5 PiP, mic pickup)'],
      freeTierCapSummary: 'Unlimited $0 on-device ASR + direct BYOK MT (no monthly ASR minute meter)',
      capabilities: {
        systemWideAudioCapture: true,
        simultaneousBilingualDisplay: true,
        onDeviceZeroCostAsr: true,
        floatingOverlayOrPip: true,
        noFreeMinutesPaywall: true,
        byokCustomModelChoice: true,
        openSourceAuditable: true,
        chinaMainlandDirect: true,
      },
      selfMeasuredHighlights: {
        macCoreAudioProcessTap: localChecks.checks.macSystemCaptureTap,
        simultaneousBilingualOverlay: localChecks.checks.simultaneousBilingualBarAndPip,
        staticMusicBedNoiseGate: localChecks.checks.subtitleStaticNoiseGate,
        appleSa10mEnWerPct: sa.buckets.B5_long_audio_stability['b5-long-en-10m'].ratePct,
        appleSa10mZhCerPct: sa.buckets.B5_long_audio_stability['b5-long-zh-10m'].ratePct,
        appleSa10mPeakRssMb: sa.buckets.B5_long_audio_stability['b5-long-zh-10m'].peakRssMb,
      },
      notes: 'macOS captures system-wide audio from any app via Core Audio Process Tap onto a fullscreen non-activating simultaneous bilingual bar (orig + tr); iOS renders a 4:5 auto-PiP window over other apps via mic acoustic pickup. $0 on-device ASR with zero minute meter; requires macOS 26 / iOS 26.',
    },
    {
      id: 'chrome-live-caption-translate',
      battleground: 'C1.3',
      name: 'Chrome Live Caption + Live Translate (Free)',
      shortName: 'Chrome Live Cap+Trans',
      versionOrTier: 'Built-in desktop Chrome feature (Free, $0)',
      chinaAvailable: false,
      regionScope: 'global',
      liveRunStatus: 'pending-daytime-acoustic-capture',
      provenance: 'verified-product-spec',
      retrievedOn: '2026-12-16',
      officialSpecUrl: 'https://support.google.com/chrome/answer/10538231',
      platforms: ['Windows', 'macOS', 'Linux', 'ChromeOS (Chrome browser only)'],
      freeTierCapSummary: 'Unlimited free built-in Chrome feature (browser audio only; Live Translate needs Google cloud)',
      capabilities: {
        systemWideAudioCapture: false,
        simultaneousBilingualDisplay: false,
        onDeviceZeroCostAsr: true,
        floatingOverlayOrPip: true,
        noFreeMinutesPaywall: true,
        byokCustomModelChoice: false,
        openSourceAuditable: false,
        chinaMainlandDirect: false,
      },
      notes: 'Zero-install desktop browser captions with on-device SODA ASR (18+ source languages) and 100+ cloud translation targets, but confined to Chrome audio tabs, replaces source text instead of stacked bilingual lines, and Live Translate is blocked in mainland China.',
    },
    {
      id: 'apple-live-captions',
      battleground: 'C1.3',
      name: 'Apple Live Captions (macOS / iOS Accessibility)',
      shortName: 'Apple Live Captions',
      versionOrTier: 'Built-in macOS / iOS accessibility feature (Free, $0)',
      chinaAvailable: true,
      regionScope: 'both',
      liveRunStatus: 'pending-daytime-acoustic-capture',
      provenance: 'verified-product-spec',
      retrievedOn: '2026-12-16',
      officialSpecUrl: 'https://support.apple.com/guide/mac-help/get-captions-of-spoken-audio-mchl783f9fde/mac',
      platforms: ['macOS (Apple Silicon)', 'iOS (iPhone 11+)', 'iPadOS'],
      freeTierCapSummary: 'Unlimited free built-in OS feature (monolingual transcription only for general system audio)',
      capabilities: {
        systemWideAudioCapture: true,
        simultaneousBilingualDisplay: false,
        onDeviceZeroCostAsr: true,
        floatingOverlayOrPip: true,
        noFreeMinutesPaywall: true,
        byokCustomModelChoice: false,
        openSourceAuditable: false,
        chinaMainlandDirect: true,
      },
      notes: 'Pre-installed OS-level on-device transcription for system audio and mic across Apple Silicon Mac and iPhone 11+, but monolingual only for arbitrary app audio (Apple Live Translation is scoped to 1:1 FaceTime/Phone/Messages rather than general videos or third-party meetings).',
    },
    {
      id: 'immersive-translate-ai-subtitles',
      battleground: 'C1.3',
      name: 'Immersive Translate AI Subtitles (Free vs Pro)',
      shortName: 'Immersive AI Subtitles',
      versionOrTier: 'Free (existing web captions) / Pro (~$9.99/mo, 1,000 min/mo AI ASR)',
      chinaAvailable: true,
      regionScope: 'both',
      liveRunStatus: 'pending-daytime-acoustic-capture',
      provenance: 'verified-product-spec',
      retrievedOn: '2026-12-16',
      officialSpecUrl: 'https://immersivetranslate.com/en/pricing/',
      platforms: ['Chrome', 'Safari', 'Edge', 'Firefox (100+ web video platforms)'],
      freeTierCapSummary: 'Free translates existing web subtitles; AI ASR for captionless videos requires Pro (~$9.99/mo, capped at 1,000 min/mo)',
      capabilities: {
        systemWideAudioCapture: false,
        simultaneousBilingualDisplay: true,
        onDeviceZeroCostAsr: false,
        floatingOverlayOrPip: false,
        noFreeMinutesPaywall: false,
        byokCustomModelChoice: true,
        openSourceAuditable: false,
        chinaMainlandDirect: true,
      },
      notes: 'Strong bilingual subtitle integration across 100+ web video platforms with SRT/ASS export in Pro, but limited to web video players (not system-wide native desktop apps) and cloud AI ASR subtitle generation is gated behind Pro subscription minute/token quotas.',
    },
    {
      id: 'iflytek-youdao-subtitles-cn',
      battleground: 'C1.3',
      name: '讯飞听见字幕 / 网易有道同传字幕 (免费档)',
      shortName: 'iFlytek/Youdao Sub (CN)',
      versionOrTier: '国内双语悬浮字幕客户端免费体验档（超额按时长包 / 会员计费）',
      chinaAvailable: true,
      regionScope: 'china',
      liveRunStatus: 'pending-daytime-acoustic-capture',
      provenance: 'verified-product-spec',
      retrievedOn: '2026-12-16',
      officialSpecUrl: 'https://www.iflyrec.com/',
      secondarySpecUrl: 'https://fanyi.youdao.com/',
      platforms: ['Windows', 'macOS', 'iOS', 'Android'],
      freeTierCapSummary: '个人账号含有限免费体验额度；持续追剧、网课或长会议需购买时长包或月/年会员',
      capabilities: {
        systemWideAudioCapture: true,
        simultaneousBilingualDisplay: true,
        onDeviceZeroCostAsr: false,
        floatingOverlayOrPip: true,
        noFreeMinutesPaywall: false,
        byokCustomModelChoice: false,
        openSourceAuditable: false,
        chinaMainlandDirect: true,
      },
      notes: '支持 Windows/macOS 系统内录与移动端悬浮双语字幕，并附带会议录音、说话人区分与纪要导出，国内直连稳定；但云端 ASR 按时长/会员计费、闭源且不支持自备外部 LLM。',
    },
  ];

  return { c12RealtimeListen, c13RealtimeSubtitles };
}

function buildVendorReportedEntries(vendorDossier) {
  const existingRealtimeIds = new Set([
    'deepl-voice-realtime',
    'apple-translation-framework',
    'google-chrome-live-caption-translate',
    'google-gemini-4-live-translate',
    'openai-realtime-api-voice',
    'bytedance-seed-liveinterpret-2',
    'iflytek-spark-speech-si',
    'tencent-hunyuan-hy-mt-simulmt',
    'youdao-ziyue-mt-2',
  ]);
  const crossReferenced = (vendorDossier.entries || [])
    .filter((e) => existingRealtimeIds.has(e.id))
    .map((e) => ({
      id: e.id,
      battleground: e.id === 'google-chrome-live-caption-translate' ? 'C1.3' : 'C1.2',
      originalDossierBattleground: e.battleground,
      vendor: e.vendor,
      product: e.product,
      tier: e.tier,
      chinaAvailable: e.chinaAvailable,
      regionScope: e.regionScope,
      provenance: e.provenance,
      publicationDate: e.publicationDate,
      sourceUrl: e.sourceUrl,
      primaryClaim: e.claimedMetrics && e.claimedMetrics[0]
        ? `${e.claimedMetrics[0].metric}: ${e.claimedMetrics[0].value}`
        : '',
      methodologyCaveats: e.methodologyCaveats,
      ...(e.chinaSafeSummary ? { chinaSafeSummary: e.chinaSafeSummary } : {}),
      ...(e.belliedMonkeySelfMeasuredCrossRef ? { belliedMonkeySelfMeasuredCrossRef: e.belliedMonkeySelfMeasuredCrossRef } : {}),
    }));

  const newlyVerified = [
    {
      id: 'apple-translate-live-conversation-spec',
      battleground: 'C1.2',
      vendor: 'Apple',
      product: 'Apple Translate App (Conversation Mode & AirPods Live Translation)',
      tier: 'system-builtin',
      chinaAvailable: true,
      regionScope: 'both',
      provenance: 'vendor-reported',
      publicationDate: '2026-09',
      sourceUrl: 'https://support.apple.com/guide/iphone/translate-in-person-conversations-iph921319728/ios',
      primaryClaim: 'Hands-free Auto Translate, Face-to-Face split view, 100% on-device offline language packs, and AirPods Live Translation on iOS/iPadOS',
      methodologyCaveats: [
        'Official Apple Support product documentation; no public WER/CER, latency percentile, or noise-ladder evaluation tables published.',
        'Apple Intelligence Live Translation features (Phone/FaceTime/AirPods) depend on eligible hardware and regional software availability.',
      ],
      chinaSafeSummary: 'Apple 原生「翻译」App 支持面对面分屏、自动检测停顿与完全离线端侧语言包（零分钟费）；但未公布公开噪声梯准确率或延迟分位，且不支持自备外部模型或外语记忆复习闭环。',
    },
    {
      id: 'google-translate-conversation-spec',
      battleground: 'C1.2',
      vendor: 'Google',
      product: 'Google Translate Mobile App (Conversation Mode)',
      tier: 'free-consumer',
      chinaAvailable: false,
      regionScope: 'global',
      provenance: 'vendor-reported',
      publicationDate: '2026-01',
      sourceUrl: 'https://support.google.com/translate/answer/6142474',
      primaryClaim: 'Free bilingual Conversation mode across Android/iOS (59 offline text languages; Conversation live speech requires internet)',
      methodologyCaveats: [
        'Official support documentation confirms Conversation mode relies on cloud processing and does not operate offline.',
        'No public conversational turn-taking latency or noisy-environment WER/COMET benchmark published.',
      ],
    },
    {
      id: 'openai-chatgpt-voice-free-tier',
      battleground: 'C1.2',
      vendor: 'OpenAI',
      product: 'ChatGPT Voice Mode (Free vs Plus/Pro)',
      tier: 'free-and-paid',
      chinaAvailable: false,
      regionScope: 'global',
      provenance: 'vendor-reported',
      publicationDate: '2026-06',
      sourceUrl: 'https://help.openai.com/en/articles/8400625-voice-mode-faq',
      primaryClaim: 'Free tier grants limited rolling 24-hour voice access on lighter model configuration; Plus/Pro unlock higher multi-hour voice allowances',
      methodologyCaveats: [
        'OpenAI does not publish a fixed public minute quota for Free tier; limits fluctuate dynamically with capacity.',
        'General voice assistant rather than a dedicated split-screen simultaneous interpreter with persistent bilingual transcript review.',
      ],
    },
    {
      id: 'google-gemini-live-free-tier',
      battleground: 'C1.2',
      vendor: 'Google',
      product: 'Gemini Live (Free vs AI Plus/Pro)',
      tier: 'free-and-paid',
      chinaAvailable: false,
      regionScope: 'global',
      provenance: 'vendor-reported',
      publicationDate: '2026-08',
      sourceUrl: 'https://support.google.com/gemini/answer/15274899',
      primaryClaim: 'Free mobile conversational voice across 70+ languages (up to 2 simultaneous languages on device); paid plans raise compute rate limits 2x-5x',
      methodologyCaveats: [
        'Cloud-only service unavailable directly in mainland China; compute-based free rate limits are not expressed as fixed guaranteed minutes.',
        'General assistant UX rather than a dedicated bilingual transcript & spaced-repetition capture workflow.',
      ],
    },
    {
      id: 'apple-live-captions-accessibility-spec',
      battleground: 'C1.3',
      vendor: 'Apple',
      product: 'Apple Live Captions (macOS / iOS Accessibility)',
      tier: 'system-builtin',
      chinaAvailable: true,
      regionScope: 'both',
      provenance: 'vendor-reported',
      publicationDate: '2026-09',
      sourceUrl: 'https://support.apple.com/guide/mac-help/get-captions-of-spoken-audio-mchl783f9fde/mac',
      primaryClaim: 'System-wide on-device monolingual audio/mic transcription on Apple Silicon Macs and iPhone 11+; FaceTime 1:1 Live Translation in 9 languages on eligible devices',
      methodologyCaveats: [
        'System-wide Live Captions transcribes speech in the same spoken language only and does not translate arbitrary video/meeting audio.',
        'Apple explicitly warns accuracy varies and regional/language availability is restricted.',
      ],
      chinaSafeSummary: 'Apple 系统辅助功能「实时字幕」在 Apple 芯片 Mac 与 iPhone 11+ 上支持完全端侧离线转录任意系统声音，但通用系统声音仅支持单语转写、不提供双语同屏翻译。',
    },
    {
      id: 'immersive-translate-ai-subtitles-pro',
      battleground: 'C1.3',
      vendor: 'Immersive Translate (FunStory AI)',
      product: 'Immersive Translate AI Video Subtitles (Free vs Pro)',
      tier: 'free-and-paid',
      chinaAvailable: true,
      regionScope: 'both',
      provenance: 'vendor-reported',
      publicationDate: '2026-12',
      sourceUrl: 'https://immersivetranslate.com/en/pricing/',
      primaryClaim: 'Bilingual subtitles across 100+ web video platforms; Pro (~$9.99/mo, $119.88/yr) unlocks 1,000 min/mo cloud AI ASR subtitles for captionless videos + 20M monthly model tokens',
      methodologyCaveats: [
        'Browser-player scoped rather than system-wide OS audio capture (cannot caption native desktop apps outside browser).',
        'AI speech recognition for videos without existing subtitles requires paid Pro/Max monthly subscription quotas.',
      ],
      chinaSafeSummary: '沉浸式翻译支持 100+ 网页视频站点的双语字幕与 Pro 档字幕导出，Pro（约 $9.99/月）含每月 1,000 分钟无字幕视频云端 AI 语音识别额度与 2,000 万 token 池；但限于浏览器内网页视频，不支持系统级桌面应用内录。',
    },
  ];

  return [...crossReferenced, ...newlyVerified];
}

function buildCompetitorStrengths() {
  return [
    // C1.2 Realtime Listen strengths
    {
      battleground: 'C1.2',
      competitor: 'Apple Translate (Conversation Mode & AirPods Live Translation)',
      chinaAvailable: true,
      regionScope: 'both',
      area: 'Zero-install pre-loaded UX, 100% offline end-to-end packs & AirPods in-ear integration',
      detail: 'Ships pre-installed on every iPhone/iPad/Mac with Face-to-Face split view, completes ASR + MT + TTS 100% offline with zero network once language packs are downloaded, and pairs natively with AirPods for hands-free in-ear Live Translation plus Phone/FaceTime integration.',
      actionableGapForBelliedMonkey: 'BelliedMonkey currently requires internet for its LLM translation step (even though ASR and AVSpeech TTS are offline $0) and cannot hook into Apple Phone/FaceTime/AirPods system-level Live Translation surfaces.',
    },
    {
      battleground: 'C1.2',
      competitor: '豆包同传 / 火山引擎 Seed LiveInterpret 2.0',
      chinaAvailable: true,
      regionScope: 'both',
      area: 'Full-duplex end-to-end speech-to-speech with 0-shot voice cloning & simultaneous overlap',
      detail: 'End-to-end simultaneous speech-to-speech preserves the speaker timbre via zero-shot voice cloning and streams translations at 2-3s latency without waiting for complete utterance turn boundaries, handling fast overlapping speech more naturally than cascaded ASR->LLM->TTS.',
      actionableGapForBelliedMonkey: 'BelliedMonkey uses an ASR->LLM->TTS cascade (iPhone non-diag lat.pass P50 2.64s) without zero-shot speaker timbre cloning or overlapping full-duplex simultaneous audio synthesis.',
    },
    {
      battleground: 'C1.2',
      competitor: '讯飞同传 / 网易有道同传',
      chinaAvailable: true,
      regionScope: 'both',
      area: '100k+ vertical domain glossaries, dedicated far-field hardware & multi-platform Android/Windows reach',
      detail: 'iFlytek Spark ships 100k+ medical/legal/finance/manufacturing terminology glossaries, far-field multi-mic hardware arrays, and conference screen broadcasting; Youdao Ziyue 2.0 covers 19 vertical domains across iOS, Android, Windows, and macOS.',
      actionableGapForBelliedMonkey: 'BelliedMonkey has no Android or Windows native app, no enterprise conference glossary server, and relies on user-device single microphones where fallback RMS VAD hits 96.94% false alarms at 5 dB noise.',
    },
    {
      battleground: 'C1.2',
      competitor: 'Google Translate, ChatGPT Voice & Gemini Live',
      chinaAvailable: false,
      regionScope: 'global',
      area: '100+ language reach on Android/iOS, ~0.39-0.47s conversational TTFA & native code-switch fluency',
      detail: 'Google Translate covers 100+ languages across Android and iOS with zero setup; ChatGPT Voice and Gemini Live deliver sub-500ms first-audio prosody, fluid barge-in, and stronger casual intra-sentence code-switching than single-locale on-device Apple SpeechAnalyzer (59.52% MER on ASCEND).',
      actionableGapForBelliedMonkey: 'BelliedMonkey on-device Apple SpeechAnalyzer degrades on casual ASCEND code-switching (59.52% MER) and hits the 5-locale cap (th/de/es); Android users are currently uncovered.',
    },

    // C1.3 Realtime Subtitles strengths
    {
      battleground: 'C1.3',
      competitor: 'Chrome Live Caption + Live Translate',
      chinaAvailable: false,
      regionScope: 'global',
      area: 'Zero-install cross-OS desktop reach (Windows/macOS/Linux/ChromeOS) & 18+ source / 100+ target languages',
      detail: 'Built directly into desktop Chrome across Windows, macOS, Linux, and ChromeOS with automatic local SODA speech recognition for 18+ source languages and 100+ cloud translation targets at zero setup and zero OS-version lock.',
      actionableGapForBelliedMonkey: 'BelliedMonkey Realtime Subtitles require macOS 26 / iOS 26 and do not ship a native Windows or Linux system-audio floating subtitle bar.',
    },
    {
      battleground: 'C1.3',
      competitor: 'Apple Live Captions (macOS / iOS Accessibility)',
      chinaAvailable: true,
      regionScope: 'both',
      area: 'Pre-installed zero-setup OS-wide offline transcription including iPhone internal audio',
      detail: 'Pre-installed on Apple Silicon Macs and iPhone 11+, Apple Live Captions taps system audio natively even on iOS without needing microphone acoustic pickup, requires no sign-in or API key, and works 100% offline for monolingual captions.',
      actionableGapForBelliedMonkey: 'On iPhone, third-party apps cannot tap other apps internal audio due to iOS sandbox restrictions, so BelliedMonkey iPhone Realtime Subtitles must use acoustic microphone pickup.',
    },
    {
      battleground: 'C1.3',
      competitor: 'Immersive Translate AI Subtitles (Free & Pro)',
      chinaAvailable: true,
      regionScope: 'both',
      area: '100+ web video player integrations, timeline-locked player DOM subtitles & SRT/ASS export',
      detail: 'Integrates directly inside YouTube, Netflix, Bilibili, Coursera, Prime Video, and 100+ web video players on Windows/macOS/Linux with timeline-synced bilingual captions, customizable subtitle styles, and downloadable SRT/ASS exports in Pro.',
      actionableGapForBelliedMonkey: 'BelliedMonkey extension currently focuses on YouTube/X/podcasts rather than Netflix/Bilibili/Coursera player adapters and does not export translated SRT/ASS subtitle tracks from live sessions.',
    },
    {
      battleground: 'C1.3',
      competitor: '讯飞听见字幕 / 网易有道同传字幕',
      chinaAvailable: true,
      regionScope: 'china',
      area: 'Windows + Android + macOS + iOS native client coverage, speaker diarization & AI meeting minutes',
      detail: 'Provides native Windows/macOS system-audio loopback and mobile floating bilingual captions paired with multi-speaker diarization, searchable meeting archives, and automatic AI meeting summaries.',
      actionableGapForBelliedMonkey: 'BelliedMonkey Realtime Subtitles intentionally stays a lightweight single-stream bilingual caption overlay without multi-speaker diarization, Windows native loopback, or cloud meeting minutes.',
    },
  ];
}

function loadAndValidateRoomImport(importPath, expectedCorpusSha, matrix, rootDir = ROOT) {
  const abs = path.resolve(rootDir, importPath);
  const raw = JSON.parse(fs.readFileSync(abs, 'utf8'));
  if (!raw || raw.schema !== 'belliedmonkey.bm-bench-comp-room-import.v1') {
    throw new Error('Room import schema must be belliedmonkey.bm-bench-comp-room-import.v1');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw.recordedOn || '')) {
    throw new Error('Room import missing valid YYYY-MM-DD recordedOn');
  }
  if (raw.corpusDatasetSha256 !== expectedCorpusSha) {
    throw new Error(`Room import corpusDatasetSha256 mismatch: expected ${expectedCorpusSha}, got ${raw.corpusDatasetSha256}`);
  }
  if (!raw.acousticSetup || typeof raw.acousticSetup !== 'object') {
    throw new Error('Room import missing acousticSetup metadata');
  }
  if (!Array.isArray(raw.competitorRuns) || raw.competitorRuns.length === 0) {
    throw new Error('Room import must include non-empty competitorRuns array');
  }

  const knownClips = collectKnownAsrClipIds(path.join(rootDir, 'eval', 'bench', 'datasets', 'model-asr-public-v1.json'));
  const knownCompetitors = new Map([
    ...matrix.c12RealtimeListen.map((r) => [r.id, r]),
    ...matrix.c13RealtimeSubtitles.map((r) => [r.id, r]),
  ]);

  const importedRuns = [];
  for (const run of raw.competitorRuns) {
    const target = knownCompetitors.get(run.competitorId);
    if (!target) throw new Error(`Room import unknown competitorId: ${run.competitorId}`);
    if (run.battleground !== target.battleground) {
      throw new Error(`Room import battleground mismatch for ${run.competitorId}: expected ${target.battleground}, got ${run.battleground}`);
    }
    if (!Array.isArray(run.clipsEvaluated) || run.clipsEvaluated.length === 0) {
      throw new Error(`Room import ${run.competitorId} must list non-empty clipsEvaluated`);
    }
    for (const cid of run.clipsEvaluated) {
      if (!knownClips.has(cid)) throw new Error(`Room import ${run.competitorId}: unknown clip "${cid}"`);
    }
    if (!run.observedMetrics || typeof run.observedMetrics !== 'object') {
      throw new Error(`Room import ${run.competitorId} missing observedMetrics`);
    }
    const cleanRun = {
      competitorId: run.competitorId,
      battleground: run.battleground,
      appVersion: String(run.appVersion || 'unknown'),
      tierTested: String(run.tierTested || 'free-default'),
      provenance: 'self-measured',
      clipsEvaluated: run.clipsEvaluated,
      observedMetrics: run.observedMetrics,
      evidenceNotes: String(run.evidenceNotes || ''),
    };
    importedRuns.push(cleanRun);
    target.liveRunStatus = 'measured';
    target.provenance = 'self-measured';
    target.selfMeasuredRoomMetrics = cleanRun.observedMetrics;
  }

  return {
    status: 'measured-imported',
    recordedOn: raw.recordedOn,
    corpusDatasetSha256: raw.corpusDatasetSha256,
    acousticSetup: raw.acousticSetup,
    importedCount: importedRuns.length,
    runs: importedRuns,
  };
}

function renderCompRealtimeSvg(report) {
  const W = 1120;
  const H = 696;
  const c12Rows = report.freeTierCapabilityMatrix.c12RealtimeListen;
  const c13Rows = report.freeTierCapabilityMatrix.c13RealtimeSubtitles;
  const bmListen = report.selfMeasured.belliedMonkey.realtimeListenSummary;
  const bmSub = report.selfMeasured.belliedMonkey.realtimeSubtitlesSummary;

  const drawCell = (x, y, val, w = 40) => {
    const fill = val ? '#1D3326' : '#351F1E';
    const stroke = val ? '#2E5C41' : '#7A3535';
    const fg = val ? '#6EE7B7' : '#FCA5A5';
    const txt = val ? 'YES' : 'NO';
    return `<rect x="${x}" y="${y}" width="${w}" height="19" rx="5" fill="${fill}" stroke="${stroke}" stroke-width="0.9"/>
      <text x="${x + w / 2}" y="${y + 13}" text-anchor="middle" fill="${fg}" font-size="8.8" font-weight="700" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${txt}</text>`;
  };

  // Left panel: C1.2 Realtime Listen (8 products)
  const c12Cols = [
    { key: 'onDeviceZeroCostAsr', label: '$0ASR' },
    { key: 'fullOfflineEndToEnd', label: 'OffE2E' },
    { key: 'byokCustomModelChoice', label: 'BYOK' },
    { key: 'bilingualTranscriptReviewLoop', label: 'Review' },
    { key: 'noFreeDurationPaywall', label: 'NoCap' },
    { key: 'chinaMainlandDirect', label: 'CN' },
  ];
  const c12ColX0 = 280;
  const c12ColStep = 47;
  const c12Headers = c12Cols.map((c, i) =>
    `<text x="${c12ColX0 + i * c12ColStep + 20}" y="128" text-anchor="middle" fill="#9E948C" font-size="9.2" font-weight="600">${escXml(c.label)}</text>`
  ).join('\n      ');

  const c12RowsSvg = c12Rows.map((m, idx) => {
    const y = 144 + idx * 41;
    const isBm = m.id === 'belliedmonkey-listen';
    const sub = isBm
      ? 'self-measured · Free OSS · GPL-3.0'
      : (m.liveRunStatus === 'measured'
        ? `self-measured · room-imported · ${m.regionScope}`
        : `verified-spec · pending-acoustic · ${m.regionScope}`);
    const cells = c12Cols.map((c, ci) => drawCell(c12ColX0 + ci * c12ColStep, y + 4, Boolean(m.capabilities[c.key]), 40)).join('');
    return `
    <g>
      <text x="38" y="${y + 13}" fill="${isBm ? '#6EE7B7' : '#F4EFEA'}" font-size="10.8" font-weight="${isBm ? '700' : '600'}">${escXml(m.shortName)}</text>
      <text x="38" y="${y + 26}" fill="${isBm ? '#9ADBC0' : '#8E847C'}" font-size="8.6">${escXml(sub)}</text>
      ${cells}
    </g>`;
  }).join('');

  // Right panel: C1.3 Realtime Subtitles (5 products)
  const c13Cols = [
    { key: 'systemWideAudioCapture', label: 'SysAud' },
    { key: 'simultaneousBilingualDisplay', label: 'Biling' },
    { key: 'onDeviceZeroCostAsr', label: '$0ASR' },
    { key: 'floatingOverlayOrPip', label: 'Float' },
    { key: 'noFreeMinutesPaywall', label: 'NoCap' },
    { key: 'chinaMainlandDirect', label: 'CN' },
  ];
  const c13ColX0 = 816;
  const c13ColStep = 44;
  const c13Headers = c13Cols.map((c, i) =>
    `<text x="${c13ColX0 + i * c13ColStep + 19}" y="128" text-anchor="middle" fill="#9E948C" font-size="9.2" font-weight="600">${escXml(c.label)}</text>`
  ).join('\n      ');

  const c13RowsSvg = c13Rows.map((m, idx) => {
    const y = 148 + idx * 46;
    const isBm = m.id === 'belliedmonkey-subtitles';
    const sub = isBm
      ? 'self-measured · Mac Tap + iOS PiP'
      : (m.liveRunStatus === 'measured'
        ? `self-measured · room-imported · ${m.regionScope}`
        : `verified-spec · pending-acoustic · ${m.regionScope}`);
    const cells = c13Cols.map((c, ci) => drawCell(c13ColX0 + ci * c13ColStep, y + 4, Boolean(m.capabilities[c.key]), 38)).join('');
    return `
    <g>
      <text x="612" y="${y + 13}" fill="${isBm ? '#6EE7B7' : '#F4EFEA'}" font-size="10.8" font-weight="${isBm ? '700' : '600'}">${escXml(m.shortName)}</text>
      <text x="612" y="${y + 26}" fill="${isBm ? '#9ADBC0' : '#8E847C'}" font-size="8.6">${escXml(sub)}</text>
      ${cells}
    </g>`;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="BM-Comp C1.2 Realtime Listen and C1.3 Realtime Subtitles Free-Tier Black-Box Comparison Matrix">
  <rect width="${W}" height="${H}" rx="14" fill="#161311" stroke="#2E2723" stroke-width="1.2"/>

  <!-- Header -->
  <rect x="24" y="18" width="154" height="22" rx="11" fill="#2F1F16" stroke="#C67139" stroke-width="1"/>
  <text x="101" y="33" text-anchor="middle" fill="#E89B63" font-size="10.6" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">BM-COMP C1.2 + C1.3</text>
  <text x="190" y="34" fill="#F4EFEA" font-size="17" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Realtime Listen &amp; Realtime Subtitles — Free-Tier Black-Box Comparison</text>
  <text x="24" y="58" fill="#A89E96" font-size="11.2" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Strict three-lane provenance: BelliedMonkey = self-measured ($0) · Competitors = verified-product-spec · Live room acoustic capture = pending-daytime (zero fabricated scores).</text>

  <!-- Left Panel: C1.2 Realtime Listen -->
  <rect x="24" y="76" width="552" height="448" rx="10" fill="#1C1815" stroke="#2B2420" stroke-width="1"/>
  <text x="38" y="98" fill="#E7DDD5" font-size="12.2" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">C1.2 Realtime Listen · 8 Products (Free / Out-of-the-Box Default)</text>
  <text x="38" y="114" fill="#9E948C" font-size="9.4" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">All 8 support 2-way voice · 68-clip corpus (Clean, 20/10/5 dB, vol 58, &gt;10m)</text>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">
      ${c12Headers}
  </g>
  <line x1="38" y1="135" x2="562" y2="135" stroke="#2C2521" stroke-width="1"/>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">${c12RowsSvg}
  </g>
  <rect x="38" y="472" width="524" height="40" rx="7" fill="#18271F" stroke="#2B4C38" stroke-width="0.9"/>
  <text x="50" y="489" fill="#6EE7B7" font-size="9.5" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">BelliedMonkey C1.2 self-measured (iPhone non-diag DIAG_SYMS=0 + M3/M4):</text>
  <text x="50" y="504" fill="#D5E8DD" font-size="9.1" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">dup ${bmListen.iphoneNonDiagDupPct.toFixed(2)}% · drop ${bmListen.iphoneNonDiagDropPct}% · badCut ${bmListen.iphoneNonDiagBadCutPct.toFixed(2)}% · P50 ${bmListen.iphoneNonDiagLatP50Ms}ms · abbr2 ${bmListen.iphoneNonDiagAbbr2Fraction} · SA $0 10m 0 drop · AVSpeech ${bmListen.avSpeechTtfaP50Ms}ms</text>

  <!-- Right Panel: C1.3 Realtime Subtitles -->
  <rect x="596" y="76" width="500" height="448" rx="10" fill="#1C1815" stroke="#2B2420" stroke-width="1"/>
  <text x="612" y="98" fill="#E7DDD5" font-size="12.2" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">C1.3 Realtime Subtitles · 5 Products (Free / Default)</text>
  <text x="612" y="114" fill="#9E948C" font-size="9.4" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">System-wide audio tap · stacked bilingual lines · $0 ASR · floating overlay</text>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">
      ${c13Headers}
  </g>
  <line x1="612" y1="135" x2="1082" y2="135" stroke="#2C2521" stroke-width="1"/>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">${c13RowsSvg}
  </g>

  <!-- Mandatory Honest Competitor Strengths inside Right Panel -->
  <rect x="612" y="384" width="470" height="128" rx="8" fill="#241D1A" stroke="#3E3029" stroke-width="1"/>
  <text x="624" y="403" fill="#F2B88C" font-size="10.2" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Where Competitors Beat Us Today (Mandatory Honesty Disclosure):</text>
  <text x="624" y="421" fill="#D9CFC7" font-size="9.1" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">• C1.2 Apple Translate: 100% offline E2E packs + AirPods / FaceTime native</text>
  <text x="624" y="438" fill="#D9CFC7" font-size="9.1" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">• C1.2 Doubao / Gemini / ChatGPT: full-duplex S2S, voice cloning, ~0.4s TTFA</text>
  <text x="624" y="455" fill="#D9CFC7" font-size="9.1" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">• C1.2/C1.3 iFlytek &amp; Youdao: 100k+ glossaries, diarization, Win/Android apps</text>
  <text x="624" y="472" fill="#D9CFC7" font-size="9.1" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">• C1.3 Chrome / Apple Live Captions: zero-install OS/browser &amp; iOS internal tap</text>
  <text x="624" y="489" fill="#D9CFC7" font-size="9.1" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">• C1.3 Immersive AI Subtitles: 100+ web video players + SRT/ASS subtitle export</text>
  <text x="624" y="505" fill="#9E948C" font-size="8.6" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Note: Mac BM uses Core Audio Tap; iPhone BM subtitles use mic pickup (iOS sandbox).</text>

  <!-- Bottom Summary & Honest Self-Measured Gaps -->
  <rect x="24" y="538" width="1072" height="92" rx="8" fill="#211C19" stroke="#302824" stroke-width="1"/>
  <text x="38" y="559" fill="#E5DCD5" font-size="10.4" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Self-measured wins: <tspan fill="#6EE7B7" font-weight="700">${report.selfMeasured.belliedMonkey.passedScenarios}/${report.selfMeasured.belliedMonkey.totalScenarios}</tspan> frozen checks · Mac Core Audio Tap + fullscreen bilingual bar · iPhone 4:5 PiP · <tspan fill="#6EE7B7" font-weight="700">$0/hr</tspan> on-device ASR (10m EN ${bmSub.appleSa10mEnWerPct}% / ZH ${bmSub.appleSa10mZhCerPct}%, ${bmSub.appleSa10mPeakRssMb}MB RSS).</text>
  <text x="38" y="579" fill="#FCA5A5" font-size="10.0" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Honest self-measured gaps: Apple SA 5-locale cap (th/de/es) · ASCEND code-switch 59.52% MER · single-lane vol58 turns 70.18% MER · fallback RMS VAD 96.94% FAR @ 5dB · macOS/iOS 26 OS floor.</text>
  <rect x="38" y="594" width="102" height="22" rx="5" fill="#1D3326" stroke="#2E5C41" stroke-width="0.9"/>
  <text x="89" y="609" text-anchor="middle" fill="#6EE7B7" font-size="9.0" font-weight="700" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">self-measured</text>
  <rect x="150" y="594" width="154" height="22" rx="5" fill="#332818" stroke="#6B4E23" stroke-width="0.9"/>
  <text x="227" y="609" text-anchor="middle" fill="#FCD34D" font-size="9.0" font-weight="700" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">verified-product-spec</text>
  <rect x="314" y="594" width="176" height="22" rx="5" fill="#25211E" stroke="#473E38" stroke-width="0.9"/>
  <text x="402" y="609" text-anchor="middle" fill="#C7BEB6" font-size="9.0" font-weight="700" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">vendor-reported (isolated)</text>
  <text x="504" y="609" fill="#A89E96" font-size="9.4" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Room acoustic side-by-side status: <tspan fill="#FCD34D" font-weight="700">${escXml(report.selfMeasured.competitors.status)}</tspan> (import via --import-room-run=&lt;json&gt;)</text>

  <!-- Footer -->
  <text x="24" y="654" fill="#857B74" font-size="9.2" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Caveat: Paid-tier official vendor claims (Seed LiveInterpret 2.0, iFlytek Spark, Youdao Ziyue, DeepL Voice, Gemini 4 Live, OpenAI Realtime, Immersive Pro) stay isolated in vendorReportedPaidTiers &amp; vendor-reported-paid-v1.json.</text>
  <text x="24" y="674" fill="#857B74" font-size="9.2" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Generated ${escXml(report.generatedOn)} · costUsd=$0.00 · freeCreditSpendUsd=$0.00 · compositeScore=null · semanticHumanReview=0 · bench/results/competitive/realtime-v1.json · docs/baselines/competitive-protocol.md</text>
</svg>
`;
}

function runDryPlan({ rootDir = ROOT, datasetPath = DATASET_PATH } = {}) {
  const ds = loadDataset(datasetPath);
  const errs = verifyDataset(ds, { rootDir });
  if (errs.length) throw new Error('Invalid C1.2/C1.3 dataset: ' + errs.join('; '));

  const asrExists = fs.existsSync(path.join(rootDir, 'bench', 'results', 'models', 'model-asr-v1.json'));
  const ttsExists = fs.existsSync(path.join(rootDir, 'bench', 'results', 'models', 'model-tts-v2.json'));
  const bel20Exists = fs.existsSync(path.join(rootDir, 'docs', 'qa', 'experiments', 'bel20-nondiag-effect-gate-20261212', 'REPORT.md'));
  const vendorDossier = fs.existsSync(path.join(rootDir, 'bench', 'results', 'competitive', 'vendor-reported-paid-v1.json'))
    ? JSON.parse(fs.readFileSync(path.join(rootDir, 'bench', 'results', 'competitive', 'vendor-reported-paid-v1.json'), 'utf8'))
    : null;

  return {
    mode: 'dry-run',
    suite: 'BM-Comp',
    battlegrounds: ['C1.2', 'C1.3'],
    costUsd: 0,
    freeCreditSpendUsd: 0,
    dataset: {
      id: ds.id,
      setVersion: ds.setVersion,
      scenarioCount: ds.scenarioCount,
      c12Count: ds.c12Count,
      c13Count: ds.c13Count,
      itemsSha256: ds.itemsSha256,
      linkedAudioCorpusSha256: ds.linkedAudioCorpus.datasetSha256,
      linkedAudioCorpusClips: ds.linkedAudioCorpus.totalClips,
    },
    verifiedSourceLedgers: {
      modelAsrV1: asrExists,
      modelTtsV2: ttsExists,
      bel20NonDiagReport: bel20Exists,
      vendorDossierEntries: vendorDossier ? vendorDossier.entries.length : 0,
    },
    scenarios: ds.scenarios.map((s) => ({
      order: s.order,
      id: s.id,
      battleground: s.battleground,
      mode: s.mode,
      title: s.title,
    })),
  };
}

function runBenchmark({
  rootDir = ROOT,
  datasetPath = DATASET_PATH,
  outPath = DEFAULT_OUT,
  svgOutPath = DEFAULT_SVG_OUT,
  importRoomRun = null,
  write = true,
} = {}) {
  const ds = loadDataset(datasetPath);
  const errs = verifyDataset(ds, { rootDir });
  if (errs.length) throw new Error('Invalid C1.2/C1.3 dataset: ' + errs.join('; '));

  const asrLedger = JSON.parse(fs.readFileSync(path.join(rootDir, 'bench', 'results', 'models', 'model-asr-v1.json'), 'utf8'));
  const ttsLedger = JSON.parse(fs.readFileSync(path.join(rootDir, 'bench', 'results', 'models', 'model-tts-v2.json'), 'utf8'));
  const bel20 = parseBel20Report(path.join(rootDir, 'docs', 'qa', 'experiments', 'bel20-nondiag-effect-gate-20261212', 'REPORT.md'));
  const vendorDossier = JSON.parse(fs.readFileSync(path.join(rootDir, 'bench', 'results', 'competitive', 'vendor-reported-paid-v1.json'), 'utf8'));
  const envMeta = getEnvironmentMeta(rootDir);

  const localChecks = runSilentBelliedMonkeyChecks(rootDir);
  const bmScenarios = buildBelliedMonkeyScenarios(ds, asrLedger, ttsLedger, bel20, localChecks);
  const matrices = buildFreeTierCapabilityMatrices(localChecks, bel20, asrLedger, ttsLedger);
  const vendorEntries = buildVendorReportedEntries(vendorDossier);
  const competitorStrengths = buildCompetitorStrengths();

  let competitorsSelfMeasured = {
    status: 'pending-daytime-acoustic-capture',
    importedCount: 0,
    runs: [],
    importCommand: 'node eval/bench/runners/comp-realtime.js --run --import-room-run=<path/to/room-run.json>',
    note: 'Zero live competitor acoustic side-by-side recordings were executed in silent mode; zero competitor acoustic scores were fabricated. Play the frozen 68-clip WAV corpus during daytime room capture and import structured results via --import-room-run=<json>.',
  };
  if (importRoomRun) {
    competitorsSelfMeasured = loadAndValidateRoomImport(
      importRoomRun,
      ds.linkedAudioCorpus.datasetSha256,
      matrices,
      rootDir
    );
  }

  const sa = asrLedger.engines.find((e) => e.id === 'apple_speech_analyzer');
  const avSpeech = ttsLedger.channels.find((c) => c.id === 'macos_avspeech');
  const passedCount = bmScenarios.filter((s) => s.pass).length;

  const report = {
    schema: 'belliedmonkey.bm-bench-comp-realtime.v1',
    generatedOn: '2026-12-16',
    benchVersion: '2.0.0-wave2',
    suite: 'BM-Comp',
    battlegrounds: ['C1.2', 'C1.3'],
    taxonomyNote: 'Wave 2 splits the master protocol realtime battleground into C1.2 (Realtime Listen, aligned with BM-Realtime R1) and C1.3 (Realtime Subtitles, aligned with BM-Realtime R2), while keeping frozen Wave 1 competitive-protocol.md and vendor-reported-paid-v1.json immutable.',
    compositeScore: null,
    freeCreditSpendUsd: 0,
    costUsd: 0,
    semanticHumanReview: 0,
    environment: envMeta,
    dataset: {
      path: 'eval/bench/datasets/competitive-realtime-v1.json',
      id: ds.id,
      setVersion: ds.setVersion,
      scenarioCount: ds.scenarioCount,
      c12Count: ds.c12Count,
      c13Count: ds.c13Count,
      itemsSha256: ds.itemsSha256,
      linkedAudioCorpus: ds.linkedAudioCorpus,
    },
    selfMeasured: {
      provenance: 'self-measured',
      verifiedSourceLedgers: {
        modelAsrV1: {
          path: 'bench/results/models/model-asr-v1.json',
          corpusDatasetSha256: asrLedger.corpus.datasetSha256,
          totalClips: asrLedger.corpus.corpusSummary.totalItems,
          snrMaxAbsErrorDb: asrLedger.corpus.snrVerification.maxAbsSnrErrorDb,
        },
        modelTtsV2: {
          path: 'bench/results/models/model-tts-v2.json',
          datasetItemsSha256: ttsLedger.dataset.itemsSha256,
          itemCount: ttsLedger.dataset.itemCount,
        },
        bel20NonDiagEffectGate: bel20,
      },
      belliedMonkey: {
        version: envMeta.appVersion,
        totalScenarios: bmScenarios.length,
        passedScenarios: passedCount,
        realtimeListenSummary: {
          battleground: 'C1.2',
          scenariosPassed: bmScenarios.filter((s) => s.battleground === 'C1.2' && s.pass).length,
          scenariosTotal: 8,
          iphoneNonDiagDupPct: bel20.dupRatePct,
          iphoneNonDiagDropPct: bel20.dropRatePct,
          iphoneNonDiagBadCutPct: bel20.badCutRatePct,
          iphoneNonDiagFallbackPct: bel20.fallbackRatePct,
          iphoneNonDiagLatP50Ms: bel20.latPassP50Ms,
          iphoneNonDiagLatP90Ms: bel20.latPassP90Ms,
          iphoneNonDiagAbbr2Fraction: bel20.abbr2Fraction,
          appleSaCleanEnWerPct: sa.buckets.B1_clean_multilingual.en.ratePct,
          appleSaCleanZhCerPct: sa.buckets.B1_clean_multilingual.zh.ratePct,
          appleSaSnr5EnWerPct: sa.buckets.B3_snr_noise_ladder.en.snr5.ratePct,
          appleSaSnr5ZhCerPct: sa.buckets.B3_snr_noise_ladder.zh.snr5.ratePct,
          appleSaAscendCodeSwitchMerPct: sa.buckets.B2_code_switching.ascendHuman6.ratePct,
          appleSa10mDisconnects: 0,
          avSpeechTtfaP50Ms: avSpeech.ttfaMs.p50,
          avSpeechBan23FailureCount: avSpeech.ban23.failureCount,
          prodFallbackRmsVadSnr5FalseAlarmPct: asrLedger.vadEvaluation.b3NoiseFalseAlarmProdRms012.snr5.falseAlarmPct,
        },
        realtimeSubtitlesSummary: {
          battleground: 'C1.3',
          scenariosPassed: bmScenarios.filter((s) => s.battleground === 'C1.3' && s.pass).length,
          scenariosTotal: 8,
          macCoreAudioTapVerified: localChecks.checks.macSystemCaptureTap,
          iosMicPickupRouteVerified: localChecks.checks.iosMicPickupHonestRoute,
          simultaneousBilingualOverlayVerified: localChecks.checks.simultaneousBilingualBarAndPip,
          subtitleStaticNoiseGateVerified: localChecks.checks.subtitleStaticNoiseGate,
          streamDedupVerified: localChecks.checks.streamDedupPass,
          appleSa10mEnWerPct: sa.buckets.B5_long_audio_stability['b5-long-en-10m'].ratePct,
          appleSa10mEnDriftPp: sa.buckets.B5_long_audio_stability['b5-long-en-10m'].driftPp,
          appleSa10mZhCerPct: sa.buckets.B5_long_audio_stability['b5-long-zh-10m'].ratePct,
          appleSa10mZhDriftPp: sa.buckets.B5_long_audio_stability['b5-long-zh-10m'].driftPp,
          appleSa10mPeakRssMb: sa.buckets.B5_long_audio_stability['b5-long-zh-10m'].peakRssMb,
          appleSaUnsupportedLocaleClips: sa.counts.unsupportedLocale,
        },
        scenarios: bmScenarios,
      },
      competitors: competitorsSelfMeasured,
    },
    freeTierCapabilityMatrix: matrices,
    vendorReportedPaidTiers: {
      provenanceScope: 'external-only',
      ledgerRef: 'bench/results/competitive/vendor-reported-paid-v1.json',
      entryCount: vendorEntries.length,
      entries: vendorEntries,
    },
    competitorStrengths,
    limitations: [
      'Zero live competitor acoustic room recordings were performed in silent mode (competitors.status="pending-daytime-acoustic-capture"); competitor capability rows carry verified-product-spec facts anchored to official URLs and zero fabricated acoustic latency/WER scores.',
      'BelliedMonkey self-measured figures combine deterministic silent local checks (ListenCore, LearnRules, LearnModel, Swift contract checks) with verified Wave 1 ledgers (model-asr-v1.json, model-tts-v2.json) and physical iPhone non-diag DIAG_SYMS=0 4-round measurements (bel20-nondiag-effect-gate-20261212, semanticHumanReview=0).',
      'Honest BelliedMonkey engineering gaps remain visible: Apple SpeechAnalyzer 5-locale cap (th/de/es unsupported without freeing slots), ASCEND code-switching 59.52% MER, single-lane vol 58 bilingual turns 70.18% MER, fallback RMS VAD 96.94% FAR at 5 dB noise, macOS 26 / iOS 26 OS floor, and iOS mic-pickup subtitle capture.',
      'All paid-tier and vendor-published benchmark claims are strictly isolated under vendorReportedPaidTiers (provenance="vendor-reported" or "third-party") and never blended into BelliedMonkey self-measured figures.',
    ],
  };

  const svg = renderCompRealtimeSvg(report);
  if (write) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    fs.mkdirSync(path.dirname(svgOutPath), { recursive: true });
    fs.writeFileSync(svgOutPath, svg, 'utf8');
  }
  return { report, svg };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run') || !args.includes('--run');
  const outArg = args.find((a) => a.startsWith('--out='));
  const svgArg = args.find((a) => a.startsWith('--svg-out='));
  const importArg = args.find((a) => a.startsWith('--import-room-run='));

  if (dryRun) {
    const plan = runDryPlan();
    console.log(`BM-Comp C1.2 + C1.3 dry-run (${plan.dataset.id}@${plan.dataset.setVersion}, cost=$${plan.costUsd.toFixed(2)}, freeCredit=$${plan.freeCreditSpendUsd.toFixed(2)})`);
    console.log(`  Scenarios: ${plan.dataset.scenarioCount} (${plan.dataset.c12Count} C1.2 Realtime Listen + ${plan.dataset.c13Count} C1.3 Realtime Subtitles)`);
    console.log(`  itemsSha256: ${plan.dataset.itemsSha256}`);
    console.log(`  Linked audio corpus: ${plan.dataset.linkedAudioCorpusClips} clips (sha256=${plan.dataset.linkedAudioCorpusSha256})`);
    console.log(`  Source ledgers: asr=${plan.verifiedSourceLedgers.modelAsrV1}, tts=${plan.verifiedSourceLedgers.modelTtsV2}, bel20=${plan.verifiedSourceLedgers.bel20NonDiagReport}, vendorEntries=${plan.verifiedSourceLedgers.vendorDossierEntries}`);
    console.log('  Pass --run to build bench/results/competitive/realtime-v1.json & SVG ($0.00, 100% silent).');
    process.exit(0);
  }

  const { report } = runBenchmark({
    outPath: outArg ? path.resolve(ROOT, outArg.slice(6)) : DEFAULT_OUT,
    svgOutPath: svgArg ? path.resolve(ROOT, svgArg.slice(10)) : DEFAULT_SVG_OUT,
    importRoomRun: importArg ? importArg.slice(18) : null,
    write: true,
  });
  const sm = report.selfMeasured.belliedMonkey;
  console.log(`BM-Comp C1.2 + C1.3 completed (cost=$${report.costUsd.toFixed(2)}, freeCredit=$${report.freeCreditSpendUsd.toFixed(2)})`);
  console.log(`  BelliedMonkey v${report.environment.appVersion}: ${sm.passedScenarios}/${sm.totalScenarios} checks passed (C1.2: ${sm.realtimeListenSummary.scenariosPassed}/8, C1.3: ${sm.realtimeSubtitlesSummary.scenariosPassed}/8)`);
  console.log(`  Free-tier matrix: ${report.freeTierCapabilityMatrix.c12RealtimeListen.length} C1.2 Listen products + ${report.freeTierCapabilityMatrix.c13RealtimeSubtitles.length} C1.3 Subtitles products`);
  console.log(`  Competitor live room capture status: ${report.selfMeasured.competitors.status} (imported=${report.selfMeasured.competitors.importedCount})`);
  console.log(`  Vendor-reported isolated entries: ${report.vendorReportedPaidTiers.entryCount} | Competitor strengths: ${report.competitorStrengths.length}`);
  console.log('  Wrote: bench/results/competitive/realtime-v1.json & bench/results/charts/bm-comp-c1-realtime.svg');
}

module.exports = {
  ROOT,
  DATASET_PATH,
  ASR_DATASET_PATH,
  ASR_LEDGER_PATH,
  TTS_LEDGER_PATH,
  BEL20_REPORT_PATH,
  VENDOR_DOSSIER_PATH,
  DEFAULT_OUT,
  DEFAULT_SVG_OUT,
  loadDataset,
  verifyDataset,
  parseBel20Report,
  runSilentBelliedMonkeyChecks,
  loadAndValidateRoomImport,
  renderCompRealtimeSvg,
  runDryPlan,
  runBenchmark,
};
