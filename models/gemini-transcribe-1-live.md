# Gemini Transcribe Live 1（含批式 Gemini Transcribe 1 边界说明）

**来源**：https://deepmind.google/models/evals-methodology/gemini-transcribe-1/ 与 Google 2026-12-11 发布公告 —— `gemini-transcribe-live-1`（流式 STT）与同批发布的 `gemini-transcribe-1`（批式文件 STT），2026-12-11 开立 [BEL-348](https://linear.app/belliedmonkey/issue/BEL-348/研究评测gemini-transcribe-1-与-gemini-transcribe-live-1-语音识别对比仅-research) 评测，2026-12-12 补齐缺口并归档最终裁定
**任务**：ASR · **云端流式识别**（候选评估：是否将实时字幕 ASR 替换为 `Gemini Transcribe Live 1`）
**许可**：**专有**（Google 托管 API，无开放权重，不可自托管）；中国大陆不可达
**形态**：WebSocket 双向流式转写（`gemini-transcribe-live-1`），厂商宣称 Voice Arena 流式榜第 1（WER 6.1%、实体准确率 72.7%，支持最多 1,000 个自定义词；**厂商榜单未经我方作为产品达标复核**）。同批发布的批式 `gemini-transcribe-1` 走 Interactions API（最长 8 小时文件 + 词级时间戳，付费官价约 `$1.25/1M` 音频输入 + `$7.50/1M` 文本输出，约 `$0.19/小时`）
**跑在哪**：**Google 云端**（持续上传音频流，需付费 Gemini API Key 或我方中继；中国大陆不可达）
**服务的面**：实时字幕 ASR（以及作为对比参照的端侧 `Apple SpeechAnalyzer` / `SenseVoice` 与云端 `qwen3-asr-flash`）
**实测**：**我们已于 2026-12-11 / 2026-12-12 完成研究对比评测与缺口补齐（[BEL-348](https://linear.app/belliedmonkey/issue/BEL-348/研究评测gemini-transcribe-1-与-gemini-transcribe-live-1-语音识别对比仅-research)）**，12-12 补测使用独立研究付费键累计约 `$3.01`（账本 `$2.9919` + 两条 1008 失败但已送音的时长估算 `$0.0207`，低于 `$4.50` 停止线；同期在 Mac 上按整文件 offline 跑完 875/875 条 `Apple SpeechAnalyzer` 对照，费用 `$0`）。**全部结果保留 `qualityPass=false`、`semanticHumanReview=0`（组件对比，非产品验收）**：
- **长音频单会话能力不过关**：`Gemini Transcribe Live 1` **单会话无法完成 10 分钟以上音频**；6 场会议音频必须拆成 16 段多会话人工拼接才能跑完（16/16 段成功，口径明确标注为「多段会话拼接，非单会话」）。
- **连接稳定性残余**：S5 扩展中文长音频重跑后 4/4 可比（CER `4.67%`），但 `long2`、`long3` 结尾仍报 WebSocket `1008` 错误（因音频与参考结尾均已送达，按可比计分未重跑）。
- **中文会议质量短板**：会议音频上 AMI 英文两场接近 `Transcribe 1` / `qwen`，但 **AISHELL-4 中文会议窗口删除明显偏多，错误率显著高于其他系统**。
- **未补项**：S5 首字时延与修订次数未离线补算；AISHELL-4 高删除根因不再深挖。另前代 `gemini-3.5-transcribe-live` 在 `build/perf-ledger.config.js`（2026-09-06）同样因段落级 final 与限流（滞后 p90 `97s`）已被判 `rejected`。
**结论**：**`rejected`**（2026-12-12 用户裁定）—— **不将实时字幕 ASR 替换为 `Gemini Transcribe Live 1`**；实时字幕继续沿用端侧本机识别（iOS/国区 `Apple SpeechAnalyzer`，国际版 Mac 中文 `e1_b1` SenseVoice）。理由四条并立：① 单会话撑不过 10 分钟且长音频结尾仍报 `1008`，无法支撑看长视频与开会的实时字幕场景；② AISHELL-4 中文会议删除偏高、错误率落后；③ 端侧识别 `$0` 成本、不上传语音、无断连且国区可用，换成云流式直接破坏隐私、成本与双区一致性；④ 与 `docs/domain-design.md` §2.4 及 `build/stt.config.js` 门禁直接冲突。*(注：批式 `gemini-transcribe-1` 不属于实时字幕路径，当前也暂不对既有的国际版 BYOK 槽位 `gemini_transcribe` 做升级。)*
**治理**：`docs/domain-design.md` §2.4 / §7（2026-09-17）已裁定**实时转写固定走设备内置识别器**，`build/stt.config.js` 的构建门禁强制断言不得出现任何 `live*` 云流式字段。若未来重新评估云端流式 ASR，须先过领域设计人工评审，并满足 `AGENTS.md` 规则 2 / 4 / 8 / 11 与中国大陆合规隔离。本条以 `rejected` 永久留档。
