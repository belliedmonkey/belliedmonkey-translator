// test/mac-update.test.js — BEL-424 国际版 Mac 直装 DMG 轻量版本检查单测与源码门禁。
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq, loadSrc } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const GH = require('../scripts/gh-release.js');

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial).map(([k, v]) => [k, String(v)]));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    _map: map,
  };
}

function loadMacUpdate({ flavor = 'global', version = '1.23.8', direct = false, storage } = {}) {
  const win = {
    MT_FLAVOR: flavor,
    MT_VERSION: version,
  };
  if (direct) win.__mtDistributionChannel = 'direct';
  const ctx = loadSrc('src/app/mac-update.js', 'MacUpdate', {
    window: win,
    globalThis: win,
    localStorage: storage || makeStorage(),
    AbortController,
  });
  return { M: ctx.MacUpdate, win };
}

describe('BEL-424 · 国际版 Mac 直装 DMG 轻量版本检查（纯逻辑）', () => {
  test('compareSemver 精确比较三段版本号，非法输入安全返回 0', () => {
    const { M } = loadMacUpdate();
    eq(M.compareSemver('1.23.8', '1.23.9'), -1);
    eq(M.compareSemver('v1.23.8', '1.24.0'), -1);
    eq(M.compareSemver('1.23.8', '2.0.0'), -1);
    eq(M.compareSemver('1.23.8', '1.23.8'), 0);
    eq(M.compareSemver('1.23.10', '1.23.9'), 1);
    eq(M.compareSemver('bad', '1.23.9'), 0);
    eq(M.compareSemver('1.23.8', ''), 0);
  });

  test('validateManifest 严格校验 semver、HTTPS 白名单主机、minOs 与 sha256', () => {
    const { M } = loadMacUpdate();
    const valid = M.validateManifest({
      version: '1.24.0',
      minOs: '13.3',
      downloadUrl: 'https://belliedmonkey.cc/download/mac',
      notesUrl: 'https://github.com/belliedmonkey/belliedmonkey-translator/releases/tag/v1.24.0',
      sha256: 'a'.repeat(64),
      publishedAt: '2026-12-20',
    });
    ok(valid, '合法清单应通过校验');
    eq(valid.version, '1.24.0');
    eq(valid.downloadUrl, 'https://belliedmonkey.cc/download/mac');

    // notesUrl 省略时回退到自有域名更新日志页（BEL-526：不硬编码 GitHub 仓库地址）
    const minimal = M.validateManifest({
      version: '1.24.0',
      downloadUrl: 'https://belliedmonkey.cc/download/mac',
    });
    ok(minimal);
    eq(M.MAC_RELEASES_URL, 'https://belliedmonkey.cc/changelog.html');
    eq(minimal.notesUrl, M.MAC_RELEASES_URL);

    // 拒绝非法清单
    const badCases = [
      null,
      [],
      { version: 'v1.24.0', downloadUrl: 'https://belliedmonkey.cc/download/mac' },
      { version: '1.24.0-beta', downloadUrl: 'https://belliedmonkey.cc/download/mac' },
      { version: '1.24.0', downloadUrl: 'http://belliedmonkey.cc/download/mac' },
      { version: '1.24.0', downloadUrl: 'https://evil.example.com/mac.dmg' },
      { version: '1.24.0', downloadUrl: 'https://belliedmonkey.cc/download/mac', notesUrl: 'https://evil.example.com/notes' },
      { version: '1.24.0', downloadUrl: 'https://belliedmonkey.cc/download/mac', sha256: 'not-hex' },
      { version: '1.24.0', downloadUrl: 'https://belliedmonkey.cc/download/mac', minOs: 'macos13' },
    ];
    for (const c of badCases) {
      eq(M.validateManifest(c), null, `应拒绝非法清单：${JSON.stringify(c)}`);
    }
  });

  test('MAS / iOS / 中国版硬隔离：一律返回 unsupported 且零网络请求', async () => {
    let calls = 0;
    const fetchImpl = async () => { calls++; return { ok: true, status: 200, json: async () => ({}) }; };

    // MAS / iOS（无 __mtDistributionChannel）
    const mas = loadMacUpdate({ flavor: 'global', direct: false });
    eq(mas.M.isDirectMacUpdateSupported(), false);
    eq(mas.M.shouldRunStartupCheck({ storage: makeStorage() }), false);
    const r1 = await mas.M.checkForUpdate({ fetchImpl });
    eq(r1.status, 'unsupported');

    // 中国 flavor（即使误带 direct 标记也必须被拦）
    const cn = loadMacUpdate({ flavor: 'china', direct: true });
    eq(cn.M.isDirectMacUpdateSupported(), false);
    eq(cn.M.shouldRunStartupCheck({ storage: makeStorage() }), false);
    const r2 = await cn.M.checkForUpdate({ fetchImpl });
    eq(r2.status, 'unsupported');
    const r3 = await cn.M.runManualCheck({ fetchImpl });
    eq(r3.status, 'unsupported');

    eq(calls, 0, '非国际直装 DMG 不得发起任何 fetch 请求');
  });

  test('直装 DMG 请求零认证、零 Cookie、零 query 参数，并正确区分有更新与已是最新', async () => {
    const storage = makeStorage();
    const { M } = loadMacUpdate({ flavor: 'global', version: '1.23.8', direct: true, storage });
    const reqs = [];
    const makeFetch = (payload) => async (url, init) => {
      reqs.push({ url, init });
      return { ok: true, status: 200, json: async () => payload };
    };

    const up = await M.checkForUpdate({
      storage,
      now: 1700000000000,
      fetchImpl: makeFetch({
        version: '1.24.0',
        minOs: '13.3',
        downloadUrl: 'https://belliedmonkey.cc/download/mac',
        notesUrl: 'https://github.com/belliedmonkey/belliedmonkey-translator/releases/tag/v1.24.0',
        sha256: 'b'.repeat(64),
        publishedAt: '2026-12-20',
      }),
    });
    eq(up.status, 'update_available');
    eq(up.latestVersion, '1.24.0');
    eq(up.dismissed, false);
    eq(reqs.length, 1);
    eq(reqs[0].url, 'https://belliedmonkey.cc/mac-latest.json');
    eq(reqs[0].init.method, 'GET');
    eq(reqs[0].init.credentials, 'omit');
    eq(reqs[0].init.cache, 'no-store');
    eq(reqs[0].init.headers, undefined, '不得携带 Authorization 或自定义头');
    eq(M.getLastCheckedAt(storage), 1700000000000);

    const same = await M.checkForUpdate({
      storage,
      now: 1700000001000,
      fetchImpl: makeFetch({
        version: '1.23.8',
        downloadUrl: 'https://belliedmonkey.cc/download/mac',
      }),
    });
    eq(same.status, 'up_to_date');
  });

  test('UX-03 具名失败分类：timeout / network / http / invalid_manifest 与状态文案', async () => {
    const storage = makeStorage();
    const { M } = loadMacUpdate({ flavor: 'global', version: '1.23.8', direct: true, storage });

    const rTimeout = await M.checkForUpdate({
      storage,
      timeoutMs: 15,
      fetchImpl: (_url, init) => new Promise((_res, rej) => {
        init.signal.addEventListener('abort', () => {
          const e = new Error('aborted');
          e.name = 'AbortError';
          rej(e);
        });
      }),
    });
    eq(rTimeout.status, 'error');
    eq(rTimeout.code, 'timeout');
    ok(M.formatUpdateStatus(rTimeout).includes('超时'));

    const rNet = await M.checkForUpdate({
      storage,
      fetchImpl: async () => { throw new TypeError('Failed to fetch'); },
    });
    eq(rNet.status, 'error');
    eq(rNet.code, 'network');
    ok(M.formatUpdateStatus(rNet).includes('网络'));

    const rHttp = await M.checkForUpdate({
      storage,
      fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    });
    eq(rHttp.status, 'error');
    eq(rHttp.code, 'http');
    eq(rHttp.httpStatus, 503);
    ok(M.formatUpdateStatus(rHttp).includes('503'));

    const rBad = await M.checkForUpdate({
      storage,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ version: 'bad' }) }),
    });
    eq(rBad.status, 'error');
    eq(rBad.code, 'invalid_manifest');
    ok(M.formatUpdateStatus(rBad).includes('清单'));
    // 失败检查不应写入 checkedAt（避免离线启动把 24h 节流锁死）
    eq(M.getLastCheckedAt(storage), 0);
  });

  test('24h 启动节流、启动自动开关与按版本号忽略', async () => {
    const storage = makeStorage();
    const { M } = loadMacUpdate({ flavor: 'global', version: '1.23.8', direct: true, storage });
    const t0 = 1700000000000;

    eq(M.isAutoCheckEnabled(storage), true, '直装版默认开启启动检查');
    eq(M.shouldRunStartupCheck({ storage, now: t0 }), true);

    M.setLastCheckedAt(storage, t0);
    eq(M.shouldRunStartupCheck({ storage, now: t0 + 1000 }), false, '24h 内不再自动检查');
    eq(M.shouldRunStartupCheck({ storage, now: t0 + M.CHECK_INTERVAL_MS }), true, '满 24h 放行');

    M.setAutoCheckEnabled(storage, false);
    eq(M.isAutoCheckEnabled(storage), false);
    eq(M.shouldRunStartupCheck({ storage, now: t0 + M.CHECK_INTERVAL_MS * 2 }), false, '开关关闭后零启动请求');

    M.dismissVersion(storage, '1.23.9');
    eq(M.isVersionDismissed(storage, '1.23.9'), true);
    eq(M.isVersionDismissed(storage, '1.24.0'), false, '新版本不能沿用旧版本的忽略记录');
  });

  test('单飞锁防并发，且启动静默检查在途被手动点击时正确升级并回显错误', async () => {
    const storage = makeStorage();
    const { M } = loadMacUpdate({ flavor: 'global', version: '1.23.8', direct: true, storage });

    // 1) 静默启动失败默认不污染 UI 状态
    await M.runStartupCheck({
      storage,
      fetchImpl: async () => ({ ok: false, status: 500 }),
    });
    eq(M.getUpdateState().status, 'idle');

    // 2) 启动检查在途时用户手动点击「检查更新」：不发第二个请求，立即进入 checking，失败时完整回显
    let calls = 0;
    let release;
    const pendingFetch = () => {
      calls++;
      return new Promise((res) => { release = res; });
    };
    const seen = [];
    const unsub = M.subscribeUpdateState((s) => seen.push(s.status));

    const pStartup = M.runStartupCheck({ storage, fetchImpl: pendingFetch });
    const pManual = M.runManualCheck({ storage, fetchImpl: pendingFetch });
    eq(calls, 1, '单飞锁必须合并为 1 次网络请求');
    eq(M.getUpdateState().status, 'checking');

    release({ ok: false, status: 502 });
    await Promise.all([pStartup, pManual]);
    eq(M.getUpdateState().status, 'error');
    eq(M.getUpdateState().httpStatus, 502);
    deepEq(seen, ['checking', 'error']);
    unsub();
  });

  test('gh-release.js buildMacLatestManifest 输出可直接通过客户端 validateManifest 校验', () => {
    const { M } = loadMacUpdate();
    const manifest = GH.buildMacLatestManifest({
      version: '1.23.8',
      sha256: 'bf27b4196204c0d5f1031b9b68c1b477449eee24c42711c2094652f757714ac9',
      publishedAt: '2026-12-17',
    });
    const checked = M.validateManifest(manifest);
    ok(checked, 'gh-release 生成的 mac-latest.json 必须通过客户端 validateManifest');
    eq(checked.version, '1.23.8');
    eq(checked.downloadUrl, 'https://belliedmonkey.cc/download/mac');
    eq(checked.notesUrl, 'https://github.com/belliedmonkey/belliedmonkey-translator/releases/tag/v1.23.8');
  });
});

