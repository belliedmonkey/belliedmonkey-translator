// test/bel361-rt-probe.test.js — BEL-361 (T2-0): 双层按钮 RT 探针 + 16 格矩阵脚本升级门禁。
//
// 守五件事：
//   1. app/test-harness.js 暴露 window.__mtTest.rt（install/start/measure/summary/reset/spans/percentile），
//      记录 rt_fb_ms（MutationObserver + double rAF）、rt_done_ms（donePred + rAF）、longTasks / maxFrameGapMs，
//      且仍零网络标识符、非 testHarness 构建零泄漏；
//   2. app/native/test-bridge.swift 在 #if DEBUG ... #endif 内定义线程安全环形缓冲 MTPerfSpans（512 条，
//      name / durMs / isMainThread / ts / meta）并暴露 GET /perf 与 POST /perf/reset，只绑 127.0.0.1；
//   3. 6 条原生热桥里的 MTPerfSpans 埋点 100% 裹在 #if DEBUG ... #endif 内（Release 零符号）；
//   4. scripts/verify-app-rt.js、scripts/test-ios-sim.js 及矩阵脚本存在、语法通过且带 flavor/视口/RT 参数；
//   5. docs/verification-spec.md §0.6 同步登记新端点与脚本。

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');
const { describe, test, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// 剥掉所有 #if DEBUG ... #endif 分支，模拟 Release 编译预处理结果。
// 同时验证 #if/#endif 配对，以及每一处 MTPerfSpans（非注释）都处于 DEBUG 条件内。
function inspectSwiftDebugGuards(src, relPath) {
  const lines = src.split(/\r?\n/);
  const stack = []; // entries: { isDebug: boolean, inElse: boolean }
  let inBlockComment = false;
  let totalPerfRefs = 0;
  const unguardedLines = [];
  const releaseLines = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];

    // 粗略剥除行注释与块注释，只检真实代码中的编译条件与 MTPerfSpans
    let code = raw;
    if (inBlockComment) {
      const endIdx = code.indexOf('*/');
      if (endIdx < 0) continue;
      code = code.slice(endIdx + 2);
      inBlockComment = false;
    }
    for (;;) {
      const s = code.indexOf('/*');
      if (s < 0) break;
      const e = code.indexOf('*/', s + 2);
      if (e < 0) {
        code = code.slice(0, s);
        inBlockComment = true;
        break;
      }
      code = code.slice(0, s) + ' ' + code.slice(e + 2);
    }
    const lineComment = code.indexOf('//');
    if (lineComment >= 0) code = code.slice(0, lineComment);

    const dirMatch = code.match(/(?:^|\{)\s*#(if|elseif|else|endif)\b(.*)$/);
    if (dirMatch) {
      const kw = dirMatch[1];
      const cond = dirMatch[2].trim();
      if (kw === 'if') {
        const isDebug = /\bDEBUG\b/.test(cond) && !/^!\s*DEBUG\b/.test(cond);
        stack.push({ isDebug, inElse: false });
      } else if (kw === 'elseif') {
        if (!stack.length) throw new Error(`${relPath}:${i + 1} 多余 #elseif`);
        const isDebug = /\bDEBUG\b/.test(cond) && !/^!\s*DEBUG\b/.test(cond);
        stack[stack.length - 1] = { isDebug, inElse: false };
      } else if (kw === 'else') {
        if (!stack.length) throw new Error(`${relPath}:${i + 1} 多余 #else`);
        stack[stack.length - 1] = { isDebug: false, inElse: true };
      } else if (kw === 'endif') {
        if (!stack.length) throw new Error(`${relPath}:${i + 1} 多余 #endif`);
        stack.pop();
      }
      continue;
    }

    const inDebug = stack.some((frame) => frame.isDebug && !frame.inElse);
    if (!inDebug) releaseLines.push(code);

    if (/\bMTPerfSpans\b/.test(code)) {
      totalPerfRefs++;
      if (!inDebug) unguardedLines.push(i + 1);
    }
  }

  return {
    balanced: stack.length === 0,
    totalPerfRefs,
    unguardedLines,
    releaseCode: releaseLines.join('\n'),
  };
}

function createHarnessVm(opts) {
  const o = opts || {};
  let nowMs = 1000;
  let rafId = 0;
  const rafQueue = [];
  const moInstances = [];
  const poCallbacks = [];

  const appEl = { id: 'app', hidden: false };
  const reviewEl = { id: 'review-view', hidden: true };

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.targets = [];
      this.disconnected = false;
      moInstances.push(this);
    }
    observe(target) {
      this.targets.push(target);
      this.disconnected = false;
    }
    disconnect() {
      this.disconnected = true;
    }
  }

  class FakePerformanceObserver {
    constructor(cb) {
      this.cb = cb;
      this.disconnected = false;
    }
    observe(cfg) {
      if (o.poThrow) throw new Error('longtask unsupported');
      this.cfg = cfg;
      poCallbacks.push(this);
    }
    disconnect() {
      this.disconnected = true;
    }
  }

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    performance: { now: () => nowMs },
    requestAnimationFrame: (cb) => {
      const id = ++rafId;
      rafQueue.push({ id, cb });
      return id;
    },
    cancelAnimationFrame: (id) => {
      const idx = rafQueue.findIndex((x) => x.id === id);
      if (idx >= 0) rafQueue.splice(idx, 1);
    },
    MutationObserver: FakeMutationObserver,
    document: {
      getElementById: (id) => (id === 'app' ? appEl : id === 'review-view' ? reviewEl : null),
      querySelectorAll: () => [],
      body: { id: 'body' },
      documentElement: { id: 'html' },
    },
    location: { hash: '' },
    getComputedStyle: () => ({ display: 'block' }),
    MouseEvent: function MouseEvent(t, init) { this.type = t; this.init = init; },
  };
  if (!o.noPerformanceObserver) {
    sandbox.PerformanceObserver = FakePerformanceObserver;
  }
  sandbox.window = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(read('app/test-harness.js'), ctx, { filename: 'app/test-harness.js' });

  return {
    ctx,
    getNow: () => nowMs,
    advance: (ms) => { nowMs += ms; },
    triggerMutation: (target = appEl) => {
      for (const mo of moInstances) {
        if (!mo.disconnected && mo.targets.includes(target)) {
          mo.cb([{ type: 'attributes', target }]);
        }
      }
    },
    emitLongTask: (startTime, duration) => {
      for (const po of poCallbacks) {
        if (!po.disconnected) {
          po.cb({ getEntries: () => [{ entryType: 'longtask', name: 'self', startTime, duration }] });
        }
      }
    },
    flushRaf: (stepMs = 16) => {
      nowMs += stepMs;
      const batch = rafQueue.splice(0, rafQueue.length);
      for (const item of batch) item.cb(nowMs);
      return batch.length;
    },
  };
}

