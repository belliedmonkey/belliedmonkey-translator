# Document Translation (PDF · Word · Markdown · TXT · Images)

BelliedMonkey Translator includes a local-first bilingual Document Reader & Translator shared by the Chrome Extension (`extension/learn/docs.html`, opened from popup `#open-docs` / options `#btn-open-docs` / review `#doc=<id>&page=<n>`) and the Host App (`src/app/docs-view.jsx` + `src/app/docs-model.js`, entered from `#signed-in` via `#app-docs-entry` `翻译文档（PDF / Word / 图片）`). Both hosts mount the exact same imperative viewer (`src/shared/doc-view.js`, `#docv-*` IDs) over `DocCore` + `DocReader` + IndexedDB `DocStore` (`mt-docs`), while loading unmodified **`pdfjs-dist@6.3.289`** (`extension/vendor/pdfjs/build/{pdf.mjs,pdf.worker.mjs}`) along host-specific module/Worker paths: direct `chrome-extension://` imports with static `pdfjs-worker.mjs` (`pdfjs-polyfill.mjs` first, complying with MV3 CSP `script-src 'self'`) in the Extension vs `PdfJsLoader.POLYFILL`-prepended `blob:` URLs from `window.__MT_PDFJS` inside the `file://` App `WKWebView`. Uploaded bytes stay local on device; opening a document translates **only the active page** incrementally with `maxRetries: 1`, caches rendered pages and per-engine translations locally, captures starred/seen sentences into `LearnStore` when allowed, and gates scanned PDFs / images against `!grantActive && visionOf !== false` (UX-02, Gate G, `docs/domain-design.md` §2.5).

## Sub-features

- `docs-ext-pdf-worker` opens PDFs in Chrome `learn/docs.html` using `PdfJsLoader.load()` (`vendor/pdfjs/build/pdf.mjs` + `learn/pdfjs-worker.mjs` with `pdfjs-polyfill.mjs`), renders structured PDF blocks / tables / lists / page numbers (`#docv-pos` `1 / N`), preserves `rec.bytes` across Worker transfers (`no DataCloneError` / `0 页`), and shows the Gate G disclosure (`#docv-privacy`).
- `docs-app-blob-loader` opens `#app-docs` from `#signed-in` via `#app-docs-entry` (`翻译文档（PDF / Word / 图片）`) on macOS/iOS App, loads `window.__MT_PDFJS` via `PdfJsLoader.POLYFILL` + `blob:` ES module & Worker (`file://` WKWebView safe), renders identical `#docv-*` UI inside `#app-docs-root`, and handles narrow `<720px` vs wide `≥720px` layouts plus `#app-docs-back` (`‹ 返回`).
- `docs-page-scoped-mt` translates only the current page on open (`⏳ 翻译中…` → `.tr`), paginates via `#docv-prev` / `#docv-next`, displays page unit/table/char counts in `#docv-stat`, supports `#docv-lang` selection, captures learning items (respecting `#doc-capture`), and serves subsequent re-opens from IndexedDB `DocStore` with **0 new API calls** unless `engineTriple` changes (`doc_old_engine`).
- `docs-docx-md-structured` parses `.docx` (`DocReader.openDocx`, `lastRenderedPageBreak` pagination, tables/headings `.orig.heading`, `w:numPr` list markers) and `.md`/`.txt` (`DocReader.openText`, stripping Markdown syntax via `B-11` while keeping `.docv-code` fenced code untranslated and out of `LearnStore`), splits untagged two-column PDFs cleanly (`BEL-430`), preserves nested Chrome/Skia MCID stacks (`BEL-429`), and rejects legacy `.doc` / oversized files (`doc_unsupported_kind` / `doc_too_large`).
- `docs-vision-and-grant-gates` gates scanned PDF pages and image uploads (`#docs-file` / `#app-docs-file`) at selection/OCR time: free `$0.20` credit (`grantActive === true`) blocks image upload & scanned OCR with `doc_grant_no_image` + `#quick` settings link (`0` network requests, not stored); `vision: false` engines (e.g., DeepSeek) block images/scanned pages with `doc_no_vision` + `#engine` link (`0` requests); deletes via `.docv-row button` confirm via `LearnDialog.confirm` (`danger: true`) and purge both `LearnStore` (`doc:<id>`) and `DocStore`.

