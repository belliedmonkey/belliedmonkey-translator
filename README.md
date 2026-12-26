<h1 align="center">BelliedMonkey Translator</h1>

<p align="center">
  <b>Read the world's web — both languages at once. And actually remember it.</b><br>
  Bilingual pages, dual subtitles for video and podcasts, and live subtitles for anything your Mac or iPhone plays.<br>
  A live interpreter for face-to-face conversations, in the app.<br>
  Sentences you actually read become review cards — on your phone too, if you turn on sync.<br>
  Bring your own LLM key, and no server of ours is in the translation path.
</p>

<p align="center">
  <a href="https://github.com/belliedmonkey/belliedmonkey-translator/actions/workflows/test.yml"><img alt="tests" src="https://github.com/belliedmonkey/belliedmonkey-translator/actions/workflows/test.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/badge/license-GPL--3.0-blue"></a>
  <a href="https://belliedmonkey.cc"><img alt="website" src="https://img.shields.io/badge/site-belliedmonkey.cc-c67139"></a>
  <a href="https://belliedmonkey.cc/discord"><img alt="discord" src="https://img.shields.io/badge/chat-Discord-5865F2"></a>
  <a href="https://github.com/belliedmonkey/belliedmonkey-translator/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/belliedmonkey/belliedmonkey-translator?style=social"></a>
</p>

<p align="center">
  <b>English</b> · <a href="README.zh-CN.md">简体中文</a>
</p>

<!-- BEL-153 first screen: install CTAs + store deep links + star path (above the fold) -->
<p align="center">
  <a href="https://apps.apple.com/app/belliedmonkey-translator/id6787190032"><img alt="Download on the App Store" src="https://img.shields.io/badge/App%20Store-iPhone%20·%20iPad%20·%20Mac-000000?logo=apple&logoColor=white"></a>
  &nbsp;
  <a href="https://chromewebstore.google.com/detail/ilnmffeejeohomjelipejdldhkjeoinf"><img alt="Add to Chrome" src="https://img.shields.io/badge/Chrome-Add%20extension-4285F4?logo=googlechrome&logoColor=white"></a>
  &nbsp;
  <a href="https://addons.mozilla.org/en-US/firefox/addon/%E5%A4%A7%E8%82%9A%E7%8C%B4%E7%BF%BB%E8%AF%91/"><img alt="Add to Firefox" src="https://img.shields.io/badge/Firefox-Add%20extension-FF7139?logo=firefoxbrowser&logoColor=white"></a>
</p>
<p align="center">
  <a href="https://belliedmonkey.cc/#install"><b>Install guide →</b></a>
  ·
  <a href="https://belliedmonkey.cc"><b>Website</b></a>
  ·
  <a href="https://apps.apple.com/cn/app/id6789718038"><b>中国大陆 App Store</b></a>
  ·
  <a href="https://belliedmonkey.cc/benchmarks"><b>BM-Bench v2 Live</b></a>
  ·
  <a href="docs/benchmarks.md"><b>Benchmarks Doc</b></a>
  ·
  <a href="docs/evaluations.md"><b>Evaluations</b></a>
  ·
  <a href="https://github.com/belliedmonkey/belliedmonkey-translator"><b>★ Star this repo</b></a>
</p>

<p align="center">
  <img src="docs/media/app-live-subtitles.gif" alt="Live Subtitles / listening translation on iPhone: a picture-in-picture window floats over another app, stacking each spoken sentence with its translation — the English translation in bold, the Chinese original beneath it." width="27%">
</p>
<p align="center"><sub><b>Listening translation (Live Subtitles):</b> point the app at whatever is playing and bilingual captions float in a picture-in-picture window. <a href="https://belliedmonkey.cc/#app-preview">Watch the 30-second preview →</a></sub></p>

<p align="center">
  <img src="docs/media/hero-bilingual.gif" alt="A Wikipedia article: tap the floating button and every paragraph keeps its original text with the translation right beneath it, in a distinct colour." width="720">
</p>
<p align="center"><sub>One tap on the floating button. The original stays; the translation goes underneath.</sub></p>

<p align="center">
  <img src="docs/media/review-phone.gif" alt="On a phone: the review page shows a sentence captured from the article, you pick the right translation, grade how well you remembered it, and the next card comes up." width="27%">
  &nbsp;&nbsp;
  <img src="docs/media/review-mac.gif" alt="The same review session on a Mac: the card, the four grade buttons with their next-review intervals, and the following card." width="66%">
</p>
<p align="center"><sub>Sentences you actually read come back as review cards — on your phone or on your Mac.</sub></p>

---

## Install

Install from a store — building from source is for contributors, not for using it.

