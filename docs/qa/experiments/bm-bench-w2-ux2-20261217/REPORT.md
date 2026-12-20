# BM-Bench v2 Wave 3 Track 3 · `BEL-400` Part A：`BM-Web W2` 网页长文与多源媒体字幕 + `BM-UX Tier 2` 资源内存与真机矩阵

- **Date**: 2026-12-17
- **Linear**: `BEL-400`（Part A：Wave 3 Track 3；Wave 3 全轨合流后的 `.cc` / `.com/benchmarks` 双站汇总将在合流主分支统一执行）
- **Provenance**: `self-measured`（真实无头 Chrome CDP + 本地构建 `dist/`、`dist-app/` + 未修改生产 JS/Swift 模块 + 真实 BYOK 端点；**100% 静默执行**，零外放、零麦克风采集、零覆盖真机已装 App）
- **Governance & Spend**:
  - **Live BYOK Spend (`BM-Web W2`)**: **`$0.002177` USD**（`<= $0.20` 硬上限；`deepseek-v4-flash` `$0.001810` + `dashscope-qwen3.8-flash` `$0.000367`）。
  - **`BM-UX Tier 2` Spend**: **`$0.00`**（全本地实测）。
  - **Free Credit Spend**: **`$0.00`**（`eval/bench/lib/byok.js` 硬拦截 `bmg_` / `grant` / `bt-relay`）。
  - **Honest Provenance**: **`compositeScore = null`**，**`semanticHumanReview = 0`**，**`qualityPass = false`**。
- **Result Artifacts**:
  - `BM-Web W2` 台账：[`bench/results/web-v2.json`](../../../../bench/results/web-v2.json)（`schema: belliedmonkey.bm-bench-web.v2`）
  - `BM-UX Tier 2` 台账：[`bench/results/ux-tier2-v1.json`](../../../../bench/results/ux-tier2-v1.json)（`schema: belliedmonkey.bm-bench-ux-tier2.v1`）
  - 冻结 `Track-P` 数据集：[`eval/bench/datasets/web-quality-v2.json`](../../../../eval/bench/datasets/web-quality-v2.json)（`10` 个网页 HTML 切片 + `5` 路多源媒体字幕流，SHA-256 `762b32f19148908c4afeab0bb698b54e8e59163e3e5207139e9fa2fe4dacc6cf`）
  - 战绩图（Chrome 无头渲染目视复核，零重叠/零裁切）：[`bench/results/charts/bm-web-w2-ux2.svg`](../../../../bench/results/charts/bm-web-w2-ux2.svg)
  - 统一复现器：[`eval/bench/runners/web-quality.js`](../../../../eval/bench/runners/web-quality.js)（`npm run bench:web-quality` / `npm run bench:ux-tier2`）

![BM-Web W2 & BM-UX Tier 2 Scorecard](../../../../bench/results/charts/bm-web-w2-ux2.svg)

---

## §0 核心结论摘要（Executive Summary）

1. **`BM-Web W2` 真实 Chrome `dist/` 网页 10 切片 `10/10` 通过，并实证 `BEL-405` 暗色自适应对比度上线生效**：
   - 全 10 个开放/合成切片（技术文档代码/CLI/URL/KaTeX、Wikipedia Infobox 表格/脚注、长篇工程散文、中英/日英混排、纯中本语对照、纯英外语对照、复杂 `colspan/rowspan` 表格 + GitHub README、固定高度 Newsletter 卡片、暗色+浅色双主题卡片）实现 **`0` 水平溢出**、**`0` `<pre><code>`/`translate="no"`/`<math>` 泄露**、**`0px` 表格膨胀**、**`PIT-08` 标题零遮挡**、**`UX-15` 点击/选区 100% 保留**、固定高度卡片自动撑开无裁切（`clientHeight = scrollHeight = 151px`）。
   - 暗色卡片 `#1e1e1e` 自动切换 `#aebf92` 对比度 **`8.47:1`（PASS）**，浅色卡片 `#ffffff` 保持 `#56633f` **`6.46:1`（PASS）**；`test/layout/fixtures/` `45/45` 门禁与 `0` 站点特判选择器均绿。
