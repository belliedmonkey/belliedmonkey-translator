# Changelog

> **生成的文件，不要手改。** 来源是 `store-assets/release-notes-*.md`（App Store「新功能」栏的唯一真源）；
> 改内容请改那里，然后跑 `node scripts/gen-changelog.js`。日期是该版发布说明首次进仓库的那天。

## 1.26.1

- Fixed an issue where upgrading over an older installation could cause Safari webpage translation to report an invalid key despite remaining cloud allowance; legacy configuration is now cleaned automatically on upgrade.
- Improved reliability of cloud translation recovery and subscription status sync.

<details><summary>中文</summary>

- 修复老版本覆盖升级后 Safari 网页翻译偶发提示「密钥无效」的问题：升级后自动清理历史残留配置并自动衔接当前账号的云端翻译额度。
- 提升实时听译与订阅续期状态同步的稳定性。

</details>

## 1.26.0 — 2026-12-24

- Ready out of the box: sign in to start translating webpages, bilingual video subtitles, documents, and live speech right away—no complex manual setup required.
- Introducing BelliedMonkey Pro: subscribe yearly or monthly via the App Store to share cloud translation across iPhone, iPad, and Mac. Pure on-device offline speech, offline reading, and review stay available anytime.
- Clearer everyday usage display: your plan card now shows simple remaining capacity estimates—webpages, hours of bilingual video, and live listening time—with one-tap Manage and Restore controls.
- Cleaner on-device speech engine & reliability polish: streamlined native voice dependencies for leaner builds and hardened subscription verification so entitlements activate promptly and never drop. Live interpretation continues to be refined.

<details><summary>中文</summary>

- 开箱即用全面升级：登录后即可直接使用双语网页翻译、视频字幕、文档翻译与实时听译，移除复杂的手动配置项，设置页更简洁专注。
- 推出「大肚猴畅享版」订阅：支持按年或按月通过 App Store 订阅，iPhone、iPad 与 Mac 共享畅享体验；纯本机离线听译、离线朗读与复习始终免费可用。
- 直观的体验进度条：用量卡片不再展示晦涩参数，改为清晰呈现剩余百分比及估算可翻网页篇数、双语视频与听译时长，随时可一键管理或恢复订阅。
- 端侧语音组件精简与稳定性提升：重构端侧语音引擎依赖以减小包体并提升兼容性，优化订阅入账防掉单与即时生效体验；听译仍在持续打磨。

</details>

## 1.25.0 — 2026-12-22

- ```
- Pure self-hosted on-device speech stack: removed Apple SpeechAnalyzer and the 5-language cap, switching to hardware-tiered offline ASR (SenseVoice v5.1, 12-language Whisper-small v3.1, and high-RAM tiers down to iOS 16.4 / macOS 13.3), plus on-device GTCRN noise suppression, 12+1-language punctuation restoration, and opt-in local self-voice suppression (voiceprint stays strictly on device). Live interpretation continues to be refined.
- Layered offline voices: uses Apple native voices by default with a one-tap voice quality upgrade card; adds lightweight Kokoro K4b (

<details><summary>中文</summary>

- 自托管端侧语音栈全面换代：移除 Apple SpeechAnalyzer 与 5 语名额限制，全面切换为按硬件分档的自托管离线识别（SenseVoice v5.1、Whisper-small 12 语 v3.1 及高内存旗舰档，支持 iOS 16.4 / macOS 13.3 及以上），新增端侧 GTCRN 降噪、12+1 语智能标点恢复，以及可选的端侧「过滤自声」说话人分离（声纹纯本地存放、不上传）；听译仍在持续打磨。
- 离线朗读分层升级：默认使用苹果系统原生音色并提供一键音质升级卡片，推出低内存 Kokoro K4b 中英离线神经语音、德/法/西/意/葡/俄 6 门欧语离线 Piper 语音包，以及 Apple 芯片 Mac（16 GB 内存、macOS 14+）可选隔离式 Qwen3-TTS 0.6B 旗舰插件。
- 端侧文档版面分析与 M-01 语块学习：上线端侧版面引擎，改善多栏 PDF、表格与页眉页脚的原文译文对齐；复习页新增语块双视图、0.8 倍慢速跟读、单句循环、播客来源及纯本地微输出练习。
- 引导与可靠性修复：重构 Safari 扩展双路径权限卡片并加固验证流程，补齐旧版升级自带密钥漂移自愈与前置诊断，改为非阻塞首页内联提示，并加固遥测队列串行去重。

</details>

## 1.24.0 — 2026-12-19

- ```
- Full on-device speech stack upgrade (Conversation and Live captions require iOS 26 / macOS 26): upgraded 12-language noise-robust language ID, low-volume speaker ASR plus 8-language on-device Whisper coverage, Silero VAD v5, and 12-language semantic end-of-turn detection to hold through mid-sentence pauses and finalize faster. Live interpretation continues to be refined.
- On-device neural TTS upgrade: added a 7.5 MB commercial-clean 24 kHz offline Thai voice (Paradee) and upgraded direct ONNX Kokoro Chinese/English synthesis for cleaner openings, smooth

<details><summary>中文</summary>

- 端侧离线语音栈全面升级（对话 · 实时听译与实时字幕需要 iOS 26 / macOS 26）：升级 12 语抗噪语种识别、低音量外放语音识别与 8 语端侧识别补齐、新一代抗噪语音检测（Silero VAD v5）与 12 语语义轮次检测（减少句中思考停顿被误切并加快收口）；听译仍在持续改进。
- 离线朗读升级：上线商用合规 24 kHz 离线泰语语音包（7.5 MB），升级中英离线朗读直推路径，修复开头塌缩、中英混读截断及年份、货币、百分比、时刻（含 a.m./p.m.）与科学计数法发音。
- 文档阅读纯本地双语导出：支持本机生成并导出双语对照或纯译文 Word（.docx）与独立网页（.html），文件不离开设备；并打磨文档排版与窄屏抽屉细节。
- App 与 Safari 扩展联动及国际版体验：支持 App 与 Safari 扩展一键同步引擎与密钥配置；国际版免费额度解锁确认后视觉识图/截图翻译（经中继转发、不保存内容）；修复非中文系统默认目标语与语言包选择、OpenRouter 推理开关在扩展/划词中的持久化、离线包下载中继分流与 24 小时重试解封，以及学习同步 50 MB 上限时保持复习进度同步。

</details>

## 1.23.6 — 2026-12-14

