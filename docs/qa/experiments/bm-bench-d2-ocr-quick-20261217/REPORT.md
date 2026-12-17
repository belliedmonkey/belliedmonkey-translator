# BM-Bench v2 Wave 3 · BM-Docs D2 (OCR / 中文双栏与术语一致性) & BM-Quick Q1 (Mac 快译 / 剪贴板 / iPhone 系统翻译) 实测报告（`BEL-399`）

- **实验编号**：`bm-bench-d2-ocr-quick-20261217`
- **关联工单**：`BEL-399`（涵盖 `BEL-338` 长文档术语一致性 A/B）
- **日期**：`2026-12-17`
- **数据口径**：`self-measured` · `Track-P` + `Track-R` · **`compositeScore = null`** · **`semanticHumanReview = 0`** · **`qualityPass = false`**
- **预算与安全纪律**：
  - 总 BYOK 实付 **`$0.109726`**（硬上限 `$0.25`：D2a OCR `$0.095212` + D2b 术语 A/B `$0.005060` + Q1 Mac/iPhone 实测 `$0.009454`）
  - 免费额度消耗 **`$0.00`**（全链路强制 `Byok.assertNotFreeCredit`）
  - **100% 静默执行**（零音频外放 / 零麦克风采集）
  - **零污染用户系统剪贴板**：macOS 剪贴板零污染验证严格运行在隔离命名剪贴板 `com.belliedmonkey.bench.q1` 上，并在测试前后回读 `NSPasteboard.general.changeCount` 证实完全未变（`generalPasteboardUntouched = true`）。

---

## 0. 核心结论与 6 处真实生产缺陷

本次实测直连未修改的生产代码（`extension/content/translation-api.js` `OCR_SYSTEM`、`app/native/screen-ocr.swift` Vision 参数、`app/quick-core.js` `HandoffCore`、`extension/learn/doc-core.js` / `doc-reader.js` + `pdf.js`、`src/app/quick-model.js`、`app/handoff.js`、`app/native/capture.swift`、`app/ext-entry.js` / `ExtEngine.js`、`app/native/translate-ext/*.swift`），**实证捕获 6 处真实生产缺陷（2 处 P0 + 4 处 P1）**：

| 编号 | 级别 | 位置 | 实测根因与影响 |
|---|---|---|---|
| **`PROD-D2-04`** | **P0** | `extension/learn/doc-core.js:754-764` | `blocksFromStruct` 的 MCID 栈在遇到 `id = null` 的嵌套 `beginMarkedContentProps`（Chrome Skia 为中文康熙部首字如「水/至/月/日/片」生成的 `/Span << /ActualText >>`）时不入栈，但配对的 `endMarkedContent` 仍执行 `stack.pop()` 把外层段落/单元格 MCID 提前弹出，导致后续正文静默丢失；实测 Chrome 中文标签 PDF 仅保留 **`61.48%`** 字符（**`38.52%` 正文被静默截断**）。 |
| **`PROD-Q1-02`** | **P0** | `app/ext-entry.js:52-61` & `extension/content/translation-api.js:545` | iPhone 系统翻译扩展（`MTExt.translate` in `ExtEngine.js`）未像 Mac `quick-model.js` 那样调用 `HandoffCore.splitUnits(text, 1200)` 分块，而是将整段 500–16,000 字一次塞进单个请求（默认 `max_tokens = 2000`）；实测 16,237 字英文输入触顶 `finish_reason: "length"`（`completionTokens = 2000`），且 `callChatAPI` 仅在正文为空时报错，于是对用户返回 **`ok: true`** 并在 `[P32]` 处静默腰斩后 `~32%` 正文（`END-16000` 丢失），而分块路径达到 **`100%`** 零截断。 |
| **`PROD-D2-01`** | **P1** | `app/quick-core.js:63-79` | macOS Apple Vision（`.accurate`）本身对双栏学术论文扫描图的观测顺序已是 **`100.0%`** 正确栏序（`rawVisionTwoColOrderPct = 100%`），但 `HandoffCore.assembleLines` 按「同行 Y 重叠优先再按 X 排序」重排，把左右两栏同行强行交错拼接，使双栏阅读顺序跌至 **`80.0%`**、双栏 EN WER 飙升至 **`74.88%`**（拉高全局 EN WER 至 `35.13%`）。 |
| **`PROD-D2-02`** | **P1** | `extension/content/engine-state.js:79-83` & `build/providers.config.js:110-112` | `EngineState.visionOf(providerId)` 只读注册表 `provider.vision` 而忽略用户填写的模型名；中国版全部内置提供方（`qwen` / `glm` / `deepseek` / `kimi`）均标 `vision: false`（`chinaBuiltinProvidersWithVisionTrue = 0`），导致国内用户即便在 `qwen` 下手动填入 `qwen3.5-ocr` 或 `qwen3-vl-plus`，也会被界面直接挡掉云端识图（`quick-ocr-cloud` 与扫描 PDF OCR）。 |
| **`PROD-D2-03`** | **P1** | `extension/learn/doc-core.js:83-120` | 无标签树（Untagged）双栏 PDF 落入 `paragraphsFromTextItems`，按纵坐标 `|dy| < 0.5h` 横向跨栏合并，双栏阅读顺序准确率跌至 **EN `83.33%` / ZH `16.67%`**（独立页码行 `1`/`2` 已正常过滤）。 |
| **`PROD-Q1-01`** | **P1** | `app/native/capture.swift:51,81-82,85,95` | 增强取词的 `MTQuickCapture.snapshot` 将总快照上限钉死在 `2 MiB`（`maxSnapshotBytes`）；当用户剪贴板里是一张 `2,597,844 B`（`2.48 MiB`）Retina PNG 截图时，`snapshot()` 跳过该项返回空数组 `[]`，随后 `restore([], to: pb)` 调用 `pb.clearContents()` **把用户原剪贴板图片彻底清空（`1 → 0` 项）**。此外 `capture.swift:81-82` 在含任意轻类型时丢弃 `.tiff` / `.pdf` / `com.apple.flat-rtfd`。 |

