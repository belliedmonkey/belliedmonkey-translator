# 听译 cascade 分句契约（BEL-20）

对表文本：2026-11-28 r1 BRIEF（产品 SPOTCHECK-R1=PASS）。
BRIEF SHA256：`94518834e78d0707c4e63b2e91e5b5e8eb7632dd2eae4e2d04f59e516e6aaa0e`。
架构评审：GO-WITH-ACCEPT（ARCH-FORM SHA256 `401c2c44f932b3c28f967228418a25d293a2f99c421b3a331170216c847751b3`）。
开工授权：2026-12-01 t133u。
开工基线：`9a9cad9bf3375fdb0a7456a11d92609f100cd4b0`（`origin/main`，2026-11-30 15:53:01 +0800）。
效果门：不标绿。见 `docs/status/bel20-effect-baseline-9a9cad9b.md`。
本文件不是 1.23.5 的发布说明，也不把 BEL-20 或 BEL-91 标成完成。

> **2026-12-12 收口注**：2026-12-09 `BEL-346` 裁定将 BEL-20 纳入 1.23.5；原生 `MTDeviceEmitGate` 受控补救与跨语种弱噪声覆盖修补已随 PR #800（`d08ac7a0`）与 PR #801（`65fc29ab`）合入 `main`。2026-12-12 纯非诊 4 轮 iPhone 真机对照见 [`docs/qa/experiments/bel20-nondiag-effect-gate-20261212/REPORT.md`](qa/experiments/bel20-nondiag-effect-gate-20261212/REPORT.md) 与 [`docs/status/bel20-effect-baseline-9a9cad9b.md`](status/bel20-effect-baseline-9a9cad9b.md)（**效果门条件通过 `PASS-WITH-ACCEPT`，严格限于 iPhone 国际版 `zh/en` 模型路 5 项工程不回归门**；多端/视觉补验转 `BEL-365`，泰语重叠与语义人审转 `BEL-366`）。`BEL-91` 仍保持未完成；1.23.5 发布说明维持「听译仍在持续改进，不声称已完成」。

域设计只在 `docs/domain-design.md` §2.9 留边界。阈值以本节为准。

## 1. 两条合法的路

一场会话开始时选定一次，中途不换：

- `model`：通用对话模型做语义断句并翻译。模型回 JSON `segments` / `remainder`。
- `legacy`：按 locale 缓冲，句末标点、1200ms 空闲或 4000ms 绝对上限切句，再走修正加翻译。

字幕模式留在旧路，不在本契约的交付范围内。播客朗读的分块（`speech-chunks.js`）不是这条契约。

路由：`google` / `qwen_mt` / 翻译专用模型名 / `translate-compat` | `google` | `browser` → 旧路。
`chat-compat` | `messages-compat` | `responses-compat`（含免费额度）→ 模型路。
形状未知时默认模型路。连续两条非法 JSON 把这一场降到旧路，并记诊断计数。

## 2. 装配线顺序

定稿的唯一入口按这个顺序过，不能把后面的闸提前：

1. 正在朗读这门语言
2. 换边宽限 / LID 归属
3. 回声（按文本，不按置信度）
4. 清掉这一路的「识别中」
5. 低置信句头闸

`rejectDeviceFinal` 在 `intakeDecide` 之后，由 `makeFinalGate.push` 执行。它不是入口前面的另一道闸。
半句走 `acceptDeviceFinal`，不进断句缓冲。

## 3. 模型路什么时候送

只有两种触发：

- 长度：中文约 30 字，英文约 20 词，泰文约 60 字。
- 空闲：缓冲最后一次进字之后 1500ms。正在朗读时不计这档空闲。

`shortForce` 是空闲触发上的现网规则，必须留着：这一档已经到期、人没在说、文本是短片（≤4 个中文/泰文字或 ≤2 个词）且是碎片 → `force=true`，不再走预送扣住。
`segIsFragment` 的预送扣住是另一条规则（放行约 800ms）。不得用取消 `shortForce` 来代替它。

`force=true`（换语言、停止、会话结束、`shortForce`）时 remainder 必须为空。模型违规就兜底，文字不丢。只有 `settle()` 关账；在飞等待上限 3000ms。

## 4. 缩写白名单只约束模型路兜底

`SEG_ABBR` 只在 `hardCutSentences` 里生效。
旧路 `emitDone` 的 `TERM` 不认这张白名单。`Mr.` / `p.m.` 在旧路上仍会切开。
这是现网旧路行为。本契约不改它。若以后要旧路也认白名单，必须写成行为变更并补对表测试。

