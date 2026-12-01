# 清点：形态 × 阶段 × 契约

机器可读的同一份清点是 [`eval/baselines/inventory.json`](../../eval/baselines/inventory.json)。本页是给人读的索引。每一格的状态和证据摘录以 JSON 为准，`node eval/baselines/check.js` 会核对摘录还在源文件里。

读数日期写在 JSON 的 `readOn`（2026-12-01）。对照的 `origin/main` 是 `1d786562cf4f8fc431e66d256038fcde74c13d36`（#763，照抄真实 ColSpan/RowSpan）。此前对照 `0ed23d5b05dee40afcb8394835abcc29665131b8`（#761），再此前对照 `dbd4b0ce67722111fb8d8bb792759df911c78b25`。[#760](https://github.com/belliedmonkey/belliedmonkey-translator/pull/760)（`a600aa5f`，清点）先合入，当时对照的是 `372a4c7bfd4aa2f673da6ca2c6b644cc09a0c801`。[#759](https://github.com/belliedmonkey/belliedmonkey-translator/pull/759)（`41df7079`，官方 Ofsted DOCX 的 walk abort 修复）在它之后合入，所以 #760 里「walk abort 仍未恢复」已经过时。随后 [#758](https://github.com/belliedmonkey/belliedmonkey-translator/pull/758)（`dbd4b0ce`，听译同段双识别仲裁）合入当前 main。它不改 `extension/learn/doc-core.js` 与 `doc-reader.js`（blob 与 `41df7079` 相同）。这次清点不重测听译。更早的授权合入是 [#754](https://github.com/belliedmonkey/belliedmonkey-translator/pull/754)（`a1876d3f`，cascade 分句契约）、[#755](https://github.com/belliedmonkey/belliedmonkey-translator/pull/755)（`34daa672`，文档表格保持网格）和 [#757](https://github.com/belliedmonkey/belliedmonkey-translator/pull/757)（`372a4c7b`，离线评测入口）。早先那次接线刷新对照的是 `a6e1de92ad53b90ecc46ece697ea4c35f7d218b4`，那一笔只作历史，不再当作当前源码。产品版本写在 `sourceVersion`（与 `package.json` 同为 1.23.5）。短行几何回退记在这一次：整张表没有真实跨度时，4 格表头对 7 格数据行可以补成 1、2、2、2，3 格对 5 格补成 1、2、2；对不齐保持 1。推出来的数不写回结构节点。无标记画线 PDF 仍没有几何回退。本地官方咨询 PDF（sha256 `73a7e9c0f9df3de7426e6694ced841a6217128782a096bc794d6f95e07a61022`，454719 字节，不入库）第 19 页表头变成 1、2、2、2，第 18、20、21 页变成 1、2、2，73 与 90% 仍分开。这不是测量跑次。`measurement` 保持 `none`，`inventoryKind` 是 `wiring-refresh`。样本仍是 0。`bel251-set-20261201-s0` 是后来的授权空切集，这次清点没有重测。本页所有质量、延迟、成本都是 **待测**。这不是质量通过，也不是 BEL-251、BEL-250、BEL-248、BEL-249 或 BEL-317 完成。

科学家盒子上的研究树（`/workspace/research/three-tracks-20261123/baseline-acceptance/bel-250-refresh-20261201/`，inventory sha256 `ce4f7d39af28dba3c1613746d654f3f1c37e6daeb15d7a4e76559a1633434fbc`）在这台机器上没有挂载。这里的 JSON 是按当日源码和已公布的 12×11 计数重建的，不是那份文件的逐字节拷贝。格子正文里写「待核」的，状态就是 `pending`。

状态词：

| 词 | 含义 |
|---|---|
| `wired` | 从用户入口到该阶段的调用能在源码里指出来 |
| `adjacent` | 源码里有这条路径，但它是另一种业务，不能顶替上一行 |
| `applies` | 该形态的调用链上有这个阶段 |
| `route-dependent` | 有，但是否走上取决于模式、flavor、端或设置 |
| `opt-in` | 有，且默认不跑，要用户打开或点按 |
| `not-applicable` | 这条形态不用这个阶段，证据写在格子里 |
| `pending` | 本批不能证实也不能证伪 |

