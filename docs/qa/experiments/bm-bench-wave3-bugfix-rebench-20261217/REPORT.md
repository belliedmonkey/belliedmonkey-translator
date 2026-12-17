# BM-Bench v2 Wave 3 缺陷修复 Before vs. After 复测报告（BEL-429 / BEL-430 / BEL-431）

- **日期**：`2026-12-17`
- **关联工单**：`BEL-429`（P0：`PROD-D2-04` Chrome 中文标签 PDF 丢字 + `PROD-Q1-02` iPhone 系统翻译扩展长文静默截断）、`BEL-430`（P1：`PROD-Q1-01` Mac 剪贴板超限反清 + `PROD-D2-01` Apple Vision 双栏纵缝重排 + `PROD-D2-02` 中国版 DashScope 识图 + `PROD-D2-03` 无标签双栏 PDF）、`BEL-431`（P2：`PROD-W2-01` 未标 `.katex-html` 进提示词 + `PROD-W2-02` 本语技术专名越界 + `M5` `qwen-mt-uni` 门禁）；父级：`BEL-392`（原发基线：`BEL-395`、`BEL-399`、`BEL-400`、`BEL-401`）
- **实测口径与成本**：100% 静默执行。真实重建后 `dist-app/ExtEngine.js` 实网 DeepSeek BYOK 4 档长文实测（`813` / `2,216` / `8,157` / `16,237` 字）+ 真实 Apple Vision `.accurate` 20 图 + 真实 Chrome Skia PDF + 隔离命名剪贴板 `com.belliedmonkey.bench.q1`（`NSPasteboard.general` 零改动）+ 真实 Chrome `dist/` `W2`/`C1.1`/`test:layout`。**本次复测总开销：`$0.004267` BYOK，`$0.00` 免费额度**，`compositeScore: null`，`semanticHumanReview: 0`，`qualityPass: false`。
- **历史基线保护**：Wave 3 原始冻结基线 `bench/results/ocr-quick-v1.json`、`bench/results/docs-v2.json`、`bench/results/web-v2.json`、`bench/results/competitive/web-v1.json`（PR `#838` / `5ed6b715`）逐字节保留不动；本目录归档修复后完整 Before vs. After 对照证明。

---

## 1. 核心战绩总表（Before `5ed6b715` vs. After `BEL-429/430/431`）

### 1.1 `BEL-429`（P0 · 数据完整性与长文零截断）

| 缺陷编号 | 修复位置 | Before（`5ed6b715`） | **After（实测）** | 变化（Delta） |
|---|---|---|---|---|
| **`PROD-D2-04`** | `extension/learn/doc-core.js` `blocksFromStruct`（嵌套 `id=null` 压 `null` 哨兵、`/Artifact` 独立隔离哨兵、康熙/CJK 部首归一化） | Chrome 中文标签 PDF 字符保留 **`61.48%`**（`38.52%` 静默丢失；Page 1 仅 `36.54%`） | Chrome 真实 `zh-cc0-chrome-tagged.pdf` 字符保留 **`100.00%`**（`257 / 257` 字，`ZH-CHROME-PDF-END` 与表 `ColSpan`/`RowSpan` 完好，`/Artifact` 过滤正常） | **`+38.52pp`**（零丢字） |
| **`PROD-Q1-02`** | `extension/content/translation-api.js`（`finish_reason="length"`/`stop_reason="max_tokens"`/`status="incomplete"` 抛不可重试 `code='output_truncated'` 且不入缓存）+ `app/ext-entry.js` `MTExt.translate`（段落装箱分块 ≤1200/800 字 + 并发 ≤3 + `output_truncated` 自适应二分恢复） | 实网 DeepSeek 4 档零截断 **`75.0%` (`3/4`)**；`16,237` 字 `finish_reason="length"` 仍返回 `ok:true` 且腰斩丢尾段（仅 `3,598` 字、`END-16000` 丢失） | 离线 **`16/16 (100%)`** 全块 `<=1200` 字；**实网 DeepSeek 4 档零截断 `100.0%` (`4/4`)**：`16,237` 字拆 `16` 块（`maxChunk=1,067`）、`anyLengthFinish=false`、产出 `5,355` 字、`END-16000` 完好（`$0.004267` BYOK / `$0` 免费额度） | **`+25.0pp`**（零静默截断） |

### 1.2 `BEL-430`（P1 · 剪贴板原子保护、双栏 OCR/PDF 与中国版识图）

