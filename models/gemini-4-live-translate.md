# Gemini 4 Live Translate

**来源**：https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-4-live-gemini-4-live-translate/ —— Google Gemini Live API `v1beta` 实时语音翻译模型 `gemini-4-live-translate`（2026-12-02 发布；2026-12-03 开立 [BEL-340](https://linear.app/belliedmonkey/issue/BEL-340/gemini-4-live-translate-上线前研究评测非上线令) 评测，2026-12-12 归档最终裁定）
**任务**：端到端实时语音翻译（Speech-to-Speech / Speech-to-Text 实时同传）
**许可**：**专有**（Google 托管 API，无开放权重，不可自托管）；中国大陆不可达
**形态**：Gemini Live API `v1beta` 双向流式会话（音频进、译文音频/文本出）。2026-12-03 官网标价取证：音频输入 **$3.50 / 百万 token**，输出 **$21.00 / 百万 token**
**跑在哪**：**Google 云端**（用户自带付费 Gemini Key 或经自有中继；免费路径无法依赖本机或免登录直连）
**服务的面**：对话 · 实时听译（候选替代现行「端侧 ASR + 文本翻译 + 离线 TTS」级联通道）
**实测**：**我们已于 2026-12-03 / 2026-12-08 完成受控研究评测与头对头对照（[BEL-340](https://linear.app/belliedmonkey/issue/BEL-340/gemini-4-live-translate-上线前研究评测非上线令)）**，合计两阶段 list 费用约 $4.93（研究评测 94 场 $3.11 + 头对头对照 $1.81，均使用独立研究付费帽，未动产品额度）。**全部结果保留 `qualityPass=false`、`semanticHumanReview=0`（无语义人审，自动分仅作分诊，非产品运行时 E2E）**：
- **拍 1（学术 ACL `en→zh` 头对头）**：研究侧级联 Core A+B（`n=71`）**chrF2 34.04 / BLEU 52.45**，高于已冻结 Gemini（`n=72`）**chrF2 31.67 / BLEU 48.91**；已知专名与数字规则同样略偏级联。
- **拍 2（FLEURS 朗读 `zh→en`，`n=60` 头对头）**：级联 **chrF2 54.85 / BLEU 25.22** 明显高于 Gemini **chrF2 47.05 / BLEU 20.14**；句级 chrF 级联赢 **43 vs 17**，人工抽看发现 Gemini 存在截断与明显错译。
- **时延口径（严禁混比）**：Core A `en→zh`（`n=12`）上 Gemini 音频首包 `startOffset` p50 `1.344s`（p90 `1.388s`），同期研究脚本级联首条译文 p50 `31.909s`（该级联脚本用替代云 ASR，**不是现行产品时延**；现行 iPhone 非诊断级联 `lat.pass` p50 约为 `2.6s`）。
- **未覆盖缺口与 2026-12-18 补测（[BEL-421](https://linear.app/belliedmonkey/issue/BEL-421)）**：已 100% 复用 BEL-340 154 场零重复跑短 EN/ZH，补测 40 条缺口短句（日/韩/泰、代码混说、香港真人粤语、SNR 5dB、对抗问句、台湾繁中）与 **`b5-long-zh-10m`（10.19 分钟 `zh→en` 长会话）**，含 36 条隔离只读 AI 盲审（`semanticHumanReview=0`、`qualityPass=false`）。结果进一步坐实 `rejected`：短句缺口双盲仅 **50.0%（20/40）**，同题落后 `gemini-live-1` **−35.0 pp（85.0%）**；隔离盲审短句 24 题 **11/24（45.8%，3.25/5）**；香港真人粤语仅 **1/10（10%）**（误判越/泰语且 `yue→zh` 2/5 静默空输出）；10m `zh→en` 长流虽严格线性 `$2.205/hr`、`2nd/1st=0.992` 零断连，但抽样双盲仅 **2/8**（仅真句中首译 `1,798ms` 与 `zh-TW` 4/4 为亮点）。
**结论**：**`rejected`**（2026-12-12 用户裁定；2026-12-18 `BEL-421` 补测后维持 `rejected`）—— **不将实时听译替换为 `Gemini 4 Live Translate`**。现行实时听译继续沿用「端侧 ASR + 文本翻译级联」路线。理由四条并立：① 两个方向自动分均落后现行级联，且 `zh→en` 实测可见截断与错译（补测 40 题仍仅 50%、粤语 10%、10m 仅 2/8）；② 高输出单价（`$21/1M` / `$2.205/hr`）与产品 `$0.20` 免费额度及普惠原则冲突；③ 国区不可达，会导致国际版与中国版实时听译链路撕裂；④ 无端侧等价物且缺少产品 E2E 与人审支撑。后续仅当端到端实时翻译在质量、成本与长对话稳定性上全面超越级联且满足本地优先约束时，才另开新单重评。
**治理**：实时听译核心链路切换属于重大领域设计变更（`docs/domain-design.md` §2.4 / §7），且涉及 `AGENTS.md` 规则 2（免费路径不依赖我方服务端）、规则 4（服务端推理仅可作付费可选并单独披露）、规则 8（成本封顶）与规则 11（无本地等价物不得单推服务端模型）。本条以 `rejected` 永久留档，防止半年后重复立项踩同一批坑。
