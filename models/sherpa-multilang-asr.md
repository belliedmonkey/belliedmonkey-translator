# sherpa-onnx 多语流式 ASR 族（听译 12 语覆盖候选）

**来源**：https://github.com/k2-fsa/sherpa-onnx —— `sherpa-onnx` 官方多语流式模型包（2026-11-12～11-13 经 [BEL-246](https://linear.app/belliedmonkey/issue/BEL-246/sherpa-多族听写覆盖评测听译-12-语) 架构短核与 12 语离线合成音探针验证）
**任务**：ASR · 端侧离线多语识别（面向听译白名单 12 语：`en / ja / ko / zh / fr / de / es / pt / it / ru / ar / th`，填补 SenseVoice 仅覆盖中英日韩粤的语种缺口）
**许可**：`sherpa-onnx` 引擎 Apache-2.0（具体子模型权重许可按包逐一核验，商用分发前必查）
**形态**：端侧 ONNX 流式识别（架构短核最小 2 包组合：下载 **734.3 MB**，解压约 **1.03 GB**；装载 0.94s–1.72s，峰值内存 **770–1,224 MB**）
**跑在哪**：设备本机（当前仅在 Mac 离线探针验证；iOS 内存与磁盘预算仍需实机验证）
**服务的面**：实时听译 / 实时字幕多语端侧 ASR 候选（对照 Apple `SpeechAnalyzer` 与现行中文 `e1_b1` SenseVoice）
**实测**：**我们已于 2026-11-12 完成 12 语离线合成音管线探针（[BEL-246](https://linear.app/belliedmonkey/issue/BEL-246/sherpa-多族听写覆盖评测听译-12-语)，裁定 `GO-WITH-ACCEPT`，人声评测暂 `HOLD`）**，保留 `qualityPass=false`、`semanticHumanReview=0`（**合成音只证管线通畅，绝不作人声质量结论**）：
- **全语种零失败**：12/12 语各 30 句合成音全部产出非空 final，失败 0，RTF **0.059–0.117**，首 partial 中位 **59–135 ms**。
- **合成音基线读数（仅作管线参考）**：`en` WER 0.87%、`ja` CER 6.45%、`ko` CER 3.34%（WER 对空格敏感作废）、`zh` CER 6.93%、`fr` 3.57%、`de` 3.72%、`es` 1.57%、`pt` 6.25%、`it` 1.48%、`ru` 9.15%、`ar` 12.48%、`th` CER 4.33%。
- **已暴露异常（待人声复核）**：中文包在 4 句出现英文 token 伪影（如 `HOW/LONG`，CER 18%–54%）；阿拉伯语单句异常（疑合成发音问题）。
**结论**：**`spike`**（2026-11-13 阶段裁定）—— **管线探针通过，但人声评测暂 `HOLD`、暂不接 App**。当前仅证明 2 包可覆盖 12 语且端侧速度达标；中文继续沿用已验证的 `e1_b1` SenseVoice（[BEL-19](https://linear.app/belliedmonkey/issue/BEL-19/e1-sensevoice-噪声-vad-sil05thr03-合入)），其余语种继续由 `Apple SpeechAnalyzer` + 泰语国际版 Grok STT 承接。下一步触发条件：在真实人声冻结集（FLEURS/CommonVoice 多语）上完成与 `SA` 同口径对比并核定 iPhone 内存上限后再决定是否晋升。
**治理**：新增端侧 ASR 模型包涉及 `build/model-sources.config.js`、模型分发镜像与 `docs/domain-design.md` §2.4 域审；上线前须走「人声对照 → App 接线 → 真机（iPhone + Mac）验证」三段门。
