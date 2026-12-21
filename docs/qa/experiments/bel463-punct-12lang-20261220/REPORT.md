# BEL-463：端侧 12+1 语流式标点恢复与句界切分器（mMiniLMv2-6L 28k INT8 ONNX）蒸馏、量化与 Apple Silicon 原生实测报告

> **Linear**：`BEL-463`（Wave 3 Track 3）｜**日期**：`2026-12-20`｜**状态**：`spike`（研究原型，**未接入出货配置**，未改动 `app/device-models.config.js` / `build/providers.config.js`）
> **口径与花费**：`self-measured`｜**`cashUsd = 0.00`**｜**`freeGrantUsd = 0.00`**｜训练算力：Colab `NVIDIA L4 (24 GB)`（Stage 2 纯 FP32 主权重重跑 + Stage 3 导出评测耗时 `803.8 s` / `13.4 min`）｜本机原生实测：`Apple M2 Pro` + `onnxruntime.xcframework 1.28.2`
> **诚实边界与合规**：全链路 `MIT`（`mMiniLMv2-L6-H384` 学生 + `xlm-roberta-base` 离线教师）+ `CC-BY-4.0 / CC0-1.0 / Apache-2.0` 公开语料，零 Gemini / 闭源 API 蒸馏，许可门禁 `eval/colab/manifests/bel463-punct-12lang-train.json` PASS；**`semanticHumanReview = 0`、`qualityPass = false`、`compositeScore = null`**。

---

## 0. 一句话核心结论

承接 `BEL-416`（2026-12-19 产品裁定：端侧本地化不替代翻译与词义解析，聚焦非翻译类声学/信号/结构边界模型），本实验落地了一款**零字符改写、12+1 语全覆盖、单文件 `21.63 MiB`（INT8）**的端侧流式标点恢复与句界切分器（`punct_12lang_6l_int8.onnx`），在真实 `app/listen-core.js` 规则基线与 Apple Silicon 原生 `onnxruntime.xcframework 1.28.2` 上完成全链路实测：

1. **核心效果跃升（零字符改写、零实体篡改）**：
   - **去标点 `M2 P_SEG`（`n=6`）**：生产规则基线 `hardCutSentences` / `makeStreamCutter` 均 **`0.0%`（`BF1 0.4167`）** → `punct_12lang_6l_int8.onnx` 升至 **`66.7%`（`4/6`，`en 100% / zh 33.3%`，`BF1 0.8445`）**；
   - **13 语 `Punct-Stress-12Lang`（`n=130`）**：契约通过率从 `hardCutSentences` **`36.15%`（`36.1%`）** / `makeStreamCutter` **`46.15%`** 跃升至 **`75.38%`（`75.4%`，`98/130`，`BF1 0.9074 / tol3 0.9151`）**；
   - **泰语无空格/无西文句点长板（`th`）**：从规则基线 **`20.0%`**（`makeStreamCutter 30.0%`）跃升至 **`80.0%`**（`BF1 0.5500 → 0.9333`），且泰语 `\p{M}` 组合附标破坏率 **`0.0%`**、西文句点污染率 **`0.0%`**；
   - **流式未完句保留（`hold_recall`, `n=26`）**：从 `hardCutSentences` **`0.0%`** / `makeStreamCutter` **`50.0%`** 升至 **`100.0%`（`26/26`，`hold_precision = 100.0%`）**；
   - **缩写/小数/版本号误切率（`n=39`）**：从生产规则基线 **`41.03%`（`41.0%`, `16/39`）** 压降至 **`12.82%`（`12.8%`, `5/39`）**；
   - **实体保护与字符守恒**：全套评测（含 `FLEURS test` 5,200 样本）`entity_fail_rate = 0.0%`、`char_conserve_rate = 100.0%`、`rem_suffix_ok_rate = 100.0%`、`force_ok_rate = 100.0%`。
2. **INT8 量化与 Apple M2 Pro 原生性能**：
   - `250k → 28k` 均衡词表裁剪 + 逐行对称 INT8 `Gather→Cast→Mul` 嵌入 + `QUInt8` 编码器 `MatMul`，将体积从 FP32 `83.02 MiB` 压至 **`21.63 MiB`（`3.84×`）**，`FLEURS test` 13 语 `punct_macro_f1` **`0.6022 → 0.6022`（`ΔF1 = +0.0000`）**；
   - Apple M2 Pro 原生 Swift `onnxruntime.xcframework 1.28.2`（`2T`, `allow_spinning=false`）：冷加载 **`34.20 ms`**，**`L=32` P50 `2.59 ms` / `L=64` P50 `4.67 ms` / `L=128` P50 `9.01 ms`**，纯 Swift 28k Unigram 分词 **`56.8 µs`**（`spansValid=true`），全矩阵进程 **Peak Memory Footprint `82.72 MiB`（`82.7 MiB`）**（单会话 6L 隔离探针 `71.33 MiB`）。
