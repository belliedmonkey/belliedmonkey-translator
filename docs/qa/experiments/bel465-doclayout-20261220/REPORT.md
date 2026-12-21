# BEL-465：商用干净端侧文档版面分析与阅读顺序恢复（Egret-Medium L2-SP 微调 + CoreML W8A16 实测报告）

> **Linear**：`BEL-465`（Wave 3 Track 5）｜**日期**：`2026-12-20`｜**口径**：`self-measured`（研究 `spike`，未合入出货注册表）
> **硬件与花费**：Colab Ultra `NVIDIA L4`（10 轮 L2-SP 微调共 `258.9 s ≈ 4.3 min`）｜本机复测：`Apple M2 Pro (macOS)` 真实 Apple Vision `.accurate` OCR + 原生 Swift `CoreML` / `onnxruntime 1.28.2`｜**`cashUsd = 0.00`**｜**`freeGrantUsd = 0.00`**
> **合规与诚实边界**：全链路 `Apache-2.0` 模型（`PP-DocLayout-S/M`、`ds4sd/docling-layout-egret-medium`）+ `CC0-1.0` 自建零泄漏合成语料（两份许可清单均 PASS `eval/colab/check_license.py`，零 `AGPL-3.0` / `OpenRAIL-M` / `CC-BY-NC-ND` / `Unknown` / 闭源蒸馏 / 用户私有数据）；**`semanticHumanReview = 0`、`qualityPass = false`、`compositeScore = null`**。

---

## 0. 一句话核心结论

我们针对 `BM-Docs D2` 拍照/PDF 翻译中现网 **1D 纵缝启发式** 在 3 栏、跨栏表/公式、日文纵排侧栏与暗色 IDE 代码页上的结构性失效，完成了商用许可审计、3 款 `Apache-2.0` 基座零样本横评、2 项关键端侧工程修复（静态冻结 `DFineSinePositionEmbedding` 消除 ORT `1.28.2` 缺失 `Cos(7)` 崩溃；原生 CoreML `CPU_AND_GPU` 避开 ANE `grid_sampler_2d` 分区退化）、以及基于 120 页严格零泄漏 `CC0-1.0` 合成集（`1,819` 框）的 Colab L4 10 轮 `L2-SP` 微调：

1. **首选端侧候选：`FT CoreML W8A16 Linear`（`19.35 MB`，`weight.bin 18.89 MB`，iOS 18 `MLProgram`，`ComputeUnits = CPU_AND_GPU`）**：
   - **速度与体积达标**：Apple M2 Pro 原生 Swift `MLModel`（`warmup=5, runs=40`）实测稳态 **`P50 = 24.38 ms/page`（`<= 25 ms`）**、`P90 = 25.43 ms`、编译 `221.72 ms`、冷加载 `597.01 ms`（较含 ANE 的 `ALL`/`CPU_AND_NE` `13.1–13.2 s` 提速 **22×**）、峰值 RSS `283.58 MB`（`footprint 242.49 MB`）、`0 NaN`。
   - **34 图真实 Apple Vision 精度跃升**：在 12 页未见压力集（`187` 框）上 **`mAP@0.5` 从 `90.05%`（ONNX QInt8 `86.17%` / FP32 `89.85%`）→ `99.99%`**；**`Code AP@0.5` 从 `20.00%`（ONNX QInt8）/`33.33%`（CoreML W8A16 ZS）→ `100.0%`**（`Code Recall 20.0% → 100.0%`）；**`Formula`、`Table`、`Title`、`Figure`、`Header`、`Footer`、`Caption` 全达 `100.0%` AP@0.5 & Recall**；页眉页脚精确率 **`100.0%`**（剥离 `42/43`）。
   - **零正文误删（`UX-12`）**：12 页压力集原始检测器正文误删从 `1.389% → 0.000%`，管线级正文行与锚点误删 **`0.000%`**；`D2b` 12/12 正文哨兵保留率 **`100%`（`0.000%` 误删）**；`D2a` 20 图阅读顺序保持 **`96.91%`**（`en_two_col 100%`、`dark_code 100%`，与零样本一致）。
   - **阅读顺序大幅超越 1D 启发式**：12 页未见压力集 OCR 阅读顺序从 1D 基线 **`87.05%`（`3/12` 严通）→ `98.92%`（`8/12` 严通；区域级 `99.05%`、`9/12` 严通）**。
2. **跨平台/非 Apple Silicon 备选：`FT ONNX QInt8`（`20.97 MB`）**：
   - 保持 `Formula Recall / AP@0.5 = 100.0%`、`Table AP@0.5 = 100.0%`、`Header/Footer Precision = 100.0%`、`Code Recall = 100.0%`（`Code AP@0.5 = 96.67%`）、`mAP@0.5 = 98.75%`、压力集阅读顺序 `99.10%`（`9/12` 严通）；但 Apple Silicon CPU 下 ORT `1.28.2` 4 线程 `P50 = 437.78 ms`（2 线程 `750.72 ms`），明显慢于原生 CoreML `CPU_AND_GPU`。
   - **重要避坑**：ONNX 动态无符号量化 **`QUInt8`（`20.98 MB`）** 在 Phase 1 零样本与 Phase 3 微调后均出现 **`Formula Recall 100% → 75.0%`** 塌陷，禁止作为出货格式。
