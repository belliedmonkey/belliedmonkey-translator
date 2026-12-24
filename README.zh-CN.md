<h1 align="center">大肚猴翻译 · BelliedMonkey Translator</h1>

<p align="center">
  <b>读世界的网页 —— 两种语言同时读，读过的还能记住。</b><br>
  网页双语对照，视频与播客双语字幕，Mac 与 iPhone 上正在播放的任何声音也有实时字幕。<br>
  App 里还有面对面的对话实时听译。<br>
  真正读过的句子自动变成复习卡 —— 开同步后，手机上随时复习。<br>
  用你自己的 LLM key 时，翻译路径上没有我们的服务器。
</p>

<p align="center">
  <a href="https://github.com/belliedmonkey/belliedmonkey-translator/actions/workflows/test.yml"><img alt="tests" src="https://github.com/belliedmonkey/belliedmonkey-translator/actions/workflows/test.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/badge/license-GPL--3.0-blue"></a>
  <a href="https://belliedmonkey.cc"><img alt="website" src="https://img.shields.io/badge/site-belliedmonkey.cc-c67139"></a>
  <a href="https://belliedmonkey.cc/discord"><img alt="discord" src="https://img.shields.io/badge/chat-Discord-5865F2"></a>
  <a href="https://github.com/belliedmonkey/belliedmonkey-translator/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/belliedmonkey/belliedmonkey-translator?style=social"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <b>简体中文</b>
</p>

<!-- BEL-153 首屏：一键装扩展 + 商店深链 + 星标路径 -->
<p align="center">
  <a href="https://apps.apple.com/cn/app/id6789718038"><img alt="中国大陆 App Store" src="https://img.shields.io/badge/App%20Store-大肚猴翻译-000000?logo=apple&logoColor=white"></a>
  &nbsp;
  <a href="https://apps.apple.com/app/belliedmonkey-translator/id6787190032"><img alt="International App Store" src="https://img.shields.io/badge/App%20Store-International-555555?logo=apple&logoColor=white"></a>
  &nbsp;
  <a href="https://chromewebstore.google.com/detail/ilnmffeejeohomjelipejdldhkjeoinf"><img alt="Chrome 扩展" src="https://img.shields.io/badge/Chrome-安装扩展-4285F4?logo=googlechrome&logoColor=white"></a>
  &nbsp;
  <a href="https://addons.mozilla.org/en-US/firefox/addon/%E5%A4%A7%E8%82%9A%E7%8C%B4%E7%BF%BB%E8%AF%91/"><img alt="Firefox 扩展" src="https://img.shields.io/badge/Firefox-安装扩展-FF7139?logo=firefoxbrowser&logoColor=white"></a>
</p>
<p align="center">
  <a href="https://belliedmonkey.com/"><b>中国站 belliedmonkey.com</b></a>
  ·
  <a href="https://belliedmonkey.cc/#install"><b>安装指南 →</b></a>
  ·
  <a href="https://belliedmonkey.com/benchmarks"><b>BM-Bench v2 实时榜单</b></a>
  ·
  <a href="docs/benchmarks.md"><b>基准说明</b></a>
  ·
  <a href="docs/evaluations.md"><b>评测台账</b></a>
  ·
  <a href="https://github.com/belliedmonkey/belliedmonkey-translator"><b>★ 给本仓库点 Star</b></a>
</p>

<p align="center">
  <img src="docs/media/app-live-subtitles.gif" alt="iPhone 实时听译 / Live Subtitles：画中画小窗浮在其他 App 上，每一句口语叠着译文——英文加粗，中文原文在下。" width="27%">
</p>
<p align="center"><sub><b>听译（实时字幕）：</b>对准正在播放的声音，双语字幕浮在画中画小窗里。<a href="https://belliedmonkey.cc/#app-preview">看 30 秒预览 →</a></sub></p>

<p align="center">
  <img src="docs/media/hero-bilingual.gif" alt="一个维基百科页面：点一下悬浮按钮，每个段落保留原文，译文用另一种颜色紧跟在下面。" width="720">
</p>
<p align="center"><sub>点一下悬浮按钮。原文保留，译文在下面。</sub></p>

<p align="center">
  <img src="docs/media/review-phone.gif" alt="手机上：复习页出现一句从文章里记下的句子，选出正确译文，给自己打分，下一张卡接着来。" width="27%">
  &nbsp;&nbsp;
  <img src="docs/media/review-mac.gif" alt="Mac 上同一轮复习：卡片、带下次复习间隔的四档评分、下一张卡。" width="66%">
</p>
<p align="center"><sub>真正读过的句子会变成复习卡 —— 手机上、Mac 上都能复习。</sub></p>

---

## 安装

从商店安装即可。从源码构建是给贡献者的，不是给使用者的。