## 阶段

| id | 在链路里是什么 | 输入 → 输出（源码契约，未测质量） |
|---|---|---|
| `vad` | 这段是不是人声 | PCM → 是否送进 LID，或 E1 臂自己的切段锁 |
| `lid` | 这句话属于哪一门语言 | 话音 → 语言码；`lidRewriteFix` 只改这个判定 |
| `asr` | 听写 | 音频 → 文本 final / partial |
| `segmentation` | 断句或切段 | 文本或 DOM/字幕 cue → 句或段落单元 |
| `sentence-correction` | 整句矫正 | 见下节。没有同名模块 |
| `translation` | 翻译 | 文本 → 译文。页译/字幕/文档用 `buildSystemPrompt`；听译用下面两条提示之一 |
| `tts` | 朗读 | 译文 → 本机语音。只在对话听译默认打开 |
| `ocr` | 识图 | 图 → 原文文本，不翻译。提示是 `OCR_SYSTEM` |
| `extract` | 取出待译内容 | DOM、字幕稿、文件字节或系统选中文字 |
| `render` | 用户看见的结果 | 兄弟节点、叠层、听译行、文档页、弹层 |

### 整句矫正

源码里没有叫「整句矫正」的模块。和它有关的是三件不同的事：

1. **转写文本的修正。** `app/listen-core.js` 的 `buildListenPrompt` 要求只改同音、错切和数字，再翻译。输出两行 `T:` / `X:`。`LISTEN_PASS` 为 `one`，表示一次往返。`acceptCorrection` 用长度比 0.7–1.3 决定是否收下修正稿。对话的旧路和实时字幕的定稿行走 `passRow`。
2. **模型断句里的顺带修正。** `buildSegPrompt` 第 4 条允许按上下文改明显识别错。这条只在对话、且 `segRouteFor` 判为 `model` 时替代 `passRow`。输出是 `{"segments":[{"source","translation"}],"remainder"}`。
3. **不是整句矫正的东西。** 回声闸、低置信句首闸、句首补回、`lidRewriteFix`（语种判定的轻量修正）。它们改变进不进账本或判给哪一门，不产出「纠正后的整句」。

网页文字、预制字幕、文档翻译都不经过 1 或 2。

### cascade 分句契约

