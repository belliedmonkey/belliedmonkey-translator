# 证据指针

这些是指针。它们不是质量通过，不是场景覆盖，也不是 1.23.5 的逐格复跑。端到端仍 **待测**。语义人审完成数是 0。

## 2026-12-01 国际版 App 实时字幕

国际版 App 1.23.4（191）有一次 Live Subtitles 全链：8 对，免费额度增加 $0.001485，语义人审 0。RESULT sha256 `34b31e4fe409c00b0b505beb43e87d7a87380cb6268fe42f4491adaa7236ef05`。

这一次只映射到 `realtime-subtitles`。它不是对话听译 `realtime-listen`。Qwen 的实时音频对话助手也不是听译。

## 仍站得住的源码限制

对照 `1d786562cf4f8fc431e66d256038fcde74c13d36`（#763 照抄真实跨度）。[#761](https://github.com/belliedmonkey/belliedmonkey-translator/pull/761)（`0ed23d5b05dee40afcb8394835abcc29665131b8`）把清点落到当时的 main。walk 重读仍是下面这一笔，这次不重测听译。[#760](https://github.com/belliedmonkey/belliedmonkey-translator/pull/760)（`a600aa5f`）把清点对照改到 `372a4c7bfd4aa2f673da6ca2c6b644cc09a0c801`，当时 [#759](https://github.com/belliedmonkey/belliedmonkey-translator/pull/759) 还没合入。#759（`41df7079`）随后合入，官方 Ofsted DOCX 的 walk abort 已不在当前 main 上。[#758](https://github.com/belliedmonkey/belliedmonkey-translator/pull/758)（`dbd4b0ce`）再合入听译仲裁，不改文档解析。早先对照 `a6e1de92ad53b90ecc46ece697ea4c35f7d218b4` 时，文档表还写着「双栏 / 表格不做特判」，[#755](https://github.com/belliedmonkey/belliedmonkey-translator/pull/755) 尚未合入。那句摘录已经不在 `extension/learn/doc-core.js`。

- 文档表格：[#755](https://github.com/belliedmonkey/belliedmonkey-translator/pull/755) 已合入（`34daa672`）。`docx` 的 `w:tbl` 保持为表；带标记的 PDF 走结构树。这不是质量通过。pdf.js 只在结构节点带有属主为 Table 的 ColSpan/RowSpan（整数大于 1，且不超过 256）时给出 `colSpan` / `rowSpan`，阅读器照抄，且不改写这份真实跨度。整张表都没有这些属性时，短行可以按非空白墨迹对齐到众数行或至少两行且列中心递增的最宽行：4 格表头对 7 格数据行补成 1、2、2、2，3 格对 5 格补成 1、2、2；对不齐保持 1。推出来的数不写回结构节点，也不是文件里的 /ColSpan。不推 rowspan。无标记画线 PDF 仍没有几何回退，结构树失败或没有格子时回落文本项。[#759](https://github.com/belliedmonkey/belliedmonkey-translator/pull/759)（`41df7079`）已修好官方 Ofsted DOCX 的 walk abort。本清点用 DocCore 重读了官方文件（sha256 `60b1171cd91b2481dc230b34bb889867a65dff37a98f99343956b456dc946881`，625592 字节，不入库）：正文 14 表 / 65 行 / 254 个格子元素，245 个非空；rowspan 合计 258，因为 4 个空的 vMerge 延续格是已覆盖的槽（254+4=258）。footer4 单独是 1 表 / 3 行 / 5 格，不混进正文。这恢复的是源表格网格，不是翻译，也不是新分数。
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
- [PR #755](https://github.com/belliedmonkey/belliedmonkey-translator/pull/755) 已合入 `34daa672`。docx 与带标记 PDF 的表保持为网格。pdf.js 只在结构节点带有属主为 Table 的 ColSpan/RowSpan（整数大于 1，且不超过 256）时给出 `colSpan` / `rowSpan`，阅读器照抄，且不改写这份真实跨度。整张表都没有这些属性时，短行可以按非空白墨迹对齐；对不齐保持 1。推出来的数不写回结构节点。不推 rowspan。无标记画线 PDF 仍没有几何回退。
- [PR #757](https://github.com/belliedmonkey/belliedmonkey-translator/pull/757) 已合入 `372a4c7b`。它把离线评测入口放进 main。`measurement` 仍是 `none`，样本仍是 0，当时冻结集仍空。这不是 BEL-251 完成。
- [PR #760](https://github.com/belliedmonkey/belliedmonkey-translator/pull/760) 已合入 `a600aa5f`。它把清点对照改到 `372a4c7b`。那一版仍把官方 Ofsted DOCX 的 walk abort 写成未恢复，因为 #759 当时还没合入。
- [PR #759](https://github.com/belliedmonkey/belliedmonkey-translator/pull/759) 已合入 `41df7079`。它修好了官方 Ofsted DOCX 的 walk。本清点重读：正文 14 表 / 65 行 / 254 个格子元素（245 个非空），rowspan 合计 258（4 个空的 vMerge 延续格是已覆盖的槽）。footer4 仍是单独的 1 表 / 3 行 / 5 格。这恢复的是源表格网格，不是质量通过，也不是 BEL-317 完成。

## 未合并、不得写成已出货

- [PR #663](https://github.com/belliedmonkey/belliedmonkey-translator/pull/663) 已于 2026-11-19 关闭且未合并。本树的 `eval/baselines/` 是对照那个分支重放到当前 main 上的评测入口，不是合并那个 PR，也不是把它的评委复验从 FAIL 改成通过。
