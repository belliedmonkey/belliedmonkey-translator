# 评测协议

本协议约束以后的测量怎么记。它不产生分数。`bel251-set-20261201-s0` 是 t178s1328 授权的空目录切集，真实用户失败样本数是 0。它不是测量。质量、延迟、成本仍全部 **待测**。`eval/baselines/inventory.json` 的 `measurement` 必须保持 `none`，`inventoryKind` 保持 `wiring-refresh`，`thresholds` 必须保持空数组，`compositeScore` 必须保持 null。检查器锁这些事。

运行记录的形状在 [`eval/baselines/record.js`](../../eval/baselines/record.js)：环境、版本、配置、提示词和路由钉在 `pin` 里；质量、延迟、成本各是各的对象。归因见 [attribution.md](attribution.md)，回归见 [regression.md](regression.md)，版本治理见 [version-governance.md](version-governance.md)。建议阈值必须标成建议，不能变成闸门。

## 运行器现在能做什么

`node eval/baselines/check.js`：

- 每个证据摘录仍能在指定文件里找到
- 每个形态 × 每个阶段恰好一格
- 样本目录仍为空，工具夹具被拒绝
- `frozen-sets.json` 恰好仍是 `bel251-set-20261201-s0`。检查器拒绝把它记成官方跑次、质量通过、金标译文或分数。`frozen-sets/*.json` 里的许可输入集必须自标真实用户失败集为 false，并且不得写成质量通过
- README 仍链到本索引和历史水位
- 基线文档没有把未测结果写成已经通过

它不调用模型，不读音频，不计算 COMET、CER、时延或费用。公开 ASR 的 CER/WER 在 [`asr-public.md`](asr-public.md)，只在外部提供假设文件时计算，而且 `productMetric` 为 false。没有假设文件时不会把参考转写当成预测。端到端仍 **待测**。

`node eval/baselines/default-chain-check.js` 读默认链路目录。真实新集合是空的，所以退出码是 2，`status` 为 `blocked`，产品分和端到端分都是 null。`--selftest` 只证明校验器能拒绝合成夹具，输出里 `synthetic` 为 true，不能当成实测。

质量运行器仍要等 `samples.json` 出现授权记录。`bel251-set-20261201-s0` 的真实用户失败样本数是 0，不满足这一等待，也不得据此打印官方分数。在授权记录入库之前，加一个会打印分数的空壳，不算基建完成。

## 许可输入的抽取运行器（不是测量）

`eval/baselines/frozen-sets.json` 里仍然只有空切集 `bel251-set-20261201-s0`，对象不改。`samples.json` 仍是 `samples-0`，`records` 仍为空。许可 / 公开文档输入另放文件，不写进 `frozen-sets.json`。[`bel251-lp-documents-20261208-v1.json`](../../eval/baselines/frozen-sets/bel251-lp-documents-20261208-v1.json) 的 `kind` 是 `licensed-public-input`，只有 Ofsted 咨询结果报告的 DOCX 与 PDF 两条。文件里写明 `realUserFailureSet=false`、`fillsRealUserZero=false`、`qualityPass=false`、`officialRun=false`、`semanticHumanReview=0`、`measurement=none`。它不填真实用户失败样本的 0，不是官方跑次，不是质量通过。语义仍 **待测**。

后一版是 [`bel251-lp-documents-20261208-v2.json`](../../eval/baselines/frozen-sets/bel251-lp-documents-20261208-v2.json)。它是新的 `setVersion`，v1 文件不改。它抄入 v1 的两条 Ofsted 输入，并加上已核对 sha256 的 TNA《Open Government Licence: Guidance for information providers》短 PDF（`b5fb17ca371d1c13cfcdc4ba8403ecce41e0e6844d4dfe26204054f553f21980`，95531 字节）。这次抽取的 `visibleDataTablePages` 为空，pdf.js 为 2 页，单元 32 个且都是段落。源结构树有 1 个列表、3 个列表项；产品抽取把 `li` 收成段落，单元里没有列表类型。这不是复杂表格外推。同一版还加上已核对 sha256 的 DWP Leader's Guide on Accessibility v0.1 DOCX（`c6652b14fa13f99871681bd36a04b10aa40889a56b6430781930083158fc2341`，42664 字节）。`word/document.xml` 里有 139 个打开的 `w:numPr`。产品抽取没有列表类型：正文表是 0，单元 302 个，其中 72 个标题、230 个段落，没有 kind 为 list 的单元。这记下的是抽取结果，不是列表金标。v2 仍是 `measurement=none`、`qualityPass=false`、`officialRun=false`，不是官方跑次。语义仍 **待测**。

`units.json` 里列表项的 `kind` 仍是 `heading` 或 `paragraph`，不是 `list`。运行器按 DocReader 打开后的页块，用 `blockId` 把可选 `list`（`numId`、`ilvl`、`fmt`、`marker`）抄进对应单元，包括同一块被按句切开的每一段；没有列表的单元不写这个键。`DocCore.unitsFor` 本身仍不拷 `list`。`structure-summary.json` 的 DOCX 条目带一条 `name=docx-list`、`role=structure-only`、`notGold=true` 的观察：`unitsWithList` 是抄进单元的条数，`body*` / `footer4*` 是分页前 `word/document.xml` 与 `word/footer4.xml` 块上的列表计数。它不是锚点，不进 `structureAnchors`，不设阈值，不是质量通过。这两路直接的 `blocksFromDocumentXml` 会带上 `word/numbering.xml`（rels 指向别的编号部件时用那一份），所以观察里的 fmt 不会把项目符号全部记成 decimal。只补这一路、不从页块回填，列表仍进不了 `units.json`。