3. **诚实短板与边界（决定当前停在 `spike`）**：
   - **`QMARK` 样本稀少且偏弱**：`FLEURS test` 341,523 tokens 仅含 **`16`** 个 `QMARK`（`ja/th/yue=0`），`QMARK F1` 仅 `0.0952`；`Stress-130` 问号准确率 `62.5%`（`ru 0%`、欧语 `50%`）；
   - **中/粤/泰 dev `<unk>` 率高于 `0.05%` 告警线**：macro `1.0731%`（`zh 5.61%`、`yue 5.28%`、`th 1.90%`），对应拉低了 `M2 去标点 zh`（`33.3%`）与 `M2 有标点 zh`（`66.7%`，1 条过切）；
   - 尚未过真实 ASR 端到端链路、物理 iPhone 实录、人工盲审（`semanticHumanReview = 0`, `qualityPass = false`）及 `docs/domain-design.md` §2.4/§2.9 架构人审。

---

## 1. 问题定义与零改写解码契约

### 1.1 目标场景与定位
实时听译（`BEL-20`）与实时字幕在端侧 ASR（`Apple SpeechAnalyzer` / `SenseVoice v4` / `Whisper-small v1`）输出**无标点或弱标点连续文本流**时，现有两条路径各有痛点：
- **规则路径（`app/listen-core.js` `hardCutSentences` / `makeStreamCutter`）**：完全依赖输入自带标点与固定缩写正则 `SEG_ABBR`，面对无标点 ASR 输出与无句点泰语基本失效（去标点 `M2` 仅 `0.0%`，泰语 `Stress` 仅 `20%–30%`），且非英文缩写（如 `ดร.`、`د.`、`т.е.`、`z.B.`、`p. ex.`）误切率高达 `41.0%`；
- **云端 `P_SEG_PROMPT` 路径**：语义断句准确，但需承担 LLM 首字/整句延迟与 token 成本，且受流式网络抖动影响。

本实验探索一个**纯端侧、`<5 ms`、`<22 MiB`、覆盖全 12+1 语**的前置标点与句界标注器（`en, zh, yue, ja, ko, th, ar, ru, fr, de, es, pt, it`），输出结构与生产 `P_SEG` 契约对齐（`segments[]` + `remainder`），同时**绝不改写任何原文字符**。

### 1.2 标签体系与硬不变量解码器
- **Token 级 6 分类头（`token_head: [B, L, 6]`）**：
  - `0: O`（无边界）
  - `1: COMMA`（句内停顿/逗号）
  - `2: PERIOD`（陈述句句界；**泰语不插西文句点 `.`**，仅发纯 `[SPLIT]`）
  - `3: QMARK`（疑问句句界：`?` / `？` / `؟`）
  - `4: HOLD_INCOMPLETE`（`force=false` 时的未完句拖尾标记）
  - `5: NO_SPLIT_ABBR`（缩写词/小数点/版本号禁切点）
- **序列级未完句保留头（`tail_hold: [B, 1]`）**：拼接 `concat(CLS, last_valid_token) -> Linear(768->192) -> GELU -> Linear(192->1)`，在验证集（dev）上按「完句误留率 `FPR <= 0.04`」硬约束扫描阈值，校准锁定 **`tau_hold = 0.26`**（`dev_hold_f1 = 0.9068`、`dev_hold_precision = 0.9452`、`dev_hold_recall = 0.8713`、`dev_false_hold_rate = 0.0291`）。
- **硬不变量（解码器结构保证，非概率期望）**：
  1. **零字符改写**：每个 `segment.source` 与 `remainder` 均为原始 `buf` 的精确子串切片 → `char_conserve_rate = 100%`、`entity_fail_rate = 0.0%`、`rem_suffix_ok_rate = 100%`；
  2. **`force=true` 必清尾**：`force=true` 时强制 `remainder = ""`（`force_ok_rate = 100%`）；
  3. **Unicode 组合附标保护**：所有切点强制向后越过 Unicode `M*` 类（泰语声调/元音附标、阿拉伯语变音符），防止拆分音节；
  4. **泰语净度约束**：泰语绝不插入西文 `.`，仅输出纯切分边界 `[SPLIT]`。

---

## 2. 商用许可审计与零泄漏防线

完整门禁清单已落盘 [`eval/colab/manifests/bel463-punct-12lang-train.json`](../../../../eval/colab/manifests/bel463-punct-12lang-train.json)，通过 `python3 eval/colab/check_license.py` 与 `node test/colab-license-gate.test.js`（`target = commercial_shippable`、`china_compatible = true`、`contains_user_data = false`）：

| 组件类别 | 名称 | 许可 | 来源类型 | 用途与防泄漏说明 |
|---|---|---|---|---|
| **学生基座（主）** | `nreimers/mMiniLMv2-L6-H384-distilled-from-XLMR-Large` | **`MIT`**（via `microsoft/unilm`） | `open_public` | 6 层 × `H=384` 学生骨干，250k → 28k 词表裁剪 |
| **学生基座（备/消融）** | `microsoft/Multilingual-MiniLM-L12-H384` | **`MIT`** | `open_public` | 同族消融对照基座 |
| **离线教师** | `FacebookAI/xlm-roberta-base` | **`MIT`** | `open_public` | Stage 1 微调教师，**零 Gemini / 闭源 API 蒸馏** |
| **训练语料 1** | `google/fleurs`（13 语 `train`；`dev` 仅做词表/阈值校准；`test` 严格留出） | **`CC-BY-4.0`** | `open_public` | 13 语平行语料，跨全 13 语剔除全部 M2 `sentenceId` |
| **训练语料 2** | `fsicoli/common_voice_17_0`（仅 `train` 文本 TSV，零音频） | **`CC0-1.0`** | `open_public` | 补充多语口语转写句子（每语上限 4,000） |
| **训练语料 3** | `google-research-datasets/tydiqa`（`train` 自然问句） | **`Apache-2.0`** | `open_public` | 补充 `QMARK` 与陈述句对比（每语上限 1,500） |
| **训练/压力语料 4** | 自研 12+1 语确定性硬陷阱生成器 & `punct_stress_12lang.json` | **`CC0-1.0`** | `synthetic_deterministic` | 训练模板与 130 条评测集完全隔离去重 |

