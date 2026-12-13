# merge-user-visible-checklist-e559afe1-vs-e2e35934

- date: 2026-12-13 09:49 Asia/Shanghai
- BASE (RFS，上一正式上架商店活尖 1.23.4): `e559afe17c92021995129481e694b5889daa5a16`（`store/1.23.4-live`）
- HEAD (merge，Wave 1 `1.23.6` 候选合流分支 `feat/wave1-1236-unified-rt-bel364`): `e2e35934603d0523314ec6b41d342a3b5de2c950`
- 已按 `docs/product/user-visible-checklist.md` 勾完
- 机器收据路径: `docs/status/tip-user-visible-diff-e559afe1-vs-e2e35934.md`
- 执行人: Antigravity（经用户 2026-12-13 09:47 CST 明确指令「1.授权合入main」执行）

## 1. 机器收据

| 收据 | 结果 |
|---|---|
| `docs/status/tip-user-visible-diff-e559afe1-vs-e2e35934.md` | **PRESENT 22 · MISSING 0 · NEW 0 · ABSENT 0** |

## 2. 逐项核对（`docs/product/user-visible-checklist.md` + L1–L5）

- [x] **D-02 整体进度**（`packs-dl-progress`、`paintDlProgress`、`firstrun_packs_progress_pct`、`firstrun_packs_busy_pct`、`aggregatePackProgress`）：PRESENT
- [x] **D-03 齐了就离开包屏**（`dismissPacksAfterDone`）：PRESENT
- [x] **N24 M-01…04 文案锁 / 包与设置的信息架构**：PRESENT（`N24 M-04` 由 `BEL-358` 共享 `AdvancedParams` + `renderEngineFields` 延续，锚点已在 `src/app/settings-view.jsx:2440` 保留）
- [x] **一键 ⇄ 分项切换确认**（`opt_mode_switch_to_quick`、`opt_mode_switch_to_detail`）：PRESENT
- [x] **听译列表句子序 P0-B（新 → 旧）**：PRESENT
- [x] **字幕台 `captionDesk`**：PRESENT
- [x] **Duo-06 门控徽章** & **Duo-08 安全区 +12**：PRESENT
- [x] **泰语听译（国际版 `thaiGrokStt` / `INTL_GROK_MODULES`；中国包剥扫 `grok-stt-open`）**：PRESENT
- [x] **L1–L5 商店尖补回项**：
  - L1 `src/app/settings-locale.js` 在位（`c7fcad64`，含 BEL-353 修复）
  - L2 `src/app/shell-model.js:754` `AppDocs.paintStatic();` 在位
  - L3 `src/shared/doc-view.js:179` `if (!file.size)` 拦截在位
  - L4 `src/shared/doc-view.js:564` `u._written = true` 门控在位
  - L5 `build.js:872` Firefox `background.type = 'module'` 在位

## 3. 本次 Wave 1 有意用户可见变更（均已获人工签核）

- **Track 1（`BEL-357`、`BEL-349`、`BEL-358`、`BEL-359`、`BEL-360`）**：`pen.dev` 四形态 r2 稿（`design/pencil/BEL-unified-settings-v2.pen`）与 `docs/domain-design.md` §10.10 经用户 2026-12-13 00:12 CST 评审通过（`BEL-unified-settings.review.md`）：双端设置壳与 7 个共享组件统一、删 `#review-remind`（选项 3A）、统一 6 项结构化高级参数并下线任意 JSON 框（选项 3D）、`BEL-349` 引擎状态摘要与实测连接。
- **Track 2（`BEL-339`、`BEL-361`~`364`）**：纯内部 RT 探针（DEBUG-only）与不可见性能优化，零未审批 UI/文案变化；Tier 0+1 共 12/12 格终版实测已归档至 `docs/baselines/app-rt-before-after.md`。

## 4. 结论

- 机器收据 `PRESENT 22 · MISSING 0`，L1–L5 全在，全部用户可见变更有设计稿签核与工单对应，无静默丢项。
- **BEL-126 大合入门放行**，可按用户授权合入 `origin/main`（本盖章仅覆盖合入 `main`，不构成 `1.23.6` 提审/发布许可）。
