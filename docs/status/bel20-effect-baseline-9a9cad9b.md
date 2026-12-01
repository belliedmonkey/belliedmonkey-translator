# BEL-20 效果门基线（开工 SHA）

开工基线：`9a9cad9bf3375fdb0a7456a11d92609f100cd4b0`
时间：2026-11-30 15:53:01 +0800
对表 BRIEF SHA256：`94518834e78d0707c4e63b2e91e5b5e8eb7632dd2eae4e2d04f59e516e6aaa0e`
效果门：**不标绿**。下面的现网指标都是待核。没有这些读数，不得声称不回归。

BEL-91 的研究数字（cascade-segment、same_stamp、StreamLAAL）不是本 SHA 的现网门。
本文件不把它们抄成基线，产品代码也不发射那套评测。不得写成「已合入 BEL-20」。

## 开工时在该 SHA 上读到的结构事实

这些是改代码之前的读数，不是效果指标。

- 句首补救进账本时 `t1` 写成了 `ev.t0`，前缘区间收成点（`src/app/listen-model.js` 当时约 L2291）。
- 同文件约 L2360–2362 的注释写反：代码把模型路 `vadMs` 设为 600，原生默认 400；注释却写成降门槛、更碎、更早进账本。
- `segEmit` / `addFinal` 只有墙钟 `lat`，没有 ASR 并集，也没有 `range_quality`。
- 空闲触发的 `shortForce` 在 `app/listen-core.js`（当时约 L1875），与 `segIsFragment` 预送扣住不是同一条。
- `SEG_ABBR` 只在 `hardCutSentences`。旧路 `emitDone` 的 `TERM` 不含白名单。
- `overlapTs` 不拒绝落在区间内部的零长点。
- 半句和 Dictation final 没有 `t0` / `t1`。
- 产品源码里没有 BEL-91 的研究发射串。

## 现网效果指标

| 指标 | 本 SHA |
|---|---|
| 重复 | 待核 |
| 丢句首 | 待核 |
| 切坏 | 待核 |
| 降级率 | 待核 |
| 时延 | 待核 |

本机没有跑通听译真机矩阵，也没有新的口语回放读数。效果门保持不标绿。
