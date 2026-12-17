----------------------------- MODULE LearnSync -----------------------------
(***************************************************************************
 * Formal model of BelliedMonkey Translator's multi-device learning sync,
 * watermark, user-delete, eviction, compaction, and 50 MB quota progress-only
 * sync protocol (BEL-406).
 *
 * Code covered (every action maps 1-to-1 to the real JS/SQL):
 *   - extension/learn/sync.js          (push, pushProgressOnly, pull, sync,
 *                                       compact, insert)
 *   - extension/learn/chunk.js         (build, buildProgress, replay)
 *   - extension/learn/store.js         (mergeBatch, applyProgress, applyDels,
 *                                       deleteItems, evictIfNeeded, recordReview)
 *   - extension/content/learn-model.js (touchedAt, progressTouchedAt,
 *                                       mergeItem, mergeProgress)
 *   - supabase/schema.sql              (bt_chunks append-only log,
 *                                       bt_enforce_quota 50MB/kind='reviews')
 ***************************************************************************)

EXTENDS Integers, FiniteSets, TLC

CONSTANTS
  Devices,      \* Model values: {D1, D2}
  Cards,        \* Model values: {c1}
  MaxTime,      \* e.g. 2
  MaxSeq,       \* e.g. 3
  CompactAt     \* e.g. 2 (models COMPACT_AT = 40 at tractable bound)

Sym == Permutations(Devices)

VARIABLES
  clock,            \* Global wall-clock ms tick in 1..MaxTime (may stay same ms)
  serverLog,        \* Set of rows in public.bt_chunks: [seq, enc, kind, cards, progress, reviews, dels]
  nextSeq,          \* Server identity sequence (bigint generated always as identity)
  quotaFull,        \* BOOLEAN: server reached 50 MB (rejects bundle, allows bounded kind="reviews")

  \* Per-device IndexedDB state (extension/learn/store.js)
  items,            \* [Devices -> [Cards -> 0..MaxTime]] (0 = absent, >0 = touchedAt)
  syncedAt,         \* [Devices -> [Cards -> 0..MaxTime]] (item.syncedAt field; 0 when item absent)
  reviews,          \* [Devices -> SUBSET (Cards \X (1..MaxTime))]
  viaSync,          \* [Devices -> SUBSET (Cards \X (1..MaxTime))] (review.viaSync = 1)
  dels,             \* [Devices -> [Cards -> 0..MaxTime]] (dels ledger: 0 = absent)
  tombs,            \* [Devices -> SUBSET Cards] (local eviction tombstones)
  everEvicted,      \* [Devices -> BOOLEAN] (meta.everEvicted latch)
  cursor,           \* [Devices -> 0..MaxSeq] (meta.syncCursor)
  pushedAt,         \* [Devices -> 0..MaxTime] (meta.syncPushedAt)
  progressPushedAt, \* [Devices -> 0..MaxTime] (meta.syncProgressPushedAt)
  stalledEnc,       \* [Devices -> BOOLEAN] (pull returned needsUpgrade; sync blocks push)

  \* In-flight push split at the real `await insert(...)` boundaries (sync.js)
  pushState,        \* [Devices -> {"idle", "uploading", "uploading_progress"}]
  pushSnap,         \* [Devices -> [at, cards, reviews, dels, prog, progRevs, progDels, hasUnsyncedHeld]]

  \* Ghost (observational) variables — never read by protocol actions
  truthCard,             \* [Cards -> 0..MaxTime]: highest user touchedAt on any device
  serverTruthCard,       \* [Cards -> 0..MaxTime]: highest card touchedAt ever written to serverLog
  truthDel,              \* [Cards -> 0..MaxTime]: highest user delAt on any device
  truthReviews,          \* SUBSET (Cards \X (1..MaxTime)): all user-recorded reviews
  evictedUnpushed,       \* SUBSET Cards: cards locally evicted before reaching server
  fromPullOnly,          \* [Devices -> [Cards -> BOOLEAN]]: TRUE if current item version came only from pull
  echoDetected,          \* BOOLEAN: TRUE if push ever selected a pulled-only card version
  progressCreatedAbsent, \* BOOLEAN: TRUE if applying a `p` patch ever created an absent card
  unsyncedRevLeaked      \* BOOLEAN: TRUE if a kind="reviews" push ever carried a review of an unsynced local card

vars == <<
  clock, serverLog, nextSeq, quotaFull,
  items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
  cursor, pushedAt, progressPushedAt, stalledEnc,
  pushState, pushSnap,
  truthCard, serverTruthCard, truthDel, truthReviews, evictedUnpushed,
  fromPullOnly, echoDetected, progressCreatedAbsent, unsyncedRevLeaked
>>

Max(a, b) == IF a >= b THEN a ELSE b

EmptyCards == [c \in Cards |-> 0]
EmptyBoolCards == [c \in Cards |-> FALSE]
EmptyPushSnap == [
  at |-> 0,
  cards |-> EmptyCards,
  reviews |-> {},
  dels |-> EmptyCards,
  prog |-> EmptyCards,
  progRevs |-> {},
  progDels |-> EmptyCards,
  hasUnsyncedHeld |-> FALSE
]

