# 中文/台湾与开发者社区高权外链投稿草稿（只起草，不代发）

> **规则**：发送键一律由人点（`social-posts-manual-send-only`）；口径严格遵守 `oss-marketing-direction`（不说「iPhone Safari 唯一/第一」、不说不加限定的「完全免费」、不说「no telemetry」、诚实披露匿名用量事件与可选 $0.2 免费试用额度中继）。  
> **发前提醒**：先跑一次 `node scripts/store-stats.js` 核对当天版本与国家/下载数字，勿沿用旧数字。

---

## 1. `free.com.tw`（免費資源網路社群 · 自薦表單）

- **入口**：https://free.com.tw/contact/ （或站內投稿 / 推薦資源入口）
- **為什麼值得投**：`treg` 外鏈審計實測 `free.com.tw`（`inlink_rank = 78`，**dofollow**）是 `deeptranslate.ai` 在台灣 Google 的重要高權外鏈來源，且繁體中文「沉浸式翻譯 替代」12 個月搜尋量暴漲 **+433%**、「YouTube 自動翻譯」KD 僅 8。

**主旨建議**：
```text
開源免費工具推薦：大肚猴翻譯 — 支援 Safari iPhone/Mac、Chrome 與 Firefox 的雙語網頁與 YouTube 雙語字幕擴充功能
```

**內文草稿（可直接貼上）**：
```text
編輯團隊您好：

想向免費資源網路社群推薦一個我自己開發、以 GPL-3.0 完整開源的雙語翻譯工具「大肚猴翻譯（BelliedMonkey Translator）」，適合平常讀外文網頁或看 YouTube 學語言的讀者：

- 官網（繁體中文）：https://belliedmonkey.cc/zh-TW/
- 沉浸式翻譯替代比較頁：https://belliedmonkey.cc/zh-TW/immersive-translate-alternative.html
- GitHub 開源倉庫：https://github.com/belliedmonkey/belliedmonkey-translator
- App Store（iPhone / iPad / Mac Safari 擴充 + App）：https://apps.apple.com/app/belliedmonkey-translator/id6787190032
- Chrome 線上應用程式商店：https://chromewebstore.google.com/detail/ilnmffeejeohomjelipejdldhkjeoinf
- Firefox 附加元件：https://addons.mozilla.org/en-US/firefox/addon/%E5%A4%A7%E8%82%9A%E7%8C%B4%E7%BF%BB%E8%AF%91/

主要特色（與現有商業插件的差異）：
1. 完整開源、無訂閱無廣告：瀏覽器擴充功能免登入即可使用，國際版內建免費 Google 通道；如果想追求更高品質，可以直接填入自己的 OpenAI、Claude、DeepSeek、GLM、Qwen、Kimi 或任何相容 API Key，由瀏覽器直連服務商按量計費（不抽成、不經我們伺服器；若登入也可領取可選的 $0.2 試用額度）。
2. 原生支援 iPhone / iPad / Mac 的 Safari 擴充功能：多數開源網頁翻譯插件只支援 Chrome / Firefox，大肚猴翻譯把同一套核心做到 Safari，同時提供 Chrome 與 Firefox 版本。
3. YouTube 整句雙語字幕：先抓完整字幕合併成完整句子再翻譯，避免逐條斷句破碎，在 iPhone Safari 上也能顯示雙語字幕。
4. App 額外支援即時字幕、對話聽譯與句卡複習：在 iOS 26 / macOS 26 上可做本機端語音辨識即時雙語字幕，並把真正讀完的句子轉成遺忘曲線複習卡。
5. 隱私透明：不收網頁內容與網址，僅傳送匿名功能用量事件且設定內可一鍵關閉。

若適合收錄介紹，歡迎隨時試用或回信交流任何技術細節，非常感謝！
```

---

## 2. V2EX（`/go/create` 分享创造）

- **入口**：https://www.v2ex.com/new/create
- **为什么值得投**：`treg` 外链审计实测 `v2ex.com`（`inlink_rank = 86`）同时是 Trancy（15 条）与 DeepTranslate 的共同引荐源，且 V2EX 读者正是 BYOK（自带大模型 API key）与 Safari iOS 的核心人群。

**标题建议**：
```text
做了一个 GPL-3.0 开源双语网页 + YouTube 整句双语字幕插件：支持 Safari (iPhone/iPad/Mac)、Chrome 和 Firefox，自带 API Key 直连
```

