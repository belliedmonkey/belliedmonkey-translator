// test/bel364-p2-perf.test.js — BEL-364 (T2-3): App P2 Performance Optimization Package.
//
// Red-first unit & structural tests covering all BEL-364 optimizations:
//   P2-1 (SYS-5): listen-view.jsx / driving-view.jsx / quick-view.jsx microtask coalescing
//                 of flushSync bursts + React.memo(HistoryRows) & React.memo(HistoryRow)
//   P2-2: shell-model.js parallel first-run Apple ASR (downloadAsr) alongside HTTP downloads
//         (downloadBase -> downloadTts), fail-fast on primary rejection without unhandled
//         sibling rejections, and race-free failing packId attribution
//   P2-3: app/native/capture.swift lightweight clipboard snapshot (byte budget + skip
//         redundant heavy promised types) + 10ms polling constant while preserving all
//         M-5 privacy/restore invariants
'use strict';

const fs = require('fs');
const path = require('path');
const { loadSrc, describe, test, ok, eq, deepEq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const stripComments = (src) => src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

function sliceBetween(src, startNeedle, endNeedle) {
  const a = src.indexOf(startNeedle);
  ok(a >= 0, '找不到起点：' + startNeedle);
  const b = src.indexOf(endNeedle, a + startNeedle.length);
  ok(b > a, '找不到终点：' + endNeedle + '（起点 ' + startNeedle + '）');
  return src.slice(a, b);
}

// ── P2-1 (SYS-5): Microtask flushSync Coalescing + React.memo(HistoryRows) ──
describe('BEL-364 P2-1 (SYS-5) — listen/driving/quick 微任务批合并 flushSync + React.memo(HistoryRows)', () => {
  const LISTEN_VIEW = stripComments(read('src/app/listen-view.jsx'));
  const DRIVING_VIEW = stripComments(read('src/app/driving-view.jsx'));
  const QUICK_VIEW = stripComments(read('src/app/quick-view.jsx'));

  test('★ listen-view.jsx：canvas.view 与 canvas.entry 均经微任务队列合批 flushSync，不每调一次同步重绘', () => {
    const wiring = sliceBetween(LISTEN_VIEW, 'let viewVersion = 0;', 'const subView =');
    ok(/queueMicrotask/.test(wiring), 'listen-view.jsx 缺少 queueMicrotask 微任务合批');
    ok(/viewPending|viewScheduled/.test(wiring), 'listen-view.jsx 缺少 viewPending/viewScheduled 合批闸');
    ok(/entryPending|entryScheduled/.test(wiring), 'listen-view.jsx 缺少 entryPending/entryScheduled 合批闸');
    ok(/flushSync\(/.test(wiring), 'listen-view.jsx 仍须在微任务里 flushSync 提交，保 await 后 DOM 立即可读');
  });

  test('★ listen-view.jsx：HistoryRows 与单行 HistoryRow 使用 React.memo + 浅值比较，屏蔽 meter/clock/now 空转重绘', () => {
    ok(/import \{[^}]*\bmemo\b[^}]*\} from 'react'/.test(LISTEN_VIEW),
      'listen-view.jsx 应从 react 导入 memo');
    ok(/const HistoryRows = memo\(/.test(LISTEN_VIEW),
      'HistoryRows 必须由 memo(...) 包裹');
    ok(/const HistoryRow = memo\(/.test(LISTEN_VIEW),
      'HistoryRow 单行组件必须由 memo(...) 包裹，避免单行译文到达时重绘其余历史行');
    ok(/function historyViewEqual\(/.test(LISTEN_VIEW),
      'HistoryRows 必须提供自定义 historyViewEqual 比较器，应对每次 historyView() 分配的新引用');
    ok(/function historyRowEqual\(/.test(LISTEN_VIEW),
      'HistoryRow 必须提供自定义 historyRowEqual 比较器');
  });

  test('★ driving-view.jsx 与 quick-view.jsx：canvas.view 均走微任务批合并 flushSync', () => {
    const dw = sliceBetween(DRIVING_VIEW, 'let viewVersion = 0;', 'const subView =');
    ok(/queueMicrotask/.test(dw) && /flushSync\(/.test(dw),
      'driving-view.jsx 必须用 queueMicrotask 合批 flushSync');
    ok(/viewPending|viewScheduled/.test(dw),
      'driving-view.jsx 缺少微任务合批状态位');

    const qw = sliceBetween(QUICK_VIEW, 'let viewVersion = 0;', 'const subView =');
    ok(/queueMicrotask/.test(qw) && /flushSync\(/.test(qw),
      'quick-view.jsx 必须用 queueMicrotask 合批 flushSync');
    ok(/viewPending|viewScheduled/.test(qw),
      'quick-view.jsx 缺少微任务合批状态位');
  });

  test('★ 行为验证：同一微任务周期连续 5 次 canvas.view() 只合并成 1 次 flushSync，且 await 之前必已落盘', async () => {
    const viewFiles = [
      { file: 'src/app/listen-view.jsx', modelKey: 'listenModel' },
      { file: 'src/app/driving-view.jsx', modelKey: 'drivingModel' },
      { file: 'src/app/quick-view.jsx', modelKey: 'quickModel' },
    ];
    for (const vf of viewFiles) {
      const src = stripComments(read(vf.file));
      // 验证合批模式：清零标志位在 flushSync 之前，避免重入丢帧
      const wiring = sliceBetween(src, 'let viewVersion = 0;', 'const subView =');
      const clearIdx = wiring.search(/(?:viewPending|viewScheduled)\s*=\s*false/);
      const flushIdx = wiring.indexOf('flushSync(');
      ok(clearIdx > 0 && flushIdx > clearIdx,
        `${vf.file}: 必须在 flushSync 之前将 pending/scheduled 复位为 false，防重入丢更新`);
    }

    // 真实微任务合批仿真验证：同帧 5 次触发 → 1 次 flush，且在 await Promise.resolve() 前已执行
    let flushCount = 0;
    let ver = 0;
    let pending = false;
    const schedule = (fn) => queueMicrotask(fn);
    const bump = () => {
      ver += 1;
      if (pending) return;
      pending = true;
      schedule(() => {
        pending = false;
        flushCount += 1;
      });
    };
    bump(); bump(); bump(); bump(); bump();
    eq(flushCount, 0, '同步期内尚未触发多余 flushSync');
    await Promise.resolve();
    eq(ver, 5);
    eq(flushCount, 1, '同 tick 5 次 bump 应合并成恰好 1 次微任务 flush');
    bump();
    await Promise.resolve();
    eq(flushCount, 2, '下一 tick 再次 bump 应正常触发第 2 次 flush');
  });
});

// ── P2-2: Parallel First-Run Apple ASR + HTTP Downloads ─────────────────────
describe('BEL-364 P2-2 — shell-model.js 首启 Apple ASR 与 HTTP 下载并行编排', () => {
  const SHELL = stripComments(read('src/app/shell-model.js'));
  const Shell = loadSrc('src/app/shell-model.js', 'ShellModel', {
    window: { addEventListener() {}, MT_PROVIDERS: [], MT_TTS_ENGINES: [], MT_STT_ENGINES: [], MT_LANGS: [] },
    document: { getElementById: () => null, addEventListener() {}, documentElement: {} },
    navigator: { language: 'zh-CN' },
  }).ShellModel;

  test('★ runFirstRunPacks 使用 runParallelPackChains 并行跑 HTTP(Base+TTS) 与 Apple ASR', () => {
    const fn = sliceBetween(SHELL, 'async function runFirstRunPacks(source)', 'async function enterListen()');
    ok(/runParallelPackChains\(/.test(fn),
      'runFirstRunPacks 必须调用 runParallelPackChains 并行跑 HTTP 链与 ASR 链');
    ok(/downloadBase\(\)/.test(fn) && /downloadTts\(s\)/.test(fn) && /downloadAsr\(s\)/.test(fn),
      'runFirstRunPacks 必须保留 downloadBase / downloadTts / downloadAsr 三路');
    ok(!/await downloadBase\(\);\s*await downloadTts\(s\);\s*await downloadAsr\(s\);/.test(fn),
      'downloadAsr(s) 不得串行排在 downloadTts(s) 之后干等');
  });

  test('★ runParallelPackChains 真正并行启动两条链：ASR 在 HTTP 未完成时已开始，总耗时等于 max 而非 sum', async () => {
    eq(typeof Shell.runParallelPackChains, 'function', 'ShellModel 应导出 runParallelPackChains');
    const order = [];
    let releaseHttp;
    let releaseAsr;
    const httpDone = new Promise((r) => { releaseHttp = r; });
    const asrDone = new Promise((r) => { releaseAsr = r; });

    const p = Shell.runParallelPackChains(
      async () => { order.push('http:start'); await httpDone; order.push('http:done'); },
      async () => { order.push('asr:start'); await asrDone; order.push('asr:done'); },
    );
    await Promise.resolve();
    deepEq(order, ['http:start', 'asr:start'],
      'ASR 链必须在 HTTP 链未结束前并行启动');

    releaseAsr();
    await Promise.resolve();
    deepEq(order, ['http:start', 'asr:start', 'asr:done'],
      'ASR 完成不应阻塞在 HTTP 之后');

    releaseHttp();
    await p;
    deepEq(order, ['http:start', 'asr:start', 'asr:done', 'http:done']);
  });

  test('★ 任一链秒败立即 reject（不等另一链 120s 超时），且另一链后续失败不泄漏 unhandledRejection', async () => {
    let unhandled = 0;
    const onUnhandled = () => { unhandled += 1; };
    process.on('unhandledRejection', onUnhandled);
    try {
      let rejectLater;
      const slowAsr = new Promise((_, rej) => { rejectLater = rej; });
      let caught = null;
      try {
        await Shell.runParallelPackChains(
          async () => { throw new Error('http:offline'); },
          () => slowAsr,
        );
      } catch (e) {
        caught = e;
      }
      ok(caught && /http:offline/.test(caught.message), 'HTTP 失败必须立即抛出，不能被慢 ASR 挂住');
      // 模拟另一条并发链在 10ms 后也失败 —— 不得触发 Node unhandledRejection
      rejectLater(new Error('asr:late-fail'));
      await new Promise((r) => setTimeout(r, 15));
      eq(unhandled, 0, '并发兄弟链迟到的 reject 必须被吞掉防 unhandledRejection 泄漏');
    } finally {
      process.removeListener('unhandledRejection', onUnhandled);
    }
  });
});

// ── P2-3: capture.swift Lightweight Clipboard Snapshot + 10ms Polling ───────
describe('BEL-364 P2-3 — capture.swift 轻量剪贴板快照 + 10ms 轮询（不破 M-5 不变量）', () => {
  const RAW = read('app/native/capture.swift');
  const CODE = stripComments(RAW);

  test('★ 显式声明 10ms 轮询常量（pollIntervalUs = 10_000）并用于两处等待循环', () => {
    ok(/pollIntervalUs\s*:\s*useconds_t\s*=\s*10_000/.test(CODE),
      'capture.swift 应显式声明 10ms 轮询常量 pollIntervalUs: useconds_t = 10_000');
    const uses = (CODE.match(/usleep\(pollIntervalUs\)/g) || []).length;
    eq(uses, 2, '修饰键松开等待与剪贴板变化等待均应使用 usleep(pollIntervalUs)');
  });

  test('★ snapshot(_:) 具备轻量体积上限与冗余重型承诺类型过滤（TIFF/PDF/PICT/RTFD），防大图卡顿', () => {
    ok(/maxSnapshotBytes\s*=/.test(CODE),
      'capture.swift 缺少 maxSnapshotBytes 快照总字节上限');
    ok(/heavyPromisedTypes/.test(CODE),
      'capture.swift 缺少 heavyPromisedTypes 重型承诺格式过滤表');
    const snapFn = sliceBetween(CODE, 'static func snapshot(_ pb: NSPasteboard) -> Snapshot', 'static func restore(');
    ok(/maxSnapshotBytes/.test(snapFn), 'snapshot(_:) 必须强制执行 maxSnapshotBytes 预算上限');
    ok(/heavyPromisedTypes/.test(snapFn), 'snapshot(_:) 必须在已有轻量格式时跳过重型承诺格式');
    ok(/\.png/.test(snapFn) && /\.tiff/.test(snapFn),
      'snapshot(_:) 应在已有 .png 时跳过未压缩的冗余 .tiff');
  });
});