官方 DOCX / PDF 不进 git。运行器只读调用方给的外部目录，按条目 sha256 核对字节：

```bash
node eval/baselines/runner/run.js \
  --set bel251-lp-documents-20261208-v1 \
  --mode extract \
  --inputs /path/to/external-inputs \
  --out /path/to/new-run-dir
```

`--out` 必须还不存在。`--mode extract` 只走产品文档抽取（`doc-core` / `doc-reader`），不发翻译请求。`--mode translate` 默认拒绝；加上 `--allow-translate` 这一版仍然拒绝，并且不调用翻译接口。对 `bel251-set-20261201-s0` 退出码是 2，stderr 为 `blocked: empty-set`。未知 `setVersion` 退出码是 3，stderr 为 `unknown-set`。

DOCX 锚点是正文 14 表 / 65 行 / 254 个格子、rowspan 合计 258、非空 245、footer4 为 1 表 / 3 行 / 5 格。PDF 锚点是可见数据表页 12、14–21：这些页都要被产品结构树标成表。多出来的结构表页记在该字段的 `extra` 里，不把它写成清单缺页，也不把它写成质量通过。

一次抽取落这些文件：`record.json`（写出前过 `validateRunRecord`）、`inputs-verified.json`、`units.json`、`structure-summary.json`、`quality.json`、`latency.json`、`cost.json`、`stdout.txt`、`stderr.txt`、`SHA256SUMS`。`cost.json` 写 `requests: 0` 和 `billed: "none"`。没有请求就不写一笔货币金额冒充已测。运行器的 stdout 不打印分数。记录上的 `runClass` 是 `licensed-input-pipeline`，`officialRun` 与 `qualityPass` 都是 false。

同一集再抽一次到另一个新目录，然后比对结构、单元哈希和标记（墙钟与日志不比）：

```bash
node eval/baselines/runner/repeatability.js \
  --a /path/to/run-a \
  --b /path/to/run-b \
  --out /path/to/repeatability.json
```

两次一致只说明这次抽取可重复。它不是质量通过，不是官方基线，也不是 BEL-251 完成。人审仍是 0。语义仍 **待测**。

## 一次将来的运行要钉什么

每次记录单独成目录，至少包含：

- git 修订与 `package.json` 版本
- flavor：`global` 或 `china`
- 平台：扩展 / iOS / macOS，以及听写臂 `sa` 或 `e1_b1`
- provider id、模型字符串、端点形状。不记录 key
- 提示词钉：`P_CORRECT`、`P_SEG_PROMPT`、`P_PAGE` 或 `P_OCR` 中实际发出的那条，加上该文件的哈希
- 路由：`conv-model-seg`、`conv-legacy-pass`、`subtitle-pass`、`page-translate`、`caption-translate`、`doc-text`、`doc-ocr` 之一
- 冻结集版本。没有版本就不得记成基线结果

非确定性（采样、流式修订）要写进同一次记录，而不是事后补一句「大概稳定」。

## 分阶段归因

阶段基线用来解释端到端失败，不能代替用户看见的结果。

同一次样本按顺序留下能拿到的中间结果：音频是否保留、ASR 文本、修正后的 `T:`（若走了那条路）、译文、呈现时间戳。上游缺了，端到端数字就标成「不能归因」，而不是猜是哪一段的错。

级联只做对照，不做加权总分。例如：ASR 文本已经错，而译文相对这句错文本是忠实的，记两行，不合成一个分。

## 质量

每个形态用自己的用户可见维度，二元通过/失败，加上从这条样本读出来的失败方式。维度见各形态文档。

不设统一阈值。建议阈值要单独列出、标明样本量，并保持未生效，直到人工裁定。

LLM judge 若以后使用，必须先有人工金标，报告 TPR 与 TNR，few-shot 和调参集不得接触最终冻结集。在那之前 judge 不是验收。本批没有 judge。

## 延迟

按形态记分布（至少 n、p50、p90），不设截止线。

| 形态 | 要记的时刻 |
|---|---|
| `realtime-listen` | 开口到首个上屏结果；到稳定定稿；修订次数 |
| `realtime-subtitles` | 同上，再加结果相对播放时钟的偏移 |
| 网页文字 | 视口单元从占位到译文或失败 |
| 预制媒体 | 播放位置到对应句译文就绪；长内容后段是否变慢 |
| 文档 | 打开到该页文字就绪；若走 OCR，识图结束与翻译结束分开 |

历史水位写「听译延迟文档目标有、线上统一遥测未出数」。那句话仍然有效。本协议没有新的延迟数字。

## 成本

能记到的再记：请求次数、供应商返回的用量、或当时费率下的估算。估算要写公式。没有请求就不写 0 美元冒充已测。免费额度路径与自带 key 路径分开记。本批成本 **待测**。

## 回归

- 冻结集不因为分数不好看而改写
- 改集 = 新 `setVersion`
- 路由、提示词、默认模型或听写臂变了，旧数字标成不可比，不覆盖
- 历史水位文件不改数字。新协议的结果写在本目录的运行记录里，本批还没有运行记录

## 环境

本批检查在开发机用 Node 跑 `eval/baselines/check.js`，不需要浏览器、模拟器、密钥或网络。这只证明契约检查能复现。它不证明任一形态的翻译质量。
