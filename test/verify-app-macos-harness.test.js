const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { describe, test, eq, deepEq, match, ok } = require('./harness');

const ROOT = path.resolve(__dirname, '..');
const MACOS_HARNESS_PATH = path.join(ROOT, '.claude/skills/verify-app/helpers/macos-harness.mjs');

async function loadHarness() {
  return import(pathToFileURL(MACOS_HARNESS_PATH).href);
}

function makeFakePng(width, height) {
  const buf = Buffer.alloc(24, 0);
  buf.writeUInt8(0x89, 0);
  buf.write('PNG', 1, 'ascii');
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

describe('verify-app macos-harness (breakpoints, Retina scaling, MD5 freshness, AX selection, CLI)', () => {
  test('defines standard 3-variant breakpoints and parses CLI flags cleanly', async () => {
    const h = await loadHarness();

    deepEq(h.BREAKPOINTS['wide-mac'], { name: 'wide-mac', width: 1040, height: 780, label: 'wide-mac-1040x780' });
    deepEq(h.BREAKPOINTS['wide-ipad'], { name: 'wide-ipad', width: 820, height: 760, label: 'wide-ipad-820x760' });
    deepEq(h.BREAKPOINTS.narrow, { name: 'narrow', width: 420, height: 820, label: 'narrow-420x820' });

    const outDir = path.join(os.tmpdir(), 'mt-mh-test-out');
    const startOpts = h.parseArgs([
      'start', '--out', outDir, '--flavor', 'china', '--auth', 'token-seed',
      '--skip-firstrun', '--unmute', '--volume', '40', '--window-size', '1040,780',
    ]);
    eq(startOpts.cmd, 'start');
    eq(startOpts.flavor, 'china');
    eq(startOpts.auth, 'token-seed');
    eq(startOpts.skipFirstrun, true);
    eq(startOpts.unmute, true);
    eq(startOpts.volume, 40);

    const sweepOpts = h.parseArgs(['sweep-breakpoints', '--out', outDir, '--presets', 'wide-mac,narrow']);
    deepEq(sweepOpts.presets, ['wide-mac', 'narrow']);

    const clickOpts = h.parseArgs(['click', '--out', outDir, '--selector', '#acct', '--delivery', 'foreground']);
    eq(clickOpts.selector, '#acct');
    eq(clickOpts.delivery, 'foreground');
  });

  test('computes Retina screenshot scale, titlebar offset, and DOM/AX click coordinates accurately', async () => {
    const h = await loadHarness();

    const tmpPng = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mt-png-')), 'shot.png');
    try {
      // Exact BEL-371 r10 numbers: 1040x780 logical window -> 1366x1025 screenshot PNG
      fs.writeFileSync(tmpPng, makeFakePng(1366, 1025));
      const dims = h.readPngDimensions(tmpPng);
      deepEq(dims, { width: 1366, height: 1025 });

      const bounds = { x: 100, y: 80, width: 1040, height: 780 };
      const { scaleX, scaleY } = h.computeWindowClickScale(dims, bounds);
      ok(Math.abs(scaleX - 1366 / 1040) < 1e-6);
      ok(Math.abs(scaleY - 1025 / 780) < 1e-6);

      const bridgeOff = h.resolveTitlebarOffset({
        windowBounds: bounds,
        bridgeMetrics: { outerHeight: 780, innerHeight: 748, outerWidth: 1040, innerWidth: 1040 },
      });
      deepEq(bridgeOff, { titlebarH: 32, leftPad: 0, source: 'bridge' });

      const axOff = h.resolveTitlebarOffset({
        windowBounds: bounds,
        elements: [{ role: 'AXWebArea', frame: { x: 100, y: 112, width: 1040, height: 748 } }],
      });
      deepEq(axOff, { titlebarH: 32, leftPad: 0, source: 'ax-webarea' });

      // macOS WKWebView real behavior: window.outerHeight === window.innerHeight (748) while NSWindow height is 780
      const wkWebViewOff = h.resolveTitlebarOffset({
        windowBounds: bounds,
        bridgeMetrics: { outerHeight: 748, innerHeight: 748, outerWidth: 1040, innerWidth: 1040 },
      });
      deepEq(wkWebViewOff, { titlebarH: 32, leftPad: 0, source: 'window-bounds' });

      const px = h.domPointToScreenshotPx({
        domX: 998.2,
        domY: 41.8,
        titlebarH: bridgeOff.titlebarH,
        leftPad: bridgeOff.leftPad,
        scaleX,
        scaleY,
      });
      eq(px.x, 1311);
      eq(px.y, 97);

      const axPt = h.axFrameToScreenshotPx({
        frame: { x: 140, y: 200, width: 80, height: 40 },
        windowBounds: bounds,
        scaleX,
        scaleY,
      });
      eq(axPt.x, Math.round(80 * scaleX));
      eq(axPt.y, Math.round(140 * scaleY));
    } finally {
      fs.rmSync(path.dirname(tmpPng), { recursive: true, force: true });
    }
  });

  test('selects main app window over sharing indicators and auxiliary panels, and identifies temp build paths', async () => {
    const h = await loadHarness();

    const main = h.selectMainAppWindow([
      { window_id: 1, kind: 'window_sharing_indicator', bounds: { x: 0, y: 0, width: 1400, height: 900 }, is_on_screen: true, layer: 0 },
      { window_id: 2, title: 'Status', bounds: { x: 0, y: 0, width: 220, height: 120 }, is_on_screen: true, layer: 0 },
      { window_id: 3, title: 'Overlay', bounds: { x: 0, y: 0, width: 900, height: 120 }, is_on_screen: true, layer: 8 },
      { window_id: 4, title: 'BelliedMonkey Translator', bounds: { x: 120, y: 80, width: 1040, height: 780 }, is_on_screen: true, layer: 0 },
    ]);
    eq(main.window_id, 4);

    eq(h.isTempBuildAppPath('/Users/test/repo/.local/mac-verify-dd/Build/Products/Debug/BelliedMonkey Translator.app'), true);
    eq(h.isTempBuildAppPath('/tmp/mt-dd/BelliedMonkey Translator.app'), true);
    eq(h.isTempBuildAppPath('/Applications/BelliedMonkey Translator.app'), false);
    eq(h.extractBridgePort('http://127.0.0.1:8793'), 8793);
  });

  test('verifies macOS .app byte-exact MD5 freshness against dist-app/', async () => {
    const h = await loadHarness();
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-fresh-'));
    try {
      const distApp = path.join(tmpRoot, 'dist-app');
      const resDir = path.join(tmpRoot, 'Test.app/Contents/Resources');
      fs.mkdirSync(distApp, { recursive: true });
      fs.mkdirSync(path.join(resDir, 'Base.lproj'), { recursive: true });

      fs.writeFileSync(path.join(distApp, 'Main.html'), '<html>main</html>');
      fs.writeFileSync(path.join(distApp, 'Script.js'), 'console.log(1);');
      fs.writeFileSync(path.join(distApp, 'Style.css'), 'body{}');

      fs.writeFileSync(path.join(resDir, 'Base.lproj/Main.html'), '<html>main</html>');
      fs.writeFileSync(path.join(resDir, 'Script.js'), 'console.log(1);');
      fs.writeFileSync(path.join(resDir, 'Style.css'), 'body{}');

      const pass = h.checkMacAppFreshness({ root: tmpRoot, appPath: path.join(tmpRoot, 'Test.app'), flavor: 'global' });
      eq(pass.ok, true);
      eq(pass.checks.length, 3);
      eq(pass.checks[0].srcMd5, crypto.createHash('md5').update('<html>main</html>').digest('hex').slice(0, 8));

      fs.writeFileSync(path.join(resDir, 'Script.js'), 'console.log(2);');
      const stale = h.checkMacAppFreshness({ root: tmpRoot, appPath: path.join(tmpRoot, 'Test.app'), flavor: 'global' });
      eq(stale.ok, false);
      match(stale.bad[0], /Script\.js MD5 mismatch/);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test('supports --help CLI output and fails cleanly on invalid arguments without mutating host', () => {
    const cleanEnv = { ...process.env };
    delete cleanEnv.NODE_OPTIONS;

    const helpRes = spawnSync(process.execPath, [MACOS_HARNESS_PATH, '--help'], { encoding: 'utf8', env: cleanEnv });
    eq(helpRes.status, 0);
    match(helpRes.stdout, /sweep-breakpoints/);
    match(helpRes.stdout, /1040x780/);
    match(helpRes.stdout, /lsregister -u/);

    const badRes = spawnSync(process.execPath, [MACOS_HARNESS_PATH, 'resize', '--out', '/tmp/x', '--preset', 'bogus'], {
      encoding: 'utf8',
      env: cleanEnv,
    });
    eq(badRes.status, 1);
    match(badRes.stderr, /Invalid --preset/);

    const badComboRes = spawnSync(process.execPath, [MACOS_HARNESS_PATH, 'click', '--out', '/tmp/x', '--token', '1:2', '--delivery', 'foreground'], {
      encoding: 'utf8',
      env: cleanEnv,
    });
    eq(badComboRes.status, 1);
    match(badComboRes.stderr, /--token uses AX element_token and cannot combine with --delivery foreground/);
  });
});
