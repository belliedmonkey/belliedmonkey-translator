# merge-user-visible-checklist-e559afe1-vs-ea3995a3

- date: 2026-12-09 17:15 Asia/Shanghai
- BASE（上一正式上架 tip，商店活尖 1.23.4）: `e559afe17c92021995129481e694b5889daa5a16`（存档标签 `store/1.23.4-live`）
- HEAD（当前 main，1.23.5 候选）: `ea3995a30e227bebcb7cb61a6d413331adcf6319`（#793 squash 合入，2026-12-09 17:09:42 +0800）
- 执行人: 大肚猴翻译产品总监（人工逐项核对由产品总监亲自做，用户 2026-12-09 t2785u 要求）
- 方法: 杭州 Mac 对象库只读 `git show <sha>:<path>` / `git grep` / `git diff`，比较提交对象，不读工作区、不 checkout。源码层核对，未在界面或真机上看。

## 1. 机器收据

| 收据 | 结果 |
|---|---|
| `tip-user-visible-diff-e559afe1-vs-18c8a991` | PRESENT 22 · MISSING 0 |
| `main-first-scan-e559afe1-vs-18c8a991` | PRESENT 22 · MISSING 0 · Base is ancestor of Main: **no** |

`git diff 18c8a991 ea3995a3` 只涉及停机卡两处源码（`src/app/n26-session.js`、`extension/content/fail-surface.js` 各加回一行次按钮）和 5 个测试文件；L1–L5 相关文件未变，所以上面针对 `18c8a991` 的收据同样适用于 `ea3995a3`。

## 2. L1–L5 人工核对（商店分支后来补的修复）

| 项 | 结果 | 依据（`ea3995a3`） |
|---|---|---|
| L1 设置主屏派生文案随界面语言切换 | 在 | `src/app/settings-locale.js` 与商店尖同一 blob `4b17ab6f` |
| L2 首页「翻译文档」入口卡 `paintStatic` | 在 | `src/app/shell-model.js:742` `AppDocs.paintStatic();` |
| L3 0 字节文档上传在 `arrayBuffer` 前拦截 | 在 | `src/shared/doc-view.js:137` `if (!file.size)` |
| L4 「收进复习」只有真正写入才标 `_written` | 在 | `src/shared/doc-view.js:491–492` `if (wrote) { u._written = true;` |
| L5 Firefox 后台脚本按 ES module 加载 | 在 | `build.js:872` `m.background = { scripts: ['background.js'], type: 'module' };`；用 `18c8a991` 重打的 Firefox 1.23.5 包内 manifest 也已确认 `type: module` |

## 3. 商店尖与 main 的差异项 C1–C7

| 项 | 差异 | 用户裁定 | 处理 |
|---|---|---|---|
| C1 免费额度用完停机卡 | 商店：主「去改通道」+ 次「填自己的 Key」；`18c8a991`：只剩「去看额度」 | 用户 t2783u：不是有意退役，是丢失，须恢复 | **已恢复**：#793 合入 `ea3995a3`。主按钮保留「去看额度」，次按钮「填自己的 Key」加回；App 落点 `notes-provider`、扩展锚点 `#engine`，与商店尖一致。「去改通道」不恢复（主按钮按 BEL-341 改为「去看额度」，属 C2 同类有意改名） |
| C2 额度池暂不可用停机卡 | 按钮「去改通道」→「去看额度」，落点同为 `grant-card` | 用户 2026-12-09 17:09：有意改的，不用恢复 | 有意变更 |
| C3 设置主屏额度卡 | 主屏在有额度进度时不再显示「用自己的 key」「加入社群」，仍可经「明细 ›」引擎页到达 | 同上：有意改的，不用恢复 | 有意变更 |
| C4 设置子页返回按钮 | 「← 返回」→「返回」 | 同上 | 有意变更 |
| C5 自动朗读开关标签 | 「显示译文时自动朗读」→「自动朗读」 | 同上 | 有意变更 |
| C6 高级参数最大输出 | 「单次最大输出长度」→「翻译最大输出 Token」，加预设 | 同上 | 有意变更 |
| C7 扩展英文名称 / 简介 | “BelliedMonkey: Bilingual + Review” → “BelliedMonkey Translator”，简介改写；中文名未变 | 同上 | 有意变更 |

## 4. 祖先

- `git merge-base --is-ancestor e559afe1 ea3995a3` = **no**。
- 用户 2026-12-09 t2785u 同意：不把整条商店分支 `release/1.23.4-rc-fixes` 合进 main，**以本人工盖章替代祖先检查**。商店尖已推到 GitHub 存档标签 `store/1.23.4-live`。

## 5. 结论

- 用户可见内容：L1–L5 在；C1 已恢复；C2–C7 为用户确认的有意变更。没有未裁定的丢失项。
- 祖先 no：按用户同意，由本盖章替代。
- 本盖章只覆盖防丢对照（商店活尖 ↔ main `ea3995a3`）。**它不是提审许可**；Submit / Publish 仍须用户明确下令。之后 main 若再有用户可见改动，须重新对照。