- App navigation & modal polish: Home, Listen, Live captions, Docs, Review, and Settings stay strictly exclusive (opening Settings from the exhausted-credit prompt in Listen no longer stacks underneath); fixed dark-mode canvas cutoff, modal accessibility/PiP layering, and novelty TTS voice filtering.
- Conversation & Live captions (requires iOS 26 / macOS 26): added native mic-mute echo suppression and push-to-talk side isolation, Live captions duplicate/revision dedup and same-language pass-through, macOS floating bar width stability, iPhone background PiP language detection reliability, natural English free-credit voice (Jennifer), and utterance collapse guards. Live interpretation is still being refined; this release does not claim it is finished.
- Extension & Document reader: improved webpage paragraph segmentation and single-owner retry, desktop YouTube split control pill and fullscreen bilingual overlay, structured Markdown formatting in Document reader (headings, quotes, horizontal-scroll code blocks), and wide-table expansion (4+ columns).
- Free credit & Engine parameters (folded from 1.23.5): first free-credit receipt & one-time companion (mic never starts automatically); exhausted-credit card with “View credit” and “Enter your own key”; OpenRouter translation reasoning switch (off/lowest by default), max output tokens (default 2000, 16–32000), and custom translation prompt.

<details><summary>中文</summary>

- App 页面切换与交互修复：首页、听译、实时字幕、文档、复习与设置严格互斥（从听译页额度用尽提示进入设置不再叠在下方，关闭后干净返回）；修复深色背景截断、弹窗无障碍与画中画层级、系统朗读音色过滤。
- 听译与实时字幕（需要 iOS 26 / macOS 26）：新增原生静麦回声抑制与 PTT 换边隔离、实时字幕修订去重与同语种直出、macOS 悬浮条锁宽、iPhone 后台画中画语种识别稳定性、免费额度英文自然音色（Jennifer）与半句防塌陷保护；听译仍在持续改进，这一版不声称已经完成。
- 浏览器扩展与文档阅读：优化网页分段与单重试体验、桌面 YouTube 胶囊拆分与全屏双语叠层，以及文档阅读 Markdown 块级排版（标题、引用与代码块零溢出）与 4 列以上宽表展开。
- 免费额度与高级参数（含 1.23.5 合并内容）：首次静默领额提供「开始第一次听译 / 实时字幕」回执与一次性陪跑（不自动开麦）；用尽停机卡提供「去看额度」与「填自己的 Key」；引擎高级参数支持 OpenRouter 推理开关（默认关闭或最低档）、最大输出 Token（默认 2000，16–32000）与自定义翻译提示词。

</details>

## 1.23.5 — 2026-12-13

- Free-credit receipt & one-time companion: after the app silently claims your free credit for the first time, it shows a receipt with “Start first Listen” and “Start first Live captions” (Listen and Live captions require iOS 26 / macOS 26). Picking one starts a one-time companion that ends after your first successful translation; the microphone is never turned on automatically.
- OpenRouter reasoning for translation: in Engine › Advanced parameters, “Use reasoning when translating” is off by default — models that allow turning reasoning off have it turned off, and models that require reasoning use the lowest effort. You can turn it back on anytime.
- Max translation output tokens: set your own output limit (default 2000; enter 16–32000 or pick 2048 / 4096 / 8192).
- Custom translation prompt: add your own instructions (e.g. keep names and proper nouns unchanged, or set a reading style); blank by default.
- Free credit used up: the stop card provides “View credit” (opens the free-credit card) and “Enter your own key”.
- Document reader wide tables: pages with tables of 4+ columns now expand with the window width while ordinary text pages keep the 680px reading column.
- Live interpretation is still being refined; this release does not claim it is finished.

<details><summary>中文</summary>

- 免费额度回执与首次陪跑：App 第一次静默领取免费额度成功后，会出示一张回执，提供「开始第一次听译」与「开始第一次实时字幕」入口（实时听译与实时字幕需要 iOS 26 / macOS 26）；选一个进入一次性陪跑，首次翻译成功后结束。回执不会自动开麦，开麦前仍会照常确认设备和麦克风。
- OpenRouter 翻译推理开关：引擎「高级参数」中「翻译时使用推理」对 OpenRouter 默认关闭——可关闭的模型直接关闭，必须推理的模型降至最低档，需要时可手动打开。
- 翻译最大输出 Token：支持自定义最大输出上限（默认 2000，可填 16–32000，或选 2048 / 4096 / 8192）。
- 自定义翻译提示词：可填写附加指令（如保持人名、专名不译或指定文风），默认留空。
- 免费额度用完停机卡：保留「去看额度」主按钮（打开免费额度卡）与「填自己的 Key」次按钮。
- 文档阅读宽表优化：含 4 列及以上宽表的阅读页跟随窗口宽度展开，普通正文页保持 680px。
- 听译仍在持续改进，这一版不声称已经完成。

</details>

## 1.19.0 — 2026-09-30

- App (iPhone / iPad / Mac) · New: First launch is now three steps — sign in, download the two speech packs to this device, then onboarding. Those packs used to download the first time you needed them, which meant a failure landed exactly when you had started using the app; now it happens at the door, with progress and a retry.
- App (iPhone / iPad / Mac) · Changed: The app now requires signing in before it can be used — the engine arrives with your account and the two speech packs have to live on this device, so signing in is what "set up" means. The browser extension is unaffected: it still works signed-out with your own key.
- App (iPhone / iPad / Mac) · New: The system translation sheet now has three text sizes — Small, Standard, Large — on top of your system text size. Pick it in Settings › System translation; it takes effect the next time the sheet opens.
- App (iPhone / iPad / Mac) · Fixed: After quitting and reopening, the home screen could show "not signed in" while Settings still showed you signed in. Both now read the same state, and a momentary storage hiccup is no longer treated as a sign-out.
- App (iPhone / iPad / Mac) · Fixed: If the device still had an old (expired or mistyped) API key, signing in could skip claiming the free credit entirely — and the claim toast could still say "ready" while translation kept using that old key. Claiming now always happens, your own key is never touched, and the message says what actually happened.
- App (iPhone / iPad / Mac) · Improved: The greyed-out Live Subtitles entry no longer mentions macOS 14.4 — that requirement was replaced by the on-device recognizer's iOS / macOS 26 floor.
- App and browser extension · New: The interface now uses the two type families from our design system — Figtree for body text and Caprasimo for headings. Latin script only; CJK keeps the system font, so Chinese looks exactly as before.
- App and browser extension · Accessibility: Tabbing through the UI now shows a focus ring on every surface — before this only the settings page had one, so the popup, the review page and the app gave no clue where you were.
- Extension · Improved: The in-page subtitle line and its control menu now follow the shape language the rest of the product uses — radii collapsed onto the same three steps, and the menu's checkmark is no longer a green that belongs to nobody.

<details><summary>中文</summary>