ServerHasCardBase(c) ==
  \E r \in serverLog : r.enc = "none" /\ r.kind = "bundle" /\ r.cards[c] > 0

ServerHasCard(c, t) ==
  \/ \E r \in serverLog : r.enc = "none" /\ r.cards[c] >= t
  \/ \E r0, r1 \in serverLog :
       /\ r0.enc = "none" /\ r0.kind = "bundle" /\ r0.cards[c] > 0
       /\ r1.enc = "none" /\ r1.seq >= r0.seq /\ r1.progress[c] >= t

ServerHasReview(c, t) ==
  \E r \in serverLog : r.enc = "none" /\ <<c, t>> \in r.reviews

HasFutureChunk ==
  \E r \in serverLog : r.enc # "none"

HighWater ==
  CHOOSE s \in {r.seq : r \in serverLog} : \A o \in serverLog : o.seq <= s

HasProgWork(snap) ==
  (\E c \in Cards : snap.prog[c] > 0 \/ snap.progDels[c] > 0) \/ (snap.progRevs # {})

PushSeqCap == IF quotaFull THEN MaxSeq ELSE CompactAt

CanCompact(d) ==
  /\ ~quotaFull                             \* compact() inserts kind="bundle"; rejected past 50 MB
  /\ pushState[d] = "idle"
  /\ nextSeq <= MaxSeq
  /\ Cardinality(serverLog) >= CompactAt
  /\ \E c \in Cards : items[d][c] > 0       \* sync.js: !items.length guard
  /\ ~everEvicted[d]                        \* sync.js: hasEverEvicted() guard
  /\ cursor[d] >= HighWater                 \* sync.js: behind-cursor guard

Init ==
  /\ clock = 1
  /\ serverLog = {}
  /\ nextSeq = 1
  /\ quotaFull = FALSE
  /\ items = [d \in Devices |-> EmptyCards]
  /\ syncedAt = [d \in Devices |-> EmptyCards]
  /\ reviews = [d \in Devices |-> {}]
  /\ viaSync = [d \in Devices |-> {}]
  /\ dels = [d \in Devices |-> EmptyCards]
  /\ tombs = [d \in Devices |-> {}]
  /\ everEvicted = [d \in Devices |-> FALSE]
  /\ cursor = [d \in Devices |-> 0]
  /\ pushedAt = [d \in Devices |-> 0]
  /\ progressPushedAt = [d \in Devices |-> 0]
  /\ stalledEnc = [d \in Devices |-> FALSE]
  /\ pushState = [d \in Devices |-> "idle"]
  /\ pushSnap = [d \in Devices |-> EmptyPushSnap]
  /\ truthCard = EmptyCards
  /\ serverTruthCard = EmptyCards
  /\ truthDel = EmptyCards
  /\ truthReviews = {}
  /\ evictedUnpushed = {}
  /\ fromPullOnly = [d \in Devices |-> EmptyBoolCards]
  /\ echoDetected = FALSE
  /\ progressCreatedAbsent = FALSE
  /\ unsyncedRevLeaked = FALSE

-----------------------------------------------------------------------------
\* Environment actions

TickClock ==
  /\ nextSeq <= MaxSeq
  /\ clock < MaxTime
  /\ clock' = clock + 1
  /\ UNCHANGED <<
       serverLog, nextSeq, quotaFull,
       items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
       cursor, pushedAt, progressPushedAt, stalledEnc,
       pushState, pushSnap,
       truthCard, serverTruthCard, truthDel, truthReviews, evictedUnpushed,
       fromPullOnly, echoDetected, progressCreatedAbsent, unsyncedRevLeaked
     >>

\* Server reaches the 50 MB content ceiling (bt_enforce_quota).
HitQuota ==
  /\ ~quotaFull
  /\ nextSeq <= CompactAt
  /\ quotaFull' = TRUE
  /\ UNCHANGED <<
       clock, serverLog, nextSeq,
       items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
       cursor, pushedAt, progressPushedAt, stalledEnc,
       pushState, pushSnap,
       truthCard, serverTruthCard, truthDel, truthReviews, evictedUnpushed,
       fromPullOnly, echoDetected, progressCreatedAbsent, unsyncedRevLeaked
     >>

\* A newer client writes a chunk with an unsupported encryption envelope (chunk.js:29-34).
NewerClientWrite ==
  /\ ~quotaFull
  /\ nextSeq = 1
  /\ ~HasFutureChunk
  /\ serverLog' = serverLog \cup {[
       seq |-> nextSeq,
       enc |-> "future",
       kind |-> "bundle",
       cards |-> EmptyCards,
       progress |-> EmptyCards,
       reviews |-> {},
       dels |-> EmptyCards
     ]}
  /\ nextSeq' = nextSeq + 1
  /\ UNCHANGED <<
       clock, quotaFull,
       items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
       cursor, pushedAt, progressPushedAt, stalledEnc,
       pushState, pushSnap,
       truthCard, serverTruthCard, truthDel, truthReviews, evictedUnpushed,
       fromPullOnly, echoDetected, progressCreatedAbsent, unsyncedRevLeaked
     >>

