// build/grant-models.config.js — 免费额度三档的模型名，**只写这一处**。
//
// 这几行同时决定三件事，而它们必须逐字一致：
//   · 客户端注册表里 `grant` / `grant_speech` / `grant_stt` 的 defaultModel
//     （领取时会被显式写进配置，见 quick-setup.plan 的 pinModel）
//   · 新的 BYO `qwencloud*` 条目的默认模型（一键卡配出来的就是这一档）
//   · 中继 `/spec` 回读的三个值 —— `npm run grant:status` 逐字比，不一致就是
//     客户端说的和服务端做的不是一回事（客户端先钉模型而中继没切 ⇒ 403）。
//
// 2026-12-18（BEL-442 W4a）：国际站中继 chat 升级为 qwen3.8-flash（实测长段快 37%、
// BM-Bench M2 75.0% 反超 qwen3.7-plus）。旧客户端仍送 qwen3.7-plus / deepseek/…，
// 中继的 QC_LEGACY 接受并换成钉死的这一组 —— 所以换名字不会打断旧版。
//
// 构建期文件，不进任何出货包。
'use strict';

module.exports = {
  chat: 'qwen3.8-flash',
  tts: 'qwen3-tts-flash',
  stt: 'qwen3-asr-flash',
};
