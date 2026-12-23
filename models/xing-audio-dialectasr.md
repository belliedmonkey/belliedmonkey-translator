# Xing-Audio-DialectASR（中国电信星辰）：Apache-2.0 多方言与粤语 ASR（Mac 大包 / 蒸馏教师候选）

**来源**：2026-12-23 论文与仓库核验（[`arXiv:2612.14389v2`](https://arxiv.org/abs/2612.14389)、[`XingChen-AGI/Xing-Audio-DialectASR`](https://huggingface.co/XingChen-AGI/Xing-Audio-DialectASR)）；同源辅助模型 `Xing-Audio-DialectLID` 与开源评测 `GSREval` / `TTSJudge`。
**任务**：ASR · 普通话 + 10 大汉语方言（重点粤语，训练含 20.36 万小时粤语）联合方言标签、标点转写与 CTC 时间戳；评估作 **`desktop_pro` Mac 可选粤语/方言大包** 或 **端侧 Pack A/B 粤语蒸馏教师模型**
**许可**：**Apache-2.0**（代码与权重，HF API 已复核 `license: apache-2.0`；`commercial-eligible`）。**红线注意**：同报告发布的 `Xing-Audio-Data` 原始音频 URL 索引为 **`CC BY-NC 4.0`**，绝不可用于商用训练抓取；且须遵守零存储第三方版权音视频原则（`AGENTS.md` 规则 5）。
**形态**：基于 `FireRedASR2-AED`（`~1.1B` 参数，Conformer + Transformer），单次前向输出方言标签 + 标点转写 + 时间戳；当前发布为 PyTorch `.pt` 权重（附 `train.yaml`、`global_cmvn`、`train_bpe1000.model`、`units.txt`）。
**跑在哪**：当前仅 PyTorch（需 GPU / 高配桌面 Mac 导出量化后评估）；**~1.1B 体量远超 iPhone 默认百 MB 预算**，暂不适用于移动主线。
**服务的面**：仅针对粤语及汉语方言短板观察（Mac `desktop_pro` 可选扩展或离线蒸馏教师）；不覆盖大肚猴其余 11 门非汉语语种。
**实测**：**我们未在本机实测（`self-measured = 0`、`semanticHumanReview = 0`、`qualityPass = false`）**——待完成 PyTorch→ONNX/ORT 量化导出并在冻结粤语/方言 + 5 dB 噪声集上实测 CER/RTF/内存。以下均为 `vendor-reported`（`arXiv:2612.14389v2`）：
- **GigaSpeechBench**：`24.85%` CER（优于 `Qwen3-ASR-1.7B` `31.74%`、`FunASR-Realtime` `25.92%`、`Qwen3.5-Omni-Plus` `28.66%`）。
- **WenetSpeech 方言**：`12.52%` CER（优于 `Qwen3-ASR-1.7B` `18.18%`、`FunASR-Realtime` `16.20%`）。
- **普通话 KeSpeech**：`3.70%`（无明显退化）；`DialectLID` ChinaVoices 2026 准确率 `84.92%`（vs `FireRedLID` `58.11%`）。
- **局限**：方言长尾极不均衡（粤语 20.36 万 h vs 赣语 16 h / 晋语 401 h）。
**结论**：**`spike`**（排期在冻结粤语/方言 + 5 dB 强噪基准上实测，确认能否作为 Mac 粤语大包或端侧 Pack A/B 粤语蒸馏标尺；若量化掉点过大或 Mac 内存超预算则转 `parked`/`rejected`）。
**治理**：不进入任何 `build/*.config.js` 或 `app/device-models.config.js`，不触碰 `docs/domain-design.md`；登记于 `models/README.md` 与 `docs/evaluations.md`（`BEL-507`）。后续实测严禁抓取 `CC BY-NC 4.0` URL 索引。
