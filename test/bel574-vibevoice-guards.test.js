'use strict';
// test/bel574-vibevoice-guards.test.js — BEL-574 VibeVoice 工程守护与评测门禁单测
//
// 覆盖 4 项交付的 Oracle + Mutant 验证与真实 Swift 编译执行：
//   1. `app/native/audio-bridge.swift` (`MTSystemTap`) 纯 DSP 立体声反相抵消守护（零分配、零文案 + 真实 swiftc 运行）
//   2. `app/native/asr-routing.swift` & `eval/bench/lib/repetition-loop-guard.js` 有界贪心复读循环恢复（单次编码复用 + 0% 自然重复误触 + 真实 swiftc 运行）
//   3. `eval/bench/lib/asr-quant-long-audit.js` 量化口音边缘回归审计（VibeASR.cpp#7）与长音频漂移/内存扩展门禁（VibeASR.cpp#6）
//   4. `eval/bench/lib/meeteval-speaker-metrics.js` 流式多说话人指标（MeetEval cpWER/cpCER + D0→Dfin 说话人标签抖动率）

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { describe, test, ok, eq, deepEq } = require('./harness');

const RepGuard = require('../eval/bench/lib/repetition-loop-guard.js');
const QuantLong = require('../eval/bench/lib/asr-quant-long-audit.js');
const MeetEval = require('../eval/bench/lib/meeteval-speaker-metrics.js');

const ROOT = path.join(__dirname, '..');
const AUDIO_BRIDGE_PATH = path.join(ROOT, 'app', 'native', 'audio-bridge.swift');
const ASR_ROUTING_PATH = path.join(ROOT, 'app', 'native', 'asr-routing.swift');
const SENSEVOICE_PATH = path.join(ROOT, 'app', 'native', 'e1-sensevoice.swift');
const STEREO_HARNESS_PATH = path.join(ROOT, 'scripts', 'test-stereo-phase-guard.swift');
const ROUTING_HARNESS_PATH = path.join(ROOT, 'scripts', 'test-asr-routing.swift');

const STEREO_START = '// MARK: - BEL-574 stereo phase guard';
const STEREO_END = '// MARK: - END BEL-574 stereo phase guard';

function extractStereoGuardBlock(swiftText) {
  const a = swiftText.indexOf(STEREO_START);
  const b = swiftText.indexOf(STEREO_END);
  if (a < 0 || b <= a) {
    throw new Error('app/native/audio-bridge.swift 找不到 MTStereoPhaseGuard 区块锚点');
  }
  return swiftText.slice(a, b + STEREO_END.length);
}

function stripSwiftLineComments(src) {
  return src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
}

function bruteForceMinAssignment(matrix) {
  const n = matrix.length;
  const used = new Array(n).fill(false);
  let best = Infinity;
  function dfs(row, acc) {
    if (acc >= best) return;
    if (row === n) {
      if (acc < best) best = acc;
      return;
    }
    for (let col = 0; col < n; col++) {
      if (used[col]) continue;
      used[col] = true;
      dfs(row + 1, acc + matrix[row][col]);
      used[col] = false;
    }
  }
  dfs(0, 0);
  return best;
}