-----------------------------------------------------------------------------
\* Local user / store actions (extension/learn/store.js)

\* User captures or re-reads card c locally on device d at current `clock`.
LocalCapture(d, c) ==
  /\ nextSeq <= MaxSeq
  /\ items[d][c] < clock
  /\ items' = [items EXCEPT ![d][c] = clock]
  /\ truthCard' = [truthCard EXCEPT ![c] = Max(@, clock)]
  /\ evictedUnpushed' = evictedUnpushed \ {c}
  /\ fromPullOnly' = [fromPullOnly EXCEPT ![d][c] = FALSE]
  /\ UNCHANGED <<
       clock, serverLog, nextSeq, quotaFull,
       syncedAt, reviews, viaSync, dels, tombs, everEvicted,
       cursor, pushedAt, progressPushedAt, stalledEnc,
       pushState, pushSnap,
       serverTruthCard, truthDel, truthReviews, echoDetected,
       progressCreatedAbsent, unsyncedRevLeaked
     >>

\* User grades card c locally on device d (store.js:243-250).
\* Allowed at clock=1 always, and at clock=MaxTime when quotaFull to verify
\* progress+review sync after hitting 50 MB without blowing up the state space.
LocalReview(d, c) ==
  /\ nextSeq <= MaxSeq
  /\ (clock = 1 \/ (quotaFull /\ clock = MaxTime /\ syncedAt[d][c] > 0))
  /\ items[d][c] > 0
  /\ <<c, clock>> \notin reviews[d]
  /\ items' = [items EXCEPT ![d][c] = Max(@, clock)]
  /\ reviews' = [reviews EXCEPT ![d] = @ \cup {<<c, clock>>}]
  /\ viaSync' = [viaSync EXCEPT ![d] = @ \ {<<c, clock>>}]
  /\ truthCard' = [truthCard EXCEPT ![c] = Max(@, clock)]
  /\ truthReviews' = truthReviews \cup {<<c, clock>>}
  /\ evictedUnpushed' = evictedUnpushed \ {c}
  /\ fromPullOnly' = [fromPullOnly EXCEPT ![d][c] = FALSE]
  /\ UNCHANGED <<
       clock, serverLog, nextSeq, quotaFull,
       syncedAt, dels, tombs, everEvicted,
       cursor, pushedAt, progressPushedAt, stalledEnc,
       pushState, pushSnap,
       serverTruthCard, truthDel, echoDetected,
       progressCreatedAbsent, unsyncedRevLeaked
     >>

\* User explicitly deletes a locally present card c on device d (store.js:504-534).
UserDelete(d, c) ==
  /\ nextSeq <= MaxSeq
  /\ clock = MaxTime
  /\ items[d][c] > 0
  /\ items[d][c] <= clock
  /\ items' = [items EXCEPT ![d][c] = 0]
  /\ syncedAt' = [syncedAt EXCEPT ![d][c] = 0]
  /\ reviews' = [reviews EXCEPT ![d] = {r \in @ : r[1] # c}]
  /\ viaSync' = [viaSync EXCEPT ![d] = {r \in @ : r[1] # c}]
  /\ dels' = [dels EXCEPT ![d][c] = Max(@, clock)]
  /\ truthDel' = [truthDel EXCEPT ![c] = Max(@, clock)]
  /\ fromPullOnly' = [fromPullOnly EXCEPT ![d][c] = FALSE]
  /\ UNCHANGED <<
       clock, serverLog, nextSeq, quotaFull,
       tombs, everEvicted,
       cursor, pushedAt, progressPushedAt, stalledEnc,
       pushState, pushSnap,
       truthCard, serverTruthCard, truthReviews, evictedUnpushed,
       echoDetected, progressCreatedAbsent, unsyncedRevLeaked
     >>

\* Device d evicts card c under local storage pressure (store.js:435-455).
LocalEvict(d, c) ==
  /\ nextSeq <= MaxSeq
  /\ clock = 1
  /\ items[d][c] > 0
  /\ \A o \in Devices : ~everEvicted[o]
  /\ items' = [items EXCEPT ![d][c] = 0]
  /\ syncedAt' = [syncedAt EXCEPT ![d][c] = 0]
  /\ tombs' = [tombs EXCEPT ![d] = @ \cup {c}]
  /\ everEvicted' = [everEvicted EXCEPT ![d] = TRUE]
  /\ evictedUnpushed' = IF items[d][c] = truthCard[c] /\ ~ServerHasCard(c, truthCard[c])
                        THEN evictedUnpushed \cup {c}
                        ELSE evictedUnpushed
  /\ fromPullOnly' = [fromPullOnly EXCEPT ![d][c] = FALSE]
  /\ UNCHANGED <<
       clock, serverLog, nextSeq, quotaFull,
       reviews, viaSync, dels,
       cursor, pushedAt, progressPushedAt, stalledEnc,
       pushState, pushSnap,
       truthCard, serverTruthCard, truthDel, truthReviews,
       echoDetected, progressCreatedAbsent, unsyncedRevLeaked
     >>

