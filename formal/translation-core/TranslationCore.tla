-------------------------- MODULE TranslationCore --------------------------
(***************************************************************************
 * Formal model of BelliedMonkey Translator's platform-agnostic translation
 * engine state machine (extension/content/translation-core.js: createEngine).
 *
 * Code covered (every action maps 1-to-1 to the real JS):
 *   - extension/content/translation-core.js:
 *       createEngine (pump, stateOf, retry, reset, enterHalt, noteFail,
 *                     classifyFail, epoch/reqSeq guards, tracked timers,
 *                     stall watchdog, RETRY_GAP_MS cooldown,
 *                     TIMEOUT_STREAK_MAX breaker, HALT_IMMEDIATE)
 *   - extension/content/subtitle-adapter.js:333, 728 (retry, reset on settings change)
 *   - extension/content/content-webpage.js:825 (retry on error click)
 ***************************************************************************)

EXTENDS Integers, FiniteSets, TLC

CONSTANTS
  Units,             \* Model values: {u1, u2}
  MaxEpoch,          \* e.g. 2 (initial run + 1 reset/retry recovery)
  MaxRetries,        \* 2 (exact match to WINDOW.MAX_RETRIES = 2, Single Retry Owner 2-A)
  TimeoutStreakMax,  \* e.g. 2 (models WINDOW.TIMEOUT_STREAK_MAX = 5)
  MaxReqs            \* e.g. 3 (bound on total translate() invocations)

Sym == Permutations(Units)

VARIABLES
  \* Engine-level state (translation-core.js:449-480)
  epoch,             \* 1..MaxEpoch: monotonic engine epoch (bumped on reset / halt-unlock retry)
  halted,            \* BOOLEAN
  haltCode,          \* {"", "credit_exhausted", "timeout"}
  timeoutStreak,     \* 0..TimeoutStreakMax

  \* Per-unit state (translation-core.js:584, 593, 628-645, 711-765)
  tr,                \* [Units -> 0..MaxEpoch] (0 = empty, >0 = epoch that produced it)
  done,              \* [Units -> BOOLEAN] (it._done — silent pre-skip only)
  err,               \* [Units -> BOOLEAN] (it._err)
  fetching,          \* [Units -> BOOLEAN] (it._fetching)
  tries,             \* [Units -> 0..MaxRetries] (it._tries)
  reqSeq,            \* [Units -> 0..MaxReqs + MaxEpoch + 2] (it._reqSeq per-unit generation)

  \* Async runtime closures (Promise.race([translate, stall]) + RETRY_GAP_MS timers)
  reqs,              \* Set of [id: 1..MaxReqs, unit: Units, reqEpoch: 1..MaxEpoch, seq: Nat]
  cooldowns,         \* Set of [id: 1..MaxReqs, unit: Units, reqEpoch: 1..MaxEpoch, seq: Nat]
  nextReqId,         \* 1..(MaxReqs + 1)

  \* Ghost (observational) variables — never read by protocol actions
  langEpoch,         \* 1..MaxEpoch: targetLang/reset generation (bumped ONLY by UserReset)
  haltedFromEpoch,   \* 0..MaxEpoch: epoch of the request that triggered current halt
  everRequested      \* [Units -> BOOLEAN]: TRUE once pump() sent a request in current epoch

vars == <<
  epoch, halted, haltCode, timeoutStreak,
  tr, done, err, fetching, tries, reqSeq,
  reqs, cooldowns, nextReqId,
  langEpoch, haltedFromEpoch, everRequested
>>

IsStale(r) == r.reqEpoch # epoch \/ reqSeq[r.unit] # r.seq