- App（iPhone / iPad / Mac）· 新：首次打开改成三步 —— 先登录，再把两个语音包下到本机，最后才是引导。以前这两样是「第一次用到才下」，失败正好发生在你已经开始用的那一刻；现在它在门口一次说清，可重试、有进度。
- App（iPhone / iPad / Mac）· 变化：App 现在要先登录才给用 —— 引擎随登录到账、两个语音包要下到本机，登录是「配好了」的前提。浏览器扩展不受影响：仍然免登录、自带 key 可用。
- App（iPhone / iPad / Mac）· 新：系统翻译弹层的字号可以调了 —— 小 / 标准 / 大三档，叠在你系统的文字大小之上。在「设置 › 系统翻译」里选，选完下次弹出生效。
- App（iPhone / iPad / Mac）· 修复：退出重开后，首页有时会显示「未登录」，而同一次运行里设置页还是已登录 —— 两处现在读同一个状态；存储的一次瞬时读失败也不再被当成「已退出登录」。
- App（iPhone / iPad / Mac）· 修复：设备上留着一把旧 key（失效的、或写错的）时，登录可能整个跳过领取免费额度，而「领取」还会回你一句「已配好」—— 翻译其实仍在用那把旧 key。现在领取一定会发生、你自己填的 key 一个字都不会被动、回执说的是实际发生的事。
- App（iPhone / iPad / Mac）· 改进：实时字幕入口灰掉时那句过时的「需要 macOS 14.4 或更新」删了 —— 那条要求早已被设备内置识别器的 iOS / macOS 26 下限取代，现在只说真的那一句。
- App 与浏览器扩展 · 新：界面字体换成了设计稿的那两个字族 —— 拉丁字母用 Figtree（正文）与 Caprasimo（标题）；中文仍是系统字，所以中文的观感一点没变。
- App 与浏览器扩展 · 无障碍：用键盘 Tab 走一遍时，焦点环现在每个面都有 —— 此前只有设置页一处，弹窗、复习页与 App 里都看不出自己在哪。
- 扩展 · 改进：网页里的字幕条与字幕控制菜单并进全站形态语言 —— 圆角统一到三档（小元件 / 面板 / 胶囊），控制菜单里那个勾选号原先是一种不属于本站配色的绿，现在是品牌绿。

</details>

## 1.18.0 — 2026-09-30

- Browser extension · Fixed: When a YouTube transcript can't be fetched, the extension no longer retries the same request over and over — repeated requests are exactly what triggers YouTube's transcript blocking, which takes down even the native captions that still worked. At most 3 requests per video now, with a clear "subtitles unavailable" instead of a broken pipeline.
- App & browser extension · Fixed: When the network keeps timing out, translation stops by itself after 5 consecutive timeouts instead of retrying forever — tap "Retry" to resume. No more endless spinning.
- App (iPhone / iPad / Mac) · New: The first screen asks what you came for — "read web pages", "listen", or "both" — and picks the path to match; if you only want listening, it no longer pushes you toward the extension.
- App (iPhone / iPad) · Fixed: The "open the extension in Safari" banner no longer keeps coming back — one tap counts as asked; and an extension you already set up is no longer treated as missing just because it hasn't captured sentences yet.
- App & browser extension · Improved: Review opens without signing in; finishing a session ends more clearly (one graded card completes it); the hardly-used "check page" link is gone.
- App & browser extension · Internal: The entire UI layer now runs on React — same behavior, same look — so future interface work moves faster.

<details><summary>中文</summary>

- 浏览器扩展 · 修复：YouTube 字幕拿不到时不再反复重试 —— 反复请求恰好会触发 YouTube 对字幕的封锁，连原生字幕都会跟着失效；现在每个视频至多请求 3 次，拿不到就明确显示「字幕不可用」，不再拖垮你本来能用的字幕。
- App 与浏览器扩展 · 修复：网络一直超时时，连续 5 次超时就自动停下来（不再无限重试），点一下「重试」即恢复 —— 不再白白转圈。
- App（iPhone / iPad / Mac）· 新：第一屏先问你要什么 —— 「读网页」「听」或「都要」，按你的选择走不同的路；只想听的人不再被引导去装扩展。
- App（iPhone / iPad）· 修复：「在 Safari 里打开扩展」的横幅不再反复出现 —— 点过一次就算问过了；也不再因为还没抓到句子，就把你已经装好的扩展当成没打开。
- App 与浏览器扩展 · 改进：没有登录也能进复习页；复习收尾更明确（评过一张就算完成）；去掉了几乎没人用的「检测页」入口。
- App 与浏览器扩展 · 内部：界面层整体迁移到了 React —— 行为与外观不变，为的是后面把界面改得更快更稳。

</details>

## 1.17.0 — 2026-09-30

- App & browser extension · Improved: The line under translations no longer asks for a store rating. It now reads "Review the sentences you read today →" and takes you straight back to review — and it only appears after you have really used it a few days running, at most once a day.
- App (iPhone / iPad / Mac) · Improved: Rating requests now happen at moments you actually got something — a review group finished, a live-translation or live-subtitle session that captured sentences, quick translations that came in handy, new sentences in the system-translation inbox — asked by the system's own prompt, never a custom popup.

<details><summary>中文</summary>

- App 与浏览器扩展 · 改进：译文末尾那行不再请你评分，改成了「今天读过的句子，去 App 里复习 →」—— 一键回到 App 的复习。而且只在你真的连用了几天之后才出现，每天至多一次。
- App（iPhone / iPad / Mac）· 改进：评分请求挪到真正的收获时刻 —— 一组复习做完、听译或实时字幕结束有句子、Mac 快速翻译用顺手之后、系统翻译收件箱有新句子，由系统自带的评分弹窗来问，我们不再自己画一个。

</details>

## 1.16.1 — 2026-10-12

- App (iPhone / iPad / Mac) · Fixed: After you set the interface language, the home screen — product name, sign-in card, section headings — stayed in the old language. It now follows your choice from launch, and changing it takes effect right away.
- App (Mac) · Fixed: The Quick Translate panel follows the interface language too. It used to show Chinese no matter what you picked.
- App (iPhone / iPad / Mac) · Improved: “Set this up later” on the onboarding screen is a text link again rather than something that looks like a primary button; the review streak moved to a new storage key and your existing days are merged in, so no day is lost.

<details><summary>中文</summary>

- App（iPhone / iPad / Mac）· 修复：把「界面语言」设成别的语言之后，首页那一块 —— 产品名、登录卡、分节标题 —— 还留在原来的语言。现在一启动就跟随你的选择，改语言也当场生效，不用重开。
- App（Mac）· 修复：快速翻译的面板也跟随「界面语言」了。它此前无论你选什么，显示的都是中文。
- App（iPhone / iPad / Mac）· 改进：引导页的「以后再设置」回到文字链的样子，不再像一个主按钮；复习的「连着来了几天」换了存储位置，已有的记录自动并进来，一天都不会丢。

</details>

## 1.16.0 — 2026-09-24

- App (iPhone / iPad / Mac) & browser extension · New: Review now counts showing up — five cards make a group, finishing one is a real stopping point, and days with nothing due still count. You can see how many days in a row you have come back.
- App (iPhone / iPad / Mac) · Improved: The first screen says one thing — you pick the model that translates. If you only want web page translation, there is a direct path right there.
- App (iPhone / iPad / Mac) · Improved: “Sentence notes” in Settings is now “Translation & sentence notes” — it is the engine every translation in the app uses, and the wording finally says so.
- App & browser extension · New: One-key setup has a “Custom” option — your own OpenAI-compatible endpoint can be set up from that card too.
- App (Mac) · Fixed: When live subtitles hear nothing, they now tell apart “really no sound” from “cannot get system audio (the permission may be off)”, with a way to open System Settings — and you no longer wait 30 seconds to find out.

