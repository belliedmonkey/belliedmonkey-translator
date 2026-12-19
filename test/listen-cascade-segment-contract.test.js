// BEL-20：听译 cascade 分句契约的对表测试。
// 效果门不在这里标绿。这里锁的是区间、去重、旧路 TERM 和源码里的那两处修复债。
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq } = require('./harness');
const C = require('../app/listen-core.js');

const ROOT = path.join(__dirname, '..');
const BASE = '9a9cad9bf3375fdb0a7456a11d92609f100cd4b0';

function fakeClock() {
  let t = 1000000, seq = 1;
  const timers = new Map();
  return {
    now: () => t,
    setT: (fn, ms) => { const id = seq++; timers.set(id, { fn, at: t + (ms || 0) }); return id; },
    clearT: (id) => { timers.delete(id); },
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        let next = null;
        for (const [id, x] of timers) if (x.at <= end && (!next || x.at < next.x.at)) next = { id, x };
        if (!next) break;
        timers.delete(next.id);
        t = Math.max(t, next.x.at);
        next.x.fn();
        await Promise.resolve(); await Promise.resolve();
      }
      t = end;
      await Promise.resolve();
    },
  };
}
const settleTick = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};
function makeRouter(opts) {
  const o = opts || {};
  const clk = fakeClock();
  const emits = [];
  const calls = [];
  let n = 0;
  const r = C.makeSegmentRouter(Object.assign({
    call: async (prompt, info) => {
      calls.push({ prompt, info });
      const reply = o.reply ? o.reply(prompt, info, n++) : null;
      if (reply) return reply;
      return JSON.stringify({ segments: [{ source: info.buffer, translation: 'T' }], remainder: '' });
    },
    emit: (rows, meta) => emits.push({ rows, meta }),
    fallback: (text, meta) => emits.push({ rows: [{ source: text, translation: '' }], meta, fb: true }),
    ctx: () => ({ userTmpl: 'BUF:\n{buffer}\nFORCE:{force}', srcName: 'en', dstName: 'zh' }),
    now: clk.now, setTimeout: clk.setT, clearTimeout: clk.clearT,
    idleMs: 1500, endWaitMs: 3000,
  }, o.deps || {}));
  return { r, clk, emits, calls };
}
const sources = (emits) => emits.flatMap((e) => (e.rows || []).map((row) => row.source));
function cutter() {
  const out = [];
  const sc = C.makeStreamCutter((l, s, info) => out.push({ l, s, asr: info && info.asr }), {
    flushMs: 60000, maxAgeMs: 60000, setTimeout: () => 1, clearTimeout: () => {},
  });
  return { sc, out };
}
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