-----------------------------------------------------------------------------
\* LearnSync.push & pushProgressOnly (extension/learn/sync.js)

PushStart(d) ==
  /\ nextSeq <= MaxSeq
  /\ \A o \in Devices : pushState[o] = "idle"
  /\ ~stalledEnc[d]   \* sync.js: sync() does not push when pull returned needsUpgrade
  /\ LET since == pushedAt[d]
         progSince == Max(since, progressPushedAt[d])
         freshCards == [c \in Cards |->
           IF items[d][c] > 0 /\ items[d][c] > since /\ items[d][c] > syncedAt[d][c]
           THEN items[d][c] ELSE 0]
         freshRevs == {r \in reviews[d] : r[2] > since /\ r \notin viaSync[d]}
         delsDue == [c \in Cards |-> IF dels[d][c] > since THEN dels[d][c] ELSE 0]
         hasWork == (\E c \in Cards : freshCards[c] > 0 \/ delsDue[c] > 0) \/ (freshRevs # {})
         unsyncedIds == {c \in Cards : items[d][c] > 0 /\ syncedAt[d][c] = 0}
         hasUnsyncedHeld ==
           (\E c \in Cards : freshCards[c] > 0 /\ syncedAt[d][c] = 0)
           \/ (\E r \in freshRevs : r[1] \in unsyncedIds)
         effSince == IF hasUnsyncedHeld THEN progSince ELSE since
         progCards == [c \in Cards |->
           IF syncedAt[d][c] > 0 /\ items[d][c] > effSince /\ items[d][c] > syncedAt[d][c]
           THEN items[d][c] ELSE 0]
         progRevs == {r \in reviews[d] :
           r[2] > effSince /\ r \notin viaSync[d] /\ r[1] \notin unsyncedIds}
         progDels == [c \in Cards |-> IF dels[d][c] > effSince THEN dels[d][c] ELSE 0]
         echoNow == \E c \in Cards : (freshCards[c] > 0 \/ progCards[c] > 0) /\ fromPullOnly[d][c]
         revLeakedNow == \E r \in progRevs : r[1] \in unsyncedIds
     IN IF ~hasWork
        THEN \* sync.js: nothing due => advance both watermarks to max(@, at - 1)
          /\ (pushedAt[d] < clock - 1 \/ progressPushedAt[d] < clock - 1)
          /\ pushedAt' = [pushedAt EXCEPT ![d] = Max(@, clock - 1)]
          /\ progressPushedAt' = [progressPushedAt EXCEPT ![d] = Max(@, clock - 1)]
          /\ echoDetected' = (echoDetected \/ echoNow)
          /\ UNCHANGED <<
               clock, serverLog, nextSeq, quotaFull,
               items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
               cursor, stalledEnc,
               pushState, pushSnap,
               truthCard, serverTruthCard, truthDel, truthReviews, evictedUnpushed,
               fromPullOnly, progressCreatedAbsent, unsyncedRevLeaked
             >>
        ELSE \* sync.js: snapshot ready, awaiting insert('bundle', blob, 0)
          /\ nextSeq <= PushSeqCap
          /\ pushState' = [pushState EXCEPT ![d] = "uploading"]
          /\ pushSnap' = [pushSnap EXCEPT ![d] = [
               at |-> clock,
               cards |-> freshCards,
               reviews |-> freshRevs,
               dels |-> delsDue,
               prog |-> progCards,
               progRevs |-> progRevs,
               progDels |-> progDels,
               hasUnsyncedHeld |-> hasUnsyncedHeld
             ]]
          /\ echoDetected' = (echoDetected \/ echoNow)
          /\ unsyncedRevLeaked' = (unsyncedRevLeaked \/ revLeakedNow)
          /\ UNCHANGED <<
               clock, serverLog, nextSeq, quotaFull,
               items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
               cursor, pushedAt, progressPushedAt, stalledEnc,
               truthCard, serverTruthCard, truthDel, truthReviews, evictedUnpushed,
               fromPullOnly, progressCreatedAbsent
             >>

\* insert('bundle') succeeds (< 50 MB) and advances both syncPushedAt & syncProgressPushedAt
PushCommitOk(d) ==
  /\ pushState[d] = "uploading"
  /\ ~quotaFull
  /\ nextSeq <= CompactAt
  /\ serverLog' = serverLog \cup {[
       seq |-> nextSeq,
       enc |-> "none",
       kind |-> "bundle",
       cards |-> pushSnap[d].cards,
       progress |-> EmptyCards,
       reviews |-> pushSnap[d].reviews,
       dels |-> pushSnap[d].dels
     ]}
  /\ nextSeq' = nextSeq + 1
  /\ serverTruthCard' = [c \in Cards |-> Max(serverTruthCard[c], pushSnap[d].cards[c])]
  /\ pushedAt' = [pushedAt EXCEPT ![d] = Max(@, pushSnap[d].at - 1)]
  /\ progressPushedAt' = [progressPushedAt EXCEPT ![d] = Max(@, pushSnap[d].at - 1)]
  /\ pushState' = [pushState EXCEPT ![d] = "idle"]
  /\ pushSnap' = [pushSnap EXCEPT ![d] = EmptyPushSnap]
  /\ UNCHANGED <<
       clock, quotaFull,
       items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
       cursor, stalledEnc,
       truthCard, truthDel, truthReviews, evictedUnpushed,
       fromPullOnly, echoDetected, progressCreatedAbsent, unsyncedRevLeaked
     >>

