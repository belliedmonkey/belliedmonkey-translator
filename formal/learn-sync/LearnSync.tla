----------------------------- MODULE LearnSync -----------------------------
(***************************************************************************
 * Formal model of BelliedMonkey Translator's multi-device learning sync,
 * watermark, user-delete, eviction, and compaction protocol.
 *
 * Code covered (every action maps 1-to-1 to the real JS/SQL):
 *   - extension/learn/sync.js          (push, pull, sync, compact, insert)
 *   - extension/learn/chunk.js         (build, replay)
 *   - extension/learn/store.js         (mergeBatch, applyDels, deleteItems,
 *                                       evictIfNeeded, recordReview)
 *   - extension/content/learn-model.js (touchedAt, mergeItem)
 *   - supabase/schema.sql              (bt_chunks append-only log, quota)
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
  serverLog,        \* Set of rows in public.bt_chunks: [seq, enc, cards, reviews, dels]
  nextSeq,          \* Server identity sequence (bigint generated always as identity)

  \* Per-device IndexedDB state (extension/learn/store.js)
  items,            \* [Devices -> [Cards -> 0..MaxTime]] (0 = absent, >0 = touchedAt)
  syncedAt,         \* [Devices -> [Cards -> 0..MaxTime]] (item.syncedAt field; 0 when item absent)
  reviews,          \* [Devices -> SUBSET (Cards \X {1})]
  viaSync,          \* [Devices -> SUBSET (Cards \X {1})] (review.viaSync = 1)
  dels,             \* [Devices -> [Cards -> 0..MaxTime]] (dels ledger: 0 = absent)
  tombs,            \* [Devices -> SUBSET Cards] (local eviction tombstones)
  everEvicted,      \* [Devices -> BOOLEAN] (meta.everEvicted latch)
  cursor,           \* [Devices -> 0..MaxSeq] (meta.syncCursor)
  pushedAt,         \* [Devices -> 0..MaxTime] (meta.syncPushedAt)
  stalledEnc,       \* [Devices -> BOOLEAN] (pull returned needsUpgrade; sync blocks push)

  \* In-flight push split at the real `await insert(...)` boundary (sync.js:143-233)
  pushState,        \* [Devices -> {"idle", "uploading"}]
  pushSnap,         \* [Devices -> [at, cards, reviews, dels]]

  \* Ghost (observational) variables — never read by protocol actions
  truthCard,        \* [Cards -> 0..MaxTime]: highest user touchedAt on any device
  serverTruthCard,  \* [Cards -> 0..MaxTime]: highest card touchedAt ever written to serverLog
  truthDel,         \* [Cards -> 0..MaxTime]: highest user delAt on any device
  truthReviews,     \* SUBSET (Cards \X {1}): all user-recorded reviews
  evictedUnpushed,  \* SUBSET Cards: cards locally evicted before reaching server
  fromPullOnly,     \* [Devices -> [Cards -> BOOLEAN]]: TRUE if current item version came only from pull
  echoDetected      \* BOOLEAN: TRUE if push ever selected a pulled-only card version

vars == <<
  clock, serverLog, nextSeq,
  items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
  cursor, pushedAt, stalledEnc,
  pushState, pushSnap,
  truthCard, serverTruthCard, truthDel, truthReviews, evictedUnpushed, fromPullOnly, echoDetected
>>

Max(a, b) == IF a >= b THEN a ELSE b

EmptyCards == [c \in Cards |-> 0]
EmptyBoolCards == [c \in Cards |-> FALSE]
EmptyPushSnap == [at |-> 0, cards |-> EmptyCards, reviews |-> {}, dels |-> EmptyCards]

ServerHasCard(c, t) ==
  \E r \in serverLog : r.enc = "none" /\ r.cards[c] >= t

ServerHasReview(c, t) ==
  \E r \in serverLog : r.enc = "none" /\ <<c, t>> \in r.reviews

HasFutureChunk ==
  \E r \in serverLog : r.enc # "none"

HighWater ==
  CHOOSE s \in {r.seq : r \in serverLog} : \A o \in serverLog : o.seq <= s

CanCompact(d) ==
  /\ pushState[d] = "idle"
  /\ nextSeq <= MaxSeq
  /\ Cardinality(serverLog) >= CompactAt
  /\ \E c \in Cards : items[d][c] > 0       \* sync.js:359: !items.length guard
  /\ ~everEvicted[d]                        \* sync.js:365: hasEverEvicted() guard
  /\ cursor[d] >= HighWater                 \* sync.js:375: behind-cursor guard

Init ==
  /\ clock = 1
  /\ serverLog = {}
  /\ nextSeq = 1
  /\ items = [d \in Devices |-> EmptyCards]
  /\ syncedAt = [d \in Devices |-> EmptyCards]
  /\ reviews = [d \in Devices |-> {}]
  /\ viaSync = [d \in Devices |-> {}]
  /\ dels = [d \in Devices |-> EmptyCards]
  /\ tombs = [d \in Devices |-> {}]
  /\ everEvicted = [d \in Devices |-> FALSE]
  /\ cursor = [d \in Devices |-> 0]
  /\ pushedAt = [d \in Devices |-> 0]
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

-----------------------------------------------------------------------------
\* Environment actions

TickClock ==
  /\ nextSeq <= MaxSeq
  /\ clock < MaxTime
  /\ clock' = clock + 1
  /\ UNCHANGED <<
       serverLog, nextSeq,
       items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
       cursor, pushedAt, stalledEnc,
       pushState, pushSnap,
       truthCard, serverTruthCard, truthDel, truthReviews, evictedUnpushed, fromPullOnly, echoDetected
     >>

\* A newer client writes a chunk with an unsupported encryption envelope (chunk.js:29-34).
NewerClientWrite ==
  /\ nextSeq = 1
  /\ ~HasFutureChunk
  /\ serverLog' = serverLog \cup {[
       seq |-> nextSeq,
       enc |-> "future",
       cards |-> EmptyCards,
       reviews |-> {},
       dels |-> EmptyCards
     ]}
  /\ nextSeq' = nextSeq + 1
  /\ UNCHANGED <<
       clock,
       items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
       cursor, pushedAt, stalledEnc,
       pushState, pushSnap,
       truthCard, serverTruthCard, truthDel, truthReviews, evictedUnpushed, fromPullOnly, echoDetected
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
       clock, serverLog, nextSeq,
       syncedAt, reviews, viaSync, dels, tombs, everEvicted,
       cursor, pushedAt, stalledEnc,
       pushState, pushSnap,
       serverTruthCard, truthDel, truthReviews, echoDetected
     >>

