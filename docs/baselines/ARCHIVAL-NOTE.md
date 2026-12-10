# 计划文档的来源（2026-11-14，2026-12-01 补记）

本目录的计划正文在 2026-11-14 从当时仍开放的
[PR #663](https://github.com/belliedmonkey/belliedmonkey-translator/pull/663)
HEAD `e5a17a1c046a4df370c95ba2731b20e2e14eaeea`
（分支 `cursor/baseline-inventory-1706`）**只读抄出**。抄的是 `docs/baselines/**/*.md`。
那一次没有 cherry-pick，没有并入该 PR 的 `eval/baselines/**`、`test/**` 或 workflow。

该 PR 已于 2026-11-19 关闭且未合并。关闭时的 head 是
`544f78f563e16e02c0ae214352597b804e8406e1`。评委实现没有通过独立复验。

2026-12-01 的评审用分支把 `eval/baselines/` 和 `test/baseline-protocol.test.js`
按那个已关闭分支重放到当时的 `origin/main`
`a6e1de92ad53b90ecc46ece697ea4c35f7d218b4` 上，并按当日源码刷新清点。
这仍然不是合并 PR #663。产品运行时没有改。

同日稍后，`origin/main` 先合入 #754（`a1876d3f`）和 #755（`34daa672`），再由 #757
把评测入口落到 `372a4c7bfd4aa2f673da6ca2c6b644cc09a0c801`。清点的 `comparedTo`
随后改到这一提交。`a6e1de92` 仍是那次重放的历史基线，不再是当前源码对照。
这次改的是清点与本目录的说法。产品运行时、解析器和界面没有因这次清点而改。
样本仍是 0，当时冻结集仍空。这不是质量通过，也不是 BEL-251 完成。

同日再后，[#760](https://github.com/belliedmonkey/belliedmonkey-translator/pull/760)
（`a600aa5f`）把 `comparedTo` 留在 `372a4c7b`，正文仍把官方 Ofsted DOCX 的
walk abort 写成未恢复。随后 [#759](https://github.com/belliedmonkey/belliedmonkey-translator/pull/759)
（`41df7079f80f8c2f51c4f117a52901055a51649b`）合入，walk 已能走完正文表。
[#758](https://github.com/belliedmonkey/belliedmonkey-translator/pull/758)
（`dbd4b0ce67722111fb8d8bb792759df911c78b25`）随后合入听译仲裁，不改文档解析。
再一次清点把 `comparedTo` 改到这一提交，并记下 DocCore 重读（解析字节与 `41df7079` 相同）：正文 14 表 / 65 行 /
254 个格子元素（245 个非空），rowspan 合计 258（4 个空的 vMerge 延续格是已覆盖的槽，
254+4=258）；footer4 单独是 1 表 / 3 行 / 5 格。官方文件不入库。pdf.js 仍不给出真实
colspan/rowspan（另有一笔改动在途，尚未合入）。无标记画线 PDF 仍没有几何回退。
这次仍只改清点与本目录的说法。产品解析器没有因这次清点而改。样本仍是 0，当时冻结集仍空。
这不是质量通过，也不是 BEL-251、BEL-250、BEL-248、BEL-249 或 BEL-317 完成。

[#761](https://github.com/belliedmonkey/belliedmonkey-translator/pull/761) 以
`0ed23d5b05dee40afcb8394835abcc29665131b8` 合入上述清点。随后的结构树跨列改动把
`comparedTo` 改到这一提交。阅读器照抄属主为 Table、整数 2 到 256 的 ColSpan/RowSpan；
没有这些属性的格子仍是 1。walk 重读的 14 表 / 65 行 / 254 个格子元素（245 个非空）与
rowspan 合计 258、footer4 的 1 表 / 3 行 / 5 格保持不变。不重测听译。仍不是质量通过。

短行几何回退记在这一次。对照的 main 尖是
`1d786562cf4f8fc431e66d256038fcde74c13d36`（#763，照抄真实跨度）。整张表没有真实
ColSpan/RowSpan 时，短行可以按非空白墨迹对齐：4 格表头对 7 格数据行补成 1、2、2、2，
3 格对 5 格补成 1、2、2；对不齐保持 1。真实跨度不改写。推出来的数不写回结构节点，
也不是文件里的 /ColSpan。不推 rowspan。无标记画线 PDF 仍没有几何回退。本地官方咨询
PDF（sha256 `73a7e9c0f9df3de7426e6694ced841a6217128782a096bc794d6f95e07a61022`，
454719 字节，不入库）第 19 页表头从四个 1 变成 1、2、2、2，第 18、20、21 页从三个 1
变成 1、2、2。73 与 90% 仍是分开的格子。样本仍是 0。这不是质量通过，
也不是 BEL-251、BEL-250、BEL-248、BEL-249 或 BEL-317 完成。

上述各段是切集之前的清点记录，当时 `frozen-sets.json` 的 `sets` 仍是空数组。
2026-12-01 t178s1328 确认没有真实用户失败样本，允许按 0 切
`bel251-set-20261201-s0`。`samples` 记录仍是 0。这一版钉在当时的
`origin/main`，不是官方跑次，不是质量通过，也不是 BEL-251、BEL-249、BEL-248、
BEL-254 或 BEL-317 完成。清点的 `measurement` 仍是 `none`。

后来的补记（2026-12-08，#789）：上面「短行几何回退记在这一次。」那一段里的「不推 rowspan。」是对照 main 尖
`1d786562`（#763）时的说法，保留原句不改。后来 [#789](https://github.com/belliedmonkey/belliedmonkey-translator/pull/789) 以
`314e644c` 合入纵向 rowspan 推断：带标记 PDF 的表里，整张表没有整数 RowSpan（大于 1、不超过 256）时，没有内容子节点的格子，如果正上方那格从同一列开始、colspan 相同、并且它的 rowspan 正好接到这一行，就并进上方那格，自己不再占一格
（`docs/domain-design.md` §2.5 rule 7；`docs/interaction-spec.md`）。只有空白文字的格子仍留下。已经有整数 RowSpan 的表不再推断，抄来的跨度不被改写。这个推断出的 rowspan 不写回结构节点，也不是文件里的 /RowSpan。
研究复测里，本地官方咨询 PDF 第 18–21 页表头首格「Response」在阅读器网格里是 rowspan 2，
与官方 Ofsted DOCX 阅读器第 23–26 页逐格一致。这是结构对齐观察，不是测量跑次，不是质量通过，也不是 H2 产品通过：规则边界（只有图片、空段落或 alt 子节点的格子算不算延续格；向上跳过空格的链式合并）仍待产品定口径，窄页栏下纵向合并是否看得出来仍待人看。
这条补记只改本目录的说法，产品解析器没有因这条补记而改。

再后来的补记（2026-12-09，用户 T10 口径）：上面「后来的补记（2026-12-08，#789）」里的「规则边界（只有图片、空段落或 alt 子节点的格子算不算延续格；向上跳过空格的链式合并）仍待产品定口径」是那次补记写下时的说法，原段保留不改。用户已于 2026-12-09 定下这条规则边界：T10 = B4-3 + B5-1 + B12-1。B4-3 逐类决定，只有 object、只有空段落、零子节点但带 alt 的三类格子都算空延续格，可以往上并（13:22、13:25 Asia/Shanghai）；B12-1 盘点的 3 份许可 PDF（DfE、Explain/Cabinet Office、BLM）算 B5-3 所等的链式形态，B5 选 B5-1：允许往上跳过空的或被覆盖的格子，取最近一个非空格，即现状实现（13:50 Asia/Shanghai）；BLM 7 页维持 B5-1（17:09 Asia/Shanghai）。净效果维持现状实现 S1，算法不需要改。这是用户 2026-12-09 的口径决定，不是质量通过，不是 H2 产品通过。X4 反向、T10 判定条件用户尚未选定。窄页栏下纵向合并是否看得出来仍待人看。这条补记只改本目录的说法，产品解析器没有因这条补记而改。

又后来的补记（2026-12-10，用户 X4 反向与 T10 判定条件）：上面「再后来的补记（2026-12-09，用户 T10 口径）」里的「X4 反向、T10 判定条件用户尚未选定」是那次补记写下时的说法，原段保留不改。用户已于 2026-12-10 05:37（Asia/Shanghai）选定这两项：X4 反向选择「X4 记下来，以后单独决定」；后来 X4 反向由用户于 2026-12-10 10:09（Asia/Shanghai）裁定「维持现状：两格都留，不并，记作用户口径下与现状相同，不再单列」，05:37 的 X4 选择已被 10:09 覆盖。不改 B5-1。T10 判定条件选择「口径已定就算 T10 通过」。T10 口径已于 2026-12-09 13:50（Asia/Shanghai）定为 B4-3 + B5-1 + B12-1，所以按这个用户选定的判定条件，T10 算通过。这一判定只是按用户选定的判定条件得出，不是质量通过，不是 H2 产品通过，不是产品已验收，也不是 Done。窄页栏下纵向合并是否看得出来仍待人看。这条补记只改本目录的说法，产品解析器没有因这条补记而改。

再往后的补记（2026-12-10，列错位，研究侧观察）：列错位（2026-12-10，研究侧观察）：带标记的 PDF 里，源 PDF 的结构树可能把一段内容挂到同行相邻的格子下，阅读器按结构顺序从左到右放格，所以阅读器里这一格所在的列会和页面版面不一致。研究侧只读查了 BLM、C1 DfE、C2 Explain 3 份许可 PDF：BLM p240 的 7,625,030 /b/ 在内容流里画在 Total Acres 列，结构树却把 MCID 28 挂在该行第 5 个 TD（Total Miles 位置）下，第 4 个 TD（Total Acres 位置）是空 TD，结构格不缺，也没有跨列，所以 doc-core 按结构顺序把它放到 c4（Total Miles）；BLM p170 r85 的 100 方向相反，页面上看在 Reclamation Fund 列，结构树放在 c3（Indian Trust 列），机制相同。同类合计 BLM 2 格，C1 DfE 0，C2 Explain 0；后来针对「同一行只有一个数值」和「同行相邻结构格为空」两类格子又复核了一遍，新发现的同类是 0，旧的这两处仍成立。严格按「一行只有一个数值」说，p240 不算孤立，同一行还有 Number=34，它进入那次复核是因为左边 Total Acres 的结构格是空的。这与 B5 向上合并无关：B5 只改 rowspan，不改列号，S1 和 S2 下这两格的列位相同。相关但不算同类：BLM p94 视觉上跨列合并，结构树没有标 ColSpan；横向续表的结构列号整体偏移，但每页页内视觉列与结构列对应。这是研究侧观察，不是产品缺陷已确认或已修复，不改 B5-1，不是质量通过，也不是 Done。

## 命令在评测目录，不是产品入口

`node eval/baselines/...` 现在指向本树的评测文件。它们不是产品执行入口，
也不能拿来付费。隔离的证据复现脚本仍在
[`docs/qa/experiments/sa-sv-36-llm-judge-20261113/`](../qa/experiments/sa-sv-36-llm-judge-20261113/README.md)，
路径区别见该目录的 `SCRIPTS-AND-PATHS.md`。端到端仍待测。

## 哪几句不能当成最新结论

PR 文档写于实验进行中，有的句子停在当时：

- `reviewed-36.md` 文末「LLM 评委还没有对这批 hypothesis 做真实调用」是写该段时的状态。其后官方 v1 与 v2 都做过付费调用，并且都保持 `partial`。证据在实验记录里，不回写进那一段。
- `llm-judge.md` 前部「也没有已经发生的调用」与后部「2026-11-13 首轮 partial」并存。以实验记录里的官方 RESULT 为准：两次都是 `ok=false`、`code=partial`。
- `llm-judge.md`「这六种现在都在任何请求之前拒绝」描述的是 `e5a17a1c` 包在**诚实** lock 下的六项行为。独立复验仍然 FAIL：唯一剩余阻塞是 `origin-lock` 的 `failedPairs` / `succeededPairs` 没有与 origin 的 `summary.results` 或 `parsed/` 交叉核验。见实验记录 `records/11-verify-e5a17a1c-FAIL/REPORT.md`。
- 端到端、业务形态测量、语义人审在这些计划里仍是待测或 0。不要把组件原分或 partial 评委写成产品排名或已通过。

36 条组件原分、费用和补评规则以实验记录的 `HANDOFF.zh.md`、`PINS.json`、`LEDGER.md` 为准，不在本目录改数字。
