// build/perf-ledger.config.js — 「这个端点的这个模型，我们打过，结果是这样」的台账。
//
// ── 它为什么存在 ──────────────────────────────────────────────────────────
//
// 2026-08-20 用户报「翻译失败」，配置是 gpt-5-mini。根因是我们发的固定 2000 输出预算
// 在推理模型上同时覆盖思考与输出，长段落上思考先把它吃光，**HTTP 200、正文 0 字**。
// 顺着这条线把能打到的 host 逐个实测，又发现 GLM 一模一样的病（24 秒、正文 0 字），
// 以及 DeepSeek —— 我们自己的默认引擎和验证基线 —— 一直在为每个段落思考。
//
// 这些都不是读文档能得到的结论。文档会告诉你「支持 reasoning_effort」，但不会告诉你：
//   · o3-mini 收到 'minimal' 直接 400，而它不发这个参数时本来是好的
//   · GLM 收到 reasoning_effort 返回 200，然后**完全无视它**
//   · OpenRouter 两种拼法都 200，但错的那种效果差一截（320 vs 192 思考 tok）
//   · MiniMax 把「无效 key」包在 HTTP 200 里返回
//
// 所以这份台账记的是**观测**，不是文档摘抄。`build/model-params.config.js` 是从它
// 推导出来的结论；两者由 `test/perf-ledger.test.js` 锁在一起，不许各走各的。
//
// ── 怎么产生一行 ──────────────────────────────────────────────────────────
//
//   /perf-tune               （.claude/skills/perf-tune/SKILL.md）
//   node scripts/perf-probe.js <host别名> <模型...>
//
// ── 字段 ──────────────────────────────────────────────────────────────────
//  host      精确主机名，与 model-params 的 hosts 同一套写法。
//  model     实际发出去的那个 model 值。
//  date      YYYY-MM-DD。没有日期的「能用」不算验证（verification-spec §1.0）。
//  verdict   'reachable'   —— 打通了、量了耗时与成本，但**参数层面一次都没扫过**。
//                             scripts/capability-probe.js 的产物就是这一类。它不是
//                             rejected：那个说的是「测过参数之后决定不写」。
//            'adopted'     —— 找到了更好的参数，已写进 model-params
//            'rejected'    —— 打通了，但没有值得写的参数（没收益 / 效果不稳定 / 本来就
//                             不思考）。**这一类必须记**，否则下一个人会照文档补上它。
//            'unreachable' —— 打不到（没 key、余额不足、模型 id 拿不到）。这是一张
//                             带日期的欠条，不是免责声明。
//            'inferred'    —— **没打这个 host，按同厂另一个域的实测结论处理**。见下。
//  from      `inferred` 必填：结论继承自哪个 host。
//
// ── 继承规则：同厂不同域可以，网关与第一方之间不行 ──────────────────────────
//
// 一个厂商常有国内外两个域（open.bigmodel.cn / api.z.ai、api.moonshot.cn / .ai、
// dashscope 国内外、minimax 两域），逐一实测等于把成本翻倍，而它们是同一套 API。
// 所以允许继承 —— 但**只在共享同一个 model-params 行的 hosts 之间**。
//
// 那条判据不是随手划的，它恰好等价于「同厂不同域」，因为能力表本来就把同厂的两个域
// 写在一行，而 openrouter.ai 独占一行。于是网关继承在结构上不可能发生，且不需要另外
// 维护一张需要人记得去更新的网关名单。
//
// ⚠️ 为什么网关不能继承 —— 有实测反例（2026-08-20/21，同一个 deepseek-v4-flash）：
//     api.deepseek.com（第一方）  基线 278 tok（**默认在思考**），thinking:disabled → 0
//     openrouter.ai（网关）       基线 0 tok（**默认不思考**），reasoning:{effort:'low'}
//                                 反而把思考**开启**到 78–233 tok
// 同一个模型、两个端点、默认行为相反。把任一边赋给另一边都是错的。而 api.openai.com
// 对 thinking / reasoning / enable_thinking 三种拼法一律 400 Unknown parameter ——
// 拼法本身也不通用。
//
// 另外两条，由 test/perf-ledger.test.js 钉住：
//   · 不许继承自另一条 inferred（推测值链式传播，会越传越远离证据）
//   · 同一个 (host, model) 一旦有实测行，就不许再有 inferred 行 —— **实测永远优先**
//  baseline  不发任何推理字段时的观测：{ ms, thinkTokens, outChars, finish }
//            adopted / rejected 必填。ms 是墙钟时间，**证据力最弱**（端点会抖、会 503），
//            所以判断优先看 thinkTokens 与 outChars。
//  tried     试过的候选：[{ params, ms, thinkTokens, outChars, note }]
//            adopted 必填且至少一条。被拒的候选也写在这里，连同服务端原话 —— 那是
//            「为什么不是这个值」的唯一证据。
//  adopted   verdict==='adopted' 时必填，且必须与 model-params 里那一行逐字相等。
//  why       rejected / unreachable 必填。一句能被证伪的话。
//
// ⚠️ 这张表**不进出货包**。它是维护者的证据台账，不是运行时数据。