describe('BEL-20 区间并集与零长点', () => {
  test('相接或重叠的正长度片并成一段 exact；空隙、点、Dictation、未知质量整段不可用', () => {
    deepEq(C.asrRangeUnion([{ t0: 1000, t1: 1500 }, { t0: 1500, t1: 2200 }]),
      { t0: 1000, t1: 2200, range_quality: 'exact' });
    deepEq(C.asrRangeUnion([{ t0: 1000, t1: 1800 }, { t0: 1400, t1: 2200 }]),
      { t0: 1000, t1: 2200, range_quality: 'exact' });
    deepEq(C.asrRangeUnion([{ t0: 1000.4, t1: 1800.6 }]),
      { t0: 1000, t1: 1801, range_quality: 'exact' });
    deepEq(C.asrRangeUnion([{ t0: 1000, t1: 1800, range_quality: 'approx' }, { t0: 1800, t1: 2200, range_quality: 'exact' }]),
      { t0: 1000, t1: 2200, range_quality: 'approx' });
    const gap = C.asrRangeUnion([{ t0: 1000, t1: 1500 }, { t0: 1600, t1: 2000 }]);
    eq(gap.range_unavailable, true);
    eq(gap.range_quality, 'unavailable');
    ok(!('t0' in gap), '空隙不编造外包区间');
    const point = C.asrRangeUnion([{ t0: 1500, t1: 1500 }]);
    eq(point.range_unavailable, true);
    eq(C.asrRangeUnion([{ t0: 1, t1: 9, dictation: true }]).range_unavailable, true);
    eq(C.asrRangeUnion([{ t0: 1, t1: 9 }, { range_unavailable: true }]).range_unavailable, true);
    eq(C.asrRangeUnion([{ t0: 1, t1: 9, range_quality: 'guessed' }]).range_unavailable, true);
    eq(C.asrRangeUnion([]).range_unavailable, true);
  });
  test('overlapTs：内部的点不是交叠，首尾相接仍不是交叠', () => {
    eq(C.overlapTs(1500, 1500, 1000, 2500), false);
    eq(C.overlapTs(1000, 2500, 1500, 1500), false);
    eq(C.overlapTs(0, 100, 100, 200), false);
    eq(C.overlapTs(0, 100, 99, 200), true);
  });
  test('asrOptsFromFinal 照抄事件的 t1，不把补救片收成点；Dictation 不抄时刻', () => {
    const ev = { locale: 'en-US', text: 'and send', t0: 1000, t1: 1800 };
    const lead = C.asrOptsFromFinal(ev, { force: false, rescued: true });
    eq(lead.t0, 1000);
    eq(lead.t1, 1800);
    eq(lead.force, false);
    eq(lead.rescued, true);
    ok(lead.t1 > lead.t0);
    const dict = C.asrOptsFromFinal({ asr: 'dictation', t0: 1, t1: 9, range_quality: 'exact' });
    eq(dict.range_unavailable, true);
    eq(dict.dictation, true);
    ok(!('t0' in dict) && !('t1' in dict));
  });
});

describe('BEL-20 旧路 TERM 与模型路硬切', () => {
  test('SEG_ABBR 同时保住硬切与旧路 makeStreamCutter 的 Mr./p.m.（BEL-407 PROD-R2-06）', () => {
    const s = 'Mr. Smith arrived at 5 p.m. yesterday.';
    deepEq(C.hardCutSentences(s), [s]);
    const { sc, out } = cutter();
    sc.add('en-US', s);
    deepEq(out.map((x) => x.s), [s]);
  });
  test('旧路按片回溯；片内被标点切开则不可用；空隙仍交出文字', () => {
    const one = cutter();
    one.sc.add('en-US', 'Hello there.', { t0: 1000, t1: 1500 });
    one.sc.add('en-US', 'Goodbye now.', { t0: 1500, t1: 2000 });
    eq(one.out[0].asr.t0, 1000);
    eq(one.out[0].asr.t1, 1500);
    eq(one.out[0].asr.range_quality, 'exact');
    eq(one.out[1].asr.t0, 1500);
    eq(one.out[1].asr.t1, 2000);
    const split = cutter();
    split.sc.add('en-US', 'Hello there. Goodbye now.', { t0: 1000, t1: 2500 });
    eq(split.out.length, 2);
    eq(split.out[0].asr.range_quality, 'unavailable');
    eq(split.out[1].asr.range_quality, 'unavailable');
    eq(split.out.map((x) => x.s).join(' '), 'Hello there. Goodbye now.');
    const gap = cutter();
    gap.sc.add('en-US', 'Hello', { t0: 1000, t1: 1400 });
    gap.sc.add('en-US', 'there', { t0: 2000, t1: 2400 });
    gap.sc.flushAll();
    eq(gap.out.length, 1);
    eq(gap.out[0].s, 'Hello there');
    eq(gap.out[0].asr.range_unavailable, true);
    ok(!('t0' in gap.out[0].asr));
    const touch = cutter();
    touch.sc.add('en-US', 'Hello', { t0: 1000, t1: 1400 });
    touch.sc.add('en-US', 'there', { t0: 1400, t1: 1800 });
    touch.sc.flushAll();
    deepEq(touch.out[0].asr, { t0: 1000, t1: 1800, range_quality: 'exact' });
    const dict = cutter();
    dict.sc.add('en-US', 'Hello there.', { dictation: true, t0: 1, t1: 9 });
    eq(dict.out[0].s, 'Hello there.');
    eq(dict.out[0].asr.range_unavailable, true);
    ok(!('t0' in dict.out[0].asr));
  });
});

