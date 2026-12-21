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
  let quotaFull = false;
  return {
    get rows() { return rows; },
    setQuotaFull(flag) { quotaFull = !!flag; },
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
          const chunkBytes = String(body.blob || '').replace(/^\\x/, '').length / 2;
          if (quotaFull && (body.kind !== 'reviews' || chunkBytes > 64 * 1024)) {
            return {
              ok: false,
              status: 500,
              text: async () => JSON.stringify({ code: '53100', message: 'bt: quota exceeded' }),
            };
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

  // ── 6. ProgressSyncsWhenFull (2-device real-JS replay at 50 MB quota, BEL-406) ──
  {
    const server = makeServer();
    const d1 = makeDevice(server);
    const d2 = makeDevice(server);

    // Seed c1 & c3 on D1 -> push bundle -> pull on both D1 and D2 so syncedAt > 0
    await d1.LearnStore.putItem(makeCard('c1', T1));
    await d1.LearnStore.putItem(makeCard('c3', T1));
    await d1.LearnSync.push(T1 + 10);
    await d1.LearnSync.pull();
    await d2.LearnSync.pull();
    assert.strictEqual((await d2.LearnStore.allItems()).length, 2, 'D2 must start with c1 and c3');

    const pushedBefore = await d1.LearnStore.getMeta('syncPushedAt', 0);

    // Server hits 50 MB: rejects kind='bundle' with 53100, allows kind='reviews' <= 64 KB
    server.setQuotaFull(true);

    // On D1: review synced c1, delete synced c3, and capture brand-new unsynced c2
    const c1Local = (await d1.LearnStore.allItems()).find((x) => x.id === 'c1');
    c1Local.sched = { s: 7, d: 4.5, lastReviewAt: T2, dueAt: T2 + 86400e3, reps: 2, lapses: 0 };
    c1Local.lastSeenAt = T2;
    c1Local.starred = true;
    c1Local.skills = { read: T2 };
    await d1.LearnStore.putItem(c1Local);
    await d1.LearnStore.recordReview('c1', 3, T2, { mode: 'read' });
    await d1.LearnStore.deleteItems(['c3'], T2);
    await d1.LearnStore.putItem(makeCard('c2', T2));

    let quotaErr = null;
    try {
      await d1.LearnSync.push(T2 + 100);
    } catch (e) {
      quotaErr = e;
    }
    assert.ok(quotaErr && quotaErr.code === 'quota', 'must throw quota when new card c2 is held back');
    assert.ok(quotaErr.progressSynced, 'must report synced progress alongside quota error');
    assert.strictEqual(quotaErr.progressSynced.progress, 1, 'c1 progress patch must upload');
    assert.strictEqual(quotaErr.progressSynced.reviews, 1, 'c1 review must upload');
    assert.strictEqual(quotaErr.progressSynced.dels, 1, 'c3 delete must upload');
    assert.strictEqual(await d1.LearnStore.getMeta('syncPushedAt', 0), pushedBefore,
      'syncPushedAt must stay untouched while c2 is held back');
    assert.strictEqual(await d1.LearnStore.getMeta('syncProgressPushedAt', 0), T2 + 99,
      'syncProgressPushedAt must advance past synced progress');

    // Inspect the kind='reviews' row directly: zero card bodies, zero mention of c2
    const revRow = server.rows.find((r) => r.kind === 'reviews');
    assert.ok(revRow, 'server must contain a kind=reviews row');
    const revText = await d1.LearnChunk.inflate(d1.LearnSync.fromHex(revRow.blob));
    const revBundle = d1.LearnChunk.fromJsonl(revText);
    assert.strictEqual(revBundle.cards.length, 0, 'kind=reviews chunk must never contain card bodies');
    assert.strictEqual(revBundle.progress.length, 1);
    assert.strictEqual(revBundle.progress[0].id, 'c1');
    assert.strictEqual('text' in revBundle.progress[0], false, 'p patch must not carry text');
    assert.strictEqual('tr' in revBundle.progress[0], false, 'p patch must not carry tr');

    // D2 syncs while server is STILL at 50 MB: receives c1 progress + review + c3 delete,
    // does NOT echo c1 progress or c1 review (BAN-34), and converges to 0 chunks on idle sync
    // (note sync.js §7.4 deliberately allows a one-time `d` row echo until syncPushedAt passes T2).
    const s2 = await d2.LearnSync.sync(T2 + 200);
    assert.strictEqual(s2.pulled.progress, 1, 'D2 must apply c1 progress patch');
    assert.strictEqual(s2.pulled.reviews, 1, 'D2 must receive c1 review');
    assert.strictEqual(s2.pulled.deleted, 1, 'D2 must apply c3 delete');
    assert.strictEqual(s2.pushed.pushed, 0, 'D2 must NOT echo any card');
    assert.strictEqual(s2.pushed.progress || 0, 0, 'D2 must NOT echo c1 progress back (BAN-34)');
    assert.strictEqual(s2.pushed.reviews, 0, 'D2 must NOT echo c1 review back (BAN-34)');
    const rowsBeforeIdle = server.rows.length;
    const s2Idle = await d2.LearnSync.sync(T2 + 250);
    assert.strictEqual(s2Idle.pushed.chunks, 0, 'D2 must converge to 0 chunks on idle sync');
    assert.strictEqual(server.rows.length, rowsBeforeIdle, 'D2 idle sync must write 0 rows');

    const d2Items = await d2.LearnStore.allItems();
    assert.strictEqual(d2Items.length, 1, 'D2 should have only c1 (c3 deleted, c2 still unsynced)');
    assert.strictEqual(d2Items[0].id, 'c1');
    assert.strictEqual(d2Items[0].sched.lastReviewAt, T2, 'D2 c1 schedule updated');
    assert.strictEqual(d2Items[0].starred, true, 'D2 c1 starred updated');
    assert.strictEqual(d2Items[0].skills.read, T2, 'D2 c1 skills updated');
    assert.strictEqual(d2Items[0].text, 'Sentence c1', 'D2 c1 immutable text preserved');
    assert.strictEqual(d2Items[0].syncedAt, T2, 'D2 c1 syncedAt stamped to prevent echo');

    // Space clears: D1 pushes held-back c2 cleanly (never stranded!), D2 pulls and converges
    server.setQuotaFull(false);
    const rClear = await d1.LearnSync.push(T2 + 500);
    assert.ok(rClear.pushed >= 1, 'held-back c2 must upload once quota clears');
    await d2.LearnSync.pull();
    const d2FinalIds = (await d2.LearnStore.allItems()).map((x) => x.id).sort();
    assert.deepStrictEqual(d2FinalIds, ['c1', 'c2'], 'D2 must converge to {c1, c2}');

    console.log('[6] ProgressSyncsWhenFull: PASS', {
      progressSynced: quotaErr.progressSynced,
      d2PushedChunksAfterPull: s2.pushed.chunks,
      d2FinalIds,
    });
  }

  // ── Scenario 7: BEL-478 item.chunk LWW multi-device sync, zero echo, & p-row isolation ──
  {
    const server = makeServer();
    const d1 = makeDevice(server);
    const d2 = makeDevice(server);
    const T0 = 10000;
    const base = {
      id: 'c_chunk', text: "I'm torn between coffee and tea.", tr: '我在咖啡和茶之间纠结。',
      lang: 'en', sourceId: 's1', createdAt: T0, lastSeenAt: T0, seenCount: 1, salience: 0.9, state: 'candidate',
    };
    await d1.LearnStore.putItem(base);
    await d1.LearnSync.sync(T0 + 10);
    await d2.LearnSync.sync(T0 + 20);

    // D1 annotates chunk metadata on an already-synced card → touchedAt advances → push uploads it
    const T1 = T0 + 1000;
    const u1 = await d1.LearnStore.updateItemChunk('c_chunk', {
      focus: true, focusDay: '2026-12-21', scene: 'emotion',
      cue: 'weekend choice', examples: ["I'm torn between A and B."],
    }, T1);
    assert.strictEqual(u1.chunk.scene, 'emotion');
    assert.strictEqual(d1.LearnModel.touchedAt(u1), T1);
    const p1 = await d1.LearnSync.push(T1 + 10);
    assert.strictEqual(p1.pushed, 1, 'chunk edit on synced card must push');

    // D2 pulls → receives chunk metadata and does NOT echo back (BAN-34)
    const s2 = await d2.LearnSync.sync(T1 + 50);
    assert.strictEqual(s2.pushed.pushed, 0, 'D2 must not echo pulled chunk edit');
    const d2Card = (await d2.LearnStore.allItems())[0];
    assert.strictEqual(d2Card.chunk.scene, 'emotion');
    assert.strictEqual(d2Card.chunk.cue, 'weekend choice');
    assert.strictEqual(d2Card.chunk.examples.length, 1);

    // Concurrent edit with later timestamp on D2 wins cleanly on both devices
    const T2 = T1 + 500;
    await d2.LearnStore.updateItemChunk('c_chunk', {
      scene: 'work', cue: 'meeting choice',
      examples: ["I'm torn between two offers."],
    }, T2);
    await d2.LearnSync.sync(T2 + 10);
    const s1 = await d1.LearnSync.sync(T2 + 20);
    assert.strictEqual(s1.pushed.pushed, 0, 'D1 must not echo D2 newer chunk');
    const d1Final = (await d1.LearnStore.allItems())[0];
    const d2Final = (await d2.LearnStore.allItems())[0];
    assert.deepStrictEqual(d1Final.chunk, d2Final.chunk, 'D1 and D2 chunk LWW must converge identically');
    assert.strictEqual(d1Final.chunk.scene, 'work');

    // Progress-only bundle (50 MB quota lane) must never include chunk metadata
    const pBundle = d1.LearnChunk.buildProgress([d1Final], [], T2 + 30, [], null);
    assert.strictEqual('chunk' in pBundle.progress[0], false, 'p row must stay progress-only without chunk');

    console.log('[7] ChunkMetaLwwAndQuotaIsolation: PASS', {
      scene: d1Final.chunk.scene,
      d2Echo: s2.pushed.pushed,
      d1Echo: s1.pushed.pushed,
    });
  }

  console.log('\nAll 7 real-code sync invariants PASS.');
}

main().catch((e) => { console.error(e); process.exit(1); });