3. **当前裁定：`spike`**（不改出货注册表）：属于纯版面/几何边界模型（非翻译模型，符合 2026-12-19 端侧路线），但在晋升生产前仍须完成真实 iPhone/iPad 真机实测、修复 3 处细微后处理边界（见 §6），并更新 `docs/domain-design.md` 与 `docs/interaction-spec.md` 通过人工评审。

---

## 1. 问题定义：`BM-Docs D2` 与 1D 纵缝启发式的失效边界

在 Wave 3 `BEL-399` / `BEL-430` 修复 `PROD-D2-01` 与 `PROD-D2-03` 后，现网 `app/quick-core.js`（`HandoffCore.assembleLines` / `detectTwoColumns`）已能通过 1D 水平纵缝启发式正确处理洁净双栏（`D2a en_two_col 100%`、`4/4` 严通）。但 1D 纵缝启发式存在本质几何盲区——在真实复杂文档/截图上系统性失效：

| 失效场景（`BEL-465` 12 页未见压力集） | 1D 启发式实测 RO（可读 / 全锚点） | 根因 |
|---|---:|---|
| 英文 3 栏论文 (`stress-01-en-3col-paper`) | `75.82%` / `75.82%` | 1D 启发式仅支持单纵缝 2 栏拆分，3 栏交错 |
| 中文 3 栏报刊 (`stress-05-zh-3col-newspaper`) | `90.11%` / `90.11%` | 3 栏 + 顶栏通栏标题破坏单一纵缝假设 |
| 中文双栏 + 图注/表格 (`stress-04-zh-2col-caption-fig`) | `75.76%` / `75.76%` | 跨栏图/表与栏内图注打断垂直投影空白 |
| 双栏跨栏宽表 + 显示公式 (`stress-03`, `stress-09`) | `96.70%/73.33%` · `82.22%/40.66%` | 无语义公式/表格区域识别，公式符号碎片混入正文译文 |
| 日文纵排侧栏 + 横排正文 (`stress-06`) | `91.11%` / `62.12%` | 纵排汉字单字行与横排主栏 y 坐标交叠 |
| 暗色分屏 IDE 代码 + 文档 (`stress-07`) | `57.14%` / `57.14%` | 左文件树/代码区 + 右说明面板，无法区分代码保护区与正文 |
| 密集页眉/页脚贴边 (`stress-11`) | `78.79%` / `78.79%` | 无语义 `header/footer` 识别，`D2b` 仅剥 `1/3`，噪音直接送译 |
| **12 页压力集总计** | **`87.05%`（严通 `3/12`） / `79.23%`** | **缺少端侧视觉版面区域语义与递归 2D 排序** |

端侧轻量版面检测器 + `XY-Cut++` 递归阅读顺序恢复 + `UX-12` 护栏页眉/页脚剥离，旨在以 **`<= 25 ms/页`、`< 25 MB` 磁盘、`$0` 离线隐私不离机** 的代价彻底补齐上述结构短板，同时为 `.katex`/公式与代码块提供原生区域边界信号。

---

## 2. 商用许可审计与严格零泄漏 120 页合成训练集

### 2.1 商用许可前置审计（`eval/colab/check_license.py`）

严格对照 `eval/colab/license-policy.json`（目标 `commercial_shippable`、`china_compatible = true`、`contains_user_data = false`）：

| 制品（模型 / 数据集） | 原始许可 | 审计结论 | 理由 |
|---|---|---|---|
| `DocLayout-YOLO` | `AGPL-3.0` | **硬拒** | 强传染性条款与 App Store 商业分发不兼容 |
| `Surya` | `Modified OpenRAIL-M` | **硬拒** | 商业营收上限与附加限制条款，非宽松商用干净许可 |
| `M6Doc` | `CC-BY-NC-ND-4.0` | **硬拒** | 禁止商用且禁止衍生模型训练 |
| `CDLA` | `Unknown` | **硬拒** | 无明确商用许可声明，命中门禁黑名单 |
| `PaddlePaddle/PP-DocLayout-S` | `Apache-2.0` | **通过（Phase 1 基座）** | 商用干净，`4.69 MB` FP32 (`480×480`) |
| `PaddlePaddle/PP-DocLayout-M` | `Apache-2.0` | **通过（Phase 1 基座）** | 商用干净，`22.40 MB` FP32 / `11.50 MB` FP16 (`640×640`) |
| IBM `ds4sd/docling-layout-egret-medium` | `Apache-2.0` | **通过（首选微调基座）** | 商用干净，HF `DFineForObjectDetection`，17 类原生含 `code`/`formula`/`table`/`page_header`/`page_footer` |
| `BM-Docs D2a/D2b` & 12 页压力集 | `CC0-1.0` | **通过（仅评测，严禁入训）** | 自建无头 Chrome CDP 渲染，像素级 DOM GT |
| `BEL-465` 120 页合成训练集 | `CC0-1.0` | **通过（Phase 2 训练集）** | 自建无头 Chrome CDP 生成，严格零泄漏校验 |
| `DocBank`（可选清单登记） | `CC-BY-4.0` | **通过（清单备案，本轮未启用）** | 宽松署名商用许可；本轮纯靠 120 页高针对性合成集 + `L2-SP` 已达标 |