---

## 1. `BM-Docs D2a` — 扫描件与截图 OCR 竞技场（20 张冻结标准图 × 5 桶 × 7 引擎）

- **冻结清单**：[`eval/bench/datasets/ocr-quick-v1.json`](../../../../eval/bench/datasets/ocr-quick-v1.json)（`itemsSha256: de1ea575e7ff65eb4cca0b0fc6b0215709563d8a8bb26113985f9b9adac7667c`）
- **5 桶 × 4 张 = 20 张 960×680 确定性渲染 PNG/JPEG**：
  1. `en_two_col`（4 张）：英文双栏学术论文扫描件（`±0.7°–1.1°` 倾斜 + SVG 扫描噪点 + 引用与图表，双栏阅读顺序陷阱）
  2. `zh_print`（4 张）：简体/繁体清晰印刷 + 低 DPI 模糊扫描件（密集日期/数字/百分比）
  3. `ja_ui`（4 张）：日文菜单/书店/乘换 UI 与竖排（`writing-mode: vertical-rl`）混合海报（含 `¥1,280` 等价格与汉字假名）
  4. `tables_math`（4 张）：多币种财务表（`$12,345.67` / `€98.50` / `£4,210.00` / `¥185,400`）、量子物理公式（`10⁻¹²` / `E = mc²` / `Δx · Δp ≥ ħ / 2`）、双语临床检验表、发票明细
  5. `dark_code`（4 张）：暗色 IDE/终端截图（JS/Swift/zsh/curl，`--max-tokens 1536`、URL、`{}[]=>`）
- **提示词与参数对齐生产**：所有云端视觉模型直用 `extension/content/translation-api.js:912` `OCR_SYSTEM`（SHA-256 `a6068208...`）与 `build/model-params.config.js` 参数（DashScope `enable_thinking: false`，OpenRouter `gemini-3.7-flash` / `gpt-5-mini` `reasoning: { effort: 'low' }`）；端侧 Apple Vision 直用 `app/native/screen-ocr.swift` 的 10 语言列表与坐标换算，并经 `app/quick-core.js` `HandoffCore.assembleLines` 拼段。

### 1.1 端侧零成本引擎（On-Device · 中国版 & 国际版共用 · `$0.00`）