describe('BEL-20 模型路交付段', () => {
  test('空闲短片仍走 shortForce，提示词里没有音频时刻', async () => {
    const { r, clk, calls, emits } = makeRouter();
    r.feed('en-US', 'Please', { t0: 424242, t1: 515151 });
    await clk.advance(1600); await settleTick();
    eq(calls.length, 1);
    eq(calls[0].info.force, true);
    ok(calls[0].prompt.user.includes('FORCE:true'));
    const blob = JSON.stringify(calls[0]);
    ok(!blob.includes('424242') && !blob.includes('515151'), blob);
    deepEq(Object.keys(calls[0].info).sort(), ['buffer', 'force', 'locale']);
    eq(sources(emits).join(' '), 'Please');
    eq(emits[0].meta.asr.t0, 424242);
    eq(emits[0].meta.asr.t1, 515151);
    eq(emits[0].meta.asr.range_quality, 'exact');
  });
  test('相接的两片并成 exact；多句标明 covers batch；空隙不可用但文字还在', async () => {
    const batch = makeRouter({
      reply: (_p, info) => JSON.stringify({
        segments: [
          { source: '今天天气很好', translation: 'A' },
          { source: '我们出发吧', translation: 'B' },
        ],
        remainder: '',
      }),
    });
    batch.r.feed('zh-CN', '今天天气很好', { t0: 1000, t1: 1800 });
    batch.r.feed('zh-CN', '我们出发吧', { t0: 1800, t1: 2600 });
    await batch.clk.advance(1600); await settleTick();
    eq(batch.emits.length, 1, JSON.stringify(batch.emits));
    eq(sources(batch.emits).join(''), '今天天气很好我们出发吧');
    eq(batch.emits[0].meta.asr.t0, 1000);
    eq(batch.emits[0].meta.asr.t1, 2600);
    eq(batch.emits[0].meta.asr.range_quality, 'exact');
    eq(batch.emits[0].meta.asr.covers, 'batch');
    const gap = makeRouter();
    gap.r.feed('en-US', 'Hello', { t0: 1000, t1: 1400 });
    gap.r.feed('en-US', 'there friend today.', { t0: 2000, t1: 2600 });
    await gap.clk.advance(1600); await settleTick();
    ok(sources(gap.emits).join(' ').includes('Hello'));
    ok(sources(gap.emits).join(' ').includes('today'));
    eq(gap.emits[0].meta.asr.range_unavailable, true);
    ok(!('t0' in gap.emits[0].meta.asr));
  });
  test('整片 remainder 带走自己的区间；切口落在片内则两边都不可用', async () => {
    const aligned = makeRouter({
      reply: (_p, info, n) => n === 0
        ? JSON.stringify({ segments: [{ source: '今天天气很好', translation: 'A' }], remainder: '我们出发。' })
        : JSON.stringify({ segments: [{ source: info.buffer, translation: 'B' }], remainder: '' }),
    });
    aligned.r.feed('zh-CN', '今天天气很好', { t0: 1000, t1: 1800 });
    aligned.r.feed('zh-CN', '我们出发。', { t0: 1800, t1: 2400 });
    await aligned.clk.advance(1600); await settleTick();
    eq(sources(aligned.emits).join(''), '今天天气很好');
    eq(aligned.emits[0].meta.asr.t0, 1000);
    eq(aligned.emits[0].meta.asr.t1, 1800);
    eq(aligned.emits[0].meta.asr.range_quality, 'exact');
    await aligned.clk.advance(1600); await settleTick();
    eq(sources(aligned.emits).join(''), '今天天气很好我们出发。');
    eq(aligned.emits[1].meta.asr.t0, 1800);
    eq(aligned.emits[1].meta.asr.t1, 2400);
    const one = makeRouter({
      reply: () => JSON.stringify({ segments: [{ source: '今天天气很好', translation: 'A' }], remainder: '我们出发。' }),
    });
    one.r.feed('zh-CN', '今天天气很好我们出发。', { t0: 1000, t1: 3000 });
    await one.clk.advance(1600); await settleTick();
    eq(sources(one.emits).join(''), '今天天气很好');
    eq(one.emits[0].meta.asr.range_unavailable, true);
    ok(!('t0' in one.emits[0].meta.asr));
  });
  test('零长补救片在到达窗之外不得按音频裁掉后句；正长度续接仍裁', async () => {
    const point = makeRouter();
    point.r.feed('en-US', 'Please make', { rescued: true, force: true, t0: 1000, t1: 1000 });
    await settleTick();
    eq(point.calls.length, 1);
    await point.clk.advance(2000);
    point.r.feed('en-US', 'Please make three copies of this contract today.', { t0: 1200, t1: 4000 });
    await point.clk.advance(1600); await settleTick();
    eq(point.calls.length, 2, JSON.stringify(point.calls.map((c) => c.info.buffer)));
    ok(point.calls[1].info.buffer.startsWith('Please make'), point.calls[1].info.buffer);
    const real = makeRouter();
    real.r.feed('en-US', 'Please make', { rescued: true, force: true, t0: 1000, t1: 1800 });
    await settleTick();
    real.r.feed('en-US', 'Please make three copies of this contract today.', { t0: 1800, t1: 3200 });
    await real.clk.advance(1600); await settleTick();
    eq(real.calls.length, 2, JSON.stringify(real.calls.map((c) => c.info && c.info.buffer)));
    ok(!real.calls[1].info.buffer.startsWith('Please make'), real.calls[1].info.buffer);
  });
  test('跨路重叠两句都留；缺区间、Dictation、approx 不丢字', async () => {
    const both = makeRouter();
    both.r.feed('en-US', 'Hello there friend.', { t0: 1000, t1: 2000 });
    both.r.feed('zh-CN', '今天天气很好。', { t0: 1000, t1: 2000 });
    await both.clk.advance(1600);
    for (let i = 0; i < 4; i++) await settleTick();
    const got = sources(both.emits).join('\n');
    ok(got.includes('Hello there friend.'), got);
    ok(got.includes('今天天气很好。'), got);
    const missing = makeRouter();
    missing.r.feed('en-US', 'Hello there friend.');
    await missing.clk.advance(1600); await settleTick();
    eq(sources(missing.emits)[0], 'Hello there friend.');
    eq(missing.emits[0].meta.asr.range_unavailable, true);
    const dict = makeRouter();
    dict.r.feed('en-US', 'Hello there friend.', { dictation: true, t0: 5, t1: 90 });
    await dict.clk.advance(1600); await settleTick();
    eq(sources(dict.emits)[0], 'Hello there friend.');
    eq(dict.emits[0].meta.asr.range_unavailable, true);
    ok(!('t0' in dict.emits[0].meta.asr));
    const approx = makeRouter();
    approx.r.feed('en-US', 'Hello there friend.', { t0: 10, t1: 40, range_quality: 'approx' });
    await approx.clk.advance(1600); await settleTick();
    eq(approx.emits[0].meta.asr.range_quality, 'approx');
    eq(approx.emits[0].meta.asr.t0, 10);
    eq(approx.emits[0].meta.asr.t1, 40);
  });
  test('draftFor 不抄 row.asr', () => {
    const d = C.draftFor({
      who: 'them', text: 'hello there', tr: '你好', at: 5000,
      asr: { t0: 424242, t1: 515151, range_quality: 'exact' },
    }, { id: 's1', startedAt: 1000, mode: 'conv' }, { label: 'L', lang: 'en', otherLang: 'zh', targetLang: 'zh' });
    const s = JSON.stringify(d);
    ok(!s.includes('424242') && !s.includes('515151') && !s.includes('range_quality'), s);
  });
});

