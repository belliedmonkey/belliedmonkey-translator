'use strict';
// test/bel455-ba-preload.test.js — BEL-455 零摩擦预装（Apple Background Assets + 包内预装 + Mac DMG 预装）门禁
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');
const { describe, test, eq, ok } = require('./harness.js');

const ROOT = path.join(__dirname, '..');
const { buildBaManifest, DEFAULT_MAX_TOTAL_BYTES } = require(path.join(ROOT, 'scripts', 'gen-ba-manifest.js'));
const SYNC = require(path.join(ROOT, 'scripts', 'sync-app-assets.js'));
const DMG = require(path.join(ROOT, 'scripts', 'build-mac-dmg.js'));

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('BEL-455 · Background Assets 清单生成与合规隔离', () => {
  test('global 与 china 清单严格分域且零第三方上游主机（BAN-22）', () => {
    const g = buildBaManifest('global');
    const c = buildBaManifest('china');
    eq(g.schemaVersion, 1);
    eq(c.schemaVersion, 1);
    eq(g.flavor, 'global');
    eq(c.flavor, 'china');
    eq(g.relayHost, 'api.belliedmonkey.cc');
    eq(c.relayHost, 'api.belliedmonkey.com');
    ok(g.assets.length >= 3, '应至少包含 Pack A + VAD + Smart Turn');
    eq(g.assets.length, c.assets.length, '双端预装条目数量应对称');
    ok(g.totalBytes <= DEFAULT_MAX_TOTAL_BYTES, '总预装体积不超过 220 MiB 预算');
    for (const a of g.assets) {
      ok(a.url.startsWith('https://api.belliedmonkey.cc/models/'), `global URL 漂移: ${a.url}`);
      ok(/^[0-9a-f]{64}$/.test(a.sha256), `sha256 非法: ${a.sha256}`);
      ok(a.size > 0, `size 非法: ${a.size}`);
    }
    for (const a of c.assets) {
      ok(a.url.startsWith('https://api.belliedmonkey.com/models/'), `china URL 漂移: ${a.url}`);
      ok(!a.url.includes('belliedmonkey.cc'), 'china 清单不得含 .cc 域名');
      ok(!/huggingface|github|modelscope|supabase/i.test(a.url), `china 清单泄露上游域: ${a.url}`);
    }
  });
});

