// test/listen-bel337.test.js — BEL-337：对话 / PTT 中英双识别器串台。
//
// 2026-11-08 的逐句原文不在本仓（抽核目录不在这台机器上），下面的夹具按两类形状构造，
// 不把当时的句子编回去：
//   · 串台：同一段音频上，一路是可懂中文，另一路是拼音碎片或填充噪声；
//   · 真双语：中文一句结束之后英文一句才开始（首尾相接或只擦到边界），两句都留。
// 旧的文字系 / 置信度断言留在 listen 的原文件里，这里只加新夹具。
const fs = require('fs');
const path = require('path');
const { test, ok, eq } = require('./harness');
const C = require('../app/listen-core.js');

const ZH = '如果定金周五之前到账';
const EN_CLEAR = 'We can ship the first batch.';
const EN_GARBLED = 'Rugua, Ting, Xing, Cho';
const EN_NOISE = 'uh uh uh';

function clock() {
  let t = 1e6, seq = 1;
  const timers = new Map();
  return {
    now: () => t,
    setT: (fn, ms) => { const id = seq++; timers.set(id, { fn, at: t + (ms || 0) }); return id; },
    clearT: (id) => { timers.delete(id); },
    advance(ms) {
      const end = t + ms;
      for (;;) {
        let n = null;
        for (const [id, x] of timers) if (x.at <= end && (!n || x.at < n.x.at)) n = { id, x };
        if (!n) break;
        timers.delete(n.id);
        t = Math.max(t, n.x.at);
        n.x.fn();
      }
      t = end;
    },
  };
}

function ledgerArb(opts) {
  const clk = clock();
  const commits = [];
  const drops = [];
  const arb = C.makeDualFinalArbiter(Object.assign({
    now: clk.now, setTimeout: clk.setT, clearTimeout: clk.clearT, holdMs: 600,
    onCommit: (it) => commits.push({ locale: it.locale, text: it.text }),
    onDrop: (it) => {
      drops.push(it.text);
      const i = commits.findIndex((c) => c.text === it.text && c.locale === it.locale);
      if (i >= 0) commits.splice(i, 1);
    },
  }, opts || {}));
  return { arb, clk, commits, drops };
}

test('串台：可懂中文先到，乱码英文落在同一段音频上 ⇒ 账本只留中文', () => {
  const { arb, commits } = ledgerArb();
  arb.offer({ locale: 'zh-CN', text: ZH, conf: 0.91, t0: 1000, t1: 4200 });
  arb.offer({ locale: 'en-US', text: EN_GARBLED, conf: 0.62, t0: 1100, t1: 4000 });
  eq(commits.length, 1);
  eq(commits[0].locale, 'zh-CN');
  eq(commits[0].text, ZH);
  eq(arb.pendingCount(), 0);
});

test('串台：乱码英文先到（先扣住），随后同一段上的可懂中文 ⇒ 只提交中文', () => {
  const { arb, commits } = ledgerArb();
  arb.offer({ locale: 'en-US', text: EN_GARBLED, conf: 0.88, t0: 1000, t1: 4200 });
  eq(commits.length, 0, '拼音碎片不该在对手到达前就进账本');
  eq(arb.pendingCount(), 1);
  arb.offer({ locale: 'zh-CN', text: ZH, conf: 0.9, t0: 1000, t1: 4100 });
  eq(commits.length, 1);
  eq(commits[0].text, ZH);
  eq(arb.pendingCount(), 0);
});

test('串台：同一段上的填充噪声让给可懂中文', () => {
  const { arb, commits } = ledgerArb();
  arb.offer({ locale: 'zh-CN', text: ZH, conf: 0.86, t0: 0, t1: 3000 });
  arb.offer({ locale: 'en-US', text: EN_NOISE, conf: 0.77, t0: 200, t1: 2800 });
  eq(commits.map((c) => c.text).join('|'), ZH);
});

test('真双语：中文一句结束后英文一句首尾相接 ⇒ 两句都留，归属各自的 locale', () => {
  const { arb, commits } = ledgerArb();
  arb.offer({ locale: 'zh-CN', text: ZH, conf: 0.9, t0: 0, t1: 2500 });
  arb.offer({ locale: 'en-US', text: EN_CLEAR, conf: 0.93, t0: 2500, t1: 5200 });
  eq(commits.length, 2);
  eq(commits[0].locale, 'zh-CN');
  eq(commits[0].text, ZH);
  eq(commits[1].locale, 'en-US');
  eq(commits[1].text, EN_CLEAR);
});

test('真双语：下一句只擦到上一句尾部（交叠不到较短段的一半）⇒ 两句都留', () => {
  const { arb, commits } = ledgerArb();
  arb.offer({ locale: 'zh-CN', text: ZH, conf: 0.9, t0: 0, t1: 2000 });
  arb.offer({ locale: 'en-US', text: EN_CLEAR, conf: 0.95, t0: 1900, t1: 4000 });
  eq(commits.length, 2);
  eq(commits[0].locale, 'zh-CN');
  eq(commits[1].locale, 'en-US');
});

test('同一段上两句都像完整的话 ⇒ 只留分更高的一句，不两路同时进账本', () => {
  const { arb, commits, drops } = ledgerArb();
  arb.offer({ locale: 'en-US', text: EN_CLEAR, conf: 0.8, t0: 0, t1: 3000 });
  arb.offer({ locale: 'zh-CN', text: ZH, conf: 0.95, t0: 0, t1: 3000 });
  eq(commits.length, 1);
  eq(commits[0].text, ZH);
  ok(drops.indexOf(EN_CLEAR) >= 0, '已经进账本的较低分那句要抽回');
});

test('交叠达到较短段的一半算同一段；不到一半算两句', () => {
  ok(C.sameStretch(0, 1000, 500, 1500), '一半交叠是同一段');
  ok(!C.sameStretch(0, 1000, 600, 1600), '四成交叠不是同一段');
  ok(!C.sameStretch(0, 2000, 2000, 4000), '首尾相接不是同一段');
  ok(!C.sameStretch(1500, 1500, 1000, 2500), '零长点不是同一段');
  ok(C.crosstalkShape(EN_GARBLED));
  ok(C.crosstalkShape(EN_NOISE));
  ok(!C.crosstalkShape(EN_CLEAR));
  ok(!C.crosstalkShape(ZH));
  ok(!C.crosstalkShape('contract and send.'), '续接片不是拼音碎片');
});

test('没有对手的乱码在扣住到期或关麦时仍会放行（被选中的那一路上的噪声误识还在）', () => {
  const held = ledgerArb();
  held.arb.offer({ locale: 'en-US', text: EN_GARBLED, conf: 0.62, t0: 0, t1: 2000 });
  eq(held.commits.length, 0);
  held.clk.advance(600);
  eq(held.commits.length, 1);
  eq(held.commits[0].text, EN_GARBLED);

  const flushed = ledgerArb();
  flushed.arb.offer({ locale: 'en-US', text: EN_NOISE, conf: 0.5, t0: 0, t1: 800 });
  flushed.arb.flush();
  eq(flushed.commits.length, 1);
  eq(flushed.commits[0].text, EN_NOISE);
});