| Platform | |
|---|---|
| **iPhone · iPad · Mac** (app + Safari extension) | [**App Store**](https://apps.apple.com/app/belliedmonkey-translator/id6787190032) — one app record covers all three; iOS 16.4 / macOS 13.3 or later |
| **Chrome · Edge** (desktop) | [**Chrome Web Store**](https://chromewebstore.google.com/detail/ilnmffeejeohomjelipejdldhkjeoinf) — or skip the store-review lag and grab the [**latest ZIP**](https://github.com/belliedmonkey/belliedmonkey-translator/releases/latest/download/belliedmonkey-translator-chrome.zip); steps below |
| **Firefox** (desktop · Android) | [**Firefox Add-ons**](https://addons.mozilla.org/en-US/firefox/addon/%E5%A4%A7%E8%82%9A%E7%8C%B4%E7%BF%BB%E8%AF%91/) |
| **Mainland China** | A separate edition, [**大肚猴翻译**](https://apps.apple.com/cn/app/id6789718038), with mainland engines only — site at [belliedmonkey.com](https://belliedmonkey.com/) |
| **iPhone Chrome / Firefox** | Not possible — iOS forbids browser extensions outside Safari. This is a platform rule, not a gap in this project |

Then open the extension's settings and pick a translation engine. Nothing else is required.

> **Zoom / Microsoft Teams / Google Meet on Mac?** If you need bot-free live bilingual subtitles and simultaneous earbud voice interpretation for live meetings on Apple Silicon Mac, check out our sibling native Mac app [**SideEar**](https://sideear.com/?utm_source=belliedmonkey&utm_campaign=oss_readme).

Using it? Tell me what for, or what to change — [come say so on Discord](https://belliedmonkey.cc/discord), or [open a thread](https://github.com/belliedmonkey/belliedmonkey-translator/discussions). Any language.

<details>
<summary><b>Installing the ZIP directly (Chrome / Edge)</b></summary>

Chrome Web Store review can lag a version behind; the [latest ZIP](https://github.com/belliedmonkey/belliedmonkey-translator/releases/latest/download/belliedmonkey-translator-chrome.zip) is always the newest release, built from the same source submitted to the store. Illustrated guide: [belliedmonkey.cc/#install](https://belliedmonkey.cc/#install).

1. Unzip the download. You get a folder — keep it; Chrome runs the extension from that folder.
2. Open `chrome://extensions` (`edge://extensions` on Edge) and switch on **Developer mode** in the top corner.
3. Click **Load unpacked** and pick the unzipped folder.
4. Pin the icon from the puzzle menu 🧩. Direct installs don't auto-update — grab new versions from [Releases](https://github.com/belliedmonkey/belliedmonkey-translator/releases), or use the store build for automatic updates.

</details>

<details>
<summary><b>Building from source</b></summary>

Zero dependencies — no `npm install`. Node.js ≥ 16.

```bash
node build.js                     # Chrome / Safari  → dist/  + belliedmonkeytranslator.zip
node build.js firefox             # Firefox          → dist-firefox/ + .xpi
node build.js --flavor china      # China flavor     → dist-china/
```

Load `dist/` via `chrome://extensions` → Developer mode → Load unpacked.

For Safari you additionally need macOS with a full Xcode install:

```bash
bash build-safari.sh                  # generates the iOS Xcode project
bash build-safari.sh global macos     # …or the macOS one
BUILD_NUMBER=11 bash build-safari.sh global macos   # explicit build number for uploads
```

In Xcode: set your Team on **both** targets → select your device → Run. Then on the phone,
**设置 → Safari → 扩展** and allow access to all websites.

Two things that surprise people: an app installed with a free Apple ID **expires after 7
days** (re-run from Xcode to renew), and on macOS the *Allow Unsigned Extensions* switch
**resets every time Safari restarts**. Neither applies to a store install.

`build-safari.sh` re-applies version, bundle id, display name and the Info.plist keys on
**every** run. That is deliberate: `safari-project*/` is gitignored local state, so without
re-applying it drifts silently ([#51](https://github.com/belliedmonkey/belliedmonkey-translator/issues/51)).

</details>

---

## What's new (1.23.6)

- **App view exclusivity & modal polish**: switching between Home, Listen, Live captions, Docs, Review, and Settings always keeps one active screen (jumping from the exhausted-credit prompt in Listen to Settings opens Settings cleanly and returns cleanly); dark-mode canvas, modal accessibility, Picture-in-Picture layering, and system TTS voice filtering are fixed.
- **Conversation & Live captions (requires iOS 26 / macOS 26)**: added native mic-mute echo suppression and push-to-talk side isolation, Live captions duplicate/revision deduplication and same-language pass-through, macOS floating bar width stability, iPhone background 4:5 PiP language detection on CPU, English free-credit natural voice (`Jennifer`), and improved utterance rescue. Live interpretation is still being refined; this release does not claim it is finished.
- **Webpage, YouTube & Document reader**: improved webpage paragraph segmentation (`DomSegmenter`) and single-owner retry, desktop YouTube split control pill and fullscreen subtitle overlay, and structured Markdown rendering in Document reader (headings, quotes, and zero-overflow code blocks).
- *(Includes all 1.23.5 changes for App Store builds, as 1.23.5 was folded into 1.23.6 before App Store submission.)*

## What's new (1.23.5)

- **Free-credit receipt**: after the app silently claims your free credit for the first time, it shows a receipt with two choices, “Start first Listen” and “Start first Live captions”. Picking one starts a one-time companion that ends after your first successful translation. The receipt does not turn on the microphone by itself; the usual device and microphone confirmation still comes first.
- **OpenRouter reasoning for translation**: in the engine’s Advanced parameters, “Use reasoning when translating” is off by default. Models that let you turn reasoning off have it turned off; models that require reasoning are set to the lowest reasoning effort. You can turn it back on.
- **Max translation output tokens**: you can set the maximum number of output tokens for translation. The default is 2000, and you can enter 16–32000 or pick 2048 / 4096 / 8192.
- **Custom translation prompt**: you can add your own instructions to the translation request, for example to keep names and proper nouns unchanged or to set a reading style. It is blank by default.
- **Free credit used up**: the stop card has two buttons: “View credit”, which opens the free-credit card, and “Enter your own key”.

## What's new (1.23.4)

- **First-launch language packs**: if the first download fails, you can enter the app now and finish the packs later.
- **Free credit**: a failed claim no longer shows “quota used up”; a dropped network or a timeout asks you to retry.
- **Sign-in**: if Sign in with Apple fails, you can retry or use email / Google instead.
- **Error messages**: translation failures are more precise and split by cause.
- Own-key tokens and free-credit tokens stay isolated.

## What's new (1.23.3)

- **Merged back the user-visible surfaces already shipped on 1.23.2-intl**: the Thai speech route with a key kept on this device, the caption desk and Split View caption layout, and the Duo home cards.
- **BEL-197 / 198 / 199 / 212**: the default-browser setup prompt, the Mac login and settings layout at ≥720 px, the Mac onboarding, document and podcast layouts at ≥720 px, and the settings sidebar **Done** action back to the home screen.
- **Quota and live-subtitle defaults**: switching back to a language whose packs are already cached now clears the “quota full” card right away. Subtitle video language now starts at Auto.
- **Mac settings and listen row**: in wide windows the subtitle and language row stays on one line; Settings has a Back control that returns to the previous page, while Finish still closes Settings.
- **iOS Settings**: the first screen is a quota card plus five groups (language, speech & review, features, account & data, about); deeper items live on subpages.
- **Sign-in**: pressing Return on the email field sends the code.
- **Own key vs free credit**: tapping “use your own key” on the quota card opens one-tap setup in the app (it does not jump to OpenAI). While free credit is in use, one-tap setup is hidden; one-tap setup has a control to switch back to free credit.
- **Account switch**: switching accounts no longer keeps the previous account’s exhausted credit token.
- Live interpretation is still a work in progress; this release does not claim it is finished.

## What's new (1.23.2)

- On the China edition, free-quota translation is restored. Live subtitles and conversation Chinese translations had been failing on every line because the relay address built into the app was no longer valid; the app now uses the new relay, so those translations work again.

## What it does

<p align="center">
  <img src="docs/media/shot-page.png" alt="A web page on iPhone: every paragraph keeps its original text with the translation directly beneath it" width="30%">
  <img src="docs/media/shot-subtitles.png" alt="A video with the original subtitle above and the translation below, matched sentence by sentence" width="30%">
  <img src="docs/media/shot-review.png" alt="A review card built from a sentence read earlier, with read, listen and write tiers" width="30%">
</p>
<p align="center">
  <img src="docs/media/shot-live.png" alt="Live Subtitles: bilingual captions over whatever the device is playing, in a picture-in-picture window above another app" width="30%">
  <img src="docs/media/shot-talk.png" alt="Conversation · live interpreter: each side's sentences transcribed and translated as they speak, sorted by speaker" width="30%">
  <img src="docs/media/shot-docs.png" alt="Document translation: a PDF read one page at a time, each paragraph with its translation beneath" width="30%">
</p>

At a glance:

- **Bilingual web pages** — the original stays in place, the translation appears directly beneath it
- **Live Subtitles (app)** — bilingual subtitles for whatever your device is playing. On Mac, a floating bar above every window, full-screen video included (macOS 14.4 or later); on iPhone, a picture-in-picture window over any app, from what plays through the speaker
- **Quick Translate (Mac app)** — select text in any app and press a shortcut, or use the right-click Services menu; type a sentence; or drag a box around anything on screen that cannot be selected (images, video frames, scans). The translation appears in a small panel next to the pointer without taking focus from the app you are in. On-screen text is recognised on your Mac. Shortcuts are configurable; it lives in the menu bar and can be turned off
- **System translation (iPhone / iPad app)** — set BelliedMonkey Translator as the Default Translation App under Settings › Apps › Translate, then select text in any app and tap Translate: the sheet that opens is ours, translating with the engine you configured. Requires iOS or iPadOS 18.4 or later
- **Conversation · live interpreter (app)** — both people speak freely; each sentence is transcribed, translated and can be read aloud. On iOS 26 / macOS 26 speech can be recognised on the device (no audio leaves it), with only the text sent to your translation engine, and read aloud by an offline voice model
- **Thai listen & translate (1.21.2, international)** — in Conversation / live interpreter, microphone audio now reaches speech recognition reliably for Thai (Grok STT). The China edition still peels Grok.
- **Dual subtitles** for YouTube, x.com video and podcasts, merged into whole sentences and translated ahead of the playhead
- **AI transcript subtitles** for media that has no captions at all, using your own transcription key (nothing is transcribed unless you tap the button)
- **Review & Chunk learning** from the sentences you actually read — defaults to **Chunk mode** (pick 2–3 natural chunks per day, organize by real-life scenes, active recall with one-tap foreign masking, `0.8×` slow shadowing & 5-rep loop, App Podcast Radio by scene, optional BYOK 4-category chunk breakdown with playable synonyms, local in-memory micro-output recording & 4-week monologue wall), with one-tap switching back to **Standard SRS** (read / listen / write tiers, zero loss of progress); capture is off by default
- **Bring your own key** — any OpenAI-compatible endpoint, or a free Google channel with no key
- **No account required**; multi-device sync is optional; only anonymous usage events, and one switch turns them off
- **Safari on iPhone, iPad and Mac, Chrome and Firefox** — one codebase, six store surfaces
  (Apple iOS and macOS × international and China editions, plus the Chrome Web Store and
  Firefox Add-ons)
- **Free, GPL-3.0**; after sign-in, an optional $0.20 free credit paid for by us
- **Document translation** — upload a PDF, Word file or image (scanned pages via your own multimodal engine) and read it bilingually, one page at a time; sentences you read can join your review deck (capped per page and per document)
- **Agent plugins (1.22.0)** — Codex and dsh can drive the translator through a local MCP server (stdio). The seven actions match the app: readiness check, setup, live subtitles, page translation, video captions, study capture, and explain or drill. Sensitive actions ask you to confirm on this device first. A remote MCP is deployed for the connect flow (see Agent plugins below); it orchestrates only — page, subtitle and microphone work stays on this device.
- **What’s new (1.22.3)** — On the Safari extension, translation of the rest of a page, or the remaining subtitle lines, stops as soon as a failure is final: the free credit is used up (`credit_exhausted`), the credit pool is unavailable (`grant_unavailable`), the model is not on the free list (`model_not_allowed`), or the API key is rejected (`auth`). Chrome and Firefox use that same stop. A timeout pauses only after five failures in a row. An ordinary HTTP error, a network error, or a rate limit (429) stays a retry on that line and is not treated as an invalid key. Agent actions that need confirmation still ask you on this device. When a coding host drives the translator through MCP, you can pay with the host's subscription, or with that host's own key, for page translation, video subtitle translation, and explain or drill, on the China and international editions. The app records first-listen steps — permission, start, failure, and whether translation began — to improve listening. Those steps include no audio and no words. While language packs download, one progress bar shows the overall percent and an approximate size. When that download finishes successfully, the pack screen closes on its own: first run returns home, and a download started from Settings returns to Settings. Settings includes a Language packs & speech block for pack and speech status. On the pack screen, Choose languages says to select the languages you want to listen and translate, and Downloading says you can switch away and come back when it finishes. Switching between one-tap and per-engine setup asks you to confirm first, so the setup you are not using is not overwritten without asking. In listen and translate, the sentence list shows the newest sentence on top.
- **What’s new (1.23.1)** — On Mac, the app home now puts Conversation · live interpreter and Live Subtitles side by side once the window is at least 720 pt wide: two equal-height cards instead of two full-width ones. Each card’s action is a single-language label that hugs its text at the card’s bottom-right; the fixed English line now sits under the title. The dark app chrome uses the design pack’s warmer brown-black; the extension pages keep the shared palette. On Mac, Settings can connect this device to an assistant you have already set up: it asks for confirmation on this device before it registers the Mac as reachable, and a deep link or MCP call that wants to open setup now asks on this device first. That confirmation says only that it opens the Settings page — it does not open the microphone, read the page, or write the study library.
- **What’s new (1.22.4)** — On the China edition, anonymous usage events now use the same set as the international edition: which features you used, and whether the free credit was claimed or used up. Never page content, never audio, and never the words. Events stay on our in-country server. One switch turns them off, the same as on the international edition.

**Bilingual pages.** Every paragraph keeps its original text, with the translation directly
beneath it in a distinct colour. No tab switching, no losing your place. The translation
inherits the original's font, size, weight and alignment — only the colour differs — and
re-measures when the window resizes, so it never breaks out of the column it belongs to.

**Dual subtitles for video.** The full transcript is fetched **once, up front**, merged into
whole sentences, and translated **ahead of the playhead in a 60-second sliding window**.
Because the work runs ahead of playback, translation latency is invisible — you get matched
whole-sentence pairs, never word-by-word fragments, and no stutter even with a slow model.

**Dual subtitles for podcasts and audio.** The same engine, with no video frame at all:
a viewport-anchored overlay tracks the audio clock.

**Any LLM you want, or none.** Transport is keyed by request *format* rather than by vendor —
Google and OpenAI-compatible chat completions / responses — so any
endpoint speaking one of those shapes works, including your own. (A fourth shape,
OpenAI-compatible *responses*, is implemented but no built-in engine uses it; it is
reachable only by typing an address whose path ends in `/responses`.) You give it the **complete endpoint URL** and that exact address is
what gets requested; nothing is appended. The path you write is also what picks the
request shape, so one host serving two of them is a matter of typing a different address. The list of built-in engines
lives in the extension's settings page; the single source of truth in this repo is
[`build/providers.config.js`](build/providers.config.js), and it is deliberately not
duplicated here — every copy of it is one more thing that goes stale.

---

## Agent plugins (Codex · dsh · MCP)

From **1.22.0**, a coding agent on your machine can call BelliedMonkey Translator through MCP.

- **Hosts.** Codex (`codex mcp add`, or project config `.codex/config.toml`) and dsh (`agent/hosts/dsh/`). Both start the same local stdio server, named `belliedmonkey`.
- **Actions.** Seven, and the names match the app contract: `ready.check`, `open_setup`, `start_live_subtitles`, `translate_page`, `translate_video_captions`, `capture_to_study`, `explain_or_drill`.
- **Confirm on this device.** An action that touches the page, captions, live audio, or study material shows a confirm card first. Cancel returns `cancelled`.
- **Your own key on the host (1.22.3).** That confirm card stays on this device. The host can run the tools with your own API key, or with the subscription or key already set in that host, on both the China edition and the international edition. The free credit is an optional fallback, not a requirement.
- **Connect this Mac (1.23.1).** On Mac, Settings → Account has “连接此设备到助手”. It asks for confirmation on this device, then registers this Mac as reachable with the assistant you already connected; it sends no page content and no files, and it does not open the microphone. A deep link or MCP call that wants to open setup also asks first, and its card says only that it opens the Settings page.
- **Local first, remote for pairing.** Stdio on this Mac or PC is the day-to-day path. A remote MCP service is deployed at `https://mcp.belliedmonkey.cc/mcp/v1` (international) and `https://mcp.belliedmonkey.com/mcp/v1` (China) for the connect flow. It orchestrates; it does not translate, read the page, or open the microphone itself — those side effects stay on this device. It is not a store-listed cloud MCP, and it is not the inference gateway (`bt-relay`), which is a separate hosted service.
- **Setup.** Developer steps are in [`agent/hosts/README.md`](agent/hosts/README.md). To use it, install Codex or dsh, point it at this repo's launcher, then ask the agent to translate a page or start live subtitles.

---

## Supported sites

Most of the web needs no per-site code: the segmenter uses only standard HTML semantics and
has **zero site selectors**. What follows is the awkward 20% — sites whose markup defeats the
general rules, or whose media needs a transcript path of its own.

| Site | Page text | Video subtitles | Audio subtitles |
|---|:---:|:---:|:---:|
| **YouTube** — incl. `m.youtube.com`, `youtube-nocookie.com` embeds | generic | ✅ | — |
| **x.com / twitter.com** | ✅ de-cluttered | ⚠️ needs a real caption track | — |
| **Substack** — incl. custom domains | ✅ | ✅ video posts | ✅ |
| **Spotify** — episode pages | generic | — | ⚠️ fragile |
| **Wikipedia** — and any page with a data table | ✅ incl. infobox cells | — | — |
| **Apple Podcasts (web)** · **小宇宙** | generic | — | ❌ impossible |
| **Anything else** | ✅ | — | ✅ if the page has a transcript |

**generic** — works through the general rules, with no site-specific code.
**⚠️** — see [Known limitations](#known-limitations).
**❌ impossible** — those two sites expose no timed transcript anywhere on the web, so there is
nothing to translate. They fall back to page text.

"Anything else" is not a hedge. Any page carrying a WebVTT/SRT file or a `<track>`, and any
podcast publishing a Podcasting 2.0 `<podcast:transcript>`, gets subtitles with no adapter at
all. Web components are handled too — open shadow roots are traversed, which is why sites
that keep their content in custom elements work without special-casing.

### Adapted sites don't regress

Two mechanisms, each covering half of that promise:

- **Page text and layout** — every site-specific layout fix ships with a new regression
  fixture distilled from that site's minimal markup pattern, and **that fixture must fail
  before the fix**, with the red run recorded in the issue. Pre-existing fixtures are never
  edited to accommodate a new one. 45 fixtures today, run against a real headless Chrome.

  Worked example, issue #59: on Wikipedia the translations inside a floated infobox became an
  extra table column, doubling the table's width and collapsing the prose beside it to ~115px.
  The fix is generic — no hostname or selector entered the segmenter — but Wikipedia now has a
  fixture of its own, so that page cannot silently break again.
- **Video and audio subtitles** — once a device or browser is adapted it is **permanently
  added to the verification matrix** and exercised on every future change, during actual
  playback. Subtitles are deliberately *not* covered by the layout fixtures; that gate is
  scoped to renderer logic in Chromium and says so.

The rules are written down in [`docs/verification-spec.md`](docs/verification-spec.md), not
just practised.

---

## Why bring your own key

- **No server of ours in the translation path — with your own key.** Those requests go from
  your browser straight to the provider you chose. There is nothing in between to log, store,
  or resell — because there is nothing in between. (Sync and anonymous usage events do use a
  server of ours; both are described under [Privacy](#privacy), and neither ever sees what you
  translate. The optional **free credit** is the one path that does route your text through us —
  see [Privacy](#privacy).)
- **Your key stays local.** It lives in `chrome.storage.local` and never leaves your device.
- **You control the cost.** Which engine, which model, how much you spend — all yours. A free
  engine is available if you'd rather not configure anything, though a real model is
  noticeably better.
- **Auditable.** Every claim above is a line of source you can read. That is the point of
  publishing it.

On **iPhone and iPad this works exactly as it does on desktop**, which is harder than it
sounds and is why the architecture looks unusual. See
[Safari iOS, and why the service worker does nothing](#safari-ios-and-why-the-service-worker-does-nothing).

---

## Benchmarks & Engineering Proof (`BM-Bench v2`)

> **We benchmark every user-facing feature across 12 orthogonal tracks — never blended into a composite score — and publish every model we reject and every production bug our benchmarks caught.**
> Live interactive dashboards: [**`belliedmonkey.cc/benchmarks`**](https://belliedmonkey.cc/benchmarks) (Global) · [**`belliedmonkey.com/benchmarks`**](https://belliedmonkey.com/benchmarks) (China edition) · Full hub & reproduction guide: [**`docs/benchmarks.md`**](docs/benchmarks.md) · Master archive: [**`docs/evaluations.md`**](docs/evaluations.md) · Launch write-ups: [**`docs/growth/bench-launch-kit/README.md`**](docs/growth/bench-launch-kit/README.md).

<p align="center">
  <img src="bench/results/charts/bm-bench-wins.svg" alt="BM-Bench Measured Before-vs-After Engineering Wins" width="840">
</p>

### 12-Track Full-Stack Suite (`BM-Bench v2` · `compositeScore === null` · `$0.00` Free Credit Spend)

| Track | Scope | Measured Highlights (`self-measured`) | Evidence |
|---|---|---|---|
| **`M1` / `M2` / `M2b`** | Live API params, 9-model Pareto & Real-SA Non-FLEURS | **79 live probes / 16 hosts** (`glm-4.6` `68.9s → 4.2s`, `16.6×`); **M2** (`972` calls, `$0.94` BYOK, **40-item blind calibration `draft-derived-human-approved`: `90.0%` dual agree / `87.5%` defect recall**): `deepseek-v4-flash` ties #1 `P_PAGE` (`98.1%`, `979ms`, `$0.0045/10k`) & #1 `P_SEG` (`100%`), `qwen3.8-flash` `96.3%` at `$0.0011/10k`; **M2b Real-SA v2** (`16` zero-FLEURS items via real on-device Apple `SpeechAnalyzer`): `gemini-3.7-flash` `93.8%` > `qwen3.8-max` `87.5%` > `qwen-plus` `81.3%` > `deepseek-v4-flash` `75.0%` (`717ms`), collapsing Phase 1's `+33.4pp` FLEURS gap to `+6.3pp` | [`M2 Report`](docs/qa/experiments/bm-bench-m2-mt-pareto-20261216/REPORT.md) · [`M2b v2`](docs/qa/experiments/bm-bench-r2-subtitles-20261216/REPORT.md) · [`docs/model-recommendations.md`](docs/model-recommendations.md) |
| **`M3`** | ASR / VAD / LID noise ladder | `68` clips (`1,775s`, RMS-verified `Clean → 20/10/5 dB` `±0.00 dB`) × `8` engines: `$0` Apple SA `218ms` P50 (`38.8 MB` RSS, `>10m` `0` disconnects); `gpt-4o-mini-transcribe` leads EN noise (`2.41%` flat to `5 dB`), `qwen_asr` leads ZH (`0.00% → 2.29%`), `qwencloud_asr` `650/756ms` P50/P90; caught `gemini_transcribe` dual prod bugs (`0 → 11,374` chars fixed in `BEL-402`) | [`M3 Report`](docs/qa/experiments/bm-bench-m3-asr-20261216/REPORT.md) · [`BEL-402`](docs/qa/experiments/bel402-405-wave1-bugfixes-20261216/REPORT.md) |
| **`M4` + `AI-MOS`** | Full-dimension TTS + dual cross-vendor blind AI-Audio MOS | `24` Track-S sentences × `6` channels + **`44` tracks / `36` A/B pairs** judged by `google/gemini-3.7-flash` + `xiaomi/mimo-v2.6-pro` (`0/6` vendor overlap, `ρ=0.6819 / r=0.7878`, channel vs RT-ASR **`ρ=1.0000`**, **`mosHumanReview=0`** honestly disclosed): DashScope CN `qwen3-tts-flash` **`3.944`** > QwenCloud `3.790` > `$0` `macOS AVSpeech` **`3.594`** (`80.77%` A/B win, `412ms` TTFA) > `gpt-audio-mini` `3.500` (`3.821` ex-hallucination); caught QwenCloud Singapore `54.2% → 100.0%` HTTP 400 (`BEL-406`) & `gpt-audio-mini` chat replies (`BEL-388`/`BEL-406`) | [`AI-MOS Report`](docs/qa/experiments/bm-bench-m4-ai-mos-20261217/REPORT.md) · [`BEL-406`](docs/qa/experiments/bel406-tts-investigation-20261217/REPORT.md) |
| **`M5`** | Dedicated MT × Streaming SimulMT / S2S | `M5a` (`24` CC0 items × `6` pairs × `8` live models): `deepseek-v4-flash` (`95.8%`, `362ms`, `4/4` `zh-TW`), `qwen-mt-flash` (`335ms`, `$0.0019/10k`, `4/4` `zh-TW`), `doubao-seed-translation-250915` rejected (`0/4` `zh-TW`, `4200 → 420`); `M5b`: on-device SA cascade `$0.024–$0.056/hr` & `100%` 15m survival vs rejected `Gemini 4 Live` (`$1.51/hr`, `0%` >10m) | [`M5 Report`](docs/qa/experiments/bm-bench-m5-simul-20261217/REPORT.md) · [`models/README.md`](models/README.md) |
| **`R1`** | Realtime Listen E2E (`Audio → TTS → EchoGate`) | Physical iPhone (`DIAG_SYMS=0`, 4 rounds): `dup 0.00%`, `drop 4.08% → 0.76%`, `badCut 5.26% → 0.00%`, `fallback 10.53% → 1.33%`, `abbr2 1/4 → 4/4`; stage attribution (`qwen-plus` / `qwen3.7-plus` `85.7%`/`84.2%` noisy repair, `deepseek-v4-flash` `1,155ms` MT P50), 4-layer echo gate `6/6` (`0/8` leaks), `15m` endurance `150/150` rows (`0` leaked timers), Thai overlap fixed `0/2 → 2/2` (`BEL-409`) | [`R1 Report`](docs/qa/experiments/bm-bench-r1-listen-20261216/REPORT.md) · [`Wave 2 Fixes`](docs/qa/experiments/bm-bench-wave2-bugfix-rebench-20261217/REPORT.md) |
| **`R2`** | Realtime Subtitles E2E (kept separate from `R1`) | Real on-device Apple SA + `MTUtteranceFinalizer` (`BEL-407`/`BEL-408`): `15/8 dB` forced cuts **`100% → 0.0%`**, Clean/15/8 dB EN WER **`18.1/26.8/29.3% → 4.82/7.32/9.76%`** (matching batch), E2E dual-judge pass **`10% → 85%` (`+75pp`)**, blank-bar flashes **`79/284 → 0/0`**, `15.26m` endurance `0` drops (`RTF 0.0237`, `59.6 MB` RSS) | [`R2 Report`](docs/qa/experiments/bm-bench-r2-subtitles-20261216/REPORT.md) · [`Wave 2 Fixes`](docs/qa/experiments/bm-bench-wave2-bugfix-rebench-20261217/REPORT.md) |
| **`L1`** | Learning, AI Sentence Notes, FSRS & 50 MB Sync | `6` sub-modules (`humanAuditCount=0`): alignment **`95.31%`** (`0/64` corrupt, `BEL-403`), `BAN-30` byte-identical sink; `144` live AI-notes cards (`100%` JSON, `0/36` Safari `und` errors, independent `notesProvider`/`notesModel` recs: `deepseek-v4-flash` `1,682ms` / `$0.164/1k` / `75.0%` strict, `qwen3.8-max` `87.5%`, `qwen3.8-flash` `$0.040/1k`; `18/18` archived non-verbatim samples verified benign frames/lemmas); FSRS ease-hell **`16 → 2`** `Good` reps & 180d due peaks **`-86.3%` to `-97.0%`** (`BEL-404`); driving podcast `100%` cache hit; **50 MB quota progress-only sync proved in TLA+ across `537,751` distinct states** (6 invariants + `111,760` mixed 2-card quota states, `BEL-406`) | [`L1 Report`](docs/qa/experiments/bm-bench-l1-learn-20261216/REPORT.md) · [`BEL-403/404`](docs/qa/experiments/bel403-404-learn-fixes-20261216/REPORT.md) · [`formal/learn-sync/`](formal/learn-sync/LearnSync.tla) |
| **`D2`** | Documents, 7-engine OCR & long-doc terminology | `20` frozen images × `7` OCR engines (`$0` Apple Vision `.accurate` `166ms`, `qwen3.5-ocr` `0.23%` EN WER / `0%` entity err / `$0.40/1k pp`, `gpt-5-mini` `0.36%` CJK CER); `BEL-338` glossary A/B **`+77.8pp`** Ofsted / **`+21.4pp`** ZH; fixed Chrome ZH tagged PDF **`61.5% → 100.0%`**, Apple Vision 2-col EN WER **`74.9% → 2.25%`**, untagged 2-col PDF ZH **`16.7% → 100.0%`**, CN `qwen` vision (`BEL-429`/`BEL-430`) | [`D2/Q1 Report`](docs/qa/experiments/bm-bench-d2-ocr-quick-20261217/REPORT.md) · [`Wave 3 Fixes`](docs/qa/experiments/bm-bench-wave3-bugfix-rebench-20261217/REPORT.md) |
| **`Q1`** | Mac Quick Translate & iPhone System Extension | Mac Quick live first-char P50 `296ms`, `100%` save-to-review; atomic isolated pasteboard **`7/10 → 10/10`** (`16 MiB` budget + zero-wipe guard on `17/18 MiB` overflow, `BEL-430`); iPhone `ExtEngine.js` chunked up to `16,237` chars with **`0` silent truncations** (`3/4 → 4/4`, `BEL-429`) | [`D2/Q1 Report`](docs/qa/experiments/bm-bench-d2-ocr-quick-20261217/REPORT.md) · [`Wave 3 Fixes`](docs/qa/experiments/bm-bench-wave3-bugfix-rebench-20261217/REPORT.md) |
| **`W2`** | Webpage quality, `UX-13/14` & 5-source media | **45/45** real headless Chrome layout fixtures (`0` per-site selectors); adaptive dark-mode contrast **`2.90:1 → 9.52:1` AAA** (`BEL-405`); `.katex-html` leak eliminated & `UX-13/14` **`86.7% → 100.0%`** (`30/30`, tech-term leaks `4/4 → 0/4`, `BEL-431`); 5-source media 60s pre-translation **`100%`** steady hit, `0` silent drops | [`W2/UX2 Report`](docs/qa/experiments/bm-bench-w2-ux2-20261217/REPORT.md) · [`Wave 3 Fixes`](docs/qa/experiments/bm-bench-wave3-bugfix-rebench-20261217/REPORT.md) |
| **`UX2`** | App UI responsiveness RT & native footprint | Tier 0+1 `12/16` cells (`$0`): Tier 0 1× **`74/74 OK` (`0` jank)**, Mac Settings **`185ms → 34ms` (`5.4×`)**, `tts-probe` **`1,400×`**, Keychain **`1,270×`** (`main=0`); Tier 2 Mac `9` native stages (Apple SA `19.6 MB`, Piper `259–304 MB`, Kokoro `490 MB` / `RTF 0.74`) & `1,800s` endurance (`0` leaked timers; 4 physical USB cells & battery/thermal honestly `pending`) | [`RT Report`](docs/baselines/app-rt-before-after.md) · [`W2/UX2 Report`](docs/qa/experiments/bm-bench-w2-ux2-20261217/REPORT.md) |
| **`C1`** | Competitive 5-workflow matrix (`C1.1–C1.5`) | Strict 3-lane provenance (`self-measured` / `verified-product-spec` / isolated `vendor-reported`, zero fabricated competitor scores): `C1.1` real Chrome **`12/12`** (`10/10` DOM post-`BEL-431`), `C1.2–C1.5` **`32/32`** self-checks green, mandatory *"Where Competitors Beat Us Today"* published on every workflow | [`C1.1`](docs/qa/experiments/bm-bench-c1-web-20261216/REPORT.md) · [`C1.2/1.3`](docs/qa/experiments/bm-bench-c1-realtime-20261216/REPORT.md) · [`C1.4/1.5`](docs/qa/experiments/bm-bench-c1-docs-learn-20261217/REPORT.md) |

### Engineering Proof: 11+ Real Production Bugs Caught & Fixed Before vs. After

Unit tests mock `fetch()`. Running `BM-Bench` against live endpoints, real Chrome, real Apple `SpeechAnalyzer` / Vision, and formal TLA+ caught **20+ real production defects across 11 flagship engineering fixes** — every one fixed, re-measured Before vs. After, and locked in CI:

- **QwenCloud Global `qwen3-tts-flash` Singapore `istio-envoy` ghost HTTP 400** (`BEL-406`, PR `#842`): `54.2% → 100.0%` (`24/24` valid WAV, bounded same-voice retry) + `gpt-audio-mini` short-answer `0.70×` guard.
- **Swift `MTUtteranceFinalizer` VAD & noise gating** (`BEL-407`/`BEL-408`, PR `#836`): `15/8 dB` forced cuts `100% → 0.0%`, Clean/15/8 dB EN WER `18.1/26.8/29.3% → 4.82/7.32/9.76%`, E2E subtitle pass `10% → 85%` (`+75pp`), blank-bar flashes `79/284 → 0/0`.
- **Chrome ZH tagged PDF silent 38.5% text loss & iPhone 16k-char truncation** (`BEL-429`, PR `#840`): tagged PDF retention `61.5% → 100.0%` (`257/257`), iPhone `ExtEngine.js` chunking `3/4 → 4/4` zero truncation up to `16,237` chars.
- **Mac Quick Translate pasteboard atomic restore & Apple Vision 2-column OCR** (`BEL-430`, PR `#840`): isolated pasteboard `7/10 → 10/10` (`16 MiB` budget + zero-wipe guard on `17/18 MiB` overflow), Vision 2-col EN WER `74.9% → 2.25%` (`-72.6pp`), untagged 2-col PDF ZH order `16.7% → 100.0%`.
- **FSRS ease-hell & 50 MB quota progress-only sync proved in TLA+** (`BEL-404` PR `#833`, `BEL-406` PR `#843`): 3-lapse recovery `16 → 2` `Good` reps, 180d due peaks `-86.3%` to `-97.0%`, and `t:'p'` + bounded `kind='reviews'` sync verified across **`537,751` distinct TLC states** (6 invariants, `0` errors) + independent AI sentence-notes recommendations.
- **Dark-mode adaptive contrast, `.katex-html` & `UX-13/14` skips, ASCII quote splits, `gemini_transcribe` & 6 live API/TTS drifts** (`BEL-386`/`388`/`402`/`403`/`405`/`409`/`431`): dark contrast `2.90:1 → 9.52:1` AAA, `C1.1` `10/12 → 12/12`, `L1.1` corrupted splits `4/64 → 0/64`, Thai overlap `0/2 → 2/2`, `gemini-3.1-flash-lite` cost `-56%`, DashScope `qwen-mt-turbo`/`qwen-tts` 404 migrations.

Full Before-vs-After table with commits & reproduction commands: [`07-bm-bench-v2-12-tracks-11-prod-bugs.md`](docs/growth/bench-launch-kit/07-bm-bench-v2-12-tracks-11-prod-bugs.md).

### 9-Model App-Contract Translation Pareto (`BM-Model M2`, `$0.94` BYOK) & Dual Blind AI-Audio MOS (`M4`)

<p align="center">
  <img src="bench/results/charts/bm-bench-mt-pareto.svg" alt="BM-Model M2 App-Contract Translation Quality vs Latency vs Cost Pareto" width="840">
</p>

> **No single winner across all 3 real prompts** (`36` frozen open-licensed items × `N=3` = `972` calls, dual blind judges calibrated on **`40` items `draft-derived-human-approved`: `90.0%` dual agree, `87.5%` defect recall w/ `entity-check.js`**): `deepseek-v4-flash` ties #1 on webpage paragraphs (`98.1%`, `979ms`, `$0.0045/10k chars`) and streaming JSON (`100%`), `qwen3.8-flash` hits `96.3%` webpage quality at `$0.0011/10k`, while `google/gemini-3.7-flash` leads noisy-ASR repair (`80.6%` FLEURS; `93.8%` vs `qwen3.8-max` `87.5%` on M2b Real-SA zero-FLEURS v2). Full ledgers: [`bm-bench-m2-mt-pareto-20261216/REPORT.md`](docs/qa/experiments/bm-bench-m2-mt-pareto-20261216/REPORT.md) · [`bm-bench-r2-subtitles-20261216/REPORT.md`](docs/qa/experiments/bm-bench-r2-subtitles-20261216/REPORT.md).

<p align="center">
  <img src="bench/results/charts/bm-model-m4-tts.svg" alt="BM-Model M4 v2 TTS Benchmark with Dual Cross-Vendor Blind AI-Audio MOS" width="840">
</p>

> **Dual cross-vendor blind AI-Audio MOS (`BEL-394`, `aiAudioMosReview = 44` tracks / `36` A/B pairs, `mosHumanReview = 0` disclosed honestly)**: Two non-overlapping multimodal audio judges (`google/gemini-3.7-flash` + `xiaomi/mimo-v2.6-pro`, `0/6` vendor overlap, `$0.2306` BYOK) scored `-16 LUFS` waveforms reference-blind first (`ρ = 0.6819`, channel rank vs objective RT-ASR **`ρ = 1.0000`**), catching 5 real perceptual defects missed by `0% WER` (dropped `$` currency symbols, mispronounced content words, and Chinese polyphone errors). Note: frozen Wave 1 chart shows QwenCloud Global at `13/24` before `BEL-406` lifted it to `24/24 (100.0%)`. Full report: [`bm-bench-m4-ai-mos-20261217/REPORT.md`](docs/qa/experiments/bm-bench-m4-ai-mos-20261217/REPORT.md).

### Models We Benchmarked & Rejected

<p align="center">
  <img src="bench/results/charts/bm-bench-rejected-vs-cascade.svg" alt="Why BelliedMonkey Rejected Flagship Models on Head-to-Head Evaluations" width="840">
</p>

- **`Gemini 4 Live Translate` (`rejected`)** — trailed our on-device ASR + LLM cascade on both ACL `en→zh` (`31.67` vs `34.04` chrF2) and FLEURS `zh→en` (`47.05` vs `54.85`, sentence win `17 vs 43`), `$21/1M` output (`$1.51/hr`), unreachable in mainland China ([record](models/gemini-4-live-translate.md)).
- **`Gemini Transcribe Live 1` (`rejected`)** — single session failed >10 min audio (6 meetings required 16-segment stitch), Chinese long audio hit WebSocket `1008`, higher deletions on AISHELL-4 vs `$0` on-device ASR ([record](models/gemini-transcribe-1-live.md)).
- **`Hy-MT2 1.8B` (`rejected`)** — 80/80 paired eval + 16-source bilingual human blind review favored `qwen3.7-plus` **10 to 3** (`2` tie, `1` unsure); same-SA GEMBA lagged `65.19` vs `76.42` ([record](models/hy-mt2-1.8b.md)).
- **`Apple TranslationSession .lowLatency` (`rejected`)** — lagged `qwen3.7-plus` on Mac & iPhone 14 Pro (`en→zh` COMET `85.32` vs `89.62`, `−4.30`) and cannot repair ASR errors ([record](models/apple-translation-lowlatency.md)).
- **`Doubao Seed Translation` (`rejected`, M5)** — `0/4` `zh-TW` purity (14 Simplified leaks), `10×` Korean numeric drop (`4200 → 420`), French hallucination (`450 days`), and proprietary `/responses` wire format ([M5 report](docs/qa/experiments/bm-bench-m5-simul-20261217/REPORT.md)).
- **`Deepgram Nova-3` (`rejected`)** — returned `HTTP 200` with empty text for Chinese without `language=zh` and dropped Chinese in code-switching under `language=multi` ([ledger](docs/model-recommendations.md)).

<details>
<summary><b>Methodology, Thinking-Token Tax chart & full audit archive</b></summary>

<p align="center">
  <img src="bench/results/charts/bm-bench-thinking-tax.svg" alt="Hidden Thinking-Token Tax Across Live Translation APIs" width="840">
</p>

- **Honesty & provenance rules**: Every number is labeled `self-measured`, `verified-product-spec`, `third-party`, or `vendor-reported`. Tracks are never blended into a single score (`compositeScore === null`), and free-credit spend is hard-blocked (`freeCreditSpendUsd === 0`). Live LLM APIs accept `seed=42` (HTTP 200) but silently ignore it (`SE = ±3.4pp` at `N=1`, [`e2e-b2c-noise`](docs/qa/experiments/e2e-b2c-noise-20261118/REPORT.md)), so formal MT comparisons require `N≥3` repeats + deterministic [`entity-check.js`](docs/qa/checks/entity-check.js).
- **Explicit human-audit counters**: `m2HumanAuditCount = 40` (`draft-derived-human-approved`, `90.0%` dual agree, `87.5%` combined defect recall) + `16` BEL-256 Hy-MT2 blind sources = `56` total; `aiAudioMosReview = 44` / `36` pairs is AI-judged (**`mosHumanReview = 0`**); `learn humanAuditCount = 0`; `M2b` / `BM-Docs` / `R1` / `R2` / `W2` `semanticHumanReview = 0`.
- **Real-user production failure catalog (`Track-R: samples-0`)**: Strictly `0` real-user production samples (privacy-first BYOK architecture). Full 12×11 source wiring inventory and offline extract harness live in [`docs/baselines/README.md`](docs/baselines/README.md); historical 2026-11 industry waterline snapshot is preserved unchanged in [`docs/benchmark-waterlevel.md`](docs/benchmark-waterlevel.md); full experiment archive in [`docs/qa/experiments/README.md`](docs/qa/experiments/README.md).
- **Verify locally**: `npm run bench:status` · `npm run bench:validate` · `npm run bench:diff` · `npm run bench:site-data -- --check` · `npm run bench:export-png` · `bash formal/learn-sync/check.sh` · `node eval/baselines/check.js`.
- **Submit a community model benchmark PR**: see [**`bench/CONTRIBUTING.md`**](bench/CONTRIBUTING.md) and [`.github/PULL_REQUEST_TEMPLATE/model-benchmark.md`](.github/PULL_REQUEST_TEMPLATE/model-benchmark.md).

</details>

## How we choose models

Every module runs the same loop: **hard gates → experiment → what ships → what we
rejected → last verified**. The gates are written first — privacy, first-word latency,
severe-error count, regional flavor — and a candidate that misses one never becomes the
default, however fast or cheap it is. That is why the free tier still runs Qwen plus after
a 1600-sentence app-contract evaluation, and why a faster DeepSeek Flash was rejected on
severe errors instead of being quietly swapped in.

The public ledger, with tables, numbers, and the gaps we have not closed yet:

- [In-repo master catalog: Public Evaluations & Experiments](docs/evaluations.md) (candidate verdicts in [`models/README.md`](models/README.md); live endpoint measurements in [`docs/model-recommendations.md`](docs/model-recommendations.md))
- [How we choose models for listening, subtitles and page translation](https://belliedmonkey.cc/technology/model-selection)
- [Why listen-translate ASR stays on-device](https://belliedmonkey.cc/technology/model-selection/listen-asr)
- [Why free-tier listen translation stays on Qwen plus](https://belliedmonkey.cc/technology/model-selection/subtitle-mt)
- [Zero-setup page translate, and honest failure on long units](https://belliedmonkey.cc/technology/model-selection/page-mt)

The China edition is a separate app with its own site:
[the same ledger on belliedmonkey.com](https://belliedmonkey.com/technology/model-selection).

## Known limitations

Stated up front, because finding them yourself is worse.

- **iOS has no subtitles in video fullscreen.** iOS hands fullscreen playback to the system's
  native player, which a web overlay cannot draw on. On iPhone and iPad, subtitles are an
  inline-playback feature. This is a platform boundary, not a to-do. On iPhone the way around
  it is the app's **Live Subtitles**: it listens to what plays through the speaker and shows
  subtitles in a picture-in-picture window over any app.
- **The extension never transcribes on its own.** If a video or podcast has no existing timed
  transcript, you get an honest `字幕不可用` notice and the page-text translation as the floor —
  never a word-by-word guess. With a transcription engine of your own configured, you can tap
  to transcribe: file mode works everywhere; live capture from the page works in Chrome and
  Firefox, and in Safari only for directly readable audio — Safari hands extensions silence for
  streaming video such as YouTube, Twitch and X. For those, use the app's **Live Subtitles**
  (Mac: system audio; iPhone: the speaker). With your own key, no server of ours touches the audio.
- **x.com video usually has no caption track.** Captions on X are typically *burned into the
  video image*, which no translator can read. Of four candidate videos sampled while
  preparing demo material, three had burned-in captions and one had none — only a long-form
  upload with a real CC track worked. If the player shows a working CC button, so will we.
- **Traditional and Simplified Chinese are not distinguished.** A Traditional Chinese
  paragraph under a Simplified Chinese target is skipped and shows nothing (and vice versa).
  Browser language detectors report both as plain `zh`; separating them needs
  character-repertoire analysis, which isn't built yet. This is a gap, not intended behaviour.
- **Spotify's transcript scraping is structurally fragile.** Spotify's cue classes are hashed,
  so the code anchors on the seek button plus the `m:ss` timestamp pattern instead. It works,
  and it needs periodic re-verification. Episode pages only.
- **Browsers are not identical, on purpose.** The "don't re-translate text already in your
  target language" check uses the browser's own language detector, which Safari does not
  implement. On Safari the request is still made. Holding every browser down to Safari's floor
  would mean permanently spending your quota on answers that get discarded, so the asymmetry
  was chosen deliberately and written down.
- **Sentence notes (解析) want a chat model, not a reasoning model.** The notes feature asks
  your configured chat engine for a small JSON answer in the message body. Thinking/reasoner
  models spend their output budget on a reasoning phase first and can come back with no answer
  text at all — the failure line names this when it happens. Pick a plain chat model for the
  engine you use with notes.

---

## Privacy

- **No servers of ours in the translation path — with your own key.** Requests go from your
  browser to the engine you picked.
- **Free credit (optional).** Once you sign in and claim it, you can use the $0.20 of credit we pay for across translation, speech and transcription. On this path your text passes through our server on its way to the model provider (OpenRouter); we do not store or log the content, only how much each call spent. The credit stops when it runs out and never bills you. The bring-your-own-key path is unchanged: that text still goes from your browser straight to the provider, and we never see it. Signing out deactivates the credit on this device; deleting your account also deletes the credit record.
- **On-device transcription and speech (optional).** With "On-device transcription" selected, microphone audio is recognised on your device and never sent to any server. The recognised text, with a few preceding sentences for context, goes to the translation engine you configured for correction and translation — our servers are not involved. With "On-device speech (offline model)" selected, speech is synthesised on your device; the first use downloads the offline model once from our file server (the model file only, never any of your content). No recording is kept, only text.
- **Document translation (optional).** The PDF, Word and image files you upload stay on this device and are never synced (saved locally as `.docx` or `.html` only when you manually export). When translating, the text of the page you open is sent to the translation endpoint you configured — not the whole file, and not on upload. Images and scanned pages without a text layer are sent as images to that same endpoint for recognition, only when your engine supports images. On the free-credit path the text passes through our server to the model provider (not stored, not logged); the free credit never recognises images — images and scanned pages need your own API key and never pass through us. Sentences you have read can enter your learning material (optional); deleting a document also deletes its cards.
- **Live Subtitles (optional, app only).** Only after you tap "Start", the app listens to the sound this device is playing (on a Mac, the system audio). The audio is recognised on your device or sent only to the transcription endpoint you configured; nothing is recorded or saved, and it never passes through our servers. Recognised text stays in your review only while "Add subtitles to review" is on.
- **Quick Translate (optional, Mac app only).** It works only when you start it: pressing the shortcut, using the right-click Services menu, typing, or selecting an area of the screen. The text you hand over goes straight to the translation engine you configured and never passes through our servers (on the free credit it is relayed through our server to the model provider; we do not store the content). Text in a screenshot is recognised on your Mac; the screenshot is not saved and does not leave the device — unless nothing was recognised and you tap "Try again with my image-capable engine". We do not read anything you did not hand over: no keyboard monitoring, no background clipboard reading. "Enhanced Capture" is off by default; when on, it presses ⌘C once for you at the moment you press the shortcut, reads the selected text and restores your clipboard exactly as it was. Clipboard content marked as concealed (for example by a password manager) is never read or sent. The original and its translation stay in your review library only while "Save to review library" is on.
- **System translation (optional, iPhone / iPad app).** It works only when you start it: selecting text in any app and tapping Translate from the system menu. The selected text goes straight to the translation engine you configured and never passes through our servers (on the free credit it is relayed through our server to the model provider; we do not store the content). We do not read anything you did not hand over: only the text you selected reaches us, and only at the moment you ask for it. The original and its translation stay in your review library only while "Save to review library" is on.
- **Your API key never leaves your device.** It is stored in `chrome.storage.local`.
- **No ad tracking, no third-party analytics — and no account unless you want one.** Syncing your
  learning material between your own devices needs a free account; everything else works without one.
- **Anonymous usage events, off in one switch.** The extension sends which features are used, on
  which browser, and whether a translation succeeded or failed — never the pages you read, the
  text, the addresses, your keys or your account id. From 1.22.3 the app also records first-listen
  steps — microphone permission, listening started, listening failed, and translation started —
  to improve the listen experience. Those events carry no audio and no transcript, and the
  extension does not send this set. Each event carries a random per-install id; we also keep a
  first-party sign-in ledger, `bt_auth_ok`, that records your account and that install id
  together for support and abuse investigation, and free-credit usage rows carry the same
  install id — so usage can be linked to an account. It is not used for advertising or
  cross-site tracking, and is never sold to third parties. Turning the switch off stops the
  events and, in one atomic request, deletes this device's event rows **and the matching
  `bt_auth_ok` rows** — so the account↔install link for this install is forgotten. What
  remains is the free-credit billing ledger, `bt_grant_usage`: it keeps the `user_id`,
  `install_id`, cost and timing of each relayed call for 90 days for reconciliation and
  abuse prevention, and is then deleted on schedule; opting out does not delete it. The
  China edition sends the same anonymous usage events to our in-country server. Details:
  [`docs/telemetry-design.md`](docs/telemetry-design.md).
- **Learning material is built on your device.** If you turn on the learning feature, the
  extension keeps the sentences you actually read — with the page URL, its title, and how long
  the text was on screen — in local storage on that device, so it can show them to you again
  later. It is off until you turn it on, it stays on your device **unless you turn on sync**,
  and one button erases all of it.
- **Speaking practice sends your recording only where you point it.** If you configure a
  transcription engine and use the speaking exercise, your recording is sent to that endpoint
  you chose — and nowhere else — then discarded once the transcript comes back. It is never
  stored, never synced, and never touches a server of ours. No engine configured means the
  speaking exercise simply doesn't appear.
- **The app's live interpreter streams your microphone only where you point it.**
  “Conversation · live interpreter” sends microphone audio to the transcription endpoint you
  configured, only after you tap “Start listening” and only to that endpoint. Our servers never
  touch the audio; no recording is kept, only text — and only while “add conversations to
  review” is on. No realtime-capable engine configured means the mode simply doesn't appear.
  From 1.21.2, Thai on the international edition uses Grok speech recognition on that same path;
  the China edition peels Grok and does not offer it.
- **What is sent for translation** is the text, and nothing else — not the URL, not the page
  title, not the referrer, not any identifier. **What sync sends, if you turn it on, is
  different and larger: every sentence the extension kept, the page URL and title it came
  from, and when you reviewed it — in readable form on our servers.** Deleting learning
  material by source is account-wide: the deletion syncs to all your devices. This is also
  what the extension declares to Firefox under `data_collection_permissions`:
  `websiteContent`, `browsingActivity`, and `personallyIdentifyingInfo` (your account email).

Full policy: [belliedmonkey.cc/privacy.html](https://belliedmonkey.cc/privacy.html)

---

## For developers

### Safari iOS, and why the service worker does nothing

On Safari iOS the background service worker becomes permanently `undefined` after the device
locks, and `chrome.runtime.sendMessage()` from a content script then fails **silently** — no
exception, no rejection. The extension appears to work, you pocket your phone, and translation
is dead until Safari is force-quit.

So the standard MV3 architecture is inverted here: **every provider `fetch()` runs in the
content script** ([`extension/content/translation-api.js`](extension/content/translation-api.js)),
and content scripts read settings straight from `chrome.storage.local` rather than asking the
worker. [`extension/background.js`](extension/background.js) is 668 lines that handle defaults,
badge text, cache clearing and best-effort anonymous telemetry forwarding (BEL-277: the page's
CSP can block a content-script `fetch`, so the worker relays the ingest POST) — it is never on
the translation critical path.

### How subtitles are acquired

Never word-by-word, and never by scraping the rendered captions. The transcript is fetched
whole, merged into sentences, and translated ahead of playback.

Getting the transcript is the hard part and differs per source. YouTube gates
`/api/timedtext` behind a proof-of-origin token that only its own player can mint — a forged
request returns **HTTP 200 with an empty body**, the worst possible failure mode. So the
extension lets YouTube fetch it, then reads YouTube's own request URL out of the **Resource
Timing API** and re-fetches that exact URL. Because that buffer evicts, a 28-line
`document_start` script exists purely to record those URLs before they vanish. x.com is easier
— its subtitle segments are not token-gated — and podcasts use in-page WebVTT/SRT or the
podcast feed's `<podcast:transcript>`.

### Build and test

```bash
npm test              # pure-logic suite, zero dependencies, Node ≥18
npm run test:layout   # 45 layout fixtures against real headless Chrome (Node ≥22)
```

`npm run test:layout` is **mandatory** before any push touching `extension/content/**` or
`extension/styles/**`. CI runs the unit tests and all three builds; it deliberately does not
run the layout corpus or the device matrix, and the workflow says so rather than letting a
green badge imply coverage it doesn't have.

### Where the rules live

| Document | What it owns |
|---|---|
| [`docs/evaluations.md`](docs/evaluations.md) | Master public index of all evaluations, benchmarks, and model-selection experiments (including rejected models and negative results). Enforced by `test/evaluations-index.test.js`. |
| [`models/README.md`](models/README.md) | Candidate model evaluation ledger (`spike` / `watch` / `candidate` / `adopted` / `parked` / `rejected`), enforced by `test/models-index.test.js`. |
| [`docs/model-recommendations.md`](docs/model-recommendations.md) | Generated live-endpoint parameter, latency, and reachability ledger from `build/perf-ledger.config.js` + `build/recommend.config.js`. |
| [`docs/qa/experiments/README.md`](docs/qa/experiments/README.md) | Index of all 7 reproducible QA / E2E experiments (including the archived 36-item component study and BEL-20 non-diag effect gate). |
| [`docs/qa/experiments/sa-sv-36-llm-judge-20261113/INDEX.md`](docs/qa/experiments/sa-sv-36-llm-judge-20261113/INDEX.md) | Archived 36-item component records. Partial judge, human review 0, no product ranking. |
| [`docs/baselines/README.md`](docs/baselines/README.md) | Per-form inventory and the offline checker `eval/baselines/check.js`. Unmeasured end to end (待测). Not a quality pass. |
| [`docs/baselines/protocol.md`](docs/baselines/protocol.md) | Extract-only runner, licensed input sets v1 and v2. `officialRun` and `qualityPass` stay false. Translate mode is refused. |
| [`docs/baselines/forms/documents.md`](docs/baselines/forms/documents.md) | Document-form protocol. Still 待测. |
| [`docs/domain-design.md`](docs/domain-design.md) | The domain model: `source → Extractor → units → Engine → Renderer`, the zero-site-selectors rule, provider registry. **Changes here need human review first.** |
| [`docs/verification-spec.md`](docs/verification-spec.md) | How anything is verified. The full-matrix rule, per-surface traps, honesty rules. |
| [`docs/interaction-spec.md`](docs/interaction-spec.md) | User-facing interaction and layout constraints. |
| [`docs/regression-tests.md`](docs/regression-tests.md) | The manual device checklist. |
| [`AGENTS.md`](AGENTS.md) | Conventions for both humans and AI agents working here. |

### Code layout

```
extension/
├── manifest.json           Manifest V3 — Chrome / Safari / Firefox
├── background.js           State only. Never translation. (See above.)
├── content/                38 files — the ones worth knowing:
│   ├── translation-core.js Platform-agnostic engine: subtitle state machine,
│   │                       60s sliding window, sentence merge, paging, i18n
│   ├── fail-surface.js     Halt row: next step and settings anchor
│   ├── translation-api.js  Every provider fetch() — runs in the content script
│   ├── wire-format.js      The one place an endpoint address is resolved
│   ├── request-shape.js    The one place a request body is built
│   ├── dom-processor.js    DomSegmenter — standard HTML semantics, zero site selectors
│   ├── content-webpage.js  Bilingual page rendering
│   ├── content-youtube.js  ├─ subtitle sources, one adapter each
│   ├── content-podcast.js  │
│   ├── content-twitter.js  │
│   ├── site-twitter.js     └─ x.com chrome de-cluttering
│   ├── asr-source.js       AI transcript subtitles, when a page has none
│   ├── learn-*.js          Capture, scheduling, exercises (6 files)
│   ├── *.gen.js            Generated registries: providers, langs, stt, tts, palette
│   └── content-main.js     Entry point: reads settings, routes
├── learn/                  24 files — the learning layer, sync, documents, free
│                           credit, telemetry, read-aloud (docs/learning-design.md)
├── onboard/ · popup/ · options/   Onboarding and settings UI
├── styles/ · fonts/ · icons/ · vendor/
└── _locales/               13 languages
```

The host app is a sibling tree:

```
app/                        iPhone · iPad · Mac: Live Subtitles, conversation
                            interpreting, Quick Translate, System translation,
                            document translation, review
```

---

## FAQ

<details>
<summary><b>How is this different from Immersive Translate?</b></summary>

Same reading model — original paragraph, translation right under it, dual video subtitles. The differences: BelliedMonkey Translator is GPL-3.0 open source, has no subscription and no account requirement, and with your own key the translation request goes straight from your browser to the model provider with no server of ours in between. In the other direction, Immersive Translate supports far more sites through hand-written adapters and offers a hosted plan that needs no key; this project has neither — the segmenter works from HTML semantics alone, so most sites work without site-specific code, but unusual layouts can still break. The full comparison, including Readlang, Trancy and built-in browser translation, is at [belliedmonkey.cc/alternatives](https://belliedmonkey.cc/alternatives.html).
</details>

<details>
<summary><b>Is it really free? What is the catch?</b></summary>

The extension and the apps are free with no ads, no paid tier and no in-app purchase. The only cost is the translation itself: with your own AI key you pay the provider directly at their prices (roughly $0.0004 per page on a budget model); the free Google channel costs nothing but is general-purpose machine translation. After sign-in you can claim a small free credit we pay for (about $0.20); on that path your text passes through our relay to the model provider and is not stored. Details: [belliedmonkey.cc/pricing](https://belliedmonkey.cc/pricing.html).
</details>

<details>
<summary><b>What data leaves my device?</b></summary>

With your own key, the text you translate goes straight from your browser to the provider you chose. Nothing else leaves unless you turn on sync and sign in, in which case your saved sentences, their source URLs and your review times are stored for your account. There is no advertising and no ad tracking; the only thing collected is anonymous usage events (which features you used, never page content). From 1.22.3 that includes the app’s first-listen steps, never the audio and never the words. One switch turns them off. See [Privacy](#privacy).
</details>

<details>
<summary><b>Which translation engines can I use?</b></summary>

A free channel that needs no key, or your own key for any AI service — the built-in list lives in [`build/providers.config.js`](build/providers.config.js), and any OpenAI-compatible endpoint works, including a company gateway or a model you host yourself. You enter the complete endpoint URL and that exact address is what gets requested.
</details>

<details>
<summary><b>Why not just use the browser's built-in translation?</b></summary>

Built-in translation replaces the page, so the original disappears; this keeps both languages visible in the same place. Built-in translation also does nothing for video subtitles and gives you no choice of engine.
</details>

<details>
<summary><b>Does it work on iPhone?</b></summary>

Yes — Safari on iPhone and iPad is the primary target, not a port. The service worker is unusable there after the device locks, so every network call lives in the content script; see [Safari iOS, and why the service worker does nothing](#safari-ios-and-why-the-service-worker-does-nothing). Firefox on iOS cannot run extensions at all.
</details>

<details>
<summary><b>What is the review part, and can I turn it off?</b></summary>

If you turn learning on, sentences you genuinely stopped and read — not ones you scrolled past — are saved with the page they came from and come back on a forgetting curve, with read / listen / write reviews, sentence notes and read-aloud. It is off by default, and turning it off leaves translation exactly as it was.
</details>

---

## Where to talk

**[Discord](https://belliedmonkey.cc/discord)** — the chat room, opened September 2026. Three channels, on purpose: `#general` for anything, `#help` when something is broken, `#announcements` for releases. It is the same link behind the "Discuss" button in the app and the extension. Any language — Chinese, English, Russian; mixed-language chat is this project's own use case.

[GitHub Discussions](https://github.com/belliedmonkey/belliedmonkey-translator/discussions) stays open for anything worth keeping. A chat room is not searchable and Google does not index it; a thread is and does.

- **Something broken or confusing?** [Q&A](https://github.com/belliedmonkey/belliedmonkey-translator/discussions/categories/q-a) — say which version and which surface (Safari on iPhone, Chrome, the Mac app…).
- **Want a site, engine or feature?** [Ideas](https://github.com/belliedmonkey/belliedmonkey-translator/discussions/categories/ideas) — upvote an existing one before opening a new one.
- **Using it in a way we didn't expect?** [Show and tell](https://github.com/belliedmonkey/belliedmonkey-translator/discussions/categories/show-and-tell).

The China edition (大肚猴翻译) points at Discussions instead — Discord is not reachable from mainland China.

## Contributing

Bug reports and site requests both have a form — the fields on them are the ones that
actually determine whether something can be reproduced. If you want a specific site to work
properly, [open a site request](https://github.com/belliedmonkey/belliedmonkey-translator/issues/new?template=site_adaptation.yml);
that is how the roadmap gets decided.

Every change is recorded in an issue capturing the problem, the fix, **and the reasoning** —
so the thinking survives, not just the diff. See [`AGENTS.md`](AGENTS.md).

## License

[GNU General Public License v3.0 or later](LICENSE). Use it, study it, change it, share it —
derivative works stay GPL-3.0.

Copyright © 2026 belliedmonkey and contributors.