| 引擎 | EN/Code WER ↓ | CJK CER ↓ (ZH / JA) | 漏行率 ↓ | 关键实体错误率 ↓ | 双栏阅读顺序 ↑ | 表格阅读顺序 ↑ | P50 / P90 (ms) | 单页成本 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **`apple-vision-accurate`**（生产默认 + `HandoffCore`） | `35.13%` *(双栏 `74.88%`)* | **`1.56%`** (`0.51%` / `2.50%`) | `1.21%` | `8.49%` | `80.0%` *(原始 Vision **`100.0%`**)* | `84.53%` | **`166` / `232`** | **`$0.0000`** |
| **`apple-vision-fast`**（端侧快速档） | `73.02%` | `76.93%` (`87.34%` / `74.28%`) | `44.08%` | `51.67%` | `80.0%` | `64.53%` | `56` / `129` | `$0.0000` |

> **工程判断**：① 生产 `screen-ocr.swift` 坚持 `.accurate` 完全正确（`.fast` 在中/日印刷件漏行 `97.5%–100%`、CER `74%–87%`，彻底不可用）；② 端侧 `.accurate` 在单栏中/日文表现极佳（ZH CER **`0.51%`**、P50 `166ms`、`$0`），但在数学上标/代码符号（实体错 `8.49%`）和双栏拼段（`PROD-D2-01` 破坏了 Vision 原本 `100%` 的栏序）存在明确短板。

### 1.2 中国大陆直连云端视觉模型（China Reachable · `dashscope.aliyuncs.com`）

| 引擎 | EN/Code WER ↓ | CJK CER ↓ (ZH / JA) | 漏行率 ↓ | 关键实体错误率 ↓ | 双栏顺序 ↑ | 表格顺序 ↑ | P50 / P90 (ms) | 单页成本 (`$/1k页`) | 思考 Token |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`dashscope-qwen3.5-ocr`** | **`0.23%`** | **`1.47%`** (`0.22%` / `0.22%`) | **`0.00%`** | **`0.00%`** | **`100.0%`** | **`100.0%`** | **`1,148` / `1,499`** | **`$0.000396`** (`$0.40`) | `0` |
| **`dashscope-qwen3-vl-plus`** | `4.03%` | `1.62%` (`0.22%` / `3.32%`) | `1.62%` | `0.45%` | `100.0%` | `100.0%` | `4,265` / `5,437` | `$0.000552` (`$0.55`) | `0` |

> **工程判断**：`qwen3.5-ocr` 在速度（P50 `1,148ms`，快于 `qwen3-vl-plus` **3.7×**）、成本（`$0.40/1k 页`）、EN WER（`0.23%`）、中/日 CER（均 `0.22%`）与关键实体零错误（`0.00%`）上全面领跑；且实测证实因 `PROD-D2-02`（`visionOf('qwen') === false`），国内用户当前无法在 `qwen` 提供方下启用它。

### 1.3 国际版云端视觉模型（Global Reachable · OpenRouter BYOK · 与中国表严格隔离）

| 引擎 | EN/Code WER ↓ | CJK CER ↓ (ZH / JA) | 漏行率 ↓ | 关键实体错误率 ↓ | 双栏顺序 ↑ | 表格顺序 ↑ | P50 / P90 (ms) | 单页成本 (`$/1k页`) | 思考 Token |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`openrouter-gpt-5-mini`** | **`0.52%`** | **`0.36%`** (`0.40%` / **`0.00%`**) | **`0.00%`** | `0.38%` | `100.0%` | `100.0%` | `5,118` / `5,967` | `$0.001136` (`$1.14`) | `4,783` |
| **`openrouter-gpt-4.1-mini`** | `0.79%` | `1.42%` (**`0.00%`** / `3.19%`) | **`0.00%`** | `1.67%` | `100.0%` | `92.86%` | **`2,543` / `2,878`** | **`$0.000756`** (`$0.76`) | **`0`** |
| **`openrouter-gemini-3.7-flash`** | `1.29%` | `1.56%` (**`0.00%`** / `3.30%`) | **`0.00%`** | **`0.00%`** | `100.0%` | `100.0%` | `3,843` / `5,913` | `$0.001921` (`$1.92`) | `1,587` |