\* insert('bundle') fails (offline, OR quota 53100 with zero progress work): watermarks untouched
PushCommitFail(d) ==
  /\ pushState[d] = "uploading"
  /\ pushState' = [pushState EXCEPT ![d] = "idle"]
  /\ pushSnap' = [pushSnap EXCEPT ![d] = EmptyPushSnap]
  /\ UNCHANGED <<
       clock, serverLog, nextSeq, quotaFull,
       items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
       cursor, pushedAt, progressPushedAt, stalledEnc,
       truthCard, serverTruthCard, truthDel, truthReviews, evictedUnpushed,
       fromPullOnly, echoDetected, progressCreatedAbsent, unsyncedRevLeaked
     >>

\* insert('bundle') hit 53100 (quotaFull) and progress work exists => enter kind='reviews' lane
PushProgressStart(d) ==
  /\ pushState[d] = "uploading"
  /\ quotaFull
  /\ nextSeq <= MaxSeq
  /\ HasProgWork(pushSnap[d])
  /\ pushState' = [pushState EXCEPT ![d] = "uploading_progress"]
  /\ UNCHANGED <<
       clock, serverLog, nextSeq, quotaFull,
       items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
       cursor, pushedAt, progressPushedAt, stalledEnc,
       pushSnap,
       truthCard, serverTruthCard, truthDel, truthReviews, evictedUnpushed,
       fromPullOnly, echoDetected, progressCreatedAbsent, unsyncedRevLeaked
     >>

\* insert('reviews') succeeds: always advances progressPushedAt; advances pushedAt iff ~hasUnsyncedHeld
PushProgressCommitOk(d) ==
  /\ pushState[d] = "uploading_progress"
  /\ nextSeq <= MaxSeq
  /\ serverLog' = serverLog \cup {[
       seq |-> nextSeq,
       enc |-> "none",
       kind |-> "reviews",
       cards |-> EmptyCards,
       progress |-> pushSnap[d].prog,
       reviews |-> pushSnap[d].progRevs,
       dels |-> pushSnap[d].progDels
     ]}
  /\ nextSeq' = nextSeq + 1
  /\ serverTruthCard' = [c \in Cards |-> Max(serverTruthCard[c], pushSnap[d].prog[c])]
  /\ progressPushedAt' = [progressPushedAt EXCEPT ![d] = Max(@, pushSnap[d].at - 1)]
  /\ pushedAt' = IF pushSnap[d].hasUnsyncedHeld
                 THEN pushedAt
                 ELSE [pushedAt EXCEPT ![d] = Max(@, pushSnap[d].at - 1)]
  /\ pushState' = [pushState EXCEPT ![d] = "idle"]
  /\ pushSnap' = [pushSnap EXCEPT ![d] = EmptyPushSnap]
  /\ UNCHANGED <<
       clock, quotaFull,
       items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
       cursor, stalledEnc,
       truthCard, truthDel, truthReviews, evictedUnpushed,
       fromPullOnly, echoDetected, progressCreatedAbsent, unsyncedRevLeaked
     >>

\* insert('reviews') fails (unmigrated DB 53100, 55 MB progress ceiling, or offline):
\* neither watermark advances
PushProgressCommitFail(d) ==
  /\ pushState[d] = "uploading_progress"
  /\ pushState' = [pushState EXCEPT ![d] = "idle"]
  /\ pushSnap' = [pushSnap EXCEPT ![d] = EmptyPushSnap]
  /\ UNCHANGED <<
       clock, serverLog, nextSeq, quotaFull,
       items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
       cursor, pushedAt, progressPushedAt, stalledEnc,
       truthCard, serverTruthCard, truthDel, truthReviews, evictedUnpushed,
       fromPullOnly, echoDetected, progressCreatedAbsent, unsyncedRevLeaked
     >>

-----------------------------------------------------------------------------
\* LearnSync.pull + LearnChunk.replay (sync.js, chunk.js, store.js)

