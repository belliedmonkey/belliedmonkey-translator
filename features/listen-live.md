# 对话·实时听译

宿主 App 首页的实心按钮「开始听译」（`home_cta_listen`，元素 `#app-listen-entry`）。对方说的话成行：先原文，再修正文和译文。场景在 `docs/regression-tests.md` §9.4，门的判据在 verification-spec §3.1.5 与 §0.6。

适用矩阵行：6 iOS 宿主 App、7 macOS 宿主 App。

真机上的锁屏续听（M24）和系统语音锁屏出声（M25）是第 6 行的真机半边（§2 F-bis），不是额外的一行。做不到录屏就写未跑。

不适用：1–5 与 8（浏览器扩展没有这个首页）、9、10、11。`npm run test:listen` 在真 Chrome 里加载 `dist-app/` 的出货布局，是 §3.1.5 的自动化门，**不是**矩阵第 4 行，也不是 Linux 上的一行。

## Sub-features

- 未配好实时引擎时入口不可用，并有具名原因。配好后「开始听译」可点。
- 点进去之后，对方的话先以原文出现，再换成修正文 + 译文。语料里存的是修正文，来源 `k:'conv'`。
- 「我说」是按住说，松手翻面，大字是译文。
- 两边语言不能相同：选成一样时界面对调，并说「两边不能是同一种语言 — 已对调」。
- 采集关时不写语料。拒权限、戴耳机、断连、长时间静音都有具名状态，不空白。

## How to get to it (user POV)

1. 打开宿主 App。2026-10-01 起 App 要先登录，未登录首屏只有登录（Apple / Google / 邮箱）。引导没走完时先走 `app-onboarding.md`。
2. 首页折叠线以内两个实心按钮之一是「开始听译」。它可能在首屏以下，点之前要滑到能点中的位置。
3. 点「开始听译」。这一下打开听译页，不开始收音。`listen-model.js` 的 `open()`（2026-10-09）写明：点底部两个键才开麦。
4. 点底部「我」或「对方」（`#app-listen-ptt-mine` / `#app-listen-ptt-other`）。允许麦克风。
5. 对另一台设备播放语料（不要用人声，verification-spec §0.5）。屏幕上先出对方的原文，再出译文。

算通过：历史里有一行，原文与译文都在，译文不是占位；本机假端点或真实端点收到了这次翻译请求；真麦克风那一路还要报帧率，rms 不能恒为 0（恒 0 是没采到声，不是房间安静）。

## Driving it with verify-listen.js

自动化门，真 Chrome，假原生桥，本机假翻译端点（不花钱、不走免费 Google）：

```bash
node build.js
npm run app:sync
node .claude/skills/verify-belliedmonkey/run.js --feature listen -- npm run test:listen
```

`scripts/verify-listen.js` 用 CDP 点 `#app-listen-entry`（这是用户会点的那个按钮），并注入按出货协议回话的 `mtAudio` / `mtSpeech`。断言读的是请求正文、历史行和语料库，不只是「按钮能点」。

这条门证明不了：真麦克风听到了声音、扬声器真的响了、锁屏之后还在听。模拟器麦克风是 0 字节；cua 的按住到不了 WKWebView 的 `pointerdown`；iPhone 镜像开着时 Mac 占着手机麦克风。所以真机这三件事不要用这条门代替。

真扬声器 + 真麦克风是第 7 行的音频层：

```bash
MT_VERIFY_ALLOW_TEST_MAC=1 node .claude/skills/verify-belliedmonkey/run.js --feature listen -- npm run test:mac
```

`scripts/test-mac.js` 会先退出正在跑的 `com.belliedmonkeytranslator`（含正版），再开 DEBUG 包，连 `127.0.0.1:8790`–`8799` 的 `GET /ping`。它的文件头写明**翻译走免费引擎**。因此它打出来的译文行**不是**提供方通过。它证明的是音频层（§0.6）。没有 macOS 就不要跑，把第 7 行写成未跑。

第 6 行的界面用 `tools/ios-runner` 的 XCUITest（`testDrive` 的 JSON 点按）。先 `npm run verify:app-fresh`。声源用 Mac 播放的语料，镜像要先退出再读麦克风。

`window.__mtTest.say()` / `partial()`（`app/test-harness.js`，只在 DEBUG 的 `testHarness` 包里）注入的是 `stt-final` 事件。它证明「听到这句之后页面会成行」，不证明用户说了话，也不证明麦克风开着。`POST /eval` 同理：它能读状态，不能代替那一次点击。

## Gotchas

- 首页「开始听译」在屏外时，裸点会落在首页上，后面的断言全在错误的页面上（`docs/regression-tests.md` §9.0.1）。
- `test:listen` 要 Node ≥22，并且先有 `dist-app/`（`npm run app:sync`）。只跑了 `node build.js` 还没有宿主包。
- `npm run test:listen` 在点完 `#app-listen-entry` 之后立刻等 `phase === 'listening'`。当前 `open()` 不再开麦，所以这一等在 10 秒时抛「超时：B: 进入 listening」，`phase` 仍是 `idle`，`cameFrom` 是 `signed-out`。2026-12-12 在本机跑的就是这个结果（`verdict.json` 的 `passed` 为 false）。不改产品代码的话，这条现成脚本在当前 main 上走不完。补点底部键是改测试，不是这条脚本已经会做的事。
- `test:mac` 与正版共享 bundle id。Cleanup 一节：它会把正版退出。国际版与中国版不要同时装（§2.0）。`test-mac.js` 还没接中国版 flavor。本机没有 macOS，没有跑它。
- 全零的麦克风读数是失败。报的时候带上帧率和 dBFS。
- 语言识别还没稳住时，屏幕上只有「正在说…」或「正在识别语言…」。不要把这段空白判成没翻。