这是相邻阶段 `cascade-segment-contract`。对表文本已经在本检出：[`docs/cascade-segment-contract.md`](../cascade-segment-contract.md)，随 [#754](https://github.com/belliedmonkey/belliedmonkey-translator/pull/754) 合入 `a1876d3f`。效果门不标绿，读数见 [`docs/status/bel20-effect-baseline-9a9cad9b.md`](../status/bel20-effect-baseline-9a9cad9b.md)。合入文本不是质量通过，也不是 BEL-20 或 BEL-251 完成。

对话听译这一格是 `applies`：契约允许的形状走模型断句，否则走旧路。实时字幕也是 `applies`，但是因为字幕有自己的行切分，而且契约写明字幕留在旧路，不在交付范围内。其余 10 个形态是 `not-applicable`：它们不读这条契约。不适用不是因为文本还没合并。质量 **待测**。

## 听译和实时字幕怎么分

两条都从 App 首页进 `listenModel.open`。参数是 `'subtitle'` 才是实时字幕，否则是对话。会话开始时钉 `mode`。

对话在通用对话形状的引擎上可以走模型断句。字幕模式 `segRouteMode` 直接 `legacy`，注释写明字幕有自己的行协议。字幕的采集在系统声可用时用 system，否则用 mic。

2026-11-28（`9e1fb515d9d53f828924c005cb344de9dcaab870`，BEL-19）起，JS 默认在 Mac 与 iOS、global 与 china 上钉 `e1_b1`（用户显式关掉除外）。SenseVoice 清单随 `stt-start` 下发，VAD 锁 `sil0.5_thr0.3_max8`。原生 `resolveArm` 接受显式 `e1_b1`，可用范围是 iOS 26 / macOS 26，模型未就绪回退 `sa`。`speech-bridge.swift` 仍有「Release 恒 sa」注释，与函数正文不一致，真机臂 **待核**。这是路由事实，不是质量结论。

## 模型与提示词钉在哪

不要把本页抄成第二份注册表。运行时读生成的 `providers.gen.js`。本清点只钉下面这些字符串还在源文件里：

| 钉 | 文件 | 意思 |
|---|---|---|
| `qwen` 的 `defaultModel: 'qwen-plus'` | `build/providers.config.js` | 自带 key 选这个条目且不改模型时的默认 |
| `chat: 'qwen3.7-plus'` | `build/grant-models.config.js` | 免费额度对话档 |
| `stt` / `tts` 同文件 | 同上 | 额度转写档与朗读档 |
| `qwen_asr` 的 `qwen-audio-3.0-asr-flash` | `build/stt.config.js` | 中国版注册的整段转写条目，不是听译默认臂 |
| 四条提示 | `P_CORRECT` `P_SEG_PROMPT` `P_PAGE` `P_OCR` | 修正+翻译、断句+翻译、页译、识图 |

听译实际发出的模型是当场 `cfg.tr.model`。空字符串表示走该 provider 的默认。水位文件里的 “qwen plus” 是历史快照，不能代替这个规则。实时音频对话助手不是听译，也不是实时字幕。本对照提交是 `1d786562`（#763），其历史上含 #761、#760、#759 与 #758。#758 不改文档解析。这次不重测听译。#754 与 #755 的边界仍按本页后文。仍未合并的登记变更不写成现网能力。pdf.js 只在结构节点带有属主为 Table 的 ColSpan/RowSpan（整数大于 1，且不超过 256）时给出 `colSpan` / `rowSpan`，阅读器照抄，且不改写这份真实跨度。整张表都没有这些属性时，短行可以按非空白墨迹补 colspan；对不齐保持 1。推出来的数不写回结构节点。无标记画线 PDF 仍没有几何回退。这不是质量通过。

## 矩阵

完整 12 形态 × 11 阶段在 JSON 的 `cells`，共 132 格。汇总（检查器会重算）：

| 公布用词 | 格子状态 | 格数 |
|---|---|---|
| 适用 | `applies` + `route-dependent` + `opt-in` | 54 |
| 不适用 | `not-applicable` | 71 |
| 待核 | `pending` | 7 |

待核的 7 格仍是：点按转写的 VAD 与 LID，Mac 离线桥的 VAD、LID、切段与呈现，系统翻译弹层如何切段。真机听写臂的注释冲突写在听译/字幕的 ASR 格备注里，那两格仍是 `route-dependent`（计入适用），不另开第 8 个待核格。

形态 id：

`realtime-listen` · `realtime-subtitles` · `webpage-text` · `webpage-youtube` · `webpage-x-video` · `webpage-podcast-timed` · `webpage-ai-transcript` · `document` · `adjacent-mac-offline-file` · `adjacent-quick` · `adjacent-system-translate` · `adjacent-agent-host`

阶段 id：

`vad` · `lid` · `asr` · `segmentation` · `cascade-segment-contract` · `sentence-correction` · `translation` · `tts` · `ocr` · `extract` · `render`

读某一格时同时看 `note`。`not-applicable` 也有证据，避免以后把「没写」当成「没查」。

补记两处容易混的入口。Apple Podcasts 与小宇宙网页不走播客字幕叠层，只走网页文字。宿主 `translate_page` 在有宿主凭证且文本非空时是一次译到 `zh-CN` 的调用，App 没有 `translatePage` 端口。`docs/domain-design.md` §2.7 的 CLI 在这份检出里没有源码，不在上表。

## 平台与语言

本批没有把矩阵填成「已覆盖的语言 × 平台」分数表。源码能确定的只有路由差异，例如中国版不走 intl Mac 的 `e1_b1`，泰语 Grok 开关默认关，系统翻译弹层是 iOS 扩展点。某语言在某端的识别质量 **待测**。

## 场景

口音、噪声、专名、数字、纠正过度、语义保真：没有授权样本，所以覆盖格全部留空。计划见 [samples.md](samples.md)。

已有证据只作指针，不作质量通过，见 [evidence-pointers.md](evidence-pointers.md)。归因、回归和版本治理见 [attribution.md](attribution.md)、[regression.md](regression.md)、[version-governance.md](version-governance.md)。