两份运行清单 [`eval/colab/manifests/bel465-doclayout-eval.json`](../../../../eval/colab/manifests/bel465-doclayout-eval.json) 与 [`eval/colab/manifests/bel465-doclayout-train.json`](../../../../eval/colab/manifests/bel465-doclayout-train.json) 均直接通过 `python3 eval/colab/check_license.py` 与 `test/colab-license-gate.test.js`。

### 2.2 120 页严格零泄漏 Chrome CDP 合成训练集（`1,819` 框）

由 [`eval/colab/bel465/generate_train_synth.js`](../../../../eval/colab/bel465/generate_train_synth.js) 通过无头 Chrome CDP 渲染并通过 DOM `getBoundingClientRect()` 采集像素精确框（全程不接触 34 页评测文本、模板与样式 ID）：

- **5 大目标场景桶（总计 120 页）**：
  - `code_ide_docs`：**40 页**（暗/亮 IDE 分屏、终端 CLI、双栏短代码块 1–4 行，直击 Egret 零样本 `Code Recall 20%` 短板）
  - `math_academic`：**25 页**（`.katex` / STIX 显示公式 + 双栏/三栏论文与小角度倾斜）
  - `cjk_en_tables`：**25 页**（中/英/日 2–3 栏 + 跨栏表格 + SVG 图表 + 图注）
  - `ja_vertical_rl`：**15 页**（日文 `writing-mode: vertical-rl` 侧栏 + 横排正文与倾斜）
  - `boundary_antidrop`：**15 页**（中/英/日贴边正文、无页眉/无页脚/极窄间隙对抗样本，严守 `UX-12` 防正文误删）
- **9 类标注框分布（总计 `1,819` 框）**：`text 574` · `title 388` · `header 228` · `footer 219` · `code 149` · `formula 117` · `caption 72` · `table 47` · `figure 25`。
- **自动防泄漏与中国合规审计**（对照全部 34 页评测文本 `evalTextsChecked = 314`）：
  - **`exactHits = 0`**（精确句子零重合）
  - **`shingleHits = 0`**（n-gram 重叠零命中）
  - **`brandHits = 0`**（零境外禁用品牌词命中）

---

## 3. 关键工程修复与端侧推理性能实测（Apple M2 Pro）

### 3.1 修复一：静态冻结 `DFineSinePositionEmbedding` 根治 ORT `1.28.2` 缺失 `Cos(7)` 算子

在 Phase 1 原生 Swift 验证（[`eval/colab/bel465/verify_macos_doclayout.swift`](../../../../eval/colab/bel465/verify_macos_doclayout.swift) 链接 App 内置 `onnxruntime.xcframework` `1.28.2`）中，直接导出的 `Egret-Medium` ONNX（FP32 / FP16 / QInt8 / QUInt8 全部 9 组运行）均在 `CreateSession` 阶段直接报错退出：

```text
ORT ERROR [CreateSession]: Could not find an implementation for Cos(7) node with name '/model/model/encoder/aifi.0/position_embedding/Cos'
```

**根因与修复**：`DFineSinePositionEmbedding` 在固定 `640×640` 输入下生成的是完全确定的常量 2D 正弦位置张量，但默认追踪会把 `torch.cos`/`torch.sin` 导出为动态算子，而移动端裁剪版 ORT `1.28.2` 未编译 `Cos(7)` kernel。我们在 [`eval/colab/bel465/train_doclayout_colab.py`](../../../../eval/colab/bel465/train_doclayout_colab.py) 与 [`eval/colab/bel465/export_coreml_egret.py`](../../../../eval/colab/bel465/export_coreml_egret.py) 中通过 `freeze_static_pos_embeddings()` 捕获前向输出并替换为常量缓冲区 `StaticPosEmbed`：

- ONNX 与 CoreML MIL 图中动态 `Cos`/`Sin` 算子数降为 **`0`**（`cos_sin_ops = {}`）；
- 与原 PyTorch 模型数值对齐：`trace_max_box_diff = 2.8e-6`、`trace_max_logit_diff = 6.28e-5`；
- App 内置 `onnxruntime.xcframework` (`1.28.2`) 与 Apple `CoreML` 均 100% 正常加载推理。

### 3.2 修复二：原生 CoreML `CPU_AND_GPU` 避开 ANE `grid_sampler_2d` 分区退化

