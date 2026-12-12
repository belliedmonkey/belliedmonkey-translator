---
name: verify-belliedmonkey
description: 开发中按一个功能自验大肚猴翻译时用。冷启动读本技能和 features/，沿仓库已有的构建与驱动把一个功能按用户路径跑一遍，留下证据再只关掉这次自己起的实例。用户说「验一下这个功能」「跑验证技能」时用它。发版前全矩阵仍以 docs/verification-spec.md 为准，本技能不取代那份规约。
---

# verify-belliedmonkey

给一个没见过这个仓库的 agent：读完本文件和 `features/`，就能构建、判断这个实例值不值得驱动、按用户会走的路径驱动一个功能、把证据留下、只关掉自己起的进程，并给出过或不过。

本技能**包住**已有的 `verify:*` / `test:*` 脚本，不另起一套验证栈。产品行为不在这里改。

规约仍然有效，这里只引用：

- **发版前回归**跑 `docs/verification-spec.md` §0 / §1 的整张 11 行表面矩阵。开发中的自验只跑该功能文件里标明适用的那些行。只跑了一行，就写明没跑的行，不要写成全矩阵通过。
- **驱动真实界面。** 矩阵上的桌面与模拟器行用规约写明的驱动（含 cua-driver）。下面点名的现有脚本已经在用 CDP 或 XCUITest，沿用它们，不要再开一个浏览器工具。`WebpageTranslator.enable()`、`chrome.storage` 直写、`MTTestBridge` 的 `POST /eval`、`window.__mtTest` 都不是用户路径。它们可以当助手，各自文件里写了它们证明不了什么。
- **装上的 App 包先查新鲜度。** `npm run verify:app-fresh -- "<… .app>"` 绿了之后，截图和结论才算数（verification-spec §0，#536）。版本号对上但资源是上一轮的，不是结论。
- **不要在免费 Google 端点上验。** 注册表里 `type: 'google'` 的那条（`translate_a` / `translate.googleapis.com`）不是基线。Doctor 的通过句是「已配置一个非免费 Google 的提供方」。不要写成必须是某一个供应商，也不要为了能跑改去免费 Google。`npm run test:layout` 拦截的是这条免费端点，它是几何门（§3.2），不是本技能的翻译基线。

不要启动 dsh。

功能地图：`features/README.md` 加上五个功能文件。驱动哪一个，先读那一个文件。

## Launch

扩展产物（Chrome / Safari 共用 `dist/`）：

```bash
node build.js                      # global → dist/ 与 zip
node build.js --flavor china       # dist-china/，并跑合规门
node build.js firefox              # dist-firefox/ 与 xpi
```

把构建输出留在终端里。不要把 `node build.js` 或后面的 `app:sync` 重定向到 `/dev/null`。

可发布的构建在写 `dist/` 之前要过后端门（`build.js` 的 BEL-259）。`MT_BACKEND_URL` 和 `MT_BACKEND_ANON_KEY` 来自环境变量或 gitignored 的 `.local/backend.env`。两样都没有时，命令以「backend gate FAILED」退出，并且**不会**留下可加载的 `dist/`。不要用一份旧的 `dist/` 接着往下验。

只在本机驱动扩展、不制作可上架产物时：

```bash
MT_ALLOW_PLACEHOLDER_BACKEND=1 node build.js
```

日志会写明 LOCAL PREVIEW ONLY：没有 zip，`dist/.not-shippable` 会挡住 `verify:ios`。`bash build-safari.sh` 拒绝这个变量。宿主 App 的启动仍要一份真的后端配置，不能靠这个开关。

宿主 App 还要生成工程、灌资源、再编译。`bash build-safari.sh` 自己会跑对应 flavor 的 `node build.js`，然后打印下面两步，它**不**替你执行这两步：

```bash
bash build-safari.sh                 # global iOS，bundle id com.belliedmonkeytranslator
bash build-safari.sh china           # 中国版，bundle id com.belliedmonkeytranslator.cn
bash build-safari.sh global macos    # 同一棵双平台工程里的 macOS scheme
npm run app:sync                     # dist-app/ → safari-project/。非零退出是失败，不是可以跳过的
```

