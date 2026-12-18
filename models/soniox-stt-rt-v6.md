# Soniox Real-Time (`stt-rt-v6`)

**来源**：https://soniox.com/docs/stt/models · https://soniox.com/pricing —— Soniox Real-Time WebSocket API `stt-rt-v6`（2026-11-03 发布；2026-12-18 完成 [BEL-418](https://linear.app/belliedmonkey/issue/BEL-418) 统一同场实测）
**任务**：云端流式实时语音转写（STT）与单/双向实时文本同传（S2T，`one_way` / `two_way`）
**许可**：**专有**（Soniox 托管云端 API，内存瞬态零留存、绝不训模、SOC2/ISO27001）；中国大陆不可直连（有美国/日本/欧洲/印度节点）
**形态**：WebSocket 双向流式连接（`wss://stt-rt.soniox.com/transcribe-websocket`，16 kHz PCM16 输入、单调不可变 `is_final` token 输出）。官方标价：纯 STT **`$0.12 / 连接小时`**、STT+翻译 **`$0.18 / 连接小时`**（按连接墙钟时长计费，无免费试用额度，仅输出文字无原生 S2S 语音）
**跑在哪**：**Soniox 云端**（仅可作国际版用户自带付费 Key 的可选路径；音频离机）
**服务的面**：实时字幕 / 实时听译（候选国际版高阶 BYOK 抗噪流式 STT 底座，后接现有高质文本 LLM 与本机 `AVSpeech`）
**实测**：**2026-12-18 统一共享语料同场实测（`BEL-418`，实际花费 `$0.2321 / $1.00` BYOK，`$0.00` 免费额度，`semanticHumanReview=0`，`qualityPass=false`，含 36 条隔离只读 AI 盲审校准一致率 89.0% / `κ=0.779`）**：
- **Arm A1（M3 68 项纯 STT，`$0.12/hr`）**：总体微平均错误率 **6.75%**（EN WER **2.46%**、ZH CER **2.08%**、8 语种自动 LID **24/24 = 100%**、SNR 20→10→5 dB 仅 **2.80% → 3.74% → 5.14%**、`-32 dBFS` 拾音正常、B2 混说 MER **16.67%**）；10 分钟 EN/ZH 单会话 **0 断线零漂移**（EN WER 2.87%、ZH CER 9.32%），临时字幕回改率仅 `0.000–0.006`（几乎零闪烁）。
- **Arm C1/C2（Core 60 `one_way` & 双向 `two_way`，`$0.18/hr`）**：延迟四时钟 p50：`firstSourceMs 2,114ms`（起音后 `1,098ms`）、`firstTranslatedMs 4,834ms`、`streamLaalMs 2,183ms`（ASR 终态→译文增量仅 **48ms**）、`finalizedTranslationMs 703ms`。Core 60 双盲全通 **51.7%（31/60）**，剔除粤语 Core 50 为 **62.0%（31/50）**；隔离 AI 盲审短句 32 题 **15/32（46.9%，3.31/5）**；对抗防聊天漂移 **`0/6 (0%)`**；`en↔zh` 双向交替对话 `100%` 全通。
- **三大实锤硬伤**：① **香港粤语完全不可用（0/10）**（无 `yue` 码、`yue-hk-02` 误判越南语吐拉丁乱码、`yue→zh` 5/5 触发 `translation_status:"none"` 零译文）；② **`zh-TW` 接口 400 硬拒**，回退 `zh` 后 100% 简体大陆词泄漏；③ **静默计费与 20s 超时**：不发 keepalive 静默 `21.4s` 必断 `408`，每 5s 发 `keepalive` 可 536ms 恢复但按连接墙钟 **100% 持续计费**；④ 15.3 分钟单会话虽 **0 断线零漂移**（WER `4.13/3.93/4.14%`），但自带无前瞻流式 NMT 2 分钟整段抽样 **0/3**（易放大多义词硬伤）。
**结论**：**`parked`**（2026-12-18 用户裁定）—— **不替代端侧免费默认路径，也不直接采用其自带流式 NMT**；仅保留「**Soniox `stt-rt-v6` 纯 STT（`$0.12/hr`）+ 现有高质 BYOK LLM + 客户端 VAD 静音 >15s 自动断连 + 本机 AVSpeech（`$0`）**」作为未来国际版高阶 BYOK 强噪/多语混说加速观察池（明确不覆盖香港粤语）。
**治理**：接入任何云端流式 STT 须先通过人工领域设计评审修订 `docs/domain-design.md` §2.4 / §7（解除 `build/stt.config.js` 禁止云流式门禁），在两站隐私页对 `audioLeavesDevice: true` 单独披露，并严守 `AGENTS.md` 规则 2/4/10/11（免费端侧默认路径永不降级、中国版不引入境外不可达引擎）。