<details><summary>中文</summary>

- App（iPhone / iPad / Mac）与浏览器扩展 · 新：复习有了「今天来过就算数」—— 每 5 张一组，做完就是一个小终点；没有到期卡的日子也算来过，页面上看得到你连着来了几天。
- App（iPhone / iPad / Mac）· 改进：第一屏只说一件事 —— 翻译用哪个模型，你说了算。只想要网页翻译的，第一屏就有一条直达的路。
- App（iPhone / iPad / Mac）· 改进：设置里的「句子解析」改名为「翻译与句子解析」—— 它就是 App 里所有翻译用的那个引擎，文案现在这么说了。
- App 与浏览器扩展 · 新：一键配置多了「自定义」—— 有自己的 OpenAI 兼容接口地址，也能在这张卡上一次配好。
- App（Mac）· 修复：实时字幕听不到声音时，会分清「真的没有声音」和「拿不到系统声音（可能没开权限）」，并给一条去系统设置的路 —— 也不用再等 30 秒才知道。

</details>

## 1.15.0 — 2026-09-22

- App (iPhone / iPad / Mac) · New: A shorter first-run guide — sign-in moves up to the second screen, signing in sets up free credit automatically, then you translate and hear a sentence right there; turning on the browser extension comes last.
- App (iPhone / iPad / Mac) · New: “Set this up later” now means later, not never — next time, a “Finish setting up” card on the home screen picks up where you left off.
- App (iPhone / iPad / Mac) · New: Tapped “I've turned it on” but the extension isn’t actually on? Bring the home-screen tip back from Settings › Features › Safari extension.
- App & browser extension · Improved: An endpoint with only a host name, or a missing key for a built-in provider, is pointed out as soon as you leave the field or tap Test — instead of sending a request and showing a cryptic error.
- Browser extension · Improved: First-run setup is down from 4 screens to 3 — the separate “Capture” screen is gone (capture is on by default).

<details><summary>中文</summary>

- App（iPhone / iPad / Mac）· 新：第一次打开的引导更短了 —— 登录提到第 2 屏，登录后自动领一份免费额度，接着当场翻一句、听一句，最后才去打开浏览器扩展。
- App（iPhone / iPad / Mac）· 新：「以后再设置」只关这一次 —— 下次打开，首页有一张「继续设置」卡，从上次停下的地方接着来。
- App（iPhone / iPad / Mac）· 新：点过「我已打开」但扩展其实还没开？到「设置 › 功能 › Safari 扩展」把首页那张提示找回来。
- App 与浏览器扩展 · 改进：接口地址只填了主机名、或官方平台没填 Key，离开输入框或点「测试」时就直接指出，不再先发请求再报一个看不懂的错。
- 浏览器扩展 · 改进：首次设置从 4 屏精简到 3 屏 —— 去掉单独的「采集」那一屏（采集默认就是开着的）。

</details>

## 1.14.0 — 2026-09-21

- iPhone / iPad · New: System translation — select text in any app, tap “Translate,” and it goes to the engine you configured, never through our servers. First choose BelliedMonkey in Settings › Apps › Translate › Default Translate App. Requires iOS 18.4 or later.
- iPhone / iPad · New: A card on the home screen walks you through making BelliedMonkey your default translate app.
- App (iPhone / iPad / Mac) · New: After you set up an engine, it is tested right there and the result is shown — it only says “Ready” once the test passes, and names the item that failed if one does. Previously setup gave no receipt at all, and claiming free credit said “configured” without running a single check.
- App (iPhone / iPad / Mac) · Fixed: Conversation · Live interpreting no longer goes silent after switching between headphones and speaker (requires iOS 26 / macOS 26).
- Browser extension · New: Discord community link — “Discuss” in Settings now opens our Discord.

<details><summary>中文</summary>

- iPhone / iPad · 新：系统翻译 —— 在任何 App 里选中文字点「翻译」，就用你自己配的引擎翻，不经过我们的服务器。先到「设置 › App › 翻译 › 默认翻译App」里选大肚猴翻译。需要 iOS 18.4 及以上。
- iPhone / iPad · 新：首页多一张卡，引导把大肚猴翻译设成系统默认的翻译 App。
- App（iPhone / iPad / Mac）· 新：配好引擎之后当场测一遍并把结果摆出来 —— 通了才说「可以用了」，没通会指出是哪一项、错在哪。以前配完没有任何回执，领完免费额度更是一次自检都不跑就说「已配好」。
- App（iPhone / iPad / Mac）· 修复：「对话 · 实时听译」中途切换耳机或扬声器之后不再收不到声音（需要 iOS 26 / macOS 26）。
- 浏览器扩展 · 新：Discord 社区入口 —— 设置里的「讨论」现在指向我们的 Discord。

</details>

## 1.13.1 — 2026-09-19

- Fixed: turning on subtitle translation before a YouTube video starts playing no longer gets stuck on “Subtitles unavailable”; subtitles appear normally once playback begins.

<details><summary>中文</summary>

- 修复：YouTube 视频还没开始播放时就打开字幕翻译，不再锁在「字幕不可用」；开始播放后字幕正常出现。

</details>

## 1.13.0 — 2026-09-19

- New: Quick Translate (Mac) — select text in any app and press ⌃⌥T, use the right-click Services menu, or type; for text you can’t select, drag a box on screen (⌃⌥S). The translation appears in a small panel by the pointer without taking focus. On-screen text is recognised on your Mac and the screenshot is not saved. Shortcuts are configurable; it lives in the menu bar and can be turned off.
- New: “Translate into” setting — choose the target language in the app; document translation and other features use it. It follows the interface language by default.
- Fixed: YouTube pre-roll ads no longer use up the subtitle attempts, so subtitles appear normally once the ad ends.

<details><summary>中文</summary>

- 新：快速翻译（Mac）—— 在任何 App 里选中文字按 ⌃⌥T，或用右键「服务」、直接输入；选不了、复制不了的字就在屏幕上框一块（截图翻译，⌃⌥S）。译文出现在鼠标旁的小面板里，不抢焦点；屏幕上的字在本机识别，截图不保存。快捷键可改，常驻菜单栏、可以关。
- 新：「译成」设置 —— 在 App 里选目标语言，文档翻译等功能都用它；默认跟随界面语言。
- 修复：YouTube 片头广告期间不再把取字幕的次数耗光，广告播完后字幕正常出现。

</details>

## 1.12.1 — 2026-09-18