2. **Live BYOK 网页长文与代码/URL/公式零损评测（`deepseek-v4-flash` vs `dashscope-qwen3.8-flash`，64/64 成功，`$0.002177`）**：
   - **代码 / CLI 参数 / URL / KaTeX 数学 / 脚注零损率**：两款模型均达到 **`100.0%`（`19/19`）**，覆盖 `cli-flag`、`cli-cmd`、`url`、`code`、`kbd`、`math`、`footnote` 全部 7 类令牌。
   - **跨段代词指代一致率**（`Dr. Elena Vance` → `她`，零漂移至 `他`）：两款模型均达到 **`100.0%`（`5/5` 段）**。
   - **跨段术语一致率**（6 篇多段文章 / 19 组高频术语）：`dashscope-qwen3.8-flash` **`89.47%`（`17/19`）** 领先 `deepseek-v4-flash` **`84.21%`（`16/19`）**（`+5.26pp`，且成本低 `4.9×`：`$0.000367` vs `$0.001810`），而 `deepseek-v4-flash` 延迟快 `2.2×`（P50 **`429 ms`** vs `938 ms`）。但两者均暴露出无状态逐段翻译的术语漂移（`PROD-W2-03`）。
3. **`UX-13/14` 同语跳过与 5 路多源媒体字幕实测**：
   - `UX-13/14`（真实 `TranslationCore.isAlreadyTargetLanguage` + `LangDetect`）：外语误跳过 **`0.0%`（`0/14`）**、纯本语泄露 **`0.0%`（`0/12`）**、Layer-2 三道闸（`>=40` 字符 + `isReliable` + `>=80%`）**`100%`（`6/6`）**、Safari 无检测器对等 **`PASS`**；但**含 ≥8 字母英文专名的中/日技术句 100% 泄露（`4/4`）**，拉高总本语泄露率至 **`25.0%`（`4/16`）**、总准确率 **`86.67%`（`26/30`）**（`PROD-W2-02`）。
   - **5 路多源媒体字幕**（真实未修改 `content-youtube.js`、`content-podcast.js`、`content-twitter.js`、`asr-source.js`、`subtitle-adapter.js`、`translation-core.js`；6 组仿真运行、**`5,067` 次单行渲染校验**）：非跳转稳态 60s 预翻命中 **`100.0%`**（含 YouTube `+75s` 跳转总 tick 命中 **`99.77%`**、跳转恢复 `1,250 ms`）、**`0` 静默丢句（`UX-12`）**、**`100.0%` 单行预算合规**、**`0` HTML/VTT 标签泄露**、**`0` 同语 API 泄露**。
4. **`BM-UX Tier 2` 真机矩阵与 Apple M2 Pro 端侧模型资源/内存基线（`$0.00`、100% 静默）**：
   - 完整继承 `BEL-339` `12/16` 已测格，只读 `xcrun devicectl list devices` 证实 1 台物理 `iPhone 14 Pro (iPhone15,2)` 经 USB 连接（UDID 已严密脱敏 `<REDACTED>`，无物理 iPad）；其余 `4/16` Tier 2 真机格与真机电池/温控诚实标为 `pending-non-destructive-daytime-install` / `pending-daytime-battery-run`（恪守 `DEV-23` 不覆盖用户已装版本、零编造）。
   - 实测 Mac M2 Pro 9 组本地阶段真实峰值 RSS / 冷启动 TTI / RTF：`Apple SpeechAnalyzer` 客户端进程仅 **`19.58 MB`**（`RTF 0.0442`，推理在系统 XPC 守护进程）、`AVSpeech` **`45.13 MB`**（TTFA P50 `328.1 ms`，`RTF 0.11`）、`sherpa-onnx Piper EN/ZH` **`258.58 / 304.23 MB`**（`RTF 0.05 / 0.06`）、**`sherpa-onnx Kokoro INT8` `490.00 MB` RSS / `470.97 MB` 物理内存足迹**（`TTI 767.7 ms`，`RTF 0.74`，定量印证 `SYS-4` 单模型常驻内存约束）；本机未安装的 `ECAPA CoreML` / `SenseVoice e1_b1` / `Silero VAD` 诚实标为 `not-installed-locally`（零编造）。
   - **30 分钟（`1,800s`）静默耐力**：`listen-model.js`（300 轮含 30 塌缩/20 串话/25 回声注入）**`0` 重复、`0` 丢句、`0` 回声泄露、`0` 定时器泄漏**（`1,851/1,851` 清空，RSS `+6.71 MB`）；`learn-driving.js`（50 卡牌组 180 次播放 / 1,260 次朗读）**`100%` 离线缓存命中、`0` 静音卡顿、`0` 定时器泄漏**（RSS `+0.09 MB`）。

