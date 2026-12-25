// test/bel538-pokka-short-word-eos.test.js — BEL-538 孤立短词 Pokka Mini EOS 漏检双层纯 Swift 守卫门禁
//
// 钉住 BEL-538 实测根因与双层纯 Swift 零权重防护契约：
//   1. Layer 1（ensureTerminalPunctuation）：对缺少句末标点的输入幂等补齐句末标点（zh/yue/ja 用 "。"，
//      其余语种用 "."），跳过尾部右引号/右括号防重复，且在 normalize 与 synthesize 段落级双重兜底；
//   2. Layer 2（MTPokkaShortWordSilenceGuard）：仅在单段孤立短词（isShortIsolatedUtterance，排斥
//      逗号/顿号/分号/冒号/换行与正常句子）启用 20 ms 子帧话后静音截断（≥ 100 ms 有声后连续 ≥ 220 ms
//      静音即半余弦平滑淡出截断，附安全硬上限），并保住 .ok(totalSamples) 正常返回码；
//   3. 保持零 Metal GPU、零声音克隆、泰语禁入 Pokka 及中国合规零禁词。
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, deepEq } = require('./harness');
const chinaGate = require('../build/china-gate.js');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const POKKA_SWIFT = read('app/native/pokka-tts.swift');
const POKKA_TEST_SWIFT = read('scripts/test-pokka-tts.swift');

describe('BEL-538 · Pokka Mini 孤立短词 EOS 漏检双层纯 Swift 守卫', () => {
  test('Layer 1：ensureTerminalPunctuation 幂等补齐句末标点且接入 normalize 与 synthesize', () => {
    ok(/static func ensureTerminalPunctuation\(_ raw: String, lang: String\) -> String/.test(POKKA_SWIFT),
      '缺 Layer 1 ensureTerminalPunctuation 方法');
    ok(/s = ensureTerminalPunctuation\(s, lang: l\)/.test(POKKA_SWIFT),
      'normalize 末尾必须调用 ensureTerminalPunctuation');
    ok(/let para = MTPokkaTextNormalizer\.ensureTerminalPunctuation\(rawPara, lang: normLang\)/.test(POKKA_SWIFT),
      'synthesize 每段入参必须经过 ensureTerminalPunctuation 兜底');
    ok(/closingDelimiters/.test(POKKA_SWIFT) && /terminalPunctuation/.test(POKKA_SWIFT),
      '必须跳过尾部右引号/右括号判断是否已有句末标点，防止双句号');
    ok(/if l == "ja" \{ return trimmed \}/.test(POKKA_SWIFT),
      '日语（encode_japanese + <ja:/>）必须豁免人工追加 "。"，防止短词首音节声学失真');
    ok(/isCjk \? "。" : "\."/.test(POKKA_SWIFT),
      '中/粤语（zh/yue）必须补 "。"，其余非日语语种补 "."');
  });

  test('Layer 2：MTPokkaShortWordSilenceGuard 精准限定孤立短词，220 ms 子帧截断 + 半余弦淡出 + 正常返回 .ok', () => {
    ok(/static func isShortIsolatedUtterance\(_ raw: String, lang: String\) -> Bool/.test(POKKA_SWIFT),
      '缺 Layer 2 孤立短词激活判据 isShortIsolatedUtterance');
    ok(/clausePausePunctuation/.test(POKKA_SWIFT),
      'isShortIsolatedUtterance 必须排除含逗号/分号/冒号/换行的多子句输入，防止误切自然停顿');
    ok(/final class MTPokkaShortWordSilenceGuard/.test(POKKA_SWIFT),
      '缺 Layer 2 流式静音截断守卫类 MTPokkaShortWordSilenceGuard');
    ok(/defaultFrameSamples:\s*Int\s*=\s*480/.test(POKKA_SWIFT),
      '必须按 20 ms（480 样本 @ 24 kHz）子帧扫描，防止 160 ms 大块尾部泄漏幻觉音节');
    ok(/defaultMinVoicedSamples:\s*Int\s*=\s*2_400/.test(POKKA_SWIFT),
      '必须要求先检出 ≥ 100 ms 有声能量后再武装静音截断，忽略前导静音');
    ok(/defaultQuietCutoffSamples:\s*Int\s*=\s*5_280/.test(POKKA_SWIFT),
      '话后连续静音截断窗必须为 220 ms（5,280 样本 @ 24 kHz）');
    ok(/defaultSpeechRmsThreshold:\s*Float\s*=\s*0\.015/.test(POKKA_SWIFT)
      && /defaultSilenceRmsThreshold:\s*Float\s*=\s*0\.008/.test(POKKA_SWIFT),
      '必须配置 0.015 有声阈值与 0.008 静音阈值');
    ok(/cosf\(Float\.pi \* t\)/.test(POKKA_SWIFT),
      '截断边界必须施加半余弦平滑淡出消除爆音');
    ok(/paragraphs\.count == 1 && MTPokkaTextNormalizer\.isShortIsolatedUtterance\(para, lang: normLang\)/.test(POKKA_SWIFT),
      'Layer 2 静音守卫只能作用于单段孤立短词，绝不影响多段长文');
    ok(/let cutByGuard = ctx\.silenceGuard\?\.isCut \?\? false/.test(POKKA_SWIFT)
      && /if rc != 0 && !isCancelled\(\) && !cutByGuard/.test(POKKA_SWIFT),
      '守卫截断后 synthesize 必须正常返回 .ok(totalSamples)');
  });

  test('Swift 原生单测覆全 Layer 1/2 且符合零 Metal / 零中国禁词边界', () => {
    ok(/BEL-538 Layer 1/.test(POKKA_TEST_SWIFT), 'scripts/test-pokka-tts.swift 缺 Layer 1 单测');
    ok(/BEL-538 Layer 2/.test(POKKA_TEST_SWIFT), 'scripts/test-pokka-tts.swift 缺 Layer 2 状态机单测');
    ok(/postSpeechSilence/.test(POKKA_TEST_SWIFT) && /hardCap/.test(POKKA_TEST_SWIFT),
      'Swift 单测必须覆盖话后静音截断、词内短停顿不误切与硬上限兜底');
    ok(!/import Metal\b|MTLDevice|MTLCreateSystemDefaultDevice/.test(POKKA_SWIFT), '严禁引入 Metal GPU');
    deepEq(chinaGate.scan([
      { name: 'app/native/pokka-tts.swift', text: POKKA_SWIFT },
      { name: 'scripts/test-pokka-tts.swift', text: POKKA_TEST_SWIFT },
    ]), [], 'BEL-538 修改文件命中中国合规禁词');
  });
});
