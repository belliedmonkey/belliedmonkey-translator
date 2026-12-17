// test/bel406-quota-progress-sync.test.js — BEL-406 Item 3:
// 50 MB hard quota progress-only sync (`p` patches, bounded `kind='reviews'` lane,
// dual push watermark `syncPushedAt` + `syncProgressPushedAt`, and SQL schema contract).
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { loadModule, describe, test, ok, eq, deepEq, rejects } = require('./harness');

const ROOT = path.join(__dirname, '..');
const T0 = 1700000000000;

function makeInMemoryIDB() {
  const dbs = new Map();
  const asyncFire = (fn) => Promise.resolve().then(fn);
  function makeStoreObj(def, dataMap, autoSeq) {
    return {
      createIndex(name, keyPath) { def.indexes.set(name, keyPath); },
      put(val) {
        const clone = structuredClone(val);
        let key;
        if (def.autoIncrement && clone[def.keyPath] == null) {
          key = ++autoSeq.n;
          clone[def.keyPath] = key;
        } else {
          key = clone[def.keyPath];
        }
        dataMap.set(key, clone);
        const req = { result: key };
        asyncFire(() => { if (req.onsuccess) req.onsuccess({ target: req }); });
        return req;
      },
      add(val) { return this.put(val); },
      get(key) {
        const req = { result: dataMap.has(key) ? structuredClone(dataMap.get(key)) : undefined };
        asyncFire(() => { if (req.onsuccess) req.onsuccess({ target: req }); });
        return req;
      },
      getAll() {
        const req = { result: Array.from(dataMap.values(), (v) => structuredClone(v)) };
        asyncFire(() => { if (req.onsuccess) req.onsuccess({ target: req }); });
        return req;
      },
      delete(key) {
        dataMap.delete(key);
        const req = {};
        asyncFire(() => { if (req.onsuccess) req.onsuccess({ target: req }); });
        return req;
      },
      clear() {
        dataMap.clear();
        const req = {};
        asyncFire(() => { if (req.onsuccess) req.onsuccess({ target: req }); });
        return req;
      },
      index(idxName) {
        const kp = def.indexes.get(idxName);
        return {
          getAllKeys(matchVal) {
            const keys = [];
            for (const [k, v] of dataMap.entries()) {
              if (v[kp] === matchVal) keys.push(k);
            }
            const req = { result: keys };
            asyncFire(() => { if (req.onsuccess) req.onsuccess({ target: req }); });
            return req;
          },
        };
      },
      openCursor() {
        const entries = Array.from(dataMap.entries());
        let i = 0;
        const req = {};
        function step() {
          if (i >= entries.length) {
            req.result = null;
            if (req.onsuccess) req.onsuccess({ target: req });
            return;
          }
          const [k, v] = entries[i++];
          req.result = {
            key: k,
            value: structuredClone(v),
            update(next) { dataMap.set(k, structuredClone(next)); },
            continue() { asyncFire(step); },
          };
          if (req.onsuccess) req.onsuccess({ target: req });
        }
        asyncFire(step);
        return req;
      },
    };
  }
  return {
    open(name) {
      const req = {};
      asyncFire(() => {
        let dbRec = dbs.get(name);
        const isNew = !dbRec;
        if (isNew) { dbRec = { stores: new Map() }; dbs.set(name, dbRec); }
        const db = {
          objectStoreNames: { contains: (n) => dbRec.stores.has(n) },
          createObjectStore(n, opts) {
            const def = { keyPath: opts.keyPath, autoIncrement: !!opts.autoIncrement, indexes: new Map() };
            const rec = { def, data: new Map(), autoSeq: { n: 0 } };
            dbRec.stores.set(n, rec);
            return makeStoreObj(def, rec.data, rec.autoSeq);
          },
          transaction() {
            const tx = {
              objectStore(n) {
                const rec = dbRec.stores.get(n);
                return makeStoreObj(rec.def, rec.data, rec.autoSeq);
              },
            };
            setTimeout(() => { if (tx.oncomplete) tx.oncomplete(); }, 2);
            return tx;
          },
          close() {},
        };
        req.result = db;
        if (isNew && req.onupgradeneeded) req.onupgradeneeded({ target: req });
        if (req.onsuccess) req.onsuccess({ target: req });
      });
      return req;
    },
  };
}