**根因**：检查编译后的 CoreML 模型算子可见，D-FINE 可变形注意力解码器包含 **12 个 `grid_sampler`（`grid_sampler_2d` / MIL `resample`）算子**。Apple Neural Engine（ANE）不原生支持该算子；当使用 ORT CoreML EP（`MLProgram/ALL`）或原生 CoreML 启用 ANE（`ALL` / `CPU_AND_NE`）时，CoreML 编译器被迫把计算图切成数十个碎片子图并在 ANE ↔ CPU/GPU 之间高频拷贝 IOSurface，引发 **`10–18 s` 冷编译** 与 **严重推理退化**（如 ORT CoreML EP 下 `Egret INT8-U` 飙至 `311.50 ms` / 最大 `564.21 ms` / `RSS 1,104 MB`、`PP-DocLayout-M FP32` 飙至 `574.55 ms` / `P90 637.39 ms`、`PP-DocLayout-S` 飙至 `2,238.03 ms`；原生 CoreML `CPU_AND_NE` 退化至 `180.22 ms` 与 `13.21 s` 冷加载，甚至慢于纯 CPU）。

将原生 Apple CoreML `MLModelConfiguration.computeUnits` 显式设为 **`CPU_AND_GPU`**（完全绕过 ANE 分区，让 `grid_sampler_2d` 与卷积/线性层在同一 Metal GPU 管线连续执行）后，延迟与冷加载同时骤降：

| 候选模型与运行时配置（Apple M2 Pro, `stress-03` `1160×1560` → `640²`/`480²`） | 磁盘体积 | 冷加载 (ms) | 稳态 P50 (ms) | 稳态 P90 (ms) | 峰值 RSS / Footprint | 备注 / 对齐状态 |
|---|---:|---:|---:|---:|---:|---|
| `PP-DocLayout-S FP32` · ORT `1.28.2` CPU 4T (`480²`) | `4.69 MB` | `44.7` | `33.90` | `41.29` | `105.0 MB` / — | 精度不足（`mAP 65.31%`、无 `code`） |
| `PP-DocLayout-S FP32` · ORT `1.28.2` CoreML EP (`ALL`) | `4.69 MB` | `38,767.3` | `2,238.03` | `3,499.42` | `153.1 MB` / — | **严重分区退化**（较 CPU 慢 `66×`） |
| `PP-DocLayout-M FP32` · ORT `1.28.2` CPU 4T (`640²`) | `22.40 MB` | `53.2` | `142.78` | `149.80` | `317.2 MB` / — | `mAP 66.77%`、无 `code` |
| `PP-DocLayout-M FP32` · ORT `1.28.2` CoreML EP (`ALL`) | `22.40 MB` | `15,246.9` | `574.55` | **`637.39`** | `1,167.8 MB` / — | **严重分区退化**（`max 1,218 ms`） |
| `PP-DocLayout-M FP16` · ORT `1.28.2` CPU 4T / CoreML EP | `11.50 MB` | `75.4` / `9,511` | `131.05` / `320.45` | `153.55` / `377.47` | `315` / `1,205 MB` | CoreML EP 反慢 `2.4×` |
| `Egret FT FP32` · ORT `1.28.2` CPU 4T（冻 `Cos` 后） | `75.25 MB` | `166.5` | `228.28` | `229.62` | — | 体积过大；2T 为 `392.61 ms` |
| `Egret ZS FP32` / `FP16` · ORT CoreML EP (`ALL`) | `75.25` / `38.53 MB` | `18,246` / `18,234` | `50.11` / `34.66` | `75.14` / `38.90` | `507` / `634 MB` | 冷编译 `18.2 s` 不可接受 |
| `Egret FT QUInt8` · ORT `1.28.2` CPU 4T / CoreML EP(ZS) | `20.98 MB` | `216.2` / `9,788` | `175.79` / `311.50` | `178.29` / `380.46` | — / `1,104 MB` | **禁选**：公式召回跌至 `75.0%` |
| `Egret FT QInt8` · ORT `1.28.2` CPU 4T / 2T（跨平台备选） | `20.97 MB` | `292.4` / `243.1` | `437.78` / `750.72` | `438.58` / `753.82` | — | 保公式 `100%`；纯 CPU 延迟偏高 |
| `Egret ZS W8A16 Linear` · CoreML iOS18 `CPU_AND_NE` | `19.35 MB` | **`13,206.7`** | `180.22` | `200.32` | — | ANE `grid_sampler_2d` 分区退化 |
| `Egret FT W8A16 Linear` · CoreML Swift `CPU_ONLY` | `19.35 MB` | `2,809.1` | `168.46` | `189.75` | — | 甚至快于 `CPU_AND_NE` |
| `Egret ZS W8A16 Linear` · CoreML iOS18 `ALL` | `19.35 MB` | **`13,111.5`** | `40.06` | `41.00` | — | 含 ANE 仍触发 `13.1 s` 冷编译 |
| `Egret ZS W8A16 Palettize` · CoreML iOS18 `CPU_AND_GPU` | `19.37 MB` | `602.6` | `27.13` | `28.31` | — | **否决**：对齐跌至 `55/78`（`minIoU 0.746`） |
| `Egret ZS W8A16 Linear` · CoreML **iOS16** `CPU_AND_GPU` | `19.48 MB` | `742.6` | `61.82` | `66.54` | — | iOS16 `constexpr_affine_dequantize` 较慢（同目标 FP16 `38.35 MB` 为 `23.11 ms`） |
| **`Egret FT FP16` · 原生 Swift CoreML `CPU_AND_GPU`** | `38.23 MB` | `630.2`（编 `202.3`） | **`21.42`** | **`21.84`** | **`152.8` / `163.5 MB`** | `52/52` 对齐（`boxDiff 0.00064`、`0 NaN`） |
| **`Egret FT W8A16 Linear` · 原生 Swift CoreML `CPU_AND_GPU`（首选）** | **`19.35 MB`** | **`597.0`**（编 `221.7`） | **`24.38`** | **`25.43`** | `283.6` / `242.5 MB` | **`<= 25 ms` 达标**，`51/52` 对齐（`boxDiff 0.00211`、`minIoU 0.898`、`0 NaN`） |

