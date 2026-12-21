# r/languagelearning（也可改动词后发 r/LearnJapanese、r/ChineseLanguage、r/Spanish）

**规则要点**：r/languagelearning 允许自荐但要求「说明你是作者」且帖子本身有内容，
纯链接会被删。周一有「Tools & Resources」类主题时优先挂那里。**不要**同一天多个 sub 群发
—— Reddit 会按相同 URL 判 spam；隔一天一个。

## 标题

```
I made an open-source translator that shows both languages at once — web pages, videos, live subtitles for any app — and turns sentences you actually read into review cards
```

## 正文

I've been reading foreign-language news and watching YouTube in my target language for years,
and the thing that always broke my flow was switching: translate the page, lose the original;
read the original, keep a dictionary tab open. So I built the reading mode I wanted and
open-sourced it.

**What it does**

- Every paragraph keeps its original text, with the translation right under it in a
  different color. You read at your own pace and only glance down when you need to.
- YouTube (and any video/podcast with a transcript) gets dual subtitles — original on top,
  translation below, matched sentence by sentence.
- In the iPhone/iPad/Mac app, **Live Subtitles** put bilingual subtitles on whatever the device
  is playing — a podcast app, a streaming app, a video call — and a **conversation mode**
  transcribes and translates both sides of a face-to-face talk.
- If you turn it on, the sentences you actually read — not the ones you scrolled past —
  become spaced-repetition cards. Reading, listening, and writing tiers, read-aloud, notes.
  Off by default. Stays on your device unless you enable sync.

**What it costs**

The app and the extensions are free and GPL-3.0 open source. Google translation works with no key. If you want an
LLM (better with idioms and long sentences), you paste your own OpenAI / DeepSeek / Qwen /
GLM / Kimi key — or even a local Ollama endpoint — and pay your provider directly (roughly $0.0004 a page on a budget model). Nothing
goes through a server of mine with your own key. Browser extensions work with no account; the iPhone/iPad/Mac app signs in once on first launch to activate a small $0.20 starter credit I pay for and on-device speech packs (sync stays optional and off by default). It does send
anonymous usage events (which features you used, never page content); one switch turns them
off.

**Where**: iPhone/iPad/Mac (app + Safari extension, one App Store listing), Chrome, Firefox.
Links in the first comment so this doesn't get filtered.

I'd honestly rather hear what's wrong with it than what's right. Which sites break? Which
language pairs read badly? I'm the only developer, and the fixes usually ship within days.

## 第一条评论（链接）

App Store: https://apps.apple.com/app/belliedmonkey-translator/id6787190032
Chrome: https://chromewebstore.google.com/detail/ilnmffeejeohomjelipejdldhkjeoinf
Firefox: https://addons.mozilla.org/en-US/firefox/addon/%E5%A4%A7%E8%82%9A%E7%8C%B4%E7%BF%BB%E8%AF%91/
Source: https://github.com/belliedmonkey/belliedmonkey-translator
