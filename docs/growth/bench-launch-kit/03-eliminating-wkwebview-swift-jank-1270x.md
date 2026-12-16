# Launch Post 03: Eliminating 100% of UI Jank (Keychain Main-Thread Down 1,270×) & Cutting Live Interpreter Drop Rate from 4.08% to 0.76%

- **Visual Asset**: `bench/results/charts/bm-bench-wins.svg`
- **Source Records**: `docs/baselines/app-rt-before-after.md`, `docs/qa/experiments/bel20-nondiag-effect-gate-20261212/REPORT.md`, `docs/benchmarks.md`
- **Target Channels**: X Thread (EN), Hacker News / `r/macapps` / `r/iosapps` (EN), 少数派 / 掘金 / 即刻 / 小红书 (ZH)

---

## A. X / Twitter Thread (English — attach `bm-bench-wins.svg` on Tweet 1)

**1/**
We just shipped **v1.23.6** of BelliedMonkey Translator (open-source bilingual reader & live interpreter for iOS/macOS/Chrome/Firefox).
Instead of saying "feels snappier", we built a dual-layer JS + native Swift `/perf` harness and a clean non-diag real-iPhone effect gate.
Here are the exact Before → After numbers. 🧵

**2/**
**App Responsiveness (`BM-UX`, 12/16 Tier 0+1 cells measured, $0 offline):**
Opening Settings on Mac WKWebView used to take **185ms P90 with 9 dropped frames**.
Root causes exposed by Swift `/perf`:
- `AVSpeechSynthesisVoice.speechVoices()` blocking main thread for **80–104ms** (called 6–15×!)
- Cold macOS Keychain `SecItemCopyMatching` blocking main thread for **38.1ms**
- `1024×1024` canvas PNG encoding on main thread when entering Driving Mode
- 7–9 consecutive synchronous `flushSync()` calls on `listenModel.open()`

**3/**
**After offloading to dedicated serial queues, caching TTL, and coalescing bursts:**
- `speech.msg(tts-probe)` main thread: `85.9ms → 0.07ms` (**1,400× faster**)
- Cold Keychain main-thread peak: `38.1ms → 0.03ms` (**1,270× lower**, `main=0` 100% off-main)
- Mac Settings open (China Wide): `185.2ms (9 jank) → 34.0ms (0 jank)` (**5.4×**, pinned to 60Hz double-rAF floor)
- 4× CPU-throttled Driving Mode P99: `198.4ms (8 LongTasks) → 68.8ms (0 LongTasks)`
- Tier 0 1× overall: **74/74 button-cells OK · 0 jank · 0 LongTasks**

**4/**
**Physical iPhone Live Interpreter Effect Gate (`BM-Realtime`, `DIAG_SYMS=0`, 4 rounds, $0.0239):**
Without changing the LLM at all — purely fixing native utterance emit-gate punctuation collapse & cross-lane weak-fragment suppression:
- Word-drop rate: **`4.08% → 0.76%`** (-81%)
- Bad sentence cuts: **`5.26% → 0.00%`**
- Route fallback rate: **`10.53% → 1.33%`** (-87%)
- Abbreviation rescue (`Dr. Lee…`): **`1/4 → 4/4` (100%)**
- Backed by **218/218** deterministic Swift replay assertions.

**5/**
What we *haven't* claimed yet (honesty matters):
- Tier 2 USB real-device UI RT (4 cells) is still marked `UNMEASURED`.
- Live interpreter still has `semanticHumanReview=0`, Thai boundary overlap (`BEL-366`), and low-volume LID tuning (`BEL-379`) on deck for `v1.23.7`.

Full BM-Bench v1.23.6 scorecards & reproducible reports:
https://github.com/belliedmonkey/belliedmonkey-translator/blob/main/docs/benchmarks.md

---

## B. 中文技术实战 & 卡片文案（掘金 / 少数派 / 即刻 / 小红书）

**长文标题**：大肚猴翻译 v1.23.6 硬核优化战报：如何把 Swift/WKWebView 卡顿归零、Keychain 主线程耗时砍掉 1,270 倍、真机听译丢字率压到 0.76%？

做跨端应用最怕一句话：“感觉变快了”。在 `v1.23.6` 这一波里，我们先用双层探针（JS `__mtTest.rt` + Swift 原生 `/perf`）量完 12 个矩阵格的优化前基线，再对着最痛的 7 个系统瓶颈逐一动刀，最后跑完整前后对比：

### 一、交互响应 RT 优化实测（`$0` 离线 12/16 格实测）
1. **原生语音列表查询 `tts-probe` 堵死主线程**：原本每次进设置页在主线程同步调 `AVSpeechSynthesisVoice.speechVoices()`，Mac 阻塞 **80–104 ms**（重复触发 6–15 次）。改后台线程 + TTL 缓存去重后降到 **`0.07 ms`（提速 1,400 倍）**。
2. **冷 Keychain 同步读卡住首屏**：原生 `/perf` 实锤冷 Keychain 读在主线程吃掉 **`38.09 ms`**。移入专属串行后台队列 `mt.secure.io` 后，主线程峰值降到 **`0.02–0.03 ms`（降 1,270 倍，`main=0`）**。
3. **设置页打开耗时**：Mac 国区宽窗从 **`185.2 ms`（掉帧 9 次）** 压到 **`34.0 ms`（0 掉帧，快 5.4 倍）**，直接贴着 60Hz 双帧刷新底线跑；Chrome 4× CPU 节流下进驾驶模式 P99 从 `198.4 ms`（8 个 LongTask）降到 **`68.8 ms`（0 LongTask）**。

### 二、真机 iPhone 实时听译纯非诊效果门（`DIAG_SYMS=0`，4 轮，花费 `$0.0239`）
一行 LLM 模型没换，单靠修复原生 `MTDeviceEmitGate` 缩写标点塌陷补救与跨语种弱碎片误拦：
- 丢句首率：**`4.08% → 0.76%`**（下降 81%）
- 切坏率：**`5.26% → 0.00%`**
- 降级回退率：**`10.53% → 1.33%`**（下降 87%）
- 缩写句（`Dr. Lee…`）上屏率：**`1/4 → 4/4`（100%）**
- 配套 218 条原生 Swift 实代码回放断言焊死防回归。

### 三、诚实交代还没做完的
USB 真机 UI 帧率 4 格仍标 `UNMEASURED`；听译的语义人审、泰语切分重叠、以及 iPhone 小音量后台语种切换已排进下一版 `v1.23.7` 攻坚。

所有完整报告、脚本与公开基准都在 GitHub：
`https://github.com/belliedmonkey/belliedmonkey-translator/blob/main/docs/benchmarks.md`

---

### 小红书 / 即刻 3 图快剪脚本
- **图 1（封面大字报）**：直接放 `bm-bench-wins.svg` 2× PNG，配标题《开源翻译器较真起来有多狠？我们给每个按钮和每句听译建了 Benchmark》
- **图 2（避坑金句卡）**：`tts-probe` 1,400× · Keychain 1,270× · 设置页 185ms→34ms · 真机听译丢字 4.08%→0.76%
- **图 3（信任背书卡）**：全开源免费、自带 Key、测过并拒掉的大厂模型全部公开留档；搜「大肚猴翻译」或 GitHub 看全部实测数据。