\* User grades card c locally on device d (store.js:243-250).
LocalReview(d, c) ==
  /\ nextSeq <= MaxSeq
  /\ clock = 1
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
       clock, serverLog, nextSeq,
       syncedAt, dels, tombs, everEvicted,
       cursor, pushedAt, stalledEnc,
       pushState, pushSnap,
       serverTruthCard, truthDel, echoDetected
     >>

\* User explicitly deletes a locally present card c on device d (store.js:504-534).
\* Deleting the item removes its item-level `syncedAt` field as well.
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
       clock, serverLog, nextSeq,
       tombs, everEvicted,
       cursor, pushedAt, stalledEnc,
       pushState, pushSnap,
       truthCard, serverTruthCard, truthReviews, evictedUnpushed, echoDetected
     >>

\* Device d evicts card c under local storage pressure (store.js:435-455).
\* Deleting the item removes its item-level `syncedAt` field; reviews remain.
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
       clock, serverLog, nextSeq,
       reviews, viaSync, dels,
       cursor, pushedAt, stalledEnc,
       pushState, pushSnap,
       truthCard, serverTruthCard, truthDel, truthReviews, echoDetected
     >>

-----------------------------------------------------------------------------
\* LearnSync.push (extension/learn/sync.js:142-235)

PushStart(d) ==
  /\ nextSeq <= MaxSeq
  /\ \A o \in Devices : pushState[o] = "idle"
  /\ ~stalledEnc[d]   \* sync.js:427: sync() does not push when pull returned needsUpgrade
  /\ LET since == pushedAt[d]
         freshCards == [c \in Cards |->
           IF items[d][c] > 0 /\ items[d][c] > since /\ items[d][c] > syncedAt[d][c]
           THEN items[d][c] ELSE 0]
         freshRevs == {r \in reviews[d] : r[2] > since /\ r \notin viaSync[d]}
         delsDue == [c \in Cards |-> IF dels[d][c] > since THEN dels[d][c] ELSE 0]
         hasWork == (\E c \in Cards : freshCards[c] > 0 \/ delsDue[c] > 0) \/ (freshRevs # {})
         echoNow == \E c \in Cards : freshCards[c] > 0 /\ fromPullOnly[d][c]
     IN IF ~hasWork
        THEN \* sync.js:183-187: nothing due => setMeta(PUSHED, max(since, at - 1))
          /\ pushedAt[d] < clock - 1
          /\ pushedAt' = [pushedAt EXCEPT ![d] = Max(@, clock - 1)]
          /\ echoDetected' = (echoDetected \/ echoNow)
          /\ UNCHANGED <<
               clock, serverLog, nextSeq,
               items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
               cursor, stalledEnc,
               pushState, pushSnap,
               truthCard, serverTruthCard, truthDel, truthReviews, evictedUnpushed, fromPullOnly
             >>
        ELSE \* sync.js:215-227: snapshot ready, awaiting insert('bundle', blob, 0)
          /\ nextSeq <= CompactAt
          /\ pushState' = [pushState EXCEPT ![d] = "uploading"]
          /\ pushSnap' = [pushSnap EXCEPT ![d] = [
               at |-> clock,
               cards |-> freshCards,
               reviews |-> freshRevs,
               dels |-> delsDue
             ]]
          /\ echoDetected' = (echoDetected \/ echoNow)
          /\ UNCHANGED <<
               clock, serverLog, nextSeq,
               items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
               cursor, pushedAt, stalledEnc,
               truthCard, serverTruthCard, truthDel, truthReviews, evictedUnpushed, fromPullOnly
             >>