PullNext(d) ==
  /\ nextSeq <= MaxSeq
  /\ LET ahead == {r \in serverLog : r.seq > cursor[d]}
     IN /\ ahead # {}
        /\ LET row == CHOOSE r \in ahead : \A o \in ahead : r.seq <= o.seq
           IN IF row.enc # "none"
              THEN \* sync.js: newer client enc => stall, DO NOT advance cursor
                /\ ~stalledEnc[d]
                /\ stalledEnc' = [stalledEnc EXCEPT ![d] = TRUE]
                /\ UNCHANGED <<
                     clock, serverLog, nextSeq, quotaFull,
                     items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
                     cursor, pushedAt, progressPushedAt,
                     pushState, pushSnap,
                     truthCard, serverTruthCard, truthDel, truthReviews, evictedUnpushed,
                     fromPullOnly, echoDetected, progressCreatedAbsent, unsyncedRevLeaked
                   >>
              ELSE \* chunk.js: replay(bundle, {fromServer: true})
                LET \* Step 1: applyDels (store.js)
                    delsAfter == [c \in Cards |-> Max(dels[d][c], row.dels[c])]
                    killed(c) == row.dels[c] > 0 /\ items[d][c] > 0 /\ items[d][c] <= row.dels[c]
                    orphanKilled(r) == row.dels[r[1]] > 0 /\ items[d][r[1]] = 0 /\ r[2] <= row.dels[r[1]]
                    itemsAfterDel == [c \in Cards |-> IF killed(c) THEN 0 ELSE items[d][c]]
                    syncedAfterDel == [c \in Cards |-> IF killed(c) THEN 0 ELSE syncedAt[d][c]]
                    revsAfterDel == {r \in reviews[d] : ~killed(r[1]) /\ ~orphanKilled(r)}
                    viaAfterDel == {r \in viaSync[d] : ~killed(r[1]) /\ ~orphanKilled(r)}
                    \* Step 2 & 3: filter incoming cards by tombs[d] and delsAfter
                    admitCard(c) ==
                      /\ row.cards[c] > 0
                      /\ c \notin tombs[d]
                      /\ ~(delsAfter[c] > 0 /\ delsAfter[c] >= row.cards[c])
                    \* Step 4a: mergeBatch with markSynced = TRUE
                    itemsAfterCards == [c \in Cards |->
                      IF admitCard(c) THEN Max(itemsAfterDel[c], row.cards[c]) ELSE itemsAfterDel[c]]
                    syncedAfterCards == [c \in Cards |->
                      IF admitCard(c) THEN Max(syncedAfterDel[c], row.cards[c]) ELSE syncedAfterDel[c]]
                    fromPullAfterCards == [c \in Cards |->
                      IF admitCard(c) /\ row.cards[c] > itemsAfterDel[c] THEN TRUE
                      ELSE IF killed(c) THEN FALSE
                      ELSE fromPullOnly[d][c]]
                    \* Step 4b: applyProgress (`p` rows, store.js:applyProgress)
                    \* Applies ONLY to cards already present locally (`itemsAfterCards[c] > 0`),
                    \* suppressed by userDels, and stamps syncedAt on fromServer.
                    admitProg(c) ==
                      /\ row.progress[c] > 0
                      /\ itemsAfterCards[c] > 0
                      /\ ~(delsAfter[c] > 0 /\ delsAfter[c] >= row.progress[c])
                    itemsFinal == [c \in Cards |->
                      IF admitProg(c) THEN Max(itemsAfterCards[c], row.progress[c]) ELSE itemsAfterCards[c]]
                    syncedFinal == [c \in Cards |->
                      IF admitProg(c) THEN Max(syncedAfterCards[c], row.progress[c]) ELSE syncedAfterCards[c]]
                    fromPullFinal == [c \in Cards |->
                      IF admitProg(c) /\ row.progress[c] > itemsAfterCards[c] THEN TRUE
                      ELSE fromPullAfterCards[c]]
                    createdAbsentNow ==
                      \E c \in Cards : itemsAfterCards[c] = 0 /\ itemsFinal[c] > 0
                    \* Step 5: replay reviews (dedupes, suppresses via userDels, marks viaSync)
                    freshRevs == {r \in row.reviews \ revsAfterDel : ~(delsAfter[r[1]] > 0 /\ delsAfter[r[1]] >= r[2])}
                IN /\ items' = [items EXCEPT ![d] = itemsFinal]
                   /\ syncedAt' = [syncedAt EXCEPT ![d] = syncedFinal]
                   /\ reviews' = [reviews EXCEPT ![d] = revsAfterDel \cup freshRevs]
                   /\ viaSync' = [viaSync EXCEPT ![d] = viaAfterDel \cup freshRevs]
                   /\ dels' = [dels EXCEPT ![d] = delsAfter]
                   /\ cursor' = [cursor EXCEPT ![d] = row.seq]
                   /\ stalledEnc' = [stalledEnc EXCEPT ![d] = FALSE]
                   /\ fromPullOnly' = [fromPullOnly EXCEPT ![d] = fromPullFinal]
                   /\ progressCreatedAbsent' = (progressCreatedAbsent \/ createdAbsentNow)
                   /\ UNCHANGED <<
                        clock, serverLog, nextSeq, quotaFull,
                        tombs, everEvicted, pushedAt, progressPushedAt,
                        pushState, pushSnap,
                        truthCard, serverTruthCard, truthDel, truthReviews, evictedUnpushed,
                        echoDetected, unsyncedRevLeaked
                      >>