- **零泄漏硬防线（`punct_eval.py:load_m2_zero_leakage_spec`）**：
  - 自动从冻结基准 `eval/bench/datasets/model-mt-public-v1.json` 抽出全部 **13 个 M2 FLEURS `sentenceId`**：
    `1668, 1669, 1670, 1671, 1673, 1674, 1675, 1676, 1677, 1678, 1679, 1680, 1682`；
  - 在加载 `FLEURS train` 与 `dev` 时**跨全部 13 门平行语言同步剔除**这 13 个 ID（防止「英文在测试集、中文平行翻译漏进训练集」的跨语泄漏）；
  - 同时按 `norm_dup_text()` 剔除全部 `model-mt-public-v1.json` 文本及全部 130 条 `punct_stress_12lang.json` 评测文本。

---

## 3. 模型架构：250k → 28k 词表裁剪 + Per-Row INT8 `Gather→Cast→Mul`

### 3.1 250,002 → 28,000 均衡 SentencePiece 词表裁剪（仅训练集）
XLM-R 原生词表含 `250,002` 子词，若直接导出 `250002 × 384` FP32 嵌入表即占 `384 MB`（远超端侧预算）。本实验在 Stage 0 仅使用 13 语训练集统计并裁剪至 **`28,000`** 子词：
1. **必保留集合**：4 个特殊符（`<s>`, `<pad>`, `</s>`, `<unk>`）、`▁`、全部可打印 ASCII、完整泰语 Unicode 区块（`U+0E01..U+0E5B`）及 13 语训练集出现过的单字符；
2. **每语保底（`per_lang_floor = 1,200`）**：确保泰语、粤语、阿拉伯语等低资源语种不被高频欧语挤出词表；
3. **温度平滑均衡补齐**：剩余词槽按各语归一化词频 `p^0.7` 汇总补足至精确 `28,000`，对应切片复制预训练 `word_embeddings` 权重；
4. **纯 Swift 同构导出**：输出 `vocab.tsv`（`id\tpiece\tscore`，**`684,115 B` / `668.1 KiB`**，SHA-256 `4d0eba84...`），由 Python `PrunedSPTokenizer` 与原生 Swift `SPUnigramTokenizer`（`verify_macos_punct.swift`）执行一致的 Viterbi Unigram DP 分词并追踪原始 Unicode 标量偏移 span。

- **13 语验证集（dev）`<unk>` 率实测（诚实披露）**：
  - `macro_avg = 1.0731%`、`micro_avg = 0.8997%`（高于脚本 `0.05%` 告警阈值）；
  - 按语种分布：`ar 0.000%`、`ru 0.012%`、`es 0.016%`、`fr 0.017%`、`en 0.019%`、`it 0.034%`、`de 0.048%`、`pt 0.056%`、`ko 0.279%`、`ja 0.681%`、`th 1.902%`、`yue 5.277%`、`zh 5.609%`。
  - **原因**：XLM-R 原词表中大量中/粤单字仅存在于带 `▁` 或多字子词条目而无独立裸单字项，导致字符级回退时命中 `<unk>`；此为后续迭代优先修复项（见 §7）。

### 3.2 ONNX 导出与 Per-Row INT8 嵌入量化（`onnx_quant_utils.py`）
为在仓内既有 `onnxruntime.xcframework 1.28.2` 上实现**零自定义算子、CPU 极致压缩与无损精度**：
- 导出规格：`opset = 17`、`ir_version = 8`（严守 `<=9` 兼容门禁）；
- **词嵌入逐行对称 INT8 重写**：将 `word_embeddings.weight [28000, 384]`（原 FP32 `43,008,000 B` / `41.02 MiB`）静态量化为 `int8[28000, 384]` + `fp32[28000, 1]` 逐行 scale（共 `10,864,000 B` / `10.36 MiB`，最大绝对量化误差 **`0.004417`**），计算图重写为纯标准 opset-17 算子链：
  `Gather(W_int8, ids) -> Cast(FLOAT) -> Mul(Gather(scale_fp32, ids))`；
- **编码器矩阵量化**：对全部编码器 `MatMul` 权重执行 `quantize_dynamic(op_types_to_quantize=["MatMul"], weight_type=QuantType.QUInt8)`（生成 `38 MatMulInteger` + `26 DynamicQuantizeLinear`）；
- **高精度保底**：LayerNorm、偏置、位置嵌入及双输出头（`/token_head/MatMul`、`/hold_out/Gemm`）保持 FP32。
- **体积压缩实测**：FP32 `87,049,398 B` (`83.02 MiB`) → INT8 **`22,676,295 B` (`21.63 MiB`)**，压缩比 **`3.84×`**，关键算子分布：`Gather=24, Cast=41, Mul=99, DynamicQuantizeLinear=26, MatMulInteger=38, MatMul=13, Gemm=0`。