\* insert() succeeds on server and push() advances syncPushedAt (sync.js:227-233)
PushCommitOk(d) ==
  /\ pushState[d] = "uploading"
  /\ nextSeq <= CompactAt
  /\ serverLog' = serverLog \cup {[
       seq |-> nextSeq,
       enc |-> "none",
       cards |-> pushSnap[d].cards,
       reviews |-> pushSnap[d].reviews,
       dels |-> pushSnap[d].dels
     ]}
  /\ nextSeq' = nextSeq + 1
  /\ serverTruthCard' = [c \in Cards |-> Max(serverTruthCard[c], pushSnap[d].cards[c])]
  /\ pushedAt' = [pushedAt EXCEPT ![d] = Max(@, pushSnap[d].at - 1)]
  /\ pushState' = [pushState EXCEPT ![d] = "idle"]
  /\ pushSnap' = [pushSnap EXCEPT ![d] = EmptyPushSnap]
  /\ UNCHANGED <<
       clock,
       items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
       cursor, stalledEnc,
       truthCard, truthDel, truthReviews, evictedUnpushed, fromPullOnly, echoDetected
     >>

\* insert() fails (quota 53100 or offline): sync.js:259-266 leaves PUSHED untouched
PushCommitFail(d) ==
  /\ pushState[d] = "uploading"
  /\ pushState' = [pushState EXCEPT ![d] = "idle"]
  /\ pushSnap' = [pushSnap EXCEPT ![d] = EmptyPushSnap]
  /\ UNCHANGED <<
       clock, serverLog, nextSeq,
       items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
       cursor, pushedAt, stalledEnc,
       truthCard, serverTruthCard, truthDel, truthReviews, evictedUnpushed, fromPullOnly, echoDetected
     >>

-----------------------------------------------------------------------------
\* LearnSync.pull + LearnChunk.replay (sync.js:271-320, chunk.js:164-246)