-----------------------------------------------------------------------------
\* LearnSync.compact (extension/learn/sync.js)

Compact(d) ==
  /\ CanCompact(d)
  /\ LET hw == HighWater
         snapRow == [
           seq |-> nextSeq,
           enc |-> "none",
           kind |-> "bundle",
           cards |-> items[d],
           progress |-> EmptyCards,
           reviews |-> reviews[d],
           dels |-> dels[d]
         ]
         swept == {r \in serverLog : r.seq > hw}
     IN /\ serverLog' = swept \cup {snapRow}
        /\ nextSeq' = nextSeq + 1
        /\ UNCHANGED <<
             clock, quotaFull,
             items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
             cursor, pushedAt, progressPushedAt, stalledEnc,
             pushState, pushSnap,
             truthCard, serverTruthCard, truthDel, truthReviews, evictedUnpushed,
             fromPullOnly, echoDetected, progressCreatedAbsent, unsyncedRevLeaked
           >>

\* End-of-bound stuttering step so bounded runs do not report false deadlock
Done ==
  /\ \A d \in Devices : pushState[d] = "idle"
  /\ \/ nextSeq > MaxSeq
     \/ (clock = MaxTime /\ nextSeq > CompactAt /\ ~\E d \in Devices : CanCompact(d))
  /\ UNCHANGED vars

Next ==
  \/ TickClock
  \/ HitQuota
  \/ NewerClientWrite
  \/ \E d \in Devices, c \in Cards : LocalCapture(d, c)
  \/ \E d \in Devices, c \in Cards : LocalReview(d, c)
  \/ \E d \in Devices, c \in Cards : UserDelete(d, c)
  \/ \E d \in Devices, c \in Cards : LocalEvict(d, c)
  \/ \E d \in Devices : PushStart(d)
  \/ \E d \in Devices : PushCommitOk(d)
  \/ \E d \in Devices : PushCommitFail(d)
  \/ \E d \in Devices : PushProgressStart(d)
  \/ \E d \in Devices : PushProgressCommitOk(d)
  \/ \E d \in Devices : PushProgressCommitFail(d)
  \/ \E d \in Devices : PullNext(d)
  \/ \E d \in Devices : Compact(d)
  \/ Done

Spec == Init /\ [][Next]_vars

\* 2-card mixed-quota entry point (LearnSyncQuotaMixed.cfg): starts right at
\* 50 MB full with one card already synced across both devices (seq=1 bundle)
\* and a second card slot free for concurrent unsynced captures/reviews/deletes.
\* Caps serverLog to 1 progress-only chunk (seq=2, while MaxSeq=3 still allows
\* D2 to pull seq=2 and run PushStart to prove zero echo) so exhaustive 2-card
\* BFS finishes in seconds alongside the full-protocol model in LearnSync.cfg.
QuotaMixedInit ==
  LET c0 == CHOOSE c \in Cards : TRUE
      seedCards == [c \in Cards |-> IF c = c0 THEN 1 ELSE 0]
  IN /\ clock = 1
     /\ serverLog = {[
          seq |-> 1,
          enc |-> "none",
          kind |-> "bundle",
          cards |-> seedCards,
          progress |-> EmptyCards,
          reviews |-> {},
          dels |-> EmptyCards
        ]}
     /\ nextSeq = 2
     /\ quotaFull = TRUE
     /\ items = [d \in Devices |-> seedCards]
     /\ syncedAt = [d \in Devices |-> seedCards]
     /\ reviews = [d \in Devices |-> {}]
     /\ viaSync = [d \in Devices |-> {}]
     /\ dels = [d \in Devices |-> EmptyCards]
     /\ tombs = [d \in Devices |-> {}]
     /\ everEvicted = [d \in Devices |-> FALSE]
     /\ cursor = [d \in Devices |-> 1]
     /\ pushedAt = [d \in Devices |-> 0]
     /\ progressPushedAt = [d \in Devices |-> 0]
     /\ stalledEnc = [d \in Devices |-> FALSE]
     /\ pushState = [d \in Devices |-> "idle"]
     /\ pushSnap = [d \in Devices |-> EmptyPushSnap]
     /\ truthCard = seedCards
     /\ serverTruthCard = seedCards
     /\ truthDel = EmptyCards
     /\ truthReviews = {}
     /\ evictedUnpushed = {}
     /\ fromPullOnly = [d \in Devices |-> [c \in Cards |-> c = c0]]
     /\ echoDetected = FALSE
     /\ progressCreatedAbsent = FALSE
     /\ unsyncedRevLeaked = FALSE