function makeCard(id, over) {
  return Object.assign({
    id, text: 'Sentence ' + id, tr: '译文 ' + id, lang: 'en', targetLang: 'zh-CN',
    kind: 'sentence', sourceId: 'src1', anchor: { k: 'dom', quote: 'Sentence ' + id },
    createdAt: T0, lastSeenAt: T0, seenCount: 2, dwellMs: 4200, salience: 0.72,
    state: 'learning', starred: false,
    sched: { s: 3, d: 5, lastReviewAt: T0, dueAt: T0 + 86400e3, reps: 1, lapses: 0 },
  }, over || {});
}

function makeQuotaServer(opts = {}) {
  let nextSeq = 0;
  let rows = [];
  let quotaFull = !!opts.quotaFull;
  let unmigrated = !!opts.unmigrated;
  let progressCeilingHit = !!opts.progressCeilingHit;
  const posts = [];
  return {
    get rows() { return rows; },
    get posts() { return posts; },
    setQuotaFull(v) { quotaFull = !!v; },
    setUnmigrated(v) { unmigrated = !!v; },
    setProgressCeilingHit(v) { progressCeilingHit = !!v; },
    fetchFn: async (url, init) => {
      const method = (init && init.method) || 'GET';
      if (method === 'POST' && /bt_chunks/.test(url)) {
        const body = JSON.parse(init.body);
        const chunkBytes = String(body.blob || '').replace(/^\\x/, '').length / 2;
        posts.push({ kind: body.kind, chunkBytes, blob: body.blob });
        if (quotaFull) {
          const reject = unmigrated
            || body.kind !== 'reviews'
            || chunkBytes > 64 * 1024
            || progressCeilingHit;
          if (reject) {
            return {
              ok: false, status: 500,
              text: async () => JSON.stringify({ code: '53100', message: 'bt: quota exceeded' }),
            };
          }
        }
        const row = { seq: ++nextSeq, kind: body.kind, blob: body.blob, generation: body.generation || 0 };
        rows.push(row);
        return { ok: true, status: 201, text: async () => JSON.stringify([row]) };
      }
      if (method === 'GET' && /seq=gt\.(\d+)/.test(url)) {
        const gt = Number(RegExp.$1);
        const out = rows.filter((r) => r.seq > gt).sort((a, b) => a.seq - b.seq);
        return { ok: true, status: 200, text: async () => JSON.stringify(out) };
      }
      return { ok: true, status: 200, text: async () => '[]' };
    },
  };
}

function makeDevice(server, opts = {}) {
  const indexedDB = makeInMemoryIDB();
  const storageData = Object.assign({}, opts.storage || {});
  const chrome = {
    storage: {
      local: {
        get: (keys, cb) => {
          const out = {};
          for (const k of keys) if (k in storageData) out[k] = storageData[k];
          cb(out);
        },
        set: (obj, cb) => { Object.assign(storageData, obj); if (cb) cb(); },
      },
    },
  };
  const LearnModel = loadModule('learn-model.js', { window: {} }).LearnModel;
  const LearnScheduler = loadModule('learn-scheduler.js', { window: {} }).LearnScheduler;
  const LearnStore = loadModule('learn/store.js', {
    window: {}, indexedDB, LearnModel, LearnScheduler, Date,
  }).LearnStore;
  const chunkSandbox = {
    window: {}, LearnStore, LearnModel, LearnScheduler, chrome,
    TextEncoder, TextDecoder, Response, Date,
  };
  if (opts.useCompression && typeof CompressionStream !== 'undefined') {
    chunkSandbox.CompressionStream = CompressionStream;
    chunkSandbox.DecompressionStream = DecompressionStream;
  }
  const LearnChunk = loadModule('learn/chunk.js', chunkSandbox).LearnChunk;
  const LearnAuth = opts.auth || {
    token: async () => 'tok-u1',
    userId: async () => 'u1',
  };
  const MT_BACKEND = {
    url: 'https://example.supabase.co',
    anonKey: 'anon',
    table: 'bt_chunks',
    quotaBytes: 50 * 1024 * 1024,
  };
  const LearnSync = loadModule('learn/sync.js', {
    window: {}, MT_BACKEND, LearnStore, LearnAuth, LearnChunk, LearnModel,
    fetch: server.fetchFn, Date, Math, TextEncoder, TextDecoder, Response,
  }).LearnSync;
  return { LearnModel, LearnStore, LearnChunk, LearnSync, storageData };
}