- On-device speech: the offline model's download address is now served by our server, with a backup address used automatically when the default is unreachable.
- Conversation · live interpreter: the first words of English sentences are no longer dropped; starting again right after ending no longer occasionally stalls.
- Wording: hints now point to the renamed “Read-aloud” settings section; when the browser has no voices at all, it says so plainly.

<details><summary>中文</summary>

- 设备内置朗读：离线模型的下载地址改由服务器分发，默认地址不可用时自动换备用地址，下载更稳。
- 对话 · 实时听译：英文句子开头的词不再丢失；结束后立刻再开始，不再偶发没有反应。
- 文案修正：提示里指向的设置节名改为「朗读」；浏览器没有任何语音时明确说明「这个浏览器不提供内置语音」。

</details>

## 1.12.0 — 2026-09-17

- Settings reorganized into four sections by purpose: Engines & keys · Features · Account & data · About. Each feature now shows which engines it depends on and whether they are set up, with a one-tap jump to fix it.
- Conversation · live interpreter and Live Subtitles now always use on-device recognition, so audio never leaves your device. These two need iOS 26 / macOS 26.
- The offline voice model for on-device speech has a visible download button with progress; conversation languages list only what this device supports and show whether the recognition language pack is installed.
- Fix: Settings can be opened without signing in.

<details><summary>中文</summary>

- 设置页重新整理：按用途分成「引擎与密钥 · 功能 · 账号与数据 · 关于」四节；每个功能块第一行写清它依赖哪些引擎、配好了没有，一键跳到对应设置。
- 对话 · 实时听译与实时字幕固定使用设备内置识别，声音只在你的设备上识别；这两项需要 iOS 26 / macOS 26。
- 设备内置朗读的离线模型有了看得见的下载入口和进度；对话语言只列这台设备支持的，并显示识别语言包是否就位。
- 修复：未登录时也能打开设置页。

</details>

## 1.11.0 — 2026-09-15

- Live Subtitles: bilingual subtitles for whatever your device is playing. On Mac, a floating subtitle bar over any app and full-screen video (macOS 14.4 or later); on iPhone, a picture-in-picture window over any app.
- Conversation · live interpreter: on iOS 26 and macOS 26 you can choose on-device transcription and speech, so the audio stays on your device.
- The app now requires iOS 16.4 or macOS 13.3.
- Fixes: podcast pages no longer get stuck on "Loading subtitles…"; the "AI transcript subtitles" button no longer flickers while subtitles load; review cards with an unknown language now get one.

<details><summary>中文</summary>

- 实时字幕：给设备上正在播放的声音配双语字幕。Mac 上是盖在任意 App 与全屏视频之上的悬浮字幕条（macOS 14.4 起），iPhone 上是浮在任意 App 之上的画中画小窗。
- 对话 · 实时听译：iOS 26 / macOS 26 上可选设备内置转写与朗读，声音只在你的设备上识别。
- 系统要求提高到 iOS 16.4 / macOS 13.3。
- 修复：播客页不再卡在「字幕加载中」；「AI 转写字幕」按钮加载时不再一闪一闪；语言未知的复习卡会自动补上语言。

</details>

## 1.10.0 — 2026-09-11

- New "Document translation": upload a PDF, Word (.docx), plain text, or an image and read it page by page, original and translation side by side. Only the page you open is translated, with bounded concurrency — never the whole document at once, never the whole budget at once.
- Scans and images are recognized by the multimodal engine you configured, then translated.
- Any translated line can go into review as language-learning material; the source manager groups them by document and lets you delete a whole file.

<details><summary>中文</summary>

- 新增「文档翻译」：上传 PDF、Word（.docx）、纯文本或图片，一页一页对照翻译。打开哪一页才翻哪一页、控制并发，不会把整份文档一次翻掉、也不会一次把额度花光。
- 扫描件和图片交给你配置的多模态引擎识别后再翻。
- 每段译文都能一键收进复习，当外语学习资料；来源管理里按文档分组，可整份删除。

</details>

## 1.9.2 — 2026-09-11

- The popup now has a "Live transcription + translation" row that starts with one tap whenever the page has a video or audio element (players inside web components included); when the player lives in an embedded frame it says so and offers a way in. The in-overlay entry no longer waits 15 seconds.
- On Safari, starting from the popup shows a "Tap to start" button on the page — one more tap and capture begins (Safari only captures audio after a tap on the page itself).
- One-key setup gains "Live transcription (optional)": when the platform has no live interface, add one key from a provider that does; engines with a live interface are marked "· live" in the transcription list.

<details><summary>中文</summary>

- 弹窗里新增「实时转写 + 翻译」一行，只要页面上有视频或音频就能一键开始（包括网页组件里的播放器）；播放器在嵌入框架里时会告诉你并给出口。叠层里的转写入口不再要等十几秒。
- Safari 上从弹窗开始转写时，页面上会出现「点此开始」再点一次即可（Safari 需要在页面里点一下才能采集声音）。
- 一键配置里新增「实时转写（可选）」：默认平台没有实时接口时，另填一把带实时接口的 key 就能实时转写；转写引擎列表里带实时接口的会标出「· 实时」。

</details>

## 1.9.1 — 2026-09-11

- When a provider rejects your API key (401/403), translation now stops right away and tells you on the page to check that key in Settings — no more failing paragraph by paragraph.
- The app's home screen now guides you to turn on the Safari extension: three illustrated steps, a one-tap jump to the check page, and an “I've turned it on” button to dismiss.
- After you've translated a few pages, a single line at the end of the translation asks whether you'd like to rate the app; dismiss it and it stays away for 90 days.
- Fix: after claiming the free allowance, the card wrongly said you were using your own key, and “Switch back to free credit” did nothing.

<details><summary>中文</summary>

- API key 被服务商拒绝（401/403）时，翻译会立刻停下，并在页面上告诉你去设置里检查这把 key，不再逐段反复失败。
- App 首页更清楚地引导打开 Safari 扩展：三步图示 + 一键跳到检测页，确认打开后点「我已打开」即可收起。
- 翻过几页之后，会在译文末尾问一次要不要去商店评分；关掉就 90 天内不再出现。
- 修复：领取免费额度后卡片误显示「你现在用的是自己的 key」，且「改回免费额度」点了没反应。

</details>

## 1.9.0 — 2026-09-10

- New free allowance: sign in to claim a small allowance we provide — enough to translate a few hundred pages, usable for translation, read-aloud, and transcription. When it runs out, add your own API key or join the community. Prefer not to sign in? Nothing changes — bring your own key or use the free Google engine.
- Fix: on the setup screen, tapping “Continue” right after pasting a key could drop the key in some cases; it now saves it before moving on.
- Secondary text in light mode is a touch more legible.

<details><summary>中文</summary>

- 新增免费额度：登录后领一份我们提供的额度，够翻几百页，翻译、朗读、转写都能用。用完可以填自己的 API key 继续，或加入社群。不想登录也照旧——填自己的 key 或用免费的 Google 引擎。
- 修复：在引导页填完 key 直接点「继续」，个别情况下 key 会没保存；现在点「继续」会先把它配好再走。
- 浅色模式下的部分说明文字调得更清晰。