test('抽回只拿得走还在 wait 的缓冲；可懂句留下', () => {
  const clk = clock();
  const r = C.makeSegmentRouter({
    call: async () => '{"segments":[],"remainder":""}',
    emit: () => {},
    fallback: () => {},
    now: clk.now, setTimeout: clk.setT, clearTimeout: clk.clearT,
  });
  const arb = C.makeDualFinalArbiter({
    now: clk.now, setTimeout: clk.setT, clearTimeout: clk.clearT,
    onCommit: (it) => r.feed(it.locale, it.text, { t0: it.t0, t1: it.t1, waited: !!it.waited }),
    onDrop: (it) => r.dropWaitText(it.locale, it.text),
  });
  arb.offer({ locale: 'en-US', text: EN_CLEAR, conf: 0.8, t0: 0, t1: 3000 });
  ok(r.pending('en-US').indexOf('ship') >= 0);
  arb.offer({ locale: 'zh-CN', text: ZH, conf: 0.95, t0: 0, t1: 3000 });
  eq(r.pending('en-US'), '');
  ok(r.pending('zh-CN').indexOf('定金') >= 0);
});

test('没有 t0/t1 的两路 final 不互相比：可懂句留下，乱码扣住到期后仍放行', () => {
  const { arb, clk, commits } = ledgerArb();
  arb.offer({ locale: 'zh-CN', text: ZH, conf: 0.9 });
  arb.offer({ locale: 'en-US', text: EN_GARBLED, conf: 0.6 });
  eq(commits.length, 1);
  eq(commits[0].text, ZH);
  clk.advance(600);
  eq(commits.length, 2);
  ok(commits.some((c) => c.text === EN_GARBLED));
});

test('留下的句子仍带着原来的端点与 range_quality，不被收成点', () => {
  const fed = [];
  const arb = C.makeDualFinalArbiter({
    now: () => 1, setTimeout: () => 1, clearTimeout: () => {},
    onCommit: (it) => fed.push(it),
  });
  arb.offer({ locale: 'zh-CN', text: ZH, conf: 0.91, t0: 10, t1: 40, range_quality: 'approx' });
  arb.offer({ locale: 'en-US', text: EN_GARBLED, conf: 0.62, t0: 12, t1: 38, range_quality: 'exact' });
  eq(fed.length, 1);
  eq(fed[0].text, ZH);
  eq(fed[0].t0, 10);
  eq(fed[0].t1, 40);
  eq(fed[0].range_quality, 'approx');
  const again = C.asrOptsFromFinal(fed[0], { force: false, rescued: false });
  eq(again.t1, 40);
  eq(again.range_quality, 'approx');
});