> **工程判断**：国际版三强呈现清晰 Pareto 分工——`gpt-4.1-mini` 零思考、速度最快（P50 `2,543ms`）且成本最低（`$0.76/1k 页`）；`gemini-3.7-flash`（OpenRouter 默认）在实体零误差（`0.00%`）与表格/双栏顺序（`100%`）完美，但受 `1,587` 思考 token 拖累成本为 `2.5×`；`gpt-5-mini` CJK CER 全场最佳（`0.36%`，日文 `0.00%`），但 `4,783` 思考 token 致 P50 慢至 `5,118ms`。5 款云端模型全部遵守 `OCR_SYSTEM` 零 Markdown 代码围栏（`markdownFenceViolations = 0`）。

---

## 2. `BM-Docs D2b` — 中文/双栏文档结构与 `BEL-338` 长文档术语一致性 A/B（`docs-v2.json`）

`bench/results/docs-v1.json`（Phase 2 英国 OGL v3.0 基线：3 份实测共 `973` 单元 + DWP HTTP 503 诚实锚点）原样不动；`bench/results/docs-v2.json` 在其之上扩展 4 份确定性结构样本与 `N=3` 长文档术语 A/B。

### 2.1 真实生产 `DocCore` + `DocReader` + `pdf.js` 结构解析实测

| 样本 | 格式 | 表格 / 跨列 / 跨行 | 列表 / 页眉页脚隔离 | 完整保留 / 阅读顺序 | 结论 |
|---|---|---|---|---|---|
| `zh-bilingual-twocol-table-docx` | DOCX（CC0-1.0） | `4` 表（含 `1` 嵌套表），`ColSpan>1: 1`，`RowSpan>1: 1` | `3` 列表（`2` 数字 + `1` 项目符号）；页眉 `1` / 页脚 `2` 独立分区 | `zeroDroppedParagraphs = true`（`DOC-D2B-END` 完好，耗时 `3ms`） | **PASS** |
| `en-twocol-clean-tagged-pdf` | Tagged PDF（无嵌套空 MCID 对照） | `1` 表，`ColSpan=2`，`RowSpan=2` | `/Artifact` 页眉页脚 100% 过滤 | `zeroDroppedParagraphs = true`（`PDF-CLEAN-TAGGED-END` 完好） | **PASS** |
| `zh-cc0-chrome-tagged-pdf` | Tagged PDF（Chrome Skia 中文） | `1` 表，`ColSpan=2`，`RowSpan=2` | 检测到 `29` 次 `id=null` 嵌套 `/Span` | 字符保留仅 **`61.48%`**（**静默丢失 `38.52%`**） | **捕获 `PROD-D2-04` (P0)** |
| `en-zh-twocol-untagged-pdf` | Untagged 双栏 PDF（EN+ZH） | 回落 `paragraphsFromTextItems` | 独立页码行 `1`/`2` 已过滤 | 阅读顺序 **EN `83.33%` / ZH `16.67%`**（左右栏横向交错） | **捕获 `PROD-D2-03` (P1)** |

### 2.2 长文档领域术语一致性 A/B（`BEL-338` · `deepseek-v4-flash` · `N = 3` · `mean ± SE`）

使用与生产 `extension/content/translation-api.js:44-49` 完全一致的 `reqTranslationPrompt`（`BEL-322`）注入术语表，对照默认翻译（`72` 次实测调用，`$0.005060` BYOK）：

| 赛道 | 语向 | 默认翻译一致性 (`mean ± SE`) | 领域提示词一致性 (`mean ± SE`) | 一致性提升 (`Δ ± SE`) | `entity-check.js` 无错率 | 典型漂移 → 纠偏对照（实测 R1） |
|---|---|---:|---:|---:|---:|---|
| **`bel338-ofsted-en-to-zh`**（英国 Ofsted 儿童之家咨询） | EN→ZH | **`22.22% ± 0.00%`** | **`100.00% ± 0.00%`** | **`+77.78 ± 0.00pp`** | `100%` / `100%` | `the home`→「家里/房屋/住所/家访」→「儿童之家」；`YP`→「青年党/YP」→「青少年」 |
| **`zh-legal-tech-zh-to-en`**（中文合同与技术长规约） | ZH→EN | **`78.57% ± 0.00%`** | **`100.00% ± 0.00%`** | **`+21.43 ± 0.00pp`** | `100%` / `100%` | `数据落盘`/`默认兜底`/`先决条件`/`管辖法院` 统一为 `data persistence`/`default fallback`/`condition precedent`/`competent court` |
| **综合平均** | 双向 | **`50.40%`** | **`100.00%`** | **`+49.60pp`** | `100%` | 附加成本仅 `+$0.00136 / 36 calls`（延迟几乎持平：P50 `377–482ms → 460–467ms`） |