</details>

## 1.8.0 — 2026-09-07

- Two new things:
- Podcasts and videos with no subtitles can now get bilingual subtitles. Tap "AI transcript subtitles" where it says subtitles are unavailable, and the audio goes to the transcription engine you configured (live streams show word-by-word on the video, with a full-sentence history beside it).
- New in the app: "Conversation · live interpreter". They speak, you read Chinese; hold "I'll talk" to speak Chinese and show the translation — read aloud too. Keeps listening while locked; finished sentences go into review.
- The app's home screen is redesigned around one card: what's due today.
- Privacy: audio goes only to the transcription endpoint you configured — our servers never touch it. No recording is kept, only text.

<details><summary>中文</summary>

- 两件新东西：
- 没有字幕的播客和视频，现在也能有双语字幕。在「字幕不可用」里点一下「AI 转写字幕」，音频会发到你自己配置的转写引擎生成字幕（直播是画面内逐词显示，旁边一栏整句历史）。
- App 新增「对话 · 实时听译」：对方说外语，你看中文；按住「我说」讲中文，译成外语给对方看，还能朗读。锁屏也继续听，说完的句子进复习。
- 另外 App 首页重做：今天该做的事收成一张卡。
- 隐私：音频只发往你自己配置的转写端点，我们的服务器不接触；不保存录音，只留文字。

</details>

## 1.7.18 — 2026-09-07

- Three fixes:
- In the app, once you set up a speech engine, Podcast Mode and the card's "Listen" button now appear right away — no relaunch needed.
- The app's review screen no longer shows a "Continue in the app" button (that one belongs to the browser extension).
- Links and light grey text that were hard to read in Dark Mode (for example "Get a key" in Settings) are now legible; light-mode buttons and secondary text are a shade darker too.
- The 1.7.17 fix is still here: your API key no longer disappears after one-tap setup.

<details><summary>中文</summary>

- 修复三处：
- App 里配好语音引擎后，「播客模式」入口和卡片上的「听一遍」现在立刻出现，不用重启 App。
- App 复习页顶部不再出现「在 App 里继续复习」按钮（那是给浏览器扩展用的）。
- 深色模式下看不清的链接与浅灰文字（例如设置里的「去申请 key」）全部调到可读；浅色模式的按钮与次要文字也略加深了一档。
- 1.7.17 的修复仍在：一键配置粘贴 key 后不再消失。

</details>

## 1.7.17 — 2026-09-06

- Fix: in the app's Settings, "One key sets up all three" lost the API key — and the three
- test rows — the moment you tapped the button. The key now stays put and each test reports
- on its own line.
- Everything from 1.7.16 is still here: the redesigned sign-in (Apple / Google first),
- feedback and rating entry points on every surface, and anonymous usage data with a single
- switch in Settings to turn it off.

<details><summary>中文</summary>

- 修复：App 设置里的「一键配置」，粘贴 API Key 后点「配好」按钮，key 和自检结果会一起消失。
- 现在 key 留在原地，三项自检逐行显示结果。
- 1.7.16 的改动仍在：登录页重做（Apple / Google 一键登录在前）、每个面都有反馈与评分入口、
- 匿名用量数据（设置里一个开关可关）。

</details>

## 1.7.16 — 2026-09-05

- Sign-in, redesigned: Apple and Google one-tap sign-in sit at the top; email is folded into
- a single line and expands only when you need it. The code step now replaces the form
- instead of stacking under it.
- Feedback and rating are one tap away on every surface — settings, the popup, the end of
- onboarding, and the app's settings — to write to the developer or rate on the store.
- Anonymous usage data is now sent: only which features are used, on which browser, and
- whether a translation succeeded or failed — never the pages you read, the text, the
- addresses, your keys or your account. On by default, one switch in Settings turns it off,
- and turning it off deletes what this device sent. Privacy policy section 5 lists every field.

<details><summary>中文</summary>

- 登录页重做了：Apple 和 Google 一键登录放在最上面，邮箱登录折叠成一行，需要时再展开。
- 验证码那一步不再往下堆，整块换成输入框。
- 每个面都有了「反馈」和「评分」入口：设置页、弹窗、引导结尾和 App 设置里都能一键写信
- 给开发者，或去商店评分。
- 开始发送匿名用量数据：只有用了哪些功能、在哪个浏览器、翻译成功还是失败 —— 不含你读的
- 网页、文字、地址、密钥或账号。默认开启，设置里一个开关可关，关掉即删除这台设备发过的
- 数据。隐私政策第 5 节逐条写明。

</details>

## 1.7.14 — 2026-09-05

- Settings in the app now match the browser extension.
- The Quick / Detailed split is in the app. One key used to configure translation,
- speech and transcription in the extension — but the app still made you fill in
- every field by hand. Same setup on every device now.
- Engines that need no key no longer show a key field. Picking Google Translate and
- still being asked for a secret was confusing, and it was there until now.
- More interface languages, so Hindi and others no longer fall back to English.
- Speech now needs you to pick an engine.
- It used to default to the system voice. That voice isn't good enough to learn from,
- and nobody ever chose it. Now nothing is read aloud until you configure an engine —
- one step, under Settings › Speech.
- This also fixes an embarrassing one: it said "not configured" and yet the preview
- button really did speak in the system voice, while the screen claimed "playing".

<details><summary>中文</summary>

- App 里的设置终于和浏览器扩展一样了。
- 「快速 | 详细」两档进了 App。以前扩展里能一把 key 配好翻译、朗读、转写，而 App
- 里还得一项项翻表单填 —— 现在两边是同一套，在哪台设备上配都一样。
- 不需要 Key 的引擎不再显示 Key 输入框。选了 Google 翻译还让你填密钥，是上一版
- 一直存在的困惑。
- 界面语言补齐，印地语等此前只能看到英文界面的语言现在可以选到自己的。
- 朗读现在需要你自己选一个语音引擎。
- 以前默认用系统自带的声音，效果撑不起「听着学」这件事，而且没人主动选过它。
- 现在不配就不朗读，配了才有 —— 设置页「语音」那一档一步就能配好。
- 顺带修掉一个尴尬的 bug：明明显示「未配置」，点试听却真的用系统声音念了出来，
- 界面还说「播放中」。

</details>

## 1.7.12 — 2026-09-03

- The big one: **no password to remember, no code to wait for.**
- Sign in with Apple or Google, in one tap. Until now the only way in was an emailed
- six-digit code — leave the app, find the mail, copy the digits back. Email still
- works if you would rather not use a third-party account.
- Rebuilt first-run setup. One API key now configures translation, read-aloud and
- transcription together, and it tests itself right there — you find out it works
- before your first page, not after.
- Sentences you actually stop and finish reading turn into review cards, and capture
- is on from the start (scrolling past does not count).
- If you sign in as a different account while this device still holds another
- account's material, it now says so — nothing was lost; sign back in and it returns.
- Keyboard shortcuts and inline code in a paragraph (Super + Return, for example) no
- longer vanish from the translation.