| 平台 | |
|---|---|
| **iPhone · iPad · Mac**（App + Safari 扩展） | [**App Store**](https://apps.apple.com/app/belliedmonkey-translator/id6787190032) —— 三个平台共用同一个 App 记录；需要 iOS 16.4 / macOS 13.3 或更新 |
| **Chrome · Edge**（桌面） | [**Chrome 网上应用店**](https://chromewebstore.google.com/detail/ilnmffeejeohomjelipejdldhkjeoinf) —— 商店审核慢，也可直接下载[**最新 ZIP**](https://github.com/belliedmonkey/belliedmonkey-translator/releases/latest/download/belliedmonkey-translator-chrome.zip)，步骤见下 |
| **Firefox**（桌面 · Android） | [**Firefox 附加组件**](https://addons.mozilla.org/en-US/firefox/addon/%E5%A4%A7%E8%82%9A%E7%8C%B4%E7%BF%BB%E8%AF%91/) |
| **中国大陆** | 另一个版本：[**大肚猴翻译**](https://apps.apple.com/cn/app/id6789718038)，只带境内引擎，站点在 [belliedmonkey.com](https://belliedmonkey.com/) |
| **iPhone 上的 Chrome / Firefox** | 做不到 —— iOS 禁止 Safari 以外的浏览器装扩展。这是平台规则，不是本项目的缺口 |

装好后打开扩展设置，选一个翻译引擎，就没有别的步骤了。

在用？说说你拿它做什么、想改什么 —— [来 Discord 说一声](https://belliedmonkey.cc/discord)，或者[开个帖](https://github.com/belliedmonkey/belliedmonkey-translator/discussions)，什么语言都行。

<details>
<summary><b>直接安装 ZIP（Chrome / Edge）</b></summary>

商店审核可能落后一个版本；[最新 ZIP](https://github.com/belliedmonkey/belliedmonkey-translator/releases/latest/download/belliedmonkey-translator-chrome.zip) 始终是最新发布版，与提交商店的源码一致。图文教程：[belliedmonkey.cc/#install](https://belliedmonkey.cc/#install)。

1. 解压下载的文件，得到一个文件夹——请保留它，Chrome 会从这个文件夹运行扩展。
2. 打开 `chrome://extensions`（Edge 为 `edge://extensions`），开启右上角的**开发者模式**。
3. 点击**加载已解压的扩展程序**，选择刚才解压出的文件夹。
4. 在拼图菜单 🧩 里固定图标。直接安装不会自动更新——新版本请到 [Releases](https://github.com/belliedmonkey/belliedmonkey-translator/releases) 下载，或使用商店版获得自动更新。

</details>

<details>
<summary><b>从源码构建</b></summary>

零依赖，无需 `npm install`。需要 Node.js ≥ 16。

```bash
node build.js                     # Chrome / Safari  → dist/  + belliedmonkeytranslator.zip
node build.js firefox             # Firefox          → dist-firefox/ + .xpi
node build.js --flavor china      # 中国版            → dist-china/
```

在 `chrome://extensions` 开启开发者模式 → 加载已解压的扩展程序 → 选 `dist/`。

Safari 还需要 macOS + 完整版 Xcode：

```bash
bash build-safari.sh                  # 生成 iOS 工程
bash build-safari.sh global macos     # 或 macOS 工程
BUILD_NUMBER=11 bash build-safari.sh global macos   # 上传时显式指定 build 号
```

在 Xcode 里给**两个 target** 都设好 Team → 选中你的设备 → Run。然后在手机上打开
**设置 → Safari → 扩展**，允许访问所有网站。

两件容易踩的事：用免费 Apple ID 安装的 App **7 天后失效**（重新 Run 一次即可续期）；
macOS 上的「允许未签名的扩展」开关**每次重启 Safari 都会复位**。商店安装没有这两个问题。

`build-safari.sh` **每次运行**都会重设版本号、bundle id、显示名和上架所需的 Info.plist 键。
这是刻意的：`safari-project*/` 在 `.gitignore` 里，是纯本地状态，不反复写入就会静默漂移
（[#51](https://github.com/belliedmonkey/belliedmonkey-translator/issues/51)）。

</details>

---

## 它做什么

<p align="center">
  <img src="docs/media/shot-page.png" alt="iPhone 上的网页：每一段都保留原文，译文紧跟在下面" width="30%">
  <img src="docs/media/shot-subtitles.png" alt="视频字幕：原文在上、译文在下，逐句对齐" width="30%">
  <img src="docs/media/shot-review.png" alt="由读过的句子生成的复习卡，带读 / 听 / 写三档" width="30%">
</p>
<p align="center">
  <img src="docs/media/shot-live.png" alt="实时字幕：给设备正在播放的声音配双语字幕，浮在另一个 App 之上的画中画小窗里" width="30%">
  <img src="docs/media/shot-talk.png" alt="对话 · 实时听译：两个人说的每一句都被转写、翻译，并自动分边" width="30%">
  <img src="docs/media/shot-docs.png" alt="文档翻译：PDF 一页一页读，每段下面跟着译文" width="30%">
</p>

一眼看完：

- **网页双语对照** —— 原文留在原处，译文紧跟在下面
- **实时字幕（App）** —— 给设备上正在播放的声音配双语字幕。Mac 上是盖在所有窗口之上的悬浮条，全屏视频也看得见（需要 macOS 14.4 或更新）；iPhone 上是浮在任意 App 之上的画中画小窗，听的是外放的声音
- **快速翻译（Mac App）** —— 在任何 App 里选中文字按快捷键，或用右键「服务」；也可以直接输入；选不了、复制不了的字（图片、视频画面、扫描件）就在屏幕上框一块。译文出现在鼠标旁的小面板里，不抢你正在用的 App 的焦点。屏幕上的字在你的 Mac 上识别。快捷键可改；它常驻菜单栏，可以关
- **系统翻译（iPhone / iPad App）** —— 在「设置 › App › 翻译 › 默认翻译App」里选上大肚猴翻译，之后在任何 App 里选中文字点「翻译」，弹出来的就是我们的弹层，用你自己配的引擎翻。需要 iOS 或 iPadOS 18.4 及以上
- **对话 · 实时听译（App）** —— 双方自由说话，每句自动转写、翻译，还能朗读；iOS 26 / macOS 26 上可在设备上识别语音（声音不出设备），只把文字发给你的翻译引擎，并用离线语音模型朗读
- **泰语听译（1.21.2，国际版）** —— 对话 · 实时听译里，麦克风音频现在能稳定送到语音识别（Grok 语音转写）。中国版仍然剥离 Grok。
- **视频双语字幕** —— YouTube、x.com 视频与播客，合并成整句、在播放头之前提前翻译
- **AI 转写字幕** —— 完全没有字幕的音视频，用你自己的转写密钥生成（不点按钮不转写）
- **复习与语块学习（Chunk 模式）** —— 由你真正读过的句子生成，默认进入「语块模式」（每天挑 2–3 句精练、按真实场景归类、一键「遮外文」主动回想、`0.8×` 慢速跟读与 5 遍循环、App 端按场景进播客电台连播、可选自带密钥 4 类语块深度解析与可朗读同义替换、本机纯内存微输出录音与 4 周独白提示墙），顶栏一键切回「标准复习」（读 / 听 / 写三档间隔重复，原有进度零损）；采集默认关闭
- **自带密钥** —— 任何 OpenAI 兼容端点，或不填密钥的免费 Google 通道
- **不强制账号**；多设备同步可选；只有匿名用量事件，一个开关关掉
- **Safari（iPhone、iPad、Mac）、Chrome、Firefox** —— 同一份代码，六个商店面
  （Apple 的 iOS 与 macOS × 国际版与中国版，加上 Chrome 网上应用店与 Firefox 附加组件）
- **免费、GPL-3.0**；登录后可领一份我们出的 0.2 美元免费额度
- **文档翻译** —— 上传 PDF、Word 或图片（扫描页走你自己的多模态引擎），打开一页翻一页、双语对照；读过的句子可进复习（每页、每份都有上限）
- **Agent 插件（1.22.0）** —— Codex 与 dsh 可通过本机 MCP（stdio）驱动大肚猴翻译。七个动作与 App 一致：就绪检查、打开设置、实时字幕、网页翻译、视频字幕、学习采集、讲解或练习。敏感动作会先在本机请你确认。面向连接流程的远程 MCP 已上线（见下方 Agent 插件）；它只做编排，网页、字幕与麦克风仍在本机。
- **这一版的新变化（1.23.6）** —— 首页、听译、实时字幕、文档、复习与设置严格互斥（从听译页额度用尽提示进入设置不再叠在页面下方，关闭设置后干净返回）；修复深色背景截断、弹窗无障碍与画中画层级、系统朗读怪异音色过滤。对话 · 实时听译与实时字幕（需要 iOS 26 / macOS 26）补齐原生静麦回声抑制与 PTT 换边隔离、实时字幕重复修订去重与同语种直出、Mac 悬浮条锁宽、iPhone 后台 4:5 画中画语种识别稳定性、免费额度英文自然音色（`Jennifer`）与半句防塌陷保护；听译仍在持续改进，这一版不声称已经完成。浏览器扩展同步升级网页分段与单重试责任人、桌面 YouTube 胶囊拆分与全屏双语叠层，以及文档阅读 Markdown 块级排版（标题、引用与代码块横向滚动零溢出）。*（App Store 四端 1.23.5 撤审后已与本版合并发布，包含下方 1.23.5 全部内容。）*
- **这一版的新变化（1.23.5）** —— App 第一次静默领取免费额度成功后，会出示一张回执，上面有「开始第一次听译」和「开始第一次实时字幕」两个入口；选一个就进入一次性陪跑，第一次翻译成功后陪跑结束。回执不会自动开麦，开麦前仍会照常确认设备和麦克风。引擎的「高级参数」里，「翻译时使用推理」对 OpenRouter 默认关闭：可以关掉推理的模型会关掉，必须推理的模型会降到最低档，需要时可以再打开。同一处可以设置「翻译最大输出 Token」：默认 2000，可填 16–32000，也可选用 2048 / 4096 / 8192。还可以填写「自定义翻译提示词」，例如让人名、专名保持不译，或指定阅读文风，默认留空。免费额度用完时，停机卡有两个按钮：「去看额度」打开免费额度卡，「填自己的 Key」直接去填自己的 Key。
- **这一版的新变化（1.23.4）** —— 首启语言包下载失败时，可以先进入应用、稍后补包。领取免费额度失败时不再误报「额度已用完」，断网与超时会提示重试。用 Apple 登录失败时，可重试或改用邮箱 / Google。翻译失败提示更准确，并按原因区分。自有 key 与免费额度令牌继续隔离。
- **这一版的新变化（1.23.3）** —— 合回 1.23.2-intl 已上架的用户可见面：泰语语音识别（Grok）与只留在本机的 Key、字幕台与分屏字幕布局、Duo 首页卡片。同时带上 197/198/199/212：默认浏览器引导、Mac 登录与设置在 ≥720 窗口宽度的布局、Mac 首次启用/文档/播客的宽窗布局，以及设置侧栏「完成」回到首页。
- **配额与字幕默认**：切回已缓存的语言包后，「配额已满」提示卡会立刻消失。字幕的视频语言默认改为「自动」。
- **Mac 设置与听译行**：宽窗口下字幕与语言行保持一行；设置页有「返回」回到上一级，「完成」仍关闭设置。
- **iOS 设置**：一级改为额度卡 + 五组（语言 / 朗读与复习 / 功能 / 账号与数据 / 关于），其余进子页。
- **登录**：邮箱输入完按回车即发送验证码。
- **自己的 key 与免费额度**：额度卡「用自己的 key」进入页内一键配置（不再跳到 OpenAI）。用免费额度时不显示一键配置；一键卡内可改回免费额度。
- **换账号**：换账号后不再沿用上一账号已耗尽的额度令牌。

听译仍在持续改进，这一版不声称已经完成。

- **这一版的新变化（1.23.2）** —— 中国版的免费额度翻译恢复正常。实时字幕与对话的中文译文此前每一句都会失败，原因是 App 里内置的中继地址失效；现在改走新的中继，译文恢复。
- **这一版的新变化（1.22.3）** —— Safari 扩展一旦碰到终局失败就立刻停下，不再自动翻完这一页或剩下的字幕：免费额度用完（`credit_exhausted`）、额度池暂不可用（`grant_unavailable`）、模型不在免费名单（`model_not_allowed`）、或密钥被拒绝（`auth`）。Chrome 与 Firefox 走同一处停机。超时要连续失败 5 次才暂停。普通的 HTTP 错误、网络错误或限流（429）仍只在这一行上重试，不会被当成密钥无效。需要确认的 Agent 动作仍只在本机请你确认。编程宿主通过 MCP 驱动翻译时，网页翻译、视频字幕翻译和讲解或练习可以用宿主订阅付账，也可以用宿主自己的密钥，中国版和国际版都一样。App 会记下第一次听译的步骤（权限、开始、失败、翻译有没有发出）用来改进听译，不含音频，也不含原文或译文。语言包下载时有一条总进度，进度条旁边是百分比和大约体积。下载成功后这一屏会自己离开：首次启用回到首页，从设置里开始的则回到设置。设置里有「语言包与朗读」，用来看语言包和朗读的状态。选语言时标题是「选择语言」，说明是「勾选你要听译的语言」；下载时标题是「正在下载」，说明是「可以切到后台，下完再回来」。在「一键」和「分项」之间切换会先请你确认，免得没在用的那一种配置被悄悄盖掉。听译的句子列表把最新一句放在最上面。
- **这一版的新变化（1.23.1）** —— Mac 窗口宽度 ≥720 时，App 首页把「对话 · 实时听译」与「实时字幕」并排成两张等高卡片，不再上下各占满一行。每张卡的动作按钮只写界面语言的一句、收在卡内右下角；固定英文对照移到标题下方。App 深色外观改用设计稿的暖棕黑，扩展的三个页面仍用共享配色。Mac 的设置里可以「连接此设备到助手」：先在本机确认，然后才把这台 Mac 的可达状态告诉已经接上的助手；深链或 MCP 入站要打开设置时，也会先在本机确认。那张确认卡只说明会打开设置页 —— 不开麦、不读页、不写学习库。
- **这一版的新变化（1.22.4）** —— 中国版的匿名用量事件现在与国际版是同一套：用了哪些功能，以及免费额度是领取了还是用完了。不含网页内容，不含音频，不含原文。这些事件仍在境内上报。设置里一个开关可以关掉，和国际版一样。

**网页双语对照。** 每个段落保留原文，译文以不同颜色显示在正下方 —— 不用切标签页，不会丢失
阅读位置。译文继承原文的字体、字号、字重与对齐方式，**只有颜色不同**，并在窗口缩放后重新
测量，所以不会跑出它该待的那一栏。

**视频双语字幕。** 整段字幕**一次性预取**，合并成完整句子，再按 **60 秒滑动窗口提前翻译**。
因为翻译跑在播放头前面，延迟是看不见的 —— 你看到的是整句对齐的原文与译文，不是逐词碎片，
即使模型较慢也不会一顿一顿。

**播客与音频双语字幕。** 同一个引擎，完全没有视频画面：叠加层锚定在视口底部，跟着音频时钟走。

**任何 LLM，或者不用。** 传输层按请求**格式**而不是按厂商分派 —— Google、OpenAI 兼容的
chat completions / responses —— 所以任何说这几种形状之一的端点都能接，
包括你自建的。（还有第四种 OpenAI 兼容的 *responses*，代码里实现了但没有任何内置引擎在用，
只有当你填的地址以 `/responses` 结尾时才会走到它。）你填**完整的接口地址**，我们就请求那个地址，一个字符
都不加；而你写的路径同时也决定了用哪种请求形状，所以同一个主机上的两种接口，换个地址就能切。内置引擎清单在扩展的设置页里；本仓库里的唯一真源是
[`build/providers.config.js`](build/providers.config.js)，这里**刻意不复述它** ——
每多抄一份，就多一处会过时的地方。

---

## Agent 插件（Codex · dsh · MCP）

自 **1.22.0** 起，编程助手可以在你这台电脑上通过 MCP 调用大肚猴翻译。

- **宿主。** Codex（`codex mcp add`，或项目配置 `.codex/config.toml`）与 dsh（`agent/hosts/dsh/`）。两者启动的是同一个本机 stdio 服务，名字都是 `belliedmonkey`。
- **动作。** 七个，名字与 App 契约相同：`ready.check`、`open_setup`、`start_live_subtitles`、`translate_page`、`translate_video_captions`、`capture_to_study`、`explain_or_drill`。
- **先在本机确认。** 碰到网页、字幕、实时收音或学习语料的动作，会先弹出确认卡。取消则返回 `cancelled`。
- **宿主上的自有密钥（1.22.3）。** 这张确认卡仍留在本机。编程宿主可以用你自己的 API Key，或用该宿主里已经配好的订阅与密钥来跑这些工具，中国版和国际版都如此。我们出的免费额度是可选的备用，不是必经之路。
- **连接这台 Mac（1.23.1）。** Mac 的「设置 → 账号」里有「连接此设备到助手」。先在本机确认，然后才把这台 Mac 的可达状态登记给已经接上的助手；不发送页面内容或文件，也不开麦。深链或 MCP 若要打开设置，同样先确认，卡片只说明会打开设置页。
- **本机优先，远程用于配对。** 日常走的是这台 Mac 或 PC 上的 stdio。连接流程另有一个远程 MCP：国际版 `https://mcp.belliedmonkey.cc/mcp/v1`，中国版 `https://mcp.belliedmonkey.com/mcp/v1`。它只做编排，不自己翻译、不读页面、不开麦 —— 这些副作用仍留在本机。它不是商店上架的云 MCP，也不是推理网关（`bt-relay`，那是另一个托管服务）。
- **怎么装。** 开发者步骤在 [`agent/hosts/README.md`](agent/hosts/README.md)。使用时：装好 Codex 或 dsh，把 launcher 指到本仓库，然后让助手翻译网页，或打开实时字幕。

---

## 站点支持

绝大多数网页不需要任何针对性代码：段落切分只用标准 HTML 语义，**零站点选择器**。
下面列的是那难啃的 20% —— 标记结构会击穿通用规则的站点，或者媒体需要专门字幕获取路径的站点。

| 站点 | 页面文本 | 视频字幕 | 音频字幕 |
|---|:---:|:---:|:---:|
| **YouTube** —— 含 `m.youtube.com`、`youtube-nocookie.com` 内嵌 | 通用 | ✅ | — |
| **x.com / twitter.com** | ✅ 已去噪 | ⚠️ 需视频自带字幕轨 | — |
| **Substack** —— 含自定义域名 | ✅ | ✅ 视频文章 | ✅ |
| **Spotify** —— 单集页 | 通用 | — | ⚠️ 脆弱 |
| **维基百科** —— 以及任何带数据表格的页面 | ✅ 含信息框单元格 | — | — |
| **Apple Podcasts（网页）** · **小宇宙** | 通用 | — | ❌ 不可能 |
| **其它任何站点** | ✅ | — | ✅ 页面有字幕即可 |

**通用** —— 走通用规则，没有任何站点专属代码。
**⚠️** —— 见[已知限制](#已知限制)。
**❌ 不可能** —— 这两个站点在整个网页端都不暴露时轴字幕，没有东西可翻。它们回落为页面文本翻译。

「其它任何站点」不是托辞。任何带 WebVTT/SRT 文件或 `<track>` 的页面、任何发布
Podcasting 2.0 `<podcast:transcript>` 的播客，都能出字幕，不需要任何适配器。
Web Component 也覆盖了 —— 开放的 shadow root 会被遍历，所以把内容放在自定义元素里的站点
无需特殊处理也能工作。

### 适配过的站点不会退化

两套机制，各管一半：

- **页面文本与排版** —— 每个站点专属的排版修复都必须带一个新的回归 fixture，从该站点最小的
  排版模式提炼而来，而且**这个 fixture 必须在修复之前是红的**，红色运行记录进 issue。
  已有的 fixture 永远不会为了迁就新修复而被改动。目前 45 个，跑在真实的无头 Chrome 上。

  一个实例，issue #59：维基百科上，浮动信息框里的译文变成了表格的一个新列，把表格撑宽近一倍，
  旁边的正文被压到约 115px。修法是通用的 —— 分段器里没有出现任何域名或选择器 ——
  但维基百科从此有了属于它自己的 fixture，那个页面不会再悄悄坏掉。
- **视频与音频字幕** —— 一旦某个设备或浏览器被适配，它就**永久进入验证矩阵**，
  此后每次改动都要在**真实播放中**跑一遍。字幕刻意**不**由排版 fixture 覆盖 ——
  那道闸门的自陈范围是 Chromium 的渲染逻辑，这一点它自己写明了。

这些规则写在 [`docs/verification-spec.md`](docs/verification-spec.md) 里，不只是口头习惯。

---

## 为什么要自带 key

- **翻译路径上没有我们的服务器 —— 用自己的 key 时。** 这些请求从你的浏览器直接发往你选的服务商。
  中间没有任何东西可以记录、存储或转卖 —— 因为中间根本没有东西。（同步与匿名用量事件**确实**
  会用到我们的服务器，两者都写在[隐私](#隐私)里，而且都看不到你翻译的内容。可选的**免费额度**
  是唯一一条会让你的文本经过我们的路 —— 见[隐私](#隐私)。）
- **key 只在本地。** 存在 `chrome.storage.local` 里，从不离开你的设备。
- **成本你自己控制。** 用哪个引擎、哪个模型、花多少钱，全是你的选择。也有不需要 key 的免费
  引擎可以零配置试用，不过用真正的模型效果明显更好。
- **可自行审计。** 上面每一条都是你能逐行读到的源码。这正是开源的意义。

在 **iPhone 和 iPad 上，这一切和桌面完全一样** —— 这比听起来难得多，也是这套架构看上去
不寻常的原因。见 [Safari iOS，以及为什么 service worker 什么都不做](#safari-ios以及为什么-service-worker-什么都不做)。

---

## 工程实测与基准（`BM-Bench v2`）

> **把全部用户可见功能拆成 12 条正交赛道做可复现工程实测——绝不混拼总分，测过且拒掉的大厂模型、基准抓出的自家线上真 Bug 同样永久公开留档。**
> 交互式实时榜单：[**`belliedmonkey.cc/benchmarks`**](https://belliedmonkey.cc/benchmarks)（国际版）· [**`belliedmonkey.com/benchmarks`**](https://belliedmonkey.com/benchmarks)（中国版）· 仓内基准总览：[**`docs/benchmarks.md`**](docs/benchmarks.md) · 全量评测归档：[**`docs/evaluations.md`**](docs/evaluations.md) · 实测长文合集：[**`docs/growth/bench-launch-kit/README.md`**](docs/growth/bench-launch-kit/README.md)。

<p align="center">
  <img src="bench/results/charts/bm-bench-wins.svg" alt="BM-Bench 优化前后实测战绩图" width="840">
</p>

### 12 赛道全栈实测状态（`BM-Bench v2` · `compositeScore === null` · 免费额度消耗 `$0.00`）

| 赛道 | 覆盖范围 | 核心自测事实（`self-measured`） | 证据档案 |
|---|---|---|---|
| **`M1` / `M2` / `M2b`** | 真实端点参数、9 款模型帕累托与真实端侧 SA 非 FLEURS 对照 | **16 家 Host × 79 组探针**（`glm-4.6` `68.9s → 4.2s`，`16.6×`）；**M2**（`972` 次调用、`$0.94` BYOK、**40 条盲审标定 `draft-derived-human-approved`：双评委一致率 `90.0%` / 联合 `entity-check.js` 缺陷召回 `87.5%`**）：`deepseek-v4-flash` 领跑网页段 `P_PAGE`（`98.1%` / `979ms` / `$0.0045/万字`）与流式分句 `P_SEG`（`100%`），`qwen3.8-flash` 网页 `96.3%` 低至 `$0.0011/万字`；**M2b Real-SA v2**（16 条零 FLEURS 样本经真实 Apple `SpeechAnalyzer` 产生实错）：`gemini-3.7-flash` `93.8%` > `qwen3.8-max` `87.5%` > `qwen-plus` `81.3%` > `deepseek-v4-flash` `75.0%`（`717ms`），将 Phase 1 的 `+33.4pp` FLEURS 差距压至 `+6.3pp` | [`M2 实测报告`](docs/qa/experiments/bm-bench-m2-mt-pareto-20261216/REPORT.md) · [`M2b v2`](docs/qa/experiments/bm-bench-r2-subtitles-20261216/REPORT.md) · [`docs/model-recommendations.md`](docs/model-recommendations.md) |
| **`M3`** | ASR / VAD / LID 噪声梯实测 | `68` 条（`1,775s`，精确 RMS 核验 `Clean → 20/10/5 dB` `±0.00 dB`）× `8` 路现网/端侧引擎：`$0` Apple SA `218ms` P50（`38.8 MB` RSS、`>10m` `0` 断连）；`gpt-4o-mini-transcribe` 领跑 EN 抗噪（`2.41%` 持平至 `5 dB`），`qwen_asr` 领跑 ZH（`0.00% → 2.29%`），`qwencloud_asr` `650/756ms` P50/P90；抓出 `gemini_transcribe` 双线上缺陷（`0 → 11,374` 字已在 `BEL-402` 修复） | [`M3 报告`](docs/qa/experiments/bm-bench-m3-asr-20261216/REPORT.md) · [`BEL-402`](docs/qa/experiments/bel402-405-wave1-bugfixes-20261216/REPORT.md) |
| **`M4` + `AI-MOS`** | 全维度 TTS + 双独立跨厂商盲听 AI 音频 MOS | `24` 条 Track-S × `6` 路引擎 + **`44` 条音轨 / `36` 组正反序 A/B** 由 `google/gemini-3.7-flash` + `xiaomi/mimo-v2.6-pro` 双盲听评（`0/6` 厂商重叠，评委 `ρ=0.6819 / r=0.7878`，引擎排序与客观 RT-ASR **`ρ=1.0000`**，诚实标注 **`mosHumanReview=0`**）：DashScope 中国版 `qwen3-tts-flash` **`3.944`** > QwenCloud `3.790` > `$0` `macOS AVSpeech` **`3.594`**（A/B 胜率 `80.77%`、`412ms` TTFA）> `gpt-audio-mini` `3.500`（除幻觉 `3.821`）；抓出 QwenCloud 新加坡 `54.2% → 100.0%` HTTP 400（`BEL-406`）与 `gpt-audio-mini` 聊天乱答（`BEL-388`/`BEL-406`） | [`AI-MOS 报告`](docs/qa/experiments/bm-bench-m4-ai-mos-20261217/REPORT.md) · [`BEL-406`](docs/qa/experiments/bel406-tts-investigation-20261217/REPORT.md) |
| **`M5`** | 专用翻译 × 流式同传 / 端到端 S2S | `M5a`（`24` 条 CC0 × `6` 语对 × `8` 现网模型）：`deepseek-v4-flash`（`95.8%`、`362ms`、`4/4` 繁中纯净）、`qwen-mt-flash`（`335ms`、`$0.0019/万字`、`4/4` 繁中纯净），拒选 `doubao-seed-translation-250915`（繁中 `0/4`、韩语 `4200 → 420`）；`M5b`：端侧 SA 级联 `$0.024–$0.056/hr` 且 15 分钟 `100%` 存活，对比拒选的 `Gemini 4 Live`（`$1.51/hr`、`>10m` `0%`） | [`M5 报告`](docs/qa/experiments/bm-bench-m5-simul-20261217/REPORT.md) · [`models/README.md`](models/README.md) |
| **`R1`** | 对话 · 实时听译端到端（`Audio → TTS → EchoGate`） | 真机 iPhone 纯非诊 4 轮（`DIAG_SYMS=0`）：重复 `0.00%`、丢句首 `4.08% → 0.76%`、切坏 `5.26% → 0.00%`、降级 `10.53% → 1.33%`、`abbr2 1/4 → 4/4`；阶段归因（`qwen-plus`/`qwen3.7-plus` 噪声修复 `85.7%`/`84.2%`，`deepseek-v4-flash` `1,155ms` MT P50）、4 层回声门 `6/6`（`0/8` 漏入）、15 分钟耐久 `150/150` 行（`0` 残留定时器）、泰语无空格重叠修复 `0/2 → 2/2`（`BEL-409`） | [`R1 报告`](docs/qa/experiments/bm-bench-r1-listen-20261216/REPORT.md) · [`Wave 2 复测`](docs/qa/experiments/bm-bench-wave2-bugfix-rebench-20261217/REPORT.md) |
| **`R2`** | 实时字幕端到端（与 `R1` 严格分表） | 真实端侧 Apple SA + `MTUtteranceFinalizer`（`BEL-407`/`BEL-408`）：`15/8 dB` 强制斩断 **`100% → 0.0%`**，Clean/15/8 dB EN WER **`18.1/26.8/29.3% → 4.82/7.32/9.76%`**（追平 Batch 基线），端到端双盲评委通过率 **`10% → 85%`（`+75pp`）**，字幕栏空白闪烁 **`79/284 → 0/0`**，`15.26m` 耐久 `0` 丢句（`RTF 0.0237`、`59.6 MB` RSS） | [`R2 报告`](docs/qa/experiments/bm-bench-r2-subtitles-20261216/REPORT.md) · [`Wave 2 复测`](docs/qa/experiments/bm-bench-wave2-bugfix-rebench-20261217/REPORT.md) |
| **`L1`** | 外语学习、AI 句子解析、FSRS 与 50 MB 同步 | `6` 子模块（`humanAuditCount=0`）：对齐采集 **`95.31%`**（`0/64` 损坏，`BEL-403`）、`BAN-30` 逐字节一致；`144` 张实测 AI 解析卡（`100%` JSON、`0/36` Safari `und` 错边，独立 `notesProvider`/`notesModel` 推荐：`deepseek-v4-flash` `1,682ms` / `$0.164/千卡` / `75.0%` 严格、`qwen3.8-max` `87.5%`、`qwen3.8-flash` `$0.040/千卡`；归档 `18/18` 非逐字样本证实全为良性词形/搭配框架）；FSRS 摆脱 Ease-Hell **`16 → 2`** 连 `Good`、180 天峰值待复习 **`-86.3%` 至 `-97.0%`**（`BEL-404`）；驾驶播客 `100%` 缓存命中；**50 MB 配额纯进度同步经 TLA+ 穷举 `537,751` 个独立状态证毕**（6 条不变量 + `111,760` 混合双卡配额状态，`BEL-406`） | [`L1 报告`](docs/qa/experiments/bm-bench-l1-learn-20261216/REPORT.md) · [`BEL-403/404`](docs/qa/experiments/bel403-404-learn-fixes-20261216/REPORT.md) · [`formal/learn-sync/`](formal/learn-sync/LearnSync.tla) |
| **`D2`** | 文档阅读、7 引擎 OCR 与长文档术语一致性 | `20` 张冻结图 × `7` 路 OCR（`$0` Apple Vision `.accurate` `166ms`，`qwen3.5-ocr` EN WER `0.23%` / 实体 `0%` 错 / `$0.40/千页`，`gpt-5-mini` CJK `0.36%`）；`BEL-338` 术语 A/B **`+77.8pp`** Ofsted / **`+21.4pp`** 中文；修复 Chrome 中文标签 PDF **`61.5% → 100.0%`**、Apple Vision 双栏 EN WER **`74.9% → 2.25%`**、无标签双栏 PDF 中文序 **`16.7% → 100.0%`**、中国版 `qwen` 识图（`BEL-429`/`BEL-430`） | [`D2/Q1 报告`](docs/qa/experiments/bm-bench-d2-ocr-quick-20261217/REPORT.md) · [`Wave 3 复测`](docs/qa/experiments/bm-bench-wave3-bugfix-rebench-20261217/REPORT.md) |
| **`Q1`** | Mac 快速翻译与 iPhone 系统翻译扩展 | Mac 快译实网首字 P50 `296ms`、存复习库 `100%`；隔离剪贴板原子恢复 **`7/10 → 10/10`**（`16 MiB` 预算 + `17/18 MiB` 超限零清空守卫，`BEL-430`）；iPhone `ExtEngine.js` 长文自动分块至 `16,237` 字 **`0` 静默截断**（`3/4 → 4/4`，`BEL-429`） | [`D2/Q1 报告`](docs/qa/experiments/bm-bench-d2-ocr-quick-20261217/REPORT.md) · [`Wave 3 复测`](docs/qa/experiments/bm-bench-wave3-bugfix-rebench-20261217/REPORT.md) |
| **`W2`** | 网页质量、`UX-13/14` 与 5 路多源媒体字幕 | **45/45** 个真实无头 Chrome 布局回归夹具（`0` 条站点专属选择器）；深色自适应对比度 **`2.90:1 → 9.52:1` AAA**（`BEL-405`）；消除 `.katex-html` 泄露且 `UX-13/14` **`86.7% → 100.0%`**（`30/30`，技术专名泄露 `4/4 → 0/4`，`BEL-431`）；5 路媒体 60s 预翻 **`100%`** 稳态命中、`0` 静默丢句 | [`W2/UX2 报告`](docs/qa/experiments/bm-bench-w2-ux2-20261217/REPORT.md) · [`Wave 3 复测`](docs/qa/experiments/bm-bench-wave3-bugfix-rebench-20261217/REPORT.md) |
| **`UX2`** | App 交互响应 RT 与端侧原生成本 | Tier 0+1 共 `12/16` 格（`$0`）：Tier 0 1× **`74/74 全绿`（`0` 卡顿）**，Mac 设置打开 **`185ms → 34ms`（`5.4×`）**，`tts-probe` **`1,400×`**，Keychain **`1,270×`**（`main=0`）；Tier 2 实测 Mac `9` 阶段原生峰值 RSS（Apple SA `19.6 MB`、Piper `259–304 MB`、Kokoro `490 MB` / `RTF 0.74`）与 `1,800s` 耐力（`0` 定时泄漏；4 真机格与电量/温控诚实标注待补） | [`RT 报告`](docs/baselines/app-rt-before-after.md) · [`W2/UX2 报告`](docs/qa/experiments/bm-bench-w2-ux2-20261217/REPORT.md) |
| **`C1`** | 5 大工作流免费/默认档竞品对照（`C1.1–C1.5`） | 严格三轨隔离（`self-measured` / `verified-product-spec` / 隔离 `vendor-reported`，零编造竞品跑分）：`C1.1` 真 Chrome **`12/12`**（`BEL-431` 后 `10/10` DOM 全绿），`C1.2–C1.5` **`32/32`** 自测全通，每项工作流均附强制公开的「竞品强在哪」清单 | [`C1.1`](docs/qa/experiments/bm-bench-c1-web-20261216/REPORT.md) · [`C1.2/1.3`](docs/qa/experiments/bm-bench-c1-realtime-20261216/REPORT.md) · [`C1.4/1.5`](docs/qa/experiments/bm-bench-c1-docs-learn-20261217/REPORT.md) |

### 工程自证：基准实测当场抓出并修复的 11+ 处线上真 Bug（前后实测对照）

Mock `fetch()` 的单测全绿不代表线上没坑。把 `BM-Bench` 打向真实接口、真实 Chrome、真实端侧 Apple `SpeechAnalyzer` / Vision 与 TLA+ 模型检验器后，累计抓出 **11 项代表性工程修复（v1 + v2 合计 20+ 处真实生产缺陷）**，全部完成修复前后对照并锁入 CI：

- **QwenCloud 国际版新加坡 `istio-envoy` 幽灵 HTTP 400**（`BEL-406`，PR `#842`）：`54.2% → 100.0%`（`24/24` 合法 WAV，严格收敛同音色短退避重试）+ 封堵 `gpt-audio-mini` `0.70×` 短答逃逸。
- **Swift `MTUtteranceFinalizer` VAD 与自适应底噪门控**（`BEL-407`/`BEL-408`，PR `#836`）：`15/8 dB` 强斩断 `100% → 0.0%`，Clean/15/8 dB EN WER `18.1/26.8/29.3% → 4.82/7.32/9.76%`，端到端双评委通过率 `10% → 85%`（`+75pp`），字幕栏空白闪烁 `79/284 → 0/0`。
- **Chrome 中文标签 PDF 静默丢字 38.5% 与 iPhone 万字长文腰斩**（`BEL-429`，PR `#840`）：标签 PDF 字符保留 `61.5% → 100.0%`（`257/257`），iPhone `ExtEngine.js` 分块至 `16,237` 字 `3/4 → 4/4` 零截断。
- **Mac 快译剪贴板原子恢复与 Apple Vision 双栏 OCR**（`BEL-430`，PR `#840`）：隔离剪贴板 `7/10 → 10/10`（`16 MiB` 预算 + `17/18 MiB` 超限零清空守卫），Vision 双栏 EN WER `74.9% → 2.25%`（`-72.6pp`），无标签双栏 PDF 中文序 `16.7% → 100.0%`。
- **FSRS 摆脱 Ease-Hell 与 50 MB 配额纯进度同步 TLA+ 形式化证明**（`BEL-404` PR `#833`、`BEL-406` PR `#843`）：3 连忘恢复 `16 → 2` 连 `Good`，180 天峰值待复习降 `86.3%–97.0%`；`t:'p'` + 有界 `kind='reviews'` 通道通过 TLC 穷举 **`537,751` 个独立状态**（6 条不变量零反例），并上线独立 AI 句子解析模型推荐。
- **深色对比度、`.katex-html` 与 `UX-13/14`、直引号断句、`gemini_transcribe` 及 6 处 API/TTS 漂移**（`BEL-386`/`388`/`402`/`403`/`405`/`409`/`431`）：深色对比度 `2.90:1 → 9.52:1` AAA、`C1.1` `10/12 → 12/12`、`L1.1` 断句损坏 `4/64 → 0/64`、泰语重叠 `0/2 → 2/2`、`gemini-3.1-flash-lite` 费用 `-56%`、DashScope `qwen-mt-turbo`/`qwen-tts` 404 迁移。

完整前后实测对照表、提交指针与复现命令见 [`07-bm-bench-v2-12-tracks-11-prod-bugs.md`](docs/growth/bench-launch-kit/07-bm-bench-v2-12-tracks-11-prod-bugs.md)。

### 9 款现网翻译模型应用契约帕累托（`BM-Model M2`）与双盲 AI 音频 MOS（`M4`）

<p align="center">
  <img src="bench/results/charts/bm-bench-mt-pareto.svg" alt="BM-Model M2 9 款现网翻译模型质量×延迟×成本帕累托实测" width="840">
</p>

> **没有任何一款模型通吃 3 套真实应用提示词**（`36` 条开源冻结样本 × `N=3` = `972` 次真实调用，双盲评委已完成 **`40` 条盲审标定 `draft-derived-human-approved`：一致率 `90.0%`、联合 `entity-check.js` 缺陷召回率 `87.5%`**）：网页翻译 `deepseek-v4-flash` 与 `gpt-5-mini` 并列第一（`98.1%`），前者快 `3.8×`（`979ms`）、便宜 `8.7×`（`$0.0045/万字`），`qwen3.8-flash` 低至 `$0.0011/万字`（`96.3%`）；噪声 ASR 听译纠错 `google/gemini-3.7-flash` 在 FLEURS 集领先（`80.6%`），而在真实端侧 Apple SA 零 FLEURS 对照集（M2b v2）中领先幅度收敛至 `+6.3pp`（`93.8%` vs `qwen3.8-max` `87.5%`）。详见 [`bm-bench-m2-mt-pareto-20261216/REPORT.md`](docs/qa/experiments/bm-bench-m2-mt-pareto-20261216/REPORT.md) · [`bm-bench-r2-subtitles-20261216/REPORT.md`](docs/qa/experiments/bm-bench-r2-subtitles-20261216/REPORT.md)。

<p align="center">
  <img src="bench/results/charts/bm-model-m4-tts.svg" alt="BM-Model M4 v2 TTS 全维度评测与双盲 AI 音频 MOS" width="840">
</p>

> **双独立跨厂商盲听 AI 音频 MOS（`BEL-394`，`aiAudioMosReview = 44` 条音轨 / `36` 组配对，诚实披露 `mosHumanReview = 0`）**：两款与 6 路被测 TTS 引擎零厂商重叠的多模态音频模型（`google/gemini-3.7-flash` + `xiaomi/mimo-v2.6-pro`，实付 `$0.2306` BYOK）先对 `-16 LUFS` 波形做无参考文本纯盲听再核裁（评委 `ρ = 0.6819`，引擎排序与客观 RT-ASR **`ρ = 1.0000`**），抓出 5 处 `0% WER` 漏掉的真实听感缺陷（吞美元符号 `$`、实词误读、多音字与连字符误读）。注：冻结 Wave 1 图表展示修复前 QwenCloud 国际版 `13/24`，随后 `BEL-406` 已将其提升至 `24/24 (100.0%)`。详见 [`bm-bench-m4-ai-mos-20261217/REPORT.md`](docs/qa/experiments/bm-bench-m4-ai-mos-20261217/REPORT.md)。

### 我们实测后决定不采用的明星模型

<p align="center">
  <img src="bench/results/charts/bm-bench-rejected-vs-cascade.svg" alt="大肚猴翻译实测拒选旗舰与端侧模型头对头数据" width="840">
</p>

- **`Gemini 4 Live Translate`（`rejected`）** —— ACL `en→zh`（chrF2 `31.67` vs `34.04`）与 FLEURS `zh→en`（`47.05` vs `54.85`，句级 `17 vs 43`）双双落后于我方端侧级联；输出 `$21/1M`（`$1.51/hr`）且国区不可达（[档案](models/gemini-4-live-translate.md)）。
- **`Gemini Transcribe Live 1`（`rejected`）** —— 单会话撑不过 10 分钟音频（6 场会议须拆 16 段拼接），中文长音频报 WebSocket `1008`，AISHELL-4 漏词高于 `$0` 端侧识别（[档案](models/gemini-transcribe-1-live.md)）。
- **`Hy-MT2 1.8B`（`rejected`）** —— 80/80 同输入配对 + 16 源双语人工盲审偏 `qwen3.7-plus` **10:3**（平 2 / 不确定 1），同 SA 输入 GEMBA 落后 `65.19` vs `76.42`（[档案](models/hy-mt2-1.8b.md)）。
- **`Apple TranslationSession .lowLatency`（`rejected`）** —— Mac 与真机 iPhone 14 Pro 同集 `en→zh` COMET 落后 `qwen3.7-plus` `4.30` 分（`85.32` vs `89.62`），且无法承接 ASR 错词纠偏（[档案](models/apple-translation-lowlatency.md)）。
- **`豆包专用翻译 doubao-seed-translation-250915`（`rejected`，M5）** —— 繁中纯净度 `0/4`（混入 14 个简体字）、韩语数字 10× 丢零（`4200 → 420`）、法语臆译 `450 天` 且仅认私有 `/responses` 接口（[M5 报告](docs/qa/experiments/bm-bench-m5-simul-20261217/REPORT.md)）。
- **`Deepgram Nova-3`（`rejected`）** —— 不传 `language=zh` 时中文返回 `HTTP 200` 空串，开 `language=multi` 在中英混说里直接丢掉整段中文（[台账](docs/model-recommendations.md)）。

<details>
<summary><b>评测口径、思维链税全景图与完整审计归档</b></summary>

<p align="center">
  <img src="bench/results/charts/bm-bench-thinking-tax.svg" alt="16 家主流翻译 API 思维链隐形延迟实测" width="840">
</p>

- **诚实与口径原则**：每条数字均标明出处（`self-measured` / `verified-product-spec` / `third-party` / `vendor-reported`），绝不把多赛道混成一个分数（`compositeScore === null`），严禁消耗免费额度（`freeCreditSpendUsd === 0`）。实测证实真实 LLM 端点会接受 `seed=42` 返回 200 却静默无视（单次采样噪声底 `±3.4pp`，见 [`e2e-b2c-noise`](docs/qa/experiments/e2e-b2c-noise-20261118/REPORT.md)），因此正式对比须跑 `N≥3` 重复采样并配合零成本确定性 [`entity-check.js`](docs/qa/checks/entity-check.js)。
- **显式人审计数披露**：`m2HumanAuditCount = 40`（`draft-derived-human-approved`，一致率 `90.0%`、联合缺陷召回 `87.5%`）+ `16` 条 BEL-256 Hy-MT2 人工盲审 = 共 `56` 条；`aiAudioMosReview = 44` 条 / `36` 对为 AI 音频盲评（**`mosHumanReview = 0`**）；`learn humanAuditCount = 0`；`M2b` / `BM-Docs` / `R1` / `R2` / `W2` 均为 `semanticHumanReview = 0`。
- **真实生产失败样本账本（`Track-R: samples-0`）**：坚持本地优先与隐私边界，真实用户生产失败样本严格为 `0`，完整 12×11 源码清点与离线抽取夹具保留于 [`docs/baselines/README.md`](docs/baselines/README.md)；2026-11 历史业界水位快照原样留档于 [`docs/benchmark-waterlevel.md`](docs/benchmark-waterlevel.md)；完整实验归档索引在 [`docs/qa/experiments/README.md`](docs/qa/experiments/README.md)。
- **本机一键校验**：`npm run bench:status` · `npm run bench:validate` · `npm run bench:diff` · `npm run bench:site-data -- --check` · `npm run bench:export-png` · `bash formal/learn-sync/check.sh` · `node eval/baselines/check.js`。
- **提交社区模型实测 PR**：详见 [**`bench/CONTRIBUTING.md`**](bench/CONTRIBUTING.md) 与 [`.github/PULL_REQUEST_TEMPLATE/model-benchmark.md`](.github/PULL_REQUEST_TEMPLATE/model-benchmark.md)。

</details>

## 我们如何选模型

每个模块走同一条链路：**硬闸 → 实验 → 现网 → 拒选 → last verified**。硬闸先写死
（隐私、首字延迟、严重错误数、区域 flavor），过不了闸的候选不进默认——再快再便宜也不。
免费档在 1600 句 App 契约评测后仍用 Qwen plus，更快的 DeepSeek Flash 因严重错误被否决，
而不是静默换掉；原因都写在这条链路里。

公开账本（表格、数字，以及还没补上的缺口）：

- [仓库内公开评测与实验总索引](docs/evaluations.md)（候选与拒选台账见 [`models/README.md`](models/README.md)；真实端点参数实测见 [`docs/model-recommendations.md`](docs/model-recommendations.md)）
- [我们如何为听译、字幕与页译选模型](https://belliedmonkey.cc/technology/model-selection)
- [听译为何默认用端上 Apple SpeechAnalyzer](https://belliedmonkey.cc/technology/model-selection/listen-asr)
- [免费听译翻译为何坚持 Qwen plus](https://belliedmonkey.cc/technology/model-selection/subtitle-mt)
- [国际页译为何默认境外零配置免费通道](https://belliedmonkey.cc/technology/model-selection/page-mt)

中国版是独立 App、独立站点：
[belliedmonkey.com 上的同题页](https://belliedmonkey.com/technology/model-selection)。

## 已知限制

提前说清楚，因为让你自己撞上更糟。

- **iOS 的视频全屏没有字幕。** iOS 把全屏播放交给系统原生播放器，网页叠加层无法在它上面绘制。
  在 iPhone 和 iPad 上，字幕是**内嵌播放**功能。这是平台边界，不是待办事项。iPhone 上的出路是
  App 的**实时字幕**：它听外放的声音，把字幕放在浮在任意 App 之上的画中画小窗里。
- **扩展不会自己转写。** 如果视频或播客没有现成的时轴字幕，你会看到一句诚实的 `字幕不可用`，
  并回落到页面文本翻译 —— 而不是逐词硬猜。配了你自己的转写引擎后可以点按钮转写：文件模式处处可用；
  从页面实时采集只在 Chrome 和 Firefox 上可用，Safari 上仅限可直接读取的音频 —— Safari 给扩展的
  YouTube、Twitch、X 这类流媒体视频声音是静音。这类视频请用 App 的**实时字幕**（Mac 听系统声音，iPhone 听外放）。
  用你自己的密钥时，我们的服务器不接触音频。
- **x.com 的视频通常没有字幕轨。** X 上的字幕多数是**烧进视频画面**的，任何翻译工具都读不到。
  准备演示素材时抽查了四条视频：三条是烧进画面的字幕，一条完全没有字幕，只有一条长视频带真正的
  字幕轨。判断方法很简单 —— 播放器里有可用的 CC 按钮，我们就能翻。
- **繁体与简体中文无法区分。** 目标语言设为简体中文时，繁体中文段落会被跳过、什么都不显示
  （反之亦然）。浏览器的语言检测器把两者都报成 `zh`，要分开需要字符集分析，目前还没做。
  这是缺口，**不是设计意图**。
- **Spotify 的字幕抓取结构性脆弱。** Spotify 的 cue class 是哈希的，所以代码锚在跳转按钮
  加 `m:ss` 时间戳的结构上。它能用，也需要定期复验。仅支持单集页。
- **各浏览器刻意不完全一致。** 「已经是目标语言就不重复翻译」这个判断用的是浏览器自带的语言
  检测器，而 Safari 没有实现它。在 Safari 上请求照发。若为了统一而把所有浏览器压到 Safari
  的下限，就意味着永久为注定被丢弃的答案消耗你的配额 —— 所以这个不对称是刻意选择并写下来的。
- **句子解析要用对话模型，不能用思考（推理）型模型。** 解析向你配置的对话引擎要一小段 JSON
  正文；思考型模型会先输出推理段，常常把输出预算烧完、正文一个字没有 —— 出现这种情况时
  失败提示会写明原因，换成普通对话模型即可。

---

## 隐私

- **翻译路径上没有我们的服务器 —— 用自己的 key 时。** 请求从你的浏览器发往你选的引擎。
- **免费额度（可选）。** 登录并领取后，你可以用我们出的 0.2 美元额度翻译、朗读、转写。这条路上，你的文本会经过我们的服务器转发到模型提供方（OpenRouter），我们不保存、不记录内容，只记录每次花了多少；额度用完即停，不会自动收费。自带 key 的路径不变：文本仍从你的浏览器直接发往提供方，我们看不到。退出登录时额度在这台设备上停用；删除账号会一并删除额度记录。
- **设备内置转写与朗读（可选）。** 选「设备内置转写」时，麦克风的声音只在你的设备上识别，不发往任何服务器；识别出的文字连同前几句上下文一起发到**你自己配置的翻译引擎**做修正与翻译，我们的服务器不参与。选「设备内置朗读（离线模型）」时，语音在你的设备上合成；首次使用会从我们的文件服务器下载一次离线模型（只是模型文件，不含任何你的内容）。不保存录音，只留文字。
- **文档翻译（可选）。** 你上传的 PDF、Word、图片只保存在这台设备上，不同步（仅在你手动导出时在本地保存为 `.docx` 或 `.html` 文件）。翻译时，文档的文字**按你点开的页**发往你配置的翻译端点 —— 不是整份，也不是打开就发。图片与没有文字层的扫描页会以图片形式发往同一端点识别，只在你的引擎支持识别图片时。使用免费额度时，文字经我们的服务器转发到模型提供方（不保存、不记录内容）；**免费额度不识别图片** —— 图片和扫描页要用你自己的 API key，且从不经过我们。译文里被你读过的句子可以进学习语料（可关）；删除这份文档会一并删除它的卡。
- **实时字幕（可选，仅 App）。** 只在你点「开始」后，听这台设备正在播放的声音（Mac 为系统声音）。声音只在你的设备上识别，或只发送到你自己配置的转写端点；不录音、不保存，也从不经过我们的服务器。只有「字幕进复习」开着时，识别出的文字才会留在你的复习里。
- **快速翻译（可选，仅 Mac App）。** 只在你主动发起时工作：在 Mac 上按快捷键、用右键「服务」、输入、或框选屏幕。你交来的文字直接发给**你自己配置的翻译引擎**，不经过我们的服务器（用免费额度时经我们的中转发给服务商，我们不保存内容）。截图里的文字在你的 Mac 上识别，截图不保存、不离开设备 —— 除非没认出来、而你点了「用我的识图引擎再试」。我们不读取你没有交给我们的内容：不监听键盘，不常驻读取剪贴板；「增强取词」默认关闭，打开后也只在你按下快捷键的那一刻替你按一次 ⌘C，读到选中的文字后把剪贴板恢复原样；剪贴板里被标记为隐藏的内容（例如密码）不读取、不发送。只有「存入复习库」开着时，原文与译文才会留在你的复习里。
- **系统翻译（可选，仅 iPhone / iPad App）。** 只在你主动发起时工作：在任何 App 里选中文字、点系统菜单里的「翻译」。选中的那段文字直接发给**你自己配置的翻译引擎**，不经过我们的服务器（用免费额度时经我们的中转发给服务商，我们不保存内容）。我们不读取你没有交给我们的内容：只有你选中的那段文字会过来，而且只在你要它的那一刻。只有「存入复习库」开着时，原文与译文才会留在你的复习里。
- **API Key 从不离开你的设备。** 保存在 `chrome.storage.local`。
- **无广告追踪、无第三方统计 —— 账号可选，不注册也完整可用。** 只有在你自己的设备之间同步学习材料
  才需要一个免费账号；其它一切功能都不需要。
- **匿名用量事件，一个开关可关。** 扩展会发送用了哪些功能、在哪个浏览器、翻译成功还是失败 ——
  不含你读的网页、文字、地址、密钥或账号标识。自 1.22.3 起，App 还会记下第一次听译的步骤
  （麦克风权限、听译开始、听译失败、翻译开始），用来改进听译体验。这些事件不含音频、
  不含转写文本，扩展也不发这一组。事件带一个随机安装 id；我们另在自己库里存一张登录台账
  `bt_auth_ok`，登录时把账号与这个安装 id 记在一起，用于支持与滥用排查；免费额度的用量行
  也带同一个 id —— 所以匿名用量可与账号对上。它不用于广告或跨站追踪，也绝不卖给第三方。
  在设置里关掉即停止发送，并在同一次原子请求里删除这台设备发过的事件行，以及第一方登录
  台账 `bt_auth_ok` 里与这个安装 id 对应的行 —— 这个安装与账号的关联随之被忘掉。仍然保留
  的是免费额度的计费流水 `bt_grant_usage`：它含每次中继调用的 `user_id` / `install_id` /
  花费与时间，按 90 天保留，用于对账与滥用排查，到期由定时任务删除；关遥测不会删它。
  中国版发送同一套匿名用量事件到我们的境内服务器。详见
  [`docs/telemetry-design.md`](docs/telemetry-design.md)。
- **学习材料在你的设备上生成。** 打开学习功能后，扩展会把你真正读过的句子 —— 连同页面
  地址、标题和停留时长 —— 存在这台设备的本地存储里，按遗忘曲线再推给你。它默认关闭，
  **除非你开启同步**，否则一直只在本机，一键可全部清空。
- **朗读练习的录音只去你指定的地方。** 如果你配置了转写引擎并使用朗读题，录音只会发到
  你自己选定的那个端点 —— 别无他处 —— 转写返回后立即丢弃，绝不存储、绝不同步、绝不经过
  我们的任何服务器。不配置转写引擎，朗读题就不会出现。
- **App 里的「对话 · 实时听译」把麦克风的声音只发去你指定的地方。** 它只在你按下「开始听」
  之后、只把麦克风音频实时发送到你自己配置的转写端点；我们的服务器不接触音频；不保存任何
  录音，只保留文字，且只在「对话进复习」开着时保留。没有带实时接口的转写引擎，这个模式就不会出现。
  自 1.21.2 起，国际版的泰语听译走同一条路，用 Grok 语音转写；中国版剥离 Grok，不提供这一条。
- **为翻译发送出去的**只有待翻译的文本，别无其它 —— 不含 URL、不含页面标题、不含
  referrer、不含任何标识符。**如果你开启同步，同步发送的内容不同且更多：扩展保存的每一个
  句子、它来自的页面地址与标题、以及你复习它的时间 —— 以可读形式存储在我们的服务器上。**
  按来源删除学习材料是账号级的：删除会同步到你的所有设备。这也正是扩展向 Firefox 声明的
  `data_collection_permissions` 内容：`websiteContent`、`browsingActivity` 与
  `personallyIdentifyingInfo`（你的账号邮箱）。

完整政策：[belliedmonkey.cc/privacy.html](https://belliedmonkey.cc/privacy.html)

---

## 给开发者

### Safari iOS，以及为什么 service worker 什么都不做

在 Safari iOS 上，设备锁屏后 background service worker 会**永久失效**，此后 content script
里的 `chrome.runtime.sendMessage()` **静默失败** —— 不抛异常，不 reject。表现是：扩展好好的，
你把手机揣进兜里，再拿出来翻译就永远死了，直到强退 Safari。

所以这里把标准的 MV3 架构倒了过来：**所有服务商的 `fetch()` 都在 content script 里执行**
（[`extension/content/translation-api.js`](extension/content/translation-api.js)），
content script 直接从 `chrome.storage.local` 读设置，而不是去问 worker。
[`extension/background.js`](extension/background.js) 只有 549 行，负责默认值、角标、清缓存和
尽力而为的匿名遥测转发（BEL-277：页面 CSP 能拦住内容脚本的 `fetch`，所以 ingest 的 POST 由
worker 代发）—— 它从不在翻译的关键路径上。

### 字幕是怎么拿到的

绝不逐词翻译，也绝不抓取已渲染的字幕。整段字幕一次性取回，合并成句，提前于播放翻译。

难的是拿到字幕，而且各来源不同。YouTube 用一个只有它自己播放器能生成的 pot（proof-of-origin
token）守住 `/api/timedtext` —— 伪造的请求会返回 **HTTP 200 加一个空 body**，这是最糟的
失败模式。所以扩展让 YouTube 自己去取，然后从 **Resource Timing API** 里读出 YouTube 自己
那条请求的 URL，再拿这条 URL 重新 fetch。由于该缓冲区会被驱逐，有一个 28 行的
`document_start` 脚本专职在 URL 消失前把它记下来。x.com 反而简单 —— 它的字幕分段不受
token 限制；播客则用页内的 WebVTT/SRT 或 feed 里的 `<podcast:transcript>`。

### 构建与测试

```bash
npm test              # 纯逻辑测试套件，零依赖，Node ≥18
npm run test:layout   # 45 个排版 fixture，跑在真实无头 Chrome 上（Node ≥22）
```

任何改动 `extension/content/**` 或 `extension/styles/**` 的推送**必须**先跑
`npm run test:layout`。CI 跑单元测试和全部三种构建；它**刻意不跑**排版语料库和设备矩阵，
并且在 workflow 注释里写明了这一点 —— 绿徽章不该被读成覆盖了它没覆盖的东西。

### 规则写在哪

| 文档 | 它拥有什么 |
|---|---|
| [`docs/evaluations.md`](docs/evaluations.md) | 公开评测与实验总索引（含否决模型与负面结论）。由 `test/evaluations-index.test.js` 门禁守护。 |
| [`models/README.md`](models/README.md) | 候选模型台账（`spike` / `watch` / `candidate` / `adopted` / `parked` / `rejected`），由 `test/models-index.test.js` 守护。 |
| [`docs/model-recommendations.md`](docs/model-recommendations.md) | 自动生成的真实端点参数、延迟与可达性台账（来源 `build/perf-ledger.config.js` + `build/recommend.config.js`）。 |
| [`docs/qa/experiments/README.md`](docs/qa/experiments/README.md) | 全部 7 项可复现 QA / 端到端实验索引（含 36 条组件研究与 BEL-20 纯非诊效果门对照）。 |
| [`docs/qa/experiments/sa-sv-36-llm-judge-20261113/INDEX.md`](docs/qa/experiments/sa-sv-36-llm-judge-20261113/INDEX.md) | 已归档的 36 条组件记录。评委 partial，人审 0，不是产品排名。 |
| [`docs/baselines/README.md`](docs/baselines/README.md) | 分形态清点，以及离线检查 `eval/baselines/check.js`。端到端仍待测。不是质量通过。 |
| [`docs/baselines/protocol.md`](docs/baselines/protocol.md) | 抽取运行器，以及许可输入集 v1 与 v2。`officialRun` 与 `qualityPass` 仍是 false。翻译模式会被拒绝。 |
| [`docs/baselines/forms/documents.md`](docs/baselines/forms/documents.md) | 文档形态协议。仍待测。 |
| [`docs/domain-design.md`](docs/domain-design.md) | 领域模型：`source → Extractor → units → Engine → Renderer`、零站点选择器规则、provider 注册表。**改这里必须先过人工评审。** |
| [`docs/verification-spec.md`](docs/verification-spec.md) | 一切如何被验证。全矩阵规则、各平台的坑、诚实性规则。 |
| [`docs/interaction-spec.md`](docs/interaction-spec.md) | 面向用户的交互与排版约束。 |
| [`docs/regression-tests.md`](docs/regression-tests.md) | 人工设备检查清单。 |
| [`AGENTS.md`](AGENTS.md) | 人类与 AI agent 在这个仓库里的工作约定。 |

### 代码结构

```
extension/
├── manifest.json           Manifest V3 —— Chrome / Safari / Firefox 通用
├── background.js           只管状态，从不翻译（原因见上）
├── content/                39 个文件，值得知道的这些：
│   ├── translation-core.js 平台无关引擎：字幕状态机、60 秒预译窗口、
│   │                       句子合并、分页、i18n
│   ├── fail-surface.js     停机行：下一步与设置页锚点
│   ├── translation-api.js  所有服务商 fetch()，在 content script 中执行
│   ├── wire-format.js      地址解析的唯一一处
│   ├── request-shape.js    请求体组装的唯一一处
│   ├── dom-processor.js    DomSegmenter —— 只用标准 HTML 语义，零站点选择器
│   ├── content-webpage.js  网页双语渲染
│   ├── content-youtube.js  ├─ 字幕来源，每个一个适配器
│   ├── content-podcast.js  │
│   ├── content-twitter.js  │
│   ├── site-twitter.js     └─ x.com 页面噪音清理
│   ├── asr-source.js       页面没有字幕时的 AI 转写字幕
│   ├── learn-*.js          采集、排程、题型（6 个文件）
│   ├── *.gen.js            生成的注册表：providers、langs、stt、tts、palette
│   └── content-main.js     入口：读设置、路由
├── learn/                  24 个文件 —— 记忆层、同步、文档翻译、免费额度、
│                           遥测、朗读（见 docs/learning-design.md）
├── onboard/ · popup/ · options/   引导与设置界面
├── styles/ · fonts/ · icons/ · vendor/
└── _locales/               13 种语言
```

宿主 App 是并列的另一棵树：

```
app/                        iPhone · iPad · Mac：实时字幕、对话实时听译、
                            快速翻译、系统翻译、文档翻译、复习
```

---

## 常见问题

<details>
<summary><b>和沉浸式翻译有什么不同？</b></summary>

阅读模型是一样的 —— 原文段落、译文紧跟其下、视频双语字幕。差别在于：大肚猴翻译是 GPL-3.0 开源、没有订阅、不强制账号，而且用自己的密钥时，翻译请求从你的浏览器直达模型服务商，中间没有我们的服务器。反过来说，沉浸式翻译靠手写适配支持的站点多得多，还有不用填密钥的托管方案；这两样我们都没有 —— 分段器只靠 HTML 语义工作，大多数站点不需要逐站代码，但奇怪的版式仍可能翻不好。完整对比（含 Readlang、Trancy 与浏览器自带翻译）在 [belliedmonkey.cc/alternatives](https://belliedmonkey.cc/alternatives.html)。
</details>

<details>
<summary><b>真的免费吗？有什么代价？</b></summary>

扩展和 App 免费，没有广告、没有付费档、没有内购。唯一的花费是翻译本身：用自己的 AI 密钥时按服务商价格直接付给它（便宜的模型一页约 0.0004 美元）；免费 Google 通道不花钱，但是普通机器翻译。登录后可以领一份我们出的小额免费额度（约 0.2 美元）；这条路上你的文本会经过我们的中继转发给模型服务商，我们不保存。细节见 [belliedmonkey.cc/pricing](https://belliedmonkey.cc/pricing.html)。
</details>

<details>
<summary><b>哪些数据会离开我的设备？</b></summary>

用自己的密钥时，你要翻的文本从浏览器直达你选的服务商。除非你打开同步并登录，否则别的什么都不会离开；打开后，你保存的句子、来源网址和复习时间会存在你的账号下。没有广告、没有广告追踪；唯一收集的是匿名用量事件（用了哪些功能，从不含页面内容）。自 1.22.3 起，其中也包括 App 的第一次听译步骤，不含音频、不含说过的字。一个开关关掉。见[隐私](#隐私)。
</details>

<details>
<summary><b>能用哪些翻译引擎？</b></summary>

不填密钥的免费通道，或者你自己任何 AI 服务的密钥 —— 内置清单在 [`build/providers.config.js`](build/providers.config.js)，任何 OpenAI 兼容端点都能接，包括公司网关或你自建的模型。你填完整的接口地址，我们就请求那个地址。
</details>

<details>
<summary><b>为什么不直接用浏览器自带的翻译？</b></summary>

自带翻译会替换整页，原文就没了；这里两种语言同时留在原处。自带翻译也不做视频字幕，而且没法选引擎。
</details>

<details>
<summary><b>iPhone 上能用吗？</b></summary>

能 —— iPhone 与 iPad 上的 Safari 是首要目标，不是移植。锁屏后那边的 service worker 不可用，所以所有网络请求都在内容脚本里；见[Safari iOS，以及为什么 service worker 什么都不做](#safari-ios以及为什么-service-worker-什么都不做)。iOS 上的 Firefox 根本不能装扩展。
</details>

<details>
<summary><b>复习是怎么回事，能关掉吗？</b></summary>

打开学习后，你真正停下来读过的句子 —— 不是滑过去的 —— 会连同来源页一起保存，按遗忘曲线回来复习，读 / 听 / 写三种题型，带句子笔记和朗读。默认关闭；关掉之后翻译和原来一模一样。
</details>

---

## 去哪儿说话

**[Discord](https://belliedmonkey.cc/discord)** —— 聊天群，2026 年 9 月开的。只有三个频道，是故意的：`#general` 随便聊、`#help` 用不了了、`#announcements` 发版公告。App 和扩展里那个「讨论」按钮指的就是它。什么语言都行 —— 中文、英文、俄文；混着说本来就是这个产品自己的用例。

[GitHub Discussions](https://github.com/belliedmonkey/belliedmonkey-translator/discussions) 继续留着，放值得留下来的东西。聊天群搜不到、Google 也不收录；帖子可以。

- **坏了或看不懂？** [Q&A](https://github.com/belliedmonkey/belliedmonkey-translator/discussions/categories/q-a) —— 写上版本号和你用的是哪一面（iPhone 上的 Safari、Chrome、Mac App……）。
- **想要某个站点、引擎或功能？** [Ideas](https://github.com/belliedmonkey/belliedmonkey-translator/discussions/categories/ideas) —— 先给已有的点赞，再开新的。
- **用出了我们没想到的用法？** [Show and tell](https://github.com/belliedmonkey/belliedmonkey-translator/discussions/categories/show-and-tell)。

**中国版（大肚猴翻译）里那个按钮仍然指向 Discussions** —— Discord 在中国大陆打不开，给一个白屏比不给更糟。

## 参与贡献

Bug 报告和站点请求都有表单 —— 上面那些字段正是决定一个问题能不能被复现的字段。
如果你希望某个站点被支持好，
[提一个站点适配请求](https://github.com/belliedmonkey/belliedmonkey-translator/issues/new?template=site_adaptation.yml)，
路线图就是这么定的。

每一处改动都会记录在一个 issue 里，写清问题、修法**以及背后的推理** —— 这样留下的不只是
diff，还有当时的思考。见 [`AGENTS.md`](AGENTS.md)。

## 许可证

[GNU General Public License v3.0 或更高版本](LICENSE)。你可以自由使用、研究、修改、分发；
衍生作品同样以 GPL-3.0 开源。

Copyright © 2026 belliedmonkey and contributors.
