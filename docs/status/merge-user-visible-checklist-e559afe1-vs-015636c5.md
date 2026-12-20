# merge-user-visible-checklist-e559afe1-vs-015636c5

- date: 2026-12-20 10:25 Asia/Shanghai
- BASE (RFS，1.23.4 商店活尖): `e559afe17c92021995129481e694b5889daa5a16`
- HEAD (merge，PR #878 `feat/bel449-no-sa-domain-design`): `015636c524bd6ad6268a4bb04a2d2b2e51c2970d`
- 已按 `docs/product/user-visible-checklist.md` 勾完
- 机器收据路径: `docs/status/tip-user-visible-diff-e559afe1-vs-015636c5.md`
- 执行人: Antigravity（按用户 2026-12-20「1 同意 2 同意 3 顺手修完」授权合入 `BEL-448`）

## 1. 机器收据结果

- `tip-user-visible-diff-e559afe1-vs-015636c5.md`：**`PRESENT 22 · MISSING 0 · NEW 0 · ABSENT 0`**；12 个热点文件 12/12 `present`。

## 2. 逐项核对（`docs/product/user-visible-checklist.md`）

- [x] **D-02 整体进度**（`packs-dl-progress` / `paintDlProgress` / `firstrun_packs_progress_pct` / `firstrun_packs_busy_pct` / `aggregatePackProgress`）：PRESENT（6/6）
- [x] **D-03 齐了就离开包屏**（`dismissPacksAfterDone`）：PRESENT
- [x] **N24 M-01…04 文案锁 / 包与设置的信息架构**：PRESENT（4/4）
- [x] **一键 ⇄ 分项切换确认**（`opt_mode_switch_to_quick` / `opt_mode_switch_to_detail`）：PRESENT（2/2）
- [x] **句子序 P0-B：新 → 旧**：PRESENT（2/2）
- [x] **字幕台 `captionDesk`**：PRESENT
- [x] **Duo-06 门控徽章 & Duo-08 安全区 +12**：PRESENT（2/2）
- [x] **泰语听译（国际版 + 中国包剥扫）**：PRESENT（4/4）

## 3. 本次有意变更说明（非静默丢失）

- **彻底移除 Apple `SpeechAnalyzer` 与系统 5 语名额 UI**（`BEL-448` / `BEL-449` / `BEL-451`）：经用户显式拍板并写入 `docs/domain-design.md` §2.4 规则 12 与 `docs/interaction-spec.md`，以纯自托管端侧 ASR（SenseVoice v4 / Whisper-small 12 语 v3 / Parakeet TDT 0.6B / Qwen3-ASR 0.6B）+ ONNX ECAPA LID + C+B 混合设置面板替代旧 5 语名额卡。
- **双端真机同步音画验收（Stage-A + 独立 Stage-B）**：macOS（`20261219-235500-macos-bel448-r4`）与物理 iPhone（`20261220-100200-iphone-bel448-r5`，含 5/5 版式打磨验证 + 4/4 清晰音轨脉冲 + 零回声自激）均获 **`PASS WITH MINOR POLISH`**。