QuotaMixedNext ==
  LET c0 == CHOOSE c \in Cards : TRUE
  IN \/ TickClock
     \/ \E d \in Devices, c \in Cards :
          /\ (c = c0 \/ clock = 1)   \* c0 updates at t=2; unsynced c2 captured at t=1 (tests M1 stranding)
          /\ LocalCapture(d, c)
     \/ \E d \in Devices, c \in Cards : LocalReview(d, c)
     \/ \E d \in Devices : UserDelete(d, c0)
     \/ \E d \in Devices : PushStart(d)
     \/ \E d \in Devices : PushCommitFail(d)
     \/ \E d \in Devices : (nextSeq <= CompactAt /\ PushProgressStart(d))
     \/ \E d \in Devices : (nextSeq <= CompactAt /\ PushProgressCommitOk(d))
     \/ \E d \in Devices : PushProgressCommitFail(d)
     \/ \E d \in Devices : PullNext(d)
     \/ Done

QuotaMixedSpec == QuotaMixedInit /\ [][QuotaMixedNext]_vars

-----------------------------------------------------------------------------
\* Safety invariants (user-facing promises from AGENTS.md & docs/learning-design.md)

\* 1. Compaction never erases pushed cards or progress from the server archive.
NoCompactionDataLoss ==
  \A c \in Cards :
    (serverTruthCard[c] > 0 /\ serverTruthCard[c] > truthDel[c]) =>
      ServerHasCard(c, serverTruthCard[c])

\* 2. Push watermarks never strand an unpushed local card update or review
\*    (AGENTS.md Rule 7, sync.js).
NoPushWatermarkStranding ==
  /\ \A c \in Cards :
       (truthCard[c] > 0 /\ truthCard[c] > truthDel[c] /\ c \notin evictedUnpushed) =>
         \/ serverTruthCard[c] >= truthCard[c]
         \/ \E d \in Devices :
              /\ pushState[d] = "uploading"
              /\ pushSnap[d].cards[c] >= truthCard[c]
         \/ \E d \in Devices :
              /\ pushState[d] = "uploading_progress"
              /\ pushSnap[d].prog[c] >= truthCard[c]
         \/ \E d \in Devices :
              /\ items[d][c] >= truthCard[c]
              /\ items[d][c] > pushedAt[d]
              /\ items[d][c] > syncedAt[d][c]
  /\ \A r \in truthReviews :
       (r[2] > truthDel[r[1]]) =>
         \/ ServerHasReview(r[1], r[2])
         \/ \E d \in Devices :
              /\ pushState[d] = "uploading"
              /\ r \in pushSnap[d].reviews
         \/ \E d \in Devices :
              /\ pushState[d] = "uploading_progress"
              /\ r \in pushSnap[d].progRevs
         \/ \E d \in Devices :
              /\ r \in reviews[d]
              /\ r \notin viaSync[d]
              /\ r[2] > pushedAt[d]

\* 3. User-deleted reviews stay deleted (store.js, chunk.js).
NoDeletedReviewResurrection ==
  \A d \in Devices, c \in Cards :
    (dels[d][c] > 0 /\ items[d][c] = 0) =>
      ~(\E r \in reviews[d] : r[1] = c /\ r[2] < dels[d][c])

\* 4. Unreadable future-encryption chunks are never skipped (sync.js).
NoUnreadableSkip ==
  \A d \in Devices, r \in serverLog :
    r.enc # "none" => cursor[d] < r.seq

\* 5. Pulled-only card/progress versions are never echoed back up (BAN-34, sync.js).
NoEchoAfterSync ==
  ~echoDetected

\* 6. Bounded progress-only sync at 50 MB quota (AGENTS.md Rule 7, BEL-406):
\*    (a) A kind="reviews" chunk NEVER carries card bodies and NEVER patches a card
\*        that wasn't already uploaded in an earlier kind="bundle" chunk.
\*    (b) Replaying a `p` patch NEVER creates a card absent locally (evicted stays evicted).
\*    (c) A kind="reviews" chunk NEVER leaks a review belonging to an unsynced local card.
\*    (d) When quotaFull is TRUE, any unpushed progress update on an already-synced card
\*        remains eligible for upload without stranding behind either watermark.
ProgressSyncsWhenFull ==
  /\ ~progressCreatedAbsent
  /\ ~unsyncedRevLeaked
  /\ \A r \in serverLog :
       r.kind = "reviews" =>
         /\ r.cards = EmptyCards
         /\ \A c \in Cards :
              r.progress[c] > 0 =>
                \E r0 \in serverLog :
                  r0.enc = "none" /\ r0.kind = "bundle" /\ r0.seq < r.seq /\ r0.cards[c] > 0
  /\ \A c \in Cards :
       (quotaFull /\ ServerHasCardBase(c) /\ truthCard[c] > 0 /\ truthCard[c] > truthDel[c] /\ c \notin evictedUnpushed) =>
         \/ ServerHasCard(c, truthCard[c])
         \/ \E d \in Devices :
              /\ pushState[d] = "uploading"
              /\ pushSnap[d].cards[c] >= truthCard[c]
         \/ \E d \in Devices :
              /\ pushState[d] = "uploading_progress"
              /\ pushSnap[d].prog[c] >= truthCard[c]
         \/ \E d \in Devices :
              /\ items[d][c] >= truthCard[c]
              /\ items[d][c] > pushedAt[d]
              /\ items[d][c] > syncedAt[d][c]

=============================================================================