describe('BEL-406 Item 3 — LearnModel.progressTouchedAt & mergeProgress', () => {
  const LM = loadModule('learn-model.js', { window: {} }).LearnModel;

  test('progressTouchedAt computes max of lastSeenAt, sched.lastReviewAt, and skills timestamps', () => {
    eq(LM.progressTouchedAt(null), 0);
    eq(LM.progressTouchedAt({ id: 'a' }), 0);
    eq(LM.progressTouchedAt({ id: 'a', lastSeenAt: 100 }), 100);
    eq(LM.progressTouchedAt({ id: 'a', lastSeenAt: 100, sched: { lastReviewAt: 250 } }), 250);
    eq(LM.progressTouchedAt({
      id: 'a', lastSeenAt: 100, sched: { lastReviewAt: 250 },
      skills: { read: 200, listen: 400, write: 300 },
    }), 400);
  });

  test('mergeProgress is commutative, idempotent, and never mutates immutable content fields', () => {
    const base = makeCard('c1', {
      state: 'candidate', sched: null, starred: false, lastSeenAt: T0,
      skills: { read: T0 },
    });
    const pA = {
      id: 'c1',
      sched: { s: 4, d: 5, lastReviewAt: T0 + 1000, dueAt: T0 + 86400e3, reps: 1, lapses: 0 },
      state: 'learning', starred: true, skills: { listen: T0 + 1000 }, lastSeenAt: T0 + 1000,
      // Poison fields that must NEVER overwrite existing content/accumulators
      text: 'POISON', tr: '毒译文', anchor: { k: 'evil' }, seenCount: 999, dwellMs: 99999, salience: 0.01,
    };
    const pB = {
      id: 'c1',
      sched: { s: 12, d: 4.5, lastReviewAt: T0 + 5000, dueAt: T0 + 5 * 86400e3, reps: 3, lapses: 0 },
      state: 'known', starred: false, skills: { write: T0 + 5000 }, lastSeenAt: T0 + 4000,
    };

    const ab = LM.mergeProgress(LM.mergeProgress(base, pA), pB);
    const ba = LM.mergeProgress(LM.mergeProgress(base, pB), pA);
    assert.deepStrictEqual(ab, ba, 'mergeProgress must be commutative');

    const idem = LM.mergeProgress(ab, pB);
    assert.deepStrictEqual(idem, ab, 'mergeProgress must be idempotent');

    // Immutable content + accumulators untouched
    eq(ab.text, 'Sentence c1');
    eq(ab.tr, '译文 c1');
    deepEq(ab.anchor, { k: 'dom', quote: 'Sentence c1' });
    eq(ab.seenCount, 2);
    eq(ab.dwellMs, 4200);
    eq(ab.salience, 0.72);
    // Progress merged accurately
    eq(ab.sched.lastReviewAt, T0 + 5000);
    eq(ab.state, 'known');
    eq(ab.starred, true);
    eq(ab.lastSeenAt, T0 + 4000);
    deepEq(ab.skills, { read: T0, listen: T0 + 1000, write: T0 + 5000 });
  });
});