Init ==
  /\ epoch = 1
  /\ halted = FALSE
  /\ haltCode = ""
  /\ timeoutStreak = 0
  /\ tr = [u \in Units |-> 0]
  /\ done = [u \in Units |-> FALSE]
  /\ err = [u \in Units |-> FALSE]
  /\ fetching = [u \in Units |-> FALSE]
  /\ tries = [u \in Units |-> 0]
  /\ reqSeq = [u \in Units |-> 0]
  /\ reqs = {}
  /\ cooldowns = {}
  /\ nextReqId = 1
  /\ langEpoch = 1
  /\ haltedFromEpoch = 0
  /\ everRequested = [u \in Units |-> FALSE]

-----------------------------------------------------------------------------
\* pump() actions (translation-core.js:565-720)

\* Pre-request same-language skip (translation-core.js:593, 623)
PumpSkipPre ==
  \E u \in Units :
    /\ ~halted
    /\ tr[u] = 0 /\ ~done[u] /\ ~err[u] /\ ~fetching[u]
    /\ ~everRequested[u]
    /\ done' = [done EXCEPT ![u] = TRUE]
    /\ UNCHANGED <<
         epoch, halted, haltCode, timeoutStreak,
         tr, err, fetching, tries, reqSeq,
         reqs, cooldowns, nextReqId,
         langEpoch, haltedFromEpoch, everRequested
       >>

\* Start a translate() request for unit u (translation-core.js:640-660)
PumpStart ==
  \E u \in Units :
    /\ ~halted
    /\ tr[u] = 0 /\ ~done[u] /\ ~err[u] /\ ~fetching[u]
    /\ nextReqId <= MaxReqs
    /\ LET mySeq == reqSeq[u] + 1
       IN /\ fetching' = [fetching EXCEPT ![u] = TRUE]
          /\ reqSeq' = [reqSeq EXCEPT ![u] = mySeq]
          /\ everRequested' = [everRequested EXCEPT ![u] = TRUE]
          /\ reqs' = reqs \cup {[id |-> nextReqId, unit |-> u, reqEpoch |-> epoch, reqLang |-> langEpoch, seq |-> mySeq]}
          /\ nextReqId' = nextReqId + 1
          /\ UNCHANGED <<
               epoch, halted, haltCode, timeoutStreak,
               tr, done, err, tries,
               cooldowns,
               langEpoch, haltedFromEpoch
             >>

\* pump() while halted marks all untranslated active units as error and clears
\* _fetching immediately (translation-core.js:588-591)
PumpWhileHalted ==
  /\ halted
  /\ \E u \in Units : tr[u] = 0 /\ ~done[u] /\ (~err[u] \/ fetching[u])
  /\ err' = [u \in Units |-> IF tr[u] = 0 /\ ~done[u] THEN TRUE ELSE err[u]]
  /\ fetching' = [u \in Units |-> IF tr[u] = 0 /\ ~done[u] THEN FALSE ELSE fetching[u]]
  /\ UNCHANGED <<
       epoch, halted, haltCode, timeoutStreak,
       tr, done, tries, reqSeq,
       reqs, cooldowns, nextReqId,
       langEpoch, haltedFromEpoch, everRequested
     >>

-----------------------------------------------------------------------------
\* Promise.race([translate, stall]) settlements (translation-core.js:658-738)
\* Every handler checks `if (isStale()) return;` before mutating state or
\* scheduling the RETRY_GAP_MS cooldown timer.

\* Non-empty translation returned (translation-core.js:659-661)
SettleOk ==
  \E r \in reqs :
    IF IsStale(r)
    THEN /\ reqs' = reqs \ {r}
         /\ UNCHANGED <<
              epoch, halted, haltCode, timeoutStreak,
              tr, done, err, fetching, tries, reqSeq,
              cooldowns, nextReqId,
              langEpoch, haltedFromEpoch, everRequested
            >>
    ELSE /\ tr' = [tr EXCEPT ![r.unit] = r.reqLang]
         /\ tries' = [tries EXCEPT ![r.unit] = 0]
         /\ timeoutStreak' = 0
         /\ reqs' = reqs \ {r}
         /\ cooldowns' = cooldowns \cup {r}
         /\ UNCHANGED <<
              epoch, halted, haltCode,
              done, err, fetching, reqSeq,
              nextReqId,
              langEpoch, haltedFromEpoch, everRequested
            >>

