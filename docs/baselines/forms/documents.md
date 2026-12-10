# 文档与其他形态端到端协议

每条分开。质量、语义和端到端仍全部 **待测**（`qualityPass=false`，`semanticHumanReview=0`）。许可 / 公开文档输入集 v2 [`bel251-lp-documents-20261208-v2.json`](../../../eval/baselines/frozen-sets/bel251-lp-documents-20261208-v2.json) 已有 4 条（Open Government Licence v3.0）：Ofsted 咨询结果报告的 DOCX 与 PDF、TNA《Open Government Licence: Guidance for information providers》短 PDF、DWP Leader's Guide on Accessibility v0.1 DOCX，并已在其上做过免费离线抽取跑次（`runClass=licensed-input-pipeline`，`cost.requests=0`）。它不是真实用户失败样本：`samples.json` 仍是 `samples-0`，`records` 为空。v2 里没有图片输入。

## document

适用范围：扩展文档页与 App 文档页共用 `DocCore` / `doc-view.js`。版本见清点。

能进的种类：`pdf`、`docx`、`txt` / `md`、`png` / `jpeg` / `webp`。`pptx`、`xlsx`、`epub` 和 OLE `.doc` 是 `unsupported`。不支持不是待测，是源码已写明的结果。

用户可见维度：

