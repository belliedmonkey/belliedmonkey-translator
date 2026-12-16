# PR 草稿：`deepseek-ai/awesome-deepseek-integration`

> **只起草，不代发**（`social-posts-manual-send-only`）。  
> **目标仓库**：https://github.com/deepseek-ai/awesome-deepseek-integration  
> **为什么必做**：`treg` 外链审计实测显示，Trancy 与 Immersive Translate 均位于该仓库 `Browser Extensions` 表格内（GitHub `inlink_rank = 100`），且该仓库是 DeepSeek 官方生态清单，中文与英文开发者都会直搜；大肚猴翻译国际版与中国版均原生内置 DeepSeek（且 BM-Bench 实测 DeepSeek 性价比第一）。  
> **提交前自检**：确认 `https://belliedmonkey.cc/icon.png` 返回 200（图标直接复用现网 PNG）。

---

## 1. PR 标题与说明

**PR Title**
```text
Add BelliedMonkey Translator to Browser Extensions
```

**PR Description**
```markdown
### Summary

Adds **BelliedMonkey Translator (大肚猴翻译)** to the **Browser Extensions** section in both `README.md` and `README_cn.md`, along with a brief DeepSeek configuration guide under `docs/belliedmonkey_translator/`.

### Why it fits

- **Native DeepSeek support**: Built-in DeepSeek provider (`deepseek-chat` / `deepseek-reasoner` via official API or any compatible endpoint) across both the Global and Mainland China editions.
- **Open source (GPL-3.0)**: Full source code at https://github.com/belliedmonkey/belliedmonkey-translator.
- **Cross-platform**: Safari extension (iPhone, iPad, Mac), Chrome Web Store, and Firefox Add-ons — side-by-side bilingual webpages, sentence-matched YouTube dual subtitles, Live Subtitles (iOS 26 / macOS 26), and spaced-repetition sentence review cards.
- **Bring your own key**: Translation requests go directly from the user's browser/device to DeepSeek with no subscription or markup.
```

---

## 2. `README.md` 新增表格行（插入 `### <span id="browser-extensions">Browser Extensions</span>` 表格内，紧邻 `Trancy` 下方）

```html
    <tr>
        <td> <img src="https://belliedmonkey.cc/icon.png" alt="Icon" width="64" height="auto" /> </td>
        <td> <a href="https://belliedmonkey.cc/"> BelliedMonkey Translator </a> </td>
        <td> GPL-3.0 open-source bilingual webpage translation &amp; sentence-matched YouTube dual subtitles for Safari (iPhone/iPad/Mac), Chrome and Firefox — bring your own DeepSeek API key (<a href="./docs/belliedmonkey_translator/README.md">Guide</a> · <a href="https://github.com/belliedmonkey/belliedmonkey-translator">GitHub</a>). </td>
    </tr>
```

---

## 3. `README_cn.md` 新增表格行（插入 `### <span id="browser-extensions">浏览器插件</span>` 表格内，紧邻 `Trancy` 下方）

```html
    <tr>
        <td> <img src="https://belliedmonkey.cc/icon.png" alt="Icon" width="64" height="auto" /> </td>
        <td> <a href="https://belliedmonkey.cc/zh-CN/"> 大肚猴翻译（BelliedMonkey Translator） </a> </td>
        <td> GPL-3.0 开源双语对照网页翻译与 YouTube 整句双语字幕扩展，原生支持 Safari（iPhone/iPad/Mac）、Chrome 与 Firefox，内置 DeepSeek 直连配置，无订阅 (<a href="./docs/belliedmonkey_translator/README_cn.md">配置指南</a> · <a href="https://github.com/belliedmonkey/belliedmonkey-translator">GitHub</a>)。 </td>
    </tr>
```

---

## 4. `docs/belliedmonkey_translator/README.md`

```markdown
# BelliedMonkey Translator × DeepSeek

**BelliedMonkey Translator (大肚猴翻译)** is a GPL-3.0 open-source bilingual translation app and browser extension for **Safari (iPhone, iPad, Mac)**, **Chrome**, and **Firefox**.

- **Website**: https://belliedmonkey.cc
- **Source Code**: https://github.com/belliedmonkey/belliedmonkey-translator
- **App Store (iPhone / iPad / Mac)**: https://apps.apple.com/app/belliedmonkey-translator/id6787190032
- **Chrome Web Store**: https://chromewebstore.google.com/detail/ilnmffeejeohomjelipejdldhkjeoinf
- **Firefox Add-ons**: https://addons.mozilla.org/en-US/firefox/addon/%E5%A4%A7%E8%82%9A%E7%8C%B4%E7%BF%BB%E8%AF%91/

## Features

- **Side-by-side bilingual webpages**: Keeps every original paragraph intact with the translation directly underneath.
- **Sentence-matched YouTube dual subtitles**: Fetches the full transcript, merges cues into full sentences, and translates ahead of playback — including in Safari on iPhone.
- **App-level Live Subtitles & Conversation Interpreter**: On-device speech recognition with floating bilingual captions (iOS 26 / macOS 26).
- **Sentence review cards**: Sentences you actually stop and read can return on a spaced-repetition schedule.

## How to configure DeepSeek

1. Install BelliedMonkey Translator from the App Store, Chrome Web Store, or Firefox Add-ons.
2. Open **Settings → Translation Engine**.
3. Select **DeepSeek** from the built-in provider list.
4. Paste your DeepSeek API key from https://platform.deepseek.com/api_keys and choose `deepseek-chat` (recommended for low-latency webpage & subtitle translation).
5. Tap **Test Connection**. With your own key, requests go directly from your device to DeepSeek without passing through our servers.
```

---

## 5. `docs/belliedmonkey_translator/README_cn.md`

```markdown
# 大肚猴翻译（BelliedMonkey Translator）接入 DeepSeek 指南

**大肚猴翻译**是一款 GPL-3.0 完整开源的双语对照网页翻译与视频双语字幕工具，覆盖 **Safari（iPhone / iPad / Mac）**、**Chrome** 与 **Firefox**。

- **国际站**：https://belliedmonkey.cc/zh-CN/
- **中国大陆版官网**：https://belliedmonkey.com/
- **开源仓库**：https://github.com/belliedmonkey/belliedmonkey-translator
- **App Store（国际版）**：https://apps.apple.com/app/belliedmonkey-translator/id6787190032
- **App Store（中国大陆版）**：https://apps.apple.com/cn/app/id6789718038
- **Chrome 网上应用店**：https://chromewebstore.google.com/detail/ilnmffeejeohomjelipejdldhkjeoinf
- **Firefox 附加组件**：https://addons.mozilla.org/en-US/firefox/addon/%E5%A4%A7%E8%82%9A%E7%8C%B4%E7%BF%BB%E8%AF%91/

## 配置步骤

1. 在 App Store / Chrome / Firefox 安装大肚猴翻译。
2. 打开插件或 App 的「设置 → 翻译引擎」。
3. 在内置供应商中选择 **DeepSeek**。
4. 前往 https://platform.deepseek.com/api_keys 获取 API Key 并填入，模型选择 `deepseek-chat`（网页与双语字幕延迟最低）。
5. 点击「测试连接」通过即可使用。自带 Key 路径下，请求由你的设备直连 DeepSeek，不经过我们的服务器。
```
