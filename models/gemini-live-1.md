# Gemini Live 1 (`gemini-live-1`)

**来源**：https://aistudio.google.com/docs/live-api · https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-live-duplex-1/ —— Google Gemini Live API GA 模型 `models/gemini-live-1`（2026-12-16 发布；2026-12-18 完成 [BEL-421](https://linear.app/belliedmonkey/issue/BEL-421) 同场实测；同期同族 `gemini-live-duplex-1` 因 `$5.40/hr` 墙钟静音照扣与英语导向零费用直接排除）
**任务**：端到端云端多模态实时语音对话 / 语音同传（S2S）
**许可**：**专有**（Google 托管 API，Paid 档不训模，无开放权重）；中国大陆不可直连
**形态**：Gemini Live API `v1beta BidiGenerateContent` WebSocket 双向流（官方标价音频 `$3/$12` per 1M + 宣称 95% 隐式缓存、`contextWindowCompression` 与 `sessionResumption`）。**实测 `responseModalities: ["TEXT"]` 握手即被 WS `1007` 硬拒**，不支持低价纯文本 S2T 字幕模式；即便 `thinkingLevel: "MINIMAL"` 首轮仍耗 ~754–759 `thoughtsTokenCount`。
**跑在哪**：**Google 云端**（用户自带 Paid Tier Gemini Key；音频持续离机）
**服务的面**：实时听译 / 实时字幕（候选评估是否优于现行「端侧 ASR + BYOK LLM + 端侧 AVSpeech」级联）
**实测**：**2026-12-18 统一共享语料同场实测（`BEL-421`，与 `gemini-4-live-translate` 缺口补测合计实耗 `$3.3806` / 保守 `$3.7744 <= $4.00`，`$0.00` 免费额度，`semanticHumanReview=0`，`qualityPass=false`，含 36 条隔离只读 AI 盲审）**：
- **短句质量断层领先**：Core 60 双盲全通 **81.7%（49/60，7 维均分 93.7%）**，同题 40 条完胜 `gemini-4-live-translate` **+35.0 pp（85.0% vs 50.0%）**；隔离 AI 盲审短句 32 题高达 **29/32（90.6%，均分 4.53/5）**；**香港真人粤语 E1 7/10（70%）为三巨头唯一可用**，SNR 5dB 4/4，对抗漂移 **0/6（6/6 全通）**，实体 OK 96.7%。
- **四项决定性的生产级硬伤实锤**：
  1. **连续语流「插话腰斩（Barge-In Truncation）」彻底崩盘**：作为回合制对话模型，在 10m `zh→en` 与 15.3m `en→zh` 连续播客（~1s 句间停顿）下每逢下句开口即打断并截断前句译文——15m 后半输出字数比跌至 **0.596**，10m/15m 抽样双盲均暴跌至 **0/8**；隔离盲审中全部 7 处缺陷有 **6 处（85.7%）** 被独立定性为 `truncation_barge_in`（含双语交替轮次）。
  2. **隐式缓存神话破灭与真实成本飙升**：实测 10m/15m 隐式缓存命中率仅 **61.6% / 67.3%**（远低于宣称 95%），第 12–14 分钟在 24.8K–27.0K token 处爆发 **4 次 0% 全未命中尖峰**（单句 8s 达 `$0.066–$0.072`），推高真实单价至 **`$3.95/hr`（10m）、`$5.41/hr`（15m）、第 10–15 分钟边际 `$7.48/hr`**（大肚猴端侧级联的 **70–134 倍**）。
  3. **纯文本 S2T 硬拒**：`responseModalities: ["TEXT"]` 建连即报 **WS `1007`**。
  4. **120s 空闲无预警强断**：`probe-idle-170s` 停发音频后在 **`120.36 秒` 零 `GoAway` 强断 WS `1008`**（凭 `sessionResumption` 句柄 `1,436ms` 续接成功）。
**结论**：**`rejected`**（2026-12-18 用户裁定）—— **不引入实时听译或实时字幕链路**。尽管短句与香港粤语质量亮眼，但回合制 barge-in 腰斩连续长语流、`TEXT` 1007 硬拒、长流边际 `$7.48/hr` 失控、120s 无预警强断及中国大陆不可达五重硬伤并立，完全无法承载连续会议/视频听译。
**治理**：同 `models/gemini-4-live-translate.md`，涉及 `docs/domain-design.md` §2.4 / §7 及 `AGENTS.md` 规则 2/4/8/10/11；以 `rejected` 永久留档防止重复立项。