describe('BEL-455 · BA_EXT_SPEC 规格、entitlements 与 Host Info.plist 隔离', () => {
  test('BA_EXT_SPEC needle 长度与现有扩展严格不碰撞，且采用 ExtensionKit 扩展点', () => {
    const lens = [SYNC.WIDGET_SPEC.needle.length, SYNC.TRANSLATE_EXT_SPEC.needle.length, SYNC.BA_EXT_SPEC.needle.length];
    eq(new Set(lens).size, 3, `needle 长度碰撞导致 pbxproj ID 冲突: ${lens.join(',')}`);
    eq(SYNC.BA_EXT_SPEC.productType, 'com.apple.product-type.extensionkit-extension');
    eq(SYNC.BA_EXT_SPEC.embed, SYNC.EMBED_EXTENSIONKIT);
    ok(SYNC.BA_EXT_SPEC.plist.includes('com.apple.background-asset-downloader-extension'));
    ok(SYNC.BA_EXT_SPEC.plist.includes('MTBackgroundAssetsDownloader'));
    ok(SYNC.BA_EXT_SPEC.plist.includes('__MT_BA_RELAY_HOST__'));
  });

  test('ba-ext.entitlements 仅含 App Group，不含 Keychain / applesignin / translation-app', () => {
    const ent = read('app/native/entitlements/ba-ext.entitlements').replace(/<!--[\s\S]*?-->/g, '');
    ok(ent.includes('com.apple.security.application-groups'));
    ok(ent.includes('group.__MT_APP_BUNDLE_ID__'));
    ok(!ent.includes('keychain-access-groups'));
    ok(!ent.includes('applesignin'));
    ok(!ent.includes('translation-app'));
  });

  test('patchInfoPlists 仅在 withBaExt=true 时注入 iOS BA 键且双域隔离，关闭时自动清理', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-ba-plist-'));
    try {
      for (const [sub, expectHost] of [['safari-project', 'api.belliedmonkey.cc'], ['safari-project-china', 'api.belliedmonkey.com']]) {
        const appRoot = path.join(tmp, sub, 'App');
        const shared = path.join(appRoot, 'Shared (App)');
        const iosDir = path.join(appRoot, 'iOS (App)');
        const macDir = path.join(appRoot, 'macOS (App)');
        fs.mkdirSync(shared, { recursive: true });
        fs.mkdirSync(iosDir, { recursive: true });
        fs.mkdirSync(macDir, { recursive: true });
        const basePlist = '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n\t<key>CFBundleName</key>\n\t<string>Test</string>\n</dict>\n</plist>\n';
        fs.writeFileSync(path.join(iosDir, 'Info.plist'), basePlist);
        fs.writeFileSync(path.join(macDir, 'Info.plist'), basePlist);

        SYNC.patchInfoPlists(shared, { withBaExt: true });
        const iosXml = fs.readFileSync(path.join(iosDir, 'Info.plist'), 'utf8');
        const macXml = fs.readFileSync(path.join(macDir, 'Info.plist'), 'utf8');
        ok(iosXml.includes('<key>BAInitialDownloadRestrictions</key>'));
        ok(iosXml.includes(`<string>${expectHost}</string>`));
        ok(iosXml.includes(`<string>https://${expectHost}/models/ba-manifest.json</string>`));
        if (sub.includes('china')) ok(!iosXml.includes('belliedmonkey.cc'), 'china iOS Info.plist 不得含 .cc');
        ok(!macXml.includes('BAInitialDownloadRestrictions'), 'macOS Info.plist 不应被写入 iOS BA 键');

        // 关闭 withBaExt 时自动清理三项 BA 键，防止残留
        SYNC.patchInfoPlists(shared, { withBaExt: false });
        const cleanedXml = fs.readFileSync(path.join(iosDir, 'Info.plist'), 'utf8');
        for (const k of SYNC.BA_HOST_PLIST_KEYS) {
          ok(!cleanedXml.includes(`<key>${k}</key>`), `关闭 BA 后残留 ${k}`);
        }
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('patchPreloadBundleAssets 校验白名单/体积/SHA 并在缺参时清理 mt-preload 与 pbxproj 引用', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-preload-gate-'));
    try {
      const appRoot = path.join(tmp, 'safari-project', 'App');
      const shared = path.join(appRoot, 'Shared (App)');
      const res = path.join(shared, 'Resources');
      const proj = path.join(appRoot, 'App.xcodeproj');
      fs.mkdirSync(res, { recursive: true });
      fs.mkdirSync(proj, { recursive: true });
      const pbxSkeleton = [
        '/* Begin PBXBuildFile section */',
        '/* End PBXBuildFile section */',
        '/* Begin PBXFileReference section */',
        '/* End PBXFileReference section */',
        '\t\t\t\t111111111111111111111111 /* Main.html */,',
        '\t\t\t\t222222222222222222222222 /* Main.html in Resources */,',
        '\t\t\t\t333333333333333333333333 /* Main.html in Resources */,',
      ].join('\n') + '\n';
      const pbxFile = path.join(proj, 'project.pbxproj');
      fs.writeFileSync(pbxFile, pbxSkeleton);

      // 1) 未登记文件必须拒绝
      const badDir = path.join(tmp, 'bad-preload');
      fs.mkdirSync(badDir, { recursive: true });
      fs.writeFileSync(path.join(badDir, 'unknown.onnx'), 'x');
      const rBad = SYNC.patchPreloadBundleAssets(shared, { preloadDir: badDir, directMacos: false, flavor: 'global' });
      ok(rBad.startsWith('✗'), `应拒绝未登记文件: ${rBad}`);

      // 2) pbxproj 文件夹引用插入与清理幂等
      const added = SYNC.patchPbxprojPreloadFolder(pbxSkeleton, true);
      ok(added.changed && added.src.includes('/* mt-preload */') && added.src.includes('lastKnownFileType = folder'));
      const addedAgain = SYNC.patchPbxprojPreloadFolder(added.src, true);
      ok(!addedAgain.changed, '二次插入应幂等');
      const stripped = SYNC.patchPbxprojPreloadFolder(added.src, false);
      ok(stripped.changed && !stripped.src.includes('mt-preload'));
      eq(stripped.src, pbxSkeleton, '清理后应完全还原 pbxproj');

      // 3) 遗留 mt-preload 目录在不传 preloadDir 时自动清除
      fs.mkdirSync(path.join(res, 'mt-preload'), { recursive: true });
      fs.writeFileSync(path.join(res, 'mt-preload', 'leftover.bin'), '1');
      fs.writeFileSync(pbxFile, added.src);
      const rClean = SYNC.patchPreloadBundleAssets(shared, { preloadDir: '' });
      eq(rClean, 'preload cleaned');
      ok(!fs.existsSync(path.join(res, 'mt-preload')));
      ok(!fs.readFileSync(pbxFile, 'utf8').includes('mt-preload'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('build-mac-dmg.js 支持 --preload-pack-a 与 --preload-dir 参数解析', () => {
    const a = DMG.parseArgs(['--preload-pack-a', '--dry-run']);
    eq(a.preloadPackA, true);
    eq(a.dryRun, true);
    const b = DMG.parseArgs(['--preload-dir', '/tmp/mt-pre']);
    eq(b.preloadDir, path.resolve('/tmp/mt-pre'));
  });

  test('原生 Swift 四个预装入口均已接入 MTModelPreload 与镜像安装戳', () => {
    for (const rel of [
      'app/native/e1-sensevoice.swift',
      'app/native/speech-bridge.swift',
      'app/native/smart-turn.swift',
      'app/native/denoise-gtcrn.swift',
    ]) {
      const s = read(rel);
      ok(s.includes('MTModelPreload.'), `${rel} 缺少 MTModelPreload 接入`);
      ok(s.includes('recordInstalledMirror('), `${rel} 缺少镜像安装戳写入`);
    }
    ok(read('app/native/speech-bridge.swift').includes('reapStaleInboxFiles('));
  });
});

describe('BEL-455 · Swift MTBackgroundAssetPolicy 原生编译与真值表', () => {
  const hasSwiftc = process.platform === 'darwin'
    && spawnSync('which', ['swiftc'], { stdio: 'ignore' }).status === 0;

  test('BackgroundAssetsExt.swift 策略层在 swiftc -warnings-as-errors 下零告警且全部门禁通过', () => {
    if (!hasSwiftc) return;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-ba-policy-'));
    try {
      const gManifest = JSON.stringify(buildBaManifest('global'));
      const driver = `
import Foundation
@main
struct Driver {
    static func main() throws {
        let fm = FileManager.default
        let root = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("ba-test-" + UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: root) }
        let manifestData = Data(${JSON.stringify(gManifest)}.utf8)

        // 1) 正常 global 选中全部条目
        let picked = MTBackgroundAssetPolicy.selectDownloads(
            manifestData: manifestData,
            allowedHosts: ["api.belliedmonkey.cc"],
            expectedFlavor: "global",
            groupContainerURL: root
        )
        precondition(picked.count >= 3, "expected >=3 assets")

        // 2) china 白名单/flavor 必须零命中 global 清单
        let wrongFlavor = MTBackgroundAssetPolicy.selectDownloads(
            manifestData: manifestData,
            allowedHosts: ["api.belliedmonkey.com"],
            expectedFlavor: "china",
            groupContainerURL: root
        )
        precondition(wrongFlavor.isEmpty, "china must reject global manifest")

        // 3) 宿主已落盘镜像戳时必须跳过（小版本更新零重下）
        let first = picked[0]
        let stampDir = root.appendingPathComponent(MTBackgroundAssetPolicy.installedMirrorDirName).appendingPathComponent(first.dir)
        try fm.createDirectory(at: stampDir, withIntermediateDirectories: true)
        fm.createFile(atPath: stampDir.appendingPathComponent(".installed-" + first.sha256).path, contents: Data())
        let afterInstalled = MTBackgroundAssetPolicy.selectDownloads(
            manifestData: manifestData,
            allowedHosts: ["api.belliedmonkey.cc"],
            expectedFlavor: "global",
            groupContainerURL: root
        )
        precondition(afterInstalled.count == picked.count - 1, "installed asset must be skipped")

        // 4) moveFinishedFile 原子投递到 mt-ba-inbox/<dir>/<file>
        let tmpDl = root.appendingPathComponent("dl.tmp")
        try Data("hello-ba".utf8).write(to: tmpDl)
        let id = MTBackgroundAssetPolicy.makeIdentifier(dir: first.dir, fileName: first.path)
        precondition(MTBackgroundAssetPolicy.moveFinishedFile(from: tmpDl, identifier: id, groupContainerURL: root))
        let expectedDst = MTBackgroundAssetPolicy.inboxTargetURL(groupContainerURL: root, dir: first.dir, fileName: first.path)
        precondition(fm.fileExists(atPath: expectedDst.path) && !fm.fileExists(atPath: tmpDl.path))

        // 5) 路径穿越 identifier 必须被拒
        precondition(MTBackgroundAssetPolicy.parseIdentifier("../evil::a.zip") == nil)
        print("MTBackgroundAssetPolicy OK")
    }
}
`;
      const driverPath = path.join(tmp, 'Driver.swift');
      const binPath = path.join(tmp, 'ba-policy-test');
      fs.writeFileSync(driverPath, driver);
      execFileSync('swiftc', [
        '-D', 'MT_BA_POLICY_ONLY',
        '-warnings-as-errors',
        '-module-cache-path', path.join(os.tmpdir(), 'swift-modcache'),
        path.join(ROOT, 'app', 'native', 'bg-assets-ext', 'BackgroundAssetsExt.swift'),
        driverPath,
        '-o', binPath,
      ], { stdio: 'pipe' });
      const out = execFileSync(binPath, [], { encoding: 'utf8' });
      ok(out.includes('MTBackgroundAssetPolicy OK'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