---

## 3. `BM-Quick Q1` — Mac 快速翻译、隔离剪贴板零污染与 iPhone 系统翻译全链路

### 3.1 Mac 快速翻译面板（真实 `dist-app/Main.html#quick` + `src/app/quick-model.js` · Chrome CDP）

| 指标 | 实测结果 | 说明 |
|---|---|---|
| 离线 Mock 首字上屏延迟（`8` 用例） | **P50 `3 ms` / P90 `5 ms`** | 纯 `quick-model.js` + React `flushSync` 微任务渲染开销 |
| 实网 BYOK 首字上屏延迟（`deepseek-v4-flash`，`6` 用例，清缓存重载） | **P50 `296 ms` / P90 `369 ms`**（全段落定 P50 `371ms` / P90 `397ms`，`$0.000344`） | 3 段并发用例 `qk-04` 首段 `267.5ms` 上屏、三段 `461.2ms` 落定 |
| 自动反向目标语言检测 | **`100.0%`**（`8/8`） | `qk-02` 中文原文正确自动反译为 `en` |
| 存复习库完整性（`quick-capture` → 真实 `AppHandoff.ingest`） | **`100.0%`**（`7/7` 合格全入库；`2,216` 字超限用例准确拒收） | 无静默丢失、无漏报 |
| 错误/空/隐私/去重守卫 | **`5/5 PASS`**（`allPass = true`） | `concealed` / 空剪贴板 / 同文复用均 **0 次网络请求**；HTTP `401` 出「打开设置」、HTTP `503` 出「重试」 |

### 3.2 Mac 增强取词剪贴板零污染（真实 `app/native/capture.swift` · 隔离命名剪贴板 `com.belliedmonkey.bench.q1`）

- **用户系统剪贴板校验**：`generalPasteboardUntouched = true`（`NSPasteboard.general.changeCount` 前后完全一致）。
- **核心 7 项（纯文本 / RTF / HTML / PNG 58 KB / 自定义二进制 UTI / 5-UTI 复合项 / 3 独立项）**：**`7/7` (`100.0%`) 逐字节 SHA-256 精确还原**；`ConcealedType`、`TransientType`、`ownChangeCount` 三道隐私/防回声守卫 **`3/3 PASS`**。
- **边界审计 3 项（`0/3` 精确还原，实证 `PROD-Q1-01`）**：
  - `pb-08-edge-png-tiff`：同时含 `.png` 与 `.tiff` 时，`capture.swift:81` 故意丢弃 `.tiff`；
  - `pb-09-edge-rtf-pdf-rtfd`：同时含 `.rtf` + `.pdf` + `com.apple.flat-rtfd` 时，`capture.swift:82` 丢弃 `.pdf` 与 `com.apple.flat-rtfd`；
  - **`pb-10-edge-oversized-3mb-png`（高危）**：`2,597,844 B`（`2.48 MiB`）Retina PNG 超过 `maxSnapshotBytes = 2 MiB`，`snapshot()` 返回空数组，`restore([], to: pb)` 执行 `pb.clearContents()` **把用户原剪贴板清空为 `0` 项**！

### 3.3 iPhone 系统翻译扩展（`app/native/translate-ext/` + 真实 `ExtEngine.js`）

- **Swift 类型检查（`PIT-53`）**：`swiftc -typecheck -sdk iPhoneOS27.0.sdk -target arm64-apple-ios26.0 app/native/translate-ext/*.swift`（6 个 Swift 文件含 SwiftUI `TranslateExt.swift`）— **`PASS`**。
- **离线 16 用例长文分块对照（`500` / `2,000` / `8,000` / `16,000` 字 × `en`/`zh`/`ja`/`mixed`）**：
  - Mac 同源分块器 `HandoffCore.splitUnits(text, 1200)`：**`16/16` (`100.0%`)** 零截断、每块 `<= 1,200` 字、全部 `END-<bucket>` 尾标记完整保留。
  - iPhone 生产 `ExtEngine.js`（`MTExt.translate`）：**`16/16`** 均只发 **`1` 次未分块请求**，输出预算钉死 `max_tokens = 2000`。