<details><summary>中文</summary>

- 这一版最大的变化：**不用记密码、也不用等验证码邮件了**。
- 用 Apple 或 Google 一键登录。原来只有邮箱验证码那一条路，要切出去收信、再把六位
- 数字抄回来 —— 现在按一下就完了。邮箱那条仍然在，不想用第三方账号可以继续用。
- 首次使用引导重做：一把 key 就能同时配好翻译、朗读和转写，填完当场自检告诉你通没通，
- 不用等到翻第一页才发现配错了。
- 你真正停下来读完的句子会自动变成复习卡，装好就开着（快速滚过去的不算）。
- 换了另一个账号登录时，如果这台设备上还有原来账号的学习材料，会明确告诉你 ——
- 那些卡没有丢，用原来的账号登录就会回来。
- 段落里的快捷键和代码（比如 Super + Return）不再从译文里消失。以前它们会被整段
- 丢掉，句子读着通顺，意思却是错的。

</details>

## 1.7.5 — 2026-09-03

- This release finally connects the whole path: set it up, translate a page, keep what you read.
- Rebuilt first-run setup. One API key now configures translation, read-aloud and
- transcription together, and it tests itself right there — so you find out it works
- before you translate your first page, not after.
- Sentences you actually stop and finish reading turn into review cards, and capture
- is on from the start (scrolling past does not count). It used to be off by default,
- so people read a whole page and found nothing saved.
- After translating on the web you can go straight back into the app to review. If the
- two sides are signed in as different people, it now says so instead of quietly
- failing to line up.
- Keyboard shortcuts and inline code in a paragraph (Super + Return, for example) no
- longer vanish from the translation. They used to be dropped entirely, leaving a
- sentence that read fine but said the wrong thing.
- Podcast mode reads cards whose language could not be identified. On iPhone, those
- cards previously would not play at all.

<details><summary>中文</summary>

- 这一版把「配好 → 翻一页 → 记住它」这条路真正连了起来。
- 首次使用引导重做：一把 key 就能同时配好翻译、朗读和转写，填完当场自检告诉你通
- 没通，不用等到翻第一页才发现配错了。
- 你真正停下来读完的句子会自动变成复习卡，装好就开着（快速滚过去的不算）。以前
- 这个开关默认是关的，不少人翻完一整页才发现什么都没记下来。
- 在网页上翻完，可以直接回到 App 里继续复习；两边不是同一个账号时会当场说清楚，
- 而不是安静地对不上。
- 段落里的快捷键和代码（比如 Super + Return）不再从译文里消失。以前它们会被整段
- 丢掉，句子读着通顺，意思却是错的。
- 播客模式：语言标不出来的卡现在也读得出来 —— 此前在 iPhone 上这类卡一张都播不了。

</details>

## 1.6.8 — 2026-08-29

- The first launch now walks you through actually getting translation working: pick
- your languages, set up an engine, enable the Safari extension, then translate a
- page right there to see it work.
- You can look around without signing in. An account is only needed when you want
- review progress synced to another device.
- After installing on iPhone, there's a new page at belliedmonkey.cc/setup.html:
- follow the three steps to enable the extension in Settings, come back, and it
- turns green by itself to confirm it worked — a question that previously had no
- answer anywhere.
- Two places that used to leave you waiting are fixed: a failed translation now
- says so and offers a retry you can tap, instead of sitting at "Translating…"
- forever; and an API Key you type in Settings is no longer lost if you lock the
- screen or switch apps before leaving the field.

<details><summary>中文</summary>

- 第一次打开 App 会有一段引导，带你把翻译真正用起来：选语言、配好翻译引擎、启用
- Safari 扩展、然后当场翻一页看看效果。
- 不登录也能进来看。登录只在你想把复习进度同步到别的设备时才需要。
- 在 iPhone 上装好之后，官网上多了一页 belliedmonkey.cc/setup.html：照着上面三步
- 去系统设置里启用扩展，回到那一页它会自己变绿告诉你「成功了」——这是以前一直
- 没有答案的问题。
- 修好了两处会让人白等的地方：翻译如果失败，现在会明确告诉你并给一个可以点的
- 重试，而不是一直停在「翻译中」；在设置里填完 API Key 之后直接锁屏或切走，Key
- 也不会再丢了。

</details>

## 1.6.7 — 2026-08-26

- Podcast mode now works like a music app:
- Playback keeps going when you leave the app, lock the phone, or switch away —
- card after card, without stopping.
- The Lock Screen shows the card being read: the sentence, its translation, and —
- while the analysis plays — three lines (vocabulary / phrases / grammar) that
- light up one at a time as they are spoken.
- The Dynamic Island shows your progress; press and hold to see the full sentence
- and translation.
- Play/pause and next work from the Lock Screen, your car and your headphones.
- "Previous" repeats the current card from the top.
- Playback resumes by itself after a phone call ends.
- Also: the screen no longer dims while podcast mode is in front. To keep seeing the
- card after you lock the phone, turn on Always-On Display (Settings → Display &
- Brightness → Always On).
- Note: this version changes how the analysis is split for speech, so previously
- downloaded analysis audio needs to be preloaded once more for fully offline playback.

<details><summary>中文</summary>

- 播客模式现在像音乐 App 一样工作了：
- 退到后台、锁屏、切到别的 App，朗读都会继续，一张卡接一张卡地往下走。
- 锁屏上能看到正在念的那张卡片——原句、译句，念到解析时下面三行（生词 / 短语 /
- 语法）会跟着念到哪儿就亮到哪儿。
- 灵动岛上显示当前进度，长按展开能看到完整的原句和译句。
- 锁屏、车机和耳机上的播放/暂停、下一张都能用；「上一曲」是「再听一遍」。
- 来电结束后自动继续播放。
- 另外：App 在前台时屏幕不再自动锁上。锁屏之后想一直看到卡片，请打开系统的「息屏
- 常显」（设置 → 显示与亮度 → 始终显示）。
- 小提示：这一版改进了朗读的分段方式，之前预载的解析语音需要重新预载一次，才能恢复
- 整轮离线播放。

</details>

## 1.6.6 — 2026-08-24

- Fixed: on React-rendered sites such as Substack, turning translation on made text
- impossible to select and hyperlinks impossible to open.
- The translation was being inserted as a sibling inside a container the page's own
- framework owns, so every change of selection made the framework re-lay-out every
- paragraph in the article — which wiped the selection, and moved the paragraph out
- from under the pointer between mouse-down and mouse-up so the click never reached
- the link. The translation now goes inside its own paragraph and leaves the page's
- structure alone.
- Also:
- When the speech endpoint cannot be reached it now says so and stops within 20
- seconds, instead of waiting for the system timeout.
- Stability fixes in capture and review.
- (The podcast preload feature is part of the macOS / iOS app, not the extension.)

