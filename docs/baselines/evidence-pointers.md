# 证据指针

这些是指针。它们不是质量通过，不是场景覆盖，也不是 1.23.5 的逐格复跑。端到端仍 **待测**。语义人审完成数是 0。

## 2026-12-01 国际版 App 实时字幕

国际版 App 1.23.4（191）有一次 Live Subtitles 全链：8 对，免费额度增加 $0.001485，语义人审 0。RESULT sha256 `34b31e4fe409c00b0b505beb43e87d7a87380cb6268fe42f4491adaa7236ef05`。

这一次只映射到 `realtime-subtitles`。它不是对话听译 `realtime-listen`。Qwen 的实时音频对话助手也不是听译。

## 仍站得住的源码限制

对照 `1d786562cf4f8fc431e66d256038fcde74c13d36`（#763 照抄真实跨度）。[#761](https://github.com/belliedmonkey/belliedmonkey-translator/pull/761)（`0ed23d5b05dee40afcb8394835abcc29665131b8`）把清点落到当时的 main。walk 重读仍是下面这一笔，这次不重测听译。[#760](https://github.com/belliedmonkey/belliedmonkey-translator/pull/760)（`a600aa5f`）把清点对照改到 `372a4c7bfd4aa2f673da6ca2c6b644cc09a0c801`，当时 [#759](https://github.com/belliedmonkey/belliedmonkey-translator/pull/759) 还没合入。#759（`41df7079`）随后合入，官方 Ofsted DOCX 的 walk abort 已不在当前 main 上。[#758](https://github.com/belliedmonkey/belliedmonkey-translator/pull/758)（`dbd4b0ce`）再合入听译仲裁，不改文档解析。早先对照 `a6e1de92ad53b90ecc46ece697ea4c35f7d218b4` 时，文档表还写着「双栏 / 表格不做特判」，[#755](https://github.com/belliedmonkey/belliedmonkey-translator/pull/755) 尚未合入。那句摘录已经不在 `extension/learn/doc-core.js`。