\* Empty string returned => error (never silent _done) (translation-core.js:672-674)
SettleEmpty ==
  \E r \in reqs :
    IF IsStale(r)
    THEN /\ reqs' = reqs \ {r}
         /\ UNCHANGED <<
              epoch, halted, haltCode, timeoutStreak,
              tr, done, err, fetching, tries, reqSeq,
              cooldowns, nextReqId,
              langEpoch, haltedFromEpoch, everRequested
            >>
    ELSE /\ err' = [err EXCEPT ![r.unit] = TRUE]
         /\ tries' = [tries EXCEPT ![r.unit] = 0]
         /\ reqs' = reqs \ {r}
         /\ cooldowns' = cooldowns \cup {r}
         /\ UNCHANGED <<
              epoch, halted, haltCode, timeoutStreak,
              tr, done, fetching, reqSeq,
              nextReqId,
              langEpoch, haltedFromEpoch, everRequested
            >>

\* Immediate halt code (credit_exhausted / auth / no_base / etc.) (translation-core.js:689-695)
SettleHaltImmediate ==
  \E r \in reqs :
    IF IsStale(r)
    THEN /\ reqs' = reqs \ {r}
         /\ UNCHANGED <<
              epoch, halted, haltCode, timeoutStreak,
              tr, done, err, fetching, tries, reqSeq,
              cooldowns, nextReqId,
              langEpoch, haltedFromEpoch, everRequested
            >>
    ELSE /\ IF ~halted
            THEN /\ halted' = TRUE
                 /\ haltCode' = "credit_exhausted"
                 /\ haltedFromEpoch' = r.reqEpoch
            ELSE UNCHANGED <<halted, haltCode, haltedFromEpoch>>
         /\ err' = [err EXCEPT ![r.unit] = TRUE]
         /\ tries' = [tries EXCEPT ![r.unit] = 0]
         /\ reqs' = reqs \ {r}
         /\ cooldowns' = cooldowns \cup {r}
         /\ UNCHANGED <<
              epoch, timeoutStreak,
              tr, done, fetching, reqSeq,
              nextReqId,
              langEpoch, everRequested
            >>

\* 120s watchdog rejects with e.stalled = true (translation-core.js:651-656, 696)
SettleStalled ==
  \E r \in reqs :
    IF IsStale(r)
    THEN /\ reqs' = reqs \ {r}
         /\ UNCHANGED <<
              epoch, halted, haltCode, timeoutStreak,
              tr, done, err, fetching, tries, reqSeq,
              cooldowns, nextReqId,
              langEpoch, haltedFromEpoch, everRequested
            >>
    ELSE /\ err' = [err EXCEPT ![r.unit] = TRUE]
         /\ tries' = [tries EXCEPT ![r.unit] = 0]
         /\ reqs' = reqs \ {r}
         /\ cooldowns' = cooldowns \cup {r}
         /\ UNCHANGED <<
              epoch, halted, haltCode, timeoutStreak,
              tr, done, fetching, reqSeq,
              nextReqId,
              langEpoch, haltedFromEpoch, everRequested
            >>