---

## §1 Part 1 — `BM-Web W2` 网页长文与多源媒体字幕（`bench/results/web-v2.json`）

### 1.1 真实 Chrome CDP + 本地构建 `dist/` 10 切片实测

| # | Slice ID | 类别 | Pass | Settle | 译文覆盖 | 禁译/泄露 | 水平溢出 | 关键专项实测 |
|---|---|---|:---:|---:|---:|---:|:---:|---|
| 1 | `w2-01-tech-docs-code-cli-math` | 技术文档/代码/CLI/URL/KaTeX | PASS | `899 ms` | `5/5` | `0 / 0` | No | `<pre><code>`/`<math>`/`translate=no` 100% 保护；**抓出 `PROD-W2-01` 未标 `.katex-html` 泄露进提示词** |
| 2 | `w2-02-wiki-infobox-footnotes-entities` | Wiki Infobox + 脚注 + 实体 | PASS | `1,604 ms` | `13/13` | `0 / 0` | No | 表格膨胀 `0px`；单元格内注入 `100%`；脚注 `[1][2]` 完整 |
| 3 | `w2-03-longform-essay-consistency` | 8+ 段长篇工程散文 | PASS | `1,189 ms` | `10/10` | `0 / 0` | No | 10 单元全译，供 Live BYOK 跨段术语/代词测试 |
| 4 | `w2-04-mixed-zh-en-skip` | 中英混排 `UX-13` | PASS | `872 ms` | `2/2` | `0 / 0` | No | 纯中文/URL/短英文全跳；API 观测 5 请求含 3 句技术词泄露（`PROD-W2-02`） |
| 5 | `w2-05-mixed-ja-en-skip` | 日英混排 `UX-13` | PASS | `871 ms` | `4/4` | `0 / 0` | No | `target=zh-CN` 日文 4/4 全译、中文 0 泄露 |
| 6 | `w2-06-pure-zh-native-control` | 纯中文对照页 | PASS | `1,357 ms` | `0/0` | `0 / 0` | No | **`0` API 请求**（100% 本语跳过） |
| 7 | `w2-07-pure-en-foreign-control` | 纯英/法外语对照页 | PASS | `1,177 ms` | `6/6` | `0 / 0` | No | **`0%` 外语误跳过**（含夹杂 2 个汉字的英文长句与短句） |
| 8 | `w2-08-complex-table-github-readme` | 复杂表格 + GitHub README | PASS | `1,595 ms` | `13/13` | `0 / 0` | No | `colspan/rowspan` 表格膨胀 `0px`，`PIT-08` `<caption>` 零重叠 |
| 9 | `w2-09-newsletter-substack-layout` | Newsletter 固定高度卡片 + 交互 | PASS | `877 ms` | `4/4` | `0 / 0` | No | 固定 `68px` 卡片自动撑至 `151px` 零裁切；`UX-15` 链接/按钮点击全通 |
| 10 | `w2-10-dark-mode-cards` | 暗色 + 浅色双主题卡片 | PASS | `1,178 ms` | `6/6` | `0 / 0` | No | **`BEL-405` 实证生效**：暗 `#1e1e1e` **`8.47:1`**（`#aebf92`）、浅 `#ffffff` **`6.46:1`**（`#56633f`） |

### 1.2 Live BYOK 长文一致性与代码/CLI/URL/公式零损对照（`<= $0.20` 硬上限）