describe('BEL-574 · Deliverable 1: MTSystemTap 纯 DSP 立体声反相抵消守护', () => {
  const audioSwift = fs.readFileSync(AUDIO_BRIDGE_PATH, 'utf8');

  test('结构契约：MTSystemTap 经由 MTStereoPhaseGuard 降混、IO 线程零堆分配且零文案字面量', () => {
    const block = extractStereoGuardBlock(audioSwift);
    const codeOnly = stripSwiftLineComments(block);

    ok(/enum MTStereoPhaseGuard/.test(codeOnly), '缺少 enum MTStereoPhaseGuard');
    ok(/static let energyFloorPerSample: Double = 1e-8/.test(codeOnly), '缺 1e-8 能量噪底阈值');
    ok(/static let correlationThreshold: Double = -0\.5/.test(codeOnly), '缺 -0.5 相关系数阈值');
    ok(/static let lossDbThreshold: Double = 6\.0/.test(codeOnly), '缺 6.0 dB 衰减阈值');
    ok(/static func downmixToMono\(/.test(codeOnly), '缺少 downmixToMono(...) 纯 DSP 函数');
    ok(!/"[^"]*"/.test(codeOnly), 'MTStereoPhaseGuard 必须遵守零文案纪律，不含任何字符串字面量');
    ok(!/\bArray\s*\(|\bDictionary\s*\(|\[Float\]\s*\(/.test(codeOnly), 'realtime IO 线程不得分配 Swift Array/Dictionary');

    const tapStart = audioSwift.indexOf('final class MTSystemTap');
    const tapEnd = audioSwift.indexOf('private func noteFrames(', tapStart);
    ok(tapStart > 0 && tapEnd > tapStart, '找不到 MTSystemTap.build 区域');
    const tapBody = stripSwiftLineComments(audioSwift.slice(tapStart, tapEnd));
    ok(/MTStereoPhaseGuard\.downmixToMono\(/.test(tapBody), 'MTSystemTap IOProc 未调用 MTStereoPhaseGuard.downmixToMono');
    ok(/self\.noteFrames\(nonzero:\s*stats\.nonzero\)/.test(tapBody), 'MTSystemTap 未向 noteFrames 传入 stats.nonzero');
  });

  test('真实 Swift MTStereoPhaseGuard 编译运行（全反相/部分反相 -0.85/同相/不相关/单声道/4 声道/静音）', () => {
    const hasSwiftc = process.platform === 'darwin'
      && spawnSync('which', ['swiftc'], { stdio: 'ignore' }).status === 0;
    if (!hasSwiftc) return;

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-bel574-stereo-'));
    const cacheDir = path.join(os.tmpdir(), 'mt-swift-mc');
    fs.mkdirSync(cacheDir, { recursive: true });
    try {
      const slice = 'import Foundation\n\n' + extractStereoGuardBlock(audioSwift) + '\n';
      fs.writeFileSync(path.join(tmp, 'StereoPhaseGuard.swift'), slice, 'utf8');
      fs.copyFileSync(STEREO_HARNESS_PATH, path.join(tmp, 'Tests.swift'));
      execFileSync('swiftc', [
        '-O', '-warnings-as-errors', '-module-cache-path', cacheDir,
        'StereoPhaseGuard.swift', 'Tests.swift', '-o', 'run',
      ], { cwd: tmp, stdio: 'pipe' });
      const out = execFileSync(path.join(tmp, 'run'), { cwd: tmp, encoding: 'utf8' });
      ok(out.includes('test-stereo-phase-guard:') && out.includes('OK'), `unexpected swift output: ${out}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('BEL-574 · Deliverable 2: 有界贪心复读循环检测与单次编码特征复用重试恢复', () => {
  const routingSwift = fs.readFileSync(ASR_ROUTING_PATH, 'utf8');
  const senseVoiceSwift = fs.readFileSync(SENSEVOICE_PATH, 'utf8');

  test('结构契约与真实 Swift 编译运行（asr-routing.swift + e1-sensevoice.swift 接线）', () => {
    ok(/enum MTRepetitionLoopGuard/.test(routingSwift), 'asr-routing.swift 缺 MTRepetitionLoopGuard');
    ok(/static func detectTrailingLoop/.test(routingSwift), '缺 detectTrailingLoop');
    ok(/static func decodeWithBoundedRecovery/.test(routingSwift), '缺 decodeWithBoundedRecovery');
    ok(/static func decodeGreedyWithBoundedRecovery/.test(routingSwift), '缺 decodeGreedyWithBoundedRecovery');
    ok(/static func sanitizeRepeatedText/.test(routingSwift), '缺 sanitizeRepeatedText');
    const wireHits = (senseVoiceSwift.match(/MTRepetitionLoopGuard\.sanitizeRepeatedText\(/g) || []).length;
    ok(wireHits >= 2, `e1-sensevoice.swift 须在滚动草稿与定稿两处接线 sanitizeRepeatedText（实际 ${wireHits}）`);

    const hasSwiftc = process.platform === 'darwin'
      && spawnSync('which', ['swiftc'], { stdio: 'ignore' }).status === 0;
    if (!hasSwiftc) return;

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-bel574-routing-'));
    const cacheDir = path.join(os.tmpdir(), 'mt-swift-mc');
    fs.mkdirSync(cacheDir, { recursive: true });
    try {
      execFileSync('swiftc', [
        '-O', '-warnings-as-errors', '-module-cache-path', cacheDir,
        ASR_ROUTING_PATH, ROUTING_HARNESS_PATH, '-o', path.join(tmp, 'run'),
      ], { cwd: tmp, stdio: 'pipe' });
      const out = execFileSync(path.join(tmp, 'run'), { cwd: tmp, encoding: 'utf8' });
      ok(out.includes('test-asr-routing: all scenarios OK'), `unexpected swift output: ${out}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('Oracle 0% 误触发：自然口语重复与周期门槛边界下 1 位均不触发且文本逐字节透传', () => {
    // 边界下 1 位：p=1 ×5, p=2 ×3, p=8 ×3, p=9 ×2, p=32 ×2
    eq(RepGuard.detectRepetitionLoop([1, 5, 5, 5, 5, 5]), null, 'p=1 r=5 不应触发');
    eq(RepGuard.detectRepetitionLoop([1, 2, 3, 2, 3, 2, 3]), null, 'p=2 r=3 不应触发');
    const b8 = [1, 2, 3, 4, 5, 6, 7, 8];
    eq(RepGuard.detectRepetitionLoop([...b8, ...b8, ...b8]), null, 'p=8 r=3 不应触发');
    const b9 = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    eq(RepGuard.detectRepetitionLoop([...b9, ...b9]), null, 'p=9 r=2 不应触发');
    const b32 = Array.from({ length: 32 }, (_, i) => i + 10);
    eq(RepGuard.detectRepetitionLoop([...b32, ...b32]), null, 'p=32 r=2 不应触发');

    const naturalControls = [
      { lang: 'en', text: 'No, no, no! Wait, wait, wait, wait, wait for the gate.' },
      { lang: 'en', text: 'Step by step, step by step, step by step we solve this.' },
      { lang: 'en', text: 'We must confirm the delivery date before Friday, we must confirm the delivery date before Friday.' },
      { lang: 'zh', text: '好好好好，等等等等，一步一步一步来。' },
      { lang: 'zh', text: '今天天气很好，今天天气很好。' },
      { lang: 'en', text: 'PIN 0 0 0 0 0 and 1 2 1 2 1 2 confirmed.' },
      { lang: 'ja', text: 'どんどん進めて、ますます良くなる。' },
      { lang: 'ko', text: '빨리 빨리 빨리 오세요.' },
    ];
    for (const c of naturalControls) {
      const res = RepGuard.sanitizeRepeatedText(c.text, { lang: c.lang });
      eq(res.truncated, false, `自然重复误触: ${c.text}`);
      eq(res.text, c.text, `干净文本被意外改写: ${c.text}`);
    }
  });

  test('Mutant 100% 检出：周期 1 (>=6)、2..8 (>=4)、9..32 (>=3) 精确返回 loopStartIndex 与 bannedToken', () => {
    const m1 = RepGuard.detectRepetitionLoop([1, 2, 7, 7, 7, 7, 7, 7]);
    ok(m1 !== null);
    eq(m1.period, 1);
    eq(m1.repeatCount, 6);
    eq(m1.firstOccurrenceIndex, 2);
    eq(m1.loopStartIndex, 3);
    eq(m1.bannedToken, 7);

    const m2 = RepGuard.detectRepetitionLoop([10, 20, 30, 40, 30, 40, 30, 40, 30, 40]);
    ok(m2 !== null);
    eq(m2.period, 2);
    eq(m2.repeatCount, 4);
    eq(m2.loopStartIndex, 4);
    eq(m2.bannedToken, 30);

    const b8 = [1, 2, 3, 4, 5, 6, 7, 8];
    const m8 = RepGuard.detectRepetitionLoop([99, ...b8, ...b8, ...b8, ...b8]);
    ok(m8 !== null);
    eq(m8.period, 8);
    eq(m8.repeatCount, 4);
    eq(m8.loopStartIndex, 9);
    eq(m8.bannedToken, 1);

    const b9 = [11, 12, 13, 14, 15, 16, 17, 18, 19];
    const m9 = RepGuard.detectRepetitionLoop([5, ...b9, ...b9, ...b9]);
    ok(m9 !== null);
    eq(m9.period, 9);
    eq(m9.repeatCount, 3);
    eq(m9.loopStartIndex, 10);
    eq(m9.bannedToken, 11);

    const b32 = Array.from({ length: 32 }, (_, i) => i + 100);
    const m32 = RepGuard.detectRepetitionLoop([...b32, ...b32, ...b32]);
    ok(m32 !== null);
    eq(m32.period, 32);
    eq(m32.repeatCount, 3);
    eq(m32.loopStartIndex, 32);
    eq(m32.bannedToken, 100);

    // 英文/中文/泰文真实复读句精确截断
    const enSan = RepGuard.sanitizeRepeatedText('We ship tomorrow. Thank you. Thank you. Thank you. Thank you.', { lang: 'en' });
    eq(enSan.truncated, true);
    eq(enSan.text, 'We ship tomorrow. Thank you.');

    const zhSan = RepGuard.sanitizeRepeatedText('今天会议结束，谢谢观看谢谢观看谢谢观看谢谢观看', { lang: 'zh' });
    eq(zhSan.truncated, true);
    eq(zhSan.text, '今天会议结束，谢谢观看');
  });

  test('有界重试（maxRetries=2）：编码音频特征仅算 1 次并全程复用；第 1/2 轮恢复与穷尽截断兜底', () => {
    // Case A: 第 1 轮禁用循环起始 token 后恢复
    let encodeA = 0;
    const featsObj = { encoderFrames: 128 };
    const rA = RepGuard.decodeGreedyWithBoundedRecovery({
      maxSteps: 64,
      eosToken: -1,
      maxRetries: 2,
      encodeAudio: () => { encodeA += 1; return featsObj; },
      nextToken: (feats, prefix, banned) => {
        eq(feats, featsObj, '必须复用同一个编码特征对象');
        const i = prefix.length;
        if (i < 4) return [10, 20, 30, 40][i];
        if (i === 4 && banned.has(30)) return 99;
        if (i === 5 && prefix[4] === 99) return -1;
        return (i % 2 === 0) ? 30 : 40;
      },
    });
    eq(encodeA, 1);
    eq(rA.loopDetected, true);
    eq(rA.recoveredByRetry, true);
    eq(rA.truncatedFallback, false);
    eq(rA.retriesUsed, 1);
    deepEq(rA.tokens, [10, 20, 30, 40, 99]);

    // Case B: 第 1 轮在 index 4 禁用 30 后改吐 40 形成周期 1 复读（index 3 起 6 个 40，loopStartIndex 仍为 4），
    // 第 2 轮在 index 4 累加禁用 {30, 40} 后成功恢复
    let encodeB = 0;
    let maxBannedAt4 = 0;
    const rB = RepGuard.decodeGreedyWithBoundedRecovery({
      maxSteps: 64,
      eosToken: -1,
      maxRetries: 2,
      encodeAudio: () => { encodeB += 1; return featsObj; },
      nextToken: (feats, prefix, banned) => {
        eq(feats, featsObj);
        const i = prefix.length;
        if (i === 4) maxBannedAt4 = Math.max(maxBannedAt4, banned.size);
        if (i < 4) return [10, 20, 30, 40][i];
        if (i === 4) {
          if (!banned.has(30)) return 30;
          if (!banned.has(40)) return 40;
          return 77;
        }
        if (prefix[4] === 30) return (i % 2 === 0) ? 30 : 40;
        if (prefix[4] === 40) return 40;
        return -1;
      },
    });
    eq(encodeB, 1);
    eq(rB.recoveredByRetry, true);
    eq(rB.retriesUsed, 2);
    eq(maxBannedAt4, 2, '同一位置重试必须累加禁用集合，避免退回先前坏 token');
    deepEq(rB.tokens, [10, 20, 30, 40, 77]);

    // Case C: 全部重试（2 轮）均循环 → 触发截断兜底，保证零残余循环且仅编码 1 次
    let encodeC = 0;
    const rC = RepGuard.decodeWithBoundedRecovery({
      maxRetries: 2,
      encodeAudio: () => { encodeC += 1; return featsObj; },
      decode: (feats, prefix, banned) => {
        eq(feats, featsObj);
        if (prefix.length === 0) return [1, 2, 5, 5, 5, 5, 5, 5];
        if (banned.has(5) && !banned.has(6)) return [...prefix, 6, 6, 6, 6, 6, 6];
        return [...prefix, 7, 7, 7, 7, 7, 7];
      },
    });
    eq(encodeC, 1);
    eq(rC.loopDetected, true);
    eq(rC.recoveredByRetry, false);
    eq(rC.truncatedFallback, true);
    eq(rC.retriesUsed, 2);
    eq(RepGuard.detectRepetitionLoop(rC.tokens), null, '截断结果不得残留循环');
  });
});

describe('BEL-574 · Deliverable 3a: 量化口音边缘回归审计（VibeASR.cpp#7）', () => {
  test('Oracle PASS：标准口音与边缘口音均在预算内（含原始语料端到端计分）', () => {
    const okSummary = QuantLong.auditAccentMarginQuantization({
      standard: { id: 'zh-CN', baselineErrPct: 4.2, candidateErrPct: 4.8 },
      margins: [
        { id: 'zh-TW', baselineErrPct: 6.5, candidateErrPct: 8.1 },
        { id: 'yue', baselineErrPct: 11.0, candidateErrPct: 13.5 },
      ],
    });
    eq(okSummary.pass, true);
    eq(okSummary.maskedByStandardAggregate, false);
    deepEq(okSummary.reasons, []);

    const okRaw = QuantLong.auditAccentMarginQuantization({
      standardItems: [
        { lang: 'zh-CN', ref: '今天会议十点开始请准时参加', baselineHyp: '今天会议十点开始请准时参加', candidateHyp: '今天会议十点开始请准时参加' },
      ],
      marginItems: [
        { accent: 'zh-TW', lang: 'zh-TW', ref: '這個專案的簡報檔案明天寄給你', baselineHyp: '這個專案的簡報檔案明天寄給你', candidateHyp: '這個專案的簡報檔案明天寄給你' },
      ],
    });
    eq(okRaw.pass, true);
    eq(okRaw.standard.deltaPp, 0);
    eq(okRaw.margins[0].deltaPp, 0);
  });

  test('Mutant CAUGHT：即使标准口音 <= +1 pp，边缘口音 >= 2.0x 或 >= +10 pp 必须判 FAIL 并标出掩盖', () => {
    // Mutant A: VibeASR.cpp#7 典型 2.0x 相对劣化（zh-CN 仅 +0.5 pp，zh-TW 6.0% → 12.0% = 2.0x）
    const mRatio = QuantLong.auditAccentMarginQuantization({
      standard: { id: 'zh-CN', baselineErrPct: 4.0, candidateErrPct: 4.5 },
      margins: [
        { id: 'zh-TW', baselineErrPct: 6.0, candidateErrPct: 12.0 },
      ],
    });
    eq(mRatio.pass, false);
    eq(mRatio.standard.withinBudget, true);
    eq(mRatio.maskedByStandardAggregate, true);
    eq(mRatio.failedMargins.length, 1);
    eq(mRatio.failedMargins[0].ratioBreach, true);
    eq(mRatio.failedMargins[0].ratio, 2.0);

    // Mutant B: 相对倍率 < 2.0x 但绝对劣化 >= +10 pp（zh-CN 仅 +0.4 pp，方言 12.0% → 22.0% = 1.83x / +10.0 pp）
    const mDelta = QuantLong.auditAccentMarginQuantization({
      standard: { id: 'zh-CN', baselineErrPct: 4.0, candidateErrPct: 4.4 },
      margins: [
        { id: 'zh-TW', baselineErrPct: 12.0, candidateErrPct: 22.0 },
      ],
    });
    eq(mDelta.pass, false);
    eq(mDelta.standard.withinBudget, true);
    eq(mDelta.maskedByStandardAggregate, true);
    eq(mDelta.failedMargins[0].ratioBreach, false);
    eq(mDelta.failedMargins[0].deltaBreach, true);
    eq(mDelta.failedMargins[0].deltaPp, 10.0);

    // Mutant C: 原始语料级 zh-TW 量化崩溃
    const mRaw = QuantLong.auditAccentMarginQuantization({
      standardItems: [
        { lang: 'zh-CN', ref: '我们明天上午十点准时发第一批货', baselineHyp: '我们明天上午十点准时发第一批货', candidateHyp: '我们明天上午十点准时发第一批货' },
      ],
      marginItems: [
        {
          accent: 'zh-TW',
          lang: 'zh-TW',
          ref: '這個軟體的記憶體使用量非常穩定',
          baselineHyp: '這個軟體的記憶體使用量非常穩定',
          candidateHyp: '這歌軟提的機一體史用亮非長穩頂',
        },
      ],
    });
    eq(mRaw.pass, false);
    eq(mRaw.maskedByStandardAggregate, true);
    eq(mRaw.failedMargins[0].id, 'zh-TW');
  });
});

describe('BEL-574 · Deliverable 3b: 长音频特征漂移与内存扩展门禁（VibeASR.cpp#6）', () => {
  test('Oracle PASS：<=20s 短句与 60s / 300s 长音频余弦稳定、WER/内存受控且零复读', () => {
    const res = QuantLong.evaluateLongDurationScalingGate({
      shortRuns: [
        { id: 's1', durationSec: 8, errorPct: 5.0, peakFootprintMb: 320 },
        { id: 's2', durationSec: 18, errorPct: 6.0, peakFootprintMb: 340 },
      ],
      longRuns: [
        {
          id: 'l60',
          durationSec: 60,
          errorPct: 6.5,
          peakFootprintMb: 410,
          featureVector: [0.8, 0.5, 0.3, 0.1],
          refFeatureVector: [0.81, 0.49, 0.31, 0.1],
          text: 'The quarterly architecture review covers speech latency, memory stability, and audio routing.',
          expectedChars: 92,
          lang: 'en',
        },
        {
          id: 'l300',
          durationSec: 300,
          errorPct: 7.2,
          peakFootprintMb: 460,
          featureCosine: 0.985,
          text: 'Five minute continuous audio completed cleanly without drift or repeated tails.',
          expectedChars: 80,
          lang: 'en',
        },
      ],
    }, { maxMemoryMb: 1024, maxMemoryMultiplier: 2.0 });

    eq(res.pass, true, `clean long-duration oracle failed: ${JSON.stringify(res.reasons)}`);
    deepEq(res.failedAxes, []);
    ok(res.byDurationBucket['60s'].passCount === 1 && res.byDurationBucket['300s'].passCount === 1);
  });

  test('Mutant CAUGHT：VibeASR.cpp#6 5 分钟 66 GB RSS + 特征漂移 + WER 暴涨 + 复读崩溃全部拦截', () => {
    const res = QuantLong.evaluateLongDurationScalingGate({
      shortRuns: [
        { id: 's1', durationSec: 15, errorPct: 5.5, peakRssMb: 1800 },
      ],
      longRuns: [
        {
          id: 'vibe_5m_collapse',
          durationSec: 300,
          errorPct: 68.4,
          peakRssMb: 66000,
          featureCosine: 0.62,
          text: 'Welcome to the meeting. thank you thank you thank you thank you thank you thank you',
          expectedChars: 35,
          lang: 'en',
        },
      ],
    }, { maxMemoryMb: 4096, maxMemoryMultiplier: 2.5 });

    eq(res.pass, false);
    ok(res.failedAxes.includes('feature_cosine_drift'));
    ok(res.failedAxes.includes('long_wer_drift'));
    ok(res.failedAxes.includes('memory_cap_exceeded'));
    ok(res.failedAxes.includes('memory_scaling_blowup'));
    ok(res.failedAxes.includes('repetition_blowup'));

    // 单独触发向量余弦漂移 + 未超绝对上限但超倍率扩展（300 MB -> 950 MB = 3.17x > 2.5x）
    const resVec = QuantLong.evaluateLongDurationScalingGate({
      shortRuns: [{ id: 's1', durationSec: 12, errorPct: 4.0, peakFootprintMb: 300 }],
      longRuns: [{
        id: 'l60_drift',
        durationSec: 60,
        errorPct: 5.0,
        peakFootprintMb: 950,
        featureVector: [1, 0, 0, 0],
        refFeatureVector: [0.5, 0.866, 0, 0],
      }],
    }, { maxMemoryMb: 2048, maxMemoryMultiplier: 2.5 });

    eq(resVec.pass, false);
    ok(resVec.failedAxes.includes('feature_cosine_drift'));
    ok(resVec.failedAxes.includes('memory_scaling_blowup'));
    ok(!resVec.failedAxes.includes('memory_cap_exceeded'));
  });
});

describe('BEL-574 · Deliverable 3c: MeetEval cpWER/cpCER 与 D0→Dfin 流式说话人标签抖动率', () => {
  test('Oracle：匈牙利最小置换求解与暴力枚举 100% 一致，说话人 ID 任意置换 cpWER/cpCER = 0.00%', () => {
    // 1) 4x4 与 5x5 非对称代价矩阵对照暴力全排列
    const mat4 = [
      [9, 2, 7, 8],
      [6, 4, 3, 7],
      [5, 8, 1, 8],
      [7, 6, 9, 4],
    ];
    eq(MeetEval.solveMinCostAssignment(mat4).totalCost, bruteForceMinAssignment(mat4));

    const mat5 = [
      [12, 3, 9, 4, 11],
      [8, 15, 2, 7, 6],
      [5, 1, 14, 9, 3],
      [10, 6, 4, 2, 8],
      [7, 9, 11, 5, 1],
    ];
    eq(MeetEval.solveMinCostAssignment(mat5).totalCost, bruteForceMinAssignment(mat5));

    // 2) 英文 3 说话人 ID 轮换置换 → cpWER 必须为 0%
    const refEn = [
      { speaker: 'Alice', startSec: 0, text: 'Good morning everyone, let us review the schedule.' },
      { speaker: 'Bob', startSec: 4, text: 'The firmware build passed all regression checks.' },
      { speaker: 'Carol', startSec: 8, text: 'Great, I will upload the release notes today.' },
      { speaker: 'Alice', startSec: 12, text: 'Thanks both, shipping stays on Friday.' },
    ];
    const hypEnPermuted = [
      { speaker: 'S2', startSec: 0, text: 'good morning everyone let us review the schedule' },
      { speaker: 'S0', startSec: 4, text: 'The firmware build passed all regression checks!' },
      { speaker: 'S1', startSec: 8, text: 'Great I will upload the release notes today.' },
      { speaker: 'S2', startSec: 12, text: 'Thanks both shipping stays on Friday' },
    ];
    const cpEn = MeetEval.computeCpError(refEn, hypEnPermuted, { mode: 'word', lang: 'en' });
    eq(cpEn.metric, 'cpWER');
    eq(cpEn.errorRatePct, 0);
    eq(cpEn.edits, 0);
    deepEq(cpEn.speakerMapping, { Alice: 'S2', Bob: 'S0', Carol: 'S1' });

    // 3) 中文 2 说话人置换 → cpCER 必须为 0%
    const refZh = [
      { speaker: '甲', text: '今天下午两点开需求评审会。' },
      { speaker: '乙', text: '收到，我会提前发会议纪要。' },
    ];
    const hypZhPermuted = [
      { speaker: 'spk_1', text: '今天下午两点开需求评审会' },
      { speaker: 'spk_0', text: '收到我会提前发会议纪要' },
    ];
    const cpZh = MeetEval.computeCpError(refZh, hypZhPermuted, { mode: 'char', lang: 'zh' });
    eq(cpZh.metric, 'cpCER');
    eq(cpZh.errorRatePct, 0);
    deepEq(cpZh.speakerMapping, { 甲: 'spk_1', 乙: 'spk_0' });
  });

  test('Mutant：说话人错归属、漏说话人与多拆幽灵说话人均精确惩罚 cpWER', () => {
    // 词面完全一致，但把 Bob 的整句话误标给了 Alice → cpWER 必然显著抬高（区别于普通 WER=0%）
    const ref = [
      { speaker: 'Alice', text: 'we ship tomorrow morning' },
      { speaker: 'Bob', text: 'please confirm invoice amount' },
    ];
    const hypMerged = [
      { speaker: 'S0', text: 'we ship tomorrow morning please confirm invoice amount' },
    ];
    const rMerged = MeetEval.computeCpError(ref, hypMerged, { mode: 'word', lang: 'en' });
    eq(rMerged.missedSpeakers, 1);
    eq(rMerged.extraSpeakers, 0);
    // 4 words inserted on Alice's speaker + 4 words deleted on Bob's speaker = 8 edits / 8 ref words = 100%
    eq(rMerged.edits, 8);
    eq(rMerged.errorRatePct, 100);

    // 多拆 1 个幽灵说话人
    const hypSplit = [
      { speaker: 'S0', text: 'we ship tomorrow morning' },
      { speaker: 'S1', text: 'please confirm' },
      { speaker: 'S2', text: 'invoice amount' },
    ];
    const rSplit = MeetEval.computeCpError(ref, hypSplit, { mode: 'word', lang: 'en' });
    eq(rSplit.extraSpeakers, 1);
    eq(rSplit.edits, 4); // 2 deletions on S1 + 2 insertions on unmatched S2
    eq(rSplit.errorRatePct, 50);
  });

  test('D0→Dfin 说话人标签抖动率：稳定流 PASS，高频改判与 A→B→A 震荡 FAIL', () => {
    // Oracle: 10 词全过程 0 改判
    const stableSnaps = [
      { words: [{ wordId: 'w1', speaker: 'S0' }, { wordId: 'w2', speaker: 'S0' }, { wordId: 'w3', speaker: 'S0' }] },
      { words: [{ wordId: 'w1', speaker: 'S0' }, { wordId: 'w2', speaker: 'S0' }, { wordId: 'w3', speaker: 'S0' }, { wordId: 'w4', speaker: 'S1' }, { wordId: 'w5', speaker: 'S1' }] },
    ];
    const okChurn = MeetEval.computeSpeakerLabelChurn(stableSnaps);
    eq(okChurn.pass, true);
    eq(okChurn.d0ToDfinFlipRatePct, 0);
    eq(okChurn.anyRevisionChurnRatePct, 0);
    eq(okChurn.oscillationWords, 0);

    // Mutant: 4 词中 2 词 D0→Dfin 翻转 (50%) + 1 词来回震荡 S0→S1→S0 (anyChurn = 75%)
    const churnySnaps = [
      {
        words: [
          { wordId: 'w1', speaker: 'S0', text: 'hello' },
          { wordId: 'w2', speaker: 'S0', text: 'team' },
          { wordId: 'w3', speaker: 'S0', text: 'status' },
          { wordId: 'w4', speaker: 'S1', text: 'ok' },
        ],
      },
      {
        words: [
          { wordId: 'w1', speaker: 'S1', text: 'hello' }, // flip 1
          { wordId: 'w2', speaker: 'S1', text: 'team' },  // flip 1
          { wordId: 'w3', speaker: 'S1', text: 'status' }, // oscillate step 1
          { wordId: 'w4', speaker: 'S1', text: 'ok' },
        ],
      },
      {
        words: [
          { wordId: 'w1', speaker: 'S1', text: 'hello' },
          { wordId: 'w2', speaker: 'S1', text: 'team' },
          { wordId: 'w3', speaker: 'S0', text: 'status' }, // back to S0 -> oscillation!
          { wordId: 'w4', speaker: 'S1', text: 'ok' },
        ],
      },
    ];
    const badChurn = MeetEval.computeSpeakerLabelChurn(churnySnaps);
    eq(badChurn.pass, false);
    eq(badChurn.totalWords, 4);
    eq(badChurn.d0ToDfinFlippedWords, 2);
    eq(badChurn.d0ToDfinFlipRatePct, 50);
    eq(badChurn.anyChurnWords, 3);
    eq(badChurn.anyRevisionChurnRatePct, 75);
    eq(badChurn.oscillationWords, 1);

    // 组合门禁拦截高 cpWER（如 44.31%）或高抖动
    const gateFail = MeetEval.evaluateStreamingDiarizationGate({
      refSegments: [{ speaker: 'A', text: 'one two three four' }, { speaker: 'B', text: 'five six seven eight' }],
      hypSegments: [{ speaker: 'S0', text: 'one two three four five six seven eight' }],
      snapshots: churnySnaps,
    }, { mode: 'word', maxCpErrorPct: 25.0 });
    eq(gateFail.pass, false);
    ok(gateFail.reasons.some((r) => r.startsWith('cpWER_exceeded:')));
    ok(gateFail.reasons.some((r) => r.startsWith('d0_to_dfin_flip_exceeded:')));
  });
});

describe('BEL-574 · Deliverable 4: 公开候选模型台账登记与去敏核验', () => {
  test('三份 VibeVoice 候选记录已落仓、状态精确且零敏感泄漏', () => {
    const expected = [
      ['vibevoice-asr-bitnet.md', 'rejected', true],
      ['vibevoice-asr-streaming.md', 'parked', false],
      ['vibevoice-realtime-0.5b.md', 'rejected', false],
    ];
    for (const [file, status, isSelfMeasured] of expected) {
      const p = path.join(ROOT, 'models', file);
      ok(fs.existsSync(p), `缺少 models/${file}`);
      const txt = fs.readFileSync(p, 'utf8');
      ok(txt.includes('`' + status + '`'), `models/${file} 缺少状态 \`${status}\``);
      if (isSelfMeasured) {
        ok(txt.includes('self-measured') && txt.includes('12,787.9 MB') && txt.includes('qualityPass = false'),
          `models/${file} 须如实记录 BEL-575 本机 self-measured 实测与 qualityPass = false`);
      } else {
        ok(/self-measured\s*=\s*0/.test(txt), `models/${file} 须如实标注 self-measured = 0`);
      }
      ok(!/\/workspace\/|\bAIza[0-9A-Za-z_-]{20,}\b|\bsk-[A-Za-z0-9]{20,}\b/.test(txt), `models/${file} 含越界路径或疑似密钥`);
    }
  });
});