然后用脚本打印的那条 `xcodebuild`（scheme `BelliedMonkey Translator (iOS)` 或 `(macOS)`）。装进模拟器或拷到 `/Applications` 的具体命令在 verification-spec §2.A / §2.F / §2.G。

**只要接下来要把一个已安装的 `.app` 当证据**（截图、录屏、点出来的界面），先跑：

```bash
npm run verify:app-fresh -- "/绝对路径/BelliedMonkey Translator.app"
# 中国版包再加参数 china：
node scripts/check-app-freshness.js "/绝对路径/….app" china
```

退出码 0 才算新鲜。没有 `.app` 的机器（没有 Xcode 的 Linux）停在 `node build.js` 的 `dist/`，不要声称 App 已经启动。

`test/layout/chrome.js` 只在这些位置找浏览器：`CHROME_BIN`、两份 macOS 应用包、`/usr/bin/google-chrome`、`/usr/bin/chromium`。Doctor 若报 `launcherWouldMiss`，把 `CHROME_BIN` 指到它给的 `suggestedBin`，或指到本技能的转发脚本（只加容器需要的 `--no-sandbox`，不写死 profile）：

```bash
export CHROME_BIN="$PWD/.claude/skills/verify-belliedmonkey/chrome-forward.sh"
# 可选：export CHROME_REAL=/usr/bin/google-chrome-stable
```

不要把 `CHROME_BIN` 指到一个自己写了 `--user-data-dir=` 或固定 `--remote-debugging-port` 的包装。Chrome 认先出现的那次，`chrome.js` 后面的一次性 profile 会失效，多次运行会叠在同一个目录上。`chrome-forward.sh` 在 Linux 且没有 `DISPLAY` 时加上 `--headless=new`。有显示器的机器不会加。无头仍走 CDP，仓库这几扇 Chrome 门读的是 DOM 和请求，不是桌面上的窗口。

`node build.js` 会先把 `extension/content/*.gen.js` 重写一遍再拷到 `dist/`。本地预览若让这些已提交文件和 HEAD 不一致，不要把那份重写带进验证技能的提交。

## Doctor

只读。不启动 Chrome，不写扩展存储，不对 DEBUG 端点 `POST /eval`。

```bash
node .claude/skills/verify-belliedmonkey/doctor.js
node .claude/skills/verify-belliedmonkey/doctor.js --flavor china
node .claude/skills/verify-belliedmonkey/doctor.js --app "/绝对路径/….app" --flavor global
```

标准输出是一份 JSON。退出码 0 表示 `worthDrivingRealProvider: true`。

它同时回答：

| 字段 | 含义 |
|---|---|
| `dist.fresh` | 该 flavor 的 `dist/` 或 `dist-china/` 在，`manifest.json` 的 version 等于 `package.json`，且 `extension/`、扩展侧 `src/` 与 `build/` 里没有比产物新的源文件 |
| `app` | 传了 `--app` 才去跑 `scripts/check-app-freshness.js`。没传则 `checked: false`，任何已安装的 App 包都不能当证据 |
| `provider` | 读 `.local/keys.md` 的 `provider` 槽（verification-spec §0.3），对照 `build/providers.config.js`。通过时 `phrase` 为「已配置一个非免费 Google 的提供方」。不要求某一个具体供应商。key 与端点地址不打出来 |
| `debugBridge.ports` | `127.0.0.1:8790`–`8799` 上谁回答了 `GET /ping` 且 `bridge` 为 `mt-test`（`app/native/test-bridge.swift`）。别的进程占着口会标 `occupied`。ping 通只说明有一个 DEBUG 包在听 |
| `chrome` | 启动器能不能找到二进制；包装脚本有没有把 profile 钉死 |
| `safari.count` | 仅 macOS，`pluginkit` 里有几份大肚猴翻译。多于一份则本轮此前观测作废（§2.0） |
| `tools` | 有没有 `xcodebuild` / `simctl`。没有就不要声称模拟器或宿主 App 行跑过 |