module.exports = [
  // ── api.openai.com ───────────────────────────────────────────────────
  {
    host: 'api.openai.com', model: 'gpt-5-mini', date: '2026-08-20',
    baseline: { ms: 27786, thinkTokens: 2000, outChars: 0, finish: 'length' },
    tried: [
      { params: { reasoning_effort: 'minimal' }, ms: 5580, thinkTokens: 0, outChars: 304 },
      { params: { reasoning_effort: 'low' }, ms: 22594, thinkTokens: 1152, outChars: 333 },
      { params: { max_completion_tokens: 4000 }, ms: 39195, thinkTokens: 2368, outChars: 298,
        note: '只加预算也能出正文，但慢得多 —— 钱和时间都花在思考上了' },
    ],
    verdict: 'adopted', adopted: { reasoning_effort: 'minimal' },
    why: '不发时预算被思考吃光：finish=length、正文 0 字，用户看到「翻译失败」且重试永远同样失败',
  },
  {
    host: 'api.openai.com', model: 'gpt-5-nano', date: '2026-08-20',
    baseline: { ms: 2147, thinkTokens: null, outChars: 7, finish: 'stop' },
    tried: [{ params: { reasoning_effort: 'minimal' }, ms: 794, thinkTokens: null, outChars: 8 }],
    verdict: 'adopted', adopted: { reasoning_effort: 'minimal' },
    why: '与 gpt-5-mini 同族，同一行覆盖；短输入上也快 2.7 倍',
  },
  {
    host: 'api.openai.com', model: 'o3-mini', date: '2026-08-20',
    baseline: { ms: 5782, thinkTokens: null, outChars: 6, finish: 'stop' },
    tried: [
      { params: { reasoning_effort: 'minimal' }, ms: 303, thinkTokens: null, outChars: 0,
        note: "400 —— Unsupported value: 'reasoning_effort' does not support 'minimal' with "
          + "this model. Supported values are: 'low', … ⇒ o 系必须与 gpt-5 系分成两行" },
      { params: { reasoning_effort: 'low' }, ms: 2785, thinkTokens: null, outChars: 6 },
    ],
    verdict: 'adopted', adopted: { reasoning_effort: 'low' },
    why: '不发时慢一倍；而 gpt-5 系那个 minimal 在这里直接 400，合成一行会打断一条能用的路',
  },
  {
    host: 'api.openai.com', model: 'o4-mini', date: '2026-08-20',
    baseline: { ms: 3332, thinkTokens: null, outChars: 7, finish: 'stop' },
    tried: [
      { params: { reasoning_effort: 'minimal' }, ms: 639, thinkTokens: null, outChars: 0,
        note: '400，同 o3-mini 那条原话' },
      { params: { reasoning_effort: 'low' }, ms: 2642, thinkTokens: null, outChars: 7 },
    ],
    verdict: 'adopted', adopted: { reasoning_effort: 'low' },
    why: '同 o3-mini',
  },

  // ── api.deepseek.com ─────────────────────────────────────────────────
  {
    host: 'api.deepseek.com', model: 'deepseek-v4-flash', date: '2026-08-20',
    baseline: { ms: 3549, thinkTokens: 278, outChars: 123, finish: 'stop' },
    tried: [{ params: { thinking: { type: 'disabled' } }, ms: 1126, thinkTokens: 0, outChars: 111 }],
    verdict: 'adopted', adopted: { thinking: { type: 'disabled' } },
    why: '**注册表默认模型**，也是我们的验证基线 —— 它一直在为每个段落思考。关掉快 3.2 倍',
  },
  {
    host: 'api.deepseek.com', model: 'deepseek-reasoner', date: '2026-08-20',
    baseline: { ms: 3506, thinkTokens: 226, outChars: 122, finish: 'stop',
      note: '两遍取平均：3515/3497ms、228/223tok' },
    tried: [
      { params: { thinking: { type: 'disabled' } }, ms: 1296, thinkTokens: 0, outChars: 115,
        note: '两遍：1414/1178ms' },
      { params: { reasoning_effort: 'low' }, ms: 4346, thinkTokens: 345, outChars: 137,
        note: '**被接受但完全无效** —— 思考反而更多。OpenAI 那套字段在这里是装饰' },
    ],
    verdict: 'adopted', adopted: { thinking: { type: 'disabled' } },
    why: '同 host 通行；reasoning_effort 在这里无效，只有 thinking 开关有用',
  },

  // ── GLM ──────────────────────────────────────────────────────────────
  {
    host: 'open.bigmodel.cn', model: 'glm-4.6', date: '2026-08-20',
    baseline: { ms: 24833, thinkTokens: 1995, outChars: 0, finish: 'stop',
      note: '两遍：24339/25328ms、1995/1996tok，正文都是 0 字。对一句 57 字符的短句也复现过 '
        + '31.8 秒 / 思考 6806 字 / 正文 0 字' },
    tried: [
      { params: { thinking: { type: 'disabled' } }, ms: 1410, thinkTokens: 0, outChars: 117,
        note: '两遍：1253/1567ms。紧循环里 4/4 落在 0.6–1.2 秒' },
      { params: { reasoning_effort: 'low' }, ms: 38491, thinkTokens: 1991, outChars: 0,
        note: '**被接受但完全无效** —— 200，然后照样烧光预算吐 0 字' },
    ],
    verdict: 'adopted', adopted: { thinking: { type: 'disabled' } },
    why: '与 gpt-5-mini 同一种坏法：预算被思考吃光、正文 0 字，用户看到「翻译失败」',
  },
  {
    host: 'open.bigmodel.cn', model: 'glm-4-flash', date: '2026-08-20',
    baseline: { ms: 4660, thinkTokens: 0, outChars: 149, finish: 'stop' },
    tried: [{ params: { thinking: { type: 'disabled' } }, ms: 5554, thinkTokens: 0, outChars: 117,
      note: '安全性检查：本来就不思考的模型带上这个参数照常 200，所以那一行可以写成 host 通行' }],
    verdict: 'adopted', adopted: { thinking: { type: 'disabled' } },
    why: '注册表默认模型，本身不思考；这一行记的是「host 通行不会打断它」',
  },
  {
    host: 'api.z.ai', model: 'glm-4.6', date: '2026-08-20',
    baseline: { ms: null, thinkTokens: null, outChars: null, finish: null,
      note: '首轮 429 余额不足；后来走产品代码打通了，只取到加参数之后的观测' },
    tried: [{ params: { thinking: { type: 'disabled' } }, ms: 1444, thinkTokens: 0, outChars: 17,
      note: '走产品代码（TranslationAPI.translate）实测' }],
    verdict: 'adopted', adopted: { thinking: { type: 'disabled' } },
    why: '与 open.bigmodel.cn 同一套 paas/v4，同一行两个 host；这里补的是「z.ai 也接受且生效」',
  },

  // ── dashscope ────────────────────────────────────────────────────────
  {
    host: 'dashscope.aliyuncs.com', model: 'qwen-plus', date: '2026-08-20',
    baseline: { ms: 3175, thinkTokens: 0, outChars: 182, finish: 'stop' },
    tried: [{ params: { enable_thinking: false }, ms: 3819, thinkTokens: 0, outChars: 182 }],
    verdict: 'rejected',
    why: '默认就不思考，没有可关的东西。加了参数也一样 —— 写进表只会是一个要跟着厂商改的负担',
  },
  {
    host: 'dashscope.aliyuncs.com', model: 'qwen3-max', date: '2026-08-20',
    baseline: { ms: 3938, thinkTokens: 0, outChars: 195, finish: 'stop' },
    tried: [{ params: { enable_thinking: false }, ms: 4017, thinkTokens: 0, outChars: 172 }],
    verdict: 'rejected', why: '同 qwen-plus，默认不思考',
  },
  {
    host: 'dashscope.aliyuncs.com', model: 'qwen-mt-turbo', date: '2026-12-16',
    verdict: 'unreachable',
    why: '2026-12-16（BEL-386）现网探针与目录检查（GET /compatible-mode/v1/models，197 模型）证实已下架：HTTP 404 Model not exist（code: model_not_found）。历史记录（2026-08-20）：曾为翻译专用最快档（383ms、思考 0）。注册表 qwen_mt 默认模型与推荐快档已迁至实测可用的 qwen-mt-flash。',
  },
  {
    host: 'dashscope.aliyuncs.com', model: 'qwen-mt-flash', date: '2026-12-16',
    baseline: { ms: 1052, thinkTokens: 0, outChars: 269, finish: 'stop',
      note: '870 字正文两遍（translate-compat）：1037/1066ms、204/208 tok、正文 266/272 字；6 条 P_PAGE 全 200、P50 1124ms、entity-fail 1/6、威廉一世忠实、zh-TW 准确（「軟體本地化需要仔細留意繁體中文術語。」）' },
    tried: [
      { params: { enable_thinking: false }, ms: 1063, thinkTokens: 0, outChars: 273,
        note: '安全性检查：带上 dashscope 通行行的 enable_thinking:false 照常 HTTP 200、译文正确' },
    ],
    verdict: 'rejected',
    why: '翻译专用模型（translate-compat，2026-12-16 接替已 404 下架的 qwen-mt-turbo 成为 qwen_mt 默认模型），本身不思考，无需推理参数；安全性检查 200 证实 host 通行行不会打断它。',
  },
  {
    host: 'dashscope.aliyuncs.com', model: 'qwen-mt-lite', date: '2026-12-16',
    baseline: { ms: 761, thinkTokens: 0, outChars: 289, finish: 'stop',
      note: '870 字正文两遍（translate-compat）：751/770ms、215/215 tok、正文 289/288 字；6 条 P_PAGE 全 200、P50 677ms、entity-fail 1/6、威廉一世忠实' },
    tried: [
      { params: { enable_thinking: false }, ms: 691, thinkTokens: 0, outChars: 286,
        note: '安全性检查 200。但 zh-TW 实测将 Traditional Chinese 误译为「傳統中國」（「軟體本地化需要仔細注意傳統中國術語。」），故不选作 qwen_mt 默认模型' },
    ],
    verdict: 'rejected',
    why: '翻译专用模型，最快（677–770ms）且不思考，无需推理参数；但 zh-TW 术语误译（「傳統中國」）使其不适合作为 qwen_mt 默认值。',
  },
  {
    host: 'dashscope.aliyuncs.com', model: 'qwen-mt-plus', date: '2026-12-16',
    baseline: { ms: 2089, thinkTokens: 0, outChars: 304, finish: 'stop',
      note: '870 字正文两遍（translate-compat）：1893/2285ms、229/229 tok、正文 303/304 字；6 条 P_PAGE 全 200、P50 1588ms、entity-fail 2/6、威廉一世被改写为 William III、zh-TW 准确' },
    tried: [
      { params: { enable_thinking: false }, ms: 1947, thinkTokens: 0, outChars: 294,
        note: '安全性检查 200' },
    ],
    verdict: 'rejected',
    why: '翻译专用模型，本身不思考，无需推理参数；速度慢于 qwen-mt-flash（2089ms vs 1052ms）且在 6 条 P_PAGE 抽测中 entity-fail 更高（2/6 vs 1/6）。',
  },
  {
    host: 'dashscope.aliyuncs.com', model: 'qwen-mt-uni', date: '2026-12-16',
    verdict: 'unreachable',
    why: '2026-12-16 在 DashScope /v1/models 目录中存在，但走 translate-compat（translation_options）直接 HTTP 400：InvalidParameter: missing required field: input.target_lang —— 与现行 translate-compat 请求形状不兼容。',
  },

  // ── maas.qwencloudapi.com（1.23.4 · QwenCloud 国际站）────────────────
  //
  // 2026-11-10 探针（真 key）：
  //   chat  qwen3.7-plus      200，会思考（218 completion tok）
  //   tts   qwen3-tts-flash   不带 X-DashScope-SSE 也 200，output.audio.url 可取
  //   stt   qwen3-asr-flash   multimodal 400；chat/completions + input_audio 200
  //
  // 探针只证明了可达与形状；chat 另做了 enable_thinking:false 的 A/B，所以那一行
  // 是 adopted，语音两档是 reachable（参数层面没扫过），不是「测过之后决定不写」。
  {
    host: 'maas.qwencloudapi.com', model: 'qwen3.7-plus', date: '2026-11-10',
    baseline: { ms: null, thinkTokens: null, outChars: null, finish: 'stop',
      note: '探针 200，会思考（218 completion tok）—— 没有单独拆 reasoning tok' },
    tried: [{ params: { enable_thinking: false }, ms: null, thinkTokens: 0, outChars: null,
      note: 'A/B：200 / completion 1 tok / reasoning 0；译文长度与基线相同' }],
    verdict: 'adopted', adopted: { enable_thinking: false },
    why: '不钉会思考（218 completion tok）；钉后 200、completion 1 tok、reasoning 0 —— 翻译不该为每段付思考成本',
  },
  {
    host: 'maas.qwencloudapi.com', model: 'qwen3.8-flash', date: '2026-12-17',
    baseline: { ms: 25100, thinkTokens: 2461, outChars: 883, finish: 'stop',
      note: 'BEL-442 同网络真 key 实测（883 字维基长段）：默认不传参数会思考 2,461 tok / 25.1 秒' },
    tried: [{ params: { enable_thinking: false }, ms: 1944, thinkTokens: 0, outChars: 519,
      note: '显式 enable_thinking:false 后思考归零：147 字短段 P50 1,119ms（-22%），519 字长段 P50 1,944ms（-37%），883 字长段 2,520–2,781ms' }],
    verdict: 'adopted', adopted: { enable_thinking: false },
    why: '不钉会思考 2,461 tok（25.1 秒）；钉 enable_thinking:false 后思考归零、长段提速 37%，BM-Bench M2 75.0% 反超 qwen3.7-plus',
  },
  {
    host: 'maas.qwencloudapi.com', model: 'qwen3-tts-flash', date: '2026-11-10',
    baseline: { ms: null, thinkTokens: null, outChars: null, finish: null,
      note: '探针 200（不带 X-DashScope-SSE），output.audio.url 有值' },
    tried: [],
    verdict: 'reachable',
    why: '形状可达：回 OSS URL 而不是字节，现有 speech-dashscope 够用。音色与参数层面没扫过',
  },
  {
    host: 'maas.qwencloudapi.com', model: 'qwen3-asr-flash', date: '2026-11-10',
    baseline: { ms: null, thinkTokens: null, outChars: null, finish: 'stop',
      note: '探针：multimodal-generation 400；chat/completions + messages[].input_audio.data 200' },
    tried: [],
    verdict: 'reachable',
    why: 'chat/completions + input_audio 200 并回正确文本；语言字段等参数层面没扫过',
  },

  // ── openrouter ───────────────────────────────────────────────────────
  {
    host: 'openrouter.ai', model: 'openai/gpt-5-mini', date: '2026-08-21',
    baseline: { ms: 14951, thinkTokens: 1168, outChars: 156, finish: 'stop',
      note: '**四遍复验**（2026-08-21）：1344 / 1088 / 1344 / 896 tok，11197–16852ms。'
        + '首测（08-20）只跑了一遍，得 704tok / 9146ms —— 单次采样落在这个区间之外，'
        + '正说明 n=1 不足以下结论' },
    tried: [
      { params: { reasoning: { effort: 'low' } }, ms: 4694, thinkTokens: 208, outChars: 147,
        note: '四遍：192 / 256 / 320 / 64 tok（区间 64–320），3296–6413ms。'
          + '与基线的 896–1344 **毫不重叠**，基线最小值是候选最大值的 2.8 倍 —— '
          + '效果远大于噪声带，这一行站得住' },
      { params: { reasoning_effort: 'low' }, ms: 4848, thinkTokens: 320, outChars: 126,
        note: '**也返回 200，但明显没那么有效**（320 vs 192 思考 tok）。只看状态码会选到次优拼法' },
      { params: { reasoning: { enabled: false } }, ms: 271, thinkTokens: null, outChars: 0,
        note: '400 —— Reasoning is mandatory for this endpoint and cannot be disabled. 只能降档不能关' },
    ],
    verdict: 'adopted', adopted: { reasoning: { effort: 'low' } },
    why: '第四种拼法：这个网关用嵌套 reasoning:{effort}，与 OpenAI 顶层字符串、GLM/DeepSeek 的 '
      + 'thinking 都不同。⚠️ 这一行被**重新验过一次**：同 host 的 minimax/minimax-m2 露出'
      + '基线抖动 2.4 倍之后，本行原来的 n=1 证据就不够格了。复验后区间不重叠，结论保留 —— '
      + '规矩要先用在自己已经采纳的行上，否则它只是装饰',
  },
  {
    host: 'openrouter.ai', model: 'deepseek/deepseek-r1', date: '2026-08-20',
    baseline: { ms: 10401, thinkTokens: 466, outChars: 110, finish: 'stop' },
    tried: [
      { params: { reasoning: { effort: 'low' } }, ms: 22584, thinkTokens: 237, outChars: 114,
        note: '墙钟更慢但思考减半 —— 网关会换上游供应商，所以这一行按 token 下结论' },
      { params: { reasoning: { enabled: false } }, ms: 209, thinkTokens: null, outChars: 0,
        note: '400，同上那句原话' },
    ],
    verdict: 'adopted', adopted: { reasoning: { effort: 'low' } },
    why: '同 host 通行行；思考 466→237tok',
  },
  {
    host: 'openrouter.ai', model: 'qwen/qwen3.8-27b', date: '2026-08-20',
    baseline: { ms: 2169, thinkTokens: 0, outChars: 127, finish: 'stop' },
    tried: [{ params: { reasoning: { effort: 'low' } }, ms: 2106, thinkTokens: 0, outChars: 120,
      note: '安全性检查：要写的那个值在不思考的模型上不会 400' }],
    verdict: 'rejected',
    why: '本身不思考；这一行记的是「host 通行不会打断它」，不是它自己需要什么参数',
  },

  {
    // 用户提议「MiniMax 自己的 key 无效，能不能借 openrouter 跑一遍」。可以，但要认清
    // 它量到的是**哪个 host**：这一行属于 openrouter.ai，填不上 api.minimax.chat 那张
    // 欠条 —— 网关做参数归一化，两边的拼法可以完全不同。
    host: 'openrouter.ai', model: 'minimax/minimax-m2', date: '2026-08-21',
    baseline: { ms: 5940, thinkTokens: 496, outChars: 271, finish: 'stop',
      note: '四遍：413 / 411 / 346 / 815 tok —— **同一个请求体抖动 2.4 倍**' },
    tried: [
      { params: { reasoning: { effort: 'low' } }, ms: 6257, thinkTokens: 421, outChars: 271,
        note: '四遍：598 / 171 / 571 / 345 tok（区间 171–598）。与基线的 346–815 几乎完全'
          + '重叠 —— 分不出差别' },
      { params: { reasoning: { enabled: false } }, ms: 228, thinkTokens: null, outChars: 0,
        note: '400，同 host 其它模型那句原话' },
    ],
    verdict: 'rejected',
    why: '证明不了有效果。⚠️ 这一行同时是**工具自己的一次翻车记录**：单次采样下五个候选'
      + '思考量落在 233–264，perf-probe 按最小的那个推荐了 enable_thinking:false —— 一个'
      + '大概率没生效的参数。多跑几遍才看出那只是噪声。工具与 skill 已据此各加一条判据：'
      + '候选相差 <15% 时不给自信结论，先测基线抖动',
  },

  // ── openrouter.ai 全家扫（2026-08-21）─────────────────────────────────
  //
  // 19 个厂商代表，每个基线 ×2 vs reasoning:{effort:'low'} ×2。**只有 1 个**出现不重叠
  // 的改善，而更要紧的是反方向的证据：这个参数在该网关上**不是「降低推理」，是「以低档
  // 开启推理」** —— deepseek-v4-flash / baidu / mistral 三家基线都是 0 思考，加上它之后
  // 分别变成 78–233 / 372–535 / 529 tok。
  //
  // 所以 model-params 里的 openrouter **host 通行行必须保持空白**。把这个参数加到通行行
  // 上是一个听起来很合理的改动（「既然对 gpt-5 有效，那就全都加上」），而它会让大多数
  // 模型变慢变贵。这 19 行的价值就是挡住那个改动。
  //
  // openai/* 前缀那一行仍然成立：它是在**那些模型上**测出不重叠区间的（896–1344 → 64–320）。

  {
    host: 'openrouter.ai', model: "deepseek/deepseek-v4-flash", date: '2026-08-21',
    baseline: { ms: null, thinkTokens: 0, outChars: null, finish: 'stop',
      note: '两遍，思考区间 0–0 tok' },
    tried: [{ params: { reasoning: { effort: 'low' } }, ms: null, thinkTokens: null, outChars: null,
      note: '两遍，思考区间 78–233 tok' }],
    verdict: 'rejected',
    why: "⚠️ **反了**：基线不思考，加了参数反而思考 78–233 tok（2026-08-21 全家扫，19 个厂商代表）",
  },
  {
    host: 'openrouter.ai', model: "baidu/ernie-4.5-vl-424b-a47b", date: '2026-08-21',
    baseline: { ms: null, thinkTokens: 0, outChars: null, finish: 'stop',
      note: '两遍，思考区间 0–0 tok' },
    tried: [{ params: { reasoning: { effort: 'low' } }, ms: null, thinkTokens: null, outChars: null,
      note: '两遍，思考区间 372–535 tok' }],
    verdict: 'rejected',
    why: "⚠️ **反了**：0 → 372–535 tok，且耗时 4.6s → 13–16s（2026-08-21 全家扫，19 个厂商代表）",
  },
  {
    host: 'openrouter.ai', model: "mistralai/mistral-small-2603", date: '2026-08-21',
    baseline: { ms: null, thinkTokens: 0, outChars: null, finish: 'stop',
      note: '两遍，思考区间 0–0 tok' },
    tried: [{ params: { reasoning: { effort: 'low' } }, ms: null, thinkTokens: null, outChars: null,
      note: '两遍，思考区间 529 tok' }],
    verdict: 'rejected',
    why: "⚠️ **反了**：0 → 529 tok，2.4s → 5.4s（2026-08-21 全家扫，19 个厂商代表）",
  },
  {
    host: 'openrouter.ai', model: "amazon/nova-2-lite-v1", date: '2026-08-21',
    baseline: { ms: null, thinkTokens: 0, outChars: null, finish: 'stop',
      note: '两遍，思考区间 0–0 tok' },
    tried: [{ params: { reasoning: { effort: 'low' } }, ms: null, thinkTokens: null, outChars: null,
      note: '两遍，思考区间 3 tok' }],
    verdict: 'rejected',
    why: "基线不思考；加了参数也几乎没思考，但耗时 1.5s → 4.4s（2026-08-21 全家扫，19 个厂商代表）",
  },
  {
    host: 'openrouter.ai', model: "perplexity/sonar-reasoning-pro", date: '2026-08-21',
    baseline: { ms: null, thinkTokens: 0, outChars: null, finish: 'stop',
      note: '两遍，思考区间 0–0 tok' },
    tried: [{ params: { reasoning: { effort: 'low' } }, ms: null, thinkTokens: null, outChars: null,
      note: '两遍，思考区间 0–0 tok' }],
    verdict: 'rejected',
    why: "两边都不报推理 token（2026-08-21 全家扫，19 个厂商代表）",
  },
  {
    host: 'openrouter.ai', model: "xiaomi/mimo-v2.5", date: '2026-08-21',
    baseline: { ms: null, thinkTokens: 0, outChars: null, finish: 'stop',
      note: '两遍，思考区间 0–0 tok' },
    tried: [{ params: { reasoning: { effort: 'low' } }, ms: null, thinkTokens: null, outChars: null,
      note: '两遍，思考区间 0–0 tok' }],
    verdict: 'rejected',
    why: "两边都不报推理 token（2026-08-21 全家扫，19 个厂商代表）",
  },
  {
    host: 'openrouter.ai', model: "qwen/qwen3.7-flash", date: '2026-08-21',
    baseline: { ms: null, thinkTokens: 2401, outChars: null, finish: 'stop',
      note: '两遍，思考区间 2401 tok' },
    tried: [{ params: { reasoning: { effort: 'low' } }, ms: null, thinkTokens: null, outChars: null,
      note: '两遍，思考区间 2164–2573 tok' }],
    verdict: 'rejected',
    why: "区间重叠，分不出（2026-08-21 全家扫，19 个厂商代表）",
  },
  {
    host: 'openrouter.ai', model: "minimax/minimax-m2.5", date: '2026-08-21',
    baseline: { ms: null, thinkTokens: 443, outChars: null, finish: 'stop',
      note: '两遍，思考区间 287–443 tok' },
    tried: [{ params: { reasoning: { effort: 'low' } }, ms: null, thinkTokens: null, outChars: null,
      note: '两遍，思考区间 207–517 tok' }],
    verdict: 'rejected',
    why: "区间重叠，分不出（2026-08-21 全家扫，19 个厂商代表）",
  },
  {
    host: 'openrouter.ai', model: "bytedance-seed/seed-1.6-flash", date: '2026-08-21',
    baseline: { ms: null, thinkTokens: 829, outChars: null, finish: 'stop',
      note: '两遍，思考区间 693–829 tok' },
    tried: [{ params: { reasoning: { effort: 'low' } }, ms: null, thinkTokens: null, outChars: null,
      note: '两遍，思考区间 732–916 tok' }],
    verdict: 'rejected',
    why: "区间重叠（略偏高）。⚠️ 这是豆包家族，但走的是网关，填不上 ark 自家端点那张欠条（2026-08-21 全家扫，19 个厂商代表）",
  },
  {
    host: 'openrouter.ai', model: "x-ai/grok-build-0.1", date: '2026-08-21',
    baseline: { ms: null, thinkTokens: 1564, outChars: null, finish: 'stop',
      note: '两遍，思考区间 1117–1564 tok' },
    tried: [{ params: { reasoning: { effort: 'low' } }, ms: null, thinkTokens: null, outChars: null,
      note: '两遍，思考区间 1674–1728 tok' }],
    verdict: 'rejected',
    why: "⚠️ **反了**：思考变多。与 api.x.ai 自家端点上「效果不一致」的结论方向一致（2026-08-21 全家扫，19 个厂商代表）",
  },
  {
    host: 'openrouter.ai', model: "tencent/hy3", date: '2026-08-21',
    baseline: { ms: null, thinkTokens: 1953, outChars: null, finish: 'stop',
      note: '两遍，思考区间 1386–1953 tok' },
    tried: [{ params: { reasoning: { effort: 'low' } }, ms: null, thinkTokens: null, outChars: null,
      note: '两遍，思考区间 1087–1475 tok' }],
    verdict: 'rejected',
    why: "区间重叠，分不出；且该模型基线就要 22–30 秒（2026-08-21 全家扫，19 个厂商代表）",
  },
  {
    host: 'openrouter.ai', model: "stepfun/step-3.5-flash", date: '2026-08-21',
    baseline: { ms: null, thinkTokens: 613, outChars: null, finish: 'stop',
      note: '两遍，思考区间 329–613 tok' },
    tried: [{ params: { reasoning: { effort: 'low' } }, ms: null, thinkTokens: null, outChars: null,
      note: '两遍，思考区间 302–350 tok' }],
    verdict: 'rejected',
    why: "区间重叠，分不出（2026-08-21 全家扫，19 个厂商代表）",
  },
  {
    host: 'openrouter.ai', model: "meituan/longcat-2.0", date: '2026-08-21',
    baseline: { ms: null, thinkTokens: 40, outChars: null, finish: 'stop',
      note: '两遍，思考区间 37–40 tok' },
    tried: [{ params: { reasoning: { effort: 'low' } }, ms: null, thinkTokens: null, outChars: null,
      note: '两遍，思考区间 71–231 tok' }],
    verdict: 'rejected',
    why: "⚠️ **反了**：思考变多（2026-08-21 全家扫，19 个厂商代表）",
  },
  {
    host: 'openrouter.ai', model: "inclusionai/ling-3.0-flash", date: '2026-08-21',
    baseline: { ms: null, thinkTokens: 458, outChars: null, finish: 'stop',
      note: '两遍，思考区间 242–458 tok' },
    tried: [{ params: { reasoning: { effort: 'low' } }, ms: null, thinkTokens: null, outChars: null,
      note: '两遍，思考区间 38–1161 tok' }],
    verdict: 'rejected',
    why: "区间重叠且候选方差极大（38–1161），分不出（2026-08-21 全家扫，19 个厂商代表）",
  },
  {
    host: 'openrouter.ai', model: "z-ai/glm-4.7-flash", date: '2026-08-21',
    baseline: { ms: null, thinkTokens: 2108, outChars: null, finish: 'stop',
      note: '两遍，思考区间 1831–2108 tok' },
    tried: [{ params: { reasoning: { effort: 'low' } }, ms: null, thinkTokens: null, outChars: null,
      note: '两遍，思考区间 1562 tok' }],
    verdict: 'rejected',
    why: "⚠️ 基线耗时 18.7–97.8 秒；候选有一次 200 但正文为空（饿死特征）。这个模型在网关上不适合做翻译（2026-08-21 全家扫，19 个厂商代表）",
  },
  {
    host: 'openrouter.ai', model: "moonshotai/kimi-k2.5", date: '2026-08-21',
    baseline: { ms: null, thinkTokens: 1083, outChars: null, finish: 'stop',
      note: '两遍，思考区间 533–1083 tok' },
    tried: [{ params: { reasoning: { effort: 'low' } }, ms: null, thinkTokens: null, outChars: null,
      note: '两遍，思考区间 998 tok' }],
    verdict: 'rejected',
    why: "候选超时（>120 秒）。基线本身也要 29–45 秒（2026-08-21 全家扫，19 个厂商代表）",
  },
  {
    host: 'openrouter.ai', model: "nvidia/nemotron-3.5-lightning", date: '2026-08-21',
    baseline: { ms: null, thinkTokens: 0, outChars: null, finish: 'stop',
      note: '两遍，思考区间 0–0 tok' },
    tried: [{ params: { reasoning: { effort: 'low' } }, ms: null, thinkTokens: null, outChars: null,
      note: '两遍，思考区间 — tok' }],
    verdict: 'rejected',
    why: "基线不思考；候选两次都 200 但正文为空（2026-08-21 全家扫，19 个厂商代表）",
  },
  {
    host: 'openrouter.ai', model: "upstage/solar-pro4", date: '2026-08-21',
    baseline: { ms: null, thinkTokens: 0, outChars: null, finish: 'stop',
      note: '两遍，思考区间 0–0 tok' },
    tried: [{ params: { reasoning: { effort: 'low' } }, ms: null, thinkTokens: null, outChars: null,
      note: '两遍，思考区间 — tok' }],
    verdict: 'rejected',
    why: "基线不思考；候选两次都 200 但正文为空（2026-08-21 全家扫，19 个厂商代表）",
  },
  {
    host: 'openrouter.ai', model: "meta/muse-glimmer-30b", date: '2026-08-21',
    baseline: { ms: null, thinkTokens: 757, outChars: null, finish: 'stop',
      note: '两遍，思考区间 559–757 tok' },
    tried: [{ params: { reasoning: { effort: 'low' } }, ms: null, thinkTokens: null, outChars: null,
      note: '两遍，思考区间 186–315 tok' }],
    verdict: 'rejected',
    why: "**唯一一个区间不重叠的**。但一个孤例不足以支撑 host 通行行，而 meta/ 前缀也不是我们会去匹配的家族（2026-08-21 全家扫，19 个厂商代表）",
  },

  // ── 测过之后决定不写 ─────────────────────────────────────────────────
  // ── AI 转写字幕预研（scripts/asr-probe.js，2026-09-06）──
  // 与上面那组不同：不是「打得通」级别，而是对着**有参照文本的公有领域录音**（LibriVox +
  // Gutenberg / 维基文库）算 WER/CER、句界与滞后。判据在计划文件 §6：流式滞后 p90 ≤ 2.5s、
  // 30 分钟文件 ≤ 90s、英文 WER ≤ 8%、中文 CER ≤ 12%。这两行是 OpenAI 一家过线的证据；
  // Gemini / Meta 各自的行等 key 到手再补（.local/TODO.md）。
  {
    host: 'api.openai.com', model: 'whisper-1', date: '2026-09-06',
    baseline: { ms: 89690, thinkTokens: null, outChars: 40256, finish: 'stop' },
    verdict: 'reachable',
    why: '文件式转写（verbose_json + segment/word 时间戳）：英文 12 分钟 38.3s / WER 2.5%，29.8 分钟 89.7s（另一次 92.5s，贴着 90s 的线）/ WER 2.1%；中文 12.6 分钟 46.7s / CER 7.7%，19.9 分钟 70.4s / CER 11.0%（含 LibriVox 片头片尾约 1 个点）。segment 边界不按句子切（原始句界命中 36%），按句末标点重切后 95%。gpt-transcribe 拒绝 verbose_json（"not compatible with model"），没有时间戳，做不了字幕。**参数层面没扫过** —— 转写这条路没有可调参数。',
  },
  {
    host: 'api.openai.com', model: 'gpt-live-transcribe', date: '2026-09-06',
    baseline: { ms: 2238, thinkTokens: null, outChars: 7160, finish: 'stop' },
    verdict: 'reachable',
    why: 'Realtime 流式转写（wss://api.openai.com/v1/realtime?intent=transcription，子协议 openai-insecure-api-key 鉴权，pcm 24k，turn_detection 必须为 null）：逐词 delta 带标点，按句末标点切句后 —— 英文 12 分钟滞后 p50 1.78s / p90 2.24s / max 3.2s、WER 3.7%、99.2% 句子以标点闭合、0 断流；中文 12.6 分钟 p50 1.83s / p90 2.45s / max 3.5s、CER 3.9%、98.8%、0 断流。ms 记的是英文 p90 滞后。真 Chrome 页面源握手成功（scripts/asr-cors-probe.js）。**delay 档位 A/B（3 分钟英文，同一段）**：默认 p50 1.72s / p90 2.63s；low 0.78s / 2.29s；**minimal 0.18s / 0.35s**，三档 WER 相同（11.3%，3 分钟样本含 LibriVox 片头） ⇒ 注册表 liveParams 写 minimal。medium/high/xhigh 未扫（只会更慢）。',
  },
  {
    host: 'dashscope.aliyuncs.com', model: 'qwen-audio-3.0-asr-flash-streaming', date: '2026-09-07',
    baseline: { ms: 1558, thinkTokens: null, outChars: 7300, finish: 'stop' },
    verdict: 'reachable',
    why: '流式转写（ws-duplex：wss://dashscope.aliyuncs.com/api-ws/v1/inference，run-task/duplex 协议，pcm 16k 二进制帧，result-generated 逐句、sentence_end 定稿）：英文 12 分钟滞后 p50 1.20s / p90 1.56s / max 1.81s、WER 3.6%、100% 句子以标点闭合、0 断流；中文 12 分钟 p50 1.03s / p90 1.42s / max 1.72s、CER 5.2%、98.1%、0 断流。ms 记英文 p90 滞后。厂商按停顿切「句」（平均 36–50 token，常含两三句），中间态是累计文本带标点 ⇒ 产品侧用 interimCutter 提前放句。鉴权：握手 URL `?api_key=` 通过，`?apikey=`、`?Authorization=`、子协议各种写法都被拒；真 Chrome 页面源握手 + task-started 成功（scripts/asr-cors-probe.js）。**参数层面没扫过**（language_hints / 热词 / 标点参数未试）。',
  },
  {
    host: 'generativelanguage.googleapis.com', model: 'gemini-3.5-transcribe', date: '2026-09-06',
    baseline: { ms: 69362, thinkTokens: null, outChars: 40256, finish: 'stop' },
    verdict: 'reachable',
    why: '文件式转写（Interactions 接口，JSON 内联 base64，mode 必须 verbatim —— smart 与时间戳互斥，服务端原话 "Transcription mode SMART is incompatible with timestamps"）：英文 12 分钟 51.3s / WER 3.8%，29.8 分钟 69.4s / WER 2.9%（比 whisper-1 的 89.7s 快）；中文 19.9 分钟 59.0s / CER 12.0%（贴着 12% 的线）。词级时间戳与 whisper-1 参照 p90 差 220–260ms；按词切 cue 后句界命中 95–97%。usage 只报音频 token（12 分钟 18000 tok）。真 Chrome 页面源 POST 可读（CORS 放行）。**参数层面没扫过**（diarization、language_codes 未试）。',
  },
  {
    host: 'generativelanguage.googleapis.com', model: 'gemini-3.5-transcribe-live', date: '2026-09-06',
    baseline: { ms: 2042, thinkTokens: null, outChars: 7200, finish: 'stop' },
    tried: [
      { params: { interimCutter: true }, ms: 8637, thinkTokens: null, outChars: 7200,
        note: '从累计 interim 切句（产品规则）。单路重测：12 分钟只收到 126 个 interim（首轮 1473 个），句子成批到达 —— 滞后 p50 8.6s / p90 97s，WER 6.0%，0 重复句' },
    ],
    verdict: 'rejected',
    why: '流式转写（ws-bidi）。首轮（vendor final 计）：滞后 p50 1.5s / p90 2.0s、WER 4.1%，但 final 是段落级（12 分钟 21 条、平均 98 token），字幕不可用；改从 interim 切句后，免费档 interim 被限流（两路并发时直接 1011 "Resource has been exhausted"），无法达到 p90 ≤ 2.5s。**免费档下不过线**；付费档未测。ms 记首轮 p90。',
  },
  // ── 以下为可达性实测（scripts/capability-probe.js + verify-speech-live.js）──
  // 参数层面都没扫过；要 adopted 走 /perf-tune。记在这里是因为
  // verification-spec §1.0 要求「出货的每个引擎至少被真正打到过一次」，而这些
  // 正是那一次。
  {
    host: 'openrouter.ai', model: 'google/gemini-3.1-flash-lite', date: '2026-12-16',
    baseline: { ms: 1906, thinkTokens: 0, outChars: 286, finish: 'stop',
      note: '2026-12-16 /perf-tune A/B（870 字正文两遍）：1986/1826ms、思考 0/0 tok、正文 290/281 字、实付 $0.000406/$0.000394；OpenRouter 目录 default_effort:minimal、mandatory:false。历史能力探针（2026-08-30 短句）：573ms / $0.0000065。' },
    tried: [
      { params: { reasoning: { enabled: false } }, ms: 1756, thinkTokens: 0, outChars: 291,
        note: '两遍：1783/1728ms、思考 0/0 tok、$0.0004075/$0.000409；seg-zh-03 3/3 思考 0。与基线同样 0 思考，没有额外收益' },
      { params: { reasoning: { effort: 'low' } }, ms: 2185, thinkTokens: 203, outChars: 282,
        note: '⚠️ **反了**：旧 openrouter-thinking 的宽前缀 google/gemini 误中本模型，把 effort 从默认 minimal 抬到 low，870 字正文思考 0→201/204 tok（+75% 成本），seg-zh-03 思考 0→103–121 tok（2× 成本），24 组 P_PAGE+P_SEG 对照 5,535→0 tok、P50 1,529→1,036ms、实付 $0.0248→$0.0109/万字（降 56%）' },
    ],
    verdict: 'rejected',
    why: '⚠️ **反了（BEL-386）**：基线默认就不思考（default_effort:minimal，0 tok），发 reasoning:{effort:low} 反而开启推理（201–204 tok / BM-Bench M2 烧掉 26,291 tok）。已将 openrouter-thinking 前缀收窄为 google/gemini-3.7，使本模型回落到无 reasoning 的 openrouter 通行行；显式 reasoning:{enabled:false} 亦 0 思考（供 BEL-320 目录开关安全使用）。',
  },
  {
    host: 'openrouter.ai', model: 'openai/gpt-4o-mini-transcribe', date: '2026-08-30',
    baseline: { ms: 600, thinkTokens: null, outChars: 15, finish: 'stop' },
    verdict: 'reachable',
    why: '转写可达性：600–730ms、单次 $0.000035。用系统语音念的「The quick brown fox…」逐字转对；wav 与 m4a（iOS Safari 实际产出的容器）都通过。**参数层面没扫过** —— 转写这条路目前也没有可调参数。',
  },
  {
    host: 'openrouter.ai', model: 'openai/whisper-large-v3', date: '2026-08-30',
    baseline: { ms: 1774, thinkTokens: null, outChars: 15, finish: 'stop' },
    verdict: 'reachable',
    why: '转写可达性：1774ms、单次 $0.0000064（比 gpt-4o-mini-transcribe 便宜 5 倍）。**但同一段音频它把 The 听成了 a**（返回 " a quick brown."）。**参数层面没扫过**。',
  },
  {
    host: 'openrouter.ai', model: 'deepgram/aura-2', date: '2026-08-30',
    baseline: { ms: 1765, thinkTokens: null, outChars: 16128, finish: 'stop' },
    verdict: 'reachable',
    why: '朗读可达性（真 Chrome 扩展页）：1765ms、16128 字节、浏览器解码出 2.688 秒音频。90 个音色带语种后缀，无中文。⚠️ 不发 response_format 时它声明 Content-Type: audio/pcm 而 body 是 RIFF —— tts.js 的 sniffAudioType() 按魔数纠正。**参数层面没扫过**。',
  },
  {
    host: 'openrouter.ai', model: 'openai/gpt-audio-mini', date: '2026-08-30',
    baseline: { ms: 1411, thinkTokens: null, outChars: 290444, finish: 'stop' },
    verdict: 'reachable',
    why: '朗读可达性（真 Chrome 扩展页）：1411ms、290444 字节 WAV、浏览器解码 6.05 秒。走 speech-audio-chat 形状（stream:true + pcm16，自己补 WAV 头）。**参数层面没扫过**。',
  },
  {
    host: 'dashscope.aliyuncs.com', model: 'qwen3.8-max', date: '2026-08-30',
    baseline: { ms: 1978, thinkTokens: null, outChars: 4, finish: 'stop' },
    verdict: 'reachable',
    why: '能力探针（短句）：1.9–2.0 秒 / 131 出参 tok。长正文的**参数层面没扫过** —— 但它落在 dashscope 通行行里，会收到 enable_thinking:false（那一行由 glm-4.6 等四个模型的实测支撑）。',
  },
  {
    host: 'dashscope.aliyuncs.com', model: 'qwen-audio-3.0-asr-flash', date: '2026-08-30',
    baseline: { ms: 351, thinkTokens: null, outChars: 17, finish: 'stop' },
    verdict: 'reachable',
    why: '转写可达性（真 Chrome 扩展页）：351–488ms，wav 与 m4a 都逐字转对。走 transcribe-dashscope 形状（JSON + base64 data URI）。**参数层面没扫过**。',
  },
  {
    host: 'dashscope.aliyuncs.com', model: 'qwen-tts', date: '2026-12-16',
    verdict: 'unreachable',
    why: '2026-12-16（BEL-388）现网实测 HTTP 404（232ms），服务端原话 `InvalidParameter`: `Model not exist.` —— 旧型号已从 DashScope 下架，不再可用（历史记录：2026-08-30 曾实测 2004ms / 148844B WAV 可达；默认已迁至同端点 `qwen3-tts-flash`）。',
  },
  {
    host: 'dashscope.aliyuncs.com', model: 'qwen3-tts-flash', date: '2026-12-16',
    baseline: { ms: 678, thinkTokens: null, outChars: 119084, finish: 'stop',
      note: '中文 13 字（Cherry，usage.characters=24）：API 678ms + HTTPS OSS 下载 795ms = 1473ms，119084B 24kHz mono WAV（2.48s）；英文 43 字符（Jennifer，usage.characters=43）：API 812ms + 下载 207ms = 1019ms，138284B WAV（2.88s）' },
    verdict: 'reachable',
    why: '2026-12-16（BEL-388）替换已 404 的 `qwen-tts`：两步链路（`output.audio.url` 回 `http://` 升 `https://` 可直接下载 24kHz mono 16-bit WAV），API 678–812ms、含下载总计 1019–1473ms，参考目录价约 ¥0.8/万字符（本次探针 13 音色含中英完整下载合计 128 字符 ≈ $0.0014）；13 个音色（Cherry/Serena/Ethan/Chelsie/Jennifer/Ono Anna/Sohee/Emilien/Lenn/Sonrisa/Dolce/Alek/Andre）逐一实测 HTTP 200。**参数层面没扫过**。',
  },
  {
    host: 'dashscope.aliyuncs.com', model: 'glm-4.6', date: '2026-08-30',
    baseline: { ms: 68902, thinkTokens: 3623, outChars: 280, finish: 'stop' },
    tried: [
      { params: { enable_thinking: false }, ms: 4161, thinkTokens: 0, outChars: 293 },
      { params: { thinking: { type: 'disabled' } }, ms: 60518, thinkTokens: 2903, outChars: 288,
        note: '**被完全无视** —— 而这正是同一个模型在 open.bigmodel.cn 上已采纳的写法。同模型同厂商，换一个网关就换一种拼法。' },
      { params: { reasoning_effort: 'minimal' }, ms: 114507, thinkTokens: 5748, outChars: 276,
        note: '**反向**：思考从 3623 涨到 5748，比基线还慢。在这个端点上它是「开启」不是「降档」。' },
      { params: { reasoning_effort: 'low' }, ms: 72876, thinkTokens: 3663, outChars: 283 },
      { params: { reasoning: { effort: 'low' } }, ms: 65902, thinkTokens: 3419, outChars: 266 },
      { params: { reasoning: { enabled: false } }, ms: 78660, thinkTokens: 3778, outChars: 279 },
    ],
    verdict: 'adopted', adopted: { enable_thinking: false },
    why: '这一轮最贵的一条：一段 870 字正文基线要 **68.9 秒**、思考 3623 tok；enable_thinking:false 之后 4.2 秒、思考归零，译文长度不变 —— **快 17 倍**。六种拼法里只有这一种有效，其余五种要么被无视、要么让它思考得更多。教程讲的正是「一个千问 Key 打多厂商模型」，用户一旦手动换到 glm-4.6 就会撞上这 68 秒，而没有任何地方会告诉他为什么慢。',
  },
  {
    host: 'dashscope.aliyuncs.com', model: 'kimi-k3', date: '2026-08-30',
    baseline: { ms: 24365, thinkTokens: 805, outChars: 290, finish: 'stop' },
    tried: [
      { params: { enable_thinking: false }, ms: 6564, thinkTokens: 0, outChars: 308 },
      { params: { thinking: { type: 'disabled' } }, ms: 8760, thinkTokens: 0, outChars: 282,
        note: '这一个也有效（与 glm-4.6 相反）—— 所以「哪种拼法管用」在同一个网关内也随模型而变。' },
      { params: { reasoning_effort: 'low' }, ms: 6498, thinkTokens: 6, outChars: 299 },
      { params: { reasoning: { effort: 'low' } }, ms: 25451, thinkTokens: 746, outChars: 291,
        note: '被无视。' },
      { params: { reasoning: { enabled: false } }, ms: 25528, thinkTokens: 835, outChars: 294,
        note: '被无视。' },
    ],
    verdict: 'adopted', adopted: { enable_thinking: false },
    why: '基线 24.4 秒 / 思考 805 tok → 6.6 秒 / 思考 0，快 3.7 倍。四种拼法有效，选 enable_thinking:false 是因为它同时是 glm-4.6 唯一有效的那一种 —— 一个网关一行，比按模型分叉更不容易漏。',
  },
  {
    host: 'dashscope.aliyuncs.com', model: 'qwen3.8-flash', date: '2026-08-30',
    baseline: { ms: 21247, thinkTokens: 2365, outChars: 299, finish: 'stop' },
    tried: [
      { params: { enable_thinking: false }, ms: 2244, thinkTokens: 0, outChars: 294 },
      { params: { thinking: { type: 'disabled' } }, ms: 2023, thinkTokens: 0, outChars: 301 },
      { params: { reasoning: { effort: 'low' } }, ms: 28481, thinkTokens: 3491, outChars: 295,
        note: '**反向**：思考 2365 → 3491，比基线更慢。' },
      { params: { reasoning: { enabled: false } }, ms: 18090, thinkTokens: 2040, outChars: 295,
        note: '几乎无效。' },
    ],
    verdict: 'adopted', adopted: { enable_thinking: false },
    why: '基线抖得厉害（21.2 秒 / 思考 2365，与 4.0 秒 / 思考 217 两次），正说明「思考多少」不由输入决定 —— 这也是墙钟时间证据力最弱的原因。降档后稳定在 2.2 秒 / 思考 0。',
  },
  {
    host: 'dashscope.aliyuncs.com', model: 'deepseek-v4-flash-0731', date: '2026-08-30',
    baseline: { ms: 16506, thinkTokens: 1410, outChars: 284, finish: 'stop' },
    tried: [
      { params: { enable_thinking: false }, ms: 2624, thinkTokens: 0, outChars: 274 },
      { params: { thinking: { type: 'disabled' } }, ms: 2745, thinkTokens: 0, outChars: 274 },
      { params: { reasoning_effort: 'minimal' }, ms: 68, thinkTokens: null, outChars: 0,
        note: "HTTP 400，服务端原话：'reasoning_effort' must be one of: 'low', 'medium', 'high', 'xhigh', 'max'。" },
      { params: { reasoning_effort: 'low' }, ms: 5272, thinkTokens: 210, outChars: 274 },
    ],
    verdict: 'adopted', adopted: { enable_thinking: false },
    why: '基线 16.5 秒 / 思考 1410 → 2.6 秒 / 思考 0，快 6.3 倍。顺带拿到一条服务端拒绝原话：这个端点的 reasoning_effort 不收 minimal（只收 low/medium/high/xhigh/max）—— 那正是「写 false 必须有引文」要的那种证据。',
  },
  {
    host: 'dashscope-intl.aliyuncs.com', model: 'glm-4.6', date: '2026-08-30',
    verdict: 'inferred', from: 'dashscope.aliyuncs.com',
    why: '同厂商不同域：国际站与境内站共用 model-params 的 dashscope 行，key 按区域绑定所以手上这把打不到它。境内站已实测 adopted（68.9 秒 → 4.2 秒），按继承规则沿用。手上有国际站 key 时应实测覆盖。',
  },
  {
    host: 'openrouter.ai', model: 'google/gemini-3.7-flash', date: '2026-12-16',
    baseline: { ms: 13329, thinkTokens: 1369, outChars: 299, finish: 'stop',
      note: '2026-08-30 首测 13329ms / 1369 tok；2026-12-16 复核 8072ms / 782 tok / $0.00399' },
    tried: [
      { params: { reasoning: { effort: 'low' } }, ms: 3338, thinkTokens: 0, outChars: 301,
        note: '2026-12-16 复核：3151ms / 思考 0 / 299 字 / $0.001061（便宜 3.8 倍）' },
      { params: { reasoning: { enabled: false } }, ms: 127, thinkTokens: null, outChars: 0,
        note: '2026-12-16 实测 HTTP 400 —— "Reasoning is mandatory for this endpoint and cannot be disabled."（只能降档不能关）' },
      { params: { reasoning_effort: 'minimal' }, ms: 3152, thinkTokens: 0, outChars: 299,
        note: '顶层拼法在这里同样把思考归零，两者差异在噪声内。选嵌套那一种是为了与本 host 既有结论一致（见 openrouter-reasoning 的 note）。' },
      { params: { thinking: { type: 'disabled' } }, ms: 8428, thinkTokens: 1093, outChars: 312,
        note: 'HTTP 200 且**完全无视** —— 思考仍有 1093 tok。只看状态码会以为生效了。' },
    ],
    verdict: 'adopted', adopted: { reasoning: { effort: 'low' } },
    why: '为「官网教程推荐哪个模型」而测，真 key。基线每段思考 1369 tok / 13.3 秒（2026-12-16 复核 782 tok / 8.1s）；降档后思考归零、2.9–3.3 秒，译文长度不变 —— 快 3–4 倍。2026-12-16（BEL-386）将 openrouter-thinking 前缀从 google/gemini 收窄为 google/gemini-3.7，既保住本模型降档，又不误伤默认不思考的 flash-lite。',
  },
  {
    host: 'openrouter.ai', model: 'google/gemini-helium', date: '2026-12-19',
    baseline: { ms: 11735, thinkTokens: 2000, outChars: 0, finish: 'length',
      note: '2026-12-19 两遍（870 字维基正文，max_tokens=2000）：首遍 11,735ms finish=length 思考 2,000/2,000 tok 正文 0 字（$0.015435，预算饿死）；次遍 10,953ms finish=stop 思考 1,702 tok 正文 285 字（$0.014865）' },
    tried: [
      { params: { reasoning: { effort: 'minimal' } }, ms: 1894, thinkTokens: 0, outChars: 289,
        note: '两遍均思考归零：1,894/2,958ms、out 223/228 tok、正文 289/298 字、实付 $0.002107/$0.002145（较基线降本 7.2 倍、零饿死）' },
      { params: { reasoning: { effort: 'low' } }, ms: 3665, thinkTokens: 195, outChars: 283,
        note: '两遍：3,665ms 思考 195 tok（$0.003525）/ 1,948ms 思考 0 tok（$0.002115），不如 minimal 稳定归零' },
      { params: { reasoning: { effort: 'none' } }, ms: 112, thinkTokens: null, outChars: 0,
        note: 'HTTP 400 —— "Reasoning is mandatory for this endpoint and cannot be disabled."' },
      { params: { reasoning: { enabled: false } }, ms: 108, thinkTokens: null, outChars: 0,
        note: 'HTTP 400 —— "Reasoning is mandatory for this endpoint and cannot be disabled."' },
      { params: { reasoning_effort: 'minimal' }, ms: 1878, thinkTokens: 0, outChars: 291,
        note: '顶层拼法两遍也归零（1,878/1,899ms、$0.002077/$0.002107），沿用本 host 嵌套 reasoning:{effort} 规范' },
    ],
    verdict: 'adopted', adopted: { reasoning: { effort: 'minimal' } },
    why: '默认思考会把 2000 预算吃光返回 HTTP 200 正文 0 字（11.7s / $0.0154）；降到 minimal 后思考稳定归零、1.9–3.0s、$0.0021（降本 7.2 倍），且仅匹配 google/gemini-helium 前缀不伤其它模型',
  },
  {
    host: 'openrouter.ai', model: 'openai/gpt-oss-120b', date: '2026-08-30',
    baseline: { ms: 2294, thinkTokens: 37, outChars: 275, finish: 'stop' },
    tried: [
      { params: { reasoning_effort: 'minimal' }, ms: 8959, thinkTokens: 731, outChars: 266,
        note: '**反向**：把思考从 37 推到 731 tok，慢 4 倍。' },
      { params: { reasoning_effort: 'low' }, ms: 1541, thinkTokens: 7, outChars: 261 },
      { params: { reasoning: { effort: 'low' } }, ms: 4464, thinkTokens: 11, outChars: 262 },
    ],
    verdict: 'rejected',
    why: '同一轮的翻译候选。它**基线本来就几乎不思考**（19–37 tok），降档没有可拿的收益，而 minimal 反而让它思考得更多。测过、决定不写 —— 记下来是为了下一个人不会照文档把它补进参数表。同轮另一个发现：deepseek/deepseek-v4-flash-latest 被网关判为「is not a valid model ID」，那是模型清单里带 ~ 前缀的条目，不能当模型名用。',
  },
  {
    host: 'api.x.ai', model: 'grok-4-fast', date: '2026-08-20',
    baseline: { ms: 10176, thinkTokens: 858, outChars: 271, finish: 'stop' },
    tried: [{ params: { reasoning_effort: 'low' }, ms: 8255, thinkTokens: 602, outChars: 283 }],
    verdict: 'rejected',
    why: '本型号有改善，但同 host 的 grok-3-mini 反而变差（624→969tok），效果不一致；'
      + '且四次长段全部 finish=stop、271–283 字，没有饿死风险。不稳定的值是维护负担，不是知识',
  },
  {
    host: 'api.x.ai', model: 'grok-3-mini', date: '2026-08-20',
    baseline: { ms: 8535, thinkTokens: 624, outChars: 273, finish: 'stop' },
    tried: [{ params: { reasoning_effort: 'low' }, ms: 9428, thinkTokens: 969, outChars: 281,
      note: '思考反而更多 —— 这是决定整个 api.x.ai 不写的那条观测' }],
    verdict: 'rejected', why: '加了参数反而更慢更费；见 grok-4-fast 那行',
  },
  {
    host: 'generativelanguage.googleapis.com', model: 'gemini-3.6-flash', date: '2026-08-20',
    baseline: { ms: 7542, thinkTokens: null, outChars: 159, finish: 'stop',
      note: '两遍：6164/8921ms，出参 113/129tok（该端点不单独报推理 token）' },
    tried: [
      { params: { reasoning_effort: 'low' }, ms: 2040, thinkTokens: null, outChars: 183,
        note: '出参 130tok —— 与基线的 113/129 没有实质差别' },
      { params: { reasoning_effort: 'minimal' }, ms: 3639, thinkTokens: null, outChars: 199,
        note: '出参 139tok' },
      { params: { reasoning_effort: 'none' }, ms: 292, thinkTokens: null, outChars: 0,
        note: '400 —— Request contains an invalid argument' },
    ],
    verdict: 'rejected',
    why: '出参 token 基本不变，没有可测量的收益；期间多次 503（high demand），所以按 token 而非墙钟下结论',
  },
  {
    host: 'generativelanguage.googleapis.com', model: 'gemini-helium', date: '2026-12-19',
    baseline: { ms: 8899, thinkTokens: null, outChars: 0, finish: 'length',
      note: '2026-12-19 两遍（870 字维基正文，max_tokens=2000，兼容端点不单报 reasoning_tokens）：首遍 8,899ms finish=length 正文 0 字（预算饿死）；次遍 7,352ms finish=stop 289 字' },
    tried: [
      { params: { reasoning_effort: 'minimal' }, ms: 2072, thinkTokens: null, outChars: 287,
        note: '两遍均稳定 2,072/2,230ms、out 220/223 tok、正文 287/289 字、finish=stop 零饿死' },
      { params: { reasoning_effort: 'low' }, ms: 2665, thinkTokens: null, outChars: 293,
        note: '两遍：2,665/2,429ms、293/291 字，略慢于 minimal' },
      { params: { reasoning_effort: 'none' }, ms: 2149, thinkTokens: null, outChars: 286,
        note: '两遍：2,149/1,791ms、286/295 字；但同 host 旧型号（gemini-3.6-flash）对 none 返回 HTTP 400，选 minimal 兼顾规范与安全' },
    ],
    verdict: 'adopted', adopted: { reasoning_effort: 'minimal' },
    why: '兼容端点直连 gemini-helium 基线会出现 finish=length 正文 0 字预算饿死；显式 reasoning_effort:minimal 后两遍均 2.1–2.2s 稳定出文 287–289 字、零饿死',
  },

  // ── 打不到（带日期的欠条，不是免责声明）────────────────────────────────
  {
    host: 'api.anthropic.com', model: 'claude-haiku-4-5-20251001', date: '2026-08-21',
    baseline: { ms: 4721, thinkTokens: 0, outChars: 271, finish: 'end_turn' },
    tried: [
      { params: { thinking: { type: 'disabled' } }, ms: 3398, thinkTokens: 0, outChars: 279,
        note: '被接受（200），但基线本来就不思考，所以什么也没省' },
      { params: { thinking: { type: 'enabled', budget_tokens: 1024 } }, ms: 6291,
        thinkTokens: 697, outChars: 275,
        note: '**对照组**：显式打开后跑出 697 字思考。它证明上面那个「0」是真实观测，'
          + '而不是我们的解析没找到 —— 没有这一条，「不思考」与「没测到」无法区分' },
    ],
    verdict: 'rejected',
    why: 'extended thinking 是 opt-in，默认就是关的（三个档位实测均为 0）。没有可关的东西；'
      + '显式发 disabled 只是多一个字段，不省任何东西',
  },
  {
    host: 'api.anthropic.com', model: 'claude-sonnet-4-5-20250929', date: '2026-08-21',
    baseline: { ms: 6379, thinkTokens: 0, outChars: 291, finish: 'end_turn' },
    tried: [
      { params: { thinking: { type: 'disabled' } }, ms: 6572, thinkTokens: 0, outChars: 288 },
      { params: { thinking: { type: 'enabled', budget_tokens: 1024 } }, ms: 11567,
        thinkTokens: 680, outChars: 285, note: '同上的对照组' },
    ],
    verdict: 'rejected', why: '同 haiku：默认不思考',
  },
  {
    host: 'api.anthropic.com', model: 'claude-opus-4-5-20251101', date: '2026-08-21',
    baseline: { ms: 6996, thinkTokens: 0, outChars: 278, finish: 'end_turn' },
    tried: [{ params: { thinking: { type: 'disabled' } }, ms: 6166, thinkTokens: 0, outChars: 270 }],
    verdict: 'rejected', why: '同 haiku：默认不思考。三个档位（haiku/sonnet/opus）一致',
  },
  {
    host: 'api.minimax.io', model: 'MiniMax-M2', date: '2026-08-21',
    baseline: { ms: 4777, thinkTokens: 1082, outChars: 165, finish: 'end_turn',
      note: 'messages 形状（/anthropic/v1/messages），两遍：944/1220 字思考、4104/5449ms' },
    tried: [
      { params: { thinking: { type: 'disabled' } }, ms: 6417, thinkTokens: 1252, outChars: 175,
        note: '两遍：1981/522 字 —— 与基线的 944–1220 完全重叠，**证明不了有效果**' },
      { params: { thinking: { type: 'enabled', budget_tokens: 1024 } }, ms: 3596,
        thinkTokens: 529, outChars: 184, note: '对照组：确认思考字段确实读得到' },
    ],
    verdict: 'rejected',
    why: '区间重叠，分不出。⚠️ 但这一轮挖出两个**产品 bug**（都已修 + 加回归）：'
      + '① OpenAI 兼容口上该模型把思考写进正文（<think>…</think>），261 字符输入换回 '
      + '693 字符 —— 不剥就会把一段英文思考独白当译文渲染，而 isTranslated 只看非空，'
      + '没有任何一方会报错；② messages 形状上 thinking 是 content 的第 0 块，而 '
      + 'extractMessages 原来只取 content[0].text ⇒ 一律取到空串 ⇒ 用户看到「翻译失败」，'
      + '而响应里明明有译文。'
      + ' 另注：真正能用的 host 是 api.minimax.io（用户给出），不是表里原先写的 '
      + 'api.minimax.chat / api.minimaxi.com —— 后两者本轮 key 被拒，未能打通。',
  },
  {
    // 用户在火山控制台开通模型后重测 —— 结论是本表最极端的一条。
    host: 'ark.cn-beijing.volces.com', model: 'doubao-seed-2-1-turbo-260628', date: '2026-08-21',
    baseline: { ms: 120003, thinkTokens: null, outChars: 0, finish: null,
      note: '**120 秒超时**（883 字正文）。同一模型翻一句 25 字符的短句也要 42.8 秒 / '
        + '思考 2033 tok —— 基线本身不可用于翻译' },
    tried: [
      { params: { thinking: { type: 'disabled' } }, ms: 4893, thinkTokens: 0, outChars: 291 },
      { params: { reasoning_effort: 'minimal' }, ms: 4750, thinkTokens: 0, outChars: 278,
        note: '同样有效。两者择一，选 thinking 是为了与同为国内厂商的另外几行一致' },
      { params: { reasoning_effort: 'low' }, ms: 30201, thinkTokens: 1365, outChars: 282,
        note: '有效但远不如上面两个' },
      { params: { reasoning: { effort: 'low' } }, ms: 88882, thinkTokens: 5246, outChars: 295,
        note: '⚠️ 更糟：思考 5246 tok' },
      { params: { reasoning: { enabled: false } }, ms: 111470, thinkTokens: 6145, outChars: 288,
        note: '⚠️ 名字写着「关闭」，实测思考 6145 tok、近两分钟 —— 第三家出现这种反向行为' },
      { params: { enable_thinking: false }, ms: 120000, thinkTokens: null, outChars: 0,
        note: '⚠️ 直接 120 秒超时' },
    ],
    verdict: 'adopted', adopted: { thinking: { type: 'disabled' } },
    why: '基线 120 秒超时而候选 4.9 秒成功 —— 不加参数这个模型没法用于翻译。'
      + ' ⚠️ 这一轮同时暴露了工具的一个判断错误并据此修掉：它按「基线一次都没成功」'
      + '建议了 unreachable，而五个候选明明成功了。基线失败不等于端点打不通 —— '
      + '候选成功时那是「基线本身不可用」，是 adopted 的**最强**证据，不是欠条。',
  },
  {
    host: 'ark.cn-beijing.volces.com', model: 'doubao-seed-translation-250915', date: '2026-08-21',
    verdict: 'unreachable',
    why: '翻译专用模型（与 qwen-mt 同类），账号里未开通：「Your account … has not '
      + 'activated the model」。**用户 2026-08-21 明确决定暂不开通**，所以这不是一张'
      + '待办欠条，而是一个已作出的选择 —— 记在这里是为了下一个人不要再去追它。'
      + '（若将来开通：通用模型上那个 120 秒基线说明这一档很可能便宜且快得多，'
      + '而它也可能像 qwen-mt 一样有自己的请求契约，需要单独做形状。）',
  },
  {
    host: 'ark.cn-beijing.volces.com', model: '(历史记录：三次问错问题)', date: '2026-08-20',
    verdict: 'unreachable',
    why: '真因是**账号未开通模型**，不是 key 或 id 有问题：'
      + '「Your account … has not activated the model doubao-seed-translation-250915」。'
      + ' 排查路径值得记下来，因为我前两次都问错了问题：'
      + '① 一开始凭印象猜 id（doubao-seed-1.6 / doubao-pro-32k），全是 404 —— 而豆包的'
      + 'id 用**连字符不用点**，且要带日期后缀；'
      + '② 直到去打 GET /api/v3/models 才拿到真实目录（130 个，未下线 61 个）——'
      + '**同样的教训 kimi 那次已经教过一遍：先问 API 它有什么，别猜**；'
      + '③ 用目录里的 name（doubao-seed-2-1-turbo）仍 404，要用 id（…-260628）才换来'
      + '那句「has not activated」。⚠️ /models 列的是目录（能看见），不等于已开通（能调用）。'
      + ' 待用户在控制台开通后重测；建议优先 doubao-seed-translation-250915（翻译专用模型，'
      + '与 qwen-mt 同类）与 doubao-seed-2-1-turbo-260628（通用快档，做基线对照）。',
  },
  {
    // 用户问：国际版搞定了，还需要国内版 key 吗？不需要 —— 这正是继承策略的第一个
    // 真实用例。两个域共享同一个 model-params 行，所以 .ai 一旦测出结论，.cn 可以
    // 直接记成 inferred。但**今天还不能**：.ai 那边账号被停用，压根没有结论可继承。
    // 继承策略的第二个真实用例，也是用户那个问题的答案：**国内 key 不需要**。
    // 两个域共享同一个 model-params 行（同厂不同域），.ai 已实测出结论，直接继承。
    host: 'api.moonshot.cn', model: 'moonshot-v1-8k', date: '2026-08-21',
    verdict: 'inferred', from: 'api.moonshot.ai',
    adopted: { thinking: { type: 'disabled' } },
    why: '同厂不同域，与 api.moonshot.ai 共享 model-params 行。源端实测：基线两次里饿死'
      + '一次，thinking:disabled 后思考 1999→1 tok、快约 8 倍。本域按同结论处理，'
      + '直到拿到 .cn 的 key 实测。'
      + ' ⚠️ 另有一个**未决**的问题：国际站的 moonshot-v1-8k 已下架，本域的 defaultModel '
      + '仍是它 —— 那个值没有 key 可验，改与不改都是猜，所以保持原样并记在这里。',
  },
  {
    // 账号停用 → 用户充值恢复后重测。第三家有饿死病的厂商。2026-12-16 复测又抓出温度约束漂移。
    host: 'api.moonshot.ai', model: 'kimi-k2.6', date: '2026-12-16',
    baseline: { ms: 27275, thinkTokens: 1999, outChars: 137, finish: 'length',
      note: '2026-08-21 两遍：30287ms/1999tok/**正文 0 字**（finish=length，饿死）与 24263ms/1428tok/274 字；'
        + '2026-12-16 复核（省 temperature、不发 thinking）：33605ms/1407tok/276 字，基线依然重度思考' },
    tried: [
      { params: { thinking: { type: 'disabled' } }, ms: 3348, thinkTokens: 1, outChars: 272,
        note: '2026-08-21 两遍：3432/3263ms、思考 1 tok、正文 277/266 字；2026-12-16 省 temperature 复核两遍：5184/4963ms、思考 1 tok、正文 276/267 字，且 P_PAGE/P_CORRECT/P_SEG 三契约 4/4 通过' },
      { params: { temperature: 0.3, thinking: { type: 'disabled' } }, ms: 353, thinkTokens: null, outChars: 0,
        note: '2026-12-16（BEL-386）HTTP 400 —— "invalid temperature: only 0.6 is allowed for this model"（同域 kimi-k3 亦报同一 400）⇒ model-params 新增 kimi-fixed-temp 行设 temperature:false' },
      { params: { reasoning_effort: 'minimal' }, ms: 31529, thinkTokens: 1882, outChars: 135,
        note: '救不了：两遍里也饿死一次（1999tok/0 字）' },
      { params: { reasoning_effort: 'low' }, ms: 21812, thinkTokens: 1333, outChars: 141,
        note: '同样饿死一次' },
      { params: { reasoning: { enabled: false } }, ms: 25606, thinkTokens: 1594, outChars: 140,
        note: '⚠️ 名字写着「关闭」，实际让思考**变多**，并饿死一次' },
      { params: { enable_thinking: false }, ms: 30813, thinkTokens: 1797, outChars: 263,
        note: '⚠️ 同上，思考变多' },
    ],
    verdict: 'adopted', adopted: { thinking: { type: 'disabled' } },
    why: '基线会饿死/33.6s 思考 1407 tok，只有 thinking:disabled 有效（快 6.6–8 倍）。2026-12-16（BEL-386）现网复测发现服务端新增固定温度约束：发默认 temperature:0.3 直接 HTTP 400（"invalid temperature: only 0.6 is allowed for this model"，kimi-k3 同报）；在 kimi-fixed-temp 设 temperature:false 省去温度后，kimi-k2.6（5.0s / 思考 1 tok，三契约 4/4 通过）与 kimi-k3（1.9s / 思考 0）均恢复 HTTP 200。',
  },
  {
    // ⚠️ 顺带查出的**更严重**的问题，与参数无关：注册表原本给 kimi 的 defaultModel 是
    // moonshot-v1-8k，而它在国际站已经 404（Not found the model … or Permission denied）。
    // 也就是说任何人选了 Kimi、不手填模型，第一次翻译就报错 —— 引擎开箱即不可用。
    // 已改为按 flavor 分开：global → kimi-k2.6（实测可用），china 保持原值（无 key 可验）。
    host: 'api.moonshot.ai', model: 'moonshot-v1-8k', date: '2026-08-21',
    verdict: 'unreachable',
    why: '404 Not found the model moonshot-v1-8k or Permission denied —— 该型号已从国际站'
      + '下架。这一行记的不是参数结论，是「注册表默认模型失效」这个事实本身。',
  },
  {
    // 欠条 → 推测值：与 dashscope.aliyuncs.com 共享同一个 model-params 行（同厂不同域），
    // 源端两个模型都实测过「默认不思考、没有可关的东西」。拿到该域 key 之后应回头实测，
    // `npm run perf:status` 会一直把它列在「推测值」一节里提醒。
    host: 'dashscope-intl.aliyuncs.com', model: 'qwen-plus', date: '2026-08-21',
    verdict: 'inferred', from: 'dashscope.aliyuncs.com',
    why: '同一套 compatible-mode 接口，与源 host 共享 model-params 行。源端实测 rejected'
      + '（qwen-plus 与 qwen3-max 基线思考均为 0，加 enable_thinking:false 无变化），'
      + '本域按同结论处理 —— 即 reasoning 一列留空 —— 直到拿到该域的 key 实测',
  },

  // The Supabase Tokyo `bt-relay` row moved to the private hosted repo's own perf
  // ledger (BEL-172): it measured a service that no longer lives in this repository.
  //
  // The CN SCF relay row stays on this release branch: BEL-188 pins the live relay
  // URL in backend.config.js, and `providers/grant` still routes the china flavor
  // through it — so it is a live host, not a corpse row.
  {
    // 中国版免费额度的中继（腾讯云 Web 函数，ap-beijing）。2026-10-01 上线当天量过：
    // 从北京那台机器上 /spec 五次 0.07–0.16 s、/claim 0.28 s、窄口一跳 0.085 s。
    // **2026-11-16（BEL-279）**：迁到新 trigger 的默认域名（发布版本 v3，/spec 200）；
    // 旧 trigger 保留给旧客户端。100 ms 基线是旧函数上的控制面数字，模型与转发代码
    // 没变，暂沿用，待境内复测。
    // verdict=reachable 的意思就是这一行：**打通了、量了耗时，参数层一次都没扫过**。
    // 真正发出去的模型是 qwen-plus，参数结论在 dashscope 那一行，不在这里重复。
    host: '1320551096-7zvs1q2ggu.ap-beijing.tencentscf.com', model: 'qwen-plus', date: '2026-10-01',
    baseline: { ms: 100, thinkTokens: null, outChars: 0, finish: 'stop' },
    tried: [
      { params: {}, ms: 100, thinkTokens: null, outChars: 0,
        note: '只量了控制面（/spec、/claim、账本一跳），没有发过翻译请求 —— 那是 dashscope 那一行的事' },
    ],
    verdict: 'reachable',
    why: '中国版额度的境内中继；额度翻转（grant.china.ready）依赖它。延迟从境内量（判据 <1 s）。'
      + '2026-11-16 迁到新 trigger（本行 host），控制面 100 ms 基线沿用旧函数，'
      + '**参数层面一次都没扫过** —— 它转发的是 qwen-plus，参数结论在 dashscope 那一行',
  },

  // 免费额度那一档的转写模型选型（2026-09-09）。用户被 OpenRouter 提醒「不能用
  // openai / anthropic / google 三家的模型」，所以去找了一个非那三家的替代。
  // **结论是没有可用的替代**，记在这里免得下一个人再试一遍。
  {
    host: 'openrouter.ai', model: 'deepgram/nova-3', date: '2026-09-09',
    baseline: { ms: null, thinkTokens: null, outChars: 56, finish: 'stop' },
    verdict: 'rejected',
    why: '走 /audio/transcriptions。英文很好（3.6s 音频 $0.00026，约 $0.26/小时，比 whisper 便宜）且 verbose_json 带 segments。**但非英语上不可用**，三种参数各坏一种：不带 language ⇒ 中文回 **HTTP 200 而 text 为空**（静默失败，最坏的一种）；`language=zh` ⇒ 正确；`language=multi` ⇒ 中文变成乱码「你好、我情めいじゃ、甚tien tien chi hen buzón」，中英混说的音频里**整段中文被丢掉**只留英文；`detect_language=true` ⇒ 仍然空。而字幕那条路（asr-source.js:359）**故意不发 language** —— 媒体的语言无从得知，那是设计裁定不是疏漏。所以钉它等于让所有非英语媒体静默无字幕。同一段音频 openai/whisper-1 不带任何参数就把中英三段全部转对。⇒ 免费额度的转写档保持 openai/gpt-4o-mini-transcribe。',
  },
];