describe('BEL-361 (T2-0): JS RT 探针 (window.__mtTest.rt)', () => {
  test('★ test-harness.js 仍零网络标识符且暴露 window.__mtTest.rt', () => {
    const js = read('app/test-harness.js');
    ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon/.test(js),
      'app/test-harness.js 出现网络标识符（连注释也不允许）');
    const env = createHarnessVm();
    const rt = env.ctx.window.__mtTest && env.ctx.window.__mtTest.rt;
    ok(rt && typeof rt === 'object', 'window.__mtTest.rt 缺失');
    for (const fn of ['install', 'start', 'measure', 'summary', 'reset', 'spans', 'percentile']) {
      eq(typeof rt[fn], 'function', `window.__mtTest.rt.${fn} 缺失`);
    }
  });

  test('★ rt.measure 记录 rt_fb_ms (MutationObserver + double rAF)、rt_done_ms (donePred + rAF)、longTasks 与 maxFrameGapMs', async () => {
    const env = createHarnessVm();
    const rt = env.ctx.window.__mtTest.rt;
    ok(rt.install() === true, 'install() 应返回 true');

    let ready = false;
    const p = rt.measure('open-settings', () => {
      env.advance(4); // sync work 4ms
      env.triggerMutation();
      env.emitLongTask(1002, 68);
    }, () => ready, { timeoutMs: 2000 });

    // Frame 1: 16ms later (rAF #1 for fb)
    await Promise.resolve();
    env.flushRaf(16);
    // Frame 2: jank gap of 62ms (rAF #2 for fb → rt_fb_ms settles here, maxFrameGapMs >= 62)
    await Promise.resolve();
    env.flushRaf(62);
    // Async done completes after 10ms, then rAF paints done
    env.advance(10);
    ready = true;
    env.triggerMutation();
    await Promise.resolve();
    env.flushRaf(16);
    await Promise.resolve();
    env.flushRaf(16);

    const rec = await p;
    eq(rec.label, 'open-settings');
    eq(rec.timedOut, false);
    ok(typeof rec.rt_fb_ms === 'number' && rec.rt_fb_ms >= 80 && rec.rt_fb_ms <= 85,
      `rt_fb_ms 应反映 MutationObserver + double rAF (~82ms)，实际 ${rec.rt_fb_ms}`);
    ok(typeof rec.rt_done_ms === 'number' && rec.rt_done_ms >= rec.rt_fb_ms,
      `rt_done_ms (${rec.rt_done_ms}) 应 >= rt_fb_ms (${rec.rt_fb_ms})`);
    ok(rec.maxFrameGapMs >= 62, `maxFrameGapMs 应捕捉到 62ms 卡帧，实际 ${rec.maxFrameGapMs}`);
    ok(rec.jankFrames >= 1, `jankFrames (>50ms) 应 >= 1，实际 ${rec.jankFrames}`);
    eq(rec.longTaskCount, 1, '应归因 1 条 longtask');
    eq(rec.longTaskMaxMs, 68, 'longTaskMaxMs 应为 68');

    const sum = rt.summary();
    eq(sum.total, 1);
    ok(sum.byLabel && sum.byLabel['open-settings'], 'summary().byLabel 应按 label 聚合');
    const row = sum.byLabel['open-settings'];
    eq(row.n, 1);
    eq(row.rt_fb_ms.p50, rec.rt_fb_ms);
    eq(row.rt_done_ms.p90, rec.rt_done_ms);
    eq(row.rt_done_ms.p99, rec.rt_done_ms);
    eq(row.rt_done_ms.max, rec.rt_done_ms);

    rt.reset();
    eq(rt.spans().length, 0, 'reset() 后 spans() 应清空');
    eq(rt.summary().total, 0, 'reset() 后 summary().total 应为 0');
  });

  test('★ PerformanceObserver 不可用或抛异常时优雅降级（不阻塞 measure）', async () => {
    for (const opt of [{ noPerformanceObserver: true }, { poThrow: true }]) {
      const env = createHarnessVm(opt);
      const rt = env.ctx.window.__mtTest.rt;
      ok(rt.install() === true, '降级场景 install() 不得抛错');
      let done = false;
      const p = rt.measure('fallback-btn', () => {
        done = true;
        env.triggerMutation();
      }, () => done, { timeoutMs: 1000 });
      await Promise.resolve();
      env.flushRaf(16);
      await Promise.resolve();
      env.flushRaf(16);
      await Promise.resolve();
      env.flushRaf(16);
      const rec = await p;
      eq(rec.timedOut, false);
      ok(typeof rec.rt_fb_ms === 'number' && rec.rt_fb_ms > 0);
      ok(typeof rec.rt_done_ms === 'number' && rec.rt_done_ms >= rec.rt_fb_ms);
      eq(rec.longTaskCount, 0);
    }
  });

  test('★ 非 testHarness 构建不含 __mtTest；testHarness 构建含 __mtTest.rt', () => {
    const { buildAppBundle } = require('../build/app-bundle.js');
    const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mt-bel361-bundle-'));
    const plain = mk();
    const withH = mk();
    try {
      buildAppBundle(plain, () => {}, {});
      const plainJs = fs.readFileSync(path.join(plain, 'Script.js'), 'utf8');
      ok(!plainJs.includes('__mtTest'), '出货构建不得包含 __mtTest');

      buildAppBundle(withH, () => {}, { testHarness: true });
      const withJs = fs.readFileSync(path.join(withH, 'Script.js'), 'utf8');
      ok(withJs.includes('window.__mtTest'), 'testHarness 构建必须包含 window.__mtTest');
      ok(/\brt:\s*\{/.test(withJs), 'testHarness 构建必须包含 rt 探针');
    } finally {
      fs.rmSync(plain, { recursive: true, force: true });
      fs.rmSync(withH, { recursive: true, force: true });
    }
  });
});

