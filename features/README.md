# 功能地图

给没见过这个仓库的 agent。先读 [`.claude/skills/verify-belliedmonkey/SKILL.md`](../.claude/skills/verify-belliedmonkey/SKILL.md)，再读下面要驱动的那一个功能文件。发版前的全矩阵回归仍以 `docs/verification-spec.md` §0 / §1 为准；这里是开发中的单功能自验。

五个用户功能：

| 文件 | 功能 | 适用的矩阵行（§1） |
|---|---|---|
| [webpage-bilingual.md](webpage-bilingual.md) | 网页双语翻译 | 1 iPhone Safari、2 iPad Safari、3 macOS Safari、4 macOS Chrome/Edge、5 Firefox、8 Windows。6、7、9、10、11 不适用 |
| [youtube-dual-subtitles.md](youtube-dual-subtitles.md) | YouTube 双字幕 | 1、2、3、4、5、8。桌面行还要验全屏；iPhone / iPad 的全屏写不适用，不能写成通过。6、7、9、10、11 不适用 |
| [listen-live.md](listen-live.md) | 对话·实时听译 | 6 iOS 宿主 App、7 macOS 宿主 App。真机锁屏续听是第 6 行的真机半边（§2 F-bis / M24），不是第 12 行 |
| [app-onboarding.md](app-onboarding.md) | App 新手引导与登录 | 6、7。扩展自己的引导页不是这个功能 |
| [settings-engine.md](settings-engine.md) | 设置里的引擎与 Key | 1–8 与 10 的设置界面。9 用宿主 App 里已经配好的引擎。11 还不是这个界面 |

Linux 上的 Chrome / Firefox 不在矩阵里（§1，2026-09-18）。在这种机器上跑通 `test:smoke` 只证明传输门在这台 Linux 上能走完，不能把任何一行写成通过。

## 基线前提

1. 工作目录是仓库根。并行会话一人一棵 worktree（`AGENTS.md`），不要在共享目录里切分支。
2. `node build.js`（或对应 flavor / firefox）已经跑完，终端输出还在。Doctor 的 `dist.fresh` 为 true。陈旧的 `dist/` 不能当结论。
3. 要拿已安装的 `.app` 做证据时，`npm run verify:app-fresh -- "<.app>"` 退出码 0。没传路径就当这台机器上没有可信的 App 包。
4. 用真实端点的行：Doctor 的 `provider.phrase` 是「已配置一个非免费 Google 的提供方」。凭证只在 `.local/keys.md`（verification-spec §0.3），不写进日志。不指定替代供应商，也不改去免费 Google。
5. 夹具门（`test:smoke`、`test:listen`）自己挂 `127.0.0.1` 上的非 Google 端点，不读 `keys.md`。这满足「这次请求不是免费 Google」，不满足「用户的设置里已经配好了一个提供方」。
6. 同一台机器不要同时装国际版和中国版（§2.0）。
7. 不启动 dsh。

## 驱动约定

- 用户路径是功能文件「How to get to it」里的点击。各行的命令在「Driving it with …」里，一行一个，不合并成通用浏览器配方。
- 悬浮按钮、听译入口、设置表单、引导屏上的按钮，用页面上的控件点。`WebpageTranslator.enable()`、存储直写、`POST /eval`、`__mtTest.say()` 只在功能文件写明的前提下当助手。
- 模拟器打字是坏的（§0.3）：key 可以写入存储，这是准备步骤，不是设置页通过。把翻译打开的那一下仍然是悬浮按钮。
- Chrome ≥137 用 CDP `Extensions.loadUnpacked` 装 `dist/`（§2.D）。不要用会被静默忽略的 `--load-extension`。
- 内容脚本的就绪看 `#mt-fab` 或隔离世界里的 `WebpageTranslator`，不要在页面主世界读 `window.__mtMainLoaded`（那里恒是 `undefined`）。
- `run.js` 是收日志的壳。它拒绝 `test:layout`，也拒绝功能文件没写的命令。

## 证明标准

一条通过要同时说得清三件事：用户看见了什么、哪一行矩阵、哪份证据。

- **用户看见的**：写在该功能文件里。占位「翻译中 / 译文准备中」、失败行、空白，都不是通过。
- **端点或数据库**：`test:smoke` / `test:listen` 这一类门，脚本打印的通路和请求次数才是判据，不是「页面上有字」。
- **证据位置**：`.local/verify-belliedmonkey/<run-id>/` 的 `drive.log` 与 `verdict.json`，加上该行要求的截图或录屏。清理之后这些文件还在。
- **不升格**：`verdict.json` 的 `doesNotProve` 写了什么，结论里就照抄什么。没跑的矩阵行写未跑。没有 Xcode、模拟器、真机或 Windows VM 的环境，对应行全部是未跑。