> 严格执行 `Byok.assertNotFreeCredit`（`$0.00` 免费额度），沿用生产 `WebpageTranslator` 无状态逐段提示词与 `build/model-params.config.js` 参数（DeepSeek `thinking:{type:'disabled'}`、DashScope `enable_thinking:false`）。

| Model | Provider | Calls | P50 / P90 RTT | Input / Output Tokens | BYOK Spend | 跨段术语一致率（6 文 / 19 词） | 跨段代词一致率 | 代码/CLI/URL/数学/脚注零损率 | 实测漂移术语 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| **`deepseek-v4-flash`** | DeepSeek | `32/32` | **`429 / 566 ms`** | `4,738 / 1,150` | `$0.001810` | `84.21%` (`16/19`) | **`100.0%`** (`5/5`) | **`100.0%`** (`19/19`) | `circuit breaker` (`断路器/熔断器`)、`Vance` (`万斯/vance`)、`amendment` (漏译 1 次) |
| **`dashscope-qwen3.8-flash`** | DashScope CN | `32/32` | `938 / 1,085 ms` | `5,117 / 1,156` | **`$0.000367`** | **`89.47%`** (`17/19`) | **`100.0%`** (`5/5`) | **`100.0%`** (`19/19`) | `idempotent retry` (`幂等性重试/幂等重试`)、`detention` (`羁押/拘留`) |

- **7 类令牌保护细分（两模型均 100%）**：`cli-flag` `2/2`（`--flavor china`, `--mode`）、`cli-cmd` `3/3`（`curl -H`, `node build.js`, `Authorization: Bearer`）、`url` `3/3`（`https://api.example.com/v1/chat` 等）、`code` `3/3`（`DOMProcessor.getTextContent`, `window.MT_PROVIDERS` 等）、`kbd` `1/1`（`Cmd+Shift+L`）、`math` `3/3`（`$E = mc^2$`, `$\sum_{i=1}^{n} x_i$`, `O(n log n)`）、`footnote` `4/4`（`[1]`, `[2]`, `[3]`, `[4]`）。

### 1.3 `UX-13/14` 同语跳过分类混淆矩阵

| 维度 / 子集 | 样本数 | 正确 | 误判 | 指标值 | 说明 |
|---|---:|---:|---:|---:|---|
| **Foreign False-Skip Rate（外语误跳过率）** | `14` | `14` | `0` | **`0.00%`** | 含纯英、短英、夹汉字英文、日文、法文、双语对照句 |
| **Pure-Native Leak Rate（纯本语泄露率）** | `12` | `12` | `0` | **`0.00%`** | 含纯中文、纯日文、纯数字/日期、URL、`<8` 字母英文缩写（`API`/`GPU`/`DNS`） |
| **Tech-Term Mixed Native Leak Rate（含技术专名本语泄露率）** | `4` | `0` | **`4`** | **`100.00%`** | **`PROD-W2-02`**：单句含 `Kubernetes`/`TypeScript`/`WebAssembly`/`Cloudflare Workers`/`SpeechAnalyzer`（≥8 字母）即击穿 `FOREIGN_LETTER_FLOOR=8` |
| **Total Native Leak Rate / Overall Layer-1 Accuracy** | `16` / `30` | `12` / `26` | `4` / `4` | **`25.00%`** / **`86.67%`** | 全部 4 例误判均来自 `PROD-W2-02` |
| **Layer-2 Three-Gate (`LangDetect` CLD)** | `6` | `6` | `0` | **`100.00%`** | 严格遵守 ≥40 字符 + `isReliable` + ≥80% 三道闸；中文目标从不调用 CLD |
| **Safari Parity (`detectLanguage === null`)** | `2` | `2` | `0` | **`PASS`** | 无检测器时中文靠文字系统零泄露，拉丁语保守放行不误跳过 |

### 1.4 5 路多源媒体字幕实测（未修改生产模块 · 60s 预翻窗口 · `UX-09` 单行预算 · `UX-12` 零静默丢句）