例：`Mr. Smith arrived at 5 p.m. yesterday.`
硬切是一句。`TERM` 是三句（`Mr.` / `Smith arrived at 5 p.m.` / `yesterday.`）。

## 5. 静音定稿门槛的方向

模型路把原生 `vadMs` 设为 600ms。原生默认是 400ms，所以这是抬高 200ms。
原生 final 因此更晚、更粗。不得写成「降到 600ms」或「更碎、更早进账本」。
旧路不传 `vadMs`，仍是原生默认 400ms。这两个数本拍不改。

## 6. 重叠的唯一定义

半开区间 `[t0, t1)`。只有交叠时长 > 0 才算重叠。
`后.t0 == 前.t1` 是续接，不是重叠。
零长（`t1 <= t0`）不是区间。落在另一段内部的一个点也不是重叠。
缺 `t0` / `t1` 不算重叠，也不得因此丢掉文字。
跨路重叠不是「同一句」：两路都留下。

## 7. 句首补救不得收成点（ACCEPT-TIP-LEAD）

句首补救和同一次 final 用事件自己的 `[t0, t1)`。
不得把补救片的 `t1` 写成 `t0`。点区间会把「是不是同一句」的音频窗锚在起点上，从而裁掉起点之后 1500ms 内的后句。
零长点不参与这扇音频窗，退回到达时间窗（1500ms）。1500ms 这个容差不改。

## 8. 时钟与回溯（ACCEPT-UNIT / ACCEPT-RANGE）

时钟和区间用整数毫秒。不把现有的 `t0` / `t1` 改成秒。
下游翻译段必须能回到识别音频：

- 正长度区间的并集，加上 `range_quality`：`exact` 或 `approx`
- 或者显式 `range_unavailable`（`range_quality: unavailable`）

任一构成片缺失、是点、是 Dictation、质量未知，或片与片之间有空隙：整段 `range_unavailable`。
不留空字段。不把墙钟当成音频钟。不为了放宽补救去编造 `approx`。
空隙两侧不合成一个外包区间。
上游已经标了 `approx`、并且各片首尾相接或重叠时，并集保持 `approx`，不升成 `exact`。
切口落在一片内部（模型 remainder 把一条识别片裁短，或旧路标点切进一片）时，相关交付段都是 `range_unavailable`。不编造句内子区间。
一整批切成多句、又只能给出这一批的并集时，标明 `covers: batch`。那是整批音频，不是逐句量出来的跨度。
`seg_id` 和宿主时钟不在本契约里。不接 E1 SenseVoice（BEL-19）。

Dictation 路没有 `audioTimeRange`。它的 final 标 `range_unavailable`，不编 `t0` / `t1`。
半句不带 `range_quality`。

这段区间不进断句提示词，不进遥测，不进 `draftFor`。

## 9. 效果门（ACCEPT-BASELINE）

重复、丢句首、切坏、降级率、时延，必须先有开工基线 `9a9cad9b` 上的读数，才能谈不回归。
没有读数就不得把效果门标绿。
BEL-91 的 cascade-segment / same_stamp / StreamLAAL 数字是研究锚点，不是现网门。
不得把那套评测接进产品，也不得写成「已合入 BEL-20」。

## 10. 已上屏句尾

已经上屏的句子，它的真后缀不得再作为下一句的句首交出去。比较时去掉空白和标点、不区分大小写。重叠至少 3 个字、至少两个词，而且必须是上一句的真后缀（上一句在重叠之前还有字），两端都落在词界上。单个词不切。

下一句里重叠之后的新词留下，单独成行，不并进上一句。剥完没有新词，就不再出一行。整句再说一遍不在这条规则里，两行都留。

缩写尾巴（`a.m.` / `p.m.` / `Mr.` / `Dr.`）会让同一段字出现两遍：已上屏 `Mr. Smith arrived at 5 p.m.` 之后，下一条又是 `arrived at 5 p.m. 5 p.m.`，或整句再加一个 `5 p.m.`。第一刀只剥句首那一段，剩下的 `5 p.m.` 不是新词，不得再出一行。模型把这段尾巴既放进已经切出的段、又放进 remainder，或在同一回复里再给一行只有这段尾巴的段时，定稿合并丢掉这行尾巴。重叠仍至少 3 个字、至少两个词。

剥除发生在送进断句模型之前。`lat.pass` 和分段墙钟（emit − sent）量的是这一次模型调用。已上屏的尾巴不再交给这次调用。模型路静音门槛仍是 600ms，旧路仍不传这个数。

## 11. 本拍明确不做

不 merge。不 Submit / PPO / Release。不放进 1.23.5。不把 BEL-20 或 BEL-91 标完成。不改产品额度，不改发版状态。
