// test/mac-dmg-release.test.js — BEL-423 国际版 macOS Developer ID 直装 DMG 门禁、
// 构建脚本契约、sync --direct-macos 往返隔离、与 Apple Web OAuth 路由单测。
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { describe, test, loadSrc, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const RG = require('../scripts/lib/release-gate.js');
const DMG_LAYOUT = require('../scripts/lib/mac-dmg-layout.js');
const SYNC = require('../scripts/sync-app-assets.js');
const DMG_BUILD = require('../scripts/build-mac-dmg.js');
const Shell = loadSrc('src/app/shell-model.js', 'Shell', { URL }).Shell;

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (payload) => `x.${b64(payload)}.y`;
const INTL_URL = 'https://abcdefgh.supabase.co';
const INTL_KEY = jwt({ role: 'anon', ref: 'abcdefgh' });

function tmpdir(prefix = 'mt-dmg-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function plistXml(dict) {
  const body = Object.entries(dict).map(([k, v]) => {
    if (Array.isArray(v)) {
      return `\t<key>${k}</key>\n\t<array>\n${v.map((x) => `\t\t<string>${x}</string>`).join('\n')}\n\t</array>`;
    }
    return `\t<key>${k}</key>\n\t<string>${v}</string>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n${body}\n</dict>\n</plist>\n`;
}

// 构造一棵完整的合成 macOS Direct DMG 挂载根目录，供正例与逐项变异证伪共用。
function createSyntheticDmgTree(root, overrides = {}) {
  const version = overrides.version || '1.23.7';
  const app = path.join(root, RG.MAC_APP_NAME);
  const appContents = path.join(app, 'Contents');
  const appRes = path.join(appContents, 'Resources');
  const baseLproj = path.join(appRes, 'Base.lproj');
  const appMacOS = path.join(appContents, 'MacOS');
  const appex = path.join(appContents, 'PlugIns', RG.MAC_EXT_NAME);
  const extContents = path.join(appex, 'Contents');
  const extRes = path.join(extContents, 'Resources');
  const extLearn = path.join(extRes, 'learn');
  const extContent = path.join(extRes, 'content');

  for (const d of [baseLproj, appMacOS, extLearn, extContent]) fs.mkdirSync(d, { recursive: true });
  if (overrides.appsSymlink !== false) {
    fs.symlinkSync(overrides.appsSymlinkTarget || '/Applications', path.join(root, 'Applications'));
  }
  if (overrides.dsStore !== false) {
    const dsBuf = overrides.dsStoreBytes || DMG_LAYOUT.buildDsStoreBuffer([]);
    fs.writeFileSync(path.join(root, DMG_LAYOUT.DS_STORE_FILE_NAME), dsBuf);
  }
  if (overrides.bgTiff !== false) {
    fs.writeFileSync(path.join(root, DMG_LAYOUT.BG_FILE_NAME), Buffer.alloc(2048, 0x4d));
  }

  fs.writeFileSync(path.join(appMacOS, 'BelliedMonkey Translator'), 'binary');
  fs.writeFileSync(path.join(baseLproj, 'Main.html'), 'x'.repeat(overrides.mainHtmlBytes != null ? overrides.mainHtmlBytes : 24000));

  const appInfo = Object.assign({
    CFBundleIdentifier: RG.MAC_APP_BUNDLE_ID,
    CFBundleShortVersionString: version,
    MTDistributionChannel: 'direct',
  }, overrides.appPlist || {});
  if (overrides.omitDirectChannel) delete appInfo.MTDistributionChannel;
  fs.writeFileSync(path.join(appContents, 'Info.plist'), plistXml(appInfo));

  if (!overrides.omitHostBackend) {
    const url = overrides.hostBackendUrl || INTL_URL;
    const key = overrides.hostBackendKey || INTL_KEY;
    fs.writeFileSync(path.join(appRes, 'Script.js'),
      `var MT_BACKEND = {\n  url: '${url}',\n  previousUrl: 'https://backend.invalid',\n  anonKey: '${key}',\n};\n`);
  }

  const extInfo = Object.assign({
    CFBundleIdentifier: RG.MAC_EXT_BUNDLE_ID,
    CFBundleShortVersionString: overrides.extPlistVersion || version,
  }, overrides.extPlist || {});
  fs.writeFileSync(path.join(extContents, 'Info.plist'), plistXml(extInfo));

  fs.writeFileSync(path.join(extRes, 'manifest.json'), JSON.stringify({
    name: 'BelliedMonkey Translator',
    version: overrides.manifestVersion || version,
  }));

  if (!overrides.omitExtBackend) {
    const url = overrides.extBackendUrl || INTL_URL;
    const key = overrides.extBackendKey || INTL_KEY;
    fs.writeFileSync(path.join(extLearn, 'backend.config.js'),
      `var MT_BACKEND = {\n  url: '${url}',\n  previousUrl: 'https://backend.invalid',\n  anonKey: '${key}',\n};\n`);
  }

  const i18nDict = overrides.i18nDict || { en: { hello: 'Hello world' }, zh_CN: { hello: '你好世界' } };
  fs.writeFileSync(path.join(extContent, 'i18n-messages.js'),
    `window.MT_I18N_MESSAGES = ${JSON.stringify(i18nDict)};\n`);

  if (overrides.danglingSymlink) {
    fs.symlinkSync('/nonexistent/target/file', path.join(appRes, 'broken-link'));
  }
  return app;
}

function makeMacToolStubs(overrides = {}) {
  const calls = [];
  const defaultEntitlements = `<?xml version="1.0"?><plist><dict>
    <key>com.apple.security.app-sandbox</key><true/>
    <key>com.apple.security.device.audio-input</key><true/>
    <key>com.apple.security.network.client</key><true/>
  </dict></plist>`;
  const execFileSync = (bin, args) => {
    calls.push([bin, ...args]);
    if (bin === 'hdiutil' && args[0] === 'attach') {
      const mp = args[args.indexOf('-mountpoint') + 1];
      if (overrides.populateMount) overrides.populateMount(mp);
      return '';
    }
    if (bin === 'hdiutil' && args[0] === 'detach') return '';
    if (bin === 'lipo') return overrides.lipoOut !== undefined ? overrides.lipoOut : 'x86_64 arm64\n';
    if (bin === 'codesign' && args[0] === '--verify') {
      if (overrides.codesignVerifyFail) throw new Error('invalid signature');
      return '';
    }
    if (bin === 'codesign' && args[0] === '-d') {
      return overrides.entitlementsOut !== undefined ? overrides.entitlementsOut : defaultEntitlements;
    }
    if (bin === 'xcrun' && args[0] === 'stapler') {
      if (overrides.staplerFail) throw new Error('The validate action failed');
      return 'The validate action worked!\n';
    }
    if (bin === 'spctl') {
      if (overrides.spctlFail) throw new Error('rejected');
      return 'accepted\nsource=Notarized Developer ID\n';
    }
    throw new Error(`unexpected tool invocation: ${bin} ${args.join(' ')}`);
  };
  return { execFileSync, calls };
}

describe('BEL-423 直装版 Apple Web OAuth 与非 MAS 原生兜底', () => {
  test('isDirectMacDist 只认 __mtDistributionChannel === direct', () => {
    eq(Shell.isDirectMacDist({ __mtDistributionChannel: 'direct' }), true);
    eq(Shell.isDirectMacDist({ __mtDistributionChannel: 'mas' }), false);
    eq(Shell.isDirectMacDist({}), false);
    eq(Shell.isDirectMacDist(null), false);
  });

  test('createGoogleAuthFlow 支持 provider=apple 并正确归因 auth_ok / diag / fail', async () => {
    const notes = [];
    const diag = [];
    const oks = [];
    const flow = Shell.createGoogleAuthFlow({
      learnAuth: { completeProviderSignIn: async () => ({ userId: 'u-apple' }) },
      show: async () => {},
      doSync: async () => {},
      noteNative: (err, p) => notes.push(['native', p, err]),
      notePostLogin: (err, p) => notes.push(['post_login', p, err]),
      noteAuthOk: (s, p) => oks.push([p, s.userId]),
      diag: (r, p) => diag.push([p, r.error || 'ok']),
    });
    flow.begin('apple');
    eq(flow.provider(), 'apple');
    await flow.finish({ code: 'apple-code-1' });
    eq(JSON.stringify(oks), JSON.stringify([['apple', 'u-apple']]));
    eq(JSON.stringify(diag), JSON.stringify([['apple', 'ok']]));

    // 默认仍归因 google（不破坏既有行为）
    flow.begin();
    eq(flow.provider(), 'google');
    await flow.finish({ error: 'post_failed' });
    eq(JSON.stringify(notes), JSON.stringify([['native', 'google', 'post_failed']]));
  });

  test('shell-model.js 在直装版走 providerSignInUrl(apple) + MTWebAuth，MAS/iOS 原生路径不变', () => {
    const shell = fs.readFileSync(path.join(ROOT, 'src/app/shell-model.js'), 'utf8');
    const startFn = shell.slice(shell.indexOf('function startAppleSignIn()'),
      shell.indexOf('// macOS now opens the default browser'));
    ok(/if \(isDirectMacDist\(\)\)/.test(startFn), 'startAppleSignIn 缺少直装版分支');
    ok(/LearnAuth\.providerSignInUrl\('apple', scheme \+ ':\/\/auth'\)/.test(startFn), '直装版没有走 Apple Web OAuth URL');
    ok(/googleFlow\.begin\('apple'\)/.test(startFn), '直装版没有用 provider=apple 启动 OAuth 流程');
    ok(/mtAppleSignIn\.postMessage\(\{ url, scheme \}\)/.test(startFn), '直装版没有交给 MTWebAuth');
    ok(/mtAppleSignIn\.postMessage\(\{\}\)/.test(startFn), '原生 MAS/iOS Apple 登录路径丢失');
  });

  test('Swift 原生桥与 entitlements 契约完整（不破坏 MAS）', () => {
    const appleSwift = fs.readFileSync(path.join(ROOT, 'app/native/apple-signin-bridge.swift'), 'utf8');
    const reviewSwift = fs.readFileSync(path.join(ROOT, 'app/native/review-bridge.swift'), 'utf8');
    const directEnt = fs.readFileSync(path.join(ROOT, 'app/native/entitlements/macos-app-direct.entitlements'), 'utf8');
    const masEnt = fs.readFileSync(path.join(ROOT, 'app/native/entitlements/macos-app.entitlements'), 'utf8');

    eq((appleSwift.match(/window\.__mtDistributionChannel = 'direct'/g) || []).length, 1,
      '__mtDistributionChannel 注入应恰好出现在 MTAppleSignIn.attach 一处');
    ok(/MTDistributionChannel/.test(reviewSwift) && /== "direct"/.test(reviewSwift),
      'review-bridge.swift 缺少直装版 SKStoreReviewController 跳过保护');
    const directEntBody = directEnt.replace(/<!--[\s\S]*?-->/g, '');
    ok(/<dict\s*\/>/.test(directEntBody) && !/applesignin/.test(directEntBody),
      'macos-app-direct.entitlements 不得携带 com.apple.developer.applesignin');
    ok(/com\.apple\.developer\.applesignin/.test(masEnt),
      'MAS 版 macos-app.entitlements 不得被改动');
  });
});

describe('BEL-423 sync-app-assets --direct-macos 往返隔离', () => {
  test('directMacos 只改国际版 macOS App；恢复默认 sync 后干净还原 MAS 配置', () => {
    const root = tmpdir('mt-sync-direct-');
    try {
      const appRoot = path.join(root, 'safari-project', 'BelliedMonkey Translator');
      const shared = path.join(appRoot, 'Shared (App)');
      const iosDir = path.join(appRoot, 'iOS (App)');
      const macDir = path.join(appRoot, 'macOS (App)');
      const projDir = path.join(appRoot, 'BelliedMonkey Translator.xcodeproj');
      for (const d of [shared, iosDir, macDir, projDir]) fs.mkdirSync(d, { recursive: true });

      const basePlist = '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n</dict>\n</plist>\n';
      fs.writeFileSync(path.join(iosDir, 'Info.plist'), basePlist);
      fs.writeFileSync(path.join(macDir, 'Info.plist'), basePlist);
      fs.writeFileSync(path.join(projDir, 'project.pbxproj'), [
        '/* test pbxproj */',
        'PRODUCT_BUNDLE_IDENTIFIER = com.belliedmonkeytranslator;',
        'INFOPLIST_FILE = "iOS (App)/Info.plist";',
        'INFOPLIST_FILE = "macOS (App)/Info.plist";',
      ].join('\n'));

      // 1. Direct mode
      SYNC.patchInfoPlists(shared, { directMacos: true });
      SYNC.patchEntitlements(shared, { directMacos: true });
      const macPlistDirect = fs.readFileSync(path.join(macDir, 'Info.plist'), 'utf8');
      const iosPlistDirect = fs.readFileSync(path.join(iosDir, 'Info.plist'), 'utf8');
      const pbxDirect = fs.readFileSync(path.join(projDir, 'project.pbxproj'), 'utf8');
      ok(macPlistDirect.includes('<key>MTDistributionChannel</key>') && macPlistDirect.includes('<string>direct</string>'),
        'macOS Info.plist 没写 MTDistributionChannel=direct');
      ok(!iosPlistDirect.includes('MTDistributionChannel'), 'iOS Info.plist 不得写入 MTDistributionChannel');
      ok(pbxDirect.includes('CODE_SIGN_ENTITLEMENTS = "Shared (App)/macos-app-direct.entitlements";'),
        'macOS target 未切到 macos-app-direct.entitlements');
      ok(pbxDirect.includes('CODE_SIGN_ENTITLEMENTS = "Shared (App)/ios-app.entitlements";'),
        'iOS target entitlements 被误改');

      // 2. Restore MAS mode (default)
      SYNC.patchInfoPlists(shared);
      SYNC.patchEntitlements(shared);
      const macPlistMas = fs.readFileSync(path.join(macDir, 'Info.plist'), 'utf8');
      const pbxMas = fs.readFileSync(path.join(projDir, 'project.pbxproj'), 'utf8');
      ok(!macPlistMas.includes('MTDistributionChannel'), '恢复默认 MAS 模式后残留 MTDistributionChannel');
      ok(pbxMas.includes('CODE_SIGN_ENTITLEMENTS = "Shared (App)/macos-app.entitlements";'),
        '恢复默认 MAS 模式后未还原 macos-app.entitlements');
      ok(!pbxMas.includes('macos-app-direct.entitlements'), '恢复 MAS 后残留 direct entitlements 引用');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('BEL-423 release-gate .dmg 挂载清理与全项变异证伪', () => {
  test('checkBackendInjected 支持 .dmg，且成功/失败都保证调用 hdiutil detach', () => {
    const dir = tmpdir('mt-dmg-gate-');
    const fakeDmg = path.join(dir, RG.MAC_DMG_ASSET_NAME);
    fs.writeFileSync(fakeDmg, 'fake-dmg-bytes');
    try {
      // 正例：真实国际后端通过，且 detach 被调用
      const goodStub = makeMacToolStubs({ populateMount: (mp) => createSyntheticDmgTree(mp) });
      const good = RG.checkBackendInjected({ artifact: fakeDmg, flavor: 'intl', _deps: goodStub });
      ok(good.ok, good.violations.join('\n'));
      eq(good.targets.length, 2);
      ok(goodStub.calls.some((c) => c[0] === 'hdiutil' && c[1] === 'attach'), '未调 hdiutil attach');
      ok(goodStub.calls.some((c) => c[0] === 'hdiutil' && c[1] === 'detach'), '未调 hdiutil detach');

      // 变异证伪：占位后端 .invalid 必须拦红，且 detach 仍被调用
      const badStub = makeMacToolStubs({
        populateMount: (mp) => createSyntheticDmgTree(mp, { hostBackendUrl: 'https://backend.invalid' }),
      });
      const bad = RG.checkBackendInjected({ artifact: fakeDmg, flavor: 'intl', _deps: badStub });
      ok(!bad.ok, '占位后端 .dmg 竟被放行');
      ok(bad.violations.some((v) => /url still points at \.invalid/.test(v)), bad.violations.join('\n'));
      ok(badStub.calls.some((c) => c[0] === 'hdiutil' && c[1] === 'detach'), '失败路径漏调 hdiutil detach');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('inspectMacDmg 完整合规 DMG 通过，且每一种关键缺陷变异均当场拦红', () => {
    const dir = tmpdir('mt-dmg-inspect-');
    const fakeDmg = path.join(dir, RG.MAC_DMG_ASSET_NAME);
    fs.writeFileSync(fakeDmg, 'fake-dmg');

    const runCase = (treeOverrides, stubOverrides, opts = {}) => {
      const stub = makeMacToolStubs(Object.assign({
        populateMount: (mp) => createSyntheticDmgTree(mp, treeOverrides),
      }, stubOverrides || {}));
      const res = RG.inspectMacDmg(Object.assign({
        dmgPath: fakeDmg,
        expectedVersion: '1.23.7',
        requireNotarized: true,
        _deps: stub,
      }, opts));
      ok(stub.calls.some((c) => c[0] === 'hdiutil' && c[1] === 'detach'), '未保证 hdiutil detach');
      return { res, stub };
    };

    try {
      // 0. 完整正例通过
      const pass = runCase({});
      ok(pass.res.ok, pass.res.violations.join('\n'));
      eq(pass.res.version, '1.23.7');
      eq(pass.res.bundleId, RG.MAC_APP_BUNDLE_ID);

      // 1. 逐项变异证伪
      const mutations = [
        ['占位后端 .invalid', { extBackendUrl: 'https://backend.invalid' }, {}, /url still points at \.invalid/],
        ['缺少扩展 backend.config.js', { omitExtBackend: true }, {}, /expected >=2 MT_BACKEND targets/],
        ['979B 模板 Main.html', { mainHtmlBytes: 979 }, {}, /Main\.html too small/],
        ['缺少 MTDistributionChannel=direct', { omitDirectChannel: true }, {}, /MTDistributionChannel/],
        ['中国版 bundle id 混入国际 DMG', { appPlist: { CFBundleIdentifier: 'com.belliedmonkeytranslator.cn' } }, {}, /CFBundleIdentifier/],
        ['manifest.json 版本与 tag 漂移', { manifestVersion: '1.23.6' }, {}, /manifest\.json version/],
        ['macOS 错带 UIBackgroundModes', { appPlist: { UIBackgroundModes: ['audio'] } }, {}, /UIBackgroundModes/],
        ['i18n-messages.js 残留 markdown 星号', { i18nDict: { zh_CN: { bad: '这里有 **粗体** 星号' } } }, {}, /markdown markup/],
        ['.app 内存在悬空符号链接', { danglingSymlink: true }, {}, /broken symlink/],
        ['DMG 根缺 /Applications 拖入软链', { appsSymlink: false }, {}, /Applications symlink/],
        ['DMG 根缺 .DS_Store（Finder 视图未锁定）', { dsStore: false }, {}, /\.DS_Store/],
        ['DMG 根 .DS_Store 魔数损坏', { dsStoreBytes: Buffer.from('not-a-ds-store') }, {}, /\.DS_Store/],
        ['DMG 根缺 Retina .background.tiff', { bgTiff: false }, {}, /\.background\.tiff/],
        ['非 Universal 单架构二进制', {}, { lipoOut: 'arm64\n' }, /Universal binary/],
        ['缺少 App Sandbox 权限', {}, { entitlementsOut: '<plist><dict><key>com.apple.security.network.client</key><true/></dict></plist>' }, /app-sandbox/],
        ['直装版错带 applesignin 受限权限', {}, { entitlementsOut: '<plist><dict><key>com.apple.security.app-sandbox</key><true/><key>com.apple.security.device.audio-input</key><true/><key>com.apple.security.network.client</key><true/><key>com.apple.developer.applesignin</key><array/></dict></plist>' }, /applesignin/],
        ['stapler validate 失败', {}, { staplerFail: true }, /stapler validate/],
        ['spctl Gatekeeper 拒绝', {}, { spctlFail: true }, /spctl/],
      ];

      for (const [label, treeOv, stubOv, re] of mutations) {
        const { res } = runCase(treeOv, stubOv);
        ok(!res.ok, `变异「${label}」竟未拦红`);
        ok(res.violations.some((v) => re.test(v)),
          `变异「${label}」报错不匹配 ${re}，实际：\n${res.violations.join('\n')}`);
      }

      // 2. 本地未公证模式（requireSigned: true, requireNotarized: false）跳过 stapler/spctl 但仍查签名与架构
      const localSigned = runCase({}, { staplerFail: true, spctlFail: true }, { requireSigned: true, requireNotarized: false });
      ok(localSigned.res.ok, localSigned.res.violations.join('\n'));
      const localBadArch = runCase({}, { lipoOut: 'x86_64\n' }, { requireSigned: true, requireNotarized: false });
      ok(!localBadArch.res.ok, '本地未公证模式漏查 Universal 架构');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('BEL-423 build-mac-dmg.js 资产契约与安全门禁', () => {
  test('固定资产名契约与 sha256 格式', () => {
    eq(RG.MAC_DMG_ASSET_NAME, 'belliedmonkey-translator-macos.dmg');
    eq(RG.MAC_DMG_SHA_ASSET_NAME, 'belliedmonkey-translator-macos.dmg.sha256');
    const hex = 'a'.repeat(64);
    eq(DMG_BUILD.formatSha256Line(hex), `${hex}  belliedmonkey-translator-macos.dmg\n`);
    let threw = false;
    try { DMG_BUILD.formatSha256Line('not-a-hash'); } catch (_) { threw = true; }
    ok(threw, '非法 sha256 未抛错');
  });

  test('拒绝 MT_ALLOW_PLACEHOLDER_BACKEND=1 与 MARKETING_VERSION', () => {
    let err1 = '';
    try { DMG_BUILD.assertBuildEnvSafe({ MT_ALLOW_PLACEHOLDER_BACKEND: '1' }); } catch (e) { err1 = e.message; }
    ok(/MT_ALLOW_PLACEHOLDER_BACKEND=1/.test(err1), '未拒绝占位逃生阀');

    let err2 = '';
    try { DMG_BUILD.assertBuildEnvSafe({ MARKETING_VERSION: '9.9.9' }); } catch (e) { err2 = e.message; }
    ok(/MARKETING_VERSION/.test(err2), '未拒绝 MARKETING_VERSION');

    DMG_BUILD.assertBuildEnvSafe({});
  });

  test('ExportOptions plist 为 developer-id + manual + 双 bundle id 显式映射', () => {
    const xml = DMG_BUILD.buildExportOptionsPlist({
      teamId: 'ABCDE12345',
      appProfile: 'App Direct Profile',
      extProfile: 'Ext Direct Profile',
    });
    ok(xml.includes('<string>developer-id</string>'), 'method 不是 developer-id');
    ok(xml.includes('<string>manual</string>'), 'signingStyle 不是 manual');
    ok(xml.includes('<string>Developer ID Application</string>'), '缺少 Developer ID Application');
    ok(xml.includes(`<key>${RG.MAC_APP_BUNDLE_ID}</key>`) && xml.includes('<string>App Direct Profile</string>'));
    ok(xml.includes(`<key>${RG.MAC_EXT_BUNDLE_ID}</key>`) && xml.includes('<string>Ext Direct Profile</string>'));
  });

  test('extractDeveloperIdInfo 仅提取 Developer ID Application 证书与 Team ID', () => {
    const sample = [
      '  1) 0000000000000000000000000000000000000001 "Apple Development: Test User (1111111111)"',
      '  2) 0000000000000000000000000000000000000002 "Developer ID Application: Test User (ABCDE12345)"',
      '     2 valid identities found',
    ].join('\n');
    const info = DMG_BUILD.extractDeveloperIdInfo(sample);
    ok(info && info.teamId === 'ABCDE12345', 'Team ID 提取错误');
    eq(info.identity, 'Developer ID Application: Test User (ABCDE12345)');
    eq(DMG_BUILD.extractDeveloperIdInfo('  1) 0000 "Apple Distribution: Test (1111111111)"'), null);
  });
});

describe('BEL-432 HFS+ DMG 布局、Carbon Alias v2 与纯 JS .DS_Store 契约', () => {
  test('buildHfsAliasV2 生成合法 HFS+ Carbon Alias v2 记录并校验入参边界', () => {
    const alias = DMG_LAYOUT.buildHfsAliasV2({
      volName: 'BelliedMonkey Translator',
      volCreatedAt: new Date('2026-12-17T10:00:00Z'),
      fileName: '.background.tiff',
      fileInode: 42,
      fileCreatedAt: new Date('2026-12-17T10:00:01Z'),
    });
    eq(alias.readUInt16BE(4), alias.length, 'alias record size 字段不匹配总长度');
    eq(alias.readUInt16BE(6), 2, 'alias version 应为 2');
    eq(alias.subarray(42, 44).toString('ascii'), 'H+', 'filesystem signature 应为 H+');
    eq(alias.readUInt32BE(46), 2, 'parent CNID 应为根目录 2');
    eq(alias.readUInt32BE(114), 42, 'file CNID 不匹配');
    ok(alias.includes(Buffer.from('BelliedMonkey Translator:.background.tiff', 'utf8')), '缺少 Carbon HFS 路径 TLV');
    ok(alias.includes(Buffer.from('/.background.tiff', 'utf8')), '缺少 POSIX 相对路径 TLV');
    eq(alias.readInt16BE(alias.length - 4), -1, '缺少 -1 结束标记');

    let badVol = false;
    try {
      DMG_LAYOUT.buildHfsAliasV2({ volName: 'x'.repeat(28), fileName: 'a', fileInode: 10 });
    } catch (_) { badVol = true; }
    ok(badVol, '超长 HFS+ 卷名 (>27B) 未抛错');

    let badIno = false;
    try {
      DMG_LAYOUT.buildHfsAliasV2({ volName: 'Vol', fileName: 'a', fileInode: 0 });
    } catch (_) { badIno = true; }
    ok(badIno, '非法 fileInode 未抛错');
  });

  test('buildDmgDsStore 产出 16388B Bud1 B-tree，锁定 660×400 图标视图且左 App → 右 Applications', () => {
    const plistCalls = [];
    const ds = DMG_LAYOUT.buildDmgDsStore({
      volName: DMG_LAYOUT.DEFAULT_VOL_NAME,
      appName: RG.MAC_APP_NAME,
      volCreatedAt: new Date('2026-12-17T10:00:00Z'),
      bgInode: 25,
      bgCreatedAt: new Date('2026-12-17T10:00:00Z'),
      _deps: {
        xmlPlistToBinary: (xml) => {
          plistCalls.push(xml);
          return Buffer.from(xml, 'utf8');
        },
      },
    });
    eq(ds.length, 4 + 16384, '.DS_Store 固定文件大小应为 16388 字节');
    ok(DMG_LAYOUT.isValidDsStoreHeader(ds), '.DS_Store 头部魔数不合法');
    ok(!DMG_LAYOUT.isValidDsStoreHeader(Buffer.from('short')), '短数据被误判为合法 .DS_Store');

    // DSDB superblock at file offset 4 + 0x20, leaf node at 4 + 0x1000
    eq(ds.readUInt32BE(4 + 0x20 + 8), 6, 'DSDB 记录总数应为 6');
    eq(ds.readUInt32BE(4 + 0x1000 + 4), 6, 'leaf 节点记录数应为 6');
    for (const tag of ['bwsp', 'icvp', 'vSrn', 'vstl', 'icnv', 'Iloc']) {
      ok(ds.includes(Buffer.from(tag, 'ascii')), `.DS_Store 缺少结构字段 ${tag}`);
    }

    eq(plistCalls.length, 2, '应分别序列化 bwsp 与 icvp 两个 plist');
    const [bwspXml, icvpXml] = plistCalls;
    ok(bwspXml.includes('{{120, 140}, {660, 400}}'), 'bwsp 窗口尺寸应锁定 660×400');
    ok(bwspXml.includes('<key>ShowSidebar</key><false/>') && bwspXml.includes('<key>ShowToolbar</key><false/>'),
      'bwsp 未隐藏侧边栏/工具栏');
    ok(icvpXml.includes('<key>arrangeBy</key><string>none</string>'), 'icvp 未设置 arrangeBy=none');
    ok(icvpXml.includes('<key>iconSize</key><real>128.0</real>'), 'icvp 图标尺寸应为 128px');
    ok(icvpXml.includes('<key>backgroundImageAlias</key>') && icvpXml.includes('<key>backgroundType</key><integer>2</integer>'),
      'icvp 缺少 Carbon Alias 背景图配置');
    ok(DMG_LAYOUT.DEFAULT_LAYOUT.appPos.x < DMG_LAYOUT.DEFAULT_LAYOUT.appsPos.x,
      '布局坐标应为左 App → 右 Applications');
  });

  test('computeHfsResizeMiB 动态预留 HFS+ 元数据余量', () => {
    eq(DMG_LAYOUT.computeHfsResizeMiB(5 * 1024 * 1024), 80);
    ok(DMG_LAYOUT.computeHfsResizeMiB(80 * 1024 * 1024) >= 120);
    ok(DMG_LAYOUT.computeHfsResizeMiB(200 * 1024 * 1024) >= 270);
  });

  test('assembleHfsDmg 走 HFS+ 无头链路：xattr 早于 SetFile -a C，失败仍必 detach，且零 AppleScript', () => {
    const dir = tmpdir('mt-hfs-assemble-');
    try {
      const fakeApp = path.join(dir, RG.MAC_APP_NAME);
      fs.mkdirSync(path.join(fakeApp, 'Contents', 'Resources'), { recursive: true });
      fs.writeFileSync(path.join(fakeApp, 'Contents', 'Resources', 'AppIcon.icns'), 'fake-icns');
      const outDmg = path.join(dir, RG.MAC_DMG_ASSET_NAME);

      const runAssemble = ({ failCodesignVerify = false } = {}) => {
        const calls = [];
        const stubDeps = {
          generateDmgBackgroundTiff: (p) => {
            calls.push(['genBg', path.basename(p)]);
            fs.writeFileSync(p, Buffer.alloc(2048, 0x4d));
          },
          xmlPlistToBinary: (xml) => Buffer.from(xml, 'utf8'),
          execFileSync: (bin, args) => {
            calls.push([bin, ...args]);
            if (bin === 'ditto') {
              fs.mkdirSync(args[args.length - 1], { recursive: true });
            } else if (bin === 'hdiutil' && args[0] === 'attach') {
              const mp = args[args.indexOf('-mountpoint') + 1];
              fs.mkdirSync(path.join(mp, RG.MAC_APP_NAME), { recursive: true });
              fs.writeFileSync(path.join(mp, DMG_LAYOUT.BG_FILE_NAME), Buffer.alloc(2048, 0x4d));
            } else if (bin === 'hdiutil' && args[0] === 'convert') {
              const out = args[args.indexOf('-o') + 1];
              fs.writeFileSync(out, 'udzo-bytes');
            } else if (bin === 'codesign' && args[0] === '--verify' && failCodesignVerify) {
              throw new Error('codesign verify failed');
            }
            return '';
          },
          spawnSync: (bin, args) => {
            calls.push([bin, ...args]);
            return { status: 0 };
          },
        };
        let err = null;
        try {
          DMG_LAYOUT.assembleHfsDmg({
            appPath: fakeApp,
            outDmg,
            signIdentity: 'Developer ID Application: Test (ABCDE12345)',
            _deps: stubDeps,
          });
        } catch (e) { err = e; }
        return { calls, err };
      };

      // 正例：完整顺序与零弹窗契约
      const good = runAssemble();
      eq(good.err, null, good.err && good.err.message);
      const createCall = good.calls.find((c) => c[0] === 'hdiutil' && c[1] === 'create');
      ok(createCall && createCall.includes('HFS+') && createCall.includes('UDRW'), '未使用 HFS+ UDRW 创建镜像');
      const xattrIdx = good.calls.findIndex((c) => c[0] === 'xattr' && c[1] === '-cr');
      const setCIdx = good.calls.findIndex((c) => c[0] === 'SetFile' && c[2] === 'C');
      const detachIdx = good.calls.findIndex((c) => c[0] === 'hdiutil' && c[1] === 'detach');
      const convertIdx = good.calls.findIndex((c) => c[0] === 'hdiutil' && c[1] === 'convert');
      const signIdx = good.calls.findIndex((c) => c[0] === 'codesign' && c[1] === '--force');
      ok(xattrIdx >= 0 && setCIdx > xattrIdx, 'xattr -cr 必须在 SetFile -a C 之前执行，否则会擦掉卷图标标志');
      ok(detachIdx > setCIdx && convertIdx > detachIdx && signIdx > convertIdx, '挂载/卸载/压缩/签名顺序不对');

      // 失败路径：codesign --verify 失败时仍必须 hdiutil detach
      const bad = runAssemble({ failCodesignVerify: true });
      ok(bad.err && /codesign verify failed/.test(bad.err.message), '未透传 codesign 失败');
      ok(bad.calls.some((c) => c[0] === 'hdiutil' && c[1] === 'detach'), '异常路径漏调 hdiutil detach');

      // 源码禁令：严禁任何 Finder AppleScript（避免 Automation TCC 弹窗卡死）
      const layoutSrc = fs.readFileSync(path.join(ROOT, 'scripts/lib/mac-dmg-layout.js'), 'utf8');
      const buildSrc = fs.readFileSync(path.join(ROOT, 'scripts/build-mac-dmg.js'), 'utf8');
      ok(!/osascript|tell application "Finder"/.test(layoutSrc.replace(/\/\/[^\n]*/g, '')),
        'mac-dmg-layout.js 不得包含 osascript / Finder AppleScript');
      ok(!/osascript|tell application "Finder"/.test(buildSrc.replace(/\/\/[^\n]*/g, '')),
        'build-mac-dmg.js 不得包含 osascript / Finder AppleScript');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
