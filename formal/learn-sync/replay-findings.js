// Replay the 3 TLC counterexamples directly against the REAL production modules:
//   - extension/learn/sync.js
//   - extension/learn/chunk.js
//   - extension/learn/store.js  (via a minimal spec-faithful in-memory IndexedDB shim)
//   - extension/content/learn-model.js
//   - extension/content/learn-scheduler.js
//
// Run: node formal/learn-sync/replay-findings.js

const path = require('path');
const assert = require('assert');
const ROOT = path.join(__dirname, '..', '..');
const { loadModule } = require(path.join(ROOT, 'test/harness'));

function makeInMemoryIDB() {
  const dbs = new Map();
  function asyncFire(fn) { Promise.resolve().then(fn); }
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
        if (isNew) {
          dbRec = { stores: new Map() };
          dbs.set(name, dbRec);
        }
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
            setTimeout(() => { if (tx.oncomplete) tx.oncomplete(); }, 5);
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

function makeServer() {
  let nextSeq = 0;
  let rows = [];
  return {
    get rows() { return rows; },
    addFutureRow() {
      const header = JSON.stringify({ format: 'mt-learn/1', enc: 'aes-gcm-v2', createdAt: 1000, counts: { cards: 1 } }) + '\n';
      const bytes = new TextEncoder().encode(header);
      let hex = '\\x';
      for (const b of bytes) hex += b.toString(16).padStart(2, '0');
      rows.push({ seq: ++nextSeq, kind: 'bundle', blob: hex, generation: 0 });
      return nextSeq;
    },
    makeFetch(hooks = {}) {
      return async (url, init) => {
        const method = (init && init.method) || 'GET';
        if (method === 'POST' && /bt_chunks/.test(url)) {
          if (hooks.onBeforePost) await hooks.onBeforePost(url, init);
          const body = JSON.parse(init.body);
          const row = { seq: ++nextSeq, kind: body.kind, blob: body.blob, generation: body.generation || 0 };
          rows.push(row);
          return { ok: true, status: 201, text: async () => JSON.stringify([row]) };
        }
        if (method === 'GET' && /seq=gt\.(\d+)/.test(url)) {
          const gt = Number(RegExp.$1);
          const out = rows.filter((r) => r.seq > gt).sort((a, b) => a.seq - b.seq);
          return { ok: true, status: 200, text: async () => JSON.stringify(out) };
        }
        if (method === 'GET' && /select=seq,generation/.test(url)) {
          const out = rows.slice().sort((a, b) => b.seq - a.seq).map((r) => ({ seq: r.seq, generation: r.generation }));
          return { ok: true, status: 200, text: async () => JSON.stringify(out) };
        }
        if (method === 'DELETE' && /seq=lte\.(\d+)/.test(url)) {
          const lte = Number(RegExp.$1);
          rows = rows.filter((r) => r.seq > lte);
          return { ok: true, status: 204, text: async () => '' };
        }
        throw new Error('Unhandled request: ' + method + ' ' + url);
      };
    },
  };
}

function makeDevice(server, hooks = {}) {
  const indexedDB = makeInMemoryIDB();
  const LearnModel = loadModule('learn-model.js', { window: {} }).LearnModel;
  const LearnScheduler = loadModule('learn-scheduler.js', { window: {} }).LearnScheduler;
  const LearnStore = loadModule('learn/store.js', {
    window: {}, indexedDB, LearnModel, LearnScheduler, Date,
  }).LearnStore;
  const LearnChunk = loadModule('learn/chunk.js', {
    window: {}, LearnStore, LearnModel, LearnScheduler,
    TextEncoder, TextDecoder, Response, Date,
  }).LearnChunk;
  const LearnAuth = {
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
    fetch: server.makeFetch(hooks), Date, Math, TextEncoder, TextDecoder, Response,
  }).LearnSync;
  return { LearnModel, LearnStore, LearnChunk, LearnSync };
}

function makeCard(id, t) {
  return {
    id, text: 'Sentence ' + id, tr: '译文 ' + id, lang: 'en', sourceId: 's1',
    state: 'learning', starred: false, createdAt: t, lastSeenAt: t, seenCount: 1,
    sched: { s: 3, d: 5, lastReviewAt: t, dueAt: t, reps: 1, lapses: 0 },
  };
}