test('对话模型只在 conv 上装串台闸', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/app/listen-model.js'), 'utf8');
  ok(/xtalkGate = \(mode === 'conv'\) \? C\.makeDualFinalArbiter\(/.test(src), '字幕路不应装这道闸');
  ok(/feedRecognized\(/.test(src), '定稿进账本要走串台闸这一出口');
});

// ── 从按钮到账本：生产 intake 会把两路 final 送进这道闸 ─────────────────────────
const { loadSrc } = require('./harness');

function mkEl() {
  return { hidden: false, disabled: false, textContent: '', value: '', style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, setAttribute() {}, removeAttribute() {}, appendChild() {},
    querySelector() { return mkEl(); }, querySelectorAll() { return []; }, getAttribute() { return ''; } };
}
let CLK_BASE = 1_800_000_000_000;
function fakeClock() {
  let t = (CLK_BASE += 1_000_000_000), seq = 1;
  const timers = new Map();
  const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
  return {
    now: () => t,
    setT: (fn, ms) => { const id = seq++; timers.set(id, { fn, at: t + (Number(ms) || 0) }); return id; },
    clearT: (id) => { timers.delete(id); },
    async runTo(ms) {
      const end = t + ms;
      for (;;) {
        let n = null;
        for (const [id, x] of timers) if (x.at <= end && (!n || x.at < n.x.at)) n = { id, x };
        if (!n) break;
        timers.delete(n.id);
        t = Math.max(t, n.x.at);
        n.x.fn();
        await flush();
      }
      t = end;
      await flush();
    },
  };
}
async function openConv(side, opts) {
  const o = opts || {};
  const captured = { h: null, onEvent: null, emitPolicy: null, rawFinals: [] };
  const clk = fakeClock();
  const sb = {
    window: {
      addEventListener() {}, removeEventListener() {}, AudioContext: function () {}, webkitAudioContext: function () {},
      // 注册表不在这个沙箱里时，两门语言都会被读成 en，中文 final 进不了归属闸。
      MT_LANGS: [{ code: 'zh', scripts: ['Han'] }, { code: 'en', scripts: ['Latin'] }],
    },
    document: { getElementById: () => mkEl(), querySelector: () => mkEl(), querySelectorAll: () => [], addEventListener() {}, createElement: () => mkEl(), body: mkEl(), documentElement: mkEl(), hidden: false },
    navigator: { platform: 'MacIntel', maxTouchPoints: 0, language: 'zh-CN', userAgent: 'test', mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'), atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    chrome: { storage: { local: {
      get: (k, cb) => cb({ listenOtherLang: 'en', listenMyLang: 'zh', listenAutoSpeak: false, listenCapture: false }),
      set: (o, cb) => { if (cb) cb(); },
    }, onChanged: { addListener() {} } }, runtime: { getURL: (u) => u } },
    ListenCore: C, NativeAudio: {
      available: () => true, suspends: () => false, audioCaps: () => ({ system: 'ok' }),
      micStart: (rate, h) => { captured.h = h; return true; }, micStop: () => {}, recordMode: () => {},
      sessionStart: () => {}, sessionStop: () => {}, onEvent: () => {}, onTick: () => {},
      playingState: () => {}, nowPlaying: () => {},
      subtitleShow: () => {}, subtitleState: () => {}, subtitleConfig: () => {}, subtitleHide: () => {}, subtitleFloat: () => {},
    },
    NativeSpeech: {
      available: () => true,
      probeResult: () => ({ ok: true, reason: '', assets: 'installed', locales: [] }),
      probe: async () => ({ ok: true, reason: '', assets: 'installed', locales: [] }),
      ensureAssets: async () => ({ ok: true }),
      ensureLid: async () => ({ ok: true }),
      ensureVad: async () => ({ ok: true }),
      lidPause: () => {}, diagAudio: () => {},
      onLid: () => () => {},
      sttOpen: (x) => {
        captured.emitPolicy = x && x.emitPolicy;
        const gateOn = (x && x.emitPolicy) === 'conv-stretch-gate' && !o.disableEmitGate;
        const ds = (text) => (/[\u4e00-\u9fff]/.test(String(text || '')) ? 'Han' : (/[A-Za-z]/.test(String(text || '')) ? 'Latin' : null));
        const gate = gateOn ? C.makeDeviceEmitGate({
          holdMs: C.DEVICE_EMIT_HOLD_MS,
          setTimeout: clk.setT, clearTimeout: clk.clearT,
          dominantScript: ds,
          onEmit: (it) => {
            const ev = { locale: it.locale, text: it.text, conf: it.conf, t0: it.t0, t1: it.t1 };
            if (it.range_quality != null) ev.range_quality = it.range_quality;
            captured.rawFinals.push(ev);
            if (captured._innerOnEvent) captured._innerOnEvent('final', ev);
          },
        }) : null;
        captured._innerOnEvent = x.onEvent;
        captured.onEvent = (kind, ev) => {
          if (kind === 'final' && gate) { gate.offer(ev); return; }
          if (kind === 'final') captured.rawFinals.push(ev);
          if (captured._innerOnEvent) captured._innerOnEvent(kind, ev);
        };
        return {
          sendPcm: () => true,
          close() { if (gate) gate.flush(); },
          cut() {},
        };
      },
    },
    DiagLog: { push: () => {} },
    MTTelemetry: { track: () => {}, once: () => {} }, MTFeedback: {},
    LearnNotes: { resolveConfig: () => ({ provider: 'deepseek', apiKey: 'k', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' }), shouldCapture: () => false, langAllowed: () => true },
    LearnRules: { dominantScript: (t) => (/[\u4e00-\u9fff]/.test(String(t || '')) ? 'Han' : (/[A-Za-z]/.test(String(t || '')) ? 'Latin' : null)) },
    LearnDialog: { confirm: async () => true },
    TranslationAPI: {
      resolveProvider: () => 'deepseek',
      listenPass: async (p) => {
        const b = String((p && p.user) || '').split('待处理文本：').pop().split('\n\n是否强制收尾')[0].trim();
        return JSON.stringify({ segments: [{ source: b, translation: 'tr' }], remainder: '' });
      },
      translate: async () => 'tr',
    },
    EngineState: { byId: () => ({ id: 'deepseek', type: 'chat-compat', defaultModel: 'deepseek-chat' }) },
    WireFormat: { formatFor: () => 'chat-compat', resolveEndpoint: () => 'https://api.deepseek.com/chat/completions', translationModelName: () => false },
    Date: { now: () => clk.now() },
    setTimeout: (fn, ms) => clk.setT(fn, ms), clearTimeout: (id) => clk.clearT(id),
    setInterval: (fn, ms) => clk.setT(fn, ms), clearInterval: (id) => clk.clearT(id),
    console, URL,
  };
  const ctx = loadSrc('src/app/listen-model.js', 'AppListen', sb);
  const A = ctx.AppListen;
  A.open('conv');
  await clk.runTo(0);
  A.setAutoSpeak(false);
  A.pttToggle(side);
  await clk.runTo(0);
  if (captured.h && captured.h.onState) captured.h.onState('granted', '');
  await clk.runTo(0);
  return { A, captured, clk };
}
const rowTexts = (A) => A._debug().rows.map((r) => r.text);
const joined = (A) => rowTexts(A).join('\n');

test('生产路径 · 串台：按住中文说完再换到英文，同一段上的乱码英文不进行', async () => {
  const { A, captured, clk } = await openConv('me');
  const t0 = 5000;
  captured.onEvent('final', { locale: 'zh-CN', text: ZH, conf: 0.91, t0, t1: t0 + 3200 });
  await clk.runTo(0);
  A.pttToggle('other');
  await clk.runTo(0);
  captured.onEvent('final', { locale: 'en-US', text: EN_GARBLED, conf: 0.62, t0, t1: t0 + 3000 });
  await clk.runTo(0);
  A.pttToggle('other');
  await clk.runTo(2200);
  const text = joined(A);
  ok(text.indexOf('定金') >= 0, '可懂中文应当进行：' + text);
  ok(text.indexOf('Rugua') < 0, '串台乱码不应当进行：' + text);
  const gate = (A._debug().seg.diag || {}).gate || {};
  const rawHasGarbled = (captured.rawFinals || []).some((f) => /Rugua/i.test(f.text));
  ok((gate['xtalk:drop'] || 0) >= 1 || !rawHasGarbled, '串台应在 emit 闸或 xtalk 丢掉：gate=' + JSON.stringify(gate) + ' raw=' + JSON.stringify(captured.rawFinals));
  try { await A.leave(); } catch (_) {}
});

test('生产路径 · 串台：乱码英文先被英文键收下，换到中文后同一段的可懂句留下、乱码不进行', async () => {
  const { A, captured, clk } = await openConv('other');
  const t0 = 8000;
  captured.onEvent('final', { locale: 'en-US', text: EN_GARBLED, conf: 0.84, t0, t1: t0 + 3000 });
  await clk.runTo(0);
  eq(rowTexts(A).length, 0, '拼音碎片还在扣住，不该已经成行');
  A.pttToggle('me');
  await clk.runTo(0);
  captured.onEvent('final', { locale: 'zh-CN', text: ZH, conf: 0.9, t0, t1: t0 + 3000 });
  await clk.runTo(0);
  A.pttToggle('me');
  await clk.runTo(2200);
  const text = joined(A);
  ok(text.indexOf('定金') >= 0, '可懂中文应当进行：' + text);
  ok(text.indexOf('Rugua') < 0, '先到的乱码不应当进行：' + text);
  try { await A.leave(); } catch (_) {}
});

test('生产路径 · 真双语：中文一句接英文一句（首尾相接）两句都在，一边一句', async () => {
  const { A, captured, clk } = await openConv('me');
  const t0 = 10000;
  captured.onEvent('final', { locale: 'zh-CN', text: ZH, conf: 0.92, t0, t1: t0 + 2400 });
  await clk.runTo(0);
  A.pttToggle('other');
  await clk.runTo(0);
  captured.onEvent('final', { locale: 'en-US', text: EN_CLEAR, conf: 0.94, t0: t0 + 2400, t1: t0 + 5200 });
  await clk.runTo(700);
  A.pttToggle('other');
  await clk.runTo(2200);
  const rows = A._debug().rows;
  const zh = rows.filter((r) => String(r.text).indexOf('定金') >= 0);
  const en = rows.filter((r) => /ship the first batch/i.test(r.text));
  eq(zh.length, 1, '中文句应当有且只有一行：' + JSON.stringify(rows.map((r) => r.text)));
  eq(en.length, 1, '英文句应当有且只有一行：' + JSON.stringify(rows.map((r) => r.text)));
  eq(zh[0].who, 'me');
  eq(en[0].who, 'them');
  try { await A.leave(); } catch (_) {}
});

function gateOf(A) { return (A._debug().seg.diag || {}).gate || {}; }

test('活路径 · 归属闸会丢掉的另一路，同一段仍只留高分句', async () => {
  const { A, captured, clk } = await openConv('me');
  const t0 = 24998;
  // English arrives first. Holding Chinese, attribution rejects it, so it never
  // used to reach the arbiter. It overlaps the Chinese sentence.
  captured.onEvent('final', { locale: 'en-US', text: ' tomorrow morning.', conf: 0.4445, t0: 26318, t1: 29597 });
  await clk.runTo(0);
  captured.onEvent('final', { locale: 'zh-CN', text: '一批货', conf: 0.737, t0, t1: 29597 });
  await clk.runTo(700);
  A.pttToggle('me');
  await clk.runTo(2200);
  const text = joined(A);
  ok(text.indexOf('morning') < 0, '同一段的低分英文不应当留下：' + text);
  const gate = gateOf(A);
  const rawMorning = (captured.rawFinals || []).some((f) => /morning/i.test(f.text));
  ok((gate['xtalk:drop'] || 0) >= 1 || !rawMorning, '活路径应在 emit 闸或 xtalk 丢掉低分句：gate=' + JSON.stringify(gate));
  try { await A.leave(); } catch (_) {}
});

test('活路径 · 首尾相接 t1==t0 两句都留，零长点不算交叠', async () => {
  const { A, captured, clk } = await openConv('me');
  captured.onEvent('final', { locale: 'zh-CN', text: '周五', conf: 0.577, t0: 43549, t1: 46999 });
  await clk.runTo(700);
  // Still holding Chinese, so this English final would be attribution-rejected.
  // It only abuts (t0 == previous t1). Both sentences have to reach the ledger.
  // conf kept ≥ LATIN_MIN_CONF so emit 闸硬拒绝不会误吞可懂相接句（规则 4）。
  captured.onEvent('final', { locale: 'en-US', text: 'Tomorrow morning.', conf: 0.55, t0: 46999, t1: 48498 });
  await clk.runTo(700);
  // A zero-length stamp on the boundary is not an overlap and must not delete either sentence.
  captured.onEvent('final', { locale: 'en-US', text: 'uh', conf: 0.2, t0: 46999, t1: 46999 });
  await clk.runTo(0);
  A.pttToggle('me');
  await clk.runTo(2200);
  const rows = A._debug().rows.map((r) => r.text);
  const blob = rows.join('\n');
  ok(blob.indexOf('周五') >= 0, '相接的中文应当留下：' + JSON.stringify(rows));
  ok(/Tomorrow morning/.test(blob), '相接的英文应当留下：' + JSON.stringify(rows));
  ok(blob.indexOf('uh') < 0, '零长区间不应当成一句：' + JSON.stringify(rows));
  const gate = gateOf(A);
  ok(rows.length >= 2 || (gate['xtalk:keep'] || 0) >= 1, '相接应当留下两句或有 xtalk:keep：rows=' + JSON.stringify(rows) + ' gate=' + JSON.stringify(gate));
  try { await A.leave(); } catch (_) {}
});

test('活路径 · 前置过滤不得吞掉同一段的高分句', async () => {
  // 本条钉的是 JS intake/xtalk 与前置过滤的关系；emit 闸会在 script 层直接丢掉 Latin@zh。
  // 规则 4 的 emit 闸回归见下方「假桥 · 规则 4」；此处关 emit 闸保留 #758 前置过滤断言。
  const { A, captured, clk } = await openConv('other', { disableEmitGate: true });
  captured.onEvent('final', { locale: 'en-US', text: 'Tomorrow morning.', conf: 0.2555, t0: 46999, t1: 48498 });
  await clk.runTo(0);
  // Chinese recognizer heard the same stretch as a Latin word. The transfer
  // prefilter used to drop it (en-letter-pre) before the arbiter could score it.
  captured.onEvent('final', { locale: 'zh-CN', text: 'morning', conf: 0.756, t0: 46999, t1: 48498 });
  await clk.runTo(0);
  A.pttToggle('other');
  await clk.runTo(2200);
  const text = joined(A);
  ok(text.indexOf('morning') >= 0, '高分的那句应当进账本，而不是被前置过滤吃掉：' + text);
  ok(!/Tomorrow morning/.test(text), '同一段的低分句不应当留下：' + text);
  const gate = gateOf(A);
  ok((gate['xtalk:drop'] || 0) >= 1, '应当走串台丢弃而不是只走前置过滤：' + JSON.stringify(gate));
  const intake = (A._debug().seg.diag || {}).intake || {};
  ok(!intake['xfer-drop'], '前置过滤不应当把这条证据记成丢弃：' + JSON.stringify(intake));
  try { await A.leave(); } catch (_) {}
});


// ── BEL-337 规则 2：原生 emit 闸（deviceEmitDecide）──────────────────────────
const EMIT_FIXTURES = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/bel337-device-emit-decide.json'), 'utf8'));
const emitDeps = { dominantScript: (t) => (/[\u4e00-\u9fff]/.test(String(t || '')) ? 'Han' : (/[A-Za-z]/.test(String(t || '')) ? 'Latin' : null)) };

function sameStretchOpponentCount(rawFinals, kept, routeBase) {
  let n = 0;
  for (const f of rawFinals) {
    const base = String(f.locale || '').split(/[-_]/)[0].toLowerCase();
    if (base === routeBase) continue;
    if (C.sameStretch(kept.t0, kept.t1, f.t0, f.t1)) n++;
  }
  return n;
}

test('deviceEmitDecide · 纯标点与异脚本硬拒绝；可懂匹配文字系放行', () => {
  eq(C.deviceEmitDecide({ locale: 'en-US', text: ',.', conf: 0.88, t0: 1, t1: 2 }, [], emitDeps).emit, false);
  eq(C.deviceEmitDecide({ locale: 'en-US', text: ',.', conf: 0.88, t0: 1, t1: 2 }, [], emitDeps).why, 'punct');
  eq(C.deviceEmitDecide({ locale: 'zh-CN', text: 'This', conf: 0.9, t0: 960, t1: 1500 }, [], emitDeps).why, 'script');
  eq(C.deviceEmitDecide({ locale: 'en-US', text: 'Chiang', conf: 0.098, t0: 1, t1: 2 }, [], emitDeps).why, 'conf');
  const keep = C.deviceEmitDecide({ locale: 'zh-CN', text: '天气很好', conf: 0.99, t0: 5748, t1: 6768 }, [], emitDeps);
  eq(keep.emit, true);
  const en = C.deviceEmitDecide({ locale: 'en-US', text: 'This book is very well written.', conf: 0.99, t0: 1200, t1: 3120 }, [], emitDeps);
  eq(en.emit, true);
});

test('deviceEmitDecideAll · r4 S2/S3 与 r3 D 夹具：保留句区间无同段对手 raw', () => {
  for (const c of EMIT_FIXTURES.cases) {
    const decisions = C.deviceEmitDecideAll(c.items, emitDeps);
    const raw = c.items.filter((_, i) => decisions[i].emit);
    for (const kept of c.kept_intervals) {
      const n = sameStretchOpponentCount(raw, kept, kept.route);
      eq(n, 0, c.id + ' ' + kept.route + ' opponents=' + n + ' raw=' + JSON.stringify(raw.map((f) => f.text)));
    }
    // 规则 4：每个 kept route 至少有一条匹配文字系的可懂 emit
    for (const kept of c.kept_intervals) {
      const mine = raw.filter((f) => String(f.locale).toLowerCase().startsWith(kept.route) && C.sameStretch(kept.t0, kept.t1, f.t0, f.t1));
      ok(mine.length >= 1, c.id + ' rule4 kept emit missing for ' + kept.route);
    }
  }
});

test('makeDeviceEmitGate · S3 Well,/maybe. 先到时 hold 等待中文同伴后丢弃', () => {
  const clk = clock();
  const emitted = [];
  const gate = C.makeDeviceEmitGate({
    holdMs: 600, setTimeout: clk.setT, clearTimeout: clk.clearT,
    dominantScript: emitDeps.dominantScript,
    onEmit: (it) => emitted.push(it),
  });
  gate.offer({ locale: 'en-US', text: 'Well,', conf: 0.411, t0: 1140, t1: 1560 });
  gate.offer({ locale: 'en-US', text: ' maybe.', conf: 0.401, t0: 1560, t1: 3992 });
  eq(emitted.length, 0, '碎片应先 hold');
  gate.offer({ locale: 'zh-CN', text: '我们一起去公园走走。', conf: 0.99, t0: 1140, t1: 3992 });
  clk.advance(0);
  ok(emitted.some((e) => e.text.indexOf('公园') >= 0), '中文应 emit：' + JSON.stringify(emitted.map((e) => e.text)));
  ok(!emitted.some((e) => /Well|maybe/i.test(e.text)), 'Well/maybe 不得 emit：' + JSON.stringify(emitted.map((e) => e.text)));
});

test('对话模型只在 conv 上传 emitPolicy=conv-stretch-gate', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/app/listen-model.js'), 'utf8');
  ok(/emitPolicy:\s*\(mode === 'conv'\)\s*\?\s*'conv-stretch-gate'/.test(src), 'conv 应传 emitPolicy');
  ok(/NativeSpeech\.sttOpen\(\{[\s\S]*emitPolicy:[\s\S]*onEvent/.test(src) || /emitPolicy:[\s\S]*onEvent/.test(src), 'sttOpen 带 emitPolicy');
});

test('假桥 · 不重叠轮流：raw 列表无同段对手（含纯标点与会被 xtalk 丢掉的）', async () => {
  const { A, captured, clk } = await openConv('other');
  eq(captured.emitPolicy, 'conv-stretch-gate', 'conv 必须下发 emitPolicy');
  // en then zh with gap — S2 morphology
  captured.onEvent('final', { locale: 'zh-CN', text: 'This', conf: 0.904, t0: 960, t1: 1500 });
  captured.onEvent('final', { locale: 'zh-CN', text: ' book is very', conf: 0.753, t0: 1500, t1: 2340 });
  captured.onEvent('final', { locale: 'zh-CN', text: ' well riton', conf: 0.803, t0: 2340, t1: 3588 });
  captured.onEvent('final', { locale: 'en-US', text: 'This book is very well written.', conf: 0.99, t0: 1200, t1: 3120 });
  await clk.runTo(700);
  A.pttToggle('me');
  await clk.runTo(0);
  captured.onEvent('final', { locale: 'en-US', text: ',.', conf: 0.882, t0: 5868, t1: 7608 });
  captured.onEvent('final', { locale: 'zh-CN', text: '天气很好', conf: 0.99, t0: 5748, t1: 6768 });
  await clk.runTo(700);
  A.pttToggle('me');
  await clk.runTo(2200);
  const rows = A._debug().rows;
  ok(rows.some((r) => /well written|book/i.test(r.text)), '英文应进账本：' + JSON.stringify(rows.map((r) => r.text)));
  ok(rows.some((r) => /天气/.test(r.text)), '中文应进账本：' + JSON.stringify(rows.map((r) => r.text)));
  const enRow = rows.find((r) => /well written|book/i.test(r.text));
  const zhRow = rows.find((r) => /天气/.test(r.text));
  const raw = captured.rawFinals;
  eq(sameStretchOpponentCount(raw, { t0: enRow.t0, t1: enRow.t1 }, 'en'), 0, 'en 保留句 raw 对手：' + JSON.stringify(raw));
  eq(sameStretchOpponentCount(raw, { t0: zhRow.t0, t1: zhRow.t1 }, 'zh'), 0, 'zh 保留句 raw 对手：' + JSON.stringify(raw));
  ok(!raw.some((f) => f.text === ',.'), '纯标点不得出现在 raw：' + JSON.stringify(raw));
  try { await A.leave(); } catch (_) {}
});

test('假桥 · 规则 1 回归：真交叠只留高分句', async () => {
  const { A, captured, clk } = await openConv('me');
  captured.onEvent('final', { locale: 'en-US', text: EN_CLEAR, conf: 0.8, t0: 0, t1: 3000 });
  captured.onEvent('final', { locale: 'zh-CN', text: ZH, conf: 0.95, t0: 0, t1: 3000 });
  await clk.runTo(700);
  A.pttToggle('me');
  await clk.runTo(2200);
  const texts = rowTexts(A);
  ok(texts.some((t) => t.indexOf('定金') >= 0), '高分中文应留下：' + JSON.stringify(texts));
  ok(!texts.some((t) => /ship the first batch/i.test(t)), '低分英文不得进账本：' + JSON.stringify(texts));
  try { await A.leave(); } catch (_) {}
});

test('假桥 · 规则 4 回归：可懂匹配文字系不被 emit 闸吞掉', async () => {
  const { A, captured, clk } = await openConv('me');
  captured.onEvent('final', { locale: 'zh-CN', text: ZH, conf: 0.91, t0: 1000, t1: 4200 });
  await clk.runTo(700);
  A.pttToggle('me');
  await clk.runTo(2200);
  ok(joined(A).indexOf('定金') >= 0, '可懂中文必须进账本：' + joined(A));
  ok(captured.rawFinals.some((f) => f.text.indexOf('定金') >= 0), '可懂中文必须出现在 raw');
  try { await A.leave(); } catch (_) {}
});

test('字幕路径不传 conv-stretch-gate（源码）', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/app/listen-model.js'), 'utf8');
  ok(/emitPolicy:\s*\(mode === 'conv'\)\s*\?\s*'conv-stretch-gate'\s*:\s*undefined/.test(src), '非 conv 应为 undefined');
});

// ── BEL-337 账本残留：attrib 换门补收（r7 S1/S3/S4 形；不改官方包文件）────────
test('attribCatchupDecide：字幕不启；串台形/错路文字系 drop；offer→hold；flush 可 script-unique', () => {
  eq(typeof C.makeLidHold, 'undefined', '不得恢复 makeLidHold');
  ok(typeof C.attribCatchupDecide === 'function', '应导出 attribCatchupDecide');
  ok(C.ATTRIB_CATCHUP_MS >= 1000 && C.ATTRIB_CATCHUP_MS <= 1500, '补收窗应在 1–1.5s');
  const common = { mode: 'conv', candidates: ['zh', 'en'], registry: null };
  eq(C.attribCatchupDecide(Object.assign({}, common, {
    phase: 'offer', mode: 'subtitle', base: 'en', locale: 'en-US', lid: 'zh',
    text: 'The children are playing in the', script: 'Latin', wantScript: 'Latin', shapeGarbage: false,
  })).action, 'drop', '字幕默认不启补收');
  eq(C.attribCatchupDecide(Object.assign({}, common, {
    phase: 'offer', base: 'en', locale: 'en-US', lid: 'zh',
    text: EN_GARBLED, script: 'Latin', wantScript: 'Latin', shapeGarbage: C.crosstalkShape(EN_GARBLED),
  })).action, 'drop', '串台形不得补收');
  eq(C.attribCatchupDecide(Object.assign({}, common, {
    phase: 'offer', base: 'zh', locale: 'zh-CN', lid: 'en',
    text: 'hello world friends', script: 'Latin', wantScript: 'Han', shapeGarbage: false,
  })).action, 'drop', '错路拉丁不得补收');
  const hold = C.attribCatchupDecide(Object.assign({}, common, {
    phase: 'offer', base: 'en', locale: 'en-US', lid: 'zh',
    text: ',... The children are playing in the', script: 'Latin', wantScript: 'Latin', shapeGarbage: false,
  }));
  eq(hold.action, 'hold');
  const flushEn = C.attribCatchupDecide(Object.assign({}, common, {
    phase: 'flush', base: 'en', locale: 'en-US', lid: 'zh',
    text: ',... The children are playing in the', script: 'Latin', wantScript: 'Latin', shapeGarbage: false,
  }));
  eq(flushEn.action, 'admit');
  eq(flushEn.why, 'script-unique');
  const flushLid = C.attribCatchupDecide(Object.assign({}, common, {
    phase: 'flush', base: 'zh', locale: 'zh-CN', lid: 'zh',
    text: '我把外套挂在椅', script: 'Han', wantScript: 'Han', shapeGarbage: false,
  }));
  eq(flushLid.action, 'admit');
  eq(flushLid.why, 'lid-caught');
});

test('生产路径 · S1/S3 形：显式 lid=上一门(zh) 时 en 主体被 attrib，短窗补收后账本不得仅尾词', async () => {
  // 夹具显式构造「上一门 lid」（按住中文 ⇒ pttForce=zh），不依赖真麦碰巧。
  const { A, captured, clk } = await openConv('me');
  eq(A._debug().lid, 'zh', '夹具必须钉住上一门 lid=zh：' + JSON.stringify(A._debug()));
  captured.onEvent('final', { locale: 'zh-CN', text: '柜台上放着一本杂志', conf: 0.9, t0: 1440, t1: 4396 });
  await clk.runTo(0);
  // en 主体在 lid=zh 下到达（与 r7 S1 数值同形）
  captured.onEvent('final', {
    locale: 'en-US', text: ',... The children are playing in the', conf: 0.785, t0: 4516, t1: 8116,
  });
  await clk.runTo(0);
  ok(!rowTexts(A).some((t) => /children|playing/i.test(t)), '补收窗未到前主体不应已因误放行进账本');
  // 短窗到期 ⇒ script-unique 窄放行
  await clk.runTo(C.ATTRIB_CATCHUP_MS);
  await clk.runTo(0);
  // 尾词在仍可能为 zh 归属时到达；同样走补收或随后放行
  captured.onEvent('final', { locale: 'en-US', text: ' yard.', conf: 0.967, t0: 8116, t1: 9197 });
  await clk.runTo(C.ATTRIB_CATCHUP_MS);
  A.pttToggle('me');
  await clk.runTo(2200);
  const texts = rowTexts(A);
  const enBlob = texts.filter((t) => /[A-Za-z]/.test(t)).join(' | ');
  ok(/children|playing/i.test(enBlob), '英文账本须含主体，不得仅尾词：' + JSON.stringify(texts));
  ok(!/^yard\.?$/i.test(enBlob.trim()) && !texts.every((t) => !/[A-Za-z]/.test(t) || /^[\s,.…]*yard\.?$/i.test(t)),
    '不得只留下 yard.：' + JSON.stringify(texts));
  const intake = ((A._debug().seg || {}).diag || {}).intake || {};
  ok((intake['attrib-catchup'] || 0) >= 1 || /children|playing/i.test(enBlob),
    '应有 attrib-catchup 诊断或主体已入账：' + JSON.stringify(intake));
  try { await A.leave(); } catch (_) {}
});

test('生产路径 · S4 形：显式 lid=en 时三段 zh 被 attrib，短窗补收后须有中文账本行', async () => {
  const { A, captured, clk } = await openConv('other');
  eq(A._debug().lid, 'en', '夹具必须钉住上一门 lid=en');
  captured.onEvent('final', {
    locale: 'en-US', text: 'They planted flowers beside the house.', conf: 0.95, t0: 1140, t1: 3960,
  });
  await clk.runTo(700);
  // 三段中文在 lid=en 下连续到达（r7 S4 数值）
  captured.onEvent('final', { locale: 'zh-CN', text: '我把外套挂在椅', conf: 0.998, t0: 6913, t1: 8533 });
  captured.onEvent('final', { locale: 'zh-CN', text: '背', conf: 0.958, t0: 8533, t1: 8713 });
  captured.onEvent('final', { locale: 'zh-CN', text: '上。', conf: 0.811, t0: 8713, t1: 8995 });
  await clk.runTo(0);
  ok(!rowTexts(A).some((t) => /[\u4e00-\u9fff]/.test(t)), '补收前不应已有中文行：' + JSON.stringify(rowTexts(A)));
  await clk.runTo(C.ATTRIB_CATCHUP_MS);
  A.pttToggle('other');
  await clk.runTo(2200);
  const texts = rowTexts(A);
  ok(texts.some((t) => /外套|椅|背/.test(t)), '补收后须有中文账本行：' + JSON.stringify(texts));
  ok(texts.some((t) => /planted|flowers|house/i.test(t)), '英文全句仍应保留：' + JSON.stringify(texts));
  try { await A.leave(); } catch (_) {}
});

test('生产路径 · 对照：LID 已对齐的碎片仍收全；串台形不得被补收放进账本', async () => {
  const { A, captured, clk } = await openConv('other');
  eq(A._debug().lid, 'en');
  // S2 形：归属已是 en，英文碎片直接过闸
  captured.onEvent('final', { locale: 'en-US', text: ' small bird is sitting on the', conf: 0.999, t0: 1440, t1: 2700 });
  captured.onEvent('final', { locale: 'en-US', text: 'A', conf: 0.995, t0: 1140, t1: 1440 });
  captured.onEvent('final', { locale: 'en-US', text: ' fence.', conf: 0.927, t0: 2700, t1: 3891 });
  await clk.runTo(700);
  // 换到中文侧后再收中文（对齐）
  A.pttToggle('me');
  await clk.runTo(0);
  eq(A._debug().lid, 'zh');
  captured.onEvent('final', { locale: 'zh-CN', text: '请把雨伞靠在门边', conf: 0.99, t0: 4071, t1: 8490 });
  await clk.runTo(700);
  A.pttToggle('me');
  await clk.runTo(2200);
  const texts = rowTexts(A);
  ok(texts.some((t) => /bird|fence|sitting/i.test(t)), '对齐路径英文应收全：' + JSON.stringify(texts));
  ok(texts.some((t) => /雨伞|门边/.test(t)), '对齐路径中文应收全：' + JSON.stringify(texts));
  try { await A.leave(); } catch (_) {}

  // 串台形：按住中文时英文拼音碎片不得经补收进账本
  const b = await openConv('me');
  b.captured.onEvent('final', { locale: 'zh-CN', text: ZH, conf: 0.91, t0: 1000, t1: 4200 });
  await b.clk.runTo(0);
  b.captured.onEvent('final', { locale: 'en-US', text: EN_GARBLED, conf: 0.62, t0: 5000, t1: 8000 });
  await b.clk.runTo(C.ATTRIB_CATCHUP_MS + 100);
  b.A.pttToggle('me');
  await b.clk.runTo(2200);
  const blob = joined(b.A);
  ok(blob.indexOf('定金') >= 0, '中文应在：' + blob);
  ok(blob.indexOf('Rugua') < 0, '串台拼音不得被补收放进账本：' + blob);
  try { await b.A.leave(); } catch (_) {}
});

test('源码：attrib 补收用新名，不得恢复 makeLidHold 符号', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/app/listen-model.js'), 'utf8');
  const core = fs.readFileSync(path.join(__dirname, '..', 'app/listen-core.js'), 'utf8');
  ok(/attribCatchupDecide/.test(src) && /attrib-catchup/.test(src), 'model 应接线补收');
  ok(/attribCatchupDecide/.test(core) && /ATTRIB_CATCHUP_MS/.test(core), 'core 应有纯函数');
  ok(!/makeLidHold|lidHold|LID_HOLD_MAX_MS|LID_CONFIRM_FINAL_MS/.test(src), 'model 不得恢复旧扣住队列');
  ok(!/function makeLidHold/.test(core), 'core 不得恢复 makeLidHold');
});


// ── BEL-337 rescue 残留：r9 S1/S2/S4 形（数值复制自 r9 摘要；不改官方包）────────
test('rescueLead：仅前导空白不得触发；真标点仍可补', () => {
  const partial = 'The students are waiting in the hallway.';
  eq(C.rescueLead(' students are waiting in the', partial), '', '仅空白 ⇒ 不补');
  eq(C.rescueLead('students are waiting in the', partial), '', '无标点 ⇒ 不补');
  eq(C.rescueLead('. and send them to Mr.', 'make 3 copies of this contract and send them to Mr. Zhang'),
    'make 3 copies of this contract', '真句首标点仍可补');
});

test('生产路径 · S1 形：中段空格先到 + The + hallway ⇒ 行文本须含句首 The', async () => {
  const { A, captured, clk } = await openConv('other');
  eq(A._debug().lid, 'en');
  // 模拟 partial，供旧路径对齐；收紧后空白不得触发 lead
  captured.onEvent('partial', {
    locale: 'en-US', text: 'The students are waiting in the hallway.', conf: 0.9, t0: 6196, t1: 8476,
  });
  await clk.runTo(0);
  captured.onEvent('final', { locale: 'en-US', text: ' students are waiting in the', conf: 0.99, t0: 6496, t1: 7696 });
  captured.onEvent('final', { locale: 'en-US', text: 'The', conf: 0.99, t0: 6196, t1: 6496 });
  captured.onEvent('final', { locale: 'en-US', text: ' hallway.', conf: 0.99, t0: 7696, t1: 8476 });
  await clk.runTo(700);
  A.pttToggle('other');
  await clk.runTo(2200);
  const texts = rowTexts(A);
  const enBlob = texts.filter((t) => /[A-Za-z]/.test(t)).join(' | ');
  ok(/\bThe\b/i.test(enBlob) && /students/i.test(enBlob) && /hallway/i.test(enBlob),
    '须含句首 The 与主体：' + JSON.stringify(texts));
  ok(!/^Students\b/.test(enBlob.trim()) || /\bThe\b/.test(enBlob),
    '不得只剩 Students… 缺 The：' + JSON.stringify(texts));
  const intake = ((A._debug().seg || {}).diag || {}).intake || {};
  ok(!(intake['rescue-lead'] > 0), '空白中段不得 rescue-lead：' + JSON.stringify(intake));
  try { await A.leave(); } catch (_) {}
});

test('生产路径 · S2 形：乱序 The/old/clock/wall ⇒ 不得把 old 挪到 wall 前', async () => {
  const { A, captured, clk } = await openConv('other');
  eq(A._debug().lid, 'en');
  captured.onEvent('partial', {
    locale: 'en-US', text: 'The old clock is hanging on the wall.', conf: 0.9, t0: 1200, t1: 3891,
  });
  await clk.runTo(0);
  // 到达序（与 r9）：中段 → The → old → wall
  captured.onEvent('final', { locale: 'en-US', text: ' clock is hanging on the', conf: 0.99, t0: 1800, t1: 3000 });
  captured.onEvent('final', { locale: 'en-US', text: 'The', conf: 0.99, t0: 1200, t1: 1500 });
  captured.onEvent('final', { locale: 'en-US', text: ' old', conf: 0.99, t0: 1500, t1: 1800 });
  captured.onEvent('final', { locale: 'en-US', text: ' wall.', conf: 0.99, t0: 3000, t1: 3891 });
  await clk.runTo(700);
  A.pttToggle('other');
  await clk.runTo(2200);
  const texts = rowTexts(A);
  const enBlob = texts.filter((t) => /[A-Za-z]/.test(t)).join(' ');
  ok(/The\s+old\s+clock/i.test(enBlob) || (/old/.test(enBlob) && /clock/.test(enBlob) && !/old\s+wall/i.test(enBlob)),
    '词序须跟进桥/音频，不得 old wall：' + JSON.stringify(texts));
  ok(!/hanging on the old wall/i.test(enBlob), '不得把 old 挪到 wall 前：' + JSON.stringify(texts));
  try { await A.leave(); } catch (_) {}
});

test('生产路径 · S4 形：乱序 feed ⇒ 不得收成 farmer\'s field 残片', async () => {
  const { A, captured, clk } = await openConv('other');
  eq(A._debug().lid, 'en');
  captured.onEvent('partial', {
    locale: 'en-US', text: 'The farmer is walking across the field.', conf: 0.9, t0: 1200, t1: 3960,
  });
  await clk.runTo(0);
  captured.onEvent('final', { locale: 'en-US', text: ' is walking across the', conf: 0.99, t0: 2040, t1: 3000 });
  captured.onEvent('final', { locale: 'en-US', text: 'The', conf: 0.99, t0: 1200, t1: 1500 });
  captured.onEvent('final', { locale: 'en-US', text: ' farmer', conf: 0.99, t0: 1500, t1: 2040 });
  captured.onEvent('final', { locale: 'en-US', text: ' field.', conf: 0.99, t0: 3000, t1: 3960 });
  await clk.runTo(700);
  A.pttToggle('other');
  await clk.runTo(2200);
  const texts = rowTexts(A);
  const enBlob = texts.filter((t) => /[A-Za-z]/.test(t)).join(' ');
  ok(/The\s+farmer/i.test(enBlob) && /walking/i.test(enBlob) && /field/i.test(enBlob),
    '须含 The farmer 与主体：' + JSON.stringify(texts));
  ok(!/farmer'?s field/i.test(enBlob) || /The\s+farmer\s+is walking/i.test(enBlob),
    '不得收成 farmer\'s field 残片：' + JSON.stringify(texts));
  try { await A.leave(); } catch (_) {}
});

test('生产路径 · S3 对照形：单条含 She 主体经补收进账本；不走空白 rescue 误链', async () => {
  const { A, captured, clk } = await openConv('me');
  eq(A._debug().lid, 'zh');
  captured.onEvent('final', { locale: 'zh-CN', text: '柜台上放着一本杂志', conf: 0.9, t0: 1440, t1: 4396 });
  await clk.runTo(0);
  // 真标点开头、主体已在 formal 内（r9 S3 形）——不得依赖空白 rescueLead
  captured.onEvent('final', {
    locale: 'en-US', text: ',... She found a letter under the', conf: 0.9, t0: 4885, t1: 8200,
  });
  await clk.runTo(0);
  ok(!rowTexts(A).some((t) => /She\s+found/i.test(t)), '补收窗未到前主体不应已进账本');
  await clk.runTo(C.ATTRIB_CATCHUP_MS);
  await clk.runTo(0);
  captured.onEvent('final', { locale: 'en-US', text: ' pillow.', conf: 0.95, t0: 8200, t1: 8845 });
  await clk.runTo(C.ATTRIB_CATCHUP_MS);
  A.pttToggle('me');
  await clk.runTo(2200);
  const texts = rowTexts(A);
  const enBlob = texts.filter((t) => /[A-Za-z]/.test(t)).join(' | ');
  ok(/She\s+found/i.test(enBlob) && /letter/i.test(enBlob),
    'S3 形主体须经补收进账本：' + JSON.stringify(texts));
  const intake = ((A._debug().seg || {}).diag || {}).intake || {};
  ok((intake['attrib-catchup'] || 0) >= 1, 'attrib-catchup 路径须保留：' + JSON.stringify(intake));
  ok(!(intake['rescue-lead'] > 0), 'S3 形不得误走空白 rescue-lead：' + JSON.stringify(intake));
  try { await A.leave(); } catch (_) {}
});


// ── BEL-337 r10 后：S4 账本分段（shape 误伤 + waited 加速）────────────────
function r10Clock() {
  let t = 0; const timers = new Map(); let seq = 1;
  return {
    now: () => t,
    setT: (fn, ms) => { const id = seq++; timers.set(id, { fn, at: t + (ms || 0) }); return id; },
    clearT: (id) => { timers.delete(id); },
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        let n = null;
        for (const [id, x] of timers) if (x.at <= end && (!n || x.at < n.x.at)) n = { id, x };
        if (!n) break;
        timers.delete(n.id);
        t = Math.max(t, n.x.at);
        n.x.fn();
        await Promise.resolve(); await Promise.resolve();
      }
      t = end; await Promise.resolve();
    },
  };
}
const r10Settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const r10Buf = (p) => {
  const u = String((p && p.user) || '');
  if (u.indexOf('BUF:\n') >= 0) return u.split('BUF:\n')[1].split('\nFORCE:')[0].trim();
  return String((p && p.buffer) || '');
};

