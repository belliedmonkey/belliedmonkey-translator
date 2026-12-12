#!/usr/bin/env node
// scripts/verify-app-rt.js — BEL-361 (T2-0): Tier 0 headless Chrome CDP 按钮响应延迟（RT）基准驱动。
//
// 特性：
//   · 出货包布局（/Base.lproj/Main.html + /Script.js + /Style.css），支持 --flavor global / china（可重复传参）
//   · 双视口（窄 390×844 · 宽 1024×768），可用 --narrow / --wide 过滤
//   · 用 buildAppBundle(..., { testHarness: true }) 打进临时目录（绝不弄脏 dist-app / dist-app-china）
//   · 零网络 / $0.00：Chrome 启动带 --host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1，
//     叠加假原生桥 + 假语音列表 + 50 张样卡 + 模拟登录态
//   · 每个核心按钮跑 N=10 轮（--iters 可调），计算真实 P50/P90/P99（RT_fb / RT_done）+ maxFrameGapMs + longTasks
//   · 输出结构化 JSON（--out）与 Markdown 汇总表（stdout + 可选 --md）
//
// 用法：
//   env -u NODE_OPTIONS node scripts/verify-app-rt.js --flavor global --flavor china --out /tmp/bel361-tier0-rt.json

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const ROOT = path.resolve(__dirname, '..');
const { buildAppBundle } = require(path.join(ROOT, 'build', 'app-bundle.js'));
const { launchChrome } = require(path.join(ROOT, 'test', 'layout', 'chrome.js'));
const { CDP } = require(path.join(ROOT, 'test', 'layout', 'cdp.js'));

const MIME = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── CLI 解析 ─────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const flavors = [];
  let viewports = ['narrow', 'wide'];
  let iters = 10;
  let cpuThrottle = 1;
  let outJson = null;
  let outMd = null;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--flavor' && argv[i + 1]) {
      for (const f of argv[++i].split(',')) {
        const fl = f.trim().toLowerCase();
        if (fl === 'global' || fl === 'china') flavors.push(fl);
      }
    } else if (a.startsWith('--flavor=')) {
      for (const f of a.slice('--flavor='.length).split(',')) {
        const fl = f.trim().toLowerCase();
        if (fl === 'global' || fl === 'china') flavors.push(fl);
      }
    } else if (a === '--narrow') {
      viewports = ['narrow'];
    } else if (a === '--wide') {
      viewports = ['wide'];
    } else if (a === '--viewport' && argv[i + 1]) {
      const v = argv[++i].trim().toLowerCase();
      viewports = v === 'both' ? ['narrow', 'wide'] : [v];
    } else if (a === '--iters' && argv[i + 1]) {
      const n = parseInt(argv[++i], 10);
      if (Number.isFinite(n) && n > 0) iters = n;
    } else if (a === '--cpu-throttle' && argv[i + 1]) {
      const n = parseFloat(argv[++i]);
      if (Number.isFinite(n) && n >= 1) cpuThrottle = n;
    } else if (a === '--out' && argv[i + 1]) {
      outJson = argv[++i];
    } else if (a === '--md' && argv[i + 1]) {
      outMd = argv[++i];
    }
  }

  const uniqFlavors = flavors.length ? [...new Set(flavors)] : ['global'];
  const vpSpecs = viewports.map((v) => (v === 'wide'
    ? { id: 'wide', width: 1024, height: 768, mobile: false }
    : { id: 'narrow', width: 390, height: 844, mobile: true }));

  return { flavors: uniqFlavors, viewports: vpSpecs, iters, cpuThrottle, outJson, outMd };
}

// 中国版 providers 限制（与 build.js 保持同一语义，不改写 shipped dist-app-china）
function limitProvidersChina(text, what, keep) {
  const re = /^ {2}providers:\s*\[[^\]]*\],/m;
  if (!re.test(text)) return text;
  const list = keep.map((p) => `'${p}'`).join(', ');
  return text.replace(re, `  providers: [${list}], // CHINA build`);
}

function buildTempHarnessBundle(flavor) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `mt-bel361-rt-${flavor}-`));
  if (flavor === 'china') {
    const genRoot = path.join(ROOT, 'dist-china');
    if (!fs.existsSync(path.join(genRoot, 'content', 'providers.gen.js'))) {
      throw new Error(`dist-china/content/providers.gen.js 不存在 — 请先构建 china flavor`);
    }
    buildAppBundle(tmpDir, () => {}, {
      genRoot,
      flavor: 'china',
      sentryFlavor: 'china',
      rewriteHostLiterals: true,
      limitProviders: limitProvidersChina,
      testHarness: true,
    });
  } else {
    buildAppBundle(tmpDir, () => {}, {
      sentryFlavor: 'global',
      testHarness: true,
    });
  }
  return tmpDir;
}

function serveBundle(dir) {
  const srv = http.createServer((req, res) => {
    const u = (req.url || '/').split('?')[0];
    const rel = u === '/' ? '/Base.lproj/Main.html' : u;
    const name = path.basename(rel);
    const okFile = (name === 'Main.html' && rel.startsWith('/Base.lproj/'))
      || ((name === 'Script.js' || name === 'Style.css') && !rel.startsWith('/Base.lproj/'));
    if (!okFile) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(name)] || 'text/plain' });
    res.end(fs.readFileSync(path.join(dir, name)));
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(srv)));
}

