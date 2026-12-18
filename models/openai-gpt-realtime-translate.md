# OpenAI GPT Realtime Translate (`gpt-realtime-translate`)

**来源**：https://developers.openai.com/api/docs/guides/realtime-translation · https://platform.openai.com/docs/pricing —— OpenAI 专用平价实时语音翻译端点 `gpt-realtime-translate`（2026-05 GA；2026-12-18 完成 [BEL-422](https://linear.app/belliedmonkey/issue/BEL-422) 同场实测）
**任务**：端到端云端实时语音到语音/文本同声传译（Dedicated S2S）
**许可**：**专有**（OpenAI 托管 API，默认不训模、保留 30 天滥用监测日志）；中国大陆不可直连
**形态**：专用 WebSocket 端点 `wss://api.openai.com/v1/realtime/translations?model=gpt-realtime-translate`（音频事件为 `session.input_audio_buffer.append`，24 kHz PCM16）。官方平价 **`$0.034 / 分钟`（`$2.04 / 小时`）**，仅支持 13 门官方输出语种（协议 schema 仅接受 58 个 2 字母 ISO-639-1 码，不支持 `zh-TW` 等 BCP-47 子标签）。
**跑在哪**：**OpenAI 云端**（用户自带 OpenAI Direct 付费 Key；音频持续离机）
**服务的面**：实时听译（候选评估专用平价云端同传模型）
**实测**：**2026-12-18 统一共享语料同场实测（`BEL-422`，本模型分摊实耗 `$1.2718`，整单 `$2.3080 <= $3.00`，`$0.00` 免费额度，`semanticHumanReview=0`，`qualityPass=false`，含 36 条隔离只读 AI 盲审）**：
- **优势项**：具备真正的句中同步流式同传（`firstTranslatedMs` p50 `2,332ms`，话音结束尾延 `+1,440ms`）；2×10 分钟长流（EN & ZH）**100% 存活、延迟零漂移、严格平价 `$2.04/hr`**，抽样双盲 `66.7%`；对抗提示词注入 `0/6` 真聊天漂移；60s 静音探针静音段 **0 幻觉**。
- **五大硬伤实锤**：
  1. **整体翻译质量在全部 6 路参测模型中垫底**：Core 60 双盲全通仅 **30.0%（18/60，7 维均分 74.7%）**，同题 26 条 **30.8%** 落后同厂 `gpt-realtime-2.1-mini` S2T（53.8%）与 S2S（42.3%）；隔离 AI 盲审短句 32 题仅 **9/32（28.1%，均分 2.63/5）**。
  2. **严重静默丢包与代码混说/强噪崩盘**：Core 60 出现 **3 条静默空输出**（含 `b3-en-1661-road_car-snr10` 源转写全对却吐 0 译文），代码混说 B2 双盲 **0.0%（0/10）**，强噪 B3 **12.5%（1/8）**，双语交替轮次 `b4-turn-en-zh-vol58` 静默丢弃全部英文轮次。
  3. **`556 ms` 首音假象**：连上后 `556 ms` p50 即开始持续推送全零静音 PCM 包，加 `-45 dBFS` 真有声门控后真实发声 TTFA 为 **`3,044 ms`（p90 `4,956 ms`）**；静音期持续发 67 个静音包证实墙钟照扣费。
  4. **语种硬限**：`zh-TW` 被 API `invalid_request_error` **硬拒**，降级 `zh` 后 100% 简体大陆词；泰语 `th` 虽被协议放行但严重幻觉漏译；香港真人粤语仅 **1/10（10%）**（`yue-hk-02` 误判越南语吐幻觉 `"I'd love to go to a sect"`）。
  5. **成本与合规**：`$2.04/hr` 是大肚猴现行端侧级联的 **36×**，且音频离机、国区不可达。
**结论**：**`rejected`**（2026-12-18 用户裁定）—— **明确不采用 `gpt-realtime-translate`**，性价比与质量均被端侧级联及同厂 `gpt-realtime-2.1-mini` S2T 全面压制。
**治理**：涉及 `docs/domain-design.md` §2.4 / §7 及 `AGENTS.md` 规则 2/4/8/10/11；以 `rejected` 永久留档。