| Stream ID | 生产解析模块 | 视口 | 解析→合并 | 稳态 60s 命中 | 全 tick 命中 | 单行合规（校验数） | 静默丢句 | 标签泄露 | 专项验证 |
|---|---|---|---:|---:|---:|---:|---:|---:|---|
| `media-01-youtube-tech-talk` | `content-youtube.js` | `860px` | `25 → 25` | `95.0%` | `98.63%` | **`100%`** (`588`) | **`0`** | **`0`** | `+75s` 跳转恢复 **`1,250 ms`** |
| `media-02-podcast-webvtt-transcript` | `content-podcast.js` | `736px` | `18 → 18` | **`100.0%`** | **`100.0%`** | **`100%`** (`934`) | **`0`** | **`0`** | `2` 条 `zh-CN` 同语跳过，**`0` API 泄露** |
| `media-03-twitter-hls-vtt-segments` | `content-twitter.js` | `420px` | `15 → 15` | **`100.0%`** | **`100.0%`** | **`100%`** (`755`) | **`0`** | **`0`** | 4×30s HLS 分片去重拼接、`<b>/<i>` 标签零泄露 |
| `media-04-asr-source-noisy-stream` | `asr-source.js` | `760px` | `15 → 15` | **`100.0%`** | **`100.0%`** | **`100%`** (`966`) | **`0`** | **`0`** | 瞬态 HTTP 500 重试恢复 `true`；耗尽显现可见错误 `1/1` |
| `media-05-rapid-fire-multispeaker` | `subtitle-adapter.js` | `340px` (Mobile) | `60 → 30` | **`100.0%`** | **`100.0%`** | **`100%`** (`912`) | **`0`** | **`0`** | 窄屏单行分页零溢出 |
| `media-05-rapid-fire-multispeaker` | `subtitle-adapter.js` | `860px` (Desktop) | `60 → 30` | **`100.0%`** | **`100.0%`** | **`100%`** (`912`) | **`0`** | **`0`** | 宽屏单行分页零溢出 |
| **合计 / 汇总** | **5 源 6 跑** | — | — | **非跳转 `100.0%`** | **`99.77%`** | **`100.0%` (`5,067`)** | **`0`** | **`0`** | `0` 同语 API 泄露 |

---

## §2 发现的 3 处真实生产缺陷（`PROD-W2-01` – `PROD-W2-03`）

| Bug ID | 严重度 | 源码位置 | 实测现象与证据 |
|---|:---:|---|---|
| **`PROD-W2-01`** | Medium | `extension/content/dom-processor.js:188-202,265-275` | 真实 Chrome 运行 `w2-01-tech-docs-code-cli-math` 时，未标注 `translate="no"` 的 `.katex-html[aria-hidden="true"]` 未被跳过，导致原始公式字符 `"alpha + beta = 1"` 混入发往翻译 API 的提示词（`<math>` 与带 `translate="no"` 的 KaTeX 100% 保护）。原因：遵循 `domain-design §3 1A-1` 未通用剪除 `aria-hidden`，但尚未对 KaTeX/MathJax 可视渲染层作保护。 |
| **`PROD-W2-02`** | Medium | `extension/content/translation-core.js:159-176` | `isAlreadyTargetLanguage()` 的 `FOREIGN_LETTER_FLOOR = 8` 对中/日技术内容过于激进：仅包含单个常见英文技术词（如 `Kubernetes`、`TypeScript`、`WebAssembly`、`Cloudflare Workers`、`SpeechAnalyzer`）的纯中文/纯日文技术段落 **`4/4`（`100%`）** 绕过同语跳过并浪费外部 API 请求。 |
| **`PROD-W2-03`** | Low | `extension/content/content-webpage.js:73-76` | `WebpageTranslator` 逐段独立调用 `TranslationAPI.translate`、无文档术语表或滚动上下文，导致长篇工程文章出现真实跨段术语漂移：`deepseek-v4-flash` **`84.21%`**（`circuit breaker` 在 `断路器`/`熔断器` 间摇摆、`Vance` 在 `万斯`/`vance` 间摇摆），`qwen3.8-flash` **`89.47%`**（`idempotent retry` `幂等性重试`/`幂等重试`、`detention` `羁押`/`拘留`）。 |