// document-start 假原生桥 + 假语音列表（零网络、零付费、贴近真实 App 能力面）
const PRELUDE_SCRIPT = `(() => {
  const emitA = (m) => window.NativeAudio && window.NativeAudio._fromNative && window.NativeAudio._fromNative(m);
  const emitS = (m) => window.NativeSpeech && window.NativeSpeech._fromNative && window.NativeSpeech._fromNative(m);
  const emitSec = (m) => window.AppSecureStore && window.AppSecureStore.onNative && window.AppSecureStore.onNative(m);
  const emitV = (m) => window.AppVault && window.AppVault.onNative && window.AppVault.onNative(m);

  window.webkit = {
    messageHandlers: {
      controller: { postMessage() {} },
      mtAudio: {
        postMessage(msg) {
          if (!msg || !msg.type) return;
          if (msg.type === 'caps-probe') {
            setTimeout(() => emitA({ type: 'audio-caps', system: 'ok', pip: false }), 0);
          } else if (msg.type === 'session-start') {
            setTimeout(() => emitA({ type: 'session-ready', platform: 'macos', suspends: false }), 0);
          } else if (msg.type === 'mic-start') {
            setTimeout(() => emitA({ type: 'mic-state', state: 'granted', source: msg.source || 'mic' }), 0);
          } else if (msg.type === 'mic-stop') {
            setTimeout(() => emitA({ type: 'mic-state', state: 'ended' }), 0);
          } else if (msg.type === 'mic-perm-read') {
            setTimeout(() => emitA({ type: 'mic-perm', kind: 'mic', state: 'granted' }), 0);
          }
        },
      },
      mtSpeech: {
        postMessage(msg) {
          if (!msg || !msg.type) return;
          if (msg.type === 'stt-probe') {
            setTimeout(() => {
              const locs = Array.isArray(msg.locales) ? msg.locales : ['zh-CN', 'en-US'];
              for (const l of locs) {
                emitS({ type: 'assets-progress', kind: 'stt', locale: l, fraction: 1, state: 'installed', req: msg.req || '' });
              }
              emitS({
                type: 'stt-state', state: 'ready', assets: 'installed', req: msg.req || '',
                supported: ['zh-CN', 'zh-TW', 'en-US', 'en-GB', 'ja-JP', 'ko-KR', 'fr-FR', 'de-DE', 'es-ES', 'th-TH'],
                maxReserved: 5, reserved: ['zh-CN', 'en-US'],
              });
            }, 0);
          } else if (msg.type === 'tts-probe') {
            setTimeout(() => emitS({
              type: 'tts-state', state: 'ready', langs: ['zh', 'en'], system: true, systemLangs: ['zh', 'en', 'ja'],
            }), 0);
          } else if (msg.type === 'lid-probe') {
            setTimeout(() => emitS({ type: 'lid-state', state: 'ready' }), 0);
          } else if (msg.type === 'vad-probe') {
            setTimeout(() => emitS({ type: 'vad-state', state: 'ready' }), 0);
          } else if (msg.type === 'stt-start') {
            setTimeout(() => emitS({ type: 'stt-state', state: 'ready' }), 0);
          } else if (msg.type === 'stt-stop') {
            setTimeout(() => emitS({ type: 'stt-state', state: 'ended' }), 0);
          } else if (msg.type === 'tts-speak') {
            setTimeout(() => { emitS({ type: 'tts-start', id: msg.id }); emitS({ type: 'tts-end', id: msg.id }); }, 10);
          } else if (msg.type === 'network') {
            setTimeout(() => emitS({ type: 'network', kind: 'wifi' }), 0);
          }
        },
      },
      mtSecure: {
        postMessage(msg) {
          if (!msg || !msg.type) return;
          const req = msg.req || '';
          const account = msg.account || '';
          if (msg.type === 'secure-get') {
            setTimeout(() => emitSec({ type: 'secure-value', account, present: false, status: 0, req }), 0);
          } else {
            setTimeout(() => emitSec({ type: 'secure-ack', account, present: false, status: 0, req }), 0);
          }
        },
      },
      mtVault: {
        postMessage(msg) {
          if (!msg || !msg.type) return;
          if (msg.type === 'inbox-drain') {
            setTimeout(() => emitV({ type: 'inbox-batch', records: [] }), 0);
          } else {
            setTimeout(() => emitV({ type: 'vault-ack', keys: [], status: 0 }), 0);
          }
        },
      },
    },
  };

  // 无头 Chrome 里 speechSynthesis.getVoices() 常返回 []，会触发 paintVoices 1.5s 等待；
  // 注入确定性本地语音清单，还原真机/桌面正常立即可用的语音发现路径。
  try {
    const fakeVoices = [
      { name: 'Samantha', lang: 'en-US', voiceURI: 'com.apple.voice.compact.en-US.Samantha', localService: true, default: true },
      { name: 'Ting-Ting', lang: 'zh-CN', voiceURI: 'com.apple.voice.compact.zh-CN.Tingting', localService: true, default: false },
      { name: 'Kyoko', lang: 'ja-JP', voiceURI: 'com.apple.voice.compact.ja-JP.Kyoko', localService: true, default: false },
    ];
    if (typeof window.speechSynthesis === 'object' && window.speechSynthesis) {
      window.speechSynthesis.getVoices = () => fakeVoices;
      window.speechSynthesis.cancel = () => {};
      window.speechSynthesis.speak = (u) => {
        setTimeout(() => {
          try { if (u && typeof u.onstart === 'function') u.onstart(); } catch (_) {}
          try { if (u && typeof u.onend === 'function') u.onend(); } catch (_) {}
        }, 5);
      };
    }
  } catch (_) {}
})();`;