describe('BEL-361 (T2-0): Swift #if DEBUG MTPerfSpans 与 6 条原生热桥埋点', () => {
  test('★ test-bridge.swift 在 #if DEBUG ... #endif 内定义 MTPerfSpans 并提供 /perf 与 /perf/reset', () => {
    const swift = read('app/native/test-bridge.swift').trim();
    ok(swift.startsWith('#if DEBUG'), '必须以 #if DEBUG 开头');
    ok(swift.endsWith('#endif'), '必须以 #endif 结尾');
    const guard = inspectSwiftDebugGuards(swift, 'app/native/test-bridge.swift');
    ok(guard.balanced, '#if/#endif 不配对');
    ok(!/\bMTPerfSpans\b|\bMTTestBridge\b/.test(guard.releaseCode), 'Release 预处理后不得残留 MTPerfSpans / MTTestBridge');
    ok(/requiredLocalEndpoint/.test(swift) && /\.loopback/.test(swift), '必须只绑 127.0.0.1 loopback');

    ok(/final class MTPerfSpans/.test(swift), '缺少 final class MTPerfSpans');
    ok(/NSLock/.test(swift), 'MTPerfSpans 必须用 NSLock 保证线程安全');
    ok(/CACurrentMediaTime/.test(swift), 'MTPerfSpans 必须使用 CACurrentMediaTime()');
    ok(/Thread\.isMainThread/.test(swift), 'MTPerfSpans 必须记录 isMainThread');
    ok(/512/.test(swift), 'MTPerfSpans 环形缓冲容量应为 512');
    for (const field of ['"name"', '"durMs"', '"isMainThread"', '"ts"', '"meta"']) {
      ok(swift.includes(field), `MTPerfSpans JSON 缺少字段 ${field}`);
    }
    ok(swift.includes('"/perf"') && swift.includes('"/perf/reset"'), 'MTTestBridge 必须注册 /perf 与 /perf/reset 端点');
    ok(/snapshotJSON\s*\(/.test(swift) && /reset\s*\(/.test(swift), 'MTPerfSpans 必须提供 snapshotJSON() 与 reset()');
  });

  const HOT_BRIDGES = [
    'app/native/speech-bridge.swift',
    'app/native/audio-bridge.swift',
    'app/native/http-bridge.swift',
    'app/native/secure-store-bridge.swift',
    'app/native/vault-bridge.swift',
    'app/native/quick-panel.swift',
  ];

  for (const rel of HOT_BRIDGES) {
    test(`★ ${rel} 的 MTPerfSpans 埋点 100% 在 #if DEBUG 内（Release 零符号）`, () => {
      const swift = read(rel);
      const guard = inspectSwiftDebugGuards(swift, rel);
      ok(guard.balanced, `${rel}: #if/#endif 不配对`);
      ok(guard.totalPerfRefs >= 1, `${rel}: 尚未接入 MTPerfSpans 埋点`);
      eq(guard.unguardedLines.length, 0,
        `${rel}: 以下行号上的 MTPerfSpans 不在 #if DEBUG 内：${guard.unguardedLines.join(', ')}`);
      ok(!/\bMTPerfSpans\b/.test(guard.releaseCode), `${rel}: Release 代码中残留 MTPerfSpans`);
    });
  }
});

describe('BEL-361 (T2-0): 16 格矩阵脚本存在、语法正确且文档同步', () => {
  const SCRIPTS = [
    'scripts/verify-app-rt.js',
    'scripts/test-ios-sim.js',
    'scripts/test-mac.js',
    'scripts/verify-listen.js',
    'scripts/verify-docs.js',
    'scripts/verify-quick.js',
  ];

  for (const rel of SCRIPTS) {
    test(`★ ${rel} 存在且通过 node --check`, () => {
      const abs = path.join(ROOT, rel);
      ok(fs.existsSync(abs), `${rel} 不存在`);
      execFileSync(process.execPath, ['--check', abs], { stdio: 'pipe' });
    });
  }

  test('★ test-mac.js / test-ios-sim.js / verify-* 暴露 flavor / 视口 / RT 参数', () => {
    const mac = read('scripts/test-mac.js');
    for (const flag of ['--flavor', '--wide', '--narrow', '--rt', '/perf']) {
      ok(mac.includes(flag), `scripts/test-mac.js 缺少 ${flag}`);
    }
    const sim = read('scripts/test-ios-sim.js');
    for (const flag of ['--flavor', '--device', '--rt', '--skip-build', '--probe', '/perf', '/perf/reset', '8790']) {
      ok(sim.includes(flag), `scripts/test-ios-sim.js 缺少 ${flag}`);
    }
    for (const rel of ['scripts/verify-listen.js', 'scripts/verify-docs.js', 'scripts/verify-quick.js']) {
      const s = read(rel);
      ok(s.includes('--flavor'), `${rel} 缺少 --flavor 支持`);
      ok(s.includes('--narrow') && s.includes('--wide'), `${rel} 缺少 --narrow/--wide 视口支持`);
    }
  });

  test('★ docs/verification-spec.md §0.6 同步登记 RT 探针端点与脚本', () => {
    const doc = read('docs/verification-spec.md');
    const sec = doc.slice(doc.indexOf('### 0.6 分层验证矩阵'), doc.indexOf('## 1. Current surface matrix'));
    ok(sec.length > 200, '找不到 §0.6');
    for (const needle of ['/perf', '/perf/reset', 'window.__mtTest.rt', 'scripts/verify-app-rt.js', 'scripts/test-ios-sim.js']) {
      ok(sec.includes(needle), `§0.6 未同步登记 ${needle}`);
    }
  });
});
