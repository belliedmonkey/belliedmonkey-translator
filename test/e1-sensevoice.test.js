// test/e1-sensevoice.test.js — BEL-451 纯自托管全 12 语端侧 ASR + Rolling Draft + C+B 设置区不变量
// 钉：VAD 常量锁 · MTSelfHostedTranscriber + MTAsrRouter 统一路径（零 Apple SA / 零 iOS 26 门禁）·
// Pack A 4 语放开 · Rolling Draft LocalAgreement-2 · BEL-337 MTDeviceEmitGate · 双域中继 · 设置页 C+B 折叠区与 13 语文案
'use strict';
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, loadSrc } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const SWIFT_E1 = read('app/native/e1-sensevoice.swift');
const SWIFT_ROUTER = read('app/native/asr-routing.swift');
const SWIFT_SB = read('app/native/speech-bridge.swift');
const MODELS = require('../app/device-models.config.js');

function member(src, startMarker, endMarker) {
  const i = src.indexOf(startMarker);
  if (i < 0) return '';
  let j = src.length;
  if (endMarker) {
    const k = src.indexOf(endMarker, i + startMarker.length);
    if (k >= 0) j = k;
  }
  return src.slice(i, j);
}

describe('E1 VAD 参数锁 sil0.5_thr0.3_max8 与 LID VAD 默认', () => {
  test('原生 MTE1VadLock 三值写死', () => {
    ok(/static let armName = "sil0\.5_thr0\.3_max8"/.test(SWIFT_E1), 'armName 缺失');
    ok(/static let minSilenceDuration: Float = 0\.5/.test(SWIFT_E1), 'minSilence 非 0.5');
    ok(/static let threshold: Float = 0\.3/.test(SWIFT_E1), 'threshold 非 0.3');
    ok(/static let maxSpeechDuration: Float = 8\.0/.test(SWIFT_E1), 'maxSpeech 非 8');
  });
  test('device-models 清单镜像同一臂名与三值', () => {
    ok(MODELS.MT_DEVICE_SENSEVOICE.vadArm === 'sil0.5_thr0.3_max8', 'vadArm');
    const v = MODELS.MT_DEVICE_SENSEVOICE.vad;
    ok(v.minSilenceDuration === 0.5 && v.threshold === 0.3 && v.maxSpeechDuration === 8, 'vad 三值');
  });
  test('LID 门 MTDeviceVad 默认仍 thr0.5/sil0.25/max5（未盖掉）', () => {
    ok(/threshold:\s*0\.5,\s*minSilenceDuration:\s*0\.25/.test(SWIFT_SB), 'LID VAD 默认被改');
    ok(/maxSpeechDuration:\s*5\.0/.test(SWIFT_SB), 'LID maxSpeech 被改');
  });
});

