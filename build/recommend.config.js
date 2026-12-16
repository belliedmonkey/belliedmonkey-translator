// build/recommend.config.js — 「这件事用哪个模型」的推荐单，按优先级分轴。
//
// ── 它与另外两张表的分工 ──────────────────────────────────────────────────
//
//   build/perf-ledger.config.js    **证据**：打过什么、结果如何、哪天打的
//   build/model-params.config.js   **结论**：这个端点这个模型该发哪些字段
//   build/recommend.config.js      **建议**：同一件事有多个能用的模型时，选哪个
//
// 前两张是「能不能用」和「怎么用对」，这一张是「用哪个更好」。三张分开，是因为
// 它们过期的速度不一样：证据永不过期（带日期），结论随厂商改协议而变，而建议随
// 新模型出现而变得最快。混在一起，最快过期的那一份会把另外两份也拖下水。
//
// ── 每一条推荐都必须有据 ──────────────────────────────────────────────────
//
// test/recommend.test.js 会拦：
//   · 推荐的 (host, model) 必须在台账里，且不是 unreachable —— 我们不推荐一个
//     自己都没打通过的东西
//   · basis 声明这条建议**基于什么**，而它决定了需要什么证据：
//       'latency'  必须能在台账或探针记录里找到耗时
//       'cost'     必须有实测单次成本
//       'default'  必须真的是注册表里的 defaultModel
//       'judgment' 允许没有测量，但 why 里必须自己说清「这是判断不是测量」
//
// ── 关于「效果优先」这一轴 ────────────────────────────────────────────────
//
// 翻译（capability === 'chat'）自 2026-12-16 起已有固定 `Track-P` 评测集与可复现判分
// （BM-Bench M2，`eval/bench/datasets/model-mt-public-v1.json`，36 条 × N=3 重复 + 双盲评委 +
// `entity-check.js`，详见 `docs/qa/experiments/bm-bench-m2-mt-pareto-20261216/REPORT.md`），
// 因此 chat 的 quality 轴允许升级为 `basis: 'quality'`（仍明确标出 `semanticHumanReview=0`
// 边界与单契约差异，绝不混成一个总分）。朗读（speech）质量尚未实测，仍锁定 `basis: 'judgment'`。
'use strict';

const AXES = {
  fast: '速度优先 —— 按实测墙钟时间选（同一段 870 字正文，每项两遍；并附 BM-Bench M2 实测 P50）',
  cheap: '便宜优先 —— 按实测单次成本选（并附 BM-Bench M2 每万字美元实测）',
  default: '默认 —— 注册表里出货的那个，兼顾速度、稳定与「不用配就能用」',
  quality: '效果优先 —— chat 轴已由 BM-Bench M2 实测支撑（36 条冻结 Track-P × N=3 双盲评委 + entity-check，semanticHumanReview=0 盲审待补）；speech 轴仍为未测判断（judgment）',
};

