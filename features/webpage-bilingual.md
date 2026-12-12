# 网页双语翻译

扩展把译文插在每个原文段落下面（`.mt-translation`）。默认关，打开的控件是 `#mt-fab`。场景清单在 `docs/regression-tests.md` §2，交互规则在 `docs/interaction-spec.md` 网页一节。

适用矩阵行：1 iPhone Safari、2 iPad Safari、3 macOS Safari、4 macOS Chrome / Edge、5 Firefox、8 Windows。

不适用：6 与 7（verification-spec §1：这两行是学习层宿主，网页注入不在那里跑）、9 系统翻译扩展、10 macOS 快速翻译、11 CLI。Linux 上的 Chrome 不在矩阵里。

## Sub-features

- 悬浮按钮打开后，每个可见段落下面有一行译文，原文还在上面。
- 视口里先出现「⏳ 翻译中…」，译文到达后换掉。同时最多 5 段。
- 失败的段落是可点的「⚠️ 翻译失败,点此重试」。一把被拒的 key 则整页停在具名的 auth 行，点它打开设置页的引擎锚点（`test:smoke` 第六幕）。
- 关掉悬浮按钮后译文撤掉，被改过的 flex 换行恢复。
- 已经标了 `data-mt-processed` 的段落不会再插第二行。
- 目标语言的段落不产生译文行。

字体跟原文一致、字号倍率、SPA 重排不闪、flex/grid 独占一行，是同一功能的版面半边，归 `npm run test:layout`（几何，且夹具走免费 Google 端点）。那一门的绿不能当成这里的翻译通过。

## How to get to it (user POV)

1. 扩展已在这个浏览器里启用，站点权限是「始终允许」。模拟器上没授权时内容脚本不注入，页面上没有按钮，看起来像代码坏了。
2. 打开一篇外文网页。按钮 `#mt-fab` 的 title 是「开启翻译」（`fab_enable`）。YouTube 桌面播放器里的「译」不管这一页的正文。
3. 点 `#mt-fab`。title 变成「关闭翻译」（`fab_disable`）。视口里的段落下面先出占位，再换成译文。
4. 再点一次，译文消失。

算通过：至少一段原文下面有 `.mt-translation`，文字不是「翻译中」，也不是失败行；按钮 title 是「关闭翻译」。传输门还要端点确实收到了这段原文。

## Driving it with verify-extension-smoke.js

用户点按钮的那条路径，按行：

| 行 | 怎么驱动 |
|---|---|
| 1、2 | verification-spec §2.A / §2.B。`bash build-safari.sh` 之后按 §2 的 `xcodebuild` 装进对应模拟器。设置里打开扩展并「始终允许」。**不要在模拟器里打字**（§0.3）。key 写入存储只是准备。然后点 `#mt-fab`。截图：`xcrun simctl io <UDID> screenshot`。cua-driver 点 AX 树 |
| 3 | §2.C。开发菜单加临时扩展（勾选和选文件夹是仅有的两步人工）。Safari 退出后扩展没了，重建后要重新加。点 `#mt-fab` |
| 4 | §2.D。一次性 profile，CDP `Extensions.loadUnpacked` 装 `dist/`。点 `#mt-fab` 的现成写法在 `scripts/win-matrix/chromium.js`（它找按钮、`click()`、等译文、`Page.captureScreenshot`）。该脚本目前在读到 `keys.md` 的 `provider` 不是 `deepseek` 时直接抛错。本技能不把供应商改成某一个，也不改去免费 Google。Doctor 没给出「已配置一个非免费 Google 的提供方」就不要启动它 |
| 5 | §2.E，`npx web-ext run` 临时 profile，WebDriver BiDi。点 `#mt-fab` 的现成写法在 `scripts/win-matrix/firefox.js`。同上，不要为了脚本里的供应商检查改去免费 Google |
| 8 | `/win-matrix`。`scripts/win-matrix/chromium.js` 与 `firefox.js` 点的就是 `#mt-fab`。从 Mac 经网络驱动 Omarchy 上的 Windows VM，不进虚拟机里点鼠标 |

本机没有矩阵那几行时，技能自带的助手走同一条用户路径：装上这次的 `dist/`，把夹具提供方和 `apiKeyOwner` 写成同一个注册表 id（要 key、要自填 `/chat/completions` 地址的那一条，不是某一个供应商，也不是免费 Google），然后点 `#mt-fab`。

```bash
node .claude/skills/verify-belliedmonkey/run.js --feature webpage -- node .claude/skills/verify-belliedmonkey/drive-webpage-fab.js
```

通过时：按钮 title 是「关闭翻译」，至少一段 `.mt-translation` 含夹具标记且不是「翻译中」或失败行，本机端点收到了原文。Linux 上的这次通过不把矩阵任一行写成通过。

这台机器上另有一条传输门（不点按钮）：

```bash
node .claude/skills/verify-belliedmonkey/run.js --feature webpage -- npm run test:smoke
```

`scripts/verify-extension-smoke.js` 起一个不给 CORS 头的本机 `/v1/chat/completions`，把一次性 profile 里的提供方设为 `custom_chat` 指到该端点，再在内容脚本里调用 `WebpageTranslator.enable(...)`。通过时日志里有：

- `装入版本` 等于 `package.json`
- `页面译文:` 含夹具标记 `【译文到达】`
- `通路是 proxy`（没有 CORS 头，直连本该被挡）
- 请求体只有 `model` 与 `messages`（`temperature` 陷阱 0 次）
- 最后一行 `✓ 真实安装 → … 页面出译文 …`

`WebpageTranslator.enable()` **不是**用户点了 `#mt-fab`。这次通过证明不了按钮、字体、真实供应商，也证明不了矩阵里的任何一行。Linux 上跑完只记「传输门在本机走通」，行 1–5 与 8 仍是未跑。

这一门自己的第 2 段会点一键卡，把 `apiKeyOwner` 写成那张卡的提供方。第 3 段把 `apiKey` 改成夹具 key 时**不**清掉 `apiKeyOwner`。`extension/content/request-shape.js` 的归属门在发出请求前拒绝（`API key belongs to "…" , not to "custom_chat"`）。页面上于是是「⚠️ 翻译失败,点此重试」，本机端点一次包都收不到。看到这行时先读 `drive.log` 里的 `诊断:`，不要把它当成端点挂了。这不是免费 Google，也不是改去某个指定供应商能绕开的。

## Gotchas

- 全局默认提供方是免费 Google（`extension/background.js` 的 `provider: 'google'`）。没改过的安装能翻出字，不算这里通过。
- 重建了 `dist/` 却没重载已经装上的扩展，页面跑的仍是旧脚本（§2.D）。一次性 profile 的 `loadUnpacked` 不受这一条影响；长期开着的 Chrome 要在 `chrome://extensions` 点重载再刷新页面。
- 主世界里读 `window.__mtMainLoaded` 永远是 `undefined`。就绪看 `#mt-fab`。
- `test:layout` 用罐头响应拦截免费 Google 端点。它管几何，不管「这段译文是不是配的那个提供方翻的」。
- 模拟器把 key 写进存储，证明不了设置页的输入框。
- 国际版与中国版不要装在同一台机器上（§2.0）。