describe('BEL-406 Item 3 — LearnChunk `p` rows & LearnStore.applyProgress', () => {
  test('buildProgress extracts ONLY synced progress fields, round-trips JSONL, and old clients skip cleanly', async () => {
    const server = makeQuotaServer();
    const { LearnChunk: C } = makeDevice(server);
    const synced = makeCard('c1', { syncedAt: T0, starred: true, skills: { read: T0 + 50 } });
    const unsynced = makeCard('c2', { lastSeenAt: T0 + 100 }); // no syncedAt

    const b = C.buildProgress([synced, unsynced], [{ itemId: 'c1', grade: 3, at: T0 + 50 }], T0 + 100,
      [{ id: 'c3', at: T0 + 80 }], { v: 1, block: ['ads.example'], updatedAt: T0 + 90 });
    eq(b.cards.length, 0);
    eq(b.sources.length, 0);
    eq(b.progress.length, 1, 'unsynced card c2 must never enter buildProgress');
    eq(b.progress[0].id, 'c1');
    eq('text' in b.progress[0], false, 'p patch must exclude text');
    eq('tr' in b.progress[0], false, 'p patch must exclude tr');
    eq('anchor' in b.progress[0], false, 'p patch must exclude anchor');
    eq('sourceId' in b.progress[0], false, 'p patch must exclude sourceId');
    eq('notes' in b.progress[0], false, 'p patch must exclude notes');

    const jsonl = C.toJsonl(b);
    ok(jsonl.includes('"t":"p"'), 'JSONL must emit t:"p" rows');
    const back = C.fromJsonl(jsonl);
    eq(back.skipped, 0);
    eq(back.cards.length, 0);
    eq(back.progress.length, 1);
    eq(back.progress[0].id, 'c1');
    eq(back.progress[0].starred, true);
    deepEq(back.progress[0].skills, { read: T0 + 50 });
    eq(back.reviews.length, 1);
    eq(back.dels.length, 1);
    eq(back.rules.block[0], 'ads.example');

    // Backward compat: unknown row kind counted as skipped
    const withUnknown = jsonl + '{"t":"future_kind","v":{"x":1}}\n';
    eq(C.fromJsonl(withUnknown).skipped, 1);
  });

  test('LearnStore.applyProgress updates existing only, ignores absent/evicted, and stamps syncedAt iff markSynced', async () => {
    const server = makeQuotaServer();
    const { LearnStore: S } = makeDevice(server);
    await S.putItem(makeCard('c1', { syncedAt: T0, starred: false }));

    // File-import path (markSynced false): updates c1, ignores absent c_absent, does NOT bump syncedAt
    const n1 = await S.applyProgress([
      { id: 'c1', sched: { s: 5, d: 5, lastReviewAt: T0 + 500, dueAt: T0 + 86400e3, reps: 2, lapses: 0 }, state: 'learning', starred: true, skills: { read: T0 + 500 }, lastSeenAt: T0 + 500 },
      { id: 'c_absent', sched: null, state: 'learning', starred: true, skills: null, lastSeenAt: T0 + 500 },
    ], { markSynced: false });
    eq(n1, 1, 'must update only existing item');
    let items = await S.allItems();
    eq(items.length, 1, 'absent/evicted card must never be created');
    eq(items[0].sched.lastReviewAt, T0 + 500);
    eq(items[0].starred, true);
    eq(items[0].syncedAt, T0, 'markSynced=false must NOT advance syncedAt');

    // Sync-pull path (markSynced true) + duplicate patches in one call: coalesced & stamps syncedAt
    const n2 = await S.applyProgress([
      { id: 'c1', sched: { s: 8, d: 5, lastReviewAt: T0 + 900, dueAt: T0 + 2 * 86400e3, reps: 3, lapses: 0 }, state: 'known', starred: false, skills: { listen: T0 + 900 }, lastSeenAt: T0 + 800 },
      { id: 'c1', sched: { s: 15, d: 4, lastReviewAt: T0 + 1200, dueAt: T0 + 5 * 86400e3, reps: 4, lapses: 0 }, state: 'known', starred: false, skills: { write: T0 + 1200 }, lastSeenAt: T0 + 1200 },
    ], { markSynced: true });
    eq(n2, 1);
    items = await S.allItems();
    eq(items[0].sched.lastReviewAt, T0 + 1200);
    eq(items[0].skills.listen, T0 + 900);
    eq(items[0].skills.write, T0 + 1200);
    eq(items[0].syncedAt, T0 + 1200, 'markSynced=true must stamp syncedAt = progressTouchedAt(p)');
  });

  test('LearnChunk.replay filters `p` patches against userDels ledger and ignores evicted cards', async () => {
    const server = makeQuotaServer();
    const { LearnStore: S, LearnChunk: C } = makeDevice(server);
    // c1 exists locally, c_del was deleted at T0+1000 then re-captured at T0+2000, c_evicted is absent
    await S.putItem(makeCard('c1', { syncedAt: T0 }));
    await S.deleteItems(['c_del'], T0 + 1000);
    await S.putItem(makeCard('c_del', { createdAt: T0 + 2000, lastSeenAt: T0 + 2000, starred: false, sched: null }));

    const bundle = {
      header: { format: C.FORMAT, enc: C.ENC_NONE, createdAt: T0 + 3000 },
      cards: [], sources: [], reviews: [], dels: [], rules: null,
      progress: [
        // Stale patch for c_del (at T0+500 <= delAt T0+1000): must be suppressed!
        { id: 'c_del', sched: null, state: 'learning', starred: true, skills: null, lastSeenAt: T0 + 500 },
        // Patch for evicted/absent card: must not create it!
        { id: 'c_evicted', sched: null, state: 'learning', starred: true, skills: null, lastSeenAt: T0 + 2500 },
        // Valid patch for c1: must apply!
        { id: 'c1', sched: { s: 9, d: 5, lastReviewAt: T0 + 2500, dueAt: T0 + 9 * 86400e3, reps: 2, lapses: 0 }, state: 'learning', starred: true, skills: { read: T0 + 2500 }, lastSeenAt: T0 + 2500 },
      ],
    };

    const stats = await C.replay(bundle, { fromServer: true });
    eq(stats.progress, 1, 'only c1 patch should apply');
    const items = await S.allItems();
    eq(items.length, 2, 'evicted card must stay absent');
    eq(items.find((x) => x.id === 'c_del').starred, false, 'stale p patch must not pollute re-captured card');
    const c1 = items.find((x) => x.id === 'c1');
    eq(c1.starred, true);
    eq(c1.syncedAt, T0 + 2500);
  });
});