async function main() {
  const T1 = 1700000001000;
  const T2 = 1700000002000;

  // ── 1. NoPushWatermarkStranding (same-ms capture after push) ──
  {
    const server = makeServer();
    const d1 = makeDevice(server);
    await d1.LearnSync.push(T1);
    await d1.LearnStore.putItem(makeCard('c1', T1));
    await d1.LearnStore.recordReview('c1', 3, T1);
    const r2 = await d1.LearnSync.push(T2);
    assert.strictEqual(r2.pushed, 1, 'same-ms card must upload on next push');
    assert.strictEqual(r2.reviews, 1, 'same-ms review must upload on next push');
    assert.strictEqual(server.rows.length, 1);
    console.log('[1] NoPushWatermarkStranding: PASS', { pushedAtT2: r2.pushed, reviewsPushedAtT2: r2.reviews });
  }

  // ── 2. NoDeletedReviewResurrection (replay suppresses deleted reviews) ──
  {
    const server = makeServer();
    let d1;
    let deletedMidPush = false;
    d1 = makeDevice(server, {
      async onBeforePost() {
        if (!deletedMidPush) {
          deletedMidPush = true;
          await d1.LearnStore.deleteItems(['c1'], T2);
        }
      },
    });
    await d1.LearnStore.putItem(makeCard('c1', T1));
    await d1.LearnStore.recordReview('c1', 3, T1);
    await d1.LearnSync.push(T2);
    await d1.LearnSync.pull();
    const itemsAfter = await d1.LearnStore.allItems();
    const revsAfter = await d1.LearnStore.allReviews();
    assert.strictEqual(itemsAfter.length, 0, 'deleted card must stay absent');
    assert.strictEqual(revsAfter.length, 0, 'deleted review must not resurrect on pull');
    console.log('[2] NoDeletedReviewResurrection: PASS', { itemsAfterPull: itemsAfter.length, revsAfterPull: revsAfter.length });
  }

  // ── 3. NoCompactionDataLoss (compact refuses when syncCursor < highWater) ──
  {
    const server = makeServer();
    const d1 = makeDevice(server);
    const d2 = makeDevice(server);
    server.addFutureRow();
    for (let i = 0; i < 38; i++) {
      await d2.LearnStore.putItem(makeCard('seed-' + i, T1 + i));
      await d2.LearnSync.push(T1 + i);
    }
    await d2.LearnStore.putItem(makeCard('c1', T2));
    await d2.LearnSync.push(T2);
    await d1.LearnStore.putItem(makeCard('c1', T1));
    const compactRes = await d1.LearnSync.compact(T2);
    assert.strictEqual(compactRes.compacted, 0);
    assert.strictEqual(compactRes.skipped, 'behind-cursor');

    let maxC1OnServer = 0;
    let futureSurvived = false;
    for (const row of server.rows) {
      const txt = await d1.LearnChunk.inflate(d1.LearnSync.fromHex(row.blob));
      const b = d1.LearnChunk.fromJsonl(txt);
      if (!d1.LearnChunk.canRead(b.header)) futureSurvived = true;
      for (const c of b.cards) if (c.id === 'c1') maxC1OnServer = Math.max(maxC1OnServer, d1.LearnModel.touchedAt(c));
    }
    assert.strictEqual(futureSurvived, true, 'future-enc chunk must survive');
    assert.strictEqual(maxC1OnServer, T2, 'D2 newer update must survive');
    console.log('[3] NoCompactionDataLoss: PASS', { skipped: compactRes.skipped, futureSurvived, maxC1OnServer });
  }

  // ── 4. NoUnreadableSkip ──
  {
    const server = makeServer();
    const d1 = makeDevice(server);
    server.addFutureRow();
    const res = await d1.LearnSync.sync(T1);
    const cursor = await d1.LearnStore.getMeta('syncCursor', 0);
    assert.strictEqual(res.pulled.needsUpgrade, 'aes-gcm-v2');
    assert.strictEqual(res.pushed, null);
    assert.strictEqual(cursor, 0);
    console.log('[4] NoUnreadableSkip: PASS', { cursor, pushed: res.pushed });
  }

  // ── 5. NoEchoAfterSync ──
  {
    const server = makeServer();
    const d1 = makeDevice(server);
    const d2 = makeDevice(server);
    await d1.LearnStore.putItem(makeCard('c1', T1));
    await d1.LearnSync.push(T1);
    const s2 = await d2.LearnSync.sync(T2);
    assert.strictEqual(s2.pulled.cards, 1);
    assert.strictEqual(s2.pushed.pushed, 0);
    console.log('[5] NoEchoAfterSync: PASS', { d2Pulled: s2.pulled.cards, d2Pushed: s2.pushed.pushed });
  }

  console.log('\nAll 5 real-code sync invariants PASS.');
}

main().catch((e) => { console.error(e); process.exit(1); });