| 缺陷编号 | 修复位置 | Before（`5ed6b715`） | **After（实测）** | 变化（Delta） |
|---|---|---|---|---|
| **`PROD-Q1-01`** | `app/native/capture.swift`（`maxSnapshotBytes` `2 → 16 MiB`、原子 `struct Snapshot: RandomAccessCollection { items; truncated }`、超限双层零破坏守卫、预算内保留 `.tiff`/`.pdf`/`com.apple.flat-rtfd`） | 隔离剪贴板 `com.belliedmonkey.bench.q1` **`7/10`**（边缘 `0/3`；`2.48 MiB` Retina PNG 超限返回 `[]` 后 `restore` 清空用户剪贴板至 `0` 项） | 隔离剪贴板 **`10/10 (100%)`**（核心 `7/7` + 边缘 **`3/3`** 含 `2.48 MiB` Retina PNG）；`17 MiB` 单项 / `18 MiB` 多项 / 混合 `.tiff` 超限 `truncated=true` 且 `pb.changeCount` 零改动；`generalPasteboardUntouched=true`；`PIT-53` 双 flavor `swiftc -typecheck -warnings-as-errors` 0 警告 | **`+30.0pp`**（零剪贴板清空） |
| **`PROD-D2-01`** | `app/quick-core.js` `HandoffCore.assembleLines`（修复非传递排序 + `30%–70%` 纵缝检测，拒绝 ≥3 列表与窄键值表） | 20 张真实 Apple Vision `.accurate` 图：双栏顺序 **`80.00%`**、双栏 EN WER **`74.88%`**、全局 EN/Code WER **`35.13%`** | 双栏顺序 **`100.00%` (`4/4`)**、双栏 EN WER **`2.25%`**、全局 EN/Code WER **`8.72%`**；`tables_math` (`14.41%`) / `zh_print` (`0.51%`) / `ja_ui` (`2.50%`) / `dark_code` (`15.65%`) 零退化 | 双栏 WER **`-72.63pp`**、全局 **`-26.41pp`** |
| **`PROD-D2-02`** | `build/providers.config.js` + `extension/content/providers.gen.js` + `extension/content/engine-state.js`（中国版 `qwen` `vision:true` + `EngineState.visionOf(providerId, modelId)` 模型级无品牌多模态识别，硬守 `grant` 恒 `false`） | 中国版内置 `vision:true` 提供方 **`0`**；`visionOf('qwen','qwen3.5-ocr') === false` 挡死国内识图 | 中国版内置 `vision:true` 提供方 **`1`**（`qwen`）；`qwen3.5-ocr` / `qwen3-vl-plus` / `glm-4v-plus` 均为 `true`、`grant` 恒 `false`；`ChinaGate` **0 命中** | 中国版识图通路恢复 |
| **`PROD-D2-03`** | `extension/learn/doc-core.js` `paragraphsFromTextItems`（行内合并中文部首碎跑 + 双栏纵缝拆分 + 过滤居中页码 + 康熙部首归一化） | Chrome 真实无标签双栏 PDF 阅读顺序 **EN `83.33%` / ZH `16.67%`** | Chrome 真实 `en-zh-twocol-untagged.pdf` 阅读顺序 **EN `100.00%` / ZH `100.00%`**，孤立页码过滤、中文部首完整还原 | **EN `+16.67pp` / ZH `+83.33pp`** |

### 1.3 `BEL-431`（P2 · 网页数学公式净化、本语技术专名过滤与 `qwen-mt-uni` 门禁）

| 缺陷编号 | 修复位置 | Before（`5ed6b715`） | **After（实测）** | 变化（Delta） |
|---|---|---|---|---|
| **`PROD-W2-01`** | `extension/content/dom-processor.js`（`isMathSubtree` 排除 `.katex-html`/`.katex-mathml`/`.MathJax`/`<mjx-container>` 及数学容器内 `[aria-hidden="true"]`，不影响非数学 `aria-hidden` 卡片） | 真实 Chrome `w2-01` & `c11-02` 未标 `.katex-html` 泄露进翻译提示词（`true`） | 真实 Chrome `w2-01` & `c11-02` `.katex-html` 泄露为 **`false`**；`domain-design §3 1A-1` 非数学卡片（fixture 45）与普通行内公式/上标零回归 | **公式泄露归零** |
| **`PROD-W2-02`** | `extension/content/translation-core.js`（`isAlreadyTargetLanguage()` 细分本语文字与孤立拉丁技术专名） | `W2` `UX-13/14` 准确率 **`86.67%` (`26/30`)**、本语技术专名泄露 **`4/4` (`100%`)**；真 Chrome `C1.1` `11/12`（`c11-06` FAIL） | `W2` `UX-13/14` 准确率 **`100.00%` (`30/30`)**、本语技术专名泄露 **`0/4` (`0%`)**、外语误跳过 **`0/14` (`0%`)**、`w2-04` 请求 `5 → 2`；**真 Chrome `C1.1` `12/12`（`10/10` DOM 全绿）**、`test:layout` **`45/45`** 全绿 | **`+13.33pp`**，`C1.1` 满分 `12/12` |
| **`M5` `qwen-mt-uni` 门禁** | 经域设计审查保留 `wire-format.js` 不动（`domain-design §7`），在 `test/bel431-webpage-fixes.test.js` 锁死 `qwen_mt` 默认 `qwen-mt-flash` 与 `perf-ledger.config.js` `qwen-mt-uni` `unreachable` 实测证据 | 缺少显式回归测试锁定 | `test/bel431-webpage-fixes.test.js` 10/10 锁死 | 防止未来配置回退 |

---

## 2. 诚实边界与门禁汇总

- **非人工语义审计**：本次复测全部为确定性结构/截断/剪贴板/OCR WER/DOM 回归测试与真实 DeepSeek `ExtEngine.js` 实网调用（`$0.004267` BYOK / `$0.00` 免费额度），`semanticHumanReview = 0`、`qualityPass = false`。
- **新增 TDD 回归套件**：
  - `test/bel429-430-docs-quick-fixes.test.js`（18 用例）+ 关联 15 套测试 + `test/ext-bundle.test.js`（9/9）
  - `test/bel430-capture-pasteboard.test.js`（7/7 含 `17/18 MiB` 超限零破坏）+ `swiftc -typecheck -warnings-as-errors` 双 flavor 0 警告
  - `test/bel431-webpage-fixes.test.js`（10/10）+ 真 Chrome `test:layout` `45/45` + `W2` `10/10` + `C1.1` `12/12`
- **全量回归与安全门**：`CI=1 npm test`、`npm run boundary`、`npm run bench:validate`、`node eval/bench/report/export-site-data.js --check`、`gitleaks` 0 leaks。
