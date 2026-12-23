# Xing-Audio-DialectASR（中国电信星辰）：Apache-2.0 多方言与粤语 ASR（Mac 大包 / 蒸馏教师候选）

**来源**：2026-12-23 论文与仓库核验（[`arXiv:2612.14389v2`](https://arxiv.org/abs/2612.14389)、[`XingChen-AGI/Xing-Audio-DialectASR`](https://huggingface.co/XingChen-AGI/Xing-Audio-DialectASR)）；同源辅助模型 `Xing-Audio-DialectLID` 与开源评测 `GSREval` / `TTSJudge`。
**任务**：ASR · 普通话 + 10 大汉语方言（重点粤语，训练含 20.36 万小时粤语）联合方言标签、标点转写与 CTC 时间戳；评估作 **`desktop_pro` Mac 可选粤语/方言大包** 或 **端侧 Pack A/B 粤语蒸馏教师模型**
**许可**：**Apache-2.0**（代码与权重，HF API 已复核 `license: apache-2.0`；`commercial-eligible`）。**红线注意**：同报告发布的 `Xing-Audio-Data` 原始音频 URL 索引为 **`CC BY-NC 4.0`**，绝不可用于商用训练抓取；且须遵守零存储第三方版权音视频原则（`AGENTS.md` 规则 5）。
**形态**：基于 `FireRedASR2-AED`（`~1.1B` 参数，Conformer + Transformer），单次前向输出方言标签 + 标点转写 + 时间戳；当前发布为 PyTorch `.pt` 权重（附 `train.yaml`、`global_cmvn`、`train_bpe1000.model`、`units.txt`）。
**跑在哪**：当前仅 PyTorch FP32（`4.7 GB` 权重，Colab T4 单次加载实测 `4.49 GiB` VRAM，RTF `0.315–0.595`）；**~1.1B 体量远超 iPhone 默认百 MB 预算**，暂不适用于移动主线。
**服务的面**：仅针对粤语及汉语方言短板观察（云端标尺 / 多方言参考锚点）；不覆盖大肚猴其余 11 门非汉语语种。
**实测**：**`self-measured`（2026-12-23，Colab NVIDIA T4 16 GB，消耗 `0.22` CU；同 6 条粤语样本与本机 M2 Pro `SherpaOnnxC 1.13.8` 同口径对照；`semanticHumanReview = 0`，`qualityPass = false`）**：
- **同 6 条粤语样本对照（3 条真实口语 `GSREval` 粤语 + 2 条 `Pokka` 合成粤语 + 1 条 5 dB 粉噪压测，严格字符编辑距离 CER）**：
  - **`Qwen3-ASR-0.6B INT8`（现役本机 Mac 大包，~1.0 GB CPU）**：Clean-5 **`9.32%`**｜真实 `GSREval` 3 条 **`11.27%`**｜`Pokka` 2 条 `6.38%`｜5 dB 粉噪 **`17.95%`**（较干净 `17.95%` 零退化）。
  - **`Xing-Audio-DialectASR`（Apache-2.0，4.7 GB GPU FP32，RTF `0.315–0.595`）**：Clean-5 `10.17%`｜真实 `GSREval` 3 条 `15.49%`（主因繁简/粤字正字差异如 `短讯→短信`、`讯号→信号`、`嗰→𠮶`，语义级错字极少，仅 `拨→卜`）｜`Pokka` 2 条 **`2.13%`**（`pokka_yue_02` 28/28 字 **`0.00%`**）｜5 dB 粉噪 `23.08%`（较干净 `23.08%` 零退化）｜单次前向方言识别 `<zh><yue>` **`6/6 (100%)`** 附原生标点与字级时间戳。
  - **`Whisper-small Pack B`（现役端侧小包，~244 MB CPU）**：Clean-5 `55.93%`｜真实 3 条 `63.38%`｜`Pokka` 2 条 `44.68%`｜5 dB 粉噪 `69.23%`（强行把粤语转写为残缺书面普通话）。
- **上游 `vendor-reported`（`arXiv:2612.14389v2`）**：GigaSpeechBench `24.85%`（优 `Qwen3-ASR-1.7B` `31.74%`）、WenetSpeech 方言 `12.52%`、KeSpeech 普通话 `3.70%`；局限在于方言长尾极不均衡（粤语 20.36 万 h vs 赣语 16 h / 晋语 401 h）。
**结论**：**`watch`**（端侧粤语主线**暂不引入**——实测在真实口语粤语与 5 dB 噪声下，我们现役 1 GB 本地 INT8 `Qwen3-ASR-0.6B` 已反超 4.7 GB GPU 版 `Xing-Audio-DialectASR`；保留作为 `BM-Bench` **多方言/粤语字级时间戳 + `<zh><yue>` LID 参考锚点**与未来闽/吴/客多方言需求观察项）。
**治理**：不进入任何 `build/*.config.js` 或 `app/device-models.config.js`，不触碰 `docs/domain-design.md`；登记于 `models/README.md` 与 `docs/evaluations.md`（`BEL-507`）。后续实测严禁抓取 `CC BY-NC 4.0` URL 索引。