---

## 4. Colab L4 训练过程与首跑 FP16→FP32 NaN 排障实录

### 4.1 两阶段离线教师蒸馏配方
- **流式样本构造（`build_streaming_examples`）**：13 语每语构造 3,500 训练样本（共 45,500）、350 dev、400 `FLEURS test`（5,200 留出样本，不含合成陷阱），涵盖 78% 去标点 ASR 输入 + 22% 有标点输入，混合四类流式情景：15% CC0 缩写/小数禁切陷阱、22% 完句+未完句拖尾（`force=false`, `tail_hold=1`）、13% 纯未完句片段（`force=false`, `tail_hold=1`）、50% 1–3 句拼接多句切分（`force=true`, `tail_hold=0`）；类别权重 `[O=1.0, COMMA=2.5, PERIOD=4.0, QMARK=5.0, HOLD=4.5, NO_SPLIT_ABBR=5.0]`。
- **Stage 1（离线教师）**：`FacebookAI/xlm-roberta-base`（MIT），3 epochs、`bs=32`、`lr=3e-5`、cosine warmup 8%、L4 BF16 autocast，`loss = CE_tok + 0.6 * BCE_hold`；选 dev `punct_macro_f1` 最佳 ckpt 后冻结权重。
- **Stage 2（28k 学生蒸馏）**：按字符结束偏移将教师（250k 分词）token logits 精确对齐到 28k 学生 token，训练 5 epochs、`bs=64`、`lr=8e-5`、蒸馏温度 `T=2.0`：
  $$\mathcal{L} = 0.40\,\mathcal{L}_{\text{CE}} + 0.60\,\mathcal{L}_{\text{KL}}(T=2.0) + 0.35\,\mathcal{L}_{\text{hold,hard}} + 0.35\,\mathcal{L}_{\text{hold,soft}}$$
- **Stage 3（阈值校准 + ONNX 导出 + 零泄漏全测）**：在 dev 校准 `tau_hold = 0.26`，导出 FP32/INT8 ONNX 并在同脚本内对 `M2 Clean`、`M2 去标点`、`Stress-130` 与 `FLEURS test 13 语` 逐一复测。

### 4.2 首跑 `mMiniLMv2` FP16 加载致 AdamW NaN 及修复（如实记录）
- **故障现象**：Colab L4 首跑 Stage 2 时，使用默认 `AutoModel.from_pretrained("nreimers/mMiniLMv2-L6-H384-distilled-from-XLMR-Large")` 加载学生模型，由于上游模型权重/配置以 **FP16** 存储与加载，导致学生**主权重处于 FP16 精度**；在 `AdamW` 优化器与 L4 混合精度更新中立即发生梯度溢出/下溢，损失变为 **`NaN`**。
- **根因修复**：在 `eval/colab/bel463/train_punct_12lang_colab.py:1527` 显式强制主权重以纯 FP32 加载：
  ```python
  s_enc = AutoModel.from_pretrained(args.student_model, torch_dtype=torch.float32)
  ```
  保持纯 FP32 主权重与优化器状态，前向继续走 L4 `torch.bfloat16` autocast。
- **重跑实测**：修复后复用已训练好的 Stage 1 教师权重重跑 Stage 2 蒸馏 + 校准 + Stage 3 导出与全量评测，全程 **`803.8 s`（`13.4 min`）** 稳定收敛，零 NaN，产出正式 `punct_12lang_6l_int8.onnx`（SHA-256 `f646c765908020f94c9f0c2ebc5b0750af7217ff7a5300e6ea27cb9a251cf695`）。

---

## 5. Before / After 实测结果（规则基线 vs `punct_12lang_6l_int8.onnx`）

规则基线通过 `punct_eval.py` 直接调用 Node.js 执行**真实生产代码 `app/listen-core.js`**（`hardCutSentences` + `makeStreamCutter`）；模型基线通过 ONNX Runtime 实跑导出的 `punct_12lang_6l_fp32.onnx` 与 `punct_12lang_6l_int8.onnx`（`tau_hold = 0.26`）。

### 5.1 总览对比（4 套口径 × 3 套评测集 + `FLEURS test` 13 语）