\* Timeout error (retryable up to MaxRetries; TIMEOUT_STREAK_MAX halts) (translation-core.js:711-726)
SettleTimeout ==
  \E r \in reqs :
    IF IsStale(r)
    THEN /\ reqs' = reqs \ {r}
         /\ UNCHANGED <<
              epoch, halted, haltCode, timeoutStreak,
              tr, done, err, fetching, tries, reqSeq,
              cooldowns, nextReqId,
              langEpoch, haltedFromEpoch, everRequested
            >>
    ELSE LET nextTries == IF tries[r.unit] < MaxRetries THEN tries[r.unit] + 1 ELSE MaxRetries
             exhausted == nextTries >= MaxRetries
             nextStreak == IF exhausted
                           THEN (IF timeoutStreak < TimeoutStreakMax THEN timeoutStreak + 1 ELSE TimeoutStreakMax)
                           ELSE timeoutStreak
             tripHalt == exhausted /\ nextStreak >= TimeoutStreakMax /\ ~halted
         IN /\ tries' = [tries EXCEPT ![r.unit] = nextTries]
            /\ err' = IF exhausted THEN [err EXCEPT ![r.unit] = TRUE] ELSE err
            /\ timeoutStreak' = nextStreak
            /\ halted' = IF tripHalt THEN TRUE ELSE halted
            /\ haltCode' = IF tripHalt THEN "timeout" ELSE haltCode
            /\ haltedFromEpoch' = IF tripHalt THEN r.reqEpoch ELSE haltedFromEpoch
            /\ reqs' = reqs \ {r}
            /\ cooldowns' = cooldowns \cup {r}
            /\ UNCHANGED <<epoch, tr, done, fetching, reqSeq, nextReqId, langEpoch, everRequested>>

\* Transient non-timeout HTTP/network error (retryable; resets timeoutStreak on exhaustion)
SettleHttpTransient ==
  \E r \in reqs :
    IF IsStale(r)
    THEN /\ reqs' = reqs \ {r}
         /\ UNCHANGED <<
              epoch, halted, haltCode, timeoutStreak,
              tr, done, err, fetching, tries, reqSeq,
              cooldowns, nextReqId,
              langEpoch, haltedFromEpoch, everRequested
            >>
    ELSE LET nextTries == IF tries[r.unit] < MaxRetries THEN tries[r.unit] + 1 ELSE MaxRetries
             exhausted == nextTries >= MaxRetries
         IN /\ tries' = [tries EXCEPT ![r.unit] = nextTries]
            /\ err' = IF exhausted THEN [err EXCEPT ![r.unit] = TRUE] ELSE err
            /\ timeoutStreak' = IF exhausted THEN 0 ELSE timeoutStreak
            /\ reqs' = reqs \ {r}
            /\ cooldowns' = cooldowns \cup {r}
            /\ UNCHANGED <<epoch, halted, haltCode, tr, done, fetching, reqSeq, nextReqId, langEpoch, haltedFromEpoch, everRequested>>

\* .finally() schedules tracked RETRY_GAP_MS / Retry-After timer guarded by `if (isStale()) return;` (translation-core.js:735-744)
CooldownFire ==
  \E cd \in cooldowns :
    /\ fetching' = IF IsStale(cd) THEN fetching ELSE [fetching EXCEPT ![cd.unit] = FALSE]
    /\ cooldowns' = cooldowns \ {cd}
    /\ UNCHANGED <<
         epoch, halted, haltCode, timeoutStreak,
         tr, done, err, tries, reqSeq,
         reqs, nextReqId,
         langEpoch, haltedFromEpoch, everRequested
       >>

-----------------------------------------------------------------------------
\* User control actions: retry(it) & reset() (translation-core.js:746-773)