> 补充说明：在 Python `coremltools` 端到端顺序遍历 34 张真实不同尺寸页面（含 PIL 解码缩放 + CoreML 推理）时，`FT CoreML W8A16` 稳态 `P50 = 31.62 ms`、`P90 = 32.69 ms`、`0 NaN`；原生 Swift `MLModel` 纯推理稳态为 **`24.38 ms`**（`mean 24.50 ms`、`min 24.01 ms`、`max 26.08 ms`，`40` 次测量）。

---

## 4. Phase 2：Colab L4 10 轮 `L2-SP` 微调（4.3 min）

使用 [`eval/colab/bel465/train_doclayout_colab.py`](../../../../eval/colab/bel465/train_doclayout_colab.py) 在 Colab Ultra `NVIDIA L4` 上对 `ds4sd/docling-layout-egret-medium`（Apache-2.0）进行 10 轮 `L2-SP` 正则微调（`bf16`、`AdamW`、主干 `0.2× LR` + 余弦退火、`L2-SP` 锚定原始预训练权重防灾难性遗忘、随机 `±3°` 旋转与亮度/对比度/高斯模糊增强；验证综合分 `0.35·FormulaRec + 0.30·CodeRec + 0.20·TableRec + 0.15·HFPrec - 10·max(0, BodyFalseDrop - 0.5%)`）：

| Epoch | Train Loss | Formula Rec | Code Rec | Table Rec | HF Prec | Body False Drop | Val Score | 耗时 (s) |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 0 | `18.2267` | `100.0%` | `80.0%` | `100.0%` | `89.58%` | `2.778%` | `0.6966` | `28.1` |
| 1 | `13.6262` | `100.0%` | `80.0%` | `100.0%` | `100.00%` | `0.000%` | `0.9400` | `25.8` |
| **2** | `12.7487` | **`100.0%`** | **`100.0%`** | **`100.0%`** | **`100.00%`** | **`0.000%`** | **`1.0000`** | `25.7` |
| 3 | `11.8381` | `100.0%` | `80.0%` | `100.0%` | `100.00%` | `0.000%` | `0.9400` | `25.6` |
| 4 | `11.3949` | `100.0%` | `100.0%` | `100.0%` | `100.00%` | `0.000%` | `1.0000` | `25.4` |
| 5 | `11.3473` | `100.0%` | `80.0%` | `100.0%` | `100.00%` | `0.000%` | `0.9400` | `25.9` |
| 6 | `11.0405` | `100.0%` | `80.0%` | `100.0%` | `100.00%` | `0.000%` | `0.9400` | `25.7` |
| 7 | `11.0067` | `100.0%` | `100.0%` | `100.0%` | `100.00%` | `0.000%` | `1.0000` | `25.7` |
| 8 | `10.8535` | `100.0%` | `100.0%` | `100.0%` | `100.00%` | `0.000%` | `1.0000` | `25.5` |
| 9 | `10.8606` | `100.0%` | `100.0%` | `100.0%` | `100.00%` | `0.000%` | `1.0000` | `25.5` |

- **10 轮总训练时长**：**`258.9 s ≈ 4.3 min`**；第 2 轮即首次达成 `bestValScore = 1.0000` 并保留最优 checkpoint（后续 L2-SP 有效稳住泛化，未出现过拟合崩塌）。

---

## 5. 34 图真实 Apple Vision 完整 Before vs. After 对照

全部 34 张评测图均通过真实 macOS Apple Vision（`VNRecognizeTextRequest.accurate`）OCR 识别后喂入同一套 `eval/colab/bel465/bench_doclayout.py`（`XY-Cut++` + 受保护 `UX-12` 页眉/页脚剥离，置信度阈值 `0.35`）：

- **`D2a`**：20 张标准截图（`en_two_col` / `zh_print` / `ja_ui` / `tables_math` / `dark_code` 各 4 张，共 260 OCR 行）
- **`D2b`**：2 页无标签双栏中英 PDF（`@150 DPI`，12 个正文哨兵 + 3 处页眉/页码）
- **`Stress`**：12 页未见 CC0-1.0 复杂版面压力集（`stress_gt.json`，187 标注框）