| 评测集 / 指标 | `listen-core.js` `hardCutSentences` | `listen-core.js` `makeStreamCutter` | `punct_12lang_6l` FP32 (`83.02 MiB`) | **`punct_12lang_6l` INT8 (`21.63 MiB`)** | INT8 vs `hardCut` 变化 |
|---|---:|---:|---:|---:|---:|
| **`M2 P_SEG` 去标点 (`n=6`)** 契约通过率 | `0.0%` (`0/6`) | `0.0%` (`0/6`) | `66.7%` (`4/6`) | **`66.7%` (`4/6`)** | **`+66.7 pp`** |
| ↳ 去标点 `M2` `en` / `zh` 通过率 | `0.0%` / `0.0%` | `0.0%` / `0.0%` | `100.0%` / `33.3%` | **`100.0%` / `33.3%`** | `+100 / +33.3 pp` |
| ↳ 去标点 `M2` 边界 Exact F1 / `hold_recall` | `0.4167` / `0.0%` | `0.4167` / `0.0%` | `0.8445` / `50.0%` | **`0.8445` / `50.0%`** | `+0.4278` / `+50 pp` |
| **`M2 P_SEG` 有标点 Clean (`n=6`)** 契约通过率 | `66.7%` (`4/6`) | `100.0%` (`6/6`) | `83.3%` (`5/6`) | **`83.3%` (`5/6`)** | `+16.7 pp`（vs `streamCutter` `-16.7 pp`） |
| ↳ 有标点 `M2` `en` / `zh` 通过率 | `66.7%` / `66.7%` | `100.0%` / `100.0%` | `100.0%` / `66.7%` | **`100.0%` / `66.7%`** | `zh` 有 1 条过切 |
| **`Punct-Stress-12Lang` (`n=130`) 契约通过率** | `36.15%` (`47/130`) | `46.15%` (`60/130`) | `72.31%` (`94/130`) | **`75.38%` (`98/130`)** | **`+39.23 pp`**（vs `streamCutter` `+29.23 pp`） |
| ↳ `Stress-130` 完整通过率（含标点类型 `full_pass`） | `26.92%` | `36.92%` | `66.92%` | **`70.00%`** | `+43.08 pp` |
| ↳ `Stress-130` 边界 F1（Exact / Tol±3） | `0.6233` / `0.6233` | `0.7233` / `0.7233` | `0.9021` / `0.9090` | **`0.9074` / `0.9151`** | **`+0.2841` / `+0.2918`** |
| ↳ `Stress-130` 未完句保留 **`hold_recall`** (`n=26`) | `0.0%` (`0/26`) | `50.0%` (`13/26`) | `96.15%` (`25/26`) | **`100.0%` (`26/26`)** | **`+100.0 pp`**（`hold_precision = 100.0%`） |
| ↳ `Stress-130` 缩写/小数误切率 **`abbr_false_split`** (`n=39`) ↓ | `41.03%` (`16/39`) | `41.03%` (`16/39`) | `10.26%` (`4/39`) | **`12.82%` (`5/39`)** | **`-28.21 pp`** |
| ↳ `Stress-130` 问号句尾准确率 `qmark_end_acc` (`n=24`) | `50.0%` | `50.0%` | `62.5%` | **`62.5%`** | `+12.5 pp`（仍偏弱，见 §5.4） |
| ↳ `Stress-130` 实体篡改 / 字符守恒 / 泰语附标与句点违例 | `0.0%` / `100%` / `0.0%` | `0.0%` / `100%` / `0.0%` | `0.0%` / `100%` / `0.0%` | **`0.0%` / `100%` / `0.0%`** | **硬不变量 100% 守住** |
| **`FLEURS test` 13 语 (`341,523 tok`) `punct_macro_f1`** | — | — | `0.6022` | **`0.6022`** | **`ΔF1 = +0.0000`**（overall `macro_f1 0.6789 → 0.6792`） |
| ↳ `FLEURS test` (`5,200` 流式样本) `contract_overall` | — | — | `67.87%` (`BF1 0.8660`) | **`64.83%` (`BF1 0.8493`)** | 诚实记录 INT8 `-3.04 pp`（`entity_fail = 0.0%`） |

> **关于 FP32 vs INT8 量化对账的诚实说明**：在 13 语 `FLEURS test` token 级核心指标 `punct_macro_f1` 上，INT8 与 FP32 完全持平（**`0.6022` vs `0.6022`，`ΔF1 = +0.0000`**）；在 `Stress-130` 上 INT8 契约通过率反升 `+3.07 pp`（`72.31% → 75.38%`，`hold_recall 96.15% → 100.0%`）；在 `M2 去标点` 持平 `66.7%`。同时如实记录：在 `FLEURS test` 的 5,200 条流式聚合 `contract_overall` 上，INT8 较 FP32 略降 `-3.04 pp`（`67.87% → 64.83%`），源于 `COMMA` recall（`65.82% → 52.86%`，precision 反升 `55.49% → 65.35%`）与 `PERIOD` recall（`93.96% → 90.37%`）轻微收紧。

### 5.2 完整 13 语 Before / After 逐语种明细表（`Stress-130` + `FLEURS test` + `dev <unk>`）

