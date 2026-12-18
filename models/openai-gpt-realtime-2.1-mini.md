# OpenAI GPT Realtime 2.1 Mini (`gpt-realtime-2.1-mini`)

**来源**：https://developers.openai.com/api/docs/guides/realtime · https://platform.openai.com/docs/pricing —— OpenAI GA 通用轻量实时语音模型 `gpt-realtime-2.1-mini`（2026-07 GA，128k 上下文；2026-12-18 完成 [BEL-422](https://linear.app/belliedmonkey/issue/BEL-422) S2T 与 S2S 双形态同场实测）
**任务**：云端实时语音到文本字幕（S2T，`output_modalities: ["text"]`）与语音到语音同传（S2S，`output_modalities: ["audio"]`）
**许可**：**专有**（OpenAI 托管 API，默认不训模、保留 30 天滥用监测日志）；中国大陆不可直连
**形态**：GA WebSocket `/v1/realtime?model=gpt-realtime-2.1-mini`（24 kHz PCM16）。标价：音频入 `$10/1M`（缓存 `$0.30/1M`）、音频出 `$20/1M`、文本入 `$0.60/1M`（缓存 `$0.06/1M`）、文本出 `$2.40/1M`；支持 GA `truncation.retention_ratio` 与 `turn_detection.interrupt_response: false`。
**跑在哪**：**OpenAI 云端**（仅可作国际版用户自带 OpenAI Direct 付费 Key 的可选路径；音频离机）
**服务的面**：实时字幕（S2T 主观察形态） / 实时听译（S2S 副观察形态）
**实测**：**2026-12-18 统一共享语料同场实测（`BEL-422`，整单实耗 `$2.3080 <= $3.00`，`$0.00` 免费额度，`semanticHumanReview=0`，`qualityPass=false`，含 36 条隔离只读 AI 盲审）**：
- **S2T 纯文本（`output_modalities: ["text"]`，云端黑马优胜）**：
  - Core 60 双盲全通 **63.3%（38/60，7 维均分 87.5%）**，去粤语 Core 50 达 **72.0%（36/50）**；隔离 AI 盲审短句 32 题 **21/32（65.6%，3.84/5）**；实体 OK **96.7%**；对抗防聊天漂移 **`0/6 (0%)`**；**台湾繁中 `zh-TW` 词表命中 14/14（100%，0 大陆词泄漏）**；`-32 dBFS` VAD 一次捕获；VAD 后 TTFT **`403 ms`**。
  - **10m 长流存活与 Prefix Cache 实证**：禁用逐轮 `item.delete` + `interrupt_response: false` 后，2×10m 长流 **100% 存活、Prefix Cache 命中 95.6–95.8%**、彻底规避 `gemini-live-1` 式打断腰斩，抽样双盲 EN **83.3%** / ZH **50.0%**，短句 **`$0.449/hr`**、10m 实测 **`$0.725–$0.797/hr`**（含源转写 `$0.848–$0.929/hr`）。
  - **实测抓出两处工程暗坑**：① `token_limits.post_instructions: 3000` 在 10 分钟（68 轮）内 **`truncationEvents = 0`** 未触发——因 `inText` 仅涨到 2,901 而 `inAudio` 已累至 4,710，缓存音频逐轮叠加把 10m 单价抬高近倍（须压低至 `600–1000` 或每 2–3 分钟静音无上下文热重连）；② 隔离盲审在 10m 英文停顿处抓出 2 处静音幻觉（`「嘘——保持安静」`、`「音频输入」`）；③ 香港真人粤语偏弱（20%），且依赖 `server_vad` 停顿出字（非句中同传）。
- **S2S 语音输出（`output_modalities: ["audio"]`）**：同题 26 条双盲仅 **42.3%（11/26）**（隔离盲审 21 题 **33.3%**），明显落后于自家 S2T（53.8%），10m 单价 **`$2.132/hr`**（不推荐 S2S 形态）。
**结论**：**`parked`**（2026-12-18 用户裁定）—— **不替代端侧免费默认路径（成本仍高 8–14× 且国区不可达），明确不用其 S2S 形态**；仅将 **`gpt-realtime-2.1-mini` 纯文本 S2T（配合低截断阈值/静音热重连）** 保留为未来国际版高阶 BYOK 单组件实时字幕观察备选。
**治理**：任何云端实时音频直传须先通过人工领域设计评审修订 `docs/domain-design.md` §2.4 / §7，并在隐私页单独披露 `audioLeavesDevice: true` 与 30 天滥用监测日志；严守 `AGENTS.md` 规则 2/4/10/11。