## How to get to it (user POV)

- **Chrome Extension:**
  - Click **大肚猴翻译** in the toolbar (`popup/popup.html`) → **📄 翻译文档（PDF / Word / 图片）** (`#open-docs`), OR open `options/options.html` → click the docs link (`btnOpenDocs`), OR navigate directly to `chrome-extension://<extId>/learn/docs.html` (or click a `doc:` card's `ⓘ` link in `review.html` to jump to `docs.html#doc=<id>&page=<n>`).
  - Read `#docv-privacy`, click **上传文档（PDF / Word / 图片）** (`#docv-upload`), pick a `.pdf`, `.docx`, `.txt`, `.md`, or image file, paginate via `#docv-prev` / `#docv-next`, click ★ (`.star`) to star sentences, click `← 文档列表` (`#docv-back`) to return, or click **删除** on a `.docv-row`.
- **macOS / iOS App:**
  - Sign in (`#signed-in` visible, `UX-24`), click **翻译文档（PDF / Word / 图片）** (`#app-docs-entry`), use `#docv-upload` (`#app-docs-file`), `#docv-back` to return to document list, or `#app-docs-back` (`‹ 返回`) to return to `#signed-in`.

## Driving it with chrome-harness.mjs, macos-harness.mjs, cua-driver, and av-record.mjs

Preconditions:

- `env -u NODE_OPTIONS .claude/skills/verify-app/helpers/doctor.mjs --surface chrome` (and `--surface macos --app "<APP>"` for App passes) reports `cua_driver` PASS, `dist/` (and `dist-app/` + `app_freshness`) fresh from current `HEAD`, and non-free engine ready (`.local/keys.md` `key_chat_deepseek` for PDF/DOCX/MD text translation, or a vision-capable provider for OCR paths).
- Run `OUT_ABS="$(OUT=".local/verify-app/$(date +%Y%m%d-%H%M%S)-docs"; mkdir -p "$OUT" && cd "$OUT" && pwd)"`.
- For automated structural/vision/IDB regression alongside interactive verification, pair with `env -u NODE_OPTIONS npm run test:docs` (`scripts/verify-docs.js`).

- **Chrome Extension — Live PDF + DOCX + Cache + Vision/Grant Gates (`docs-ext-pdf-worker`, `docs-page-scoped-mt`, `docs-vision-and-grant-gates`):**
  1. Launch isolated Chrome with DeepSeek (`docs-page.js` reads `chrome.storage.local` + `PageSettings.read`) and navigate directly to `learn/docs.html` (also test reaching it from toolbar popup `#open-docs`):
     ```bash
     env -u NODE_OPTIONS .claude/skills/verify-app/helpers/chrome-harness.mjs start \
       --out "$OUT_ABS" --dist "$PWD/dist" --provider deepseek --target-lang zh-CN --ui-lang zh_CN
     env -u NODE_OPTIONS .claude/skills/verify-app/helpers/chrome-harness.mjs navigate \
       --out "$OUT_ABS" --page docs
     ```
     Locate Chrome `<CHROME_PID>` and `<WID>` from `chrome-session.json` + `cua-driver call list_windows`, then start recording:
     ```bash
     env -u NODE_OPTIONS .claude/skills/verify-app/helpers/av-record.mjs start \
       --out "$OUT_ABS" --audio none --window <WID> --label "chrome-docs"
     ```
  2. Verify `#docv-upload` (`上传文档（PDF / Word / 图片）`) and `#docv-privacy` (`doc_privacy`) are visible. Trigger `#docv-upload` via `cua-driver` AX click (which binds `#docs-file` listeners and opens the file dialog) or select a multi-page sample `.pdf` via the OS sheet (`cua-driver` sheet typing `⌘⇧G` + path + Return) or CDP `DOM.setFileInputFiles` on `#docs-file` (for headless/automated sheet bypass, matching `scripts/verify-docs.js`).
  3. Confirm reader opens cleanly (`#docv-pos` = `1 / N`), `pdfjs-dist@6.3.289` resolves with zero CSP / Worker / polyfill errors, `#docv-stat` shows segment & char count, and `#docv-page .docv-unit .tr` transitions from `⏳ 翻译中…` to Chinese translations **only for page 1**.
  4. Click `#docv-next` (`下一页 ›`) → confirm page `2 / N` translates on demand; click `#docv-back` (`← 文档列表`) → confirm `.docv-row .meta` displays actual `N 页 · 读到第 2 页 · 已采 …` (NOT `0 页`); reopen `.docv-row .title` → confirm instant restore to page 2 with cached translations.
  5. With DeepSeek active (`vision: false`), test uploading a PNG/JPEG via `#docv-upload` → confirm `doc_no_vision` banner (`#docv-msg`) appears with `去设置 →` link (`#engine`) and does **not** enter `#docv-page` or fire OCR requests. Repeat negative image check under a `$0.20` grant (`#docv-privacy` switches to `doc_privacy_grant`, upload blocks immediately with `doc_grant_no_image` + `#quick`).
  6. Test `.docv-row button` (`删除`) → confirm `LearnDialog.confirm` (`.ld-box .ld-ok`) deletes the document from `#docv-list`.

- **macOS Host App — Live `#app-docs` Entry, `__MT_PDFJS` Blob Loader & Responsive Width (`docs-app-blob-loader`):**
  1. Launch verified Debug `.app` with `macos-harness.mjs`:
     ```bash
     env -u NODE_OPTIONS .claude/skills/verify-app/helpers/macos-harness.mjs start \
       --out "$OUT_ABS" --app "<APP>" --auth token-seed --skip-firstrun --window-size 1040,820
     env -u NODE_OPTIONS .claude/skills/verify-app/helpers/av-record.mjs start \
       --out "$OUT_ABS" --audio none --window <WID> --label "macos-docs"
     ```
  2. Click `#app-docs-entry` (`翻译文档（PDF / Word / 图片）`) via `macos-harness.mjs click --out "$OUT_ABS" --selector '#app-docs-entry' --delivery foreground` (or `cua-driver` `element_token`), confirming **7-view exclusivity** (`#app-docs` visible, `#signed-in` hidden), `#app-docs-title`, `#docv-upload`, and `#docv-privacy`.
  3. Trigger `#docv-upload` and verify `PdfJsLoader.load()` loads `window.__MT_PDFJS` via `blob:` module + `blob:` Worker cleanly with real PDF text extraction:
     - Drive the native macOS NSOpenPanel file picker via `cua-driver` (`⌘⇧G` go-to-folder shortcut inside the open panel → paste path to a sample PDF → Return → Open) OR verify `PdfJsLoader.load()` + `DocView` on `#app-docs` via `macos-harness.mjs eval` if automated NSOpenPanel file selection is blocked/unsuitable.
     - Sweep `1040×780` wide, `820×760` mid-wide, and `420×820` narrow via `macos-harness.mjs sweep-breakpoints --out "$OUT_ABS"` confirming zero horizontal overflow (including `.docv-scroll` horizontal scroll for ≥4-column `.docv-wide-table` tables), clean `#app-docs-back` (`‹ 返回`) exit back to `#signed-in`, and clean `macos-harness.mjs stop --out "$OUT_ABS"`.

- **Physical iPhone (when verifying mobile App `#app-docs`):**
  - Confirm installed iOS bundle matches `HEAD` (`npm run verify:app-fresh` — note installing a newly dev-signed `.app` over `1.23.6` triggers iOS Developer Certificate online trust verification per `tools/ios-runner/README.md` and requires human device intervention + seeded Files fixtures).
  - Navigate signed-in `#signed-in` → tap **翻译文档（PDF / Word / 图片）** (`#app-docs-entry`), tap **上传文档** (`#docv-upload`) to open iOS `UIDocumentPickerViewController` / Photo picker, verify narrow single-column `#docv-pager` and `.docv-scroll` wide tables over QuickTime viewfinder + `av-record.mjs`. Note: `testDrive` cannot drive arbitrary third-party iOS document provider UIs if Files/iCloud Drive lacks seeded fixtures; mark automated file-picking `verified-unreachable` when Files fixtures or a verified matching iOS build are absent and never fake coverage.

- **Stage A functional cross-check:**
  - Confirm `av-record.mjs stop --out "$OUT_ABS" --fps 2 --no-expect-audio --expect-motion` (`av-report.json` `ok: true`, Frame-0 honest).
  - Verify durable IndexedDB state (`DocStore.list()` & `DocStore.getPage()` + `LearnStore.allItems()` `sourceId: 'doc:...'`) and confirm `window.__MT_PDFJS` / `PdfJsLoader.load()` resolved without `DataCloneError`, `Blob URL` CSP block, or missing polyfill (`Promise.withResolvers`, `ReadableStream[Symbol.asyncIterator]`, `Iterator.prototype.map`, `Map.prototype.getOrInsertComputed`, `Uint8Array.prototype.toHex`).

- **Stage B sensory audit:** Call `read_file` on `$OUT_ABS/review.mp4`, `$OUT_ABS/contact-sheet.png`, and `$OUT_ABS/frames/f_*.png`. Verify smooth reader entry/exit, visible disabled/busy state on `#docv-upload` (`aria-busy="true"` + `正在读取…`) before worker parse finishes, readable typography for `.orig` / `.orig.heading` / `.tr` / `.docv-code`, intact `.docv-scroll` container on wide tables without pushing viewport width, and zero orphaned overlays. Write findings to `$OUT_ABS/sensory-audit.md`.

## Gotchas

- **`learn/docs.html` is NOT in `extension/manifest.json` `web_accessible_resources`:** Content scripts on third-party tabs cannot `getURL` / navigate directly to `learn/docs.html`, whereas extension pages (`popup.html`, `options.html`, `review.html`) and CDP `chrome-harness.mjs navigate --page docs` open it directly (`chrome-extension://<extId>/learn/docs.html`).
- **Async `boot()` hydration after `readyState === 'complete'`:** `docs-page.js` awaits `LearnAuth.current()`, `LearnAuth.bindCorpus()`, and `DocView.mount()` before `#docv-upload` appears; use `chrome-harness.mjs navigate --page docs` (waits for `#docv-upload, #docv-back`) rather than assuming `readyState === 'complete'` means `#docv-root` is populated.
- **Extension Worker uses `learn/pdfjs-worker.mjs`, NEVER `blob:` Workers:** MV3 CSP (`script-src 'self'`) rejects `blob:` module scripts/Workers (`Failed to fetch dynamically imported module: blob:chrome-extension://...`). Meanwhile `file://` App `WKWebView` rejects `file://` ES module/Worker imports and MUST use `window.__MT_PDFJS` + `PdfJsLoader.POLYFILL` `blob:` URLs (`extension/learn/pdfjs-loader.js`).
- **Structured `rec.bytes` detachment across Worker transfer (`0 页` regression):** Keep `bytes` copied when transferring to `pdf.js` so `DocStore.put(rec)` persists actual page count and re-opening works without `DataCloneError` (`scripts/verify-docs.js`).
- **`doc_no_vision` vs `doc_grant_no_image` have DIFFERENT settings anchors:** On scanned PDF / image upload, DeepSeek (`visionOf === false`) emits `#engine` (`docs-model.js` → `notes-provider`), whereas active `$0.20` free grant (`grantActive === true`) emits `#quick` (`docs-model.js` → `quick-setup-card`); neither writes the rejected image into `DocStore` or sends any network request.
- **Settings deep link from App `#app-docs` returns to `#signed-in`, NOT `#app-docs`:** `docsModel.openSettings(hash)` (`src/app/docs-model.js:107`) calls `leave()` first before `opts.openSettings(...)`, resetting the visible section to `#signed-in` before `#app-settings` opens.
- **Wide tables (`>= 4` cells in a row) add `.docv-wide-table` + `.docv-scroll`:** Table cells stay `min-width: 12em` inside horizontal scroll wrapper `.docv-scroll`; verify `document.documentElement.scrollWidth <= window.innerWidth` even when `.docv-table` scrolls internally.
- **Clicking `.docv-row .title` via `cua-driver` (`AXStaticText` `suspected_noop` warning):** Clicking `.docv-row .title` (a `<span>`) triggers a `suspected_noop` (`no AXPress`) warning under background AX delivery even though foreground click opens the document reliably — pass `delivery: "foreground"` or click the bounding box directly when reopening cached documents.
