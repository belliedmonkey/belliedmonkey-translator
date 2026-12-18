// test/bel441-w3-onboarding-popup.test.js — BEL-441 (W3 方案 B):
// App 屏 1.5 场景先导 + 扩展弹窗未配置速启卡 + 常驻免费额度进度条。
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, loadSrc, tick } = require('./harness');
const { bootApp } = require('./lib/app-boot');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

describe('BEL-441 W3 方案 B: App 场景先导（#firstrun-intent）', () => {
  test('FirstRun.shouldShowIntent 纯函数真值表：仅全新首次登录且未选场景/未完成包时返回 true', () => {
    const FR = loadSrc('src/app/firstrun.js', 'FirstRun').FirstRun;
    ok(typeof FR.shouldShowIntent === 'function', '缺少 FirstRun.shouldShowIntent');
    eq(FR.shouldShowIntent({
      loggedIn: true, onboardSeen: false, intentChosen: false,
      packsDone: false, packsSkipped: false, packsReady: false,
    }), true, '全新登录且未装包应显示场景先导');
    eq(FR.shouldShowIntent({
      loggedIn: false, onboardSeen: false, intentChosen: false,
      packsDone: false, packsSkipped: false, packsReady: false,
    }), false, '未登录不显示');
    eq(FR.shouldShowIntent({
      loggedIn: true, onboardSeen: true, intentChosen: false,
      packsDone: false, packsSkipped: false, packsReady: false,
    }), false, '已有 onboardSeen 的老用户直接进原有流，不打扰');
    eq(FR.shouldShowIntent({
      loggedIn: true, onboardSeen: false, intentChosen: true,
      packsDone: false, packsSkipped: false, packsReady: false,
    }), false, '选过场景后不再重复出现');
    eq(FR.shouldShowIntent({
      loggedIn: true, onboardSeen: false, intentChosen: false,
      packsDone: true, packsSkipped: false, packsReady: false,
    }), false, '包已完成时不再出现');
    eq(FR.shouldShowIntent({
      loggedIn: true, onboardSeen: false, intentChosen: false,
      packsDone: false, packsSkipped: false, packsReady: true,
    }), false, '包已就绪时不再出现');
  });

  test('R6 延续：#firstrun-intent 整屏至多 1 个填色主按钮，两张场景卡均为次级按钮', () => {
    const shell = read('src/app/AppShell.jsx');
    const i = shell.indexOf('id="firstrun-intent"');
    ok(i > 0, 'AppShell.jsx 缺 #firstrun-intent');
    const start = shell.lastIndexOf('<section', i);
    const end = shell.indexOf('</section>', i);
    const seg = shell.slice(start, end);
    const ids = [...seg.matchAll(/<button[^>]*\sid="([^"]+)"/g)].map((m) => m[1]);
    const filled = ids.filter((id) => {
      const m = seg.match(new RegExp(`<button[^>]*\\sid="${id}"[^>]*className="([^"]*)"`));
      return !/(secondary|link|icon|provider)/.test(m ? m[1] : '');
    });
    eq(filled.length, 1, '屏 1.5 只能有一个填色主按钮，实际：' + filled.join(', '));
    eq(filled[0], 'intent-go');
  });

  test('真实 bootApp：全新登录落 #firstrun-intent；选网页/YouTube 免下包直通首页并同步 MTVault', async () => {
    let vaultForced = 0;
    const app = bootApp({
      store: {},
      ready: false,
      AppVault: { sync: async (o) => { if (o && o.force) vaultForced += 1; return true; } },
    });
    app.boot();
    const onIntent = await app.waitFor(() => app.el('firstrun-intent').hidden === false, 600);
    ok(onIntent, '全新首次登录未落到 #firstrun-intent');
    eq(app.el('firstrun-packs').hidden, true, '选场景前不该把 45MB 语音包页挡在前面');
    eq(app.el('signed-in').hidden, true, '选场景期间不该先露出首页');

    app.el('intent-go').click();
    const landedHome = await app.waitForScreen('home', 800);
    ok(landedHome, '选网页/YouTube 后未直通首页');
    eq(app.el('firstrun-intent').hidden, true);
    eq(app.store.firstRunIntent, 'read');
    eq(app.store.listenPacksSkipped, 1);
    ok(vaultForced >= 1, '选网页/YouTube 时必须强制同步 MTVault 给 Safari 扩展');
  });

  test('真实 bootApp：选实时听译进入 #firstrun-packs 语音包下载页', async () => {
    const app = bootApp({ store: {}, ready: false });
    app.boot();
    ok(await app.waitFor(() => app.el('firstrun-intent').hidden === false, 600));
    app.el('intent-card-listen').click();
    await tick(10);
    app.el('intent-go').click();
    const onPacks = await app.waitForScreen('packs', 800);
    ok(onPacks, '选实时听译后未进入 #firstrun-packs');
    eq(app.store.firstRunIntent, 'listen');
    eq(app.el('firstrun-intent').hidden, true);
  });
});

describe('BEL-441 W3 方案 B: 扩展弹窗速启卡与常驻额度进度条', () => {
  test('popup.jsx 具备未配置速启卡（免费 AI 主按钮优先、免 key 次按钮按注册表派发）与常驻额度条', () => {
    const src = read('src/pages/popup.jsx');
    ok(src.includes('id="popup-quickstart"'), '缺少 #popup-quickstart');
    ok(src.includes('id="btn-qs-grant"'), '缺少免费 AI 额度主按钮 #btn-qs-grant');
    ok(src.includes('id="btn-qs-free"'), '缺少免 key 试译次级按钮 #btn-qs-free');
    ok(src.includes('id="grant-quota-strip"'), '缺少常驻免费额度进度条 #grant-quota-strip');
    // 绝不硬写厂商/品牌名（保障中国版合规门与注册表单源规则）
    const clean = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    ok(!/['"]google['"]/i.test(clean), 'popup.jsx 不得硬写 google id，必须按 Registry.providers() needsKey===false 派生');
  });

  test('app/style.css 覆盖窄 (<720px) 与宽 (≥720px) 及 @media (hover: hover) 触控安全口径', () => {
    const css = read('app/style.css');
    ok(css.includes('#firstrun-intent .intent-grid'), '缺少 #firstrun-intent 栅格样式');
    ok(css.includes('min-height: 44px'), '触控命中区必须 ≥ 44px');
    ok(css.includes('@media (hover: hover)'), 'hover 动效必须隔离在 @media (hover: hover) 中，不伤 iPad 触控');
  });
});
