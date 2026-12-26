# Safari / App Store Hosted-Only Upgrade & Credential Isolation

Verifies that an existing user upgrading from a legacy BYOK configuration (`deepseek`/`openai`/`google` + `sk-*` key with empty `apiKeyOwner`) to an App Store hosted-only build (`dist-appstore/` or `dist-china-appstore/`, `MT_HOSTED_ONLY=true`) never leaks a non-`bmg_` key to `bt-relay`, never gets trapped in a false-green `active` quota card, automatically converges to a valid `bmg_` grant token, and translates webpages cleanly.

## Sub-features

- `HUP-01`: Legacy storage sanitization (`EngineState.hostedSanitizePatch`) clears stale non-`bmg_` keys, custom `apiBaseUrl`, mismatched `apiModel`, legacy `notesProvider`, and `thaiGrokStt` across `content-main.js`, `options.jsx`, `popup.jsx`, `onboard.jsx`, `background.js`, and `settings-model.js`.
- `HUP-02`: Hosted-only readiness (`EngineState.needsSetup`) and grant status (`LearnGrant.active`/`status`) require a valid `^bmg_` token in the `chat` slot (`apiKey`), preventing `ttsApiKey: bmg_*` from masking a broken chat key.
- `HUP-03`: Signed-in `options.html#grant` auto-claim (`LearnGrant.plan`) overwrites stale BYOK slots in hosted-only mode and persists `provider: "grant"`, `apiKey: "bmg_*"`, `apiKeyOwner: "grant"`, and pinned `apiModel`.
- `HUP-04`: Bidirectional preflight and service-worker guards (`RequestShape.build` + `background.js proxyFetch`) block any non-`bmg_` key targeting `grant*` or `relayHosts` with `0` network requests even when `apiKeyOwner` is empty.
- `HUP-05`: `VaultPull` and `background.js hydrateFromAppVault` refuse non-`bmg_` snapshots in hosted-only mode and refresh newer `bmg_` tokens in place on `vaultReconcileGrant`.

## How to get to it (user POV)

- Upgrade an installed Safari Web Extension / Host App that previously stored a BYOK provider (`deepseek` + `sk-*`, `apiKeyOwner: ""`) to a `--appstore` (`dist-appstore/`) or `--flavor china --hosted-only` (`dist-china-appstore/`) build.
- Open the extension Options page (`options/options.html#grant`) while signed in, then open any foreign-language webpage and click the floating translate button (`#mt-fab`).
- Alternatively, open the extension Popup or Onboarding page directly without visiting Options first and trigger App Vault sync (`#btn-qs-grant`).

## Driving it with chrome-harness + cua-driver

Preconditions:
- `env -u NODE_OPTIONS .agents/skills/verify-app/helpers/doctor.mjs --surface chrome` passes with 0 FAIL.
- Build the real hosted-only extension artifact: `env -u NODE_OPTIONS node build.js --appstore`.
- Allocate an isolated output directory `OUT_ABS` under `.local/verify-app/`.

1. **Launch `dist-appstore/` with legacy BYOK storage seed & local CDP relay interception** (mirrors `bt-relay/index.ts` rejecting non-`bmg_` `Authorization` with HTTP 401 `grant_invalid`, zero production traffic and zero credit burn):
   - Launch throwaway Chrome via `helpers/chrome-harness.mjs start --out "$OUT_ABS" --dist "$PWD/dist-appstore" --provider none --ui-lang zh_CN --lang zh-CN --window-size 1180,820`.
   - Seed `chrome.storage.local` in the extension service worker with `{ provider: 'deepseek', apiKey: 'sk-legacy-...', apiKeyOwner: '', engineChosen: true, learnAuth: <mock_signed_in_session> }`.
   - Start `helpers/av-record.mjs start --out "$OUT_ABS" --audio none --window <WID> --label hosted-upgrade`.
2. **Open `options/options.html#grant` and wait for boot sanitization + `autoClaimGrant`**:
   - **Stage A proof**: Read `chrome.storage.local` (`provider`, `apiKey`, `apiKeyOwner`, `apiBaseUrl`, `apiModel`, `grantTail`) without logging secrets; confirm `provider === 'grant'`, `apiKey` starts with `bmg_`, `apiKeyOwner === 'grant'`, and `apiBaseUrl === ''`. Confirm `#grant-card` renders hosted experiential quota with zero BYOK controls.
3. **Navigate to the English + `#p-zh` fixture webpage and activate `#mt-fab`** (prefer `cua-driver` `get_window_state` + `click` with `delivery_mode: "foreground"` on `切换翻译`):
   - **Stage A proof**: Inspect intercepted relay requests (`relay-requests.jsonl`) and assert `leakedByokToRelayCount === 0`, `http401Count === 0`, `http200BmgCount >= 5`; inspect page DOM and assert all English blocks have `.mt-translation` bilingual nodes and `#p-zh` has `0` `.mt-translation` nodes.
4. **Stop recording & run Stage B sensory audit**:
   - Stop via `helpers/av-record.mjs stop --out "$OUT_ABS" --fps 2 --no-expect-audio --expect-motion`.
   - Inspect `$OUT_ABS/frames/frame_0000.png`, `$OUT_ABS/contact-sheet.png`, and `$OUT_ABS/review.mp4` via `read_file`; complete `$OUT_ABS/sensory-audit.md` verifying crisp transition from Options `#grant` to translated fixture with zero red halt banners (`池子暂不可用` / `密钥无效`).
   - Pair with automated `npm test` gate `test/bel559-hosted-upgrade-statechart.test.js` (covers both global and China hosted-only + BYOK control modes across 6 snapshots and 144×6 statechart transitions).

## Gotchas

- **Never reuse a fresh-install storage profile to verify upgrade bugs**: clean profiles never have stale `sk-*` keys and will falsely pass even when the upgrade deadlock exists (`BEL-559`). Always seed pre-upgrade BYOK storage explicitly.
- **Unfocused Chrome windows ignore background `AXPress` on `#mt-fab`**: pass `delivery_mode: "foreground"` to `cua-driver` `click` when driving `#mt-fab`, and verify the FAB color flips from terracotta to sage green in `contact-sheet.png`.
- **Keep Chrome BYOK parity intact**: verifying `dist-appstore/` does not verify `dist/` or `dist-china/`; always run `test/bel559-hosted-upgrade-statechart.test.js` and `test/appstore-review-gates.test.js` to confirm Chrome BYOK keys remain untouched (`hostedSanitizePatch` returns `{}`).