describe('BEL-406 Item 3 — LearnSync.push quota-full fallback cases', () => {
  test('Case 1: only brand-new unsynced cards -> 0 extra POSTs, watermarks untouched, quotaBlocked=1, throws quota', async () => {
    const server = makeQuotaServer({ quotaFull: true });
    const { LearnStore: S, LearnSync: Sync } = makeDevice(server);
    await S.putItem(makeCard('new1', { lastSeenAt: T0 + 100 }));

    await rejects(Sync.push(T0 + 200), (e) => e.code === 'quota');
    eq(server.posts.length, 1, 'must make ZERO extra POSTs when no progress work exists');
    eq(server.posts[0].kind, 'bundle');
    eq((await S.pressure()).quotaBlocked, 1);
    eq(await S.getMeta('syncPushedAt', null), null);
    eq(await S.getMeta(Sync.PROGRESS_PUSHED, null), null);
  });

  test('Case 2: only progress/reviews/dels/rules on synced cards -> kind=reviews succeeds, quotaProgressOnly=true, 0 echo', async () => {
    const server = makeQuotaServer({ quotaFull: false });
    const d1 = makeDevice(server);
    const d2 = makeDevice(server);

    await d1.LearnStore.putItem(makeCard('c1', { createdAt: T0, lastSeenAt: T0 }));
    await d1.LearnSync.push(T0 + 10);
    await d1.LearnSync.pull();
    await d2.LearnSync.pull();

    server.setQuotaFull(true);
    const postsBefore = server.posts.length;

    const c1 = (await d1.LearnStore.allItems())[0];
    c1.sched = { s: 10, d: 4.5, lastReviewAt: T0 + 500, dueAt: T0 + 10 * 86400e3, reps: 2, lapses: 0 };
    c1.lastSeenAt = T0 + 500;
    c1.skills = { read: T0 + 500 };
    c1.starred = true;
    await d1.LearnStore.putItem(c1);
    await d1.LearnStore.recordReview('c1', 3, T0 + 500, { mode: 'read' });

    const r = await d1.LearnSync.push(T0 + 600);
    eq(r.quotaProgressOnly, true);
    eq(r.pushed, 0);
    eq(r.progress, 1);
    eq(r.reviews, 1);
    eq(r.chunks, 1);
    eq((await d1.LearnStore.pressure()).quotaBlocked, 1, 'must still record quota pressure honestly');
    eq(server.posts.length, postsBefore + 2, '1 rejected bundle + 1 accepted kind=reviews');
    eq(server.posts[postsBefore].kind, 'bundle');
    eq(server.posts[postsBefore + 1].kind, 'reviews');

    // Immediate next push on D1: 0 POSTs (converged!)
    const postsAfterD1 = server.posts.length;
    const rIdle = await d1.LearnSync.push(T0 + 700);
    eq(rIdle.chunks, 0);
    eq(server.posts.length, postsAfterD1, 'D1 must not echo on next push');

    // D2 syncs while still full: receives c1 progress + review, writes 0 chunks (BAN-34)
    const s2 = await d2.LearnSync.sync(T0 + 800);
    eq(s2.pulled.progress, 1);
    eq(s2.pulled.reviews, 1);
    eq(s2.pushed.chunks, 0);
    eq(server.posts.length, postsAfterD1, 'D2 must not echo pulled progress');
    const c1d2 = (await d2.LearnStore.allItems())[0];
    eq(c1d2.sched.lastReviewAt, T0 + 500);
    eq(c1d2.starred, true);
    eq(c1d2.skills.read, T0 + 500);
  });

  test('Case 3: mixed (unsynced c2 + synced c1 progress + c3 delete) -> uploads only synced progress, holds syncPushedAt, recovers on clear', async () => {
    const server = makeQuotaServer({ quotaFull: false });
    const d1 = makeDevice(server);
    const d2 = makeDevice(server);

    await d1.LearnStore.putItem(makeCard('c1', { createdAt: T0, lastSeenAt: T0 }));
    await d1.LearnStore.putItem(makeCard('c3', { createdAt: T0, lastSeenAt: T0 }));
    await d1.LearnSync.push(T0 + 10);
    await d1.LearnSync.pull();
    await d2.LearnSync.pull();

    const pushedBefore = await d1.LearnStore.getMeta('syncPushedAt', 0);
    server.setQuotaFull(true);

    // Synced c1 reviewed, c3 deleted, unsynced c2 captured + reviewed
    const c1 = (await d1.LearnStore.allItems()).find((x) => x.id === 'c1');
    c1.sched = { s: 8, d: 5, lastReviewAt: T0 + 500, dueAt: T0 + 8 * 86400e3, reps: 2, lapses: 0 };
    c1.lastSeenAt = T0 + 500;
    await d1.LearnStore.putItem(c1);
    await d1.LearnStore.recordReview('c1', 3, T0 + 500);
    await d1.LearnStore.deleteItems(['c3'], T0 + 510);

    await d1.LearnStore.putItem(makeCard('c2', { createdAt: T0 + 520, lastSeenAt: T0 + 520 }));
    await d1.LearnStore.recordReview('c2', 2, T0 + 525);

    let err = null;
    try { await d1.LearnSync.push(T0 + 600); } catch (e) { err = e; }
    ok(err && err.code === 'quota', 'must rethrow quota when c2 is held back');
    ok(err.progressSynced, 'must attach err.progressSynced');
    eq(err.progressSynced.progress, 1);
    eq(err.progressSynced.reviews, 1, 'only c1 review travels; c2 review stays held back');
    eq(err.progressSynced.dels, 1);
    eq(await d1.LearnStore.getMeta('syncPushedAt', 0), pushedBefore, 'syncPushedAt must stay untouched');
    eq(await d1.LearnStore.getMeta(d1.LearnSync.PROGRESS_PUSHED, 0), T0 + 599, 'syncProgressPushedAt must advance');

    // Inspect uploaded kind='reviews' row: zero c2 leak
    const revRow = server.rows.find((r) => r.kind === 'reviews');
    const parsed = d1.LearnChunk.fromJsonl(await d1.LearnChunk.inflate(d1.LearnSync.fromHex(revRow.blob)));
    eq(parsed.cards.length, 0);
    eq(parsed.progress.map((p) => p.id).join(','), 'c1');
    eq(parsed.reviews.map((r) => r.itemId).join(','), 'c1', 'unsynced c2 review must NOT leak');
    eq(parsed.dels.map((d) => d.id).join(','), 'c3');

    // Repeated push while still full with no new progress: 0 extra kind='reviews' POSTs!
    const revPostsBefore = server.posts.filter((p) => p.kind === 'reviews').length;
    await rejects(d1.LearnSync.push(T0 + 700), (e) => e.code === 'quota' && !e.progressSynced);
    eq(server.posts.filter((p) => p.kind === 'reviews').length, revPostsBefore,
      'must not re-upload already-synced progress while c2 holds syncPushedAt back');

    // Space clears: c2 AND c2 review upload cleanly!
    server.setQuotaFull(false);
    const rClear = await d1.LearnSync.push(T0 + 800);
    ok(rClear.pushed >= 1);
    await d2.LearnSync.pull();
    const d2Ids = (await d2.LearnStore.allItems()).map((x) => x.id).sort();
    deepEq(d2Ids, ['c1', 'c2'], 'c2 must arrive on D2 once space clears');
    const d2C2Revs = (await d2.LearnStore.allReviews()).filter((r) => r.itemId === 'c2');
    eq(d2C2Revs.length, 1, 'held-back review for c2 must arrive once c2 uploads');
  });

  test('Case 4: old unmigrated server rejecting kind=reviews with 53100 degrades gracefully without double-bumping quotaBlocked', async () => {
    const server = makeQuotaServer({ quotaFull: false });
    const d1 = makeDevice(server);

    await d1.LearnStore.putItem(makeCard('c1', { createdAt: T0, lastSeenAt: T0 }));
    await d1.LearnSync.push(T0 + 10);
    await d1.LearnSync.pull();

    const pushedBefore = await d1.LearnStore.getMeta('syncPushedAt', 0);
    const progBefore = await d1.LearnStore.getMeta(d1.LearnSync.PROGRESS_PUSHED, 0);
    server.setQuotaFull(true);
    server.setUnmigrated(true);

    const c1 = (await d1.LearnStore.allItems())[0];
    c1.lastSeenAt = T0 + 500;
    await d1.LearnStore.putItem(c1);

    await rejects(d1.LearnSync.push(T0 + 600), (e) => e.code === 'quota' && !e.progressSynced);
    eq((await d1.LearnStore.pressure()).quotaBlocked, 1, 'quietQuota must prevent double-bumping quotaBlocked');
    eq(await d1.LearnStore.getMeta('syncPushedAt', 0), pushedBefore, 'syncPushedAt must not advance on failed reviews insert');
    eq(await d1.LearnStore.getMeta(d1.LearnSync.PROGRESS_PUSHED, 0), progBefore, 'syncProgressPushedAt must not advance on failed reviews insert');
  });

  test('Case 5: large progress batch splits automatically into <= 48 KB chunks with zero loss', async () => {
    const server = makeQuotaServer({ quotaFull: false });
    // Deliberately disable CompressionStream so ~600 progress patches exceed 48 KB predictably
    const d1 = makeDevice(server, { useCompression: false });
    const items = [];
    for (let i = 0; i < 600; i++) {
      items.push(makeCard('card-' + String(i).padStart(4, '0'), {
        createdAt: T0, lastSeenAt: T0 + 500, syncedAt: T0,
        skills: { read: T0 + 500, listen: T0 + 400, write: T0 + 300 },
      }));
    }
    await d1.LearnStore.mergeBatch(items, [], { accumulate: false });
    // Restore syncedAt explicitly (mergeBatch without markSynced leaves existing syncedAt on new inserts)
    for (const it of items) await d1.LearnStore.putItem(it);

    server.setQuotaFull(true);
    const r = await d1.LearnSync.push(T0 + 1000);
    eq(r.quotaProgressOnly, true);
    ok(r.chunks >= 2, `expected >= 2 chunks for 600 uncompressed patches, got ${r.chunks}`);
    eq(r.progress, 600, 'all 600 patches must upload without dropping any');

    const revRows = server.rows.filter((row) => row.kind === 'reviews');
    eq(revRows.length, r.chunks);
    const seenIds = new Set();
    for (const row of revRows) {
      const bytes = d1.LearnSync.fromHex(row.blob);
      ok(bytes.length <= d1.LearnSync.PROGRESS_CHUNK_MAX_BYTES,
        `chunk ${row.seq} size ${bytes.length} exceeded 48 KB cap`);
      const parsed = d1.LearnChunk.fromJsonl(await d1.LearnChunk.inflate(bytes));
      for (const p of parsed.progress) seenIds.add(p.id);
    }
    eq(seenIds.size, 600, 'every synced card progress patch must appear exactly once');
  });

  test('Case 6: forget() and ownerGate() rehome both reset syncProgressPushedAt to 0 alongside syncPushedAt', async () => {
    const server = makeQuotaServer({ quotaFull: false });
    let pendingRehome = true;
    const auth = {
      token: async () => 'tok-u2',
      userId: async () => 'u2',
      takeRehome: async () => { if (pendingRehome) { pendingRehome = false; return true; } return false; },
    };
    const d1 = makeDevice(server, { auth });
    await d1.LearnStore.setMeta('syncPushedAt', T0 + 100);
    await d1.LearnStore.setMeta(d1.LearnSync.PROGRESS_PUSHED, T0 + 500);
    await d1.LearnSync.forget();
    eq(await d1.LearnStore.getMeta('syncPushedAt', -1), 0);
    eq(await d1.LearnStore.getMeta(d1.LearnSync.PROGRESS_PUSHED, -1), 0);

    await d1.LearnStore.setMeta('corpusOwner', { userId: 'u1', at: T0 });
    await d1.LearnStore.setMeta('syncPushedAt', T0 + 100);
    await d1.LearnStore.setMeta(d1.LearnSync.PROGRESS_PUSHED, T0 + 500);
    await d1.LearnSync.ownerGate();
    eq(await d1.LearnStore.getMeta('syncPushedAt', -1), 0);
    eq(await d1.LearnStore.getMeta(d1.LearnSync.PROGRESS_PUSHED, -1), 0);
  });

  test('Case 7: supabase/schema.sql contract enforces 50 MB content cap, bounded kind=reviews (64 KB / 55 MB), bt_usage 50 MB, and revoke all', () => {
    const sql = fs.readFileSync(path.join(ROOT, 'supabase/schema.sql'), 'utf8');
    const fnMatch = sql.match(/create or replace function public\.bt_enforce_quota\(\)[\s\S]*?\$\$;/);
    ok(fnMatch, 'bt_enforce_quota() definition must exist in supabase/schema.sql');
    const fn = fnMatch[0];
    ok(/50 \* 1024 \* 1024/.test(fn), 'content quota must stay 50 MB');
    ok(/new\.kind\s*=\s*'reviews'/.test(fn), 'trigger must allow kind=reviews lane');
    ok(/64 \* 1024/.test(fn), 'kind=reviews must enforce 64 KB per-chunk limit');
    ok(/55 \* 1024 \* 1024/.test(fn), 'kind=reviews must enforce 55 MB total overflow ceiling');
    ok(/errcode\s*=\s*'disk_full'/.test(fn), 'trigger must raise SQLSTATE 53100 (disk_full)');
    ok(/revoke all on function public\.bt_enforce_quota\(\) from public, anon, authenticated;/.test(sql),
      'bt_enforce_quota must keep revoke all');
    const usageMatch = sql.match(/create or replace function public\.bt_usage\(\)[\s\S]*?\$\$;/);
    ok(usageMatch && /50 \* 1024 \* 1024/.test(usageMatch[0]), 'bt_usage() must continue reporting 50 MB quota');
  });
});