<details><summary>中文</summary>

- 修复：在 Substack 这类用 React 渲染的网站上，开启翻译后选不中文字、超链接也点不开。
- 译文节点原本插在页面框架管辖的容器里，导致每次选中文字都会让整篇文章的段落被重新
- 排布一遍——选区因此被清掉，鼠标按下和抬起之间段落已经换了位置，点击也就到不了链接
- 上。现在译文改为插入到原文段落内部，不再打扰页面自己的结构。
- 本次同时带来 1.6.5 的全部内容：
- 播客模式可以离线用了。出发前点一下「预载离线资源」，今天要听的语音、句子解析和
- 译文就全部下到本机，路上完全没网也能整轮播完。第一下只算账——告诉你有多少张卡、
- 要花多少次付费调用，不花一分钱；你看清楚了再点第二下。
- 开卡更快。一张卡需要的东西现在一次性同时请求，句与句之间的空档没有了。
- 采集时没有译文的卡，现在可以用你已经配好的引擎补上译文。
- 连不上语音引擎时会明确说出来并停下，而不是一声不响地把整副牌跳完再说「本轮听完了」。
- 预载过程中按「停止」会立刻生效。

</details>

## 1.6.5 — 2026-08-23

- Podcast mode can now be taken offline. Tap Preload before you set out and the speech,
- sentence notes and translations for today's deck are downloaded to your device, so a
- whole session plays with no network at all.
- The first tap only prices it — it shows how many cards and how many billed calls, and
- spends nothing. You decide, then tap again.
- Cards start faster. Everything a card needs is now requested at once instead of one
- piece at a time, so the silence between sentences is gone.
- Cards captured without a translation can be given one, using the engine you already
- configured.
- When the speech engine cannot be reached, it now says so and stops — instead of
- skipping through the whole deck in silence and reporting that the round is finished.
- Stop now takes effect promptly during a preload.

<details><summary>中文</summary>

- 播客模式可以离线用了。出发前点一下「预载离线资源」，今天要听的语音、句子解析和译文
- 就全部下到本机，路上完全没网也能整轮播完。
- 第一下只算账——告诉你有多少张卡、要花多少次付费调用，不花一分钱。你看清楚了再点
- 第二下。
- 开卡更快。一张卡需要的东西现在一次性同时请求，不再一段一段地取，句与句之间的空档
- 没有了。
- 采集时没有译文的卡，现在可以用你已经配好的引擎补上译文。
- 连不上语音引擎时会明确说出来并停下——而不是一声不响地把整副牌跳完，再告诉你
- 「本轮听完了」。
- 预载过程中按「停止」现在会立刻生效。

</details>

## 1.6.4 — 2026-08-22

- Reasoning models now translate long passages reliably. Some of them used to return a
- successful response with no text in it — the paragraph just stayed blank, with no error
- to explain why. Requests now carry only the fields each endpoint is known to accept,
- which fixed that and cut a long paragraph from about 15 seconds to 3.
- Advanced settings accept your own request parameters, so a private or corporate
- endpoint can be tuned without waiting for us to add it.
- More engines to choose from — each one measured against its real endpoint rather
- than its documentation.
- An engine whose default model had been retired no longer fails the moment you pick it.
- Fixed a few interface strings that showed their formatting marks verbatim.

<details><summary>中文</summary>

- 推理型模型现在能稳定翻完长段落。此前它们有时会返回一个「成功」的响应、里面却一个字
- 都没有——那一段就那样空着，也没有任何报错说明原因。现在请求只携带各端点确实接受的
- 字段，这个问题解决了，一个长段落也从约 15 秒降到 3 秒。
- 高级设置可以自己填请求参数，私有或企业端点不必等我们适配。
- 可选引擎更多——每一个都是拿真实端点测出来的，不是照着文档写的。
- 某个引擎的默认模型已被下架，导致一选就报错，现已修复。
- 修正了几处界面文案里原样显示出来的格式符号。

</details>

## 1.5.3 — 2026-08-19

- Custom endpoints are now used exactly as you type them, with no exceptions. Failed
- requests quote the server's own explanation instead of a generic message, and the
- request body concedes any optional field the server says it will not accept. The
- translation cache is keyed by endpoint and model, so changing either takes effect
- immediately, and 「Test connection」 always makes a real request.

<details><summary>中文</summary>

- 自定义接口地址现在逐字使用，没有例外。请求被拒时会附上服务端原话，而不是一句笼统的
- 「服务端拒绝了这次请求」；请求体会让掉服务端点名不接受的可选字段再试一次。翻译缓存的
- 键包含端点与模型，改地址或模型立刻生效；「测试连接」一定真发一次请求。
- --

</details>

## 1.5.1 — 2026-08-15

- 1.5.1 — Meet the BelliedMonkey
- A full visual redesign:
- New mascot icon and in-page floating button — a pot-bellied monkey carrying the translation
- Warm terracotta & sage palette across every surface (popup, settings, review, app)
- Translations default to a calmer sage green; your custom color is untouched, old defaults migrate once automatically
- Translation, learning and privacy model unchanged

<details><summary>中文</summary>

- 1.5.1 —— 大肚猴新形象
- 整套视觉改版：
- 新吉祥物图标与页内悬浮按钮——大肚猴，肚子里装着译文
- 全部界面换上暖陶土与鼠尾草配色（弹窗、设置、复习页、App）
- 译文默认色改为更柔和的鼠尾草绿；你自定义过的颜色不受影响，旧默认色一次性自动迁移
- 翻译与学习功能不变，隐私模型不变

</details>

## 1.5.0 — 2026-08-13

- 1.5.0 — Listen, speak, read, write: every sentence, every skill
- The learning module now trains all four skills:
- New exercises: translation multiple-choice, blind-listen word picking, read-aloud scoring, AI comprehension questions
- Each review automatically rotates to your least-recently-verified skill — a sentence counts as learned only while all four stay fresh
- Read-aloud scoring: your recording goes only to the transcription endpoint you configure, and is discarded once the transcript returns — it never touches a server of ours. No endpoint configured, no speaking exercise.
- Optional AI-generated questions use your own API key — one call per card, cached forever
- Every new exercise has a zero-cost local variant — fully usable with no API configured at all

<details><summary>中文</summary>

- 1.5.0 —— 听说读写，每句都练到
- 学习模块升级为四技能训练体系：
- 新题型：译文选择题、盲听选词、朗读评测、AI 理解题
- 每次复习自动轮换「最久没验证」的能力——四项都保持新鲜，才算真正学会
- 朗读评测：录音只发送到你自己配置的转写服务，识别后立即丢弃，绝不经过我们的服务器；不配置就不出现朗读题
- AI 出题（可选）：用你自己的 API 为每张卡生成干扰项与理解题，每卡一次调用、永久缓存
- 所有新题型都有零成本的本地版本——不配置任何 API 也完整可用

</details>