**正文草稿**：
```markdown
断断续续迭代了一年多，把「大肚猴翻译（BelliedMonkey Translator）」整理到了比较稳定的状态，来分享创造接受大家拍砖。

### 为什么再造一个轮子

市面上的双语网页翻译里，沉浸式翻译功能很全，但闭源且重度功能绑订阅；不少开源替代方案（比如 KISS Translator、FluentRead 等）在 Chrome/Firefox 很好用，但到了 iPhone / Mac 的 Safari 上往往缺失。我想要一个同时满足这几条的工具：

1. **GPL-3.0 完整开源、无订阅、无广告**，浏览器扩展免登录即可用；
2. **自带 API Key 直连**：支持 DeepSeek / OpenAI / Claude / 智谱 GLM / 通义千问 / Kimi 以及任意 OpenAI/Anthropic 兼容端点，自带 Key 时请求从浏览器直达厂商，不经我们服务器（登录 App 后也提供一份可选的 $0.2 免费试用额度方便先体验，该路径经中继但不存正文）；
3. **Safari（iPhone / iPad / Mac）一等公民**，同时发 Chrome 与 Firefox，核心翻译管线六端同源；
4. **YouTube 双语字幕先合句再翻**：不按时间 cue 逐条切碎翻，而是一次抓完整字幕合回完整句子，在播放前 60 秒滑动窗口提前翻好，手机 Safari 也能跑；
5. **读过的句子变复习卡（可选）**：只收真正停下来读完的句子，按遗忘曲线做读/听/写三档练习，支持多端同步；iOS 26 / macOS 26 App 里还加了本机语音识别的实时字幕和面对面听译。

顺手把各家主流便宜模型跑了一轮真实延迟和质量横评（BM-Bench），测出来不少有意思的坑（比如部分模型默认开 thinking 拖慢首包延迟）。

### 诚实说短板（谁不该选）

- 刻意不写按网站定制的规则，靠通用 HTML 语义切段，极端复杂的 Web App 排版不如有大量手写适配的商业插件；
- 扩展没有包月托管大模型方案，想长期高质量翻译需要自己备一个 API Key（DeepSeek / Qwen 这类充几块钱就能读很久）；
- 隐私口径直接说清：扩展和 App 里有匿名用量事件（只记功能计数，绝不含网页内容、URL 或 Key），设置里一个开关就能彻底关掉并擦除记录。

### 链接

- 官网与详细对比：https://belliedmonkey.cc/zh-CN/immersive-translate-alternative.html
- 模型延迟/质量实测看板（BM-Bench）：https://belliedmonkey.cc/benchmarks
- GitHub 源码：https://github.com/belliedmonkey/belliedmonkey-translator
- App Store（国际版）：https://apps.apple.com/app/belliedmonkey-translator/id6787190032
- App Store（中国大陆版，仅境内合规模型）：https://apps.apple.com/cn/app/id6789718038
- Chrome Web Store：https://chromewebstore.google.com/detail/ilnmffeejeohomjelipejdldhkjeoinf
- Firefox Add-ons：https://addons.mozilla.org/en-US/firefox/addon/%E5%A4%A7%E8%82%9A%E7%8C%B4%E7%BF%BB%E8%AF%91/

欢迎提 Issue、吐槽排版坏掉的网站，或者聊模型选型。
```

---

## 3. `vocus.cc`（方格子 · 台灣繁體教學文）

- **入口**：https://vocus.cc/ （`inlink_rank = 88`，**dofollow**，實測 Trancy 來源域）
- **建議標題**：`iPhone Safari 網頁雙語翻譯＋YouTube 雙語字幕怎麼設？免費開源、免訂閱的完整設定教學`
- **目標關鍵字**：`沉浸式翻譯 替代`、`safari 翻譯插件`、`youtube 自動翻譯`、`youtube 雙語字幕`
- **文章結構**（依此 5 段直接發文，內鏈指回 `belliedmonkey.cc`）：
  1. 痛點開場：Safari 內建翻譯會蓋掉原文、YouTube 一次只能選一條字幕；商業插件好用但想省月費或擔心隱私。
  2. 推薦與客觀對比：貼精簡版「大肚猴翻譯 vs 沉浸式翻譯 vs KISS Translator」表格，內鏈 `https://belliedmonkey.cc/zh-TW/immersive-translate-alternative.html`。
  3. 三步驟啟用教學（iPhone Safari + 桌面 Chrome/Firefox）：安裝 → 設定開擴充 → 開 `https://belliedmonkey.cc/zh-TW/setup.html` 變綠確認。
  4. YouTube 整句雙語字幕與「句卡複習」實戰用法：內鏈 `https://belliedmonkey.cc/youtube-dual-subtitles.html`。
  5. 自帶 API Key（DeepSeek / OpenAI / Claude / Qwen）省錢攻略：內鏈 `https://belliedmonkey.cc/benchmarks`。

---

## 4. `dev.to`（英文工程向文章 · rank 94 dofollow）

- **入口**：https://dev.to/new （實測 Immersive Translate 的 rank-94 dofollow 來源域）
- **建議標題**：`How We Built a GPL-3.0 Bilingual Translator for Safari iOS, Chrome, and Firefox (Without Per-Site Adapters or a Subscription)`
- **Tag**：`opensource`, `safari`, `webdev`, `ai`
- **核心骨架**（技術實貨為主、避免硬廣）：
  1. Why mobile Safari breaks most Chrome translation & YouTube dual-subtitle extensions (no desktop-only caption hooks, Trusted Types on YouTube, service worker suspension on iOS).
  2. Our pipeline (`DomSegmenter` HTML semantics + sentence-merged 60s YouTube sliding window + wire-format BYOK transport).
  3. Real numbers from **BM-Bench** (`https://belliedmonkey.cc/benchmarks`): catching thinking-token latency taxes on live LLM APIs.
  4. Links to `https://belliedmonkey.cc/safari-ios-translate-extension.html`, `https://belliedmonkey.cc/firefox-translate-extension`, and GitHub repo.
