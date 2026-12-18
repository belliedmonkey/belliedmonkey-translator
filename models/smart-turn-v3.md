# Smart Turn v3.2（8.3 MB INT8 ONNX，端侧语义轮次结束检测，BEL-415）

**来源**：2026-12-18 调研与 Apple Silicon 原生 `onnxruntime.framework` 实测（[BEL-415](https://linear.app/belliedmonkey/issue/BEL-415)，详报 [`docs/qa/experiments/bel415-vad-smart-turn-20261218/REPORT.md`](../docs/qa/experiments/bel415-vad-smart-turn-20261218/REPORT.md)，Colab `0.00 CUs` / 现金 `$0.00`）；权重来自 `pipecat-ai/smart-turn-v3`（`smart-turn-v3.2-cpu.onnx`，`8,679,182 B` / `8.28 MB`，Whisper-Tiny 编码器 + 语义轮次分类头）。
**任务**：语义轮次检测（End-of-Turn / Turn-Taking）· 在实时听译中区分「已说完（可提前收口降延迟）」与「句中停顿/犹豫（延窗防误切 `badCut`）」
**许可**：`BSD-2-Clause`（允许免费商用、修改、微调与分发，中国合规 0 风险）
**形态**：单文件 INT8 ONNX（`8.28 MB`，输入 `[1, 80, 800]` 8s Whisper log-mel 特征，输出完句概率），直接经既有 `onnxruntime.framework` 推理；**必须**严格遵守 `do_normalize=True`（8s 左补零后零均值单位方差归一化）与 `tail=0ms`（剥离尾静音、仅喂活跃语音）。
**跑在哪**：设备本机（Apple Silicon 单线程 CPU 冷加载 `43.2 ms`，单次推理均值 **`41.67 ms` / P50 `41.23 ms` / P95 `43.03 ms`**）
**服务的面**：App 实时听译 `BEL-20` 动态断句控制层（与 `Silero VAD v5` 串联，在 `250 ms` 静默处触发一次判别）
**实测**：**2026-12-18 多语零样本 + `BEL-20` 动态断句仿真（`qualityPass = false` · `semanticHumanReview = 0`）**：
- **支持语种表现优异且低音量稳健**：遵循 `do_normalize=True + tail=0ms` 后，**`zh` AUC `0.940`**（`CompRec 100.0% / Hold 80.0%`）、**`en` AUC `0.917`**（`100.0% / 66.7%`）、**`ar` 真人语料 AUC `0.958`**、`mixed` AUC `0.754`；混合 4 集在 `clean / vol58 / vol38 / pink_10db` 下 AUC 稳定保持 **`0.852 / 0.820 / 0.829 / 0.821`**。
- **`BEL-20` 动态断句仿真**：在 `250 ms` 静默点调用一次（`+42 ms`），相比固定 `500 ms`（`600 ms`）静默窗，期望完句延迟降 **`-86 ms`（`-186 ms`）**（`vol38` `thr=0.70` 降 `-13 / -113 ms`），同时句中停顿 `badCut` 从 **`100%` 压至 `19.0%–22.4%`（`-78 pp`）**。
- **诚实暴露的泰语零支持盲区**：由于上游 23 门训练语种**完全不含泰语**，实测 `Paradee` 泰语（`AUC 0.196`, `CompRec 0.0%`）与真人泰语 `th_6turns`（`AUC 0.431`, `CompRec 0.0%`）均不可用。
**结论**：**`spike`**（中/英/阿等 11 语零样本与仿真增益明确，但在接入前需用户拍板二选一：① `0 CUs` 按语种门控启用 [泰语回落 `Silero v5` 固定窗]；或 ② 投入 Colab L4 约 `20–35 CUs` 做泰语 + 中英混读定向微调实现 12 语全覆盖）。
**治理**：接入 `Smart Turn` 属于 `docs/domain-design.md` 实时听译断句状态机扩展，须先完成域设计审签、决定是否补训泰语、再完成三源/双域中继托管与 `BEL-20` 真机回归验证。