const SEED_STATE_SCRIPT = `(async () => {
  const userId = 'u-bel361-rt-probe';
  const session = {
    accessToken: 'local-rt-probe-token-not-real',
    refreshToken: 'local-rt-probe-refresh-not-real',
    expiresAt: Date.now() + 24 * 3600 * 1000,
    email: 'rt-probe@example.invalid',
    userId,
  };
  await window.__mtTest.injectSession(session);
  await new Promise((res) => chrome.storage.local.set({
    provider: 'deepseek',
    apiKey: 'sk-local-rt-probe-0000000000',
    apiBaseUrl: '',
    apiModel: '',
    ttsEngine: 'browser',
    ttsMode: 'assist',
    ttsRate: 1,
    ttsAutoPlay: false,
    uiLang: 'zh_CN',
    targetLang: 'zh-CN',
    listenMyLang: 'zh',
    listenOtherLang: 'en',
    listenAutoSpeak: false,
    listenCapture: true,
    learnEnabled: true,
    learnDailyNew: 15,
    onboardSeen: true,
    listenPacksDone: true,
    listenPacksSkipped: false,
    optDetailMode: false,
    drivePlayNotes: false,
  }, res));

  // 播种 50 张样卡 + 20 条复习记录 + 3 个来源到账号对应 IDB
  const now = Date.now();
  const day = 86400 * 1000;
  const sources = [
    { id: 'src-article', url: 'https://example.invalid/reading', title: 'Reading Sample' },
    { id: 'src-video', url: 'https://example.invalid/video', title: 'Video Subtitles Sample' },
    { id: 'src-doc', url: 'doc://sample-contract.pdf', title: 'Contract Sample' },
  ];
  const sampleSentences = [
    ['The committee postponed the vote until next Thursday.', '委员会将投票推迟到下周四。', 'en'],
    ['Clear instrumentation prevents guessing about latency bottlenecks.', '清晰的仪器埋点能避免靠猜判断延迟瓶颈。', 'en'],
    ['Spaced repetition schedules reviews right before forgetting occurs.', '间隔重复会在遗忘发生前恰到好处地安排复习。', 'en'],
    ['Audio synthesis runs locally once offline voice packs are installed.', '离线语音包安装完成后，语音合成全部在本地运行。', 'en'],
    ['Every responsive button should give immediate visual feedback.', '每个交互按钮都应提供即时的视觉反馈。', 'en'],
  ];
  const items = [];
  for (let i = 0; i < 50; i++) {
    const base = sampleSentences[i % sampleSentences.length];
    const state = i < 35 ? 'learning' : (i < 45 ? 'candidate' : 'known');
    const it = {
      id: 'rt-card-' + String(i + 1).padStart(2, '0'),
      text: base[0] + ' (#' + (i + 1) + ')',
      tr: i % 7 === 0 ? '' : base[1], // 留几张无译文卡，让 preloadPlan 真实算账
      lang: base[2],
      sourceId: sources[i % sources.length].id,
      state,
      createdAt: now - (30 - (i % 25)) * day,
      lastSeenAt: now - (i % 5) * day,
      seenCount: 2 + (i % 8),
      salience: 0.5 + (i % 5) * 0.1,
    };
    if (state !== 'candidate') {
      it.sched = {
        s: state === 'known' ? 200 : 2 + (i % 10),
        d: 5,
        lastReviewAt: now - (2 + (i % 4)) * day,
        dueAt: i < 20 ? (now - (i + 1) * 3600 * 1000) : (now + (i % 6) * day),
        reps: 1 + (i % 7),
        lapses: i % 4 === 0 ? 1 : 0,
      };
    }
    items.push(it);
  }
  const reviews = [];
  for (let i = 0; i < 20; i++) {
    reviews.push({
      id: 'rt-rev-' + (i + 1),
      itemId: items[i].id,
      at: now - (i + 1) * 3600 * 1000,
      grade: (i % 4) + 1,
      skill: 'read',
    });
  }

  const db = await LearnStore.open();
  await new Promise((res, rej) => {
    const tx = db.transaction(['items', 'sources', 'reviews'], 'readwrite');
    for (const s of sources) tx.objectStore('sources').put(s);
    for (const it of items) tx.objectStore('items').put(it);
    for (const r of reviews) tx.objectStore('reviews').put(r);
    tx.oncomplete = res;
    tx.onerror = () => rej(tx.error);
  });
  return { ok: true, cards: items.length, reviews: reviews.length };
})()`;