const PICKS = [
  // ─────────────────────────────── OpenRouter（国际版）
  {
    platform: 'openrouter', host: 'openrouter.ai', capability: 'chat', axis: 'default',
    model: 'google/gemini-3.7-flash', basis: 'default',
    why: '注册表的 defaultModel。台账降档后 2.9–3.3 秒 / 思考 0。2026-12-16 BM-Bench M2 实测综合第一（89.8% ± 1.3pp）：P_PAGE 92.6%（P50 2494ms）、实时听译纠错 P_CORRECT 80.6%（领先第二名 +33.4pp，注：FLEURS 潜在重叠待非 FLEURS 音频复核）、P_SEG 100.0%，实付 $0.0316/万字。',
  },
  {
    platform: 'openrouter', host: 'openrouter.ai', capability: 'chat', axis: 'cheap',
    model: 'google/gemini-3.1-flash-lite', basis: 'cost',
    why: '能力探针裸打单次 $0.0000065、573ms。**2026-12-16 BM-Bench M2 抓出真实参数坑**：它实际命中了 `openrouter-thinking` 的 `google/gemini` 前缀，导致推理被意外打开（108 次烧掉 26,291 思考 token，实付涨到 $0.0253/万字、P_PAGE 87.0%）。在单独排除前缀并重跑 /perf-tune 前，请勿把它当成便宜挡。',
  },
  {
    platform: 'openrouter', host: 'openrouter.ai', capability: 'chat', axis: 'quality',
    model: 'openai/gpt-5-mini', basis: 'quality',
    why: '2026-12-16 BM-Bench M2（`bm-bench-m2-mt-pareto-20261216`，`semanticHumanReview=0`）实测：**网页段落 `P_PAGE` 98.1% ± 1.5pp（并列第一）**、`entity-check` 失败率 3.0%、`威廉一世` 原文忠实度 3/3，实付 $0.0391/万字、P50 3722ms。**重要限制**：在实时听译 `P_CORRECT`（512 token 预算）上，`reasoning:{effort:low}` 仍会烧掉 448–512 思考 token，导致 15/36 次被饿死（16.7% 通过）—— 实时听译请改用 `google/gemini-3.7-flash`。',
  },
  {
    platform: 'openrouter', host: 'openrouter.ai', capability: 'transcribe', axis: 'default',
    model: 'openai/gpt-4o-mini-transcribe', basis: 'default',
    why: '注册表的 defaultModel。实测（系统语音念「The quick brown fox…」）逐字转对，600–730ms、单次 $0.000035。',
  },
  {
    platform: 'openrouter', host: 'openrouter.ai', capability: 'transcribe', axis: 'cheap',
    model: 'openai/whisper-large-v3', basis: 'cost',
    why: '单次 $0.0000064，比默认便宜 5 倍。**代价看得见**：同一段音频它把 The 听成了 a（返回 " a quick brown."），而默认那个逐字转对。转写要喂给「说」这一档评分，错一个词就是错一分 —— 便宜在这里不一定划算。',
  },
  {
    platform: 'openrouter', host: 'openrouter.ai', capability: 'speech', axis: 'default',
    model: 'deepgram/aura-2', basis: 'default',
    why: '注册表的 defaultModel，走已有的 speech-compat 形状。真宿主实测 1.8–2.6 秒、浏览器解码出 2.5–2.7 秒音频。90 个音色带语种后缀（en/es/nl/it/de/ja/fr）。**没有中文音色** —— 读中文要用下面那条或设备内置语音。',
  },
  {
    platform: 'openrouter', host: 'openrouter.ai', capability: 'speech', axis: 'quality',
    model: 'openai/gpt-audio-mini', basis: 'judgment',
    why: '**判断不是测量**。它是「带音频输出的对话模型」而不是专用 TTS：能念任何语言（含中文，aura-2 做不到），但也可能不照着念 —— 传输层为此加了 transcript 核对。真宿主实测 1.4 秒 / 290KB / 解码 6.05 秒。',
  },

  // ─────────────────────────────── 千问AI平台（中国版）
  {
    platform: 'qianwen', host: 'dashscope.aliyuncs.com', capability: 'chat', axis: 'default',
    model: 'qwen-plus', basis: 'default',
    why: '注册表的 defaultModel。2026-12-16 BM-Bench M2 实测综合 76.9% ± 1.7pp（9 款模型第二）：P_PAGE 90.7%、P_CORRECT 47.2%、P_SEG 94.4%（格式 100% 合规），按公开目录价约 $0.0025/万字，思考 0。',
  },
  {
    platform: 'qianwen', host: 'dashscope.aliyuncs.com', capability: 'chat', axis: 'fast',
    model: 'qwen-mt-turbo', basis: 'latency',
    why: '2026-08 台账实测 268ms / 37 tok（翻译专用，不收 system 消息，不能做实时听译纠错）。**注意**：2026-12-16 现网探针返回 HTTP 404 `model_not_found`（已建跟进单重核目录）；当前中国版快且便宜的实测可用替代是 `qwen3.8-flash`（BM-Bench M2 P_PAGE 96.3%、P50 1670ms、约 $0.0011/万字）。',
  },
  {
    platform: 'qianwen', host: 'dashscope.aliyuncs.com', capability: 'chat', axis: 'quality',
    model: 'qwen3.8-max', basis: 'quality',
    why: '2026-12-16 BM-Bench M2（`bm-bench-m2-mt-pareto-20261216`，`semanticHumanReview=0`）实测：DashScope 侧综合质量稳健（75.9% ± 1.7pp）、**P_PAGE 96.3% ± 1.5pp**、格式 100% 合规、`entity-check` 失败率仅 2.8%（全场最低之一）、`威廉一世` 原文忠实度 3/3，关思考后思考 0、约 $0.0116/万字、P50 3071ms。',
  },
  {
    platform: 'qianwen', host: 'dashscope.aliyuncs.com', capability: 'transcribe', axis: 'default',
    model: 'qwen-audio-3.0-asr-flash', basis: 'default',
    why: '注册表的 defaultModel，也是这个平台上唯一实测通的转写模型。真宿主实测 351–488ms，wav 与 m4a（iOS Safari 实际产出的容器）都逐字转对。',
  },
  {
    platform: 'qianwen', host: 'dashscope.aliyuncs.com', capability: 'speech', axis: 'default',
    model: 'qwen-tts', basis: 'default',
    why: '注册表的 defaultModel。真宿主实测 2.0 秒 / 149KB / 浏览器解码 3.1 秒。**不要换成厂商主推的 qwen-audio-3.0-tts-flash** —— 那个是 WebSocket 专属，在这个 HTTP 端点上答「url error」。',
  },
  // ─────────────────────────────── DeepSeek（国际版 / 中国版都有，自带 key）
  {
    platform: 'deepseek', host: 'api.deepseek.com', capability: 'chat', axis: 'default',
    model: 'deepseek-v4-flash', basis: 'default',
    why: '注册表的 defaultModel，也是全仓验证基线。关思考后思考 0。2026-12-16 BM-Bench M2 实测：**网页段落 P_PAGE 98.1%（并列第一）**、**流式分句 P_SEG 100.0%（第一）**、**P50 979ms（全场最快）**、`entity-check` 失败率 2.8%、`威廉一世` 忠实度 3/3，约 $0.0045/万字；但对重度错字 ASR 纠错 `P_CORRECT` 偏弱（25.0%）。',
  },
  {
    platform: 'deepseek', host: 'api.deepseek.com', capability: 'chat', axis: 'fast',
    model: 'deepseek-v4-flash', basis: 'latency',
    why: '**对话·实时听译的「修正 + 翻译」一次调用（T:/X: 两行契约，不是 870 字正文）**上量的：Mac p50 112 / p90 180 ms，标签合规 100%，本机转写修正后 zh CER 12.7% → 6.2%（有声书）、17.8% → 10.0%（对话），en WER 2.7% → 1.9% —— 2026-09-12 横扫 16 个候选里**最快也最准**。真机（iPhone 14 Pro，家用 Wi-Fi 无代理）同一调用 p50 811–941 ms，仍是手机上能连到的候选里最快的：dashscope qwen3.8-flash 960、qwen-plus 1125、OpenRouter mistral-small 1215、豆包 1842、glm-4-flash 2732 ms；OpenRouter 的 gemini-3.1-flash-lite / gpt-5-nano 对手机答 403「not available in your region」，Gemini / OpenAI 直连从手机根本连不上。专用翻译模型 qwen-mt-turbo 从手机 312 ms，但它做不了修正（不收 system 消息），只能当并行的临时译文腿。',
  },
];

module.exports = { AXES, PICKS };