- 提取完整性：文字层里的字是否进了段落或格子
- 阅读顺序：没有可用结构树时，`paragraphsFromTextItems` 仍按 y 再按 x。双栏没有专门处理，也没有脱离滚动的双栏同步
- 表格/版式：[#755](https://github.com/belliedmonkey/belliedmonkey-translator/pull/755) 已在 main（`34daa672`）。`docx` 的 `w:tbl` 保持为表（`gridSpan` / `vMerge`，格内嵌套表也保持为表）。带标记的 PDF 走 `blocksFromStruct`。格子是翻译单元，不把一整行拼成一次请求。这只说明结构还在，不是语义验收
- 仍在的限制，不能写成已经修好：随包的 pdf.js 只在结构节点带有属主为 Table、且整数大于 1（不超过 256）的 ColSpan / RowSpan 时给出 `colSpan` / `rowSpan`，阅读器照抄。整张表都没有这些属性时，短行可以按非空白墨迹对齐到众数行或至少两行且列中心递增的最宽行：4 格表头对 7 格数据行补成 1、2、2、2，3 格对 5 格补成 1、2、2；对不齐保持 1。真实跨度不被改写。推出来的数不写回结构节点，也不是文件里的 /ColSpan。整张表没有整数 RowSpan（大于 1、不超过 256）时，没有内容子节点的格子，如果正上方那格从同一列开始、colspan 相同、并且它的 rowspan 正好接到这一行，就并进上方那格，自己不再占一格（[#789](https://github.com/belliedmonkey/belliedmonkey-translator/pull/789)，`314e644c`；`docs/domain-design.md` §2.5 rule 7）。只有空白文字的格子仍留下。已经有整数 RowSpan 的表不再推断，抄来的跨度不被改写。这个推断出的 rowspan 不写回结构节点，也不是文件里的 /RowSpan。没有可用结构树的页，包括无标记的画线 PDF，仍回落文本项，没有几何回退。本地官方咨询 PDF（sha256 `73a7e9c0f9df3de7426e6694ced841a6217128782a096bc794d6f95e07a61022`，454719 字节，不入库）第 19 页表头从四个 1 变成 1、2、2、2，第 18 页和第 20 页从三个 1 变成 1、2、2，第 21 页同样从三个 1 变成 1、2、2；73 与 90% 仍是分开的格子。#789 之后，同一 PDF 第 18–21 页表头首格「Response」在阅读器网格里是 rowspan 2，下一行从「Number of responses」开始；阅读器 UI DOM 与块层的研究复测里，这 4 页与官方 Ofsted DOCX 阅读器第 23–26 页逐格一致（块层 PDF rowspan>1 = 4，max 2），非目标页、DOCX 路径和 colspan 没有回归。这是结构对齐观察，不是测量跑次，不是质量通过，也不是 H2 产品通过：规则边界用户已于 2026-12-09 定口径：T10 = B4-3 + B5-1 + B12-1。B4-3 逐类决定，只有 object、只有空段落、零子节点但带 alt 的三类格子都算空延续格，可以往上并（13:22、13:25 Asia/Shanghai）；B12-1 盘点的 3 份许可 PDF（DfE、Explain/Cabinet Office、BLM）算 B5-3 所等的链式形态，B5 选 B5-1：允许往上跳过空的或被覆盖的格子，取最近一个非空格，即现状实现（13:50 Asia/Shanghai）；BLM 7 页维持 B5-1（17:09 Asia/Shanghai）。净效果维持现状实现 S1，算法不需要改。这是用户 2026-12-09 的口径决定，不是质量通过，不是 H2 产品通过。X4 反向用户于 2026-12-10 10:09（Asia/Shanghai）裁定「维持现状：两格都留，不并，记作用户口径下与现状相同，不再单列」；此前 05:37 选择「X4 记下来，以后单独决定」，已被 10:09 覆盖。不改 B5-1。T10 判定条件用户同日 05:37（Asia/Shanghai）选择「口径已定就算 T10 通过」，T10 口径已于 2026-12-09 13:50（Asia/Shanghai）定为 B4-3 + B5-1 + B12-1，所以按这个用户选定的判定条件，T10 算通过。这一判定只是按用户选定的判定条件得出，不是质量通过，不是 H2 产品通过，不是产品已验收，也不是 Done，窄页栏下纵向合并是否看得出来仍待人看。列错位（2026-12-10，研究侧观察）：带标记的 PDF 里，源 PDF 的结构树可能把一段内容挂到同行相邻的格子下，阅读器按结构顺序从左到右放格，所以阅读器里这一格所在的列会和页面版面不一致。研究侧只读查了 BLM、C1 DfE、C2 Explain 3 份许可 PDF：BLM p240 的 7,625,030 /b/ 在内容流里画在 Total Acres 列，结构树却把 MCID 28 挂在该行第 5 个 TD（Total Miles 位置）下，第 4 个 TD（Total Acres 位置）是空 TD，结构格不缺，也没有跨列，所以 doc-core 按结构顺序把它放到 c4（Total Miles）；BLM p170 r85 的 100 方向相反，页面上看在 Reclamation Fund 列，结构树放在 c3（Indian Trust 列），机制相同。同类合计 BLM 2 格，C1 DfE 0，C2 Explain 0；后来针对「同一行只有一个数值」和「同行相邻结构格为空」两类格子又复核了一遍，新发现的同类是 0，旧的这两处仍成立。严格按「一行只有一个数值」说，p240 不算孤立，同一行还有 Number=34，它进入那次复核是因为左边 Total Acres 的结构格是空的。这与 B5 向上合并无关：B5 只改 rowspan，不改列号，S1 和 S2 下这两格的列位相同。相关但不算同类：BLM p94 视觉上跨列合并，结构树没有标 ColSpan；横向续表的结构列号整体偏移，但每页页内视觉列与结构列对应。这是研究侧观察，不是产品缺陷已确认或已修复，不改 B5-1，不是质量通过，也不是 Done。官方 Ofsted DOCX 的 walk abort 已由 [#759](https://github.com/belliedmonkey/belliedmonkey-translator/pull/759)（`41df7079`）修好；#760 清点里那句「仍未恢复」是在 #759 合入之前写的。本协议用 DocCore 重读了官方文件（sha256 `60b1171cd91b2481dc230b34bb889867a65dff37a98f99343956b456dc946881`，625592 字节，不入库）：正文 14 表 / 65 行 / 254 个格子元素，其中 245 个非空；rowspan 合计 258，因为 4 个空的 vMerge 延续格是已覆盖的槽（254+4=258）。footer4 单独成页：1 表 / 3 行 / 5 格，不混进正文。这恢复的是源表格网格，不是翻译，也不是质量通过。没有新分数。v2 许可输入上已有免费离线抽取跑次（`runClass=licensed-input-pipeline`，`cost.requests=0`），但 `officialRun` 与 `qualityPass` 仍为 false。`samples` 记录仍是 0。`bel251-set-20261201-s0` 是授权的空目录切集，不是这次测量。这一维仍不能报通过：语义人审完成数是 0。不是 BEL-251、BEL-250、BEL-248、BEL-249 或 BEL-317 完成
- 列表：DOCX 列表项的块种类仍是 `heading` 或 `paragraph`，并带可选 `list`（`numId`、`ilvl`、`fmt`、`marker`），阅读器把同一区域里连续的列表块画成 `ol` / `ul` / `li`，按 `ilvl` 嵌套（`docs/domain-design.md` §2.5 rule 8，BEL-343）。[#791](https://github.com/belliedmonkey/belliedmonkey-translator/pull/791) 已在 main（`76779ec2`）：抽取运行器按 DocReader 页块的 `blockId` 把可选 `list` 抄进 `units.json` 的对应单元；`DocCore.unitsFor` 本身仍不拷 `list`，见 [protocol.md](../protocol.md)。tip `314e644c` 上，v2 的 DWP DOCX 302 个单元里 139 个带 `list`，与 DocReader 页块 139/139 一致；Ofsted DOCX 3 个。阅读器 UI 上 DWP 是 46 个 list 元素 / 139 个 li / 139 个 marker。这是结构观察，`docx-list` 观察标着 `notGold=true`，不是列表金标，不是质量通过。这一条不覆盖 PDF 列表。
- OCR：仅当图片，或 PDF 某一页没有文字层，并且引擎支持 vision、又不是免费额度拦截时才调用。有文字层的 PDF 不走 OCR

输入：用户选择的文件。输出：按页的双语阅读。段落仍是段落，表仍是表。翻译提示与网页文字相同。没有整句矫正，没有 ASR。

扫描页 OCR 的质量 **待测**。空文字层会触发识图，这只说明调用存在。

## adjacent-mac-offline-file

Mac App 上 `offlineVideoAsr` 默认关。桥不导入听译，也不导入翻译引擎。python 模块不在本仓库，所以 VAD、LID、切句都是 `pending`。

它不是 `webpage-youtube`、`webpage-podcast-timed` 或 `webpage-ai-transcript`。即使以后测了转写字错率，也不写入那三张表。

## adjacent-quick

Mac 选中文字走 `TranslationAPI.translate`。框选屏幕走 `TranslationAPI.ocr` 再翻译。维度是选中文本是否被翻完，以及截图识字是否漏行。 **待测**。不是网页文字基线，也不是文档基线。

## adjacent-system-translate

iOS/iPadOS 系统「翻译」拉起 `TranslationUIProviderExtension`。源语言不由系统传入，译成用本机设置。源码注释里的 1.2–1.4 秒是当时的真机观察，不是本协议记录的基线，不转抄为达标数字。 **待测**。

## adjacent-agent-host

`translate_page` 与 `translate_video_captions` 在 `agent/contract.js`。有宿主 key 或宿主订阅、且文本非空时，`agent/host-transport.js` 打一枪，系统提示是 `Translate to zh-CN`，调用方自己切段，单段最多 2000 个码点。空文本是计费探针。回执不带回译文。

App 的 `shell-model.js` 只实现 `openSetup` 与 `enterSubtitle`。这里没有 `translatePage` 端口，所以这一枪不是扩展里 `DomSegmenter` 的整页翻译，也不是 YouTube timedtext。质量 **待测**。即使以后测了这一枪，数字也不写入 `webpage-text` 或 `webpage-youtube`。

## 没有另列的形态

学习/复习只消费已经产生的句对。它不是另一种翻译业务。

`docs/domain-design.md` §2.7 写过一个翻译 CLI。这份检出里没有 `cli/`，也没有 `build/cli-bundle.js`，所以 CLI 不进矩阵。源码进库之后再单列，在那之前不把它算成已接线形态。

## 门槛

无。表格「保留」若要定一个比例，先有授权的真实用户文档样本和阅读顺序的人工对照。v2 许可公开输入可以做结构观察，但它不是真实用户失败样本，也不代替人工对照。`bel251-set-20261201-s0` 是授权的空目录切集，样本记录仍是 0。本批不设门槛。官方 DOCX 正文的 14 表 / 65 行 / 254 个格子元素（rowspan 合计 258）是这次源结构重读，不是新的质量测量，也不设成通过线。许可公开输入不写进 `frozen-sets.json`。抽取运行器，以及 v1 / v2 上 `officialRun` 与 `qualityPass` 仍为 false，见 [protocol.md](../protocol.md)。那不是本形态的测量。