test('crosstalkShape：landscape 等可读单词语不得误伤；标题体拼音串仍 shape', () => {
  ok(!C.crosstalkShape('landscape'), 'landscape 不得 shape');
  ok(!C.crosstalkShape(' landscape'), '前导空白的 landscape 不得 shape');
  ok(!C.crosstalkShape(' taxi.'), 'taxi. 对照仍非 shape');
  ok(C.crosstalkShape(EN_GARBLED), 'Rugua, Ting, Xing, Cho 仍 shape');
  ok(C.crosstalkShape(EN_NOISE), '填充噪声仍 shape');
  ok(C.crosstalkShape('bcdfghjkl'), '无元音辅音串仍 shape');
});

test('路由器 · r10 S4 形：三片 en final 收成单行且含 outside.', async () => {
  const clk = r10Clock();
  const emitted = [];
  const r = C.makeSegmentRouter({
    call: async (p, opts) => {
      const buf = (opts && opts.buffer) != null ? String(opts.buffer) : r10Buf(p);
      return JSON.stringify({ segments: [{ source: buf, translation: 'T' }], remainder: '' });
    },
    emit: (rows) => { for (const row of rows) emitted.push(row.source); },
    fallback: (text) => emitted.push(text),
    ctx: () => ({ userTmpl: 'BUF:\n{buffer}\nFORCE:{force}' }),
    now: clk.now, setTimeout: clk.setT, clearTimeout: clk.clearT, idleMs: 1500,
  });
  const arb = C.makeDualFinalArbiter({
    now: clk.now, setTimeout: clk.setT, clearTimeout: clk.clearT, holdMs: 600,
    onCommit: (it) => r.feed(it.locale, it.text, C.asrOptsFromFinal(it, { waited: !!it.waited })),
  });
  arb.offer({ locale: 'en-US', text: 'The artist is painting a', conf: 0.999, t0: 1200, t1: 2580 });
  await clk.advance(50); await r10Settle();
  arb.offer({ locale: 'en-US', text: ' landscape', conf: 0.977, t0: 2580, t1: 3180 });
  await clk.advance(50); await r10Settle();
  arb.offer({ locale: 'en-US', text: ' outside.', conf: 0.948, t0: 3180, t1: 3960 });
  await clk.advance(1600); await r10Settle();
  eq(emitted.length, 1, '不得拆成两条同路行：' + JSON.stringify(emitted));
  ok(/landscape/i.test(emitted[0]) && /outside/i.test(emitted[0]),
    '单行须含 landscape 与 outside.：' + JSON.stringify(emitted));
  ok(!emitted.some((x) => /^outside\.?$/i.test(String(x).trim())),
    '不得单独出行 outside.：' + JSON.stringify(emitted));
});

