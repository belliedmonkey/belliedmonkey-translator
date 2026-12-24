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
// `entity-check.js` + 40 条盲审标定，详见 `docs/qa/experiments/bm-bench-m2-mt-pareto-20261216/REPORT.md`），
// 句子解析（capability === 'notes'）已有 BM-Learn L1.2 实测（`eval/bench/datasets/learn-public-v1.json`，
// 6 模型 × 24 条 EN/JA/ZH 冻结句 = 144 实测卡，`humanAuditCount=0`，详见
// `docs/qa/experiments/bm-bench-l1-learn-20261216/REPORT.md`），因此 chat 与 notes 的 quality 轴
// 允许升级为 `basis: 'quality'`（明确标出人审口径边界，绝不混成一个总分）。
// 朗读（speech）人工听感仍为 `mosHumanReview=0`，锁定 `basis: 'judgment'`。
'use strict';

const AXES = {
  fast: '速度优先 —— 按实测墙钟时间选（同一段 870 字正文，每项两遍；并附 BM-Bench M2 / L1.2 实测 P50）',
  cheap: '便宜优先 —— 按实测单次成本选（并附 BM-Bench M2 每万字美元 / L1.2 每千卡美元实测）',
  default: '默认 —— 注册表里出货的那个，兼顾速度、稳定与「不用配就能用」',
  quality: '效果优先 —— chat 轴由 BM-Bench M2 实测支撑（36 条冻结 Track-P × N=3 双盲评委 + entity-check，semanticHumanReview=40 盲审标定）；notes 轴由 BM-Learn L1.2 实测支撑（24 条冻结 Track-P × 6 模型 = 144 实测卡，humanAuditCount=0）；speech 轴仍为未测判断（judgment，mosHumanReview=0）',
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
    why: '2026-12-16 BEL-386 已修复 `openrouter-thinking` 宽前缀误伤（将 `google/gemini` 收窄为 `google/gemini-3.7`，使本模型回落到无 reasoning 通行行）。修复前后 24 组 `P_PAGE+P_SEG` 配对实测：思考 token `5,535 → 0`（`-100%`）、P50 耗时 `1,529 → 1,036 ms`（`-32.2%`）、OpenRouter 实付 **`$0.0248 → $0.0109/万字`（便宜 56.0% / 2.27×）**，870 字正文 `$0.000698 → $0.000400` 且 `P_PAGE` 实体失误率不变。注：流式残句扣留（`P_SEG force=false`）仍弱于 `gemini-3.7-flash`。',
  },
  {
    platform: 'openrouter', host: 'openrouter.ai', capability: 'chat', axis: 'quality',
    model: 'openai/gpt-5-mini', basis: 'quality',
    why: '2026-12-16 BM-Bench M2（`bm-bench-m2-mt-pareto-20261216`，`semanticHumanReview=0`）实测：**网页段落 `P_PAGE` 98.1% ± 1.5pp（并列第一）**、`entity-check` 失败率 3.0%、`威廉一世` 原文忠实度 3/3，实付 $0.0391/万字、P50 3722ms。**BEL-386 已修复实时断句预算饿死**：M2 暴露 512 token 预算在 `P_CORRECT` 上饿死 15/36（生产 `segCall` 亦用 512，实测 `P_SEG` 饿死 2/6）；将 `segCall` 预算抬至 `1536`（`passRow` 本为 `2000`）后复测 **`P_CORRECT@1536` 12/12 与 `P_SEG@1536` 6/6 全数 `finish=stop` 且格式 100% 合规**（非思考对照 `deepseek-v4-flash`/`qwen-plus` 新增 0 token）。因 `effort:low` 单句耗时仍需 3.0–8.2s，实时听译仍首选 `google/gemini-3.7-flash`。',
  },
  {
    platform: 'openrouter', host: 'openrouter.ai', capability: 'notes', axis: 'default',
    model: 'google/gemini-3.7-flash', basis: 'default',
    why: '注册表的 defaultModel（`notesProvider` 留空时默认跟随翻译引擎）。2026-12-16 BM-Learn L1.2（`bm-bench-l1-learn-20261216`，6 模型 × 24 条 EN/JA/ZH 冻结句 = 144 实测卡，`humanAuditCount=0`）实测：JSON 首通率 100%、Safari `und` 错边 0/6（全场 0/36）、严格原文扎根卡率 62.5%（15/24）/ 词条率 93.7%（177/189）、P50 3,000ms（P90 3,591ms）、OpenRouter 实付 $0.792/千卡（24 卡 $0.019001）。注：追求更高原文扎根率或更低单卡成本时，可在设置中单独覆盖 `notesProvider` / `notesModel`（如 DeepSeek `deepseek-v4-flash`：$0.164/千卡、P50 1,682ms）。',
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
    model: 'qwen-mt-flash', basis: 'latency',
    why: '2026-12-16（BEL-386）现网实测接替已 HTTP 404 下架的原默认 `qwen-mt-turbo`：870 字正文 **1,037–1,066 ms**（思考 0，快于 `qwen-mt-plus` 的 1,893–2,285 ms 与 `qwen-plus` 的 3,317 ms），6 条 `P_PAGE` 全 200（P50 **1,124 ms**、`entity-check` 1/6、`威廉一世` 忠实、`zh-TW` 繁中术语准确；更快的 `qwen-mt-lite` 751–770 ms 但把 `Traditional Chinese` 误译为「傳統中國」未采纳）。专用翻译模型不收 system 消息，实时听译纠错/断句请用通用快档 `qwen3.8-flash`（BM-Bench M2 `P_PAGE` 96.3%、P50 1,670 ms、约 `$0.0011/万字`）。',
  },
  {
    platform: 'qianwen', host: 'dashscope.aliyuncs.com', capability: 'chat', axis: 'quality',
    model: 'qwen3.8-max', basis: 'quality',
    why: '2026-12-16 BM-Bench M2（`bm-bench-m2-mt-pareto-20261216`，`semanticHumanReview=0`）实测：DashScope 侧综合质量稳健（75.9% ± 1.7pp）、**P_PAGE 96.3% ± 1.5pp**、格式 100% 合规、`entity-check` 失败率仅 2.8%（全场最低之一）、`威廉一世` 原文忠实度 3/3，关思考后思考 0、约 $0.0116/万字、P50 3071ms。',
  },
  {
    platform: 'qianwen', host: 'dashscope.aliyuncs.com', capability: 'notes', axis: 'default',
    model: 'qwen-plus', basis: 'default',
    why: '注册表的 defaultModel（`notesProvider` 留空时默认继承 `qwen.defaultModel = qwen-plus`；该默认值同时保住翻译 M2 `P_SEG` 94.4% / `P_CORRECT` 47.2% 以及中国版免费额度中继契约，故不单方面改动）。2026-12-16 BM-Learn L1.2（`bm-bench-l1-learn-20261216`，144 实测卡，`humanAuditCount=0`）诚实读数：JSON 首通率 100%、Safari `und` 错边 0/6（全场 0/36），但严格原文扎根卡率仅 45.8%（11/24）/ 词条率 89.8%（158/176）、P50 6,637ms、约 $0.108/千卡。高频学习/解析用户建议在设置中单独覆盖 `notesModel` 为同 Key 的 `qwen3.8-max`（质量最高）或 `qwen3.8-flash`（更快更省），或独立选用 `deepseek-v4-flash`。',
  },
  {
    platform: 'qianwen', host: 'dashscope.aliyuncs.com', capability: 'notes', axis: 'quality',
    model: 'qwen3.8-max', basis: 'quality',
    why: '2026-12-16 BM-Learn L1.2（`bm-bench-l1-learn-20261216`，6 模型 × 24 条 EN/JA/ZH 冻结句 = 144 实测卡，`humanAuditCount=0`）实测：**严格原文扎根率全场第一** —— 卡级 **87.5%（21/24）**、词条级 **98.0%（195/199）**，JSON 首通率 100%、Safari `und` 错边 0/6（全场 0/36）、P50 5,314ms（P90 6,638ms）、按公开目录价约 $0.404/千卡，复用同一把 DashScope Key（填 `notesModel = qwen3.8-max` 即可）。注：当前 `humanAuditCount=0`，释义与语法讲解质量尚未人工抽审。',
  },
  {
    platform: 'qianwen', host: 'dashscope.aliyuncs.com', capability: 'notes', axis: 'cheap',
    model: 'qwen3.8-flash', basis: 'cost',
    why: '2026-12-16 BM-Learn L1.2（`bm-bench-l1-learn-20261216`，`humanAuditCount=0`）实测：按公开目录价约 **$0.040/千卡**（比 `qwen-plus` 的 $0.108/千卡便宜 **2.7×**），同时 P50 **2,701ms**（快 **2.46×**）、JSON 首通率 100%、Safari `und` 错边 0/6（全场 0/36）、严格原文扎根卡率 58.3%（14/24）/ 词条率 90.9%（159/175），复用同一把 DashScope Key（填 `notesModel = qwen3.8-flash` 即可）。',
  },
  {
    platform: 'qianwen', host: 'dashscope.aliyuncs.com', capability: 'notes', axis: 'fast',
    model: 'qwen3.8-flash', basis: 'latency',
    why: '2026-12-16 BM-Learn L1.2（`bm-bench-l1-learn-20261216`）实测 DashScope 侧最快句子解析模型：P50 **2,701ms**（P90 3,273ms，比同平台默认 `qwen-plus` 的 6,637ms 快 **2.46×**，比 `qwen3.8-max` 的 5,314ms 快 1.97×），JSON 首通率 100%、思考 0、约 $0.040/千卡、严格原文扎根卡率 58.3%（14/24）/ 词条率 90.9%（159/175），复用同一把 DashScope Key。',
  },
  {
    platform: 'qianwen', host: 'dashscope.aliyuncs.com', capability: 'transcribe', axis: 'default',
    model: 'qwen-audio-3.1-asr-flash', basis: 'default',
    why: '注册表的 defaultModel（2026-12-24 BEL-532 由 qwen-audio-3.0-asr-flash 升级）。同端点 transcribe-dashscope 实测 wav（1170ms）与 iOS Safari m4a（739–999ms）均 200，FLEURS 8 条均误 3.30%（优 3.0 的 4.05%）、均延迟 1594ms、遵守 system 术语表且静音 0 回声、按 token 计费更省。**不要换成 `qwen-audio-3.1-asr-flash-message`** —— 实测拒内联 base64 音频（HTTP 400 url error）。',
  },
  {
    platform: 'qianwen', host: 'dashscope.aliyuncs.com', capability: 'speech', axis: 'default',
    model: 'qwen3-tts-flash', basis: 'default',
    why: '注册表的 defaultModel（2026-12-16 BEL-388 替换已返回 HTTP 404 `Model not exist.` 的旧 `qwen-tts`）。现网实测中文 678ms API / 1473ms 含下载（119KB、24kHz WAV 2.48s），英文 Jennifer 812ms API / 1019ms 含下载（138KB、2.88s），13 个中/英/日/韩/欧多语种音色均 200。**不要换成 `qwen-audio-3.0-tts-flash`** —— 那个是 WebSocket 专属。',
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
  {
    platform: 'deepseek', host: 'api.deepseek.com', capability: 'notes', axis: 'default',
    model: 'deepseek-v4-flash', basis: 'default',
    why: '注册表的 defaultModel，也是 2026-12-16 BM-Learn L1.2（`bm-bench-l1-learn-20261216`，6 模型 × 24 条 EN/JA/ZH 冻结句 = 144 实测卡，`humanAuditCount=0`）实测**速度 / 成本 / 扎根率综合帕累托最优**：P50 **1,682ms**（P90 2,644ms，比 `qwen-plus` 快 **3.95×**）、按公开目录价约 **$0.164/千卡**、严格原文扎根卡率 **75.0%（18/24）** / 词条率 **93.8%（198/211）**、JSON 首通率 100%、Safari `und` 错边 0/6（全场 0/36）、思考 0。国际版与中国版均可通过独立配置 `notesProvider = deepseek` 选用。',
  },
  {
    platform: 'deepseek', host: 'api.deepseek.com', capability: 'notes', axis: 'fast',
    model: 'deepseek-v4-flash', basis: 'latency',
    why: '2026-12-16 BM-Learn L1.2（`bm-bench-l1-learn-20261216`）实测全场最快句子解析 P50：**1,682ms**（P90 2,644ms，比 `qwen3.8-flash` 的 2,701ms 快 1.61×、比 `qwen3.8-max` 的 5,314ms 快 3.16×、比 `qwen-plus` 的 6,637ms 快 **3.95×**），JSON 首通率 100%、思考 0、严格原文扎根卡率 75.0%（18/24）/ 词条率 93.8%（198/211）、约 $0.164/千卡。',
  },
];

module.exports = { AXES, PICKS };
