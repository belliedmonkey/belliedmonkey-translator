# 文档与其他形态端到端协议

每条分开。全部 **待测**。没有授权的 PDF、Word 或图片样本。

## document

适用范围：扩展文档页与 App 文档页共用 `DocCore` / `doc-view.js`。版本见清点。

能进的种类：`pdf`、`docx`、`txt` / `md`、`png` / `jpeg` / `webp`。`pptx`、`xlsx`、`epub` 和 OLE `.doc` 是 `unsupported`。不支持不是待测，是源码已写明的结果。

用户可见维度：

- 提取完整性：文字层里的字是否进了段落或格子
- 阅读顺序：没有可用结构树时，`paragraphsFromTextItems` 仍按 y 再按 x。双栏没有专门处理，也没有脱离滚动的双栏同步
- 表格/版式：[#755](https://github.com/belliedmonkey/belliedmonkey-translator/pull/755) 已在 main（`34daa672`）。`docx` 的 `w:tbl` 保持为表（`gridSpan` / `vMerge`，格内嵌套表也保持为表）。带标记的 PDF 走 `blocksFromStruct`。格子是翻译单元，不把一整行拼成一次请求。这只说明结构还在，不是语义验收
- 仍在的限制，不能写成已经修好：随包的 pdf.js 只在结构节点带有属主为 Table、且整数大于 1（不超过 256）的 ColSpan / RowSpan 时给出 `colSpan` / `rowSpan`，阅读器照抄。整张表都没有这些属性时，短行可以按非空白墨迹对齐到众数行或至少两行且列中心递增的最宽行：4 格表头对 7 格数据行补成 1、2、2、2，3 格对 5 格补成 1、2、2；对不齐保持 1。真实跨度不被改写。推出来的数不写回结构节点，也不是文件里的 /ColSpan。不推 rowspan。没有可用结构树的页，包括无标记的画线 PDF，仍回落文本项，没有几何回退。本地官方咨询 PDF（sha256 `73a7e9c0f9df3de7426e6694ced841a6217128782a096bc794d6f95e07a61022`，454719 字节，不入库）第 19 页表头从四个 1 变成 1、2、2、2，第 18 页和第 20 页从三个 1 变成 1、2、2，第 21 页同样从三个 1 变成 1、2、2；73 与 90% 仍是分开的格子。这不是测量跑次，也不是质量通过。官方 Ofsted DOCX 的 walk abort 已由 [#759](https://github.com/belliedmonkey/belliedmonkey-translator/pull/759)（`41df7079`）修好；#760 清点里那句「仍未恢复」是在 #759 合入之前写的。本协议用 DocCore 重读了官方文件（sha256 `60b1171cd91b2481dc230b34bb889867a65dff37a98f99343956b456dc946881`，625592 字节，不入库）：正文 14 表 / 65 行 / 254 个格子元素，其中 245 个非空；rowspan 合计 258，因为 4 个空的 vMerge 延续格是已覆盖的槽（254+4=258）。footer4 单独成页：1 表 / 3 行 / 5 格，不混进正文。这恢复的是源表格网格，不是翻译，也不是质量通过。没有新分数，也没有冻结集跑次。`samples` 记录仍是 0。`bel251-set-20261201-s0` 是授权的空目录切集，不是这次测量。这一维在有授权样本之前不能报通过。不是 BEL-251、BEL-250、BEL-248、BEL-249 或 BEL-317 完成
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

无。表格「保留」若要定一个比例，先有授权文档样本和阅读顺序的人工对照。`bel251-set-20261201-s0` 是授权的空目录切集，样本记录仍是 0。本批不设门槛。官方 DOCX 正文的 14 表 / 65 行 / 254 个格子元素（rowspan 合计 258）是这次源结构重读，不是新的质量测量，也不设成通过线。许可公开输入不写进 `frozen-sets.json`。抽取运行器，以及 v1 / v2 上 `officialRun` 与 `qualityPass` 仍为 false，见 [protocol.md](../protocol.md)。那不是本形态的测量。