test('路由器 · S1 对照形：两条 final（含 taxi.）仍单行', async () => {
  const clk = r10Clock();
  const emitted = [];
  const r = C.makeSegmentRouter({
    call: async (p, opts) => {
      const buf = (opts && opts.buffer) != null ? String(opts.buffer) : r10Buf(p);
      return JSON.stringify({ segments: [{ source: buf, translation: 'T' }], remainder: '' });
    },
    emit: (rows) => { for (const row of rows) emitted.push(row.source); },
    fallback: (text) => emitted.push(text),
    ctx: () => ({ userTmpl: 'BUF:\n{buffer}\nFORCE:{force}' }),
    now: clk.now, setTimeout: clk.setT, clearTimeout: clk.clearT, idleMs: 1500,
  });
  const arb = C.makeDualFinalArbiter({
    now: clk.now, setTimeout: clk.setT, clearTimeout: clk.clearT, holdMs: 600,
    onCommit: (it) => r.feed(it.locale, it.text, C.asrOptsFromFinal(it, { waited: !!it.waited })),
  });
  arb.offer({ locale: 'en-US', text: ',... The driver is waiting beside the', conf: 0.9, t0: 4885, t1: 8305 });
  await clk.advance(200); await r10Settle();
  arb.offer({ locale: 'en-US', text: ' taxi.', conf: 0.95, t0: 8305, t1: 9585 });
  await clk.advance(1600); await r10Settle();
  eq(emitted.length, 1, 'S1 对照须单行：' + JSON.stringify(emitted));
  ok(/taxi/i.test(emitted[0]) && /driver/i.test(emitted[0]), '须含 taxi 与主体：' + JSON.stringify(emitted));
});