---

## §3 Part 2 — `BM-UX Tier 2` 真机矩阵与端侧模型资源/内存基线（`bench/results/ux-tier2-v1.json`）

### 3.1 `BEL-339` 16 格交互响应矩阵（12/16 继承已测 + 4/16 真机诚实待测）

- **来源基线**：[`docs/baselines/app-rt-before-after.md`](../../../baselines/app-rt-before-after.md)（`6a5157ce` / `dff8808c`）。
- **核心已测改善保留**：Tier 0 1x `74/74 ALL OK / 0 BREACH / 0 JANK / 0 LongTasks`；Tier 0 4x `driveEnter P99 198.4 → 71.1 ms (-64%)`；Tier 1 Mac `ttsProbeMain 103.77 → 0.07 ms (1,400×)`、`Keychain cold main 38.09 → 0.03 ms (1,270×, main=0)`、China `gearOpen P90 185.2 → 34.0 ms (5.4×, 0 jank)`。
- **只读 USB 拓扑检测**（`xcrun devicectl list devices`，UDID 严密脱敏）：
  - 物理已连设备：**`1` 台** — `iPhone 14 Pro (iPhone15,2)`，`state: connected`，`transport: USB`，`udid: <REDACTED>`。
  - 物理 iPad：**未连接**（`physicalIpadConnected: false`）；模拟器设备 `4` 台（均 `shutdown`）。
- **4 格 Tier 2 真机状态**：`tier2-global-iphone`、`tier2-global-ipad`、`tier2-china-iphone`、`tier2-china-ipad` 全部诚实标为 **`pending-non-destructive-daytime-install`**（`metrics: null`，`provenance: "pending"`）—— 严格遵守 `DEV-23`（绝不自动卸载/覆盖用户真机已装版本）与 100% 静默约束，零编造。

### 3.2 Apple M2 Pro（12 核 / 16 GB / macOS 27.0）端侧阶段实测 RSS / TTI / RTF（`$0.00`、100% 静默）

| Stage ID | 状态 | Cold TTI | 峰值 RSS | 物理足迹 Footprint | CPU% | RTF | 备注 / 实测明细 |
|---|---|---:|---:|---:|---:|---:|---|
| `idle_node_minimal` | `measured` | `120 ms` | **`41.06 MB`** | `12.86 MB` | `81.8%` | — | Node `v26.10.0` 最小进程（V8 heap `3.73 MB`） |
| `idle_app_bundle_boot` | `measured` | **`59 ms`** | **`93.52 MB`** | `65.44 MB` | `94.1%` | — | 本地构建 `dist-app/`（`8,169 KB` `ExtEngine.js + Script.js` 加载，heap `12.78 MB`） |
| `idle_swift_minimal` | `measured` | `339 ms` | **`5.66 MB`** | `1.81 MB` | `0.0%` | — | 最小 Swift Foundation 可执行文件 |
| `macos_avspeech_silent_tts` | `measured` | `2,024 ms` | **`45.13 MB`** | `11.25 MB` | `15.7%` | **`0.11`** | 静默 `write(_:toBufferCallback:)` 4 条 EN/ZH（`29.88s`），TTFA P50 **`328.1 ms`** |
| `apple_speech_analyzer_active` | `measured` | **`508 ms`** | **`19.58 MB`** | `6.61 MB` | `8.3%` | **`0.0442`** | 真实 `sa-batch-mac.swift` 跑 4 条 16 kHz EN+ZH PCM（`29.88s`，总墙钟 `1,818 ms`；注：推理主内存位于系统 XPC 守护进程） |
| `ecapa_lid_swift_policy` | `measured` | `318 ms` | **`6.98 MB`** | `2.03 MB` | `0.0%` | — | 生产 `app/native/lid-ecapa.swift` 策略二进制，18/18 策略断言全绿 |
| `sherpa_piper_en_tts` | `measured` | `448.1 ms` | **`258.58 MB`** | `241.94 MB` | `73.5%` | **`0.05`** | `en_US-lessac-medium`（合成 `4.90s` 仅 `260.6 ms`） |
| `sherpa_piper_zh_tts` | `measured` | `629.8 ms` | **`304.23 MB`** | `287.66 MB` | `130.9%` | **`0.06`** | `zh_CN-huayan-medium`（合成 `5.89s` 仅 `329.7 ms`） |
| `sherpa_kokoro_int8_tts` | `measured` | `767.7 ms` | **`490.00 MB`** | **`470.97 MB`** | `115.5%` | **`0.74`** | `SYS-4` 发货 Kokoro INT8 多语模型（合成 `4.21s` 用时 `3,136.2 ms`），**定量印证 `SYS-4` 单模型常驻内存包络** |
| `ecapa_lid_coreml_weights` | `not-installed-locally` | `null` | `null` | `null` | — | `null` | 清单包 `37.78 MiB`（`app/device-models.config.js`）；本机未落盘，零编造 |
| `sensevoice_int8_e1_b1` | `not-installed-locally` | `null` | `null` | `null` | — | `null` | 清单包 `152.88 MiB`；历史评测指针 `sa-sv-36-llm-judge-20261113/INDEX.md`，零编造 |
| `silero_vad_onnx` | `not-installed-locally` | `null` | `null` | `null` | — | `null` | 清单包 `0.61 MiB`；本机未落盘，零编造 |

