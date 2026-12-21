# Show HN

**去处**：https://news.ycombinator.com/submit  ·  **时间**：周二–周四，美西 7–9 点
**规则**：标题以 `Show HN:` 开头；URL 填 GitHub 仓库（不是官网 —— HN 读者要看代码）；
正文（text）留空，第一条评论由作者自己写「为什么做它」。**不要**在标题里放形容词。

## 标题（≤ 80 字符，二选一）

```
Show HN: Open-source bilingual web/video translator for Safari iOS, bring your own LLM key
```
```
Show HN: BelliedMonkey – read, watch and talk in two languages (open source)
```

## URL

```
https://github.com/belliedmonkey/belliedmonkey-translator
```

## 作者第一条评论（发帖后立刻贴）

Hi HN. I built this because every "immersive" translator I tried on iPhone was a subscription
that routed page text through the vendor's server. I wanted the same reading experience —
original paragraph, translation right under it — with my own API key and nothing of the
author's in between.

What it does:

- Web pages: every paragraph keeps its original with the translation beneath it. Zero site
  selectors — the segmenter works from HTML semantics only, so most sites need no per-site code.
- Video and podcasts: dual subtitles (YouTube, Substack video, anything with a WebVTT/SRT
  track or a Podcasting 2.0 transcript). No transcript? It says so instead of guessing word by
  word — or, with a transcription key of your own, you tap to transcribe (Chrome and Firefox).
- Optional: sentences you actually read (not skimmed past) become review cards on a
  forgetting curve. Off by default, local unless you turn on sync.
- New in 1.11, in the iPhone/iPad/Mac app: Live Subtitles — bilingual subtitles for whatever
  the device is playing (a floating bar over any app on Mac, a picture-in-picture window on
  iPhone) — and a live conversation interpreter. On iOS 26 / macOS 26 the speech can be
  recognised on the device.

What it deliberately doesn't do: no ads, no subscription, no server of mine in the
translation path when you use your own key (browser extensions require no account; the iPhone/iPad/Mac
app signs in once on first launch to activate starter free credit and on-device speech packs). Translation goes straight from your browser to the
engine you picked (Google's free endpoint with no key, or OpenAI / DeepSeek / GLM / Qwen / Kimi / any
OpenAI-compatible endpoint including local Ollama with yours). Keys stay on device. The only thing it phones home with
is anonymous usage events (which features were used, never page content), and one switch turns
them off. The optional $0.20 starter credit I pay for is metered through a relay of
mine — that's the one path that sees your text, and it doesn't store it. GPL-3.0. Same codebase
ships to iOS/macOS Safari, Chrome, Firefox.

The hard part was Safari iOS: the extension's service worker goes permanently undefined
after the device locks, so every fetch lives in the content script; and YouTube's caption
endpoint is token-gated, so we let YouTube fetch it and read the URL back from the Resource
Timing API. Details in the README and docs/domain-design.md.

Happy to answer anything. Bugs and "it breaks on site X" reports are the most useful thing
you can give me.

## 常见追问的备答

- **"How is this different from Immersive Translate?"** — Same reading model. Differences:
  GPL-3.0 open source, no subscription, extensions need no account, and with your own key no server of ours in the
  translation path. They have more site adapters and a hosted plan; we have neither.
  Longer version with a table: https://belliedmonkey.cc/alternatives.html
- **"Why not just use Safari's built-in translation?"** — It replaces the page; this keeps
  both languages visible. Built-in also doesn't do subtitles.
- **"Free?"** — The tool is. Google's endpoint is free without a key but unreliable under load;
  an LLM engine costs whatever your provider charges (a Wikipedia article on DeepSeek is
  well under a cent; roughly $0.0004/page on a budget model). Numbers: https://belliedmonkey.cc/pricing.html
- **"Firefox on iOS?"** — Not possible; iOS only allows extensions in Safari.