`provider.runningStorageUnread` 恒为 true：Doctor 不读正在跑的扩展存储。`keys.md` 是这台机器打算用的提供方，不是某一个一次性 profile 里已经写下的值。global 源码 `extension/background.js` 的默认 `provider` 是免费 Google；Doctor **不**把这个默认值当成已配置。

`worthDrivingRealProvider: false` 时，不要启动会使用这把 key 的真端点驱动（`scripts/win-matrix/chromium.js`、`firefox.js`、`yt-subtitles.js` 所在的那一行）。夹具门自己把提供方设成本机非 Google 端点，不读 `keys.md`，见 Drive。

## Drive

先读 `features/<功能>.md`。每一行矩阵用那一文件里写的那条命令，不要合成一条「打开浏览器」。

开发自验用仓库已有的门，把输出收进证据目录：

```bash
node .claude/skills/verify-belliedmonkey/run.js --feature webpage -- node .claude/skills/verify-belliedmonkey/drive-webpage-fab.js
node .claude/skills/verify-belliedmonkey/run.js --feature webpage -- npm run test:smoke
node .claude/skills/verify-belliedmonkey/run.js --feature listen -- npm run test:listen
node .claude/skills/verify-belliedmonkey/run.js --feature onboard -- npm run test:onboard
node .claude/skills/verify-belliedmonkey/run.js --feature settings -- npm run test:smoke
node .claude/skills/verify-belliedmonkey/run.js --feature youtube -- node scripts/win-matrix/yt-subtitles.js <vm-ip> 9223
```

`run.js` 会先跑 Doctor。产物不新鲜就停，不替你构建。真实提供方那几条命令还要 Doctor 的通过句。夹具门（`test:smoke`、`test:listen`、`test:onboard`、`test:signin`、`test:app`）在「keys.md 没配提供方」时仍可跑，因为脚本自己挂本机端点；若 keys.md **已经**指向免费 Google，日志里会留下 `fixture-not-google.txt`，这次通过仍然不是免费 Google 的通过。`test:layout` 直接拒绝。

`run.js` 不接受功能文件之外的命令。YouTube 那条要 Doctor 通过，并且机器上要有 verification-spec §2.H 的 Windows VM；没有 VM 就不要跑，写未覆盖。

听译的真麦克风路径：

```bash
MT_VERIFY_ALLOW_TEST_MAC=1 node .claude/skills/verify-belliedmonkey/run.js --feature listen -- npm run test:mac
```

没有这个环境变量，`run.js` 不会启动 `test:mac`。原因见 Cleanup。

这次命令的退出码就是门的退出码。`verdict.json` 里 `passed` 只表示这条命令退出 0。退出码不是 0 就不是通过，不要把失败日志写成跑通。功能文件里的「用户看见什么算过」没被这条命令覆盖到的，写进 `doesNotProve`，不要升格成那个功能通过。

当前 main 上，这两条现成脚本都走不完，而且都不是改产品代码能在本技能里绕开的：

- `npm run test:smoke` 调用 `WebpageTranslator.enable()`，不点 `#mt-fab`。一键卡把 `apiKeyOwner` 写成 `qwencloud`，后面的夹具 `storage.set` 只换 `apiKey`、不清 owner，`request-shape.js` 在 fetch 前拒绝。页面是「翻译失败,点此重试」。`scripts/verify-extension-smoke.js` 与 `extension/content/request-shape.js` 相对 main 没有本技能的改动。
- `npm run test:listen` 会点 `#app-listen-entry`，但 `open()` 不再因此进入 `listening`。见 `features/listen-live.md`。

网页双语的用户路径是点 `#mt-fab`。`drive-webpage-fab.js` 做这件事：夹具提供方从注册表里取「要 key、要自填 chat/completions 地址」的那一条，`apiKeyOwner` 写成同一个 id，然后点按钮。它不调用 `WebpageTranslator.enable()`，也不把供应商写成某一个名字。

## Evidence

