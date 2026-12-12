# BEL-355 / BEL-356 · Wave 0B 免费额度真实口径 & 诊断日志开关 — 设计稿评审记录

规约：`docs/verification-spec.md` §0.1.5（设计稿人工评审闸）。只有用户本人明确认可的版本是实现与像素验收基线。

## 迭代历程（pen.dev 内置云端 AI `gemini-4-neon`，零手绘）

- **r1**（2026-12-12 22:46 CST）：`design/pencil/BEL-wave0b-quota-diag.pen` — 三形态初稿自检发现 4 处与既有 BEL-198 / BEL-231 结构偏差（窄屏子页返回带 `<`、引擎页额度卡多出 `明细 ›` 与多余占位行、宽窗侧栏展开二级子项、Mac 按钮文字内含 `[hover]`），打回重画。
- **r2**（2026-12-12 22:48 CST）：`design/pencil/BEL-wave0b-quota-diag-r2.pen` — 4 处结构偏差全部对齐。人工评审时用户追问「为什么有个重新领取的按钮？」，经核查 `BEL-230`/`BEL-237` 与 `BEL-231` 实现漂移后，用户裁定 **选项 1（彻底移除「重新领取」）**，打回出第 3 轮。
- **r3**（2026-12-12 22:56 CST）— **已获用户认可（APPROVED 实现基线）**。

## 认可记录（用户本人，2026-12-12）

| 时间（CST） | 用户原话 | 认可对象 |
|---|---|---|
| 2026-12-12 22:55 | 「1.选1 2.并行先开 BEL-361」 | 选项 1：正常态、未刷新态与用尽态彻底去掉「重新领取」（`stale` 态改「刷新余额」，用尽态仅留「用自己的 key」「加入社群」，App 与扩展双端一致） |
| 2026-12-12 22:58 | 「1.认可r3，开工」 | **r3 全画板（BEL-355 + BEL-356，窄 Mobile / 宽 iPad / 宽 Mac 三形态）APPROVED** |

## r3 基线文件与摘要

- 源文件：`design/pencil/BEL-wave0b-quota-diag-r3.pen`（sha256: `6c7a13c9d30fc0f05c6c073deae9e51f484beab00f62dec175da66fe5feef56e`）
- 2× 导出：`design/pencil/exports/BEL-wave0b/wave0b-quota-diag-r3@2x.png`（`4960×3680`，sha256: `e751591b007cdcfb6b3226ef1d223922435d18d8120a02f18fb7922c63564f64`）
- 配色：全部复用 Organic 共享 token（`--bg #F5EAD8`、`--card-bg #FFFFFF`、`--text #201E1D`、`--text-secondary #6A6255`、`--border #DCD3C4`、`--accent #AC6231`、`--link #8C491A`、`--accent-track #FFE1D0`、`--sage #728157`），零新增裸 hex。
- 断点：`720px`（`app/style.css` 唯一断点）：
  - **窄 · Mobile（`<720px`，390px 基线）**：单栏、卡外边距 16px、命中区 ≥44pt、51×31 开关、无箭头「返回」。
  - **宽 · iPad（`≥720px`，768px 触控）**：220px 5 顶侧栏 + 内容区「← 返回」、不依赖 hover、命中区 ≥44pt、51×31 开关。
  - **宽 · Mac（`≥720px`，1024px 指针）**：同宽窗骨架、40×24 桌面开关（保 44px 行命中区）、「刷新余额」「复制诊断日志」「清空」支持焦糖浅底 hover 态。
- 范围边界：仅 App 端界面；同步收敛共享 `src/shared/grant.js` `exhausted` 态移除 `reclaim` 按钮与旧解释句，保持双端免费额度行为一致。两站现网 `privacy.html` 已写明诊断通道「默认开启，设置里可以关闭」，落完 `BEL-356` 后代码与隐私政策一致。