test('shape-hold 600ms 到期无对手：不得无条件 waited 加速冲刷同句续接', async () => {
  const clk = r10Clock();
  const emitted = [];
  const xtalk = [];
  const r = C.makeSegmentRouter({
    call: async (p, opts) => {
      const buf = (opts && opts.buffer) != null ? String(opts.buffer) : r10Buf(p);
      return JSON.stringify({ segments: [{ source: buf, translation: 'T' }], remainder: '' });
    },
    emit: (rows) => { for (const row of rows) emitted.push(row.source); },
    fallback: (text) => emitted.push(text),
    ctx: () => ({ userTmpl: 'BUF:\n{buffer}\nFORCE:{force}' }),
    now: clk.now, setTimeout: clk.setT, clearTimeout: clk.clearT, idleMs: 1500,
  });
  const arb = C.makeDualFinalArbiter({
    now: clk.now, setTimeout: clk.setT, clearTimeout: clk.clearT, holdMs: 600,
    onCommit: (it) => r.feed(it.locale, it.text, C.asrOptsFromFinal(it, { waited: !!it.waited })),
    onDiag: (k, text, why) => xtalk.push({ k, text, why }),
  });
  arb.offer({ locale: 'en-US', text: 'Please make three', conf: 0.99, t0: 1000, t1: 2000 });
  await clk.advance(20); await r10Settle();
  ok(C.crosstalkShape('bcdfghjkl'), '夹具词须仍 shape');
  arb.offer({ locale: 'en-US', text: 'bcdfghjkl', conf: 0.5, t0: 2000, t1: 2600 });
  await clk.advance(20); await r10Settle();
  ok(xtalk.some((d) => d.k === 'xtalk:hold'), '应走过 shape hold：' + JSON.stringify(xtalk));
  await clk.advance(600); await r10Settle();
  ok(xtalk.some((d) => d.k === 'xtalk:keep' && d.why === 'hold'), 'hold 到期 keep：' + JSON.stringify(xtalk));
  arb.offer({ locale: 'en-US', text: ' copies.', conf: 0.99, t0: 2600, t1: 3200 });
  await clk.advance(1600); await r10Settle();
  eq(emitted.length, 1, 'shape-hold 后不得拆行：' + JSON.stringify(emitted) + ' xtalk=' + JSON.stringify(xtalk));
  ok(/Please make three/i.test(emitted[0]) && /copies/i.test(emitted[0]),
    '须含前后片：' + JSON.stringify(emitted));
});