### 3.3 30 分钟（`1,800s`）静默连续耐力 & 真机电量/温控

- **`src/app/listen-model.js` 30 分钟连续听译耐力（确定性虚拟时钟 `1,800s`）**：
  - 输入 `300` 轮语句 + 故障注入（`30` 次 partial 塌缩、`20` 次串话、`25` 次回声）→ 输出 `300` 行，UI 缓冲严格稳住 `HISTORY_MAX = 200`；**`0` 重复、`0` 丢句、`0` 回声泄露**（`25/25` 精准拦截）、**`0 ms` 延迟漂移**。
  - 资源与定时器：RSS `48.52 → 55.23 MB`（`+6.71 MB`）、V8 Heap `15.76 → 17.76 MB`（`+2.00 MB`）、`1,851` 个定时器全数清理（**`0` 泄漏**，峰值并发 `4`）。
- **`extension/content/learn-driving.js` 30 分钟离线播客/驾驶复习耐力（`1,800s`）**：
  - `50` 卡牌组连续播放 `180` 卡 / `1,260` 次朗读调用：**`100.0%` 离线缓存命中**、**`0` 静音卡顿**、**`0` 写保护违规**、RSS `55.49 → 55.58 MB`（`+0.09 MB`）、Heap `19.11 → 18.52 MB`（`-0.59 MB`）、**`0` 泄漏定时器**。
- **真机 iPhone 电量消耗与温控节流（`physicalBatteryThermal`）**：诚实标记为 **`pending-daytime-battery-run`**（`batteryDrainPctPerHr: null`、`thermalStatePeak: null`），待白天离电实测，零编造。

---

## §4 费用台账、诚实局限与复现命令

- **总费用**：**`$0.002177` USD**（`BM-Web W2` Live BYOK `$0.002177` + `BM-UX Tier 2` `$0.00`；上限 `$0.20`；**免费额度消耗 `$0.00`**）。
- **诚实局限**：
  1. `semanticHumanReview = 0`，`qualityPass = false`，`compositeScore = null` — 网页术语/代词/令牌保护为确定性自动化校验，不替代人工语义盲审。
  2. 多源媒体字幕运行真实生产解析与调度模块，但媒体流与网络延迟采用确定性虚拟时钟夹具，未连第三方 DRM 站点。
  3. 4 格物理 USB Tier 2 交互响应与离电 30–60 分钟电量/温控诚实挂起至白天非破坏性会话；本机未落盘的 3 个端侧权重包诚实标为 `not-installed-locally`。
- **本地复现命令**：
  ```bash
  node eval/bench/runners/web-quality.js --mode all --dry-run
  npm run bench:web-quality
  npm run bench:ux-tier2
  npm run bench:validate
  node --test test/bm-bench-w2-ux2.test.js test/evaluations-index.test.js
  ```