PullNext(d) ==
  /\ nextSeq <= MaxSeq
  /\ LET ahead == {r \in serverLog : r.seq > cursor[d]}
     IN /\ ahead # {}
        /\ LET row == CHOOSE r \in ahead : \A o \in ahead : r.seq <= o.seq
           IN IF row.enc # "none"
              THEN \* sync.js:298-301: newer client enc => stall, DO NOT advance cursor
                /\ ~stalledEnc[d]
                /\ stalledEnc' = [stalledEnc EXCEPT ![d] = TRUE]
                /\ UNCHANGED <<
                     clock, serverLog, nextSeq,
                     items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
                     cursor, pushedAt,
                     pushState, pushSnap,
                     truthCard, serverTruthCard, truthDel, truthReviews, evictedUnpushed, fromPullOnly, echoDetected
                   >>
              ELSE \* chunk.js:173-235: replay(bundle, {fromServer: true})
                LET \* Step 1: applyDels (store.js:504-538)
                    delsAfter == [c \in Cards |-> Max(dels[d][c], row.dels[c])]
                    killed(c) == row.dels[c] > 0 /\ items[d][c] > 0 /\ items[d][c] <= row.dels[c]
                    orphanKilled(r) == row.dels[r[1]] > 0 /\ items[d][r[1]] = 0 /\ r[2] <= row.dels[r[1]]
                    itemsAfterDel == [c \in Cards |-> IF killed(c) THEN 0 ELSE items[d][c]]
                    syncedAfterDel == [c \in Cards |-> IF killed(c) THEN 0 ELSE syncedAt[d][c]]
                    revsAfterDel == {r \in reviews[d] : ~killed(r[1]) /\ ~orphanKilled(r)}
                    viaAfterDel == {r \in viaSync[d] : ~killed(r[1]) /\ ~orphanKilled(r)}
                    \* Step 2 & 3: filter incoming cards by tombs[d] and delsAfter (chunk.js:184-210)
                    admitCard(c) ==
                      /\ row.cards[c] > 0
                      /\ c \notin tombs[d]
                      /\ ~(delsAfter[c] > 0 /\ delsAfter[c] >= row.cards[c])
                    \* Step 4: mergeBatch with markSynced = TRUE (store.js:216-228)
                    itemsFinal == [c \in Cards |->
                      IF admitCard(c) THEN Max(itemsAfterDel[c], row.cards[c]) ELSE itemsAfterDel[c]]
                    syncedFinal == [c \in Cards |->
                      IF admitCard(c) THEN Max(syncedAfterDel[c], row.cards[c]) ELSE syncedAfterDel[c]]
                    fromPullFinal == [c \in Cards |->
                      IF admitCard(c) /\ row.cards[c] > itemsAfterDel[c] THEN TRUE
                      ELSE IF killed(c) THEN FALSE
                      ELSE fromPullOnly[d][c]]
                    \* Step 5: replay reviews (chunk.js:224-239 — dedupes, suppresses via userDels, marks viaSync)
                    freshRevs == {r \in row.reviews \ revsAfterDel : ~(delsAfter[r[1]] > 0 /\ delsAfter[r[1]] >= r[2])}
                IN /\ items' = [items EXCEPT ![d] = itemsFinal]
                   /\ syncedAt' = [syncedAt EXCEPT ![d] = syncedFinal]
                   /\ reviews' = [reviews EXCEPT ![d] = revsAfterDel \cup freshRevs]
                   /\ viaSync' = [viaSync EXCEPT ![d] = viaAfterDel \cup freshRevs]
                   /\ dels' = [dels EXCEPT ![d] = delsAfter]
                   /\ cursor' = [cursor EXCEPT ![d] = row.seq]
                   /\ stalledEnc' = [stalledEnc EXCEPT ![d] = FALSE]
                   /\ fromPullOnly' = [fromPullOnly EXCEPT ![d] = fromPullFinal]
                   /\ UNCHANGED <<
                        clock, serverLog, nextSeq,
                        tombs, everEvicted, pushedAt,
                        pushState, pushSnap,
                        truthCard, serverTruthCard, truthDel, truthReviews, evictedUnpushed, echoDetected
                      >>

