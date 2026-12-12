# App 新手引导与登录

宿主 App 第一次打开时的引导，以及登录。2026-10-01 起，App 未登录没有完整产品：首屏可点的是 Apple、Google、邮箱。扩展不在这条规则里，扩展仍可不登录使用。场景在 `docs/regression-tests.md` §9.1 与 §9.2。

适用矩阵行：6 iOS 宿主 App、7 macOS 宿主 App。国际版和中国版各走一遍，但不要装在同一台机器上（§2.0）。两台模拟器各装一版是 §9.0 的做法。

不适用：1–5、8（那是浏览器）。9 用的是已经进了宿主的会话，不是这几屏本身。10、11 不是这个引导。

## Sub-features

- 全新安装选「读网页 + 听，都要」会进扩展说明屏，收尾后 `onboardSeen` 记下，再启动不再出引导。
- 选「听」当场收尾，首页没有扩展横幅。
- 「我只要网页翻译」落到扩展说明屏，并且只发一条 `onboarding_done`。
- 登录屏：邮箱验证码、先不登录、Apple（真机）。国际版标题带免费额度，中国版是「登录（可选）」，中国版这屏没有出境同意框。
- 验证码错有具名文案，可重发。退出进程再开，首页和设置里的登录态一致（#335）。
- 「以后再设置」不写 `onboardSeen`。继续设置卡出现有限次，关掉之后不再出。已经配好引擎的不再出卡。

## How to get to it (user POV)

1. 卸载后重装（只清引导不够看「全新安装」）。装之前 `npm run verify:app-fresh` 是绿的。
2. 点开 App。第一屏是欢迎，不是首页的两个实心按钮。
3. 点一个意图（都要 / 听 / 只要网页翻译），按屏幕上的主按钮往下走。
4. 要登录时点「邮箱」，等验证码，填 6 位，点登录。登录后能看见邮箱，杀进程再开，仍是登录状态。

算通过：欢迎屏上的字是这一版的文案（不是上一轮包里的旧欢迎词）；选定的意图在存储里读得回来；登录之后首页和设置对「是否登录」给出同一个答案。白屏、或欢迎词来自没过 `verify:app-fresh` 的包，不是通过（#536 的假结论就是这么来的）。

## Driving it with the XCUITest runner

真机与模拟器上点这些按钮的驱动是 `tools/ios-runner`（源码在仓库里，构建副本在 `.local/spike/S6/runner/`，不提交）。`UITests/S56UITests.swift` 的 `testDrive` 用 JSON 描述点按、等待和截图。按无障碍树里的文案点，匹配顺序是：按钮精确文案 → 任意元素精确 → 按钮包含 → 任意包含。屏外的控件先滑到能点中。

```bash
bash build-safari.sh                 # 或 bash build-safari.sh china
npm run app:sync
# 用 build-safari.sh 打印的 xcodebuild 装进模拟器或真机
npm run verify:app-fresh -- "/绝对路径/BelliedMonkey Translator.app"
```

然后跑 runner。证据是 xcresult 里的截图，导出到本轮的 `.local/verify-belliedmonkey/<run-id>/`，不要只留「测试退出码 0」。`-only-testing` 指到不存在的用例时 xcodebuild 仍可能退出 0，回读 `passedTests` 必须大于 0。

邮箱验证码走 App 自己的接口，不在模拟器键盘里打（§0.3，打出来的每个字符都会变成 `a`）。码从用户已连接的邮箱读，或按 §9.0.2 在「发送验证码」之后用服务端 `generate_link` 取 `email_otp`，再用 `type:'email'` 验证。服务端密钥走环境变量，不进命令行。

下面三扇门**不是**这个功能的用户路径，不能拿它们的绿代替第 6 / 7 行：

| 命令 | 它实际点的是什么 |
|---|---|
| `npm run test:onboard` | 扩展的 `onboard/onboard.html`，在真 Chrome 里、手机尺寸下渲染。存储是打桩的。国际版 5 屏、中国版 4 屏。它不是宿主 App 的欢迎屏 |
| `npm run test:signin` | 扩展设置页的登录锚点（`options.html#sync`），看的是渲染坐标和字。假会话，不打真后端 |
| `npm run test:app` | 把出货布局的 `dist-app/` 装进真 Chrome，证明宿主页不是白屏。它不走欢迎 → 登录这几下点击 |

要收日志可以用：

```bash
node .claude/skills/verify-belliedmonkey/run.js --feature onboard -- npm run test:onboard
```

`verdict.json` 通过只表示扩展引导页渲染门通过。第 6 行和第 7 行仍要单独写未跑，除非 XCUITest 或 macOS 上的 App 真的点过。

macOS 第 7 行：签名构建放到 `/Applications` 再打开（§2.G）。WKWebView 里打字会串字，验证码交给人，或按上面的接口写入会话。写入不是「人点了登录按钮」的证明；证明是 relaunch 之后界面仍显示已登录。

`POST /eval` 能读 `onboardSeen` 和会话。读数是状态回读，不是用户走过了欢迎屏。

## Gotchas

- 模拟器语言可以是中文，即便装的是国际版。找按钮时中英文都匹配，否则会把「语言不对」报成「屏没出来」。
- 容器的无障碍 label 会把子元素的字拼在一起，`CONTAINS` 可能点到隔壁。
- `<select>` 在 WKWebView 的无障碍树里点不开。引导本身不靠它选引擎；要播种引擎时按 §9.0.1 在 App **没在跑**的时候写 localStorage（UTF-16LE，键带 `mt:`）。
- 中国版引导少掉的那一屏是扩展引导里的「登录同步」，因为产物里的后端开关是关的。不要把「少一屏」记成渲染失败（`test:onboard` 的注释）。App 侧中国版登录屏仍然在，文案不同。
- 旧包的欢迎词会让人以为文案没改。先 `verify:app-fresh`。
