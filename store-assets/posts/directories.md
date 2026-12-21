# 常青目录提交（一次性，长尾流量）

每一项都是表单，可以由我填到提交前一步；提交键由人点。**文案统一用下面这一段**，
不同站只改长度。

## 统一简介

**一句话**（≤ 100 字符）
```
Read, watch and talk in two languages. Open source, bring your own key.
```

**一段话**
```
BelliedMonkey Translator shows the original paragraph with its translation right beneath it,
and adds dual subtitles to YouTube and any video or podcast with a transcript. The iPhone, iPad
and Mac app adds Live Subtitles for whatever the device is playing and a live conversation
interpreter. Sentences you actually read can become spaced-repetition cards. Free and GPL-3.0; Google translation works
with no key, or bring your own OpenAI / DeepSeek / GLM / Qwen / Kimi key or local Ollama endpoint
(browser extensions need no account; the Apple app signs in once for an optional $0.20 free credit
and on-device speech packs). No server of the author's in the translation path with your
own key; only anonymous usage events, with a switch to turn them off. iPhone, iPad, Mac (app +
Safari), Chrome, Firefox.
```

**标签**：translation, bilingual, language-learning, browser-extension, safari, youtube-subtitles,
spaced-repetition, open-source, privacy, live-subtitles, speech-to-text

## 站点

| 站 | 入口 | 备注 |
|---|---|---|
| AlternativeTo | https://alternativeto.net/manage-item/ | 提交后**同时去 Immersive Translate 与 Language Reactor 的页面点「Suggest alternative」**挂上去 —— 这是流量与 AI 引用的核心入口，不是孤立条目 |
| SaaSHub | https://www.saashub.com/submit | Trancy（51 链）与 DeepTranslate 共同的高权来源域（rank 87，dofollow）；提交后关联 Immersive Translate / Language Reactor / Trancy 替代关系 |
| OpenAlternative | https://openalternative.co/submit | 要 GitHub 仓库 URL；开源专属，审核几天 |
| Toolify.ai | https://www.toolify.ai/submit | AI 工具目录（rank 83，DeepTranslate 实测来源域） |
| ChromeExtensions.org | https://www.chromeextensions.org/ | Chrome 扩展目录（rank 70，DeepTranslate 来源域）；挂 CWS 链接与官网链接 |
| FileHippo | https://filehippo.com/ | 软件下载站（rank 89，Trancy 来源域） |
| Product Hunt | https://www.producthunt.com/posts/new | 与 Show HN **错开**（PH 要选 launch 日，需要预热；等评分再涨一档做） |
| awesome-deepseek-integration | GitHub PR → **`deepseek-ai/awesome-deepseek-integration`**（rank 100，Trancy 与 Immersive Translate 均在 Browser Extensions 表内） | 完整 PR 模板见同目录 `awesome-deepseek-pr.md`（同步改 `README.md` 与 `README_cn.md`，直接链 `https://belliedmonkey.cc/`） |
| awesome-safari-extensions | GitHub PR → **`linsa-io/safari-extensions`**（393★，2026-08 仍在更新；`gh search repos` 2026-09-10 取的） | 按其格式加一行，挂 Translation 类 |
| awesome-browser-extensions | —— **2026-09-10 查过：没有通用的高星「awesome browser extensions」清单**（命中的是 GitHub 专用 / OSINT 专用），不硬凑 | — |
| awesome-language-learning | GitHub PR → **`Vuizur/awesome-language-learning`**（208★，2026-09 仍在更新） | 挂 tools / browser extensions 段 |
| 区域测评与技术社区（高权 dofollow） | `free.com.tw`（rank 78 dofollow）· `vocus.cc`（rank 88 dofollow）· `V2EX`（rank 86）· `dev.to`（rank 94 dofollow） | 完整自荐信与投稿草稿见同目录 `zh-backlinks-outreach.md` |

## 官方商店与 GitHub 官网链接实测回读（2026-12-16）

> 判据来自各平台公开 API 与现网页面实测回读（不是后台截图）。

| 平台 | 实测官网 / 隐私 / 支持链接 | 现网状态与诊断 |
|---|---|---|
| **App Store 国际版（iOS & Mac，`id6787190032`）** | `sellerUrl = https://belliedmonkey.cc` | ✓ 已正确指向 `.cc`（v1.23.4，US 评分 2 条 / 3.0★） |
| **App Store 中国版（iOS，`id6789718038`）** | `sellerUrl = https://belliedmonkey.com/` · `/privacy.html` · `/support.html` | ✓ 已正确指向 `.com`（v1.23.4，CN 评分 3 条 / 3.33★） |
| **Chrome Web Store（`ilnmffeejeohomjelipejdldhkjeoinf`）** | `https://belliedmonkey.cc` · `/privacy.html` · `/support.html` | ✓ 已指向 `.cc`；注：商店 slug 仍为 `belliedmonkey-bilingual-+`，后续 CWS 更新（BEL-117）可顺带核查英文标题 |
| **Firefox AMO（`大肚猴翻译`）** | `homepage = https://belliedmonkey.cc` · `support_url = https://belliedmonkey.cc/support.html` | ✓ 已指向 `.cc`；注：slug 为中文百分号编码 `%E5%A4%A7%E8%82%9A%E7%8C%B4%E7%BF%BB%E8%AF%91` 且 0 评分（BEL-118） |
| **GitHub 仓库（`belliedmonkey/belliedmonkey-translator`）** | `homepage = https://belliedmonkey.cc` · 20 个精准 topics（含 `safari-extension` / `youtube-subtitles` / `byok`） | ✓ 配置齐全（19★） |

**为什么 Moz/SE Ranking 还没把商店页与 GitHub 记成 `belliedmonkey.cc` 的有效外链？**  
商店页链接已填对，但目前各商店评分数极低（0–3 条）、站外没有高权第三方引用带动深层爬取，导致外链库仅收录到抓取站/短链站（DA 4）。破局动作是按上表集中落地 **GitHub awesome PR + AlternativeTo/SaaSHub + V2EX/free.com.tw/dev.to/Show HN**，把 `belliedmonkey.cc` 先推到 DA 12–18。

**SaaSHub / AlternativeTo 提交补充要点（直接复制）**：
- **Pricing model**：Free & Open Source (GPL-3.0); BYOK (pay your own LLM provider directly, or local Ollama) + optional $0.20 trial credit after sign-in. Browser extensions require no account; the Apple app signs in once on first launch.
- **Platforms**：iOS (Safari + App), iPadOS (Safari + App), macOS (Safari + App), Chrome, Firefox.
- **Alternatives to**：Immersive Translate, Language Reactor, Trancy, DeepL Browser Extension.
- **BYOK Trust / Self-Verification**：https://belliedmonkey.cc/guide.html#verify-byok （可顺带面向 `r/degoogle` / `r/SelfHosted` 说明 DevTools 直连抓包与本机 Ollama 零外发路径）

**每个 PR 一行的格式**（按目标仓库调整）：
```
- [BelliedMonkey Translator](https://belliedmonkey.cc) ([GitHub](https://github.com/belliedmonkey/belliedmonkey-translator)) - Free GPL-3.0 bilingual webpage translation and sentence-matched YouTube dual subtitles for Safari (iOS/macOS), Chrome and Firefox; sentences you read become spaced-repetition review cards; Live Subtitles and a live interpreter in the iPhone/iPad/Mac app. Bring your own LLM key, no account required for the extension.
```