### 5.1 全方案总对照表（Phase 1 基线/零样本 vs. Phase 3 微调后）

| 阶段 / 模型形态 | 体积 | `D2a` RO (`2col`/`code`) | `D2b` RO (`P1`/`P2`, HF剥离) | `Stress` OCR-RO (严通) | `Stress` 区域 RO | `mAP@0.5` | `Code` AP / Rec | `Formula` AP / Rec | `Table` AP / Rec | `HF` Prec (剥离) | `Stress` 原始 / 管线正文误删 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Baseline: 现网 1D 启发式** | `0 MB` | `96.91%` (`100`/`100`) | `90.0%` (`80`/`100`, `1/3`) | `87.05%` (`3/12`) | — | — | — | — | — | — | — / `0.000%` |
| `ZS PP-DocLayout-S FP32` | `4.69 MB` | `83.05%` (`80`/`100`) | `100.0%` (`100`/`100`, `2/3`) | `84.72%` (`4/12`) | `88.14%` | `65.31%` | `0.0%` / `0.0%` | `87.5%` / `87.5%` | `92.9%` / `85.7%` | `86.36%` (`36/43`) | `3.472%` / `1.235%` |
| `ZS PP-DocLayout-M FP32` | `22.40 MB` | `86.38%` (`80`/`100`) | `96.66%` (`93.3`/`100`, `1/3`) | `93.67%` (`8/12`) | `89.43%` | `66.77%` | `0.0%` / `0.0%` | `100.0%` / `100.0%` | `93.4%` / `71.4%` | `95.35%` (`37/43`) | `0.000%` / `0.000%` |
| `ZS PP-DocLayout-M FP16` | `11.50 MB` | `86.38%` (`80`/`100`) | `96.66%` (`93.3`/`100`, `1/3`) | `93.67%` (`8/12`) | `89.43%` | `66.76%` | `0.0%` / `0.0%` | `100.0%` / `100.0%` | `93.4%` / `71.4%` | `95.35%` (`37/43`) | `0.000%` / `0.000%` |
| `ZS Egret ONNX FP32` | `75.25 MB` | `96.91%` (`100`/`100`) | `100.0%` (`100`/`100`, `1/3`) | `98.55%` (`9/12`) | `98.07%` | `89.85%` | `33.33%` / `20.0%` | `100.0%` / `100.0%` | `100.0%` / `100.0%` | `95.83%` (`41/43`) | `1.389%` / `0.000%` |
| `ZS Egret ONNX QInt8` | `20.97 MB` | `96.91%` (`100`/`100`) | `100.0%` (`100`/`100`, `1/3`) | `99.10%` (`9/12`) | `99.42%` | `86.17%` | `20.00%` / `20.0%` | `100.0%` / `100.0%` | `100.0%` / `100.0%` | `100.0%` (`41/43`) | `0.000%` / `0.000%` |
| `ZS Egret ONNX QUInt8` | `20.98 MB` | `96.91%` (`100`/`100`) | `76.67%` (`86.7`/`66.7`, `1/3`) | `96.35%` (`7/12`) | `98.42%` | `85.66%` | `20.00%` / `20.0%` | `92.03%` / **`75.0%`** | `100.0%` / `100.0%` | `97.78%` (`40/43`) | `0.694%` / `0.000%` |
| `ZS Egret CoreML FP16` | `38.23 MB` | `96.91%` (`100`/`100`) | `93.34%` (`86.7`/`100`, `1/3`) | `98.55%` (`9/12`) | `98.07%` | `89.86%` | `33.33%` / `20.0%` | `100.0%` / `100.0%` | `100.0%` / `100.0%` | `95.83%` (`41/43`) | `1.389%` / `0.000%` |
| `ZS Egret CoreML W8A16` | `19.35 MB` | `96.91%` (`100`/`100`) | `100.0%` (`100`/`100`, `1/3`) | `99.10%` (`9/12`) | `98.78%` | `90.05%` | `33.33%` / `20.0%` | `100.0%` / `100.0%` | `100.0%` / `100.0%` | `95.92%` (`41/43`) | `1.389%` / `0.000%` |
| `FT Egret ONNX FP32` | `75.25 MB` | `94.41%` (`100`/`87.5`) | `93.34%` (`86.7`/`100`, `1/3`) | `98.92%` (`8/12`) | `99.05%` | `97.46%` | `80.00%` / `80.0%` | `97.22%` / `100.0%` | `100.0%` / `100.0%` | `100.0%` (`42/43`) | `0.000%` / `0.000%` |
| `FT Egret ONNX QUInt8` *(禁选)* | `20.98 MB` | `94.41%` (`100`/`87.5`) | `93.34%` (`86.7`/`100`, `1/3`) | `98.92%` (`8/12`) | `99.05%` | `99.38%` | `100.0%` / `100.0%` | `95.83%` / **`75.0%`** | `100.0%` / `100.0%` | `100.0%` (`41/43`) | `0.000%` / `0.000%` |
| **`FT Egret ONNX QInt8`（备选）** | `20.97 MB` | `94.41%` (`100`/`87.5`) | `93.34%` (`86.7`/`100`, `1/3`) | **`99.10%`** (`9/12`) | **`99.42%`** | `98.75%` | `96.67%` / `100.0%` | **`100.0%` / `100.0%`** | **`100.0%` / `100.0%`** | **`100.0%`** (`42/43`) | **`0.000%` / `0.000%`** |
| `FT Egret CoreML FP16` | `38.23 MB` | `94.41%` (`100`/`87.5`) | `93.34%` (`86.7`/`100`, `1/3`) | `98.92%` (`8/12`) | `99.05%` | `97.46%` | `80.00%` / `80.0%` | `97.22%` / `100.0%` | `100.0%` / `100.0%` | `100.0%` (`42/43`) | `0.000%` / `0.000%` |
| **`FT Egret CoreML W8A16`（首选）** | **`19.35 MB`** | **`96.91%`** (`100`/`100`) | `90.00%` (`80`/`100`, **`2/3`**) | `98.92%` (`8/12`) | `99.05%` | **`99.99%`** | **`100.0%` / `100.0%`** | **`100.0%` / `100.0%`** | **`100.0%` / `100.0%`** | **`100.0%`** (`42/43`) | **`0.000%` / `0.000%`** |