-----------------------------------------------------------------------------
\* LearnSync.compact (extension/learn/sync.js:331-404)
\* Checks row count >= CompactAt, items non-empty, ~everEvicted, and cursor >= highWater.
\* Uploads local snapshot and sweeps DELETE ?seq=lte.highWater.

Compact(d) ==
  /\ CanCompact(d)
  /\ LET hw == HighWater
         snapRow == [
           seq |-> nextSeq,
           enc |-> "none",
           cards |-> items[d],
           reviews |-> reviews[d],
           dels |-> dels[d]
         ]
         swept == {r \in serverLog : r.seq > hw}
     IN /\ serverLog' = swept \cup {snapRow}
        /\ nextSeq' = nextSeq + 1
        /\ UNCHANGED <<
             clock,
             items, syncedAt, reviews, viaSync, dels, tombs, everEvicted,
             cursor, pushedAt, stalledEnc,
             pushState, pushSnap,
             truthCard, serverTruthCard, truthDel, truthReviews, evictedUnpushed, fromPullOnly, echoDetected
           >>

\* End-of-bound stuttering step so bounded runs do not report false deadlock
Done ==
  /\ \A d \in Devices : pushState[d] = "idle"
  /\ \/ nextSeq > MaxSeq
     \/ (clock = MaxTime /\ nextSeq > CompactAt /\ ~\E d \in Devices : CanCompact(d))
  /\ UNCHANGED vars

Next ==
  \/ TickClock
  \/ NewerClientWrite
  \/ \E d \in Devices, c \in Cards : LocalCapture(d, c)
  \/ \E d \in Devices, c \in Cards : LocalReview(d, c)
  \/ \E d \in Devices, c \in Cards : UserDelete(d, c)
  \/ \E d \in Devices, c \in Cards : LocalEvict(d, c)
  \/ \E d \in Devices : PushStart(d)
  \/ \E d \in Devices : PushCommitOk(d)
  \/ \E d \in Devices : PushCommitFail(d)
  \/ \E d \in Devices : PullNext(d)
  \/ \E d \in Devices : Compact(d)
  \/ Done

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
\* Safety invariants (user-facing promises from AGENTS.md & docs/learning-design.md)

\* 1. Compaction never erases pushed cards from the server archive
\*    (sync.js:348-378: "a snapshot supersedes everything below it because it is complete").
NoCompactionDataLoss ==
  \A c \in Cards :
    (serverTruthCard[c] > 0 /\ serverTruthCard[c] > truthDel[c]) =>
      ServerHasCard(c, serverTruthCard[c])

\* 2. Push watermark never strands an unpushed local card update or review
\*    (AGENTS.md Rule 7, sync.js:154-233).
NoPushWatermarkStranding ==
  /\ \A c \in Cards :
       (truthCard[c] > 0 /\ truthCard[c] > truthDel[c] /\ c \notin evictedUnpushed) =>
         \/ serverTruthCard[c] >= truthCard[c]
         \/ \E d \in Devices :
              /\ pushState[d] = "uploading"
              /\ pushSnap[d].cards[c] >= truthCard[c]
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
              /\ r \in reviews[d]
              /\ r \notin viaSync[d]
              /\ r[2] > pushedAt[d]

\* 3. User-deleted reviews stay deleted (store.js:494-520, chunk.js:168-235):
\*    if device d knows card c was deleted at dels[d][c] and card c is absent locally,
\*    d must not hold review rows for c recorded strictly before dels[d][c].
NoDeletedReviewResurrection ==
  \A d \in Devices, c \in Cards :
    (dels[d][c] > 0 /\ items[d][c] = 0) =>
      ~(\E r \in reviews[d] : r[1] = c /\ r[2] < dels[d][c])

\* 4. Unreadable future-encryption chunks are never skipped (sync.js:298-301).
NoUnreadableSkip ==
  \A d \in Devices, r \in serverLog :
    r.enc # "none" => cursor[d] < r.seq

\* 5. Pulled-only card versions are never echoed back up (BAN-34, sync.js:154-161).
NoEchoAfterSync ==
  ~echoDetected

=============================================================================