describe('已提交后缀不再作为下一句句首', () => {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const echo = {
    reply: (_p, info) => JSON.stringify({ segments: [{ source: info.buffer, translation: 'T' }], remainder: '' }),
  };
  test('去标点后的真后缀从下一句句首去掉，新词单独成行，不并进上一句', async () => {
    eq(C.committedPrefixNormLen('Mr. Smith right 5 PM yesterday.', '5 PM yesterday 这报价已经包含 tax and'), 12);
    eq(C.peelCommittedPrefix('Mr. Smith right 5 P.M. yesterday.', '5 PM yesterday, 这报价已经包含 tax and'), '这报价已经包含 tax and');
    eq(C.committedPrefixNormLen('We finished yesterday.', 'daylight savings start tomorrow morning.'), 0);
    eq(C.committedPrefixNormLen('Please make 3 copies.', 'Please make 3 copies.'), 0);
    eq(C.committedPrefixNormLen('Yes, please.', 'please.'), 0);
    const { r, clk, calls, emits } = makeRouter(echo);
    r.feed('en-US', 'Mr. Smith right 5 PM yesterday.');
    await clk.advance(1600); await settleTick();
    eq(sources(emits)[0], 'Mr. Smith right 5 PM yesterday.');
    r.feed('en-US', '5 PM yesterday 这报价已经包含 tax and');
    await clk.advance(1600); await settleTick();
    eq(calls.length, 2);
    eq(norm(calls[1].info.buffer).includes('5pmyesterday'), false, calls[1].info.buffer);
    ok(calls[1].info.buffer.includes('这报价已经包含'), calls[1].info.buffer);
    ok(calls[1].info.buffer.includes('tax'), calls[1].info.buffer);
    const lines = sources(emits);
    eq(lines.length, 2, JSON.stringify(lines));
    eq(lines[0], 'Mr. Smith right 5 PM yesterday.');
    eq(lines[1], '这报价已经包含 tax and');
    ok(!lines[0].includes('这报价'));
    const joined = norm(lines.join(''));
    eq(joined.indexOf('5pmyesterday'), joined.lastIndexOf('5pmyesterday'));
  });
  test('同一批里的后一条 final 在送模型前去掉重叠，新词仍在', async () => {
    const { r, clk, calls, emits } = makeRouter(echo);
    r.feed('en-US', 'Mr. Smith right 5 PM yesterday.');
    r.feed('en-US', '5 PM yesterday 这报价已经包含 tax and');
    await clk.advance(1600); await settleTick();
    eq(calls.length, 1, JSON.stringify(calls.map((c) => c.info.buffer)));
    const buf = norm(calls[0].info.buffer);
    const at = buf.indexOf('5pmyesterday');
    ok(at >= 0, calls[0].info.buffer);
    eq(buf.indexOf('5pmyesterday', at + 1), -1, calls[0].info.buffer);
    ok(buf.includes('这报价已经包含'));
    ok(norm(sources(emits).join('')).includes('这报价已经包含'));
  });
  test('下一句只剩已提交的尾时不再出重叠行', async () => {
    const { r, clk, calls, emits } = makeRouter(echo);
    r.feed('en-US', 'Mr. Smith right 5 PM yesterday.');
    await clk.advance(1600); await settleTick();
    r.feed('en-US', '5 P.M. yesterday.');
    await clk.advance(1600); await settleTick();
    eq(calls.length, 1);
    eq(sources(emits).length, 1);
    eq(sources(emits)[0], 'Mr. Smith right 5 PM yesterday.');
  });
  test('不是已提交后缀的句首整句保留', async () => {
    const { r, clk, calls, emits } = makeRouter(echo);
    r.feed('en-US', 'Mr. Smith right 5 PM yesterday.');
    await clk.advance(1600); await settleTick();
    r.feed('en-US', 'Dr. Jones came at 9 a.m. today and stayed late.');
    await clk.advance(1600); await settleTick();
    eq(calls[1].info.buffer, 'Dr. Jones came at 9 a.m. today and stayed late.');
    eq(sources(emits)[1], 'Dr. Jones came at 9 a.m. today and stayed late.');
  });
  test('abbr-mr-am：整句之后的第二遍 5 p.m. / 9 a.m. 不再另成定稿', async () => {
    const SENT = 'Mr. Smith arrived at 5 p.m.';
    const AM = 'Dr. Jones came at 9 a.m.';
    eq(C.peelCommittedPrefix(SENT, 'arrived at 5 p.m. 5 p.m.'), '');
    eq(C.peelCommittedPrefix(SENT, '5 p.m. 5 p.m.'), '');
    eq(C.peelCommittedPrefix(SENT, 'at 5 p.m. 5 p.m.'), '');
    eq(C.peelCommittedPrefix(SENT, SENT + ' 5 p.m.'), '');
    eq(C.peelCommittedPrefix(SENT, '5 p.m. 5 p.m. 5 p.m.'), '');
    eq(C.peelCommittedPrefix(AM, 'at 9 a.m. 9 a.m.'), '');
    eq(C.peelCommittedPrefix(SENT, SENT), SENT);
    eq(C.peelCommittedPrefix(SENT, '5 p.m. The meeting continued after lunch.'), 'The meeting continued after lunch.');
    eq(C.peelCommittedPrefix(SENT, SENT + ' yesterday.'), SENT + ' yesterday.');
    eq(C.peelCommittedPrefix(SENT, '5 p.m. yesterday.'), 'yesterday.');
    const { r, clk, calls, emits } = makeRouter(echo);
    r.feed('en-US', SENT);
    await clk.advance(1600); await settleTick();
    r.feed('en-US', 'arrived at 5 p.m. 5 p.m.');
    r.feed('en-US', '5 p.m. 5 p.m.');
    r.feed('en-US', SENT + ' 5 p.m.');
    r.feed('en-US', AM);
    await clk.advance(1600); await settleTick();
    const lines = sources(emits);
    eq(lines.length, 2, JSON.stringify(lines));
    eq(lines[0], SENT);
    eq(lines[1], AM);
    eq(lines.filter((s) => norm(s) === '5pm' || norm(s) === '9am').length, 0, JSON.stringify(lines));
    eq(calls.length, 2, JSON.stringify(calls.map((c) => c.info.buffer)));
  });
  test('模型把 5 p.m. 既写入段又写入 remainder 时不再另出定稿', async () => {
    const SENT = 'Mr. Smith arrived at 5 p.m.';
    const split = {
      reply: () => JSON.stringify({
        segments: [
          { source: SENT, translation: 'T' },
          { source: '5 p.m.', translation: '下午五点' },
        ],
        remainder: '5 p.m.',
      }),
    };
    const { r, clk, emits } = makeRouter(split);
    r.feed('en-US', SENT + ' 5 p.m.');
    await clk.advance(1600); await settleTick();
    await clk.advance(3200); await settleTick();
    const lines = sources(emits);
    eq(lines.length, 1, JSON.stringify(lines));
    eq(lines[0], SENT);
    eq(lines.some((s) => s.trim() === '5 p.m.'), false, JSON.stringify(lines));
  });
  test('关掉这段剥除后，重叠句首会再次被送出', async () => {
    const { r, clk, calls } = makeRouter(Object.assign({ deps: { noCommittedDedup: true } }, echo));
    r.feed('en-US', 'Mr. Smith right 5 PM yesterday.');
    await clk.advance(1600); await settleTick();
    r.feed('en-US', '5 PM yesterday 这报价已经包含 tax and');
    await clk.advance(1600); await settleTick();
    ok(norm(calls[1].info.buffer).startsWith('5pmyesterday'), calls[1].info.buffer);
  });
});