| 语种 | `Stress` `hardCut` 契约 | `Stress` `streamCut` 契约 | **`Stress` INT8 契约** | `Stress` INT8 边界 F1 (Exact / Tol3) | `Stress` INT8 `hold_recall` | `Stress` 缩写误切 (`hardCut` → INT8) ↓ | `Stress` INT8 `qmark` | `FLEURS test` INT8 `punct_macro_f1` | `FLEURS test` INT8 `PERIOD / COMMA / HOLD / QMARK` F1 | `dev <unk>` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|
| **`en`** 英语 | `40.0%` | `50.0%` | **`80.0%`** | `0.9467` / `0.9467` | `100%` | `0.0% → 0.0%` | `50.0%` | `0.5767` | `0.859 / 0.573 / 0.875 / 0.000` (n=2) | `0.02%` |
| **`zh`** 中文 | `50.0%` | `60.0%` | **`80.0%`** | `0.8967` / `0.9467` | `100%` | `0.0% → 0.0%` | `100.0%` | `0.5657` | `0.748 / 0.643 / 0.872 / 0.000` (n=1) | **`5.61%`** |
| **`yue`** 粤语 | `50.0%` | `60.0%` | **`70.0%`** | `0.8167` / `0.8667` | `100%` | `0.0% → 33.3%` | `50.0%` | `0.7308` | `0.756 / 0.571 / 0.865 / —` (n=0) | **`5.28%`** |
| **`ja`** 日语 | `50.0%` | `60.0%` | **`90.0%`** | `0.9800` / `0.9800` | `100%` | `0.0% → 0.0%` | `100.0%` | `0.8662` | `0.898 / 0.759 / 0.942 / —` (n=0) | `0.68%` |
| **`ko`** 韩语 | `50.0%` | `60.0%` | **`90.0%`** | `0.9800` / `0.9800` | `100%` | `0.0% → 0.0%` | `100.0%` | `0.7741` | `0.921 / 0.516 / 0.993 / 0.667` (n=3) | `0.28%` |
| **`th`** 泰语 | `20.0%` | `30.0%` | **`80.0%`** | `0.9333` / `0.9333` | `100%` | `66.7% → 33.3%` | `N/A` | `0.6174` | `0.743 / 0.214 / 0.895 / —` (n=0) | **`1.90%`** |
| **`ar`** 阿拉伯语 | `30.0%` | `40.0%` | **`90.0%`** | `0.9667` / `0.9667` | `100%` | `66.7% → 33.3%` | `100.0%` | `0.5174` | `0.724 / 0.496 / 0.850 / 0.000` (n=2) | `0.00%` |
| **`ru`** 俄语 | `30.0%` | `40.0%` | **`80.0%`** | `0.9467` / `0.9467` | `100%` | `66.7% → 0.0%` | **`0.0%`** | `0.5417` | `0.820 / 0.500 / 0.847 / 0.000` (n=1) | `0.01%` |
| **`fr`** 法语 | `30.0%` | `40.0%` | **`60.0%`** | `0.8633` / `0.8633` | `100%` | `66.7% → 33.3%` | `50.0%` | `0.6714` | `0.877 / 0.566 / 0.909 / 0.333` (n=2) | `0.02%` |
| **`de`** 德语 | `30.0%` | `40.0%` | **`60.0%`** | `0.8500` / `0.8500` | `100%` | `66.7% → 0.0%` | `50.0%` | `0.5785` | `0.864 / 0.541 / 0.909 / 0.000` (n=1) | `0.05%` |
| **`es`** 西班牙语 | `30.0%` | `40.0%` | **`70.0%`** | `0.8833` / `0.8833` | `100%` | `66.7% → 0.0%` | `50.0%` | `0.5703` | `0.875 / 0.524 / 0.883 / 0.000` (n=1) | `0.02%` |
| **`pt`** 葡萄牙语 | `30.0%` | `40.0%` | **`70.0%`** | `0.8833` / `0.8833` | `100%` | `66.7% → 0.0%` | `50.0%` | `0.5639` | `0.862 / 0.525 / 0.870 / 0.000` (n=2) | `0.06%` |
| **`it`** 意大利语 | `30.0%` | `40.0%` | **`60.0%`** | `0.8500` / `0.8500` | `100%` | `66.7% → 33.3%` | `50.0%` | `0.5939` | `0.879 / 0.591 / 0.906 / 0.000` (n=1) | `0.03%` |
| **13 语总计** | **`36.15%`** | **`46.15%`** | **`75.38%`** | **`0.9074` / `0.9151`** | **`100%`** | **`41.03% → 12.82%`** | **`62.5%`** | **`0.6022`** | **`0.835 / 0.584 / 0.894 / 0.095`** (n=16) | **`1.07%`** |

### 5.3 规则基线在 `Stress-130` 上的 10 类陷阱失败解剖（为什么必须上神经边界器）
真实执行 `app/listen-core.js` 在 10 类陷阱（每类 13 条）上的表现清晰揭示了纯规则瓶颈：
- `multi_sent_2_nopunct` / `multi_sent_3_nopunct` / `force_true_incomplete_flush`：`hardCut` 与 `streamCutter` 均 **`0.0%`**（无标点完全不切）；
- `hold_sent_plus_incomplete_nopunct`：`hardCut` 与 `streamCutter` 均 **`0.0%`**（无法同时发出已完前句并保留未完尾句）；
- `hold_all_incomplete_nopunct`：`hardCut` **`0.0%`**，`streamCutter` 借 `pending()` 凑成 `100%` 但无语义判别力；
- `abbr_title_no_split`（`30.8%`）与 `abbr_inline_no_split`（`38.5%`）：`SEG_ABBR` 仅硬编码英文缩写，导致其余 8 门含缩写点的语言（`ar/de/es/fr/it/pt/ru/th`）均出现 **`66.7%`** 误切；
- `question_asr_nopunct`：规则无法恢复问号，完整通过率仅 `7.7%`（仅泰语不需 `?` 通过）。