> 所有微调变体在 `D2b` 上的 12 个正文哨兵均为 **`12/12`（`0.000%` 误删）**；所有微调变体在 `Stress` 上的管线级行误删与锚点误删均为 **`0.000%`**。

### 5.2 12 页未见压力集 9 类细粒度检测对比（`ZS CoreML W8A16` → `FT CoreML W8A16`）

| 统一类别 | GT 框数 | `ZS CoreML W8A16` AP@0.5 / Rec | `FT CoreML W8A16` AP@0.5 / Rec | 变化 |
|---|---:|---:|---:|---:|
| `title` | `37` | `99.64%` / `100.0%` | **`100.00%` / `100.0%`** | `+0.36 pp` |
| `text` | `74` | `97.62%` / `97.30%` | **`99.87%` / `100.0%`** | `+2.25 pp`（精确率 `66.1% → 90.2%`） |
| `table` | `7` | `100.00%` / `100.0%` | **`100.00%` / `100.0%`** | 持平满分 |
| `formula` | `8` | `100.00%` / `100.0%` | **`100.00%` / `100.0%`** | 持平满分 |
| `figure` | `3` | `100.00%` / `100.0%` | **`100.00%` / `100.0%`** | 持平满分（精确率 `75% → 100%`） |
| `header` | `24` | `99.83%` / `100.0%` | **`100.00%` / `100.0%`** | `+0.17 pp`（精确率 `92.3% → 100%`） |
| `footer` | `19` | `100.00%` / `100.0%` | **`100.00%` / `100.0%`** | 持平满分（精确率 `82.6% → 100%`） |
| `caption` | `10` | `80.00%` / `80.00%` | **`100.00%` / `100.0%`** | **`+20.00 pp`** |
| `code` | `5` | `33.33%` / `20.00%` | **`100.00%` / `100.0%`** | **`+66.67 pp`（Rec `+80.0 pp`）** |
| **宏平均 `mAP@0.5`** | **`187`** | **`90.05%`** | **`99.99%`** | **`+9.94 pp`** |

---

## 6. 诚实披露：3 处细微发现与工程边界

遵循项目诚实口径规范（`SUP-13`），逐条记录微调复测中暴露的 3 处细微发现与 1 处置信度边界：

1. **发现 1：`D2a` 4 行剥离实为 4 张 IDE 窗口顶栏（零正文误删）**
   - `D2a` 总剥离行数从零样本 `1/260 (0.385%)` 升至微调后 `4/260 (1.538%)`。逐图核对证实，**全部 4 行均来自 `dark_code` 桶 4 张截图最顶部的窗口标题栏**（VS Code、macOS Terminal、Xcode、Dark Console），属于真正的非正文窗口 UI 装饰，而非正文或代码内容。20 张 `D2a` 图片的**正文锚点缺失数全为 `0`**，其余 4 个非 `dark_code` 桶的剥离行数为 **`0`**。
   - 同时观察到：**`FT CoreML W8A16`** 在 `dark_code` 桶保持 **`100.0%`** 阅读顺序（`D2a` 总 RO **`96.91%`**，与零样本完全持平），而 `FT ONNX FP32/QInt8` 与 `FT CoreML FP16` 在 `ocr-code-01` 上降为 `50.0%`（拉低 `dark_code` 至 `87.5%`、`D2a` 至 `94.41%`），原因是它们输出了大小嵌套的重复 `code` 框，而现行 `bench_doclayout.py` 仅用 `IoU >= 0.70` 去重，未按嵌套包含率（`intersection / min_area >= 0.85`）合并。