每次 `run.js` 建一个新目录，不覆盖上一次：

```text
.local/verify-belliedmonkey/<UTC>-<feature>/
  doctor.json      Doctor 的整份 JSON
  doctor.err
  command.txt      实际执行的驱动
  drive.log        驱动的 stdout + stderr
  pids.json        本进程与子进程 pid
  verdict.json     passed / blocked / doesNotProve
  fixture-not-google.txt   仅当夹具门碰上「keys.md 是免费 Google」
```

`.local/` 已在 `.gitignore` 里。不要为了留证把 key、端点地址或页面原文抄进提交。

矩阵行上用户看得见的结果还要规约 §4 的那类证据，和脚本日志**一起**放，不要只留日志：

- 静止的界面：已构建且已装上的扩展或 App 的截图（模拟器 `xcrun simctl io <UDID> screenshot`，CDP `Page.captureScreenshot`，XCUITest 附件）。DOM 里有节点不等于看得见。
- 随时间变化的行为（字幕、听译、点击闪动）：录屏，而不是一张末态图。真机行用 verification-spec §0.4.0 的 QuickTime + `screencapture` + 逐帧。
- 传输门（`test:smoke`、`test:listen`、`test:docs`、`test:wipe`）：判据是端点或数据库收到了什么。`drive.log` 里脚本打印的通路、请求次数字段就是这份读数。

清理步骤不得删除这个目录。

## Cleanup

只停本轮 `pids.json` 里记录的那个子进程。pid 若已被系统复用（命令行对不上），不动它。

```bash
node .claude/skills/verify-belliedmonkey/cleanup.js .local/verify-belliedmonkey/<run-id>
```

脚本退出后会打印 `deleted: false` 和目录里的文件名。文件还在，清理才算做对。

`chrome.js` 在 `test:smoke` 等门正常结束时会关掉**它自己启动**的那个一次性 profile。不要 `pkill` Chrome 的进程名，那会带走用户自己的窗口。

`npm run test:mac`（`scripts/test-mac.js`）会 `osascript quit app id "com.belliedmonkeytranslator"`，再 `pkill` 同名 Mac 可执行文件。这关掉的是**正在跑的同 bundle id App，包括装在机器上的正版国际版**。验证完要由人把正版重新打开。本技能的 `cleanup.js` 不会再退一次 App，也不会替用户把它重新打开。

国际版 `com.belliedmonkeytranslator` 与中国版 `com.belliedmonkeytranslator.cn` 系统允许并存，verification-spec §2.0 不允许。测完一个必须卸载再装另一个。`pluginkit` 或手机扩展列表里出现两条，本轮此前的观测全部作废。

## Helpers

| 脚本 | 作用 |
|---|---|
| `doctor.js` | 只读检查。见 Doctor |
| `run.js` | Doctor → 一条已有驱动 → 证据目录 |
| `cleanup.js` | 只停 `pids.json` 里的子进程，不删证据 |
| `chrome-forward.sh` | 可选的 `CHROME_BIN`。转发到真正的 Chrome，并加上容器用的 `--no-sandbox` |
| `drive-webpage-fab.js` | 网页双语的用户路径：点 `#mt-fab`，夹具是本机非 Google 端点 |

这些脚本都在 `.claude/skills/verify-belliedmonkey/`，且可执行。调用方式就是上面各节里的命令，工作目录是仓库根。

```bash
node .claude/skills/verify-belliedmonkey/doctor.js
node .claude/skills/verify-belliedmonkey/run.js --feature webpage -- node .claude/skills/verify-belliedmonkey/drive-webpage-fab.js
node .claude/skills/verify-belliedmonkey/cleanup.js .local/verify-belliedmonkey/<run-id>
# 仅当 Doctor 说启动器找不到 Chrome，或容器里沙箱让 Chrome 起不来：
CHROME_BIN="$PWD/.claude/skills/verify-belliedmonkey/chrome-forward.sh" \
  node .claude/skills/verify-belliedmonkey/run.js --feature webpage -- npm run test:smoke
```