### 5.4 `QMARK` 样本稀少与偏弱短板（诚实记录）
1. **评测集天然极度不均衡**：`FLEURS test` 13 语共 `341,523` tokens 中，`O=322,905`、`COMMA=8,300`、`PERIOD=7,693`、`HOLD_INCOMPLETE=2,609`，而 **`QMARK` 仅有 `16` 个**（占比 `0.0047%`，其中 `ja/th/yue` 为 `0`，`de/es/it/ru/zh` 仅 `1`，`ar/en/fr/pt` 仅 `2`，`ko` 仅 `3`）。这使得 `QMARK` F1 仅为 **`0.0952`**（`P=6.38%, R=18.75%`；FP32 `0.0556`），直接拉低总体 `punct_macro_f1` 至 `0.6022`；若只看实时听译真正依赖的核心句界与保留类，**`PERIOD F1 = 0.8348`**、**`HOLD_INCOMPLETE F1 = 0.8943`**、**`COMMA F1 = 0.5844`**。
2. **训练端问句语料覆盖不均**：`TyDiQA` 仅覆盖部分目标语种（不含 `fr/de/es/pt/it/zh/yue`），导致 `Stress-130` 上 `qmark_end_acc` 虽然从 `50.0%` 升至 `62.5%`（`ar/ja/ko/zh` 均达 `100%`），但 `ru` 仍为 `0.0%`，`en/de/es/fr/it/pt/yue` 仅 `50.0%`（倾向把无标点疑问句判为陈述句界而非 `?`）。

---

## 6. Apple M2 Pro 原生 Swift `onnxruntime.xcframework 1.28.2` 实测

使用 `eval/colab/bel463/verify_macos_punct.swift` 直接链接仓内内置的 `onnxruntime.xcframework 1.28.2`（`ORT_API_VERSION = 28`、`CPU EP`、`allow_spinning = false`，零 Python、零 CocoaPods），在 Apple M2 Pro 上实测最终训练产物 `punct_12lang_6l_int8.onnx`（`22,676,295 B` / `21.63 MiB`）与 `vocab.tsv`（`28,000` 词表）：

### 6.1 `punct_12lang_6l_int8.onnx` 全线程 × 序列长度延迟矩阵

| 线程数 | 冷加载 Wall / CPU | `L = 32` Wall Min / **P50** / P90 (CPU P50) | `L = 64` Wall Min / **P50** / P90 (CPU P50) | `L = 128` Wall Min / **P50** / P90 (CPU P50) | 备注 |
|---|---:|---:|---:|---:|---|
| `1T` | `109.75 ms` / `64.35 ms` | `2.96` / **`3.14`** / `3.41 ms` (`3.14 ms`) | `6.14` / **`6.54`** / `6.87 ms` (`6.53 ms`) | `13.37` / **`13.90`** / `14.13 ms` (`13.84 ms`) | 首次冷页缓存加载 |
| **`2T`（推荐）** | **`34.20 ms`** / `34.06 ms` | `2.47` / **`2.59`** / `2.70 ms` (`4.28 ms`) | `4.21` / **`4.67`** / `4.81 ms` (`8.17 ms`) | `8.59` / **`9.01`** / `9.13 ms` (`16.56 ms`) | **实时窗口 `<5 ms`，P90 极稳** |
| `4T` | `32.18 ms` / `32.10 ms` | `2.20` / **`2.34`** / `2.48 ms` (`5.49 ms`) | `3.43` / **`3.80`** / `3.99 ms` (`9.84 ms`) | `5.84` / **`6.46`** / `6.65 ms` (`19.02 ms`) | 多核吞吐最高，CPU 核时略增 |

### 6.2 纯 Swift 分词器、进程内存占用与 6L vs 4L 消融对照
- **纯 Swift `SPUnigramTokenizer`（`28,000` 词表）**：加载耗时 `149.13 ms`（`vocab.tsv` `668.1 KiB`），跨 `en/zh/th/de/ru/ar` 6 语样本 200 轮均值分词 **`56.8 µs`**，`spansValid = true`（`100%` 零改写及泰语/阿语 `\p{M}` 安全）。
- **进程物理内存（`/usr/bin/time -l`）**：
  - 最终 `punct_12lang_6l_int8.onnx` 全矩阵（连续创建并跑完 `T=1, 2, 4` × `L=32, 64, 128` 全部 9 组 + 分词器）：**Peak Memory Footprint = `86,737,568 B`（`82.72 MiB` ≈ `82.7 MiB`）**，Max RSS = `110,673,920 B`（`105.55 MiB`）；
  - 训前同构单会话隔离探针（`--single`，单 Session `T=2, L=64`）：
    - `proto_6l_28k_int8.onnx`（`21.59 MiB`）：Peak Memory Footprint **`71.33 MiB`** / Max RSS `87.00 MiB`；
    - `proto_4l_28k_int8.onnx`（`18.15 MiB`）：Peak Memory Footprint **`61.13 MiB`** / Max RSS `76.78 MiB`。
  - **层数取舍**：4 层相对 6 层仅省 `3.44 MiB` 磁盘与 `10.2 MiB` 物理内存，而 6 层在 `2T L=64` 已达 `4.67 ms`（远低于听译预算），故正式蒸馏锁定 **6 层**。
- **端侧共存评估**：相比 `BEL-416` 端侧 LLM（`331–934 MB` 磁盘、`737–1,470 MB` 峰值内存），本模型仅需 **`+21.63 MiB` 磁盘 / `+~71–83 MiB` 运行时内存**，与 `v1.24.0` 现网听译栈（`ECAPA 70 MB + VAD/SmartTurn 45 MB + Apple SA 20 MB / SenseVoice 360 MB`）在 Mac、iPad 乃至 4–6 GB iPhone 上均具备良好共存余量（仍需物理 iPhone 真机实录确认）。