2. **发现 2：`D2b P1` 1px 标题排序属于 `XY-Cut++` 后处理边界条件**
   - `D2b P2`（中文）在全部微调变体上保持 **`100.0%` 严通**，两页正文哨兵保留 **`12/12`（`0.000%` 误删）**。
   - 在 `D2b P1`（英文）上，`FT CoreML W8A16` 正确剥离了顶部页眉 `BM-Docs D2b Two-Column Untagged Benchmark`（页眉页脚剥离率从 `1/3 → 2/3`），且把正文精确切为 `LEFT_A → LEFT_B → RIGHT_A → RIGHT_B`。但该测试页只占页面上半部分，居中页码 `"1"` 位于 `y = 554..579`（约整页高度 `34%` 处，未触发底部 `11.5%` 页边距白名单保护带）从而被保留并阻断全局纵向 X-cut；`XY-Cut++` 退而横向切出顶部标题带并按 `(y1, x1)` 排序时，右栏标题 `Section 1.2 (y1 = 165)` 比左栏标题 `Section 1.1 (y1 = 166)` 仅高 **1 px**，导致 P1 RO 记为 `80.0%`（CoreML W8A16）/ `86.67%`（ONNX FP32/QInt8 & CoreML FP16）。这证实问题在 **`XY-Cut++` 行带排序容差与半页文档页脚相对坐标判定**，而非检测模型退化。
3. **发现 3：ONNX 动态 `QUInt8` vs `QInt8` 公式召回差异（严禁 `QUInt8` 上线）**
   - 无论零样本还是微调后，ONNX 无符号动态量化 `QUInt8`（`egret_medium_ft_int8.onnx`，`20.98 MB`）均出现 **`Formula Recall 100.0% → 75.0%`**（漏检 2/8 公式，尽管其 `mAP@0.5 = 99.38%` 且 ARM64 CPU 4T 推理仅 `175.79 ms`）。相比之下，**ONNX 有符号 `QInt8`（`20.97 MB`）** 与 **原生 Apple CoreML `W8A16 Linear`（`19.35 MB`）** 均 100% 保持 `Formula Recall = 100.0%` 与 `Formula AP@0.5 = 100.0%`。
4. **附加观测（`stress-03` 低置信度跨栏框）与尚未覆盖边界**：
   - 在 `stress-03` 上，`FT CoreML W8A16` / `FT ONNX FP32` 产出一个 `score = 0.41`（刚过 `conf_thr = 0.35`）的跨栏公式框 `[137, 231, 1095, 288]`，短暂触发顶部双栏横向切片（`stress-03` RO `97.8%` vs `FT ONNX QInt8` `100.0%`），接入生产时可把跨栏切分/公式门槛微调至 `0.45`。
   - **诚实未覆盖项**：`semanticHumanReview = 0`、`qualityPass = false`；尚未在物理 iPhone / iPad 上实测 CoreML `W8A16 Linear` 延迟、温控与 Jetsam 共存峰值；尚未在真实用户拍照扫描 PDF（非合成渲染）上做端到端人工盲审。

---

## 7. 晋升路径与治理要求

- **当前状态**：`models/doclayout-egret-medium.md` 登记为 **`spike`**，本分支**零修改** `app/device-models.config.js`、`build/providers.config.js`、`eval/colab/license-policy.json` 与生产 Swift/JS 代码。
- **晋升至生产出货前必须依次满足**：
  1. **领域设计与交互规约先过人审**：更新 `docs/domain-design.md`（端侧版面引擎边界、`XY-Cut++` 后处理契约、iOS 16–18 分级包策略与内存共存预算）与 `docs/interaction-spec.md`（文档/拍照翻译中页眉页脚过滤与公式/代码块保护规则），并通过人工评审；
  2. **修复两项后处理细节并补门禁**：在 `XY-Cut++` 中引入行带 `y` 容差聚类（解决 `1px` 左右标题颠倒）与嵌套框包含率去重（解决 `ocr-code-01` 嵌套 `code` 框）；
  3. **物理真机实测与真实拍照扫描集验证**：在 iPhone（含 iOS 16–18）与 iPad 上实测 `W8A16 Linear` / `FP16` 延迟、内存与真实手机拍纸面/PDF 表现并过 `verify-app` 验收；
  4. **遵循跨仓先发中继顺序**：完成双源镜像与双域下载中继回读校验后，再落 `app/device-models.config.js`。

---

## 8. 可复现脚本与产物清单

- **许可门禁清单**：`eval/colab/manifests/bel465-doclayout-eval.json`、`eval/colab/manifests/bel465-doclayout-train.json`
- **评测与合成脚本**：`eval/colab/bel465/generate_stress_layout.js`、`eval/colab/bel465/generate_train_synth.js`、`eval/colab/bel465/bench_doclayout.py`
- **训练与导出脚本**：`eval/colab/bel465/train_doclayout_colab.py`、`eval/colab/bel465/export_coreml_egret.py`、`eval/colab/bel465/verify_macos_doclayout.swift`
- **本归档目录文件**：`REPORT.md`、`result.json`、`MANIFEST.json`、`SHA256SUMS`（权重与 PNG 保留在未提交的 `.local/w3t5-work/`，绝不入仓）。
