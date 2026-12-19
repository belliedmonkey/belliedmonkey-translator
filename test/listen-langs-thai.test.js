// test/listen-langs-thai.test.js — 「所有选语言的地方都要有泰语」+ DictationTranscriber 回落（2026-10-04）。
//
// 两条来自真机/评审的裁定：
//   · 听译页的语言菜单此前**只列当前引擎支持的**（45 门 ∩ 12 门注册表 = 9 门，与真机截图完全吻合）
//     ⇒ 泰语根本不在列表里。用户裁定：**始终列全**，引擎不支持的灰显 + 一句「当前引擎不支持」，
//     并把出路**就地**给（换引擎），而不是从列表里拿掉。
//   · 根因是只问了 Apple 最窄的那台转写器。`DictationTranscriber` 语言集更宽（本机实测 54 ⊃ 45，含 th-TH）。
//
// 真机上的「选泰语能不能真的转」在 npm test 里造不出来 ⇒ 这里钉的是**使那件事成立的结构**。
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const MODEL = read('src/app/listen-model.js');
const VIEW = read('src/app/listen-view.jsx');
const SWIFT = read('app/native/speech-bridge.swift');
const LANGS = require(path.join(ROOT, 'build', 'langs.config.js'));

describe('听译页语言列表：始终列全（含 ไทย）', () => {
  test('★ 不再把引擎不支持的语言从列表里 continue 掉', () => {
    const fn = MODEL.slice(MODEL.indexOf('function langOptions'));
    const body = fn.slice(0, fn.indexOf('\n  }'));
    ok(!/continue;/.test(body), 'langOptions 里又在跳过不支持的语言 —— 那正是泰语从列表里消失的地方');
    ok(/disabled: bad/.test(body), '没有被挡住的标记（disabled）');
    ok(/listen_lang_engine_unsupported/.test(body), '没有用「当前引擎不支持」那句（用户 2026-10-04 定的措辞）');
  });

  test('注册表里每一门都会出现在选项里（含 th）', () => {
    // 结构判据：langOptions 里不再有基于 allowed 的 continue ⇒ 循环体对每门都 push。
    const fn = MODEL.slice(MODEL.indexOf('function langOptions'));
    const body = fn.slice(0, fn.indexOf('\n  }'));
    eq((body.match(/out\.push\(/g) || []).length, 1, 'push 应当只有一处（对每门都执行）');
    ok(/for \(const l of Registry\.langs\(\)\)/.test(body), '循环不是遍历注册表');
    ok(LANGS.some((l) => l.code === 'th'), '注册表里没有 th —— 先看 build/langs.config.js');
  });

  // R-07（第三十批 P0）：灰显那条规则**不适用于泰语** —— 它任何时候都不是 disabled。
  // 用户两次裁定（2026-10-04「所有选语言的地方都要有泰语」/ 2026-10-08「泰语不能是灰的」），
  // 而实测支持它：DictationTranscriber 的语言集比最窄那台宽（54 ⊃ 45，含 th-TH）。
  test('R-07 泰语不受「引擎不支持就灰显」影响 —— 永远可选', () => {
    ok(/l\.code !== 'th'/.test(MODEL), 'disabled 的判据里没有泰语豁免（泰语会被灰掉）');
    const body = MODEL.slice(MODEL.indexOf('function langOptions'), MODEL.indexOf('function langOptions') + 1400);
    ok(/const bad = !!\(allowed && !allowed\.has\(code\) && l\.code !== keep && l\.code !== 'th'\)/.test(body),
      '豁免没写在 disabled 的同一个表达式里（分散写迟早会漂）');
  });

  test('两个下拉都渲染 disabled（灰显而不是消失）', () => {
    const opts = (VIEW.match(/disabled=\{o\.disabled\}/g) || []).length;
    eq(opts, 2, '两个语言下拉都应当带 disabled={o.disabled}，实际 ' + opts);
  });

  test('设置页的语言下拉同规则：全量 + disabled，不再 continue 掉（2026-10-06 由 S1 门禁抓出）', () => {
    // 设置页原来的 fillLangs 自己按 sttSupportedBases `continue` ⇒ 只列 9 门，与听译页（12 门）
    // 不一致 —— 正是裁定要消灭的那种「只在部分入口有」。现在两处共用 AppListen.langOptions。
    const SV = read('src/app/settings-view.jsx');
    const i = SV.indexOf('function fillLangs');
    ok(i > 0, '没找到 settings-view 的 fillLangs');
    const body = SV.slice(i, SV.indexOf('\n  }', i));
    ok(!/continue;/.test(body), '设置页 fillLangs 又在跳过不支持的语言 —— 那是唯一漏网的一处');
    ok(/AppListen\.langOptions\(/.test(body), '设置页没有用同一份 AppListen.langOptions（会与听译页/首启屏不一致）');
    ok(/\.disabled = !!o\.disabled/.test(body), '设置页没有把不支持的语言标成 disabled');
  });

  test('★ 出路就地给：有「换引擎」，且点击走 shell 注入的 openSettings', () => {
    ok(/listen_lang_change_engine/.test(VIEW), 'View 里没有「换引擎」');
    ok(/listenModel\.changeEngine\(\)/.test(VIEW), '按钮没接到 changeEngine()');
    ok(/app-listen-change-engine/.test(VIEW), '按钮缺少稳定 id');
    ok(/setOpenEnginePicker/.test(MODEL) && /function changeEngine/.test(MODEL), '模型没有注入点');
    // P1-2 起 wire 还必须带显式 session getter；这里只守 openSettings 仍在注入。
    ok(/AppListen\.wire\(\{[\s\S]{0,120}?openSettings[\s\S]{0,160}?\}\)/.test(read('src/app/shell-model.js')),
      'shell 没有把 openSettings 注入进来 —— 按钮会点了没反应');
  });
});

describe('本机识别（BEL-451 纯自托管 12 语，零 Apple SA）', () => {
  const ROUTER = read('app/native/asr-routing.swift');
  const E1 = read('app/native/e1-sensevoice.swift');

  test('★ 全 12 语（含 th-TH）由 MTAsrRouter 统一支持，彻底移除 SpeechTranscriber / DictationTranscriber', () => {
    ok(!/import Speech/.test(SWIFT), 'speech-bridge 不得再 import Speech');
    ok(!/SpeechTranscriber|DictationTranscriber|AssetInventory/.test(SWIFT), 'speech-bridge 不得残留 Apple SA 符号');
    ok(/MTAsrRouter\.supportedLocales/.test(SWIFT), 'sttProbe 未报 MTAsrRouter.supportedLocales');
    ok(/"th-TH"/.test(ROUTER), 'MTAsrRouter.supportedLocales 缺 th-TH');
    ok(/packBOnlyLangs.*"th"/.test(ROUTER), '泰语未映射到 Pack B（Whisper-small）');
  });

  test('★ 统一纯自托管转写器 MTSelfHostedTranscriber 负责单双语路由与定稿发射', () => {
    ok(/final class MTSelfHostedTranscriber/.test(E1), '缺少 MTSelfHostedTranscriber');
    ok(/MTAsrRouter\.route\(/.test(E1), 'MTSelfHostedTranscriber 未经 MTAsrRouter.route 选包');
    ok(/MTSelfHostedTranscriber\(/.test(SWIFT), 'speech-bridge sttStart 未构造 MTSelfHostedTranscriber');
    ok(/resolveBaseLang\(/.test(E1), '缺少会话内语种归属解析');
  });
});
