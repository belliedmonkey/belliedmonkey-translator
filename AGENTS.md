# AGENTS.md

Guidance for AI agents working on this repo. (Format follows https://agents.md/.)

做事前先读 docs/conventions-digest.md。

## Project overview

「大肚猴翻译 / BelliedMonkey Translator」— an open-source browser extension for
bilingual translation. Targets **Safari iOS** (primary) and **Chrome/Firefox**.
Webpage mode shows the translation under each paragraph; YouTube mode shows a
bilingual subtitle line under the original caption. Multi-provider, fully
configurable LLM APIs. The provider list is a **build-time region flavor**
(`global` / `china`) resolved from a single registry — see "Provider registry &
region flavors" below and `docs/domain-design.md` §7.

## 产品原则：普惠优先（能免费尽量免费）

This project exists to be **freely and widely usable**, not to be monetized. Ask
these in order when designing anything new:

1. **Can this be done without a server?** If yes, do it without one. Anything the
   device can compute, the device computes.
2. **Local first, and the free path never needs a server of ours.** Translation
   **defaults** to the user's own key, browser → provider directly, and that path
   stays fully capable forever — it is never degraded to make a paid path look
   better. A server-side model may be offered **only** as an opt-in paid
   alternative, and only where it demonstrably beats what the local path can do.
   The invariant is not "we never run a model" — it is: **a person who never pays
   and never signs in has a complete product.**
   *(Amended 2026-08-04. This rule used to read "never passes through a server of
   ours … does not yield to any feature", justified by end-to-end encryption making
   plaintext unreachable. That justification no longer holds — see rule 4 and
   `docs/learning-design.md` §8.4 — so the rule was narrowed to the part that was
   actually load-bearing: the free path's independence, not our abstinence.)*
   *(Note 2026-09-08 — 免费额度。)* 这条规则说的是**免费路径**（自带 key、浏览器 → 提供方
   直连），它一字不变、永远完整。**免费额度**（`docs/learning-design.md` §8.10）是另一条
   路：已登录用户可以用我们出的 0.2 美元额度，请求经**我们的服务端中继**转发到提供方，
   服务端计量、到顶即停。它是登录的附带权益、我们选择承担的封顶成本（规则 8 注），
   不是免费路径的替代，也不降级它：用完之后回到的仍是自带 key 与免费引擎。
   *(Note 2026-10-01 — App 的登录前提。)* 上面那条不动点（**永远不付费的人有完整产品**）保持不变；
   被削掉的是它的后半句「**也永远不登录**」：**App** 现在要求先登录才给用（issue #532 的实测 ——
   不登录的那条路无法保证「配好了」：引擎随登录到账、两个设备包要下到本机，而首页却把三个
   用不了的功能入口摆在同一屏）。**浏览器扩展不受影响**：它仍然免登录、自带 key 可用，所以
   「免费路径不依赖我们的服务端」这条承重线没有动 —— 免费路径的家仍在扩展侧。
   代价如实写：App 的未登录用户不再有完整产品。这与规则 3 的旧措辞直接冲突，见那条的注。
   *(Note 2026-12-24 — `BEL-519` 国际版 App Store 严格 Guideline 3.1.1 合规。)* 1.24.0 (`248`) 与
   1.25.0 (`252`) 连续两次因 Apple Guideline 3.1.1（App 内不可使用无法在 App Store 通过 IAP 购买的
   第三方 API Key 解锁/启用功能）被拒审。经用户 2026-12-24 明确拍板，**国际版 App Store 分发渠道**
   （iOS + MAS macOS 的主 App 与内嵌 Safari 扩展 `MTTranslateExt.appex`，由编译期 `node build.js --appstore`
   产出 `MT_HOSTED_ONLY = true`）彻底移除全部第三方商业 API Key 入口与免费 Google 翻译端点，仅保留
   **本机纯端侧离线 ASR / Apple 系统原生与离线 TTS + 官方免费体验额度（`$0.20`）+ Apple StoreKit 2 消耗型
   加油包（`$0.99 / $4.99`）**。**Chrome / Firefox 浏览器扩展、国际版 Mac Direct DMG 与中国版（`.cn`）**
   不受此限，完整保留 BYOK 自带 Key 与既有免费路径 —— 代价如实写：国际版 App Store 渠道的云端翻译/解析/云语音
   不再提供 BYOK 或 Google 免费直译，免费 BYOK 路径的家保留在非 App Store 分发面。
   *(Note 2026-12-24 — `v1.26.0` 全端 BYOK 收口与渠道精简裁定，`BEL-522` / `BEL-523` / `BEL-526`。)*
   在 `BEL-519` 救急过审之后，用户同日拍板面向 `v1.26.0` 的全端边界收敛：
   ① **BYOK 单一保留面**：自 `v1.26.0` 起，**自带 API Key（BYOK）仅在 Chrome Web 扩展保留**。
   Safari 扩展（iOS / macOS）、iOS / macOS 宿主 App（国际版与中国版 —— 其中中国版 App 在人民币
   IAP 验单跑通的同一版本移除 BYOK）以及 CLI / Agent（`agent/`）全面移除 BYOK 与第三方 API Key，
   统一收敛为开箱即用的「官方托管（新人免费体验 + 订阅 / 加量兜底）+ 本机端侧离线能力」消费级形态
   （渠道能力矩阵见 `docs/domain-design.md` §7.1）；
   ② **渠道收口（`BEL-526`）**：Firefox AMO 正式退役；Mac Direct DMG 暂停分发，macOS 分发统一收口至
   Mac App Store（抢先体验走 TestFlight 公开链接）。
   代价如实写：「免费自带 Key、浏览器 → 提供方直连」这条承重线自 `v1.26.0` 起进一步收窄为**仅 Chrome
   Web 扩展一处**；Safari 扩展、双区 iOS / macOS App 与 `agent/` 不再向未付费且不使用官方托管额度的
   用户提供自带 Key 通道。纯本机端侧能力（离线 ASR / 苹果原生与离线 TTS / 本地复习与导出）仍全端永久免费。
3. **Accounts and sync are free.** The server carries only what genuinely cannot work
   without it — and the product must be complete for a signed-out user.
   *(Note 2026-09-08:)* 免费额度是**登录的附带权益**，不是登录换来的功能。用户裁定
   「必须登录才能用」：退出登录时额度令牌从本机清掉，翻译路径回到自带 key / 免费引擎，
   产品仍然完整；再登录自动领回。
   *(Note 2026-10-01.)* 「产品必须对未登录用户完整」这句，自 2026-10-01 起**只对浏览器扩展成立**。
   **App** 侧改为「**登录是前提**」（issue #532）：免费额度随登录自动到账（规则 8 注），识别语言包
   与朗读离线模型要下载到本机，两者都挂在账号与一份「配好了」的判据上 —— 在那之前，未登录的
   首页只会把人引向一堆用不了的入口。服务器仍然只承担真正无法在本机完成的事；账号与同步仍然
   免费；**不付费仍然完整** —— 变的只是「不登录」。三屏序列与判据见
   `docs/interaction-spec.md`「App 首屏三段式」。
   *(Note 2026-12-24 — `v1.26.0`，`BEL-522` / `BEL-523` / `BEL-526`。)* 自 `v1.26.0` 起，
   「未登录也拥有完整产品」**仅对 Chrome Web 扩展成立**（Firefox AMO 退役；Safari 扩展随宿主 App
   统一收敛至托管形态；`agent/` CLI / MCP 亦改为要求已登录账号的托管 `grant` / 订阅）。账号注册与
   跨端学习记忆同步仍保持免费；代价如实写：在 App Store 与 `agent/` 分发面上，云端翻译与云语音既需要
   登录，也在免费体验用完后依赖付费订阅或一次性加量包，不再存在「不登录也不付费的完整云端路径」。
4. **No tracking, no content, no third-party audience data — and server-side
   computation only as a paid, opt-in exception.** The product sends **anonymous
   usage events** (`docs/telemetry-design.md`): a fixed whitelist of event names, a
   random per-install id, and never any page content, URL, hostname, API key, email
   or server error text. The event body carries no `user_id`; the install id is
   linkable to an account through the first-party sign-in ledger `bt_auth_ok`
   (`user_id` ↔ `install_id`, kept for support and abuse investigation) and through
   `bt_grant_usage.install_id` — never for advertising, cross-site tracking, or
   resale. It is on by default, disclosed at first run, switchable off in settings;
   switching it off atomically erases that install's event rows **and the matching
   `bt_auth_ok` rows** (the account↔install link is forgotten). The free-credit
   billing ledger `bt_grant_usage` remains: it carries `user_id` / `install_id` /
   cost / timing and is kept for 90 days for reconciliation and abuse prevention,
   then deleted on schedule; opting out does not delete it. The
   *(Note 2026-10-06 — 诊断日志 L2，`36465e49`.)* **中国版不再「一个字节都不发」。** 诊断上报把
    **匿名诊断事件**（随机安装 id + 事件名 + 计数；字段白名单在 `app/diag-log.js` 的 `push` 处强制 ——
    内容 / URL / 账号 / 密钥一个键都进不来）POST 到自有后端信箱 `bt_diag_events`（**INSERT-only**）。
    它**不走遥测白名单**（没有 `track()`），是**单独披露**的一条通道：默认开、设置里可关、
    启动后 5 秒或每 40 条一批、失败静默。⇒ 两站隐私页措辞必须**同版本**改写（不再写「一个字节都不发」）；
    改这句承诺本身是域设计变更，见 #569。
   *(Note 2026-10-29 — BEL-135.)* **中国 flavor 的匿名用量白名单 ≡ 国际版**（同一 `EVENTS` / `SEAMS`）。
   入口是境内 `api.belliedmonkey.com/functions/v1/bt-ingest`（`MT_BACKEND.china.url`），**不**共东京生产、
   不走 `*.supabase.co`。诊断通道（上一段）仍独立、不并进 `track()`。原文 / 译文 / 音频 / URL / 账号 / key 仍硬禁。
   这覆盖 2026-10-24「仅 listen_* / 白名单 0 行」。境内 ingest 现网部署与回读是 Phase B，未回读不得宣称生产已对齐。
   Adding an event, a property, or a join is a
   domain-design change (governance rule below), not a code change. Model inference on
   user content (translation, quiz generation, grading) is allowed **only** when the
   user chose it and is paying for it, because it is a real recurring cost (rule 8).
   Whatever such a path processes must be disclosed for that path specifically —
   never averaged away in a claim about the product as a whole.
   *(Note 2026-09-08 — 免费额度是本规则的一个**有界例外**，`docs/learning-design.md`
   §2.1 / §8.10。)* 「服务端算力只作付费可选」的理由是推理是无上限的经常性成本；免费额度
   把成本**封顶**（每账号 0.2 美元，服务端计量强制，规则 7 的形状），封顶之后它就是规则 8
   允许我们选择承担的那种成本。代价要如实写：这条路上用户的文本**会经过我们的服务端**
   转发到提供方 —— 不保存、不记录内容、只记每次花费，且按 §2.1 第 3 条**对这条路单独
   披露**（§10 Gate F）。台账（`bt_grants`：账号 ↔ 花费总数）是账号级数据，与遥测
   **可连接**（`bt_auth_ok` 的 `user_id` ↔ `install_id`；仅支持与滥用排查，不进
   第三方）；遥测里只多两个匿名事件（领了 / 用完了）。
   *(Amended 2026-09-05. This rule used to read "No telemetry, ever … permanently
   forbidden". It was declared, never argued — issue #174 — and its cost was paid
   silently: 75 sync accounts of which 54 never produced a card, and nobody could say
   why. The owner's decision: anonymous usage events, even at the price of changing
   the privacy copy and the marketing claim. What survived is the part that was
   load-bearing — no tracking across sites, no third-party analytics, and nothing a
   user wrote or read ever leaves the device unasked.)*
5. **The server never stores media we do not own.** Third-party audio and video (a
   YouTube segment, podcast audio) is stored as a **pointer** — media id + start/end
   offsets, ~20 bytes — and replayed from the source. This is **not** a cost
   trade-off that a bigger budget could reverse: we never possess those bytes,
   obtaining them would breach the platform's terms, and redistributing them is a
   copyright matter. Full page text and screenshots are out for the same reason.
6. **Media the user generated locally may be stored — but only if the user chose
   it.** Speech synthesized by the user's own TTS engine is theirs, not a third
   party's. Such uploads are **off by default**, stated plainly in the UI, counted
   against the user's quota, and deletable in one action.
   *(Amended 2026-08-03. Rules 5 and 6 were one rule reading "the server stores no
   binary media", which conflated two different things: what we may not have, and
   what the user made. The former is a hard boundary; the latter is the user's
   call. "No binary media" was only ever an approximation of the first.)*
7. **Every account has a server-side hard quota (currently 50 MB), enforced by a
   database constraint** — never by client-side good behaviour. On reaching it: stop
   accepting new content, keep syncing progress, and say so. **Never silently drop
   data.**
8. **Charge only where the cost genuinely cannot be carried.** If some future
   feature's storage or compute is truly unaffordable, price *that feature* — and
   **never convert something already shipped free into a paid feature.**
   *(Note 2026-09-08:)* 固定的每人样品额度（0.2 美元，`docs/learning-design.md` §8.10）
   是我们**选择**承担、按设计封顶（账号级硬上限 + 日领取上限 + 小池子）的成本，不是收费
   的前奏：它永远是自带 key 之外的附加，用完的出口是「自带 key」与「社群」，不是付费。
   *(Note 2026-12-24 — `v1.26.0` 消费级订阅制主路径，`BEL-524`。)* 自 `v1.26.0` 起，App Store
   渠道（国际版 USD 与中国版 CNY）从纯消耗型加油包升级为**自动续费订阅制为主**（国际版 `$4.99/月`、
   `$29.99/年`；中国版 `¥18/月`、`¥128/年`），后台以按月刷新的高 Fair-Use 硬上限（年卡叠加年度累计
   硬封顶）保证最坏情况下保底毛利 `≥ 57.5%`（`docs/learning-design.md` §8.10.4）；既有一次性消耗包
   （`BEL-499`）退居为月度高速配额用满后的极罕见加量兜底。我们定价的是持续发生的云端模型推理成本，
   已免费出货的纯本机端侧能力与学习同步仍永久免费，Chrome Web 扩展的免费 BYOK 路径亦完整保留。代价如实写：
   2026-09-08 注记中「不是收费的前奏、用完出口不是付费」的承诺在 App Store 与 `agent/` 面正式失效，
   付费订阅成为面向大众的主续用路径。
9. **Cost is estimated before it is incurred.** Before introducing any server-side
   storage, write the bytes-per-user-per-year estimate **and its assumptions** into
   the design doc. (`docs/learning-design.md` §8.2 is the worked example.)
10. **No crippled builds.** Compliance or distribution pressure is resolved by
    narrowing *where the product is distributed* — never by shipping some users a
    version with fewer features.
11. **A server-side model feature may not ship before its local equivalent.**
    *(Added 2026-08-04 by domain-design review — see `docs/learning-design.md` §2.1.
    Appended rather than inserted next to rule 2 so that existing references to rules
    7/8/9 keep pointing at the same text.)* Any capability that depends on a model
    running on our server may be released only once the same capability already works
    on the local / self-hosted path. The hosted version may be faster or better; it
    may not be the **only** version. "Local first" on its own is a preference, and a
    preference cannot stop drift assembled from individually-sensible decisions —
    hosting always spares us the user's hardware, their configuration, and their error
    messages in eleven languages. This gate inverts that pull: **to ship the hosted
    version you must first build the local one**, so the easy path stops being a
    shortcut. Release check: *can someone who never signs in and never pays use this?*
    A "no" blocks the release.
    *(Note 2026-09-08:)* 免费额度（服务端中继 + 计量）**是**这条规则管的那种东西，而它
    通过：本地等价物（自带 key 的翻译 / 朗读 / 转写）早已出货且仍是默认；发布判据照样成立
    —— 不登录不付费的人有完整产品，额度只是让第一次翻译不必先去申请 key。
    *(Note 2026-12-24 — `v1.26.0` 发布判据按产品族收窄，`BEL-522` / `BEL-523` / `BEL-524`。)*
    本条「托管能力不可先于本地等价物出货」仍按**产品族**严格执行（端侧离线 ASR / TTS / LID / VAD /
    复习在全端优先沉淀；云端翻译的免登录自带 Key 等价路径继续在 Chrome Web 扩展完整维护），但**不再要求
    App Store（Safari / iOS / MAS macOS）或 `agent/` 单端同时提供 BYOK**。代价如实写：原发布检查
    「不登录不付费的人能否在任意分发面用上全部云端能力」在 `v1.26.0` 起仅对 Chrome Web 扩展全量成立；
    App Store 与 `agent/` 面则以「纯本机离线能力永久免费 + 新人免费体验 + 消费级订阅」作为完整交付边界。


## Interaction / UX constraints

**Interactive prototype + synchronized A/V verification route (mandatory, 2026-12-13 用户裁定；全面改走 pstack 可交互原型 + 音画实录路线，取代 2026-10-08 ~ 2026-12-12 的「Pencil 静态稿前置 + 逐像素核对」强制闸。)**

Why this route replaced static drafts: static mockups cannot expose time- and feel-dependent
defects (click lag, missing loading/disabled transitions, overlay occlusion over live media,
TTS clipping/overlap, echo loops, or narrow↔wide reflow flicker). The active workflow is fixed:

**Interactive Prototype (`pstack` Prototype playbook / `exhaust-the-design-space`, 2–3 competing variants behind one scratch switcher) → human direction sign-off → discard prototype → `Feature` implementation + `docs/interaction-spec.md` in the same commit → `verify-app` synchronized Video + Audio recording & two-stage audit (Stage A functional/state proof + Stage B independent sensory watch/listen review) → `/correct` to encode recurring UX defects into gates.**

Key rules:

- **Prototype before production code for non-trivial UX changes.** When introducing a new screen,
  re-layout, state transition, or interaction flow whose quality depends on feel, build 2–3
  competing throwaway prototypes in an isolated scratch directory behind one switcher (covering
  loading, error, empty states, and all breakpoints), record/screenshot them side-by-side, and let
  the human pick the direction before writing production code. Complex multi-surface interactions
  use `/arena` across models. Prototypes are strictly throwaway — never copy throwaway prototype
  code straight into production.
- **UI refactors and component migrations use Visual Parity.** Behavior-preserving styling/component
  migrations follow pstack's `Visual parity` playbook (freeze baseline screenshots first, verify
  zero unintended pixel diff per component).
- **Mandatory post-implementation A/V proof (`verify-app`).** No user-visible interaction change
  is done on unit tests or a single end-state screenshot alone. Verify on the real surface with
  synchronized video + audio capture and both Stage A (functional/state cross-check) and Stage B
  (independent read-only watch + listen sensory audit) per [`docs/verification-spec.md`](docs/verification-spec.md) §0.1 / §0.4.0.
- **Pencil (`.pen` / pen.dev) is now an optional visual tool (2026-12-13).** Keep
  [`.agents/skills/pencil-draft/SKILL.md`](.agents/skills/pencil-draft/SKILL.md) only for optional
  brand visual direction, major new-screen visual look-and-feel exploration, or App Store
  marketing graphics; it is **no longer** a blocking prerequisite for routine UI, interaction, or
  copy changes. Existing `design/pencil/*.pen` files remain historical archive. OpenDesign/OD
  remains a deprecated pre-2026-10-08 tool and must not be used. Internal diagnostic pages and
  developer switches remain exempt.

**Every prototype, spec, and verification pass must cover every form factor the surface has
(mandatory, 2026-10-09 用户裁定；原话「以后都要求所有设计都这样」)。** The App is **one iOS binary
for iPhone and iPad** (`TARGETED_DEVICE_FAMILY = "1,2"`) plus a macOS target, and its layout is
decided by **window width**, not by device (`@media (min-width: 720px)` in `app/style.css`). So
"a screen" is really three variants, and a prototype or verification pass that covers only one of
them is incomplete:

| Variant | When it applies | What the prototype & verification must cover |
|---|---|---|
| **窄**（mobile） | iPhone；以及 iPad 分屏 / Slide Over、Mac 缩窗 **< 720px** | 单栏、贴底通栏按钮、命中区 ≥44pt |
| **宽 · iPad** | 全屏 iPad（竖 768 / 横 1024，都 ≥720） | 触控口径：**不要依赖 hover**、命中区 ≥44pt、`<select>` 点开是原生弹层 |
| **宽 · Mac** | Mac 窗口 ≥720 | 指针口径：可以有 hover 态；Mac 专属说明/快捷键只在这边 |

Rules that follow from it:

- **Do not write an iPad-only layout.** iPad follows the wide layout; split-screen falls back to the
  narrow one by width. A separate iPad build/layout is a thing this repo does not have.
- **Write the rules into `docs/interaction-spec.md` in the same commit as the code**, naming the
  breakpoint, both variants, and the platform differences.
- If a variant cannot be exercised on the target surface, state it honestly and stop — never claim
  untested coverage.

**All user-facing interaction & layout rules live in [`docs/interaction-spec.md`](docs/interaction-spec.md)**
— the single source of truth (YouTube subtitle layout, line/paging rules, loading
state, control menu, webpage injection). When you change how translations look or
behave, update that file in the same commit. Don't scatter interaction rules here or
in code comments.

## Releasing

Before any release, work through [`docs/release-checklist.md`](docs/release-checklist.md).
It holds only what the build gates cannot see — chiefly the **cross-repo** obligation that
the two websites' privacy pages ship in the SAME version as the feature they describe
(`privacy.html` promises exactly that, in those words). A checklist is weaker than a gate;
anything on it that can become a gate should move into `build.js` and be deleted from there.

**Main-first (BEL-125):** any IA / user-visible change that has shipped (including once
`READY_FOR_SALE`) must land on **main** before a marketing cut. Run the **automatic**
main scan (`bash scripts/main-first-user-visible-scan.sh <BASE_RFS> [origin/main]` →
`docs/status/main-first-scan-…md`); do not rely on manual `git grep` alone. **Missing
scan receipt = BLOCKED** on submit/marketing paths that claim shipped IA is on main.
Hard rule + checklist: `docs/release-checklist.md`（「主干先行」）;
how-to: `docs/main-first-scan.md`. Architecture short-review checks 「用户可见是否在
main 祖先」.

**Large-merge gate (BEL-126):** before merging a large feature, **must** (not spot-check)
diff against the previous RFS tip (`scripts/tip-user-visible-diff.sh`) **and** stamp
`docs/status/merge-user-visible-checklist-<BASE8>-vs-<HEAD8>.md` against
`docs/product/user-visible-checklist.md`. Missing either = merge QD **BLOCKED**.

**Submit QD 合裁总装：** every `QD-JUDGE-submit-*` fills [`docs/quality/TEMPLATE-QD-JUDGE-submit.md`](docs/quality/TEMPLATE-QD-JUDGE-submit.md) (README · BEL-124 tip-diff · BEL-125 when claimed · BEL-126 when large-merge · HEAD钉 / NO-PPO / smoke / ASC 四端). Missing an applicable hard receipt = **BLOCKED** (no PASS / PASS-WITH-ACCEPT).

## Domain design (architecture) — REQUIRES HUMAN REVIEW

**The translation domain model is the single source of truth in
[`docs/domain-design.md`](docs/domain-design.md)** — the pipeline `source →
Extractor → units → Engine (state machine + scheduling + retry) → Renderer`, the
`DomSegmenter` / `SubtitleSource` / `TranslationCore` boundary, the
"split-by-source-kind-not-site" rule, and the "parsing is device-agnostic; device
differences only in a thin control/render adapter" principle.

**The learning/memory domain (记忆层) lives in
[`docs/learning-design.md`](docs/learning-design.md)**, with its boundary against the
translation pipeline fixed in [`docs/domain-design.md`](docs/domain-design.md) §9.
The load-bearing rule: **capture is a sink, never a source** — if the learning layer
were deleted at runtime, translation output must be byte-for-byte identical.

**Governance rule (mandatory):** any change that touches the domain design — the
model, the extractor/engine/renderer boundary, the device principle, the
`DomSegmenter` rules, the UI framework layer (`docs/domain-design.md` §10 — the
store contract, the shared-surface single-source rule, the hidden discipline, the
injected-UI boundary), or the learning layer's Collector boundary / scheduler
contract / storage tiers — **must first update `docs/domain-design.md` (and
`docs/learning-design.md` where it applies) and pass human domain-design review
before the code changes.** Do not refactor the architecture or add per-site /
per-device branches to the segmenter without that review. Routine bug fixes that
conform to the existing model do not require it. Architecture short-review also
checks 「用户可见是否在 main 祖先」 — a shipped IA item that exists only on a submit
tip fails that check (`docs/release-checklist.md`「主干先行」).

## Provider registry & region flavors (合规双分发) — domain design

**The provider transport model lives in [`docs/domain-design.md`](docs/domain-design.md) §7** and is
governed by the same human-review rule above. Key invariants:

- **One registry, four consumers.** `build/providers.config.js` is the single
  source of truth for providers; the build emits `content/providers.gen.js`
  (`window.MT_FLAVOR` + `window.MT_PROVIDERS`) read by the transport, options, and
  popup. Do **not** re-introduce a hardcoded provider list anywhere.
- **Transport is format-keyed, not vendor-keyed** (`google` / `chat-compat` /
  `responses-compat` / `translate-compat`). The format is declared by the endpoint URL's
  path suffix first and the registry `type` second, family-closed so a suffix only picks
  a variant within one capability — see `docs/domain-design.md` §7. Never hardcode a
  vendor endpoint in `translation-api.js`.
- **Never concatenate anything onto a user-supplied URL.** `defaultEndpoint` is a complete
  request URL; `content/wire-format.js` is the only place an address is resolved, and its
  legacy branch (which reproduces the pre-2026-08 `base + path` behaviour for installs
  that never migrated) is permanent — usage telemetry (rule 4) cannot justify deleting
  it either: the installs that never migrated are precisely the ones that stopped
  updating, so they are the ones no event would ever come from.
- **Region flavor is decided at build time, never at runtime.**
  `node build.js --flavor global|china` and `bash build-safari.sh [china]` produce
  two independent binaries / bundle ids (`com.belliedmonkeytranslator` vs
  `com.belliedmonkeytranslator.cn`) → two App Store app records. Rationale: China
  mainland legal isolation (App Store Guideline 5 / MIIT) forbids OpenAI/ChatGPT
  references, and one app record serves one binary to all storefronts.
- **China build is brand-free and gated.** The china flavor carries no
  disallowed foreign brands and no vendor brand strings; `build.js` runs the
  `build/china-gate.js` **compliance gate** over `dist-china/` and fails on any hit.
  Any change to china-flavor providers/labels must keep that gate green.

## Linear 状态实时同步（强制，2026-12-12 用户裁定）

**每次动作都必须同步更新对应的 Linear 相关项（`BEL-*`），确保 Linear 永远反映项目的最新状态。**

- **必须更新的时机**：开始推进（状态 / 进展）、提交或合入 PR、完成测试 / 验证 / 评测、发现附带问题需另建后续单（并关联原票）、停点变化或阻塞解除、收到用户新裁定、以及认关结案。
- **更新内容要求**：每次评论或建单须写明 **做了什么、实测/回读结果与证据指针（commit / PR / 报告路径或校验摘要）、当前停点或下一步**；严禁写入任何密钥、令牌、邮箱或用户敏感信息。
- **关票边界**：只有满足验收且获用户明确认关许可时，才可将票标为 `Done`；未获许可只更新评论与进展，不擅自关票。
- **无写入通路时的诚实兜底**：若当前机器或会话未配置 Linear API / MCP / CLI，**不得假装已更新，也不得绕过鉴权**；必须在当次汇报中明确标注「Linear 未写入（阻塞）」，同步给出可直接落单的完整文本与目标状态，待通路恢复后第一时间补齐。

## 公开评测与实验台账（强制，2026-12-12 用户裁定）

**凡完成的模型选型评测、性能/延迟实验与基线研究——包括测过决定不采用的否定结论——脱敏去秘后都必须公开落进本仓库，汇总至 [`docs/evaluations.md`](docs/evaluations.md)，并由 [`README.md`](README.md) 与 [`README.zh-CN.md`](README.zh-CN.md) 索引。**

- **目的**：让外部用户与贡献者清楚看到大肚猴翻译的每一次模型取舍与工程判断都基于可复核的严肃实验，而不是拍脑袋或营销话术。
- **对号落账（不造第二套孤岛）**：
  - 候选模型调研 / 评测 / 拒选 → `models/<slug>.md` + `models/README.md`（由 `test/models-index.test.js` 守护）；
  - 真实端点参数 / 延迟 / 可达性实测 → `/perf-tune` 落 `build/perf-ledger.config.js` 并更新 `docs/model-recommendations.md`（由 `test/perf-ledger.test.js` 守护）；
  - 可复现组件 / 端到端实验 → `docs/qa/experiments/<exp-id>/` + `docs/qa/experiments/README.md`；
  - 分形态基线协议与参考集 → `docs/baselines/` + `eval/baselines/`；
  - 以上任何新增或状态变更，**同步更新总索引 `docs/evaluations.md`**（由 `test/evaluations-index.test.js` 守护）。
- **诚实与去敏铁律**：
  - 每项公开记录必须写清 **日期、样本/数据集、口径来源（自测 / 第三方 / 厂商自报）、`qualityPass` 与语义人审数、以及最终产品裁定（`adopted` / `rejected` / `parked` / `watch` / `pending`）**；严禁把研究脚本时延或组件自动分混写成产品端到端通过。
  - **否定结果与自我纠偏必须留档**，不得只展示好看的数据或静默删除失败实验。
  - 落仓前必须去敏：严禁出现密钥、令牌、邮箱、原始设备 UDID、用户隐私数据或仅供私域机器访问的本地路径（如 `/workspace/...`）。

## Change documentation — every change gets a GitHub issue

**All changes must be recorded in a GitHub issue** (`gh issue create`) — or in the
corresponding **Linear issue (`BEL-*`)**, which is the live source of truth for
project task tracking (see above) — capturing, for each problem addressed: the
**problem** (what was wrong + how it was observed), the **solution** (what changed
and where), and the **reasoning behind it** (root cause, why this approach,
trade-offs/alternatives considered). Keep the issue updated as related work lands,
and reference it from commits/PRs. The goal is a durable record of not just *what*
changed but *why* — so the thinking behind each fix is preserved, not just the diff.

## Release state — never inferred from this repo

**Anything about publishing (which stores the product is live on, at what version,
under which listing) must be looked up in gbrain first, never derived from the
repo.** No git tag, no GitHub release, and no store link in the README says
anything about whether a build shipped — those are simply not how this project
tracks releases. The store listings, app record ids, legal pages and per-platform
status live in the marketing-site content indexed in gbrain
(`belliedmonkey-cc` / `belliedmonkey-com`).

This is not a style preference; reasoning from the repo produces confidently wrong
answers. On 2026-07-28 the absence of tags was read as "never published" while both
the App Store and the Chrome Web Store had live listings, and the local (gitignored)
Xcode project was read as the shipped version while App Store Connect was two
versions ahead of it.

The same asymmetry applies inside a release: `package.json` is the source of truth
for the *version*, but only the store knows the last accepted *build number*.

## Shared agent surface — single source

The working tree is the single source of truth for agent instructions, project skills,
and MCP configuration. Never create duplicate instruction files or shadow skill roots.

| What | Single source | Rule |
|---|---|---|
| Instructions | [`AGENTS.md`](AGENTS.md) | Primary and sole project instruction file. Do **not** create `CLAUDE.md` or `REASONIX.md` — extra copies drift (`test/host-parity.test.js` enforces this). |
| Project skills | `.agents/skills/<name>/SKILL.md` | Single project skill root (migrated from legacy roots under BEL-467). Keep `.claude/skills`, `.reasonix/skills`, and `.agent/skills` absent. User-level `~/.agents/skills/` symlinks may point at this repo's `.agents/skills/`. Every skill must declare `name:` and `description:` in YAML frontmatter. |
| MCP servers | project-root `.mcp.json` | Single source for project-scoped MCP server declarations; never commit personal absolute paths or inline credentials. |

### 待办（人要做的事）与外部 Issue 巡检

- **所有需要用户人工去做、或要等外部结果的事，一律写进 `.local/TODO.md`**（gitignored，不提交）。开工先读它，只有拿到独立回读证据才可标 `[x]`。
- **开工同时跑一次 `npm run issues`**（`scripts/issues-triage.js`）：挑出外部 issue / PR 中尚未回复的条目，及时响应。

### Skill routing

When the user's request matches an available project skill under `.agents/skills/`, load its `SKILL.md` first:
- Release to any of the six store surfaces → [`.agents/skills/store-release/SKILL.md`](.agents/skills/store-release/SKILL.md)
- Adding or measuring a provider/model → [`.agents/skills/perf-tune/SKILL.md`](.agents/skills/perf-tune/SKILL.md)
- Re-shooting or extending a store preview video → [`.agents/skills/preview-video/SKILL.md`](.agents/skills/preview-video/SKILL.md)
- Interactive UI/audio verification → [`.agents/skills/verify-app/SKILL.md`](.agents/skills/verify-app/SKILL.md)
- Formal sync / engine verification → [`.agents/skills/verify-learn-sync/SKILL.md`](.agents/skills/verify-learn-sync/SKILL.md), [`.agents/skills/verify-translation-core/SKILL.md`](.agents/skills/verify-translation-core/SKILL.md)

## Parallel agent sessions — one worktree each

This repo is routinely worked by **several agent sessions at once**. They must not share
a working tree: HEAD is shared (a `git switch` moves the floor under other sessions) and
`.local/TODO.md` is shared across branches and sessions.

**The rules:**

1. **One parallel task = one worktree.** Start each parallel line of work with
   `git worktree add` (e.g. under `.local/worktrees/<task>` or `/Users/belliedmonkey/wt-<task>`),
   never by reusing or switching branches in the main tree.
2. **Never switch branches in a shared tree.**
3. **Route work by talking to the session, not by writing it into `.local/TODO.md`.** TODO
   records what the *repo* owes; it does not address a particular agent.
4. **Verify active worktrees** with `git worktree list`.

## Verification — governed by the verification spec

**All verification / testing is governed by the single source of truth,
[`docs/verification-spec.md`](docs/verification-spec.md). Every verification/testing
task MUST follow it exactly.** The load-bearing rule:

> **Every verification runs the FULL MATRIX of every surface the product has been
> adapted to — a full regression, every time.** Current matrix: **iPhone Safari** &
> **iPad Safari** (Xcode Simulator) + **macOS Safari**, **macOS Chrome/Edge**, and
> **Firefox desktop** (real Mac, sandboxed). Once a device/browser is adapted, it is
> permanently added to the matrix. Verifying on one surface is **not** verification.

单功能开发与音画实录自验先读 [`.agents/skills/verify-app/SKILL.md`](.agents/skills/verify-app/SKILL.md) 和 [`.agents/skills/verify-app/features/`](.agents/skills/verify-app/features/README.md)；发版前回归仍按本段的全矩阵，这份技能不取代 `docs/verification-spec.md`。

The spec also carries: the per-surface build→install→enable→open-URL→drive commands,
the `npm test` automated gate (green before every push), the verification-honesty
rules (a DOM element existing is NOT proof; screenshot the built+loaded extension;
**screen-RECORDING** for behavior-over-time bugs; state what was vs wasn't verified),
the **cua-driver-only** dev norm, and the cua-driver tooling reference. The itemized manual scenarios remain in
[`docs/regression-tests.md`](docs/regression-tests.md); the historical device-run log
is in [`docs/device-verification.md`](docs/device-verification.md).

### Rule ↔ Enforcement

| Rule / Invariant | Owning Source | Automated Gate |
|---|---|---|
| No unguarded `chrome`/`navigator`/`ResizeObserver`/`matchMedia` in `vm`/Node 20 | Callers (`src/store/settings-store.js`, `src/**/*`) | `test/vm-globals-guard.test.js` (lint + `{}` VM boot + `myLangOf({})`) |
| No `aria-modal` (collapses WKWebView AX tree); inert background siblings instead | `src/shared/modal-inert.js` (`acquireModalInert`) | `test/modal-ax-and-sections.test.js` + `verify-app-bundle.js` |
| 7 top-level `<section>`s strictly mutually exclusive (`visible === 1`) | `src/app/sections.js` (`showOnlySection`, `TOP_SECTIONS`) | `test/modal-ax-and-sections.test.js` + `verify-app-bundle.js` |
| Settings actions stay in `<SettingsToast>` and never write global `#status` | `src/app/settings-view.jsx` (`showToast`) | `test/settings-toast-isolation.test.js` + `verify-app-bundle.js` |
| Shared `.ef-row`/`.adv-params-panel` vertical sizing (`flex: 0 0 auto`, 44px App controls) & dark `--switch-track` contrast | `src/shared/settings/settings.css`, `app/style.css`, `build/palette.config.js` | `test/settings-parity.test.js` + `test/palette-contrast.test.js` + `verify-app-bundle.js` + `verify-extension-smoke.js` |
| Every third-party script under `extension/vendor/` belongs to a `<pkg>/VERSION` SHA-256 + `LICENSE` manifest (`pdfjs/legacy` forbidden); CWS readability / anti-obfuscation rules pass across `extension/` and `DIST` | `extension/vendor/`, `build/cws-readability-gate.js` (`auditDir`, `verifyVendorDir`) | `build.js` (`cwsReadabilityGate`) + `test/cws-readability-gate.test.js` + `test/vendor.test.js` |
| No synchronous `await ...finalize(through:)` inside an `AsyncStream` `.yield(...)` audio-feed loop / pre-finish stream, and no `SpeechAnalyzer.finalize*()` raced inside `withTaskGroup` (ignores cancellation); non-daemon `run_command` carries default `NotificationTimeoutSeconds` | `app/native/speech-bridge.swift`, `eval/bench/runners/sa-batch-mac.swift`, `scripts/check-swift-sa-finalize.js`, `.agents/hooks.json` | `test/swift-sa-deadlock-gate.test.js` + `scripts/check-swift-sa-finalize.js` + `.agents/hooks.json` (`PreToolUse` `pstack-deadlock-guard`) |
| Any App UI image-accepting `<input type="file">` (triggers iOS WKWebView "Take Photo") has English `NSCameraUsageDescription` in `Info.plist` + all 13 `<lproj>/InfoPlist.strings` (Guideline 2.1(a) + 4) | `scripts/sync-app-assets.js` (`PLIST_KEYS`, `PLIST_L10N`, `PLIST_L10N_KEYS`) | `test/appstore-review-gates.test.js` (G1) + `test/build-scripts.test.js` (`plutil -lint`) |
| App Store host sources (`src/app/`, `app/`) carry zero third-party API key steering links and zero 3.1.1 paid-unlock copy (Guideline 3.1.1; zero allowlist) | `src/app/`, `app/`, `extension/_locales/en/messages.json` | `test/appstore-review-gates.test.js` (G2) + `test/iap-client.test.js` |
| App Store hosted-only builds — Intl `--appstore` (`dist-appstore/` + `dist-app-appstore/`) and China `--flavor china --hosted-only` (`dist-china-appstore/` + `dist-app-china-appstore/`, default in `build-safari.sh china`) for iOS + MAS macOS host App & Safari extension — strip Google free translate, all third-party commercial/custom API key engines, cloud TTS/STT keys, xAI Grok STT, and third-party `keyUrl`/MaaS hosts (`MT_HOSTED_ONLY=true`; Guideline 3.1.1 & `BEL-523`), while Chrome Web Extension (`dist/` & `dist-china/`) keeps BYOK | `build.js` (`--appstore`, `--flavor china --hosted-only`), `build-safari.sh`, `build/app-bundle.js`, `build/ext-bundle.js`, `scripts/sync-app-assets.js`, `src/lib/registry.js` | `build.js` (`appStoreHostedOnlyGate` + `complianceGateChina`) + `test/appstore-review-gates.test.js` (G3–G5) |
| Hosted-only storage upgrade convergence, bidirectional relay credential guard, and static undefined-symbol gate (`BEL-559`): (1) `EngineState.hostedSanitizePatch` + `EngineState.needsSetup` enforce `^bmg_`-only readiness across App, Extension, VaultPull, AppVault, and SW (`HOSTED_ONLY=true`); (2) `RequestShape.build` + `background.js proxyFetch` unconditionally block non-`bmg_` keys from reaching `grant*` engines or `relayHosts` even with empty `owner`; (3) `LearnGrant.active/status/plan` require `chat` slot `^bmg_` and overwrite stale BYOK keys in hosted-only; (4) `src/pages/*.jsx` and `src/app/*.jsx` carry zero undefined bare function calls | `extension/content/engine-state.js`, `extension/content/request-shape.js`, `extension/content/content-main.js`, `extension/background.js`, `src/shared/grant.js`, `src/lib/vault-pull.js`, `src/app/settings-model.js`, `app/vault-mirror.js` | `test/bel559-hosted-upgrade-statechart.test.js` (bidirectional guard + 6×4 storage upgrade matrix + 144×6 `/statechart` invariants + `50d1feba` falsification + static undefined-symbol gate) |
| Reproduce before fixing any bug (if unreproducible, stop and get explicit human review of the fix plan before editing code); interactive / visual / UI / audio bug fixes MUST record paired BEFORE (pre-fix baseline build) and AFTER (post-fix build) comparison videos on the real surface (`docs/verification-spec.md` §0.1.0, pstack `/correct` 2026-12-26) | `docs/verification-spec.md` (§0.1.0), `.agents/skills/verify-app/SKILL.md`, `scripts/check-repro-gate.js` | `scripts/check-repro-gate.js` + `test/repro-before-after-gate.test.js` (falsified on BEL-555 post-only mistake) |

### Agent Workflow & Context Hygiene (`pstack` / BEL-377)

- **Role routing (`~/.agents/pstack-models.md`)**: Configured via `/setup-pstack` (`# defaults: 3`, `# budget: large (xhigh)`, all 9 roles set to `gemini-4-neon-xhigh`). In Antigravity (`invoke_subagent`), custom model slugs map onto `inherit`/`pro`/`flash`/`flash_lite` tiers without multi-vendor subagent isolation unless invoked explicitly via `agy -p --model <slug>`.
- **Milestone session-splitting (`Guard the Context Window`)**: Keep one deliverable per clean context — split full-matrix audits, bug-fix waves (Coordinator + independent fresh-worktree subagents), interactive prototype + feature builds, and store submission/release cuts (plus dedicated deep technical investigations such as ECAPA LID `/interrogate` + `/arena`) into separate sessions rather than stacking milestones onto a bloated context.
- **Pre-PR `/no-comments` + `/unslop`**: Before pushing or opening a PR, run `comment-sicko` scoped to recent fix/diff files to strip pure ticket-archaeology tags (`// BEL-xxx:` with no WHY) and code-restating noise while preserving non-obvious WHY / Apple OS / WebKit / compliance / regression comments, and run `/unslop` on modified prose and docs.

## Troubleshooting — governed by the troubleshooting handbook

**When something misbehaves at runtime** — network, backend, real-device behaviour, an
intermittent failure — the single source of truth is
[`docs/troubleshooting.md`](docs/troubleshooting.md). Every such investigation MUST follow
it, and MUST write its findings back into it. The load-bearing rule there:

> **Where the evidence lives decides what you can find out.** A failure the server never
> saw — a fetch that timed out, a DNS/TLS error, anything the UI shows as
> 「连不上服务器」 — leaves **no server log and no telemetry** (the report rides the same
> broken network). "The logs are clean" is therefore **not** "there was no problem"; that
> class is diagnosed **on the device**.

It carries: the **China-backend access recipe** (the box is reached through Tencent Cloud
TAT via `uvx tccli` + the credentials in `.local/keys.md` — **SSH is a dead end**, there is
no password), the log-reading recipes with their read-back criteria, and the findings
already established so the next session does not re-run them. Anything there that can
become a gate moves into `build.js` / `test/` and is **deleted from the handbook** — a
checklist is weaker than a gate.

## Build & run

```bash
node build.js                     # global Chrome build (BYOK intact) → dist/ (+ belliedmonkeytranslator.zip)
node build.js --appstore          # global Safari/App hosted-only → dist-appstore/ + dist-app-appstore/
node build.js --flavor china      # china Chrome build (BYOK intact) → dist-china/ (+ -china.zip); runs the compliance gate
node build.js --flavor china --hosted-only  # china Safari/App hosted-only → dist-china-appstore/ + dist-app-china-appstore/
node build.js firefox             # Firefox build → dist-firefox/ + .xpi
bash build-safari.sh              # global Safari iOS Xcode project (hosted-only; needs FULL Xcode)
bash build-safari.sh china        # china Safari iOS Xcode project (hosted-only; bundle id …​.cn)
bash build-safari.sh global macos # global Safari macOS — the SAME tree as iOS (see below)
BUILD_NUMBER=11 bash build-safari.sh global macos   # also set the upload build number
```

- Source lives in `extension/`; `build.js` copies it to `dist/` and validates.
- Icons: real PNGs in `extension/icons/` (source `icon.svg`). The build FAILS if
  they aren't genuine PNGs — don't emit SVG renamed to `.png`.
- **One flavor, one tree — both platforms share it.** The converter emits a
  dual-platform project (targets/schemes `… (iOS)` and `… (macOS)`, folders
  `Shared (App)` / `iOS (App)` / `macOS (App)`), and `platform` only selects which
  archive instructions you get plus the macOS-only Info.plist keys. Do **not**
  generate a `--macos-only` tree: its flat layout has no `Shared (App)`, which is
  the exact thing `scripts/sync-app-assets.js` patches, so nothing reaches it —
  the host app then ships the converter's 979-byte template instead of ours
  (`dist-app/Main.html` is ~19.5 KB). That shipped in macOS 1.4.0/1.4.1/1.4.2 — **historical
  version numbers (2026-08 及更早的读数，已过时)**; the current release baseline is
  `docs/release-baseline-1.19.3.md`, and live store state is read from gbrain / ASC, never
  from this repo. `app:sync` now **fails loudly** on such a tree instead of printing "未生成，跳过".
- Archive from the command line with the platform's scheme (the script prints the
  exact invocation). Build numbers count per platform, but
  `CURRENT_PROJECT_VERSION` is written project-wide, so pass
  `CURRENT_PROJECT_VERSION=<n>` to `xcodebuild` when archiving the other platform
  without re-running the script.
- `npm run verify:ios` works on macOS archives too — it reads the resource root off
  the bundle (`Contents/Resources/` on macOS, bundle root on iOS). It used to
  assume iOS and report all 71 dist files missing.
- `build-safari.sh <flavor> <platform>`: flavor `global|china`, platform
  `ios|macos`. **Every run re-applies** the project settings — version (from
  `package.json`), both bundle ids, display name, and the Info.plist keys the
  stores require (`ITSAppUsesNonExemptEncryption` and `LSApplicationCategoryType`;
  the latter is macOS-only in effect but written always, because one tree serves
  both platforms and a missing category fails macOS upload with 90242).
  Only your signing config is preserved.
  `safari-project*/` is gitignored, i.e. purely local state, so the script is the
  only thing keeping it from drifting — an earlier version skipped all
  post-processing when the project already existed, and `MARKETING_VERSION` sat
  at 1.0 while `package.json` reached 1.2.0 (**historical reading, 2026-08 及更早，
  已过时**; current version authority is `package.json`, release baseline
  `docs/release-baseline-1.19.3.md`).
- Build numbers are **not** derived: App Store requires them to increase per
  platform, and iOS/macOS count separately. The script only writes
  `CURRENT_PROJECT_VERSION` when `BUILD_NUMBER=` is given; otherwise it keeps the
  existing value and tells you to check App Store Connect. The repo cannot know
  the store's state — see the release-state rule below.

## Architecture & Engineering Reference

- **Runtime zero-dependency** (build-time devDependencies only: esbuild / react pinned in `package-lock.json`, Node ≥20 for `npm test`, ≥22 for Chrome gates).
- **Critical Safari iOS bug**: the background service worker goes permanently `undefined` after device lock on Safari iOS, so all translation API `fetch()` calls live in `extension/content/translation-api.js` (content script context); `background.js` handles storage init and settings sync only.
- **Provider registry & model params**: `build/providers.config.js` → `content/providers.gen.js` (`window.MT_PROVIDERS`), `build/model-params.config.js` → `window.MT_MODEL_PARAMS`, and `build/perf-ledger.config.js` (measured via `/perf-tune`, `scripts/perf-probe.js`). Never re-state model names, endpoints, or provider lists outside the registry. Cache: in-memory Map (1000 entries) + `chrome.storage.local` (TTL 12h), keyed `tr:{provider}:{lang}:{text}`.
- **Content script load order** (IIFE, no ES modules): generated registries (`i18n-messages.js`, `palette.gen.js`, `providers.gen.js`, `langs.gen.js`, `stt.gen.js`) → `translation-core.js` → `lang-detect.js` → `wire-format.js` → `request-shape.js` → `translation-api.js` → `dom-processor.js` → `floating-button.js` → `content-webpage.js` → `content-youtube.js` → `content-main.js`.
- **i18n**: keys in `extension/_locales/<locale>/messages.json` (`default_locale`: `en`, forked to `zh_CN` in China build). Content scripts use `TranslationCore.t(key, fallback)`; pages use `PageI18n`. Always pass a Chinese fallback; never hardcode user-visible CJK copy outside a `t()` fallback.
- **Key DOM markers**: `.mt-translation`, `data-mt-processed`, `data-mt-translatable`, `data-mt-hidden`, `data-mt-flow-fix`, `data-mt-pos-fix`, `#mt-yt-overlay` (`.mt-yt-orig` / `.mt-yt-trans`), `#mt-fab`.
- **Gate trigger table** (details in `docs/verification-spec.md` §3): `npm test` (every push), `test:layout` (`content/**`, `styles/**`), `test:smoke` (transport), `test:app` (`app/**`, `options/**`, `app-bundle`), `test:idb` (`DB_VERSION`), `test:learn`, `test:listen`, `test:quick`, `test:asr`, `test:docs`, `test:wipe`, `test:inbox`, `test:chrome-cleanup`.
- `extension/content/translation-api.js` — multi-provider translate + cache.
- `extension/content/dom-processor.js` — webpage paragraph detection + injecting `.mt-translation`.
- `extension/content/content-webpage.js` — webpage orchestration.
- `extension/content/content-youtube.js` — YouTube bilingual subtitles.
- `extension/content/content-main.js` — entry point; routes YouTube vs webpage.
- `docs/adapter-architecture.md` — planned per-layout adapter design (not yet implemented).

## Gotchas (hard-won)

### YouTube subtitles
(Layout/interaction rules → `docs/interaction-spec.md`. Technical gotchas below.)
- **Transcript via `/api/timedtext` is pot-gated.** Fetching the caption track URL
  directly returns empty (HTTP 200, 0 bytes) — YouTube requires a pot/anti-bot token.
  Don't forge it. Instead **capture YouTube's OWN request**: `yt-hook.js` hooks
  `fetch`/`XHR` and reuses the response YouTube's player already fetched (valid token).
- **Inject the hook as `world:"MAIN"`** (manifest content_scripts). A `<script src>`
  injection is blocked by YouTube's strict-dynamic CSP. `world:MAIN` is browser-injected
  and bypasses page CSP (Chrome 111+ / Safari 16.4+).
- **CC must be on** for YouTube to fetch the transcript; `enable()` clicks it on.
- **Poll, don't observe.** Drive the display with a `setInterval` (~250ms) reading
  `video.currentTime`; a `MutationObserver` on the player subtree + our own writes
  caused a feedback loop that froze the page.
- Mobile (`m.youtube.com`) uses the SAME caption DOM/player as desktop.
- YouTube enforces **Trusted Types**: no `innerHTML`/`insertAdjacentHTML`; use
  `textContent` + `createElement`.

### Safari / iOS
- Content scripts can be injected **twice** in the same frame — guard against
  double-init (`window.__mtMainLoaded`) and make DOM injection idempotent, or
  translations duplicate.
- **No hot reload on iOS.** Resources are bundled at Xcode build time; to test a
  code change you must re-Run in Xcode (⌘R), which reinstalls. Refreshing the
  page only re-runs the already-bundled code.
- The Safari converter (`safari-web-extension-converter`) **references `dist/`
  by relative path** (`../../../dist`) instead of copying — keep `dist/` in place
  and rebuilt; re-Run in Xcode picks up changes.
- Don't pipe the converter through `grep|tail` — a closed pipe (SIGPIPE) can cut
  off its resource step.

## Regression testing — run BEFORE every push (mandatory)

**Every change must pass regression tests before it is pushed — a hard gate.** The
full procedure is in [`docs/verification-spec.md`](docs/verification-spec.md); in short:

1. **Automated logic suite — `npm test`** (`node test/run.js`; no test framework, no jsdom —
   build-time devDependencies only, per `docs/domain-design.md` §10) **must be green**
   before you push; add/update tests in the same commit when you change logic.
2. **Full-matrix manual/device verification** — for any change with a runtime surface,
   work the relevant [`docs/regression-tests.md`](docs/regression-tests.md) scenarios on
   **every adapted surface** (iPhone + iPad Simulator; macOS Safari/Chrome/Firefox on the
   real Mac, sandboxed), driven via **cua-driver only**, screenshotting every visual item.

Never push on a red suite; never claim coverage of a matrix surface you didn't run.

### Enforced release & verification rules (`pstack /correct` rule table)

Every recurring release/verification lesson must stay paired with its structural gate and test (never a prose-only rule):

| Rule | Enforced by | Guard test |
|---|---|---|
| Same version tag must match shipped bytes | `assertVersionIntegrity` (`scripts/lib/release-gate.js`) | `test/backend-inject-gate.test.js` |
| No placeholder / wrong-flavor `MT_BACKEND` in artifacts | `assertBackendInjected` (`scripts/lib/release-gate.js`) | `test/backend-inject-gate.test.js`, `test/build-scripts.test.js` |
| Direct macOS DMG must be Universal, signed, notarized, stapled | `assertMacDmgShippable` (`scripts/lib/release-gate.js`) | `test/gh-release-dmg.test.js` |
| Full-matrix regression receipt (`A0` + `R1`–`R4`, `R6`–`R7`, `R9`–`R11`; Row 5 Firefox AMO retired 2026-12-24; Row 8 Windows 11 retired 2026-12-19; Mac Direct DMG paused 2026-12-24; `BEL-124`/`125`/`374`) required before external submit/publish (`asc-submit` / `cws-publish` / `gh-release`) | `assertReleaseMatrixReceipt` (`scripts/lib/release-gate.js`) + `scripts/release-matrix.js` | `test/release-matrix-gate.test.js` |
| Public repo never leaks private paths, emails, or secrets | `scripts/check-boundary.js` + `.gitleaks.toml` | `npm run boundary` + CI gitleaks |

## Conventions

- **Never brand or describe this product with another product's name.** Use our
  own naming for the product and its features (no other product's brand in code,
  docs, or UI).
- Commit messages: conventional style (`fix(youtube): …`), and end with the
  project's agent collaborators — all three lines:

  ```
  Co-Authored-By: opencode <noreply@opencode.ai>
  Co-Authored-By: DeepSeek V4.1 Flash <noreply@deepseek.com>
  Co-Authored-By: GLM 5.3 <noreply@zhipuai.cn>
  ```
- Don't commit to `main` directly; use a feature branch.