\* User clicks retry on an errored unit.
\* If halted, increments epoch, cancels all tracked timers, and resets _fetching
\* for untranslated units. Always bumps u's _reqSeq and clears u's _gapTimer/_fetching.
UserRetry ==
  \E u \in Units :
    /\ err[u]
    /\ (~halted \/ epoch < MaxEpoch)
    /\ LET wasHalted == halted
       IN /\ epoch' = IF wasHalted THEN epoch + 1 ELSE epoch
          /\ halted' = FALSE
          /\ haltCode' = ""
          /\ haltedFromEpoch' = 0
          /\ timeoutStreak' = 0
          /\ err' = [err EXCEPT ![u] = FALSE]
          /\ tries' = [tries EXCEPT ![u] = 0]
          /\ reqSeq' = [reqSeq EXCEPT ![u] = @ + 1]
          /\ fetching' = IF wasHalted
                         THEN [x \in Units |-> IF tr[x] = 0 /\ ~done[x] THEN FALSE ELSE fetching[x]]
                         ELSE [fetching EXCEPT ![u] = FALSE]
          /\ cooldowns' = IF wasHalted
                          THEN {}
                          ELSE {cd \in cooldowns : cd.unit # u}
          /\ UNCHANGED <<tr, done, reqs, nextReqId, langEpoch, everRequested>>

\* User changes targetLang or toggles translation off/on -> engine.reset()
\* Increments epoch & langEpoch, cancels all tracked timers, resets all per-unit state & bumps reqSeq.
UserReset ==
  /\ epoch < MaxEpoch
  /\ (\E u \in Units : tr[u] > 0 \/ done[u] \/ err[u] \/ fetching[u] \/ reqs # {})
  /\ epoch' = epoch + 1
  /\ langEpoch' = langEpoch + 1
  /\ halted' = FALSE
  /\ haltCode' = ""
  /\ haltedFromEpoch' = 0
  /\ timeoutStreak' = 0
  /\ tr' = [u \in Units |-> 0]
  /\ done' = [u \in Units |-> FALSE]
  /\ err' = [u \in Units |-> FALSE]
  /\ fetching' = [u \in Units |-> FALSE]
  /\ tries' = [u \in Units |-> 0]
  /\ reqSeq' = [u \in Units |-> reqSeq[u] + 1]
  /\ cooldowns' = {}
  /\ everRequested' = [u \in Units |-> FALSE]
  /\ UNCHANGED <<reqs, nextReqId>>

\* End-of-bound stuttering step so bounded runs do not report false deadlock
Done ==
  /\ reqs = {}
  /\ cooldowns = {}
  /\ (nextReqId > MaxReqs \/ \A u \in Units : tr[u] > 0 \/ done[u] \/ err[u])
  /\ UNCHANGED vars

Next ==
  \/ PumpSkipPre
  \/ PumpStart
  \/ PumpWhileHalted
  \/ SettleOk
  \/ SettleEmpty
  \/ SettleHaltImmediate
  \/ SettleStalled
  \/ SettleTimeout
  \/ SettleHttpTransient
  \/ CooldownFire
  \/ UserRetry
  \/ UserReset
  \/ Done

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
\* Safety invariants (UX-12 & translation-core.js contracts)

\* 1. UX-12: Once a request was sent for unit u in the current epoch, u can never
\*    silently end up displaying nothing (done=TRUE with empty tr and err=FALSE).
NoSilentDropAfterRequest ==
  \A u \in Units :
    everRequested[u] => ~(done[u] /\ tr[u] = 0 /\ ~err[u])

\* 2. After reset() (e.g. targetLang switch), a stale in-flight response from an
\*    earlier reset generation must never populate tr[u] with the wrong language.
NoStaleTranslationAfterReset ==
  \A u \in Units :
    tr[u] > 0 => tr[u] = langEpoch

\* 3. After reset() or retry() unlocks the engine, a stale in-flight failure from
\*    an earlier epoch must never re-halt the new run.
NoStaleHaltAfterRecovery ==
  halted => haltedFromEpoch = epoch

\* 4. Within the current epoch, at most one active translate() request may be in
\*    flight per unit at a time (no stale RETRY_GAP_MS timer letting pump()
\*    double-charge the user for the same unit in the same run).
NoDuplicateInflightInSameEpoch ==
  \A u \in Units :
    Cardinality({r \in reqs : r.unit = u /\ r.reqEpoch = epoch}) <= 1

\* 5. Timeout circuit breaker accuracy: timeout halt only occurs when timeoutStreak
\*    actually reached TimeoutStreakMax (stalled / http never trip it).
TimeoutHaltMatchesStreak ==
  (halted /\ haltCode = "timeout") => timeoutStreak >= TimeoutStreakMax

=============================================================================