describe('BEL-451 纯自托管 MTSelfHostedTranscriber + Rolling Draft（零 Apple SA）', () => {
  test('speech-bridge 与 e1-sensevoice 彻底移除 Apple SA 与 iOS 26 门禁', () => {
    const codeSb = SWIFT_SB.replace(/\/\/.*$/gm, '');
    const codeE1 = SWIFT_E1.replace(/\/\/.*$/gm, '');
    ok(!/import Speech\b/.test(codeSb), 'speech-bridge 仍 import Speech');
    ok(!/SpeechTranscriber|DictationTranscriber|AssetInventory|MTDeviceTranscriber|MTE1B1Transcriber/.test(codeSb + codeE1),
      '仍残留 Apple SA / 旧旁路转写器符号');
    ok(!/@available\([^)]*26\.0/.test(codeSb + codeE1), '仍残留 iOS 26 / macOS 26 门禁');
  });

  test('MTSelfHostedTranscriber 接线 MTAsrRouter + MTRollingDraftPolicy + MTRollingDraftStabilizer + MTUtteranceFinalizer + MTDeviceSmartTurn', () => {
    ok(/final class MTSelfHostedTranscriber/.test(SWIFT_E1), '缺 MTSelfHostedTranscriber');
    ok(/MTSelfHostedTranscriber\(/.test(SWIFT_SB), 'speech-bridge sttStart 未构造 MTSelfHostedTranscriber');
    ok(/MTAsrRouter\.route\(/.test(SWIFT_E1), '未走 MTAsrRouter.route 路由');
    ok(/MTRollingDraftPolicy\.forPack\(/.test(SWIFT_E1), '未构造 MTRollingDraftPolicy');
    ok(/MTRollingDraftStabilizer\(\)/.test(SWIFT_E1), '未构造 MTRollingDraftStabilizer');
    ok(/MTUtteranceFinalizer\(vadMs: vadMs, vadLevel: vadLevel\)/.test(SWIFT_E1), '未构造 MTUtteranceFinalizer');
    ok(/MTDeviceSmartTurn\.shared\.observe\(/.test(SWIFT_E1), '未接入 MTDeviceSmartTurn.observe');
    ok(/"stt-partial"/.test(SWIFT_E1) && /"stt-final"/.test(SWIFT_E1), '出口事件改名');
    ok(!/type:\s*"asr_result"/.test(SWIFT_E1), '不应改名 asr_result');
  });

  test('Rolling Draft 具备 epoch 竞态保护与 LocalAgreement-2 稳定前缀', () => {
    const draftFn = member(SWIFT_E1, 'private func runRollingDraft(', 'private func finalizeUtterance(');
    ok(/let stale = self\.stopped \|\| self\.finalPending \|\| \(epoch != self\.utteranceEpoch\)/.test(draftFn),
      'runRollingDraft 解码前缺少 epoch 过期检查');
    ok(/let staleAfter = self\.stopped \|\| self\.finalPending \|\| \(epoch != self\.utteranceEpoch\)/.test(draftFn),
      'runRollingDraft 解码后缺少 epoch 过期检查（防旧草稿覆盖已定稿句子）');
    ok(/self\.stabilizer\.update\(sanitized\)/.test(draftFn), 'runRollingDraft 未过 LocalAgreement-2 稳定器');
    ok(/final class MTRollingDraftStabilizer/.test(SWIFT_ROUTER), 'asr-routing.swift 缺 MTRollingDraftStabilizer');
  });

  test('Pack A SenseVoice-Small 放开 zh/en/ja/ko/yue 全 4 语（language = "auto"）', () => {
    ok(/packALangs:\s*Set<String>\s*=\s*\["zh",\s*"en",\s*"ja",\s*"ko",\s*"yue"\]/.test(SWIFT_ROUTER),
      'MTAsrRouter.packALangs 未覆盖 zh/en/ja/ko/yue');
    ok(/func ensureReady\(models v: Any\?, language: String = "auto"/.test(SWIFT_E1),
      'MTE1SenseVoice.ensureReady 必须支持 language 默认 "auto"');
  });

  test('BEL-337 共享 emitGate（conv-stretch-gate）仍在 MTSelfHostedTranscriber 生效', () => {
    const init = member(SWIFT_E1, 'init(locales: [String]', 'func start()');
    ok(/emitPolicy: String\? = nil/.test(init), 'init 缺 emitPolicy 参数');
    ok(/self\.emitGate = \(emitPolicy == "conv-stretch-gate"\) \? MTDeviceEmitGate\(holdMs: 0\.6\) : nil/.test(init),
      '未按 conv-stretch-gate 建 MTDeviceEmitGate');
    const fin = member(SWIFT_E1, 'private func finalizeUtterance(', 'private func decodeWithPlan(');
    ok(/if let gate = self\.emitGate/.test(fin) && /gate\.offer\(payload\)/.test(fin),
      'finalizeUtterance 未过 emitGate.offer');
    ok(/class MTDeviceEmitGate/.test(SWIFT_SB), 'speech-bridge 缺 MTDeviceEmitGate');
  });

  test('e1_fallback_reason 封闭枚举保留核心错误码且移除已淘汰旧值', () => {
    for (const r of ['model_not_ready', 'model_sha_mismatch', 'download_failed', 'load_failed', 'oom', 'sherpa_unavailable']) {
      ok(SWIFT_E1.includes('"' + r + '"'), '缺枚举 ' + r);
    }
    ok(!SWIFT_E1.includes('consecutive_empty_final'), '旧 consecutive_empty_final 仍在');
  });
});

describe('E1 模型中继与 sync-app-assets 注册', () => {
  test('SenseVoice URL 走双域中继（china 走 .com，global 走 .cc；均有 ?src=other 备源，零第三方主机）', () => {
    const expectPrefix = {
      china: 'https://api.belliedmonkey.com/models/',
      global: 'https://api.belliedmonkey.cc/models/',
    };
    for (const flavor of ['china', 'global']) {
      const m = MODELS.mtDeviceSenseVoiceFor(flavor);
      const u = m.files[0].url;
      const alt = m.files[0].urlAlt;
      ok(u.startsWith(expectPrefix[flavor]), flavor + ' 非预期中继: ' + u);
      eq(alt, u + '?src=other', flavor + ' urlAlt 非 ?src=other');
      if (flavor === 'china') ok(!/api\.belliedmonkey\.cc/.test(u + alt), 'china 泄漏 .cc');
      ok(!/huggingface|hf-mirror|modelscope|github/i.test(JSON.stringify(m)), flavor + ' 清单含第三方托管字样');
    }
  });
  test('sync-app-assets 按顺序登记 mt-asr-routing → mt-e1-sensevoice → mt-e1-whisper → mt-e1-bigpacks', () => {
    const sync = read('scripts/sync-app-assets.js');
    const iR = sync.indexOf("name: 'mt-asr-routing'");
    const iS = sync.indexOf("name: 'mt-e1-sensevoice'");
    const iW = sync.indexOf("name: 'mt-e1-whisper'");
    const iB = sync.indexOf("name: 'mt-e1-bigpacks'");
    ok(iR > 0 && iS > iR && iW > iS && iB > iW, 'BLOCKS 登记顺序不正确');
  });
});

describe('BEL-451 设置页 C+B 折叠高级模型区、schema 与 13 语文案', () => {
  const VIEW = read('src/app/settings-view.jsx');
  const CSS = read('app/style.css');
  const LOCALES = ['ar', 'de', 'en', 'es', 'fr', 'hi', 'ja', 'ko', 'pt_BR', 'ru', 'th', 'zh_CN', 'zh_TW'];
  const M = {};
  for (const l of LOCALES) M[l] = JSON.parse(read('extension/_locales/' + l + '/messages.json'));

  test('schema 注册 asrPreferredPack（默认空串、app+listen 双面可见）', () => {
    const ctx = loadSrc('src/store/schema.js', 'SETTINGS_SCHEMA', { MT_PALETTE: {} });
    const S = ctx.SETTINGS_SCHEMA;
    eq(S.defaultFor('asrPreferredPack'), '', 'asrPreferredPack 默认应为空串（自动选择）');
    ok(S.keysFor('app').includes('asrPreferredPack'), 'app 面读不到 asrPreferredPack');
    ok(S.keysFor('listen').includes('asrPreferredPack'), 'listen 面读不到 asrPreferredPack');
  });

  test('设置页含 C+B 折叠区 #asr-models-block、#asr-preferred-pack 偏好下拉、删除与磁盘告警，且无旧 listen-e1 开关', () => {
    ok(/id="asr-models-block"/.test(VIEW), '设置页缺折叠区 #asr-models-block');
    ok(/id="asr-preferred-pack"/.test(VIEW), '设置页缺偏好模型选择器 #asr-preferred-pack');
    ok(/removeAsrPack\(/.test(VIEW), '设置页缺一键删除模型包接线');
    ok(/asrPackErr === 'disk'/.test(VIEW) && /asr_disk_full_action/.test(VIEW), '设置页缺磁盘空间不足告警分支');
    ok(!/id="listen-e1-row"/.test(VIEW), '旧单一中文 SenseVoice 开关行应已由 C+B 离线模型区替代');
    ok(/@media\s*\(min-width:\s*720px\)/.test(CSS) && /hover:\s*hover/.test(CSS),
      'app/style.css 必须覆盖窄/宽 iPad 触控/宽 Mac 指针三形态');
  });

  test('13 语均含 24 个新 asr_* 键且 listen_need_os / dep_live_device 不再写 iOS 26 / macOS 26', () => {
    const keys = [
      'asr_models_title', 'asr_models_lede', 'asr_disk_free', 'asr_disk_full_action',
      'asr_tier_desktop_pro', 'asr_tier_high_spec', 'asr_tier_standard', 'asr_tier_legacy',
      'asr_pack_a_title', 'asr_pack_a_desc', 'asr_pack_b_title', 'asr_pack_b_desc',
      'asr_pack_eu_title', 'asr_pack_eu_desc', 'asr_pack_flagship_title', 'asr_pack_flagship_desc',
      'asr_lock_high_spec', 'asr_lock_desktop_pro', 'asr_pack_locked', 'asr_pack_pending',
      'asr_pack_delete', 'asr_pack_downloading', 'asr_pref_label', 'asr_pref_auto',
    ];
    eq(Object.keys(M).length, 13, 'locale 数不是 13');
    for (const l of LOCALES) {
      for (const k of keys) {
        ok(M[l][k] && M[l][k].message && M[l][k].message.trim().length > 0, `${l} 缺少 ${k}`);
      }
      ok(!/iOS 26|macOS 26/.test((M[l].listen_need_os || {}).message || ''), `${l} listen_need_os 仍含 iOS 26 / macOS 26`);
      ok(!/iOS 26|macOS 26/.test((M[l].dep_live_device || {}).message || ''), `${l} dep_live_device 仍含 iOS 26 / macOS 26`);
    }
  });
});
