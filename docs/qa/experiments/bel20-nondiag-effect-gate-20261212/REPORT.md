# BEL-20 / BEL-350 实时听译纯非诊 4 轮 iPhone 效果门对照报告（2026-12-12）

- **关联工单与 PR**：[BEL-20](https://linear.app/belliedmonkey/issue/BEL-20/e2-听译-cascade-分句契约-合入) · [BEL-350](https://linear.app/belliedmonkey/issue/BEL-350/bel-20-后续收口-no-rescue-covered-跨语种弱碎片误拦与非诊包效果门复验) · [PR #800](https://github.com/belliedmonkey/belliedmonkey-translator/pull/800)（`d08ac7a0`）· [PR #801](https://github.com/belliedmonkey/belliedmonkey-translator/pull/801)（`65fc29ab`）
- **实测日期**：2026-12-11 → 2026-12-12（Asia/Shanghai）
- **效果门裁定**：**条件通过（`PASS-WITH-ACCEPT`）** —— 严格限于 **iPhone 国际版 `zh/en` 模型路 5 项工程不回归门**（`dup / drop / badCut / fallback / lat.pass` + `abbr2` 上屏率）。
- **诚实边界声明**：`semanticHumanReview = 0`（无真实用户语料双语语义人审）；**绝不宣称「全路径不丢字」**；Mac 国际版 `e1_b1` 臂、国区 iPhone、`DEV-01` 视觉录屏与泰语边界重叠均未在本拍闭合，已拆出独立 1.23.6 后续单（[BEL-365](https://linear.app/belliedmonkey/issue/BEL-365/1236-听译多端与视觉补验mac-国际版-e1-b1-臂-国区-iphone-dev-01-逐帧录屏)、[BEL-366](https://linear.app/belliedmonkey/issue/BEL-366/1236-听译长尾质量跟进泰语-zhth-切分边界重叠-真实对话语义人审衔接-bel-248)）；1.23.5 发布说明维持「听译仍在持续改进，不声称已完成」。

---

## 1. 被测构建、纯非诊隔离与卫生核验

| 核验项 | 结果 |
|---|---|
| 被测代码提交 | PR #801 `45cb67d9`（Squash 合入 `main` @ `65fc29ab`，含 PR #800 `d08ac7a0` `en punct` 塌陷受控补救与 PR #801 跨语种弱碎片 `no-rescue-covered` 分层门禁） |
| 纯非诊包隔离 | 真机二进制实查 `DIAG_SYMS = 0`（0 字节 `MTEmitGateDiag` 诊断符号）、`TB_SYMS = 1`（与 12-11 非诊基线 `3c731af4` 同口径的测试桥驱动端点）；无诊断启动参、无播放期诊断轮询 |
| 资源鲜度与签名 | `npm run verify:app-fresh` 5/5 逐字节一致（`Main.html` 23,800 B）；`codesign --verify --deep --strict` PASS |
| Swift 实代码单测 | `scripts/test-emit-gate-bel20.swift` 直接链接生产 `MTDeviceEmitGate`：**218/218 PASS**（CI 模式 147/147，含 12 轮真实重放 1/1 误拦修复 + 27/27 真阳性保留）；GitHub Actions 6/6 CI 全绿 |
| 翻译引擎与花费路径 | BYOK `provider = qwencloud`、`model = qwen3.7-plus`（与免费额度同模型）、`route = model`；每轮自动恢复原配置，**QA 免费额度全程 `$0.1740 → $0.1740`（消耗 `$0.0000`）** |
| 环境卫生 | 真机仅装国际版（无 CN 版共存）、0 台 Booted 模拟器、无 iPhone 镜像占用麦克风、5 条冻结刺激 WAV 校验和与 12-11 一致、跑后恢复 Mac 音量与识别语言包 |

---

## 2. 纯非诊同口径 5 项主指标对照（`zh/en` 合并）

4 轮全部 `heard = true`、`route = model`、`model = qwen3.7-plus`，全部 **82/82 行译文非空**。4 轮合并同说话人相邻对 **`adjPairs = 15 >= 12`**（4 轮达标，无需加跑第 5 轮）。

### 2.1 纯非诊三拍直接对照（主裁定口径，均无 `MTEmitGateDiag`）

| 指标（`zh/en` 合并，非诊同口径） | `9a9cad9b` 开工基线 (1r, 12-11) | `3c731af4` 非诊原 tip (4r, 12-11) | **`45cb67d9` / `65fc29ab` (4r, 12-12)** | 相对 `3c731af4` 变化 |
|---|---:|---:|---:|---|
| 同说话人相邻对 `adjPairs`（目标 ≥12） | 18 | 12 | **15**（4 轮达标） | +3 |
| **重复率 `dup`** | 0/18 (0.00%) | 0/12 (0.00%) | **0/15 (0.00%)** | 持平 `0.00%` |
| **丢句首 `drop`** | 2/49 (4.08%) | 2/108 (1.85%) | **1/131 (0.76%)** *(注 1)* | **−1.09 pp** |
| `absentFinals` / `covered` | 23 / 24 | 18 / 88 | **23 / 107** | 覆盖率 `81.7%` |
| **切坏 `badCut`** | 1/19 (5.26%, `ampm-split`) | 0/72 (0.00%) | **0/75 (0.00%)** | 持平 `0.00%` |
| **降级回退 `fallback`** | 2/19 (10.53%) | 2/72 (2.78%) | **1/75 (1.33%)** | **−1.45 pp（减半）** |
| `degraded` / `jsonBad` | false / 0 | false / 0 | **false / 0** | 持平 |
| **`lat.pass` p50 / p90 / max** | 2532 / 5039 / 5109 ms (n=19) | 2626 / 3245 / 4985 ms (n=72) | **2644 / 3269 / 5122 ms (n=75)** | **齐平（+18 / +24 ms）** |
| **`abbr2` 上屏率（全部顺位 `rid=2`）** | 1/1（乱码路径） | 1/4（残缺半句） | **4/4 (100%)** *(注 2)* | **`1/4 → 4/4` (+75 pp)** |
| BEL-337 `raw` 纯标点污染 | — | — | **0/82 行** | 0 污染 |

- **注 1（`drop = 1/131` 精确归因）**：唯一计入 `droppedStarts` 的记录为 `round4` 非补救中文定稿 `'家里已经'`（`rescued = false`），系上游 Apple Speech 将 `'报价里已经'` 误听成 `'家里已经'`，下游 LLM 已完整纠偏并输出 `'这个报价里已经包含了运费和保险，但不含关税。'`；因字面计分器未在译文行找到误听词头 `'家里'` 而触发。官方口径如实保留 `1/131 (0.76%)`。
- **注 2（`abbr2` 逐轮实测）**：4 轮全部顺位落在 `rid = 2`（**0 乱序、0 中文乱码插行、0 次跨语种弱碎片误拦**）；其中 2 轮完整含 `Dr. Lee`，另 2 轮为上游 ASR 正常路径（非 `punct` 塌陷）误听或漏发词头：
  - `round1` (`rid=2`, `2644 ms`): `Dr. I will call at 9 AM tomorrow.` → `博士，我明天上午九点打电话。`
  - `round2` (`rid=2`, `2478 ms`): `Dr. Lee will call at 9 AM tomorrow.` → `李博士将于明天上午9点致电。`
  - `round3` (`rid=2`, `2799 ms`): `Dr. Lee will call at 9 AM tomorrow.` → `李博士将于明天上午9点致电。`
  - `round4` (`rid=2`, `2534 ms`): `will call at 9 AM tomorrow.` → `将于明天上午九点致电。`

### 2.2 逐轮明细（`zh/en` 与 `zh/th` 分列）

| 轮 | `zh/en` rows | `adjPairs` | `dup` | `finals` (cov/drop/abs) | `badCut` | `fallback` | `lat.pass` p50 / p90 / max | `zh/th` rows / dup / drop / p50 |
|---|---:|---:|---:|---|---:|---:|---|---|
| round1 | 18 | 4 | 0 | 31 (24/0/7) | 0 | 0/18 | 2863 / 3923 / 5122 ms | 1 / 0 / 0 / 2794 ms |
| round2 | 20 | 4 | 0 | 34 (27/0/7) | 0 | 1/20 | 2658 / 3166 / 3562 ms | 3 / 0 / 0 / 3902 ms |
| round3 | 18 | 4 | 0 | 33 (29/0/4) | 0 | 0/18 | 2551 / 2862 / 3018 ms | 1 / 0 / 0 / 2457 ms |
| round4 | 19 | 3 | 0 | 33 (27/1/5) | 0 | 0/19 | 2562 / 3670 / 4810 ms | 2 / 1\* / 0 / 2697 ms |

*\* `zh/th` 不进 5 项主指标；`round4 dup = 1` 为泰语 `ตอนบ่าย` / `บ่าย 3 โมง` 既有切分边界重叠，已转 [BEL-366](https://linear.app/belliedmonkey/issue/BEL-366/1236-听译长尾质量跟进泰语-zhth-切分边界重叠-真实对话语义人审衔接-bel-248) 跟进。*

---

## 3. 全六拍纵向汇总与 `2000 ms` 静默上限标定

严格区分**纯非诊包**与**带 `MTEmitGateDiag` 的诊断包**（两者不混算正式时延）：

| 拍次 / SHA | 口径 | 轮数 | `adjPairs` | `dup` | `drop` | `badCut` | `fallback` | `lat.pass` p50 / p90 / max | `abbr2` |
|---|---|---:|---:|---:|---:|---:|---:|---|---|
| `9a9cad9b` (12-11) | 非诊基线 | 1r | 18 | 0.00% | 4.08% | 5.26% | 10.53% | 2532 / 5039 / 5109 ms | 1/1（乱码） |
| `3c731af4` (12-11) | 非诊原 tip | 4r | 12 | 0.00% | 1.85% | 0.00% | 2.78% | 2626 / 3245 / 4985 ms | 1/4（残缺） |
| `caf203f3` (12-11) | 诊断（无 Fix A） | 4r | 11 | 0.00% | 0.00% | 1.45% | 4.35% | 2549 / 3073 / 6954 ms | 0/4 |
| `f1120cfb` (12-12) | 诊断（`45b6d9ff`） | 4r | 15 | 0.00% | 0.78% | 0.00% | 1.30% | 2475 / 3273 / 6178 ms | 4/4 |
| `7c631e34` (12-12) | 诊断（PR #800 `87af6d52`） | 4r | 13 | 0.00% | 1.56% | 0.00% | 2.60% | 2526 / 3628 / 5859 ms | 3/4（r3 误拦） |
| **`45cb67d9` (12-12)** | **纯非诊（PR #801 BEL-350）** | **4r** | **15** | **0.00%** | **0.76%** | **0.00%** | **1.33%** | **2644 / 3269 / 5122 ms** | **4/4** |

- **V3 诊断 8 轮（70 次 `en punct` 决策）审计与 `2000 ms` 标定**：
  - `rescue-emit` 14 次（`2059–2099 ms`，0 整句重复、0 中文幻觉、0 乱序）；
  - `no-rescue-continued` 18 次（17 次 `0.1–0.3 ms` + 1 次随 `hold-timer` 释放于 **`626.0 ms`**；18/18 真阳性）；
  - `no-rescue-covered` 28 次（27/28 真阳性在 `0.0–22.6 ms`；唯一 1 次真机误拦发生在 `7c631e34 r3` 的 **`595.7 ms`**，系 `zh-CN` 仅 540 ms、`conf = 0.3785` 的弱碎片 `'这le'` 误杀 `abbr2` —— 已在 PR #801 / BEL-350 通过跨语种覆盖分层门禁修复，并在本拍 `45cb67d9` 4 轮中 0 复现）。
  - 结论：静默上限必须显著高于 `650 ms`；当前 **`2000 ms`** 提供约 `3.2×` 裕量且未引起任何乱序，保持 `2000 ms` 不重调。

---

## 4. 费用账本

- `45cb67d9` 纯非诊 4 轮（BYOK `qwencloud / qwen3.7-plus`）：`139` 次调用、`44,114` prompt tokens、`5,218` completion tokens，`estimated = false`，实费上限 **`$0.0239`**。
- 首拍脚本漏写 `apiKeyOwner` 触发 `BEL-266` 归属门 `key_owner_mismatch`：0 次出网请求、`$0.0000`；补齐后一次跑通。
- QA 免费额度增量：**`$0.0000`**（跑前 `$0.1740` → 跑后 `$0.1740`）。

---

## 5. 已知残余与未覆盖面（诚实边界）

1. **用户已接受的设计边界（不改代码）**：
   - `E0`：会话停止前最后 ~2 秒窗口内的延迟补救可能原生已发而页面已关，Swift `#63/#67` 覆盖；不宣称「全路径 0 丢字」。
   - `R0`：跨会话残余保持观察，先不改。
   - `B15 / U05 / U06` 与 `2A` 单词尾：接受 PLAN-v7/v8 既有窄面残余；`round3 rid=3` 仍观测到按 `2A` 保留的单词尾 `Duties. → 职责。`（`2046 ms`）。
2. **尚未覆盖的跨端与视觉面（转 [BEL-365](https://linear.app/belliedmonkey/issue/BEL-365/1236-听译多端与视觉补验mac-国际版-e1-b1-臂-国区-iphone-dev-01-逐帧录屏)）**：
   - Mac 国际版中文 `e1_b1`（SenseVoice）臂与国区 iPhone 尚未跑同口径回放；
   - 当前 4 轮以 `MTTestBridge` 文本与状态读数为主，未附 `DEV-01` QuickTime + `screencapture` + `ffmpeg fps=2` 视觉录屏抽帧。
3. **上游 ASR 上限与长尾质量（转 [BEL-366](https://linear.app/belliedmonkey/issue/BEL-366/1236-听译长尾质量跟进泰语-zhth-切分边界重叠-真实对话语义人审衔接-bel-248)）**：
   - 上游 Apple Speech 在非 `punct` 路径仍会出现 `Dr. I`、漏 `Dr. Lee` 或结尾中文缺词；
   - 泰语 `zh/th` 边界重叠（`round4 dup = 1`）；
   - 真实日常对话双语语义人审（`semanticHumanReview = 0`，衔接 `BEL-248`）。