// 按钮预算分级：Class 1 = 50ms（页内即时切换 / 返回），Class 2 = 100ms（视图进出 / 读存储 / 全页重画）
const BUTTON_META = {
  gear_open_settings: { selector: '#gear', desc: 'Open Settings', budgetClass: 2, budgetMs: 100 },
  settings_close: { selector: '#settings-back', desc: 'Close Settings', budgetClass: 2, budgetMs: 100 },
  settings_drill_engines: { selector: '#engine_keys_row', desc: 'Drill-in Engines & Keys (narrow)', budgetClass: 1, budgetMs: 50 },
  settings_drill_tts_mode: { selector: '#settings-row-tts-mode', desc: 'Drill-in Speech & Review (narrow)', budgetClass: 1, budgetMs: 50 },
  settings_drill_diag: { selector: '#settings-row-diag', desc: 'Drill-in Diagnostics (narrow)', budgetClass: 1, budgetMs: 50 },
  settings_subpage_back: { selector: '#settings-subpage-back', desc: 'Settings Subpage Back (narrow)', budgetClass: 1, budgetMs: 50 },
  settings_sidebar_switch: { selector: '#settings-nav .settings-nav-item', desc: 'Wide Sidebar Pane Switch (wide)', budgetClass: 1, budgetMs: 50 },
  settings_mode_quick: { selector: '#mode-quick', desc: 'Toggle Quick Mode (confirm)', budgetClass: 1, budgetMs: 50 },
  settings_mode_detail: { selector: '#mode-detail', desc: 'Toggle Detail Mode (confirm)', budgetClass: 1, budgetMs: 50 },
  drive_preload_plan: { selector: '#btn-drive-preload', desc: 'Podcast Preload Plan Calc', budgetClass: 2, budgetMs: 100 },
  settings_ui_lang_switch: { selector: '#ui-lang', desc: 'UI Language Live Switch', budgetClass: 2, budgetMs: 100 },
  review_enter: { selector: '#review', desc: 'Enter Review (50 cards)', budgetClass: 2, budgetMs: 100 },
  review_back: { selector: '#review-back', desc: 'Leave Review → Home', budgetClass: 2, budgetMs: 100 },
  drive_enter: { selector: '#app-drive-start', desc: 'Enter Podcast Mode', budgetClass: 2, budgetMs: 100 },
  drive_back: { selector: '#app-drive-back', desc: 'Leave Podcast → Home', budgetClass: 2, budgetMs: 100 },
  docs_enter: { selector: '#app-docs-entry', desc: 'Enter Docs View', budgetClass: 2, budgetMs: 100 },
  docs_back: { selector: '#app-docs-back', desc: 'Leave Docs → Home', budgetClass: 1, budgetMs: 50 },
  listen_enter: { selector: '#app-listen-entry', desc: 'Enter Live Interpret', budgetClass: 2, budgetMs: 100 },
  listen_leave: { selector: '#app-listen-back', desc: 'Leave Live Interpret → Home', budgetClass: 1, budgetMs: 50 },
  subs_enter: { selector: '#app-subs-entry', desc: 'Enter Live Subtitles', budgetClass: 2, budgetMs: 100 },
  subs_leave: { selector: '#app-listen-back', desc: 'Leave Live Subtitles → Home', budgetClass: 1, budgetMs: 50 },
};

async function evalIn(cdp, sid, expression) {
  const r = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  }, sid);
  if (r.exceptionDetails) {
    const desc = (r.exceptionDetails.exception && r.exceptionDetails.exception.description)
      || r.exceptionDetails.text || 'evaluate error';
    throw new Error(desc);
  }
  return r.result ? r.result.value : undefined;
}

async function waitFor(cdp, sid, expr, ms, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await evalIn(cdp, sid, expr)) return true;
    await sleep(100);
  }
  throw new Error(`等待超时 (${ms}ms): ${label}`);
}