- 文档表格：[#755](https://github.com/belliedmonkey/belliedmonkey-translator/pull/755) 已合入（`34daa672`）。`docx` 的 `w:tbl` 保持为表；带标记的 PDF 走结构树。这不是质量通过。pdf.js 只在结构节点带有属主为 Table 的 ColSpan/RowSpan（整数大于 1，且不超过 256）时给出 `colSpan` / `rowSpan`，阅读器照抄，且不改写这份真实跨度。整张表都没有这些属性时，短行可以按非空白墨迹对齐到众数行或至少两行且列中心递增的最宽行：4 格表头对 7 格数据行补成 1、2、2、2，3 格对 5 格补成 1、2、2；对不齐保持 1。推出来的数不写回结构节点，也不是文件里的 /ColSpan。不推 rowspan。这是本节所对照的 `1d786562` 上的说法。后来 [#789](https://github.com/belliedmonkey/belliedmonkey-translator/pull/789)（`314e644c`）加了纵向 rowspan 推断：整张表没有整数 RowSpan（大于 1、不超过 256）时，没有内容子节点的格子，如果正上方那格从同一列开始、colspan 相同、并且它的 rowspan 正好接到这一行，就并进上方那格，自己不再占一格（`docs/domain-design.md` §2.5 rule 7）。只有空白文字的格子仍留下。已经有整数 RowSpan 的表不再推断，抄来的跨度不被改写。这个推断出的 rowspan 不写回结构节点，也不是文件里的 /RowSpan。这是结构对齐观察，不是测量跑次，不是质量通过，也不是 H2 产品通过：规则边界用户已于 2026-12-09 定口径：T10 = B4-3 + B5-1 + B12-1。B4-3 逐类决定，只有 object、只有空段落、零子节点但带 alt 的三类格子都算空延续格，可以往上并（13:22、13:25 Asia/Shanghai）；B12-1 盘点的 3 份许可 PDF（DfE、Explain/Cabinet Office、BLM）算 B5-3 所等的链式形态，B5 选 B5-1：允许往上跳过空的或被覆盖的格子，取最近一个非空格，即现状实现（13:50 Asia/Shanghai）；BLM 7 页维持 B5-1（17:09 Asia/Shanghai）。净效果维持现状实现 S1，算法不需要改。这是用户 2026-12-09 的口径决定，不是质量通过，不是 H2 产品通过。X4 反向用户于 2026-12-10 10:09（Asia/Shanghai）裁定「维持现状：两格都留，不并，记作用户口径下与现状相同，不再单列」；此前 05:37 选择「X4 记下来，以后单独决定」，已被 10:09 覆盖。不改 B5-1。T10 判定条件用户同日 05:37（Asia/Shanghai）选择「口径已定就算 T10 通过」，T10 口径已于 2026-12-09 13:50（Asia/Shanghai）定为 B4-3 + B5-1 + B12-1，所以按这个用户选定的判定条件，T10 算通过。这一判定只是按用户选定的判定条件得出，不是质量通过，不是 H2 产品通过，不是产品已验收，也不是 Done，窄页栏下纵向合并是否看得出来仍待人看。列错位（2026-12-10，研究侧观察）：带标记的 PDF 里，源 PDF 的结构树可能把一段内容挂到同行相邻的格子下，阅读器按结构顺序从左到右放格，所以阅读器里这一格所在的列会和页面版面不一致。研究侧只读查了 BLM、C1 DfE、C2 Explain 3 份许可 PDF：BLM p240 的 7,625,030 /b/ 在内容流里画在 Total Acres 列，结构树却把 MCID 28 挂在该行第 5 个 TD（Total Miles 位置）下，第 4 个 TD（Total Acres 位置）是空 TD，结构格不缺，也没有跨列，所以 doc-core 按结构顺序把它放到 c4（Total Miles）；BLM p170 r85 的 100 方向相反，页面上看在 Reclamation Fund 列，结构树放在 c3（Indian Trust 列），机制相同。同类合计 BLM 2 格，C1 DfE 0，C2 Explain 0；后来针对「同一行只有一个数值」和「同行相邻结构格为空」两类格子又复核了一遍，新发现的同类是 0，旧的这两处仍成立。严格按「一行只有一个数值」说，p240 不算孤立，同一行还有 Number=34，它进入那次复核是因为左边 Total Acres 的结构格是空的。这与 B5 向上合并无关：B5 只改 rowspan，不改列号，S1 和 S2 下这两格的列位相同。相关但不算同类：BLM p94 视觉上跨列合并，结构树没有标 ColSpan；横向续表的结构列号整体偏移，但每页页内视觉列与结构列对应。这是研究侧观察，不是产品缺陷已确认或已修复，不改 B5-1，不是质量通过，也不是 Done。无标记画线 PDF 仍没有几何回退，结构树失败或没有格子时回落文本项。[#759](https://github.com/belliedmonkey/belliedmonkey-translator/pull/759)（`41df7079`）已修好官方 Ofsted DOCX 的 walk abort。本清点用 DocCore 重读了官方文件（sha256 `60b1171cd91b2481dc230b34bb889867a65dff37a98f99343956b456dc946881`，625592 字节，不入库）：正文 14 表 / 65 行 / 254 个格子元素，245 个非空；rowspan 合计 258，因为 4 个空的 vMerge 延续格是已覆盖的槽（254+4=258）。footer4 单独是 1 表 / 3 行 / 5 格，不混进正文。这恢复的是源表格网格，不是翻译，也不是新分数。
- 双栏：无结构树的页仍按 y 再按 x。没有专门的双栏处理。
- 播客叠层：`extension/content/content-main.js` 的 `isTextOnlyPodcast` 仍排除 Apple Podcasts 与小宇宙。这两处不走播客字幕叠层。
- YouTube：预制字幕仍是叠层路径；没有逐词退路。端到端未按本协议重测。
- cascade 分句：[#754](https://github.com/belliedmonkey/belliedmonkey-translator/pull/754) 已合入（`a1876d3f`），对表文本在 `docs/cascade-segment-contract.md`。效果门不标绿。字幕留在旧路。网页、播客和文档不读这条契约。

科学家 2026-12-01 的刷新把网页单页、文档表格、播客和 YouTube 称作既有负结果。研究树不在这台机器上，那些负结果的原始跑次没有抄进本仓库。上面几条是当前 main 上仍能指到的源码事实。官方 Ofsted DOCX 的 walk abort 不再是残余：#759 已在 main，本清点按上面的 254 与 258 重读了源表格网格。这不是质量通过。样本记录仍是 0。`bel251-set-20261201-s0` 是授权的空目录切集，不是 BEL-251、BEL-250、BEL-248、BEL-249 或 BEL-317 完成。

## 公开对照与真实失败

FLEURS 公开 16 句在 [`eval/baselines/asr/fleurs-public-v1.json`](../../eval/baselines/asr/fleurs-public-v1.json)，`kind` 为 `public-comparison`。音频在 gitignore 的缓存里。它不是真实用户失败集。

真实失败样本仍是 0（BEL-249 未完成）。`eval/baselines/samples.json` 的 `records` 为空。`frozen-sets.json` 的 `bel251-set-20261201-s0` 记录的就是这个 0，不是质量通过。

## 已合入，仍不得写成质量通过

- [PR #754](https://github.com/belliedmonkey/belliedmonkey-translator/pull/754) 已合入 `a1876d3f`。契约文本在 main。效果门不标绿。没有新的冻结集跑次。
- [PR #755](https://github.com/belliedmonkey/belliedmonkey-translator/pull/755) 已合入 `34daa672`。docx 与带标记 PDF 的表保持为网格。pdf.js 只在结构节点带有属主为 Table 的 ColSpan/RowSpan（整数大于 1，且不超过 256）时给出 `colSpan` / `rowSpan`，阅读器照抄，且不改写这份真实跨度。整张表都没有这些属性时，短行可以按非空白墨迹对齐；对不齐保持 1。推出来的数不写回结构节点。不推 rowspan（这是 #755 合入时的说法；后来的 [#789](https://github.com/belliedmonkey/belliedmonkey-translator/pull/789)（`314e644c`）加了纵向 rowspan 推断，见下面单列的一条）。无标记画线 PDF 仍没有几何回退。
- [PR #757](https://github.com/belliedmonkey/belliedmonkey-translator/pull/757) 已合入 `372a4c7b`。它把离线评测入口放进 main。`measurement` 仍是 `none`，样本仍是 0，当时冻结集仍空。这不是 BEL-251 完成。
- [PR #760](https://github.com/belliedmonkey/belliedmonkey-translator/pull/760) 已合入 `a600aa5f`。它把清点对照改到 `372a4c7b`。那一版仍把官方 Ofsted DOCX 的 walk abort 写成未恢复，因为 #759 当时还没合入。
- [PR #759](https://github.com/belliedmonkey/belliedmonkey-translator/pull/759) 已合入 `41df7079`。它修好了官方 Ofsted DOCX 的 walk。本清点重读：正文 14 表 / 65 行 / 254 个格子元素（245 个非空），rowspan 合计 258（4 个空的 vMerge 延续格是已覆盖的槽）。footer4 仍是单独的 1 表 / 3 行 / 5 格。这恢复的是源表格网格，不是质量通过，也不是 BEL-317 完成。
- [#789](https://github.com/belliedmonkey/belliedmonkey-translator/pull/789) 已合入 `314e644c`。带标记 PDF 的表里，整张表没有整数 RowSpan（大于 1、不超过 256）时，没有内容子节点的格子，如果正上方那格从同一列开始、colspan 相同、并且它的 rowspan 正好接到这一行，就并进上方那格，自己不再占一格（`docs/domain-design.md` §2.5 rule 7；`docs/interaction-spec.md`）。只有空白文字的格子仍留下。已经有整数 RowSpan 的表不再推断，抄来的跨度不被改写。这个推断出的 rowspan 不写回结构节点，也不是文件里的 /RowSpan。研究复测里，本地官方咨询 PDF 第 18–21 页表头首格「Response」在阅读器网格里是 rowspan 2，与官方 Ofsted DOCX 阅读器第 23–26 页逐格一致。这是结构对齐观察，不是测量跑次，不是质量通过，也不是 H2 产品通过：规则边界用户已于 2026-12-09 定口径：T10 = B4-3 + B5-1 + B12-1。B4-3 逐类决定，只有 object、只有空段落、零子节点但带 alt 的三类格子都算空延续格，可以往上并（13:22、13:25 Asia/Shanghai）；B12-1 盘点的 3 份许可 PDF（DfE、Explain/Cabinet Office、BLM）算 B5-3 所等的链式形态，B5 选 B5-1：允许往上跳过空的或被覆盖的格子，取最近一个非空格，即现状实现（13:50 Asia/Shanghai）；BLM 7 页维持 B5-1（17:09 Asia/Shanghai）。净效果维持现状实现 S1，算法不需要改。这是用户 2026-12-09 的口径决定，不是质量通过，不是 H2 产品通过。X4 反向用户于 2026-12-10 10:09（Asia/Shanghai）裁定「维持现状：两格都留，不并，记作用户口径下与现状相同，不再单列」；此前 05:37 选择「X4 记下来，以后单独决定」，已被 10:09 覆盖。不改 B5-1。T10 判定条件用户同日 05:37（Asia/Shanghai）选择「口径已定就算 T10 通过」，T10 口径已于 2026-12-09 13:50（Asia/Shanghai）定为 B4-3 + B5-1 + B12-1，所以按这个用户选定的判定条件，T10 算通过。这一判定只是按用户选定的判定条件得出，不是质量通过，不是 H2 产品通过，不是产品已验收，也不是 Done，窄页栏下纵向合并是否看得出来仍待人看。列错位（2026-12-10，研究侧观察）：带标记的 PDF 里，源 PDF 的结构树可能把一段内容挂到同行相邻的格子下，阅读器按结构顺序从左到右放格，所以阅读器里这一格所在的列会和页面版面不一致。研究侧只读查了 BLM、C1 DfE、C2 Explain 3 份许可 PDF：BLM p240 的 7,625,030 /b/ 在内容流里画在 Total Acres 列，结构树却把 MCID 28 挂在该行第 5 个 TD（Total Miles 位置）下，第 4 个 TD（Total Acres 位置）是空 TD，结构格不缺，也没有跨列，所以 doc-core 按结构顺序把它放到 c4（Total Miles）；BLM p170 r85 的 100 方向相反，页面上看在 Reclamation Fund 列，结构树放在 c3（Indian Trust 列），机制相同。同类合计 BLM 2 格，C1 DfE 0，C2 Explain 0；后来针对「同一行只有一个数值」和「同行相邻结构格为空」两类格子又复核了一遍，新发现的同类是 0，旧的这两处仍成立。严格按「一行只有一个数值」说，p240 不算孤立，同一行还有 Number=34，它进入那次复核是因为左边 Total Acres 的结构格是空的。这与 B5 向上合并无关：B5 只改 rowspan，不改列号，S1 和 S2 下这两格的列位相同。相关但不算同类：BLM p94 视觉上跨列合并，结构树没有标 ColSpan；横向续表的结构列号整体偏移，但每页页内视觉列与结构列对应。这是研究侧观察，不是产品缺陷已确认或已修复，不改 B5-1，不是质量通过，也不是 Done。

## 未合并、不得写成已出货

- [PR #663](https://github.com/belliedmonkey/belliedmonkey-translator/pull/663) 已于 2026-11-19 关闭且未合并。本树的 `eval/baselines/` 是对照那个分支重放到当前 main 上的评测入口，不是合并那个 PR，也不是把它的评委复验从 FAIL 改成通过。
