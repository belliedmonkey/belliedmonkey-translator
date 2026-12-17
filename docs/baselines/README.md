# 全链路基线（BEL-248/251 真实失败样本审计与清点协议）

> **与 `BM-Bench v1` 三轨公开基准体系的关系（2026-12-16 · BEL-381）**：
> 本目录保留 `BEL-248`～`BEL-254` 的 12×11 源码接线清点与「真实用户授权失败样本（`Track-R: real-user-failure`）」严审协议（`realUserFailureSampleCount = 0`、`samples-0` 契约锁保持不变，确保零伪造、零混充）。
> 面向产品持续优化与公开复现的 **五赛道统一 Benchmark 总榜（`Track-P` 公开可复现集 + `Track-R` 真实回归集 + `Track-S` 端点与交互 RT 压测集）** 见 [**`docs/benchmarks.md`**](../benchmarks.md) 与 **`eval/bench/`**。

> 2026-12-01：计划正文仍来自已关闭且未合并的 [PR #663](https://github.com/belliedmonkey/belliedmonkey-translator/pull/663)（归档说明见 [ARCHIVAL-NOTE.md](ARCHIVAL-NOTE.md)）。`eval/baselines/` 现已按那个分支重放到当前 main，供离线检查。这不是合并 #663，评委复验仍是 FAIL，端到端仍待测。BEL-251 不因本索引存在而完成。36 条组件记录在 [`docs/qa/experiments/sa-sv-36-llm-judge-20261113/`](../qa/experiments/sa-sv-36-llm-judge-20261113/README.md)。

适用范围：仓库 `package.json` 版本见 `eval/baselines/inventory.json` 的 `sourceVersion`（`1.23.10` 尚未按本协议重测，端到端仍待测）。这是源码清点与协议，不是一次端到端测量。

端到端质量、延迟、成本仍 **待测**。这里没有总分，没有通过门槛。公开 SA 文件组件有一次 16 句探索性分数，见 [asr-public.md](asr-public.md)，不是达标，也不是排行榜。2026-10 的数字仍只在 [`docs/benchmark-waterlevel.md`](../benchmark-waterlevel.md)，标为历史参考，未按本协议重测。

## 这一批做到哪

| 文档 | 内容 | 状态 |
|---|---|---|
| [inventory.md](inventory.md) | 12 形态 × 11 阶段，132 格（适用 54 / 不适用 71 / 待核 7） | 接线刷新；测量仍是 `none`；真机行为待测 |
| [attribution.md](attribution.md) | 分阶段归因与级联放大 | 协议；待测 |
| [regression.md](regression.md) | 冻结集版本与三轴分开记 | 协议；真实失败集仍是 0；待测 |
| [version-governance.md](version-governance.md) | 何种变更建议重跑 | 只建议，不切换；待测 |
| [evidence-pointers.md](evidence-pointers.md) | 已有会话与源码限制的指针 | 不是质量通过；待测 |
| [samples.md](samples.md) | 授权、脱敏、样本版本 | 规范已写；真实样本 0 条；空切集 s0 仍在；许可输入不填这个 0 |
| [protocol.md](protocol.md) | 分阶段归因、质量/延迟/成本口径、回归、抽取运行器 | 口径已写；质量运行器未跑；抽取不是测量 |
| [forms/realtime.md](forms/realtime.md) | 实时听译、实时字幕各自的端到端协议 | 协议；待测 |
| [forms/web.md](forms/web.md) | 网页文字，以及四种预制媒体路径 | 协议；待测 |
| [forms/documents.md](forms/documents.md) | 文档，以及不能并进上两类的相邻形态 | 协议；待测 |
| [asr-public.md](asr-public.md) | FLEURS 中英 test 各 8 句的公开 ASR 参考，加离线 CER/WER | 16 条文本已冻结。`cbc0c0e1` 一键两次退出码 0，英文 WER 11/174，中文 CER 33/301。探索性组件分数，不是产品分。`3bd90f75` 的只打包已在 Mac 上退出码 0，不是再跑 16 句。端到端仍待测 |
| [asr-file-pits.md](asr-file-pits.md) | SA 文件组件已踩的坑和回归入口 | 入口是 `node eval/baselines/asr/run-sa-file.js`。端到端仍待测 |
| [default-chain-plan.md](default-chain-plan.md) | 国际版 Mac 中文默认臂和实时听译/字幕的后续测量方案 | 方案，不是实现。批准计划仍是 30 且 actual 0。FLEURS 30 的听审在独立账上，不计入这 30。端到端仍待测 |
| [review-pack.md](review-pack.md) | 30 条候选加 `cmn_hans_cn/1663` 的空白听审表 | 材料。表内复核列仍空。端到端仍待测 |
| [zh1663-ear.md](zh1663-ear.md) | `cmn_hans_cn/1663` 的一条人耳结论 | 只这一条。不改参考，不重算 CER。批准集仍空。端到端仍待测 |
| [scene-sources.md](scene-sources.md) | 口音、噪声、混语、连续对话的三份公开说明 | 只核卡片。没有新音频，没有批准。端到端仍待测 |
| [ascend-candidates.md](ascend-candidates.md) | ASCEND test 的 6 条文字筛选 | 清单本身仍是文字筛选。端到端仍待测 |
| [ascend-ear.md](ascend-ear.md) | 这 6 条的人耳结论 | 只确认混语和转写相符。不计入捐献 30。端到端仍待测 |
| [fleurs-candidate-ear.md](fleurs-candidate-ear.md) | 1668–1682 中英共 30 条人耳结论 | 10:59 到 15:20 六句原话分开记。清单仍是 0。端到端仍待测 |
| [reviewed-36.md](reviewed-36.md) | 这 30 条加 ASCEND 6 条的组件实验入口 | 各一次探索。SA 36/363、57/624、24/42。SenseVoice 29/363、57/624、17/42。不是排名，不是速度对照。端到端仍待测 |
| [llm-judge.md](llm-judge.md) | 双模型文本盲评，默认离线 | 协议是 v2。首轮 partial 不回填。观察包 `75266d0a` 未通过复验。补评必须钉住外部 origin lock，请求前拒绝，不改原 run。端到端仍待测 |

离线检查：`node eval/baselines/check.js`。它核对证据摘录仍在源码里、矩阵每一格都在、真实失败样本库仍为空、工具用合成句不能变成质量样本。公开 ASR 切片另见上表，不打产品分。

## 和历史水位的关系

[`docs/benchmark-waterlevel.md`](../benchmark-waterlevel.md) 保持原表，本索引不改它的数字。文件自己的期次是 2026-11，未按本协议重测的数字只作历史引用。当前源码里，听译/字幕的翻译模型来自当场设置；免费额度对话档的钉扎在 `build/grant-models.config.js`；注册表条目 `qwen` 的 `defaultModel` 仍是另一处。中文听写默认从 2026-11-28 起覆盖 Mac 与 iOS、global 与 china（用户可关）；真机臂仍待核。这些差异是清点结论，不是新的分数。

## 形态一览

用户点名的形态都在矩阵里。另外四条是源码里真实存在、但不能拿去代替上面任一形态的路径。学习/复习是采集汇，删掉它翻译输出必须不变，所以不单列成翻译基线。

| id | 用户可见形态 | 源码状态 | 端到端 |
|---|---|---|---|
| `realtime-listen` | 对话 · 实时听译 | 已接线 | 待测 |
| `realtime-subtitles` | 实时字幕 | 已接线，与听译分路 | 待测 |
| `webpage-text` | 网页文字 | 已接线 | 待测 |
| `webpage-youtube` | YouTube 已有字幕 | 已接线 | 待测 |
| `webpage-x-video` | x.com 已有 VTT | 已接线 | 待测 |
| `webpage-podcast-timed` | 播客/音频已有时轴稿 | 已接线；无稿不转写 | 待测 |
| `webpage-ai-transcript` | 无字幕媒体，用户点按后转写 | 已接线，默认不跑 | 待测 |
| `document` | PDF / docx / 文本 / 图片 | 已接线；pptx、xlsx、epub、OLE `.doc` 不支持 | 待测 |
| `adjacent-mac-offline-file` | Mac 本地视频文件 | 桥存在，旗标默认关 | 不是网页媒体基线 |
| `adjacent-quick` | Mac 快捷翻译与截图 | 已接线 | 待测 |
| `adjacent-system-translate` | 系统翻译弹层 | 已接线 | 待测 |
| `adjacent-agent-host` | 宿主 `translate_page` | 计费路径是单次译到 zh-CN；App 未接扩展整页端口 | 待测，且不并进页译 |

场景轴（口音、噪声、专名、数字、纠正过度、语义保真）只是将来的采样计划。语言和平台不按「四端都已覆盖」或「12 语已覆盖」填写。

## 变更规则

- 改注册表默认模型、听译路由、提示词或形态入口时，更新 `eval/baselines/inventory.json` 里对应摘录，并让 `node eval/baselines/check.js` 通过。
- `package.json` 的 version 变更时，同步 `sourceVersion`，并在本索引写明这次版本是否重测。未重测就继续写待测。
- 真实失败样本仍是 0。`frozen-sets.json` 只有授权空切集 `bel251-set-20261201-s0`，不是质量通过。许可输入文件 `eval/baselines/frozen-sets/bel251-lp-documents-20261208-v1.json` 的 `kind` 是 `licensed-public-input`，不填这个 0，也不是质量通过。同目录的 `bel251-lp-documents-20261208-v2.json` 是后一版许可输入，仍不是质量通过，也不是官方跑次。抽取跑法在 [protocol.md](protocol.md)。公开对照 `fleurs-public-asr-v1` 已有版本，`kind` 是 `public-comparison`，不是真实失败集。改它的条目必须新 id，不就地改 v1。再改产品冻结集也必须新 id。
- 门槛只作为建议交给人工裁定，写进 `thresholds` 之前视为未生效。现在该数组是空的。
- 产品行为改动不在本目录实施。

## 建议（不改产品）

1. 下一次听译测量要钉死当场的臂：`sa` 还是 `e1_b1`、模型断句还是 T/X、设置里的 provider/model。不要沿用 2026-10 那一句管线描述当唯一路线。
2. 文档表在当前 main（`1d786562`，#763 照抄结构树里的真实 ColSpan/RowSpan；#761 是 `0ed23d5b`，记下 Ofsted DOCX 的 walk 重读；#758 是听译仲裁，不改文档解析）对 docx 和带标记 PDF 保持网格（#755）。#759（`41df7079`）已修好官方 Ofsted DOCX 的 walk abort。这次清点不重测听译。#760（`a600aa5f`）的清点写于那次修复之前，所以旧句「14/65/258 仍未恢复」已经过时。本清点用 DocCore 重读了官方文件（sha256 `60b1171cd91b2481dc230b34bb889867a65dff37a98f99343956b456dc946881`，625592 字节，不入库）：正文 14 表 / 65 行 / 254 个格子元素，245 个非空；rowspan 合计 258，因为 4 个空的 vMerge 延续格是已覆盖的槽（254+4=258）。footer4 单独是 1 表 / 3 行 / 5 格，不混进正文。这恢复的是源表格网格，不是翻译，也不是质量通过。双栏仍没有专门处理。pdf.js 只在结构节点带有属主为 Table 的 ColSpan/RowSpan（整数大于 1，且不超过 256）时给出 `colSpan` / `rowSpan`，阅读器照抄，且不改写这份真实跨度。整张表都没有这些属性时，短行可以按非空白墨迹对齐到众数行或至少两行且列中心递增的最宽行：4 格表头对 7 格数据行补成 1、2、2、2，3 格对 5 格补成 1、2、2；对不齐保持 1。推出来的数不写回结构节点，也不是文件里的 /ColSpan。不推 rowspan。这是本条所对照的 main（`1d786562`）上的说法。后来 [#789](https://github.com/belliedmonkey/belliedmonkey-translator/pull/789)（`314e644c`）加了纵向 rowspan 推断：整张表没有整数 RowSpan（大于 1、不超过 256）时，没有内容子节点的格子，如果正上方那格从同一列开始、colspan 相同、并且它的 rowspan 正好接到这一行，就并进上方那格，自己不再占一格（`docs/domain-design.md` §2.5 rule 7）。只有空白文字的格子仍留下。已经有整数 RowSpan 的表不再推断，抄来的跨度不被改写。这个推断出的 rowspan 不写回结构节点，也不是文件里的 /RowSpan。这是结构对齐观察，不是测量跑次，不是质量通过，也不是 H2 产品通过：规则边界用户已于 2026-12-09 定口径：T10 = B4-3 + B5-1 + B12-1。B4-3 逐类决定，只有 object、只有空段落、零子节点但带 alt 的三类格子都算空延续格，可以往上并（13:22、13:25 Asia/Shanghai）；B12-1 盘点的 3 份许可 PDF（DfE、Explain/Cabinet Office、BLM）算 B5-3 所等的链式形态，B5 选 B5-1：允许往上跳过空的或被覆盖的格子，取最近一个非空格，即现状实现（13:50 Asia/Shanghai）；BLM 7 页维持 B5-1（17:09 Asia/Shanghai）。净效果维持现状实现 S1，算法不需要改。这是用户 2026-12-09 的口径决定，不是质量通过，不是 H2 产品通过。X4 反向用户于 2026-12-10 10:09（Asia/Shanghai）裁定「维持现状：两格都留，不并，记作用户口径下与现状相同，不再单列」；此前 05:37 选择「X4 记下来，以后单独决定」，已被 10:09 覆盖。不改 B5-1。T10 判定条件用户同日 05:37（Asia/Shanghai）选择「口径已定就算 T10 通过」，T10 口径已于 2026-12-09 13:50（Asia/Shanghai）定为 B4-3 + B5-1 + B12-1，所以按这个用户选定的判定条件，T10 算通过。这一判定只是按用户选定的判定条件得出，不是质量通过，不是 H2 产品通过，不是产品已验收，也不是 Done，窄页栏下纵向合并是否看得出来仍待人看。列错位（2026-12-10，研究侧观察）：带标记的 PDF 里，源 PDF 的结构树可能把一段内容挂到同行相邻的格子下，阅读器按结构顺序从左到右放格，所以阅读器里这一格所在的列会和页面版面不一致。研究侧只读查了 BLM、C1 DfE、C2 Explain 3 份许可 PDF：BLM p240 的 7,625,030 /b/ 在内容流里画在 Total Acres 列，结构树却把 MCID 28 挂在该行第 5 个 TD（Total Miles 位置）下，第 4 个 TD（Total Acres 位置）是空 TD，结构格不缺，也没有跨列，所以 doc-core 按结构顺序把它放到 c4（Total Miles）；BLM p170 r85 的 100 方向相反，页面上看在 Reclamation Fund 列，结构树放在 c3（Indian Trust 列），机制相同。同类合计 BLM 2 格，C1 DfE 0，C2 Explain 0；后来针对「同一行只有一个数值」和「同行相邻结构格为空」两类格子又复核了一遍，新发现的同类是 0，旧的这两处仍成立。严格按「一行只有一个数值」说，p240 不算孤立，同一行还有 Number=34，它进入那次复核是因为左边 Total Acres 的结构格是空的。这与 B5 向上合并无关：B5 只改 rowspan，不改列号，S1 和 S2 下这两格的列位相同。相关但不算同类：BLM p94 视觉上跨列合并，结构树没有标 ColSpan；横向续表的结构列号整体偏移，但每页页内视觉列与结构列对应。这是研究侧观察，不是产品缺陷已确认或已修复，不改 B5-1，不是质量通过，也不是 Done。无标记画线 PDF 仍没有几何回退。表格维度在有授权样本之前不能报通过。样本仍是 0。`bel251-set-20261201-s0` 是后来的授权空切集，不是这次清点，也不是质量通过，也不是 BEL-251、BEL-250、BEL-248、BEL-249 或 BEL-317 完成。
3. 播客已有稿、无字幕点按转写、Mac 本地文件，是三条路径。对外数字必须写明是哪一条。