---

## 7. 局限、下一步晋升门禁与治理路线

当前模型登记为 **`spike`**（[`models/punct-12lang-minilm.md`](../../../../models/punct-12lang-minilm.md)），**不直接写入 `app/device-models.config.js` 或 Swift 生产代码**。若要晋升为生产可选/内置端侧组件，须按序闭环以下 4 项：

1. **修复两处已知模型短板（v2 迭代）**：
   - 词表层面：将中/粤常用裸单字（GB2312/繁中高频表）与泰语高频字块强制纳入词表（或扩至 `32k`），把 `zh/yue/th` `dev <unk>` 从 `5.61%/5.28%/1.90%` 压回 `<0.1%`，重点补齐 `M2` 中文去标点（`33.3%`）与有标点过切；
   - 语料层面：补充欧语/俄语/粤语商用干净自然问句与非英语缩写负样本，拉升 `QMARK` 准确率（当前 `62.5%` / `ru 0%`）并将残余缩写误切从 `12.8%` 压至 `<3%`。
2. **领域设计文档先行与架构人审（强制门禁）**：
   - 先更新 [`docs/domain-design.md`](../../../domain-design.md) **§2.4**（端侧转写/辅助模型清单与内存共存契约）与 **§2.9**（听译 cascade 分句路径：定义端侧神经标点/句界前置器与现有 `model` / `legacy` 路的关系边界），通过人类架构评审后方可改动生产代码或 `app/device-models.config.js`。
3. **真实 ASR 端到端链路与真机验收**：
   - 在真实 `Apple SpeechAnalyzer` / `SenseVoice v4` / `Whisper v1` 输出流上完成 `R1` / `R2` 端到端静默回归 + 物理 iPhone 实录内存/发热/时延测量 + 人工双盲语义抽检（消除 `semanticHumanReview = 0` / `qualityPass = false`）。
4. **分发与合规**：
   - 按 `app/device-models.config.js` 规范走三源镜像 + 双域中继（`api.belliedmonkey.cc` / `api.belliedmonkey.com`）与 SHA-256 校验；模型及词表均不含任何中国版禁用品牌串。

---

## 8. 复现命令与产物校验

以下所有命令均在仓库根目录（或隔离 worktree 根目录）执行：

```bash
# 1. 商用许可与合规门禁校验
python3 eval/colab/check_license.py eval/colab/manifests/bel463-punct-12lang-train.json
node test/colab-license-gate.test.js

# 2. 复现真实 app/listen-core.js 规则基线（M2 P_SEG + Punct-Stress-12Lang）
python3 eval/colab/bel463/punct_eval.py \
  --stress eval/colab/bel463/punct_stress_12lang.json \
  --m2 eval/bench/datasets/model-mt-public-v1.json \
  --out .local/w3t3-work/rule_baseline.json

# 3. 本地零网络端到端冒烟（验证分词/蒸馏/ONNX 导出/解码不变量）
python3 eval/colab/bel463/train_punct_12lang_colab.py --smoke --out-dir .local/w3t3-work/smoke_out

# 4. Colab L4 正式 3 阶段训练、蒸馏、校准与 INT8 导出（纯 FP32 主权重）
python3 eval/colab/bel463/train_punct_12lang_colab.py \
  --student-layers 6 --vocab-size 28000 \
  --m2-path eval/bench/datasets/model-mt-public-v1.json \
  --stress-path eval/colab/bel463/punct_stress_12lang.json \
  --out-dir .local/w3t3-work/trained_out

# 5. Apple Silicon 原生 Swift onnxruntime.xcframework 1.28.2 编译与实测
swiftc -O -parse-as-library \
  -module-cache-path /tmp/swift-modcache-bel463 \
  -F app/native/vendor/onnxruntime-libs/macos/onnxruntime.xcframework/macos-arm64_x86_64 \
  -framework onnxruntime -framework Foundation -lc++ \
  -Xlinker -rpath -Xlinker "$PWD/app/native/vendor/onnxruntime-libs/macos/onnxruntime.xcframework/macos-arm64_x86_64" \
  eval/colab/bel463/verify_macos_punct.swift \
  -o .local/w3t3-work/verify_macos_punct

/usr/bin/time -l .local/w3t3-work/verify_macos_punct \
  --bench .local/w3t3-work/trained_out/punct_12lang_6l_int8.onnx \
  --vocab .local/w3t3-work/trained_out/vocab.tsv \
  --lengths 32,64,128 --threads 1,2,4
```

- **模型二进制产物（未入库，存于本地 `.local/w3t3-work/trained_out/`）**：
  - `punct_12lang_6l_int8.onnx`（`22,676,295 B` / `21.63 MiB`）：SHA-256 `f646c765908020f94c9f0c2ebc5b0750af7217ff7a5300e6ea27cb9a251cf695`
  - `vocab.tsv`（`684,115 B` / `668.1 KiB`）：SHA-256 `4d0eba84583db0f534d7f5950700cc7413d8688e927014d9c9f0b04088a07316`
- **归档文件校验**：见同目录 [`MANIFEST.json`](MANIFEST.json)、[`result.json`](result.json) 与 [`SHA256SUMS`](SHA256SUMS)。
