# Apple TranslationSession（.lowLatency 端侧系统翻译）

**来源**：Apple `Translation.framework` (`TranslationSession` `.lowLatency` / `.highFidelity`) —— macOS / iOS 系统内置端侧翻译框架（2026-10-25～10-26 经 [BEL-31](https://linear.app/belliedmonkey/issue/BEL-31/系统译试验臂-translationsessionlowlatency-副臂研究) 在 Mac 与真机 iPhone 14 Pro 完成同集对照研究）
**任务**：文本翻译（听译与实时字幕低延迟副臂候选）
**许可**：Apple 平台系统内置 API（专有系统框架，仅限 Apple 生态，无需额外包体分发，中国大陆与国际均可用）
**形态**：Swift 原生 `TranslationSession`；`.lowLatency` 面向即时响应，`.highFidelity` 依赖支持 Apple Intelligence 的机型
**跑在哪**：设备本机（iPhone / iPad / Mac 离线运行，`$0` 推理成本）
**服务的面**：实时听译与实时字幕翻译阶段候选副臂（对照现行免费额度 `qwen3.7-plus` T:/X: 路径）
**实测**：**我们已于 2026-10-25～10-26 在 macOS 与真机 iPhone 14 Pro 完成 `zh↔en` 100/100 同集对照（[BEL-31](https://linear.app/belliedmonkey/issue/BEL-31/系统译试验臂-translationsessionlowlatency-副臂研究)）**，保留 `qualityPass=false`、`semanticHumanReview=0`（研究代理分，非端到端验收）：
- **Mac `zh→en`（`n=100`）**：`TranslationSession.lowLatency` COMET **86.77** vs `qwen3.7-plus` **87.91**（`Δ = −1.14`）
- **Mac `en→zh`（`n=100`）**：`TranslationSession.lowLatency` COMET **85.32** vs `qwen3.7-plus` **89.62**（`Δ = −4.30`）
- **iOS 真机（iPhone 14 Pro）**：复现双端一致方向（`Δ = −1.14 / −4.30`）；且系统框架无法承担听译主链所需的「ASR 同音/错切顺带纠偏（`T:/X:`）」与自定义术语提示词。
- **`.highFidelity` 限制**：强绑定 Apple Intelligence 机型，无法覆盖无 AI 芯片存量设备。
**结论**：**`rejected`**（2026-10-26 产品/研究裁定不接线）—— **不将 `TranslationSession.lowLatency` 接为听译/字幕副臂**。理由三条：① `en→zh` 方向 COMET 落后 4.30 分差距明显；② 无法做上游语音转写纠偏与上下文断句，会直接放大实时听译的 ASR 错词；③ 仍保留 iOS 系统「选中翻译」入口（`TranslationUIProvider`）由用户自选 LLM 引擎承接。
**治理**：听译翻译路由变更属 `docs/domain-design.md` §2.4 架构边界。本条以 `rejected` 留档，后续仅当 `.highFidelity` 放开机型或纯离线应急兜底立项时另开单复测。
