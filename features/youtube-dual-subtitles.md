# YouTube 双字幕

播放器上的「译」打开之后，原文一行、译文一行，叠在 `#mt-yt-overlay` 里（`.mt-yt-orig` / `.mt-yt-trans`）。每次页面加载默认关。场景在 `docs/regression-tests.md` §3。

适用矩阵行：1、2、3、4、5、8。

桌面行（3、4、5、8）进入网站自己的全屏也要验：叠层在全屏元素里且仍可见。iPhone / iPad 没有这个全屏形态，写成不适用，不能写成通过（verification-spec 全屏条）。

不适用：6、7、9、10、11。网页悬浮按钮 `#mt-fab` 在桌面 YouTube 上不管视频字幕。

## Sub-features

- 一次取完整份字幕，60 秒滑动窗口提前翻译。禁止逐条、逐词翻。
- 原文是合并后的整句，原文和译文同时出现。
- 稳态播放里「⏳ 译文准备中…」可以在一句还没好时短暂出现，不能反复粘住。
- 叠层固定在播放器 `bottom: 11%`、水平居中。每种语言最多一行，超长按该句时长分页。
- 菜单里双语 / 仅译文 / 仅原文，以及按当前模式下载 `.srt`。
- 广告期间（`#movie_player` 有 `ad-showing` 或 `ad-interrupting`）不叠字幕。
- 没有字幕轨时只显示一行「字幕不可用」，不退回逐词。

## How to get to it (user POV)

1. 打开一条有字幕的 YouTube 视频并开始播放。
2. 点播放器旁的圆形「译」（`#mt-yt-btn`）。这一下打开菜单，不是开关本身。
3. 点菜单 `#mt-yt-menu` 里的第一行，把字幕翻译打开。
4. 广告播完、正片在走的时候，画面下方出现原文一行和译文一行。译文不是「译文准备中…」，也不是「字幕不可用」。

算通过：广告状态被记下来，广告结束之后 `.mt-yt-orig` 与 `.mt-yt-trans` 都有字，且译文不是占位。只看到 YouTube 自己的字幕不算：译开着时扩展把 `.ytp-caption-window-container` 设成透明。

## Driving it with yt-subtitles.js

| 行 | 怎么驱动 |
|---|---|
| 8 | `scripts/win-matrix/yt-subtitles.js`。先按 `/win-matrix` 把扩展装进 VM 里的 Chrome 或 Edge，提供方必须已经是非免费 Google（Doctor 的通过句）。然后从 Mac：`node scripts/win-matrix/yt-subtitles.js <vm-ip> 9223`。脚本点 `#mt-yt-btn`，等菜单第一行出现再点，广告有「跳过」就点掉，打印广告结束时刻和之后多久出现真字幕 |
| 4 | 同一套点击（`#mt-yt-btn` 再点 `#mt-yt-menu > div` 的第一行）用在 macOS Chrome 的 CDP 上。`chromium.js` 里的供应商检查仍是 `deepseek`；Doctor 没通过就不要为了这一行改 key 或改去免费 Google |
| 5 | `scripts/win-matrix/firefox.js` 是网页按钮那条；YouTube 菜单的点击与上面相同，走 §2.E 的 BiDi 会话 |
| 1、2 | §2.A / §2.B。Safari 没有 `world:MAIN`。`content/yt-timedtext-observer.js` 在 `document_start` 用 Resource Timing 记下 YouTube 自己的 `/api/timedtext`，再拿这条带 pot 的 URL 去取。不要自己伪造 pot，也不要直接 fetch `baseUrl`（HTTP 200、空正文）。移动端 CC 要等控制条出现，`ensureCaptionsOn` 会合成一次不暂停的点击 |
| 3 | §2.C 的临时扩展，点「译」再点菜单第一行。退出 Safari 后扩展要重加 |

能收进证据目录、且 Doctor 已通过时：

```bash
node .claude/skills/verify-belliedmonkey/run.js --feature youtube -- node scripts/win-matrix/yt-subtitles.js <vm-ip> 9223
```

没有 Windows VM 就不要跑这条，把第 8 行写成未跑。

通过时日志里要有广告结束一行，并且末段能读出原文和译文。`subtitleAfterAdMs` 是数字（`/win-matrix` 的判据）。没有广告状态的「拿不到字幕」不作结论（#325：片头广告把重试耗尽，看起来像被拦截）。

`content/yt-hook.js` 只在 Chrome 的 MAIN 世界里顺便抓响应体。它不是唯一来源，Safari 上没有它也不算失败。

## Gotchas

- `#mt-yt-btn.click()` 只打开菜单。开关是菜单第一行。固定等 600ms 再去找菜单，菜单还没渲染，选择器是空的；`yt-subtitles.js` 会轮询。
- 广告自己也会请求 `/api/timedtext`，正文 0 字节。不过滤当前视频 id，就会读成「YouTube 给了空字幕」。
- 浏览器语言是中文时，YouTube 可能选中文人工字幕，原文已经是目标语言，译文为空。这是同语跳过，不是坏掉。
- 未登录的 VM 上，点掉广告之后字幕可以出现。不要先归因成登录或出口节点。
- 稳态播放要用一段时间的录屏看「译文准备中」有没有反复出现。一张末态截图看不到。
- iOS 全屏不要报成通过。
