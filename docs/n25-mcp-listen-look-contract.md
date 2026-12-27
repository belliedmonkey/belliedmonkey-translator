# N25 Local MCP `listen(after)` Cursor & Zero-Video Consent `Look` Contract (`BEL-573`)

- **Issue**: `BEL-573` (parent `BEL-568`, coordinated with `BEL-565`)
- **Scope**: Local stdio MCP extension contract (`agent/mcp-consent-gate.js`) — preserves all frozen `1.22.0-n25` P0 `ACTIONS`, `CODES`, and `TOOLS` in `agent/contract.js` unchanged.

## 1. Read-Only `listen(after)` Incremental Cursor

| Invariant | Specification |
|---|---|
| Access mode | Strictly **read-only** over volatile in-RAM transcript buffer; zero settings/library writes, zero audio byte export. |
| Monotonic sequence | Each committed transcript row receives a strictly increasing integer `seq` (`1, 2, 3, ...`). |
| Incremental polling | `listen({ after, limit })` returns only entries with `seq > after` (clamped to `limit`, default `50`), plus `nextCursor` and `droppedBeforeSeq` when eviction occurred. |
| Bounded memory | Ring buffer strictly capped at **`200`** rows (`MAX_BUFFER_ENTRIES = 200`); oldest rows evict FIFO. |
| Session hygiene | `resetSession()` immediately clears all buffered transcript rows from RAM (never written to disk). |

## 2. Zero-Video Single-Frame Consent `Look` Gate

| Guard | Specification | Failure Code |
|---|---|---|
| Zero continuous video | Only a single on-demand JPEG still frame may ever be returned; continuous screen/camera streaming is permanently prohibited. | — |
| Silenced / Privacy Mode | When `silenced === true`, reject immediately **before** prompting the user or capturing a frame (`0` prompts, `0` captures). | `silenced_blocked` |
| Minimum cooldown | Enforce **`2s`** (`2000 ms`) minimum spacing between successful frame captures. | `rate_limited_cooldown` |
| Sliding window cap | Enforce **`30` frames per `10 minutes`** (`600000 ms`) rolling window. | `rate_limited_window` |
| Explicit consent | Default **deny**. User must approve `allowOnce` (single frame) or `allowForSession` (active session only, RAM-only, never persisted to disk). Tool arguments claiming `confirmed`/`allow`/`grant` are stripped and ignored. | `user_denied` |
| Prompt timeout | Unanswered consent prompt fails closed after **`25s`** (`25000 ms`). | `prompt_timeout` |
| Instant revoke & auto-wipe | Calling `revoke()` or `endSession()` immediately clears `allowForSession` so any subsequent `look` must re-prompt. | — |
| Strict JPEG payload validation | Captured payload MUST start with JPEG magic bytes **`FF D8 FF`** and MUST NOT exceed **`600 KB`** (`614400` bytes). Empty, oversized, or non-JPEG payloads fail closed. | `invalid_frame_magic` / `frame_too_large` |