// 在页面内执行一轮完整按钮基准（N 次迭代）
function buildSuiteScript(isWide, iters) {
  return `(async () => {
    const N = ${iters};
    const IS_WIDE = ${JSON.stringify(isWide)};
    const $ = (id) => document.getElementById(id);
    const rt = window.__mtTest.rt;
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const settle = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const clickOkIfDialog = () => {
      const ok = document.querySelector('.ld-ok');
      if (ok) ok.click();
    };
    const ensureHome = async () => {
      if ($('app-settings') && !$('app-settings').hidden) {
        $('settings-back').click();
        await wait(80);
      }
      if ($('review-view') && !$('review-view').hidden) {
        $('review-back').click();
        await wait(80);
      }
      if ($('app-drive') && !$('app-drive').hidden) {
        $('app-drive-back').click();
        await wait(80);
      }
      if ($('app-docs') && !$('app-docs').hidden) {
        $('app-docs-back').click();
        await wait(80);
      }
      if ($('app-listen') && !$('app-listen').hidden) {
        $('app-listen-back').click();
        clickOkIfDialog();
        await wait(80);
      }
      await settle();
    };

    const ensureSettings = async () => {
      if ($('app-settings') && $('app-settings').hidden) {
        $('gear').click();
        for (let i = 0; i < 40; i++) {
          if (!$('app-settings').hidden && ($('settings-counts').textContent || '').length > 0) break;
          await wait(25);
        }
      }
      if (!IS_WIDE && $('settings-home') && $('settings-home').hidden && $('settings-subpage-back')) {
        $('settings-subpage-back').click();
        await settle();
      }
      await settle();
    };

    const openSettingsSubpage = async (secId, narrowRowId, widePaneSec, wideRowId) => {
      await ensureSettings();
      if (!IS_WIDE) {
        const r = $(narrowRowId);
        if (r) r.click();
      } else {
        const nav = document.querySelector('#settings-nav button[data-sec="' + widePaneSec + '"]');
        if (nav) nav.click();
        await settle();
        if (wideRowId) {
          const wr = $(wideRowId);
          if (wr) wr.click();
        }
      }
      for (let i = 0; i < 30; i++) {
        if ($(secId) && !$(secId).hidden) break;
        await wait(20);
      }
      await settle();
    };

    rt.install();
    rt.reset();
    const skipped = [];

    // 1. Open Settings (#gear) & Close Settings (#settings-back)
    for (let i = 0; i < N; i++) {
      await ensureHome();
      // 隐藏态清空计数/来源/一键卡落点，保证 donePred 等到整条 paintNow()（含 paintGovernance + setupQuickCard）落定
      $('settings-counts').textContent = '';
      if ($('app-sources')) $('app-sources').textContent = '';
      if ($('quick-setup')) $('quick-setup').textContent = '';
      await rt.measure('gear_open_settings',
        () => { $('gear').click(); },
        () => !$('app-settings').hidden && $('signed-in').hidden
          && ($('settings-counts').textContent || '').length > 0
          && (!$('app-sources') || $('app-sources').children.length > 0)
          && (!$('quick-setup') || $('quick-setup').children.length > 0),
        { timeoutMs: 4000 });
      await settle();

      $('app-counts').textContent = '';
      await rt.measure('settings_close',
        () => { $('settings-back').click(); },
        () => $('app-settings').hidden && !$('signed-in').hidden && ($('app-counts').textContent || '').length > 0,
        { timeoutMs: 4000 });
      await settle();
    }

    // 2. Narrow subpage drill-in & back / Wide sidebar pane switch
    if (!IS_WIDE) {
      await ensureSettings();
      const drills = [
        ['settings_drill_engines', 'engine_keys_row', 'sec-engines'],
        ['settings_drill_tts_mode', 'settings-row-tts-mode', 'sec-langpacks'],
        ['settings_drill_diag', 'settings-row-diag', 'sec-diag'],
      ];
      for (const [label, rowId, targetSec] of drills) {
        for (let i = 0; i < N; i++) {
          if ($('settings-home').hidden && $('settings-subpage-back')) {
            $('settings-subpage-back').click();
            await settle();
          }
          await rt.measure(label,
            () => { $(rowId).click(); },
            () => !$(targetSec).hidden && $('settings-home').hidden,
            { timeoutMs: 3000 });
          await settle();

          // 只在第一组（引擎子页）采集 N 次 settings_subpage_back，其余组静默返回
          if (label === 'settings_drill_engines') {
            await rt.measure('settings_subpage_back',
              () => { $('settings-subpage-back').click(); },
              () => !$('settings-home').hidden && $(targetSec).hidden,
              { timeoutMs: 3000 });
          } else {
            $('settings-subpage-back').click();
          }
          await settle();
        }
      }
    } else {
      await ensureSettings();
      const panes = ['sec-langpacks', 'sec-features', 'sec-account', 'sec-about', 'sec-language'];
      for (let i = 0; i < N; i++) {
        const target = panes[i % panes.length];
        await rt.measure('settings_sidebar_switch',
          () => {
            const b = document.querySelector('#settings-nav button[data-sec="' + target + '"]');
            if (b) b.click();
          },
          () => {
            const b = document.querySelector('#settings-nav button[data-sec="' + target + '"]');
            return !!$(target) && !$(target).hidden && b && b.getAttribute('aria-current') === 'page';
          },
          { timeoutMs: 3000 });
        await settle();
      }
    }

    // 3. Mode toggle: #mode-quick / #mode-detail (inside #sec-engines)
    await openSettingsSubpage('sec-engines', 'engine_keys_row', 'sec-features', 'wide-engine-keys-row');
    const modeTabsVisible = $('mode-tabs') && !$('mode-tabs').hidden;
    if (modeTabsVisible) {
      for (let i = 0; i < N; i++) {
        // 先切到 quick（进入 sec-engines 时 openEngine 默认开了 detail=true）
        if ($('mode-quick').getAttribute('aria-selected') === 'true') {
          $('mode-detail').click();
          clickOkIfDialog();
          await wait(60);
        }
        await rt.measure('settings_mode_quick',
          () => { $('mode-quick').click(); clickOkIfDialog(); },
          () => $('mode-quick').getAttribute('aria-selected') === 'true' && !document.querySelector('.ld-mask') && !$('quick-setup-card').hidden,
          { timeoutMs: 3000 });
        await settle();

        await rt.measure('settings_mode_detail',
          () => { $('mode-detail').click(); clickOkIfDialog(); },
          () => $('mode-detail').getAttribute('aria-selected') === 'true' && !document.querySelector('.ld-mask') && !$('g-notes').hidden,
          { timeoutMs: 3000 });
        await settle();
      }
    } else {
      skipped.push({ label: 'settings_mode_quick/detail', reason: 'mode-tabs hidden (quickAvail=false)' });
    }

    // 4. Podcast Preload Plan Calculation (#btn-drive-preload, first-click plan only — $0.00)
    await openSettingsSubpage('sec-drive', 'settings-row-drive', 'sec-features', 'wide-row-drive');
    for (let i = 0; i < N; i++) {
      // 触发 drive-preload-days change 重置 preloadState='idle'，绝不触发第二下开跑
      const days = $('drive-preload-days');
      days.value = (i % 2 === 0) ? '3' : '7';
      days.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
      await rt.measure('drive_preload_plan',
        () => { $('btn-drive-preload').click(); },
        () => {
          const btn = $('btn-drive-preload');
          const txt = ($('drive-preload-note').textContent || '').trim();
          return !btn.disabled && txt.length > 0 && !/正在核对|Checking/i.test(txt);
        },
        { timeoutMs: 4000 });
      await settle();
    }
    // 收尾复位为 idle
    $('drive-preload-days').value = '0';
    $('drive-preload-days').dispatchEvent(new Event('change', { bubbles: true }));
    await settle();

    // 5. UI Language Live Switch (#ui-lang)
    await openSettingsSubpage('sec-ui-lang', 'settings-row-ui-lang', 'sec-language', 'wide-row-ui-lang');
    for (let i = 0; i < N; i++) {
      const nextLang = (i % 2 === 0) ? 'en' : 'zh_CN';
      const wantPrefix = (nextLang === 'en') ? 'en' : 'zh';
      await rt.measure('settings_ui_lang_switch',
        () => {
          const sel = $('ui-lang');
          sel.value = nextLang;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        },
        () => String(document.documentElement.lang || '').toLowerCase().startsWith(wantPrefix),
        { timeoutMs: 4000 });
      await settle();
    }
    // 复原 zh_CN
    if ($('ui-lang').value !== 'zh_CN') {
      $('ui-lang').value = 'zh_CN';
      $('ui-lang').dispatchEvent(new Event('change', { bubbles: true }));
      await wait(120);
    }

    // 6. Review Enter (#review) & Back (#review-back)
    await ensureHome();
    for (let i = 0; i < N; i++) {
      // 隐藏态清空陈旧卡片文本与计数，避免 iter2..N 在 LearnReview.start() 读完 IDB 前短路
      if ($('orig')) $('orig').textContent = '';
      if ($('counts')) $('counts').textContent = '';
      await rt.measure('review_enter',
        () => { $('review').click(); },
        () => !$('review-view').hidden
          && ($('counts').textContent || '').length > 0
          && ((!$ ('card').hidden && ($('orig').textContent || '').trim().length > 0) || !$('nothing-due').hidden || !$('empty').hidden),
        { timeoutMs: 4000 });
      await settle();

      $('app-counts').textContent = '';
      await rt.measure('review_back',
        () => { $('review-back').click(); },
        () => $('review-view').hidden && !$('signed-in').hidden && !$('review-back').disabled && ($('app-counts').textContent || '').length > 0,
        { timeoutMs: 4000 });
      await settle();
    }

    // 7. Podcast/Drive Enter (#app-drive-start) & Back (#app-drive-back)
    if ($('app-drive-start') && !$('app-drive-start').hidden && !$('app-drive-start').disabled) {
      for (let i = 0; i < N; i++) {
        // #app-drive-* 由 React (driving-view.jsx) 托管，绝不绕过 React 手写 DOM；
        // 上一轮 drive_back 调 AppDriving.stop() 已将 deck=[] 并由 React 清空 #app-drive-progress，
        // 这里直接等 #app-drive-progress 重新被 React 填回（或空牌库提示 #app-drive-note）。
        await rt.measure('drive_enter',
          () => { $('app-drive-start').click(); },
          () => !$('app-drive').hidden && (
            (($('app-drive-progress').textContent || '').trim().length > 0 && ($('app-drive-text').textContent || '').trim().length > 0)
            || ($('app-drive-note').textContent || '').trim().length > 0
          ),
          { timeoutMs: 4000 });
        await settle();

        $('app-counts').textContent = '';
        await rt.measure('drive_back',
          () => { $('app-drive-back').click(); },
          () => $('app-drive').hidden && !$('signed-in').hidden && !$('app-drive-back').disabled && ($('app-counts').textContent || '').length > 0,
          { timeoutMs: 4000 });
        await settle();
      }
    } else {
      skipped.push({ label: 'drive_enter/back', reason: 'app-drive-start hidden or disabled' });
    }

    // 8. Docs Enter (#app-docs-entry) & Back (#app-docs-back)
    if ($('app-docs-entry') && !$('app-docs-entry').hidden) {
      for (let i = 0; i < N; i++) {
        await rt.measure('docs_enter',
          () => { $('app-docs-entry').click(); },
          () => !$('app-docs').hidden && !!document.getElementById('docv-upload'),
          { timeoutMs: 4000 });
        await settle();

        await rt.measure('docs_back',
          () => { $('app-docs-back').click(); },
          () => $('app-docs').hidden && !$('signed-in').hidden,
          { timeoutMs: 4000 });
        await settle();
      }
    } else {
      skipped.push({ label: 'docs_enter/back', reason: 'app-docs-entry hidden' });
    }

    // 9. Live Interpret Enter (#app-listen-entry) & Leave (#app-listen-back)
    if ($('app-listen-entry') && !$('app-listen-entry').hidden && !$('app-listen-entry').disabled) {
      for (let i = 0; i < N; i++) {
        await rt.measure('listen_enter',
          () => { $('app-listen-entry').click(); },
          () => !$('app-listen').hidden && $('app-listen').classList.contains('mode-listen'),
          { timeoutMs: 4000 });
        await settle();

        await rt.measure('listen_leave',
          () => { $('app-listen-back').click(); clickOkIfDialog(); },
          () => $('app-listen').hidden && !$('signed-in').hidden,
          { timeoutMs: 4000 });
        await settle();
      }
    } else {
      skipped.push({ label: 'listen_enter/leave', reason: 'app-listen-entry hidden or disabled' });
    }

    // 10. Live Subtitles Enter (#app-subs-entry) & Leave (#app-listen-back)
    if ($('app-subs-entry') && !$('app-subs-entry').hidden && !$('app-subs-entry').disabled) {
      for (let i = 0; i < N; i++) {
        await rt.measure('subs_enter',
          () => { $('app-subs-entry').click(); },
          () => !$('app-listen').hidden && $('app-listen').classList.contains('mode-subtitle'),
          { timeoutMs: 4000 });
        await settle();

        await rt.measure('subs_leave',
          () => { $('app-listen-back').click(); clickOkIfDialog(); },
          () => $('app-listen').hidden && !$('signed-in').hidden,
          { timeoutMs: 4000 });
        await settle();
      }
    } else {
      skipped.push({ label: 'subs_enter/leave', reason: 'app-subs-entry hidden or disabled' });
    }

    return {
      summary: rt.summary(),
      spans: rt.spans(),
      skipped,
    };
  })()`;
}