describe('BEL-20 源码与效果门对表', () => {
  test('生产入口不再把 t1 收成 t0，vadMs 注释方向改正，reject 不提前', () => {
    const model = read('src/app/listen-model.js');
    const core = read('app/listen-core.js');
    const swift = read('app/native/speech-bridge.swift');
    ok(!/t1:\s*ev\s*&&\s*ev\.t0/.test(model));
    ok(!/t1:\s*ev\.t0/.test(model));
    ok(!/t1:\s*ev\.t0/.test(read('test/listen-r14.test.js') + read('test/listen-r15.test.js')));
    ok(/抬高 200ms/.test(model));
    ok(/更晚、更粗/.test(model));
    ok(!/降静音定稿门槛/.test(model));
    ok(!/定稿碎一点/.test(model));
    ok(!/更早进账本/.test(model));
    ok(/const vadMs = \(mode === 'conv' && segRoute === 'model'\) \? 600 : undefined/.test(model));
    const e1Swift = read('app/native/e1-sensevoice.swift');
    ok(/\?\? 400/.test(swift));
    ok(/"range_quality":\s*"exact"/.test(e1Swift), 'MTSelfHostedTranscriber final 必须标 range_quality = exact（样本索引精确区段）');
    ok(/"range_quality":\s*"approx"/.test(e1Swift), 'MTSelfHostedTranscriber rolling draft partial 必须标 range_quality = approx');
    const intake = model.slice(model.indexOf('const intakeFinal'), model.indexOf('const vadMs'));
    const iDecide = intake.indexOf('C.intakeDecide');
    const iClear = intake.indexOf('delete partialBy[base]');
    const iPush = intake.indexOf('gate.push');
    const iFeed = intake.indexOf('feedRecognized(');
    ok(iDecide >= 0 && iDecide < iClear && iClear < iPush && iPush < iFeed);
    const rawAt = model.indexOf('function rawFeedRecognized');
    const feedAt = model.indexOf('function feedRecognized');
    ok(rawAt >= 0 && feedAt > rawAt);
    const raw = model.slice(rawAt, feedAt);
    ok(raw.indexOf('C.asrOptsFromFinal') >= 0 && raw.indexOf('seg.feed') > raw.indexOf('C.asrOptsFromFinal'));
    ok(raw.indexOf('cutter.add') > raw.indexOf('seg.feed'));
    ok(!/rejectDeviceFinal/.test(intake));
    ok(/const shortForce = !d\.noShortForce && frag && segShortPiece\(txt\) && !partialSpeaking\(lc, st\.lastFeedAt\)/.test(core));
    ok(/kind === 'partial'[\s\S]{0,700}acceptDeviceFinal\(ev, routeDeps\)\) onPartial/.test(model));
    ok(/kind === 'final'\) \{ intakeFinal\(ev\); \}/.test(model));
  });
  test('产品源码不接 BEL-91 评测；效果门文档对着开工 SHA 且不标绿', () => {
    const needles = ['cascade_segment_streamlaal', 'same_stamp'];
    const roots = ['app', 'src', 'extension'].map((d) => path.join(ROOT, d));
    const hits = [];
    const walk = (dir) => {
      for (const name of fs.readdirSync(dir)) {
        if (name === 'node_modules' || name === 'dist' || name === 'dist-app' || name === 'dist-china') continue;
        const p = path.join(dir, name);
        const st = fs.statSync(p);
        if (st.isDirectory()) walk(p);
        else if (/\.(js|swift)$/.test(name)) {
          const text = fs.readFileSync(p, 'utf8');
          for (const n of needles) if (text.includes(n)) hits.push(path.relative(ROOT, p) + ':' + n);
        }
      }
    };
    roots.forEach(walk);
    eq(hits.length, 0, hits.join(','));
    const contract = read('docs/cascade-segment-contract.md');
    const baseline = read('docs/status/bel20-effect-baseline-9a9cad9b.md');
    ok(contract.includes(BASE));
    ok(baseline.includes(BASE));
    ok(contract.includes('不标绿') && baseline.includes('不标绿'));
    ok(baseline.includes('待核'));
    ok(contract.includes('shortForce') && contract.includes('SEG_ABBR'));
    ok(!/(?<!不得写成「)已合入 BEL-20/.test(contract + '\n' + baseline));
  });
});
