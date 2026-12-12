# BEL-357 / BEL-349 / BEL-358 / BEL-359 / BEL-360 · Wave 1 设置页双端最大化统一 — 设计稿评审记录

规约：`docs/verification-spec.md` §0.1.5（设计稿人工评审闸）。只有用户本人明确认可的版本是实现与像素验收基线。

## 迭代历程（pen.dev 内置云端 AI `gemini-4-neon`，零手绘）

- **r1**（2026-12-12 23:52 CST）：`design/pencil/BEL-unified-settings-v1.pen` — 四形态首稿自检发现 5 处打磨点（版本号停在 `v1.19.3`、屏幕内标题带入工程/工单术语、iPad 诊断卡漏「清空」按钮与诊断录音口径、三端云空间卡漏退出/删号按钮、Safari iOS 扩展窄屏漏「文档翻译预加载」与「隐私与匿名用量」行），打回重画。
- **r2**（2026-12-12 23:55 CST）— **已获用户认可（APPROVED 实现基线）**。

## 认可记录（用户本人，2026-12-13）

| 时间（CST） | 用户原话 | 认可对象 |
|---|---|---|
| 2026-12-13 00:12 | 「1.r2设计稿和domain design都评审通过。2.放行」 | **r2 全画板（4 列全形态：App 窄 390 / App 宽 iPad 768 / App 宽 Mac 1024 / 浏览器扩展 Options 1024 + Safari iOS 390）APPROVED**；同步批准 **`docs/domain-design.md` §10.10 领域设计修订** |

## r2 基线文件与摘要

- 源文件：`design/pencil/BEL-unified-settings-v2.pen`（sha256: `61d54afee3cf1bd1f4b040c353d7f54b856e420db694d3db5a8fba2815b459ac`）
- 2× 导出：`design/pencil/exports/BEL-unified-settings/unified-settings-r2@2x.png`（`3560×3357`，sha256: `ab4ab2dcac12033b9d38f4497a6983b74e2c68e51fbc020ccb739c8823e247fc`）
- 配色：100% 复用 Organic 共享 token，零新增裸 hex。
- 断点：唯一断点 **`720px`**（`<720px` 单栏下钻 / `≥720px` 220px 5 顶侧栏，不展开二级树；双端同源 `src/shared/settings/SettingsShell.jsx`）：
  - **App 窄 · Mobile（`<720px`，390px）**：1 共享额度卡 + BEL-231 5 组卡片、无左箭头「返回」、命中区 ≥44pt、51×31 开关。
  - **App 宽 · iPad（`≥720px`，768px 触控）**：220px 5 顶侧栏 + `← 返回`、零 hover 依赖、≥44pt、51×31 开关、原生 `<select>` 弹层、保留 Wave 0B r3 诊断三卡。
  - **App 宽 · Mac（`≥720px`，1024px 指针）**：同宽窗骨架、40×24 桌面开关（保 44px 行命中区）、焦糖浅底 hover 态、Mac 专属能力门控卡收口于「功能」末尾。
  - **浏览器扩展 Options（`1024px` 宽窗 + `390px` Safari iOS 窄屏）**：与 App 100% 同源的 5 组响应式外壳、同源 `grant-view`（Wave 0B 选项 1）、同源 `EngineFields`（全槽显隐眼睛 + 实测连接 + `BEL-349` 状态胶囊）、同源 6 项结构化高级参数（选项 **3D**：无 `reqCustomParams` JSON 框）、同源 `CorpusDataSection`（50MB 配额 + `.mtlearn` 导入导出 + 压力/3 阶段拆分 + 缓存/全清）+ 扩展专属能力门控卡；选项 **3A** 彻底移除 `#review-remind`。