describe('BEL-424 · UI 接线、J03 护栏与 13 语种静态门禁', () => {
  test('13 个 locale 齐备全部 13 个 mac_update_* 键', () => {
    const locales = ['ar', 'de', 'en', 'es', 'fr', 'hi', 'ja', 'ko', 'pt_BR', 'ru', 'th', 'zh_CN', 'zh_TW'];
    const keys = [
      'mac_update_check', 'mac_update_checking', 'mac_update_up_to_date', 'mac_update_available',
      'mac_update_download', 'mac_update_notes', 'mac_update_dismiss', 'mac_update_auto',
      'mac_update_privacy', 'mac_update_err_timeout', 'mac_update_err_network',
      'mac_update_err_http', 'mac_update_err_invalid',
    ];
    for (const loc of locales) {
      const json = JSON.parse(read(`extension/_locales/${loc}/messages.json`));
      for (const k of keys) {
        ok(json[k] && typeof json[k].message === 'string' && json[k].message.length > 0,
          `${loc}/messages.json 缺少 ${k}`);
      }
    }
  });

  test('AppShell #mac-update-banner 位于 #signed-in 内、默认 hidden、且绝不含实心主按钮（守 J03）', () => {
    const shell = read('src/app/AppShell.jsx');
    const si = shell.slice(shell.indexOf('id="signed-in"'));
    const start = si.indexOf('id="mac-update-banner"');
    const end = si.indexOf('</section>', start);
    ok(start > 0 && end > start, '#mac-update-banner 未挂载在 #signed-in 内');
    ok(start < si.indexOf('className="heroes"'), '#mac-update-banner 应在 .heroes 之上');
    const block = si.slice(start, end);
    ok(/\bhidden\b/.test(block), '#mac-update-banner 必须默认 hidden');
    const buttons = [...block.matchAll(/<button\b([^>]*)>/g)].map((m) => m[1]);
    eq(buttons.length, 2, '#mac-update-banner 应恰好有下载与忽略两个按钮');
    for (const attrs of buttons) {
      ok(/className="(?:secondary|link)"/.test(attrs),
        `#mac-update-banner 按钮不得使用实心主按钮（J03）：${attrs}`);
    }
  });

  test('settings-view.jsx #mac-update-box 位于 #sec-version 内、受 hidden={!directMacDist} 门控且在途禁用', () => {
    const view = read('src/app/settings-view.jsx');
    const secVer = view.slice(view.indexOf('id="sec-version"'), view.indexOf('id="sec-feedback"'));
    ok(secVer.includes('id="mac-update-box"') && secVer.includes('hidden={!directMacDist}'),
      '#mac-update-box 必须在 #sec-version 内且以 hidden={!directMacDist} 门控');
    ok(secVer.includes('id="mac-update-check"') && secVer.includes("disabled={macUpdate.status === 'checking'}"),
      '#mac-update-check 在途必须禁用（UX-04）');
    ok(secVer.includes('id="mac-update-auto"'), '#mac-update-auto 开关缺失');
    ok(secVer.includes('id="mac-update-privacy"'), '#mac-update-privacy 隐私说明缺失');
  });

  test('app/style.css 保护 [hidden] 且 BEL-424 样式零裸 hex', () => {
    const css = read('app/style.css');
    ok(css.includes('.mac-update-box[hidden] { display: none; }'));
    ok(css.includes('.mac-update-banner[hidden] { display: none; }'));
    ok(css.includes('.mac-update-actions[hidden] { display: none; }'));
    const bel424Chunks = [
      css.slice(css.indexOf('/* BEL-424：国际版 Mac 直装 DMG 设置页'), css.indexOf('/* BEL-424：国际版 Mac 直装 DMG 设置页') + 700),
      css.slice(css.indexOf('/* BEL-424：国际版 Mac 直装 DMG 首页'), css.indexOf('/* BEL-424：国际版 Mac 直装 DMG 首页') + 750),
    ].join('\n');
    ok(!/#[0-9a-fA-F]{3,8}\b/.test(bel424Chunks), 'BEL-424 CSS 禁止裸 hex 颜色');
  });
});
