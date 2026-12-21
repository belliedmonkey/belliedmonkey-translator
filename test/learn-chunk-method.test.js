// test/learn-chunk-method.test.js — BEL-478 M-01 Chunk（语块）学习法纯逻辑与 LWW 合并单测。
const { loadModule, describe, test, ok, eq, deepEq } = require('./harness');

const ctx = loadModule(['content/learn-model.js', 'content/learn-scheduler.js', 'learn/chunk.js']);
const M = ctx.LearnModel;
const C = ctx.LearnChunk;

describe('M-01 Chunk · normalizeChunk 与字段钳制', () => {
  test('空对象或全空字段归 undefined（不给普通自动采集卡膨胀字段）', () => {
    eq(M.normalizeChunk(null), undefined);
    eq(M.normalizeChunk({}), undefined);
    eq(M.normalizeChunk({ focus: false, scene: 'invalid', cue: '   ', examples: ['', '  '] }), undefined);
  });

  test('预设场景与 custom: 自定义场景校验 + 长度/条数钳制', () => {
    const out = M.normalizeChunk({
      focus: true,
      focusDay: '2026-12-21',
      scene: 'work',
      cue: 'a'.repeat(200),
      examples: ['s1', 's2', 's3', 's4', 's5', 's6'],
      updatedAt: 5000,
    });
    eq(out.focus, true);
    eq(out.focusDay, '2026-12-21');
    eq(out.scene, 'work');
    eq(out.cue.length, M.CHUNK_MAX_CUE);
    eq(out.examples.length, M.CHUNK_MAX_EXAMPLES);
    eq(M.normalizeScene('custom:  Travel  '), 'custom:Travel');
    eq(M.normalizeScene('unknown_scene'), '');
  });
});

describe('M-01 Chunk · mergeChunk / mergeItem LWW 幂等与可交换', () => {
  const base = {
    id: 'k1', text: 'So here is the thing.', tr: '事情是这样的。',
    lang: 'en', sourceId: 's1', createdAt: 100, lastSeenAt: 100,
    seenCount: 1, dwellMs: 3000, salience: 0.7, state: 'candidate', starred: false, sched: null,
  };

  test('后写入时间戳赢；重放幂等且不篡改不可变原文', () => {
    const a = M.withChunkPatch(base, { focus: true, focusDay: '2026-12-21', scene: 'daily', cue: 'c1' }, 1000);
    const b = M.withChunkPatch(base, { focus: true, focusDay: '2026-12-21', scene: 'work', cue: 'c2' }, 2000);
    const m1 = M.mergeItem(a, b, { accumulate: false });
    const m2 = M.mergeItem(b, a, { accumulate: false });
    deepEq(m1.chunk, m2.chunk);
    eq(m1.chunk.scene, 'work');
    eq(m1.text, base.text);
    // 幂等重放
    deepEq(M.mergeItem(m1, m1, { accumulate: false }).chunk, m1.chunk);
  });

  test('同时间戳并发冲突：按字典序稳定破平，双端收口完全一致', () => {
    const a = { focus: true, focusDay: '2026-12-21', scene: 'daily', cue: 'aaa', examples: [], updatedAt: 3000 };
    const b = { focus: true, focusDay: '2026-12-21', scene: 'work', cue: 'bbb', examples: [], updatedAt: 3000 };
    deepEq(M.mergeChunk(a, b), M.mergeChunk(b, a));
  });

  test('touchedAt 纳入 chunk.updatedAt，且 progress-only p 行不含 chunk', () => {
    const u = M.withChunkPatch(base, { focus: true, scene: 'social' }, 9999);
    u.syncedAt = 500;
    eq(M.touchedAt(u), 9999);
    const pb = C.buildProgress([u], [], 10000, [], null);
    eq('chunk' in pb.progress[0], false);
  });
});

describe('M-01 Chunk · 今日精选、挑拣池与场景统计', () => {
  const items = [
    { id: 'a', text: 's1', tr: 't1', lastSeenAt: 10, chunk: { focus: true, focusDay: '2026-12-21', scene: 'work', cue: 'q', examples: ['e1'], updatedAt: 100 } },
    { id: 'b', text: 's2', tr: 't2', lastSeenAt: 20, chunk: { focus: true, focusDay: '2026-12-20', scene: 'social', cue: '', examples: [], updatedAt: 90 } },
    { id: 'c', text: 's3', tr: 't3', lastSeenAt: 50 },
    { id: 'd', text: 's4', tr: 't4', lastSeenAt: 30, chunk: { focus: false, focusDay: '', scene: 'custom:Coffee', cue: 'order', examples: [], updatedAt: 80 } },
  ];

  test('chunkFocusItems 今日精选排最前，同时保留跨日活跃精选', () => {
    const r = M.chunkFocusItems(items, '2026-12-21');
    eq(r.activeCount, 2);
    eq(r.todayCount, 1);
    eq(r.active[0].id, 'a');
    eq(r.active[1].id, 'b');
  });

  test('chunkPickerPool 只出非精选卡且按最近阅读倒序', () => {
    const pool = M.chunkPickerPool(items, 10);
    deepEq(pool.map((x) => x.id), ['c', 'd']);
  });

  test('chunkSceneSummary 聚合预设场景与自定义场景，未标注卡不计入', () => {
    const sum = M.chunkSceneSummary(items);
    eq(sum.total, 3);
    eq(sum.byScene.work, 1);
    eq(sum.byScene.social, 1);
    eq(sum.byScene['custom:Coffee'], 1);
    deepEq(sum.customScenes, ['custom:Coffee']);
  });

  test('chunkMonologuePool 优先取近 28 天语块，不足 3 条时平滑回退到最近语块', () => {
    const day = 86400e3;
    const now = 100 * day;
    const many = [
      { id: 'r1', text: 'a', tr: 'a', chunk: { focus: true, scene: 'work', updatedAt: now - 2 * day } },
      { id: 'r2', text: 'b', tr: 'b', chunk: { focus: false, scene: 'daily', updatedAt: now - 10 * day } },
      { id: 'r3', text: 'c', tr: 'c', chunk: { focus: false, scene: 'social', updatedAt: now - 20 * day } },
      { id: 'old1', text: 'd', tr: 'd', chunk: { focus: false, scene: 'help', updatedAt: now - 50 * day } },
      { id: 'plain', text: 'e', tr: 'e' },
    ];
    deepEq(M.chunkMonologuePool(many, now, 28, 20).map((x) => x.id), ['r1', 'r2', 'r3']);
    // 窗口内不足 3 条时回退到最近语块（绝不出现空墙误导老用户）
    deepEq(M.chunkMonologuePool([many[0], many[3], many[4]], now, 28, 20).map((x) => x.id), ['r1', 'old1']);
  });
});