- **实网 BYOK 长文截断对照（`deepseek-v4-flash`，`$0.009110`）**：

| 长度档 | 原文字符 | 未修改 `ExtEngine.js`（单次请求） | `HandoffCore.splitUnits` 分块（`<=1,200` 字/块） |
|---|---:|---|---|
| `500` 档 | `813` | `stop` · `263` 字 · `END-500` 完好 (`754ms`) | `3` 块 · `261` 字 · `END-500` 完好 (`599ms`) |
| `2,000` 档 | `2,216` | `stop` · `714` 字 · `END-2000` 完好 (`1,211ms`) | `7` 块 · `725` 字 · `END-2000` 完好 (`1,262ms`) |
| `8,000` 档 | `8,157` | `stop` · `2,730` 字 (`1,520` tok) · `END-8000` 完好 (`3,887ms`) | `24` 块 · `2,669` 字 · `END-8000` 完好 (`4,079ms`) |
| **`16,000` 档** | `16,237` | **`finish_reason="length"` (`2,000` tok) · `ok:true` · 仅 `3,598` 字 · `[P32]` 处静默腰斩 · `END-16000` 丢失 (`PROD-Q1-02`)** | **`47` 块 · `5,320` 字 · `anyLengthFinish=false` · `END-16000` 完好 (`7,629ms`)** |
| **零截断率** | 4 档 | **`75.0%` (`3/4`)** | **`100.0%` (`4/4`)** |

---

## 4. 局限性与口径声明

1. **`compositeScore = null`、`semanticHumanReview = 0`、`qualityPass = false`**：所有指标均为确定性自动化口径（WER/CER、漏行率、关键实体、阅读顺序、正则术语一致性、字节 SHA-256 与尾标记核验），不含人工语义复核。
2. **D2a 图像来源**：20 张标准图为 Headless Chrome 确定性渲染的 `Track-R` 合成扫描件/截图（含倾斜/噪点/低 DPI 模糊/日文竖排/财务表与公式/暗色代码），不等价于手机翻拍实体纸张的自然光照与畸变。
3. **Q1 平台边界**：剪贴板零污染实测针对未修改 `app/native/capture.swift` 运行于隔离命名剪贴板，未模拟跨 App `CGEvent` ⌘C 竞争；iPhone 扩展实测覆盖 `ExtEngine.js`（JSC 同构 VM）与 `iPhoneOS27.0.sdk` `swiftc -typecheck`，真机 iOS 26 `TranslationUIProvider` 弹层 UI 交互需在真机矩阵另行录屏验收。

---

## 5. 可复现命令与产物清单

```bash
# 离线干跑校验（$0）
node eval/bench/runners/ocr-quick.js --dry-run

# 分模块或全量运行（BYOK 硬顶 $0.25，$0 免费额度）
npm run bench:ocr
npm run bench:quick
node eval/bench/runners/ocr-quick.js --mode all --cap=0.25

# 门禁与边界校验
node --test test/bm-bench-d2-ocr-quick.test.js test/evaluations-index.test.js
npm run bench:validate
npm run boundary
```

- 结果台账：[`bench/results/ocr-quick-v1.json`](../../../../bench/results/ocr-quick-v1.json)、[`bench/results/docs-v2.json`](../../../../bench/results/docs-v2.json)（原 [`bench/results/docs-v1.json`](../../../../bench/results/docs-v1.json) 保持不动）
- 多面板战绩图：[`bench/results/charts/bm-docs-d2-ocr-quick.svg`](../../../../bench/results/charts/bm-docs-d2-ocr-quick.svg)
- 冻结数据集与脚本：[`eval/bench/datasets/ocr-quick-v1.json`](../../../../eval/bench/datasets/ocr-quick-v1.json)、[`eval/bench/runners/ocr-quick.js`](../../../../eval/bench/runners/ocr-quick.js)、[`eval/bench/runners/vision-ocr-mac.swift`](../../../../eval/bench/runners/vision-ocr-mac.swift)、[`eval/bench/runners/quick-pasteboard-mac.swift`](../../../../eval/bench/runners/quick-pasteboard-mac.swift)