async function runCell(flavor, vp, iters, cpuThrottle) {
  const cellId = `${flavor}x${vp.width}`;
  console.log(`\n▶ [Tier 0] 运行格 ${cellId}（${vp.width}×${vp.height}，N=${iters}，CPU ${cpuThrottle}x）…`);
  const tmpDir = buildTempHarnessBundle(flavor);
  const srv = await serveBundle(tmpDir);
  const port = srv.address().port;
  const url = `http://127.0.0.1:${port}/Base.lproj/Main.html`;

  const chrome = await launchChrome([
    `--window-size=${vp.width},${vp.height}`,
    '--autoplay-policy=no-user-gesture-required',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  ]);
  let cdp = null;
  const exceptions = [];

  try {
    cdp = await CDP.connect(chrome.port);
    const targets = await cdp.send('Target.getTargets', {});
    const page = targets.targetInfos.find((t) => t.type === 'page');
    const { sessionId: sid } = await cdp.send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
    await cdp.send('Runtime.enable', {}, sid);
    await cdp.send('Page.enable', {}, sid);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: 2,
      mobile: vp.mobile,
    }, sid);
    if (cpuThrottle > 1) {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuThrottle }, sid);
    }

    cdp.on('Runtime.exceptionThrown', (p, s) => {
      if (s === sid) {
        exceptions.push((p.exceptionDetails.exception && p.exceptionDetails.exception.description) || p.exceptionDetails.text);
      }
    });

    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: PRELUDE_SCRIPT }, sid);
    await cdp.send('Page.navigate', { url }, sid);
    await waitFor(cdp, sid, '!!(window.__mtTest && window.__mtTest.rt && window.LearnStore)', 15000, '页面启动与 __mtTest.rt 就绪');

    // 播种登录态 + 50 张卡，再重载进入真实的登录态首页
    await evalIn(cdp, sid, SEED_STATE_SCRIPT);
    await cdp.send('Page.reload', {}, sid);
    await waitFor(cdp, sid,
      '!!(window.__mtTest && document.getElementById("signed-in") && !document.getElementById("signed-in").hidden && document.getElementById("app-listen-entry") && !document.getElementById("app-listen-entry").hidden && !document.getElementById("app-listen-entry").disabled)',
      20000, '登录态首页与入口卡就绪');
    await sleep(400);

    const res = await evalIn(cdp, sid, buildSuiteScript(vp.id === 'wide', iters));
    const enrichedRows = (res.summary.rows || []).map((row) => {
      const meta = BUTTON_META[row.label] || { selector: row.label, desc: row.label, budgetClass: 2, budgetMs: 100 };
      const doneP90 = row.rt_done_ms && row.rt_done_ms.p90;
      const fbP90 = row.rt_fb_ms && row.rt_fb_ms.p90;
      const breachDone = doneP90 != null && doneP90 > meta.budgetMs;
      const breachFb = fbP90 != null && fbP90 > 50;
      return Object.assign({}, row, {
        selector: meta.selector,
        desc: meta.desc,
        budgetClass: meta.budgetClass,
        budgetMs: meta.budgetMs,
        breachDone,
        breachFb,
      });
    });

    console.log(`  ✓ ${cellId}: 测得 ${enrichedRows.length} 个按钮（总计 ${res.summary.total} 次采样，异常 ${exceptions.length}，跳过 ${res.skipped.length}）`);
    return {
      cellId,
      flavor,
      viewport: vp,
      iters,
      exceptions,
      skipped: res.skipped,
      rows: enrichedRows,
      spans: res.spans,
    };
  } finally {
    try { if (cdp) cdp.close(); } catch (_) {}
    try { chrome.cleanup(); } catch (_) {}
    try { srv.close(); } catch (_) {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
}

function renderMarkdown(report) {
  const lines = [];
  lines.push(`# Tier 0 App RT Measurement Summary (${report.generatedAt})`);
  lines.push('');
  lines.push(`- Engine: Headless Chrome CDP · Zero external network (\`$0.00\`) · Seeded 50 cards + 20 reviews`);
  lines.push(`- Iterations per button: N=${report.iters}`);
  lines.push('');
  for (const cell of report.cells) {
    lines.push(`## Cell: \`${cell.cellId}\` (${cell.flavor} · ${cell.viewport.width}×${cell.viewport.height})`);
    lines.push('');
    lines.push('| Button | Selector | Class | Budget | Sync P50/P90 (ms) | RT_fb P50 / P90 / P99 (ms) | RT_done P50 / P90 / P99 (ms) | MaxGap (ms) | LongTasks | Status |');
    lines.push('|---|---|---:|---:|---:|---:|---:|---:|---:|---|');
    for (const r of cell.rows) {
      const fmt = (s) => (s && s.p50 != null ? `${s.p50} / ${s.p90} / ${s.p99}` : 'N/A');
      const fmtSync = (s) => (s && s.p50 != null ? `${s.p50} / ${s.p90}` : 'N/A');
      const flags = [];
      if (r.timedOut > 0) flags.push(`TIMEOUT(${r.timedOut})`);
      if (r.breachDone) flags.push(`BREACH_C${r.budgetClass}`);
      if (r.breachFb) flags.push('FB>50ms');
      if (r.maxFrameGapMs > 50) flags.push('JANK>50ms');
      const status = flags.length ? flags.join(', ') : 'OK';
      lines.push(`| \`${r.label}\` | \`${r.selector}\` | C${r.budgetClass} | ${r.budgetMs}ms | ${fmtSync(r.sync_ms)} | ${fmt(r.rt_fb_ms)} | ${fmt(r.rt_done_ms)} | ${r.maxFrameGapMs} | ${r.longTaskCount} (max ${r.longTaskMaxMs}ms) | ${status} |`);
    }
    if (cell.skipped.length) {
      lines.push('');
      lines.push('Skipped: ' + cell.skipped.map((s) => `${s.label} (${s.reason})`).join('; '));
    }
    lines.push('');
  }
  return lines.join('\n');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const cells = [];
  for (const flavor of opts.flavors) {
    for (const vp of opts.viewports) {
      cells.push(await runCell(flavor, vp, opts.iters, opts.cpuThrottle));
    }
  }

  const report = {
    schema: 'bel361-tier0-rt-v1',
    generatedAt: new Date().toISOString(),
    iters: opts.iters,
    cpuThrottle: opts.cpuThrottle,
    flavors: opts.flavors,
    viewports: opts.viewports,
    cells,
  };

  if (opts.outJson) {
    fs.mkdirSync(path.dirname(path.resolve(opts.outJson)), { recursive: true });
    fs.writeFileSync(opts.outJson, JSON.stringify(report, null, 2));
    console.log(`\n✓ JSON 报告已写入 ${opts.outJson}`);
  }
  const md = renderMarkdown(report);
  if (opts.outMd) {
    fs.mkdirSync(path.dirname(path.resolve(opts.outMd)), { recursive: true });
    fs.writeFileSync(opts.outMd, md);
    console.log(`✓ Markdown 报告已写入 ${opts.outMd}`);
  }
  console.log('\n' + md);

  const anyTimeout = cells.some((c) => c.rows.some((r) => r.timedOut > 0));
  const anyExc = cells.some((c) => c.exceptions.length > 0);
  if (anyExc) {
    console.error('✗ 页面运行期存在未捕获异常：');
    for (const c of cells) for (const e of c.exceptions) console.error(`  [${c.cellId}] ${e}`);
    process.exit(1);
  }
  if (anyTimeout) {
    console.error('✗ 部分按钮 RT 探测超时');
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error('✗ verify-app-rt 失败:', e && e.stack || e);
    process.exit(1);
  });
}

module.exports = { parseArgs, renderMarkdown, BUTTON_META };
