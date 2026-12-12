# 设置里的引擎与 Key

用户把自己的翻译提供方、key、端点和模型填进设置。扩展在 `options/options.html`（弹窗未配置时只留一个可点的入口，进的就是这页）。宿主 App 在首页的「设置」。场景在 `docs/regression-tests.md` §6 与 §9。

适用矩阵行：1、2、3、4、5、8 的扩展设置页；6、7 的 App 设置；10 的签名 Mac App（快速翻译用的是同一份宿主设置）。第 9 行不单独打开这页，它用宿主里已经配好的引擎（§2.I：配的不是免费 Google，读回 `vault-ack`）。

不适用：11。命令行宿主在规约 §3.1.13 里叫 `npm run test:cli`，当前 `package.json` 没有这条脚本，树里也没有 `cli/`。不要现写一个命令来冒充这行。

## Sub-features

- 未配置时，工具栏弹窗只有一个可点的入口（`#setup-note`），点进去是设置。
- 「快速」和「详细」（`#mode-quick` / `#mode-detail`）两档。详细档里选提供方（`#provider`）、key（`#api-key`）、端点（`#api-base-url`）、模型（`#api-model`）。
- 改完再打开，值还在。自定义参数按提供方 id 分开存，不能串到另一个 id 上。
- 选中的提供方不是免费 Google。界面上显示的名字和真正发出去的请求是同一个提供方（中国版曾经界面写着别的、请求落到 `translate.googleapis.com`）。
- 错误的 key 得到具名的拒绝，而不是无限重试。

## How to get to it (user POV)

扩展：

1. 点工具栏图标。还没配过时，点那一行「去设置」一样的入口。
2. 打开详细档，在提供方列表里选一个**不是**「Google 翻译（免费，无需 API Key）」的项。
3. 粘贴 key，端点填完整的请求 URL（不要在后面再拼路径），保存。
4. 关掉再打开。列表停在刚才那一项，key 框不是空的。

App：首页点「设置」（可能在首屏以下，先滑出来）。同一组字段。保存后杀掉进程再开，仍然是这一项。

算通过：设置页上选中的 id 不是注册表里 `type: 'google'` 的那条；存储读回的 `provider` 与选中项一致；随后一次翻译的请求打到这个端点，而不是 `translate.googleapis.com`。只改了存储、屏幕上的 `<select>` 没动过，不算这页通过。

## Driving it with options.html

| 行 | 怎么驱动 |
|---|---|
| 4、8 | 装上 `dist/` 之后打开 `chrome-extension://<id>/options/options.html`。`scripts/verify-extension-smoke.js` 的第 2 段会点「详细」、改字段、重开再读。第 8 行在 Windows VM 上由 `scripts/win-matrix/chromium.js` 打开同一页并截图；那个脚本在 `provider` 不是 `deepseek` 时抛错，本技能不因此改去免费 Google，也不把供应商写成死的某一个 |
| 5 | §2.E 的临时 Firefox，同一张 `options.html` |
| 1、2、3 | 扩展的设置页在 Safari 里打开。模拟器不要打字（§0.3）：key 写入存储是准备，设置页通过要另有一次人在这页上看见选中项，或无障碍树读到这个 `<select>` 的值 |
| 6、7、10 | App 的设置屏。XCUITest / macOS 上点「设置」。`<select>` 在 WKWebView 里点不开时，不要用「存储里有值」代替「屏幕上是这一项」；播种只用于别的用例的准备（§9.0.1），这一页的通过仍要看见控件 |
| 9 | 不打开设置页。在 App 里已经配好的非免费 Google 引擎上读 `vault-ack` |

传输门顺带走设置页，并可收进证据目录：

```bash
node .claude/skills/verify-belliedmonkey/run.js --feature settings -- npm run test:smoke
```

通过时 `drive.log` 里有：弹窗未配置时 `#setup-note` 可见且可点；详细档字段改完，重开仍在；`自定义参数 按引擎隔离`。同一脚本后面把 `custom_chat` **直接写进** `chrome.storage.local` 再翻译。那段直写证明不了用户在表单里选过提供方。表单通过只认第 2 段的点击和读回。

Doctor 读的是 `.local/keys.md`，不是这页。两边不一致时，以这页的选中项加下一次请求的主机名为准，并且不要把请求改到免费 Google 上去「对上」。

## Gotchas

- global 默认就是免费 Google。设置页没改过就去翻网页，验的是被禁的那条端点。
- 端点按用户填的整段 URL 使用，代码不再拼接路径。填了 origin 而漏了 `/chat/completions` 一类后缀，会走到别的格式。
- 中国版注册表里没有 Google / OpenAI / Claude。设置页出现这些品牌字符串是合规失败，不是「多了一个引擎」。
- `scripts/win-matrix/chromium.js` 写死了 `deepseek`。那是那个脚本的现状，不是本地图的基线。替代供应商还没定，就停在 Doctor 的通过句上，不要改脚本、也不要改去免费 Google。
- key 不进 `drive.log`、不进提交。`local-keys.js check` 只打印填没填。
