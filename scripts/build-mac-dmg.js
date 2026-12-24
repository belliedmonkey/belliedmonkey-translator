#!/usr/bin/env node
// [已暂停 · 2026-12-24 BEL-526] 国际版 Mac Direct DMG 分发渠道已按用户裁定暂停：
// macOS 分发统一收拢至 Mac App Store + TestFlight 公开预览；仅当未来引入独立 Web 计费且
// 具备明确 ROI 时重启。本脚本与 assertMacDmgShippable 门禁保留待命。
//
// scripts/build-mac-dmg.js — 自动化国际版 macOS Developer ID 直装 DMG 打包、公证与装订。
//
// 仅面向国际版（com.belliedmonkeytranslator），复用现有双平台 Safari 工程链，绝不另起平行工程：
//   1. 拒绝 MT_ALLOW_PLACEHOLDER_BACKEND=1 / MARKETING_VERSION，跑版本完整性门禁；
//   2. `bash build-safari.sh global macos` + `node scripts/sync-app-assets.js --direct-macos`
//      + `node scripts/verify-version-consistency.js`；
//   3. `xcodebuild archive`（Universal `arm64 x86_64` + Hardened Runtime）；
//   4. `xcodebuild -exportArchive`（`method: developer-id`, `signingStyle: manual`，
//      嵌入两条 MAC_APP_DIRECT 描述文件，全程离线无需 `-allowProvisioningUpdates`）；
//   5. 无头组装 HFS+ 拖放安装 UDZO `.dmg`（含 `.DS_Store` 锁定图标视图、Retina 背景、`/Applications` 软链与激活卷图标）并签名 `.dmg`；
//   6. `--notarize`：`xcrun notarytool submit --wait` → `xcrun stapler staple`；
//   7. 生成 `.sha256` 校验文件，并通过单一真源门禁 `assertMacDmgShippable()` 强回读；
//   8. finally 自动清理临时 DerivedData / LaunchServices / `pluginkit` 条目，并把工作树里的
//      `safari-project` 恢复回 Mac App Store 模式，防止直装配置泄漏到下一次 MAS 归档。
//
// 用法：
//   node scripts/build-mac-dmg.js --allow-dirty                  # 本地构建并签名 DMG（不公证）
//   node scripts/build-mac-dmg.js --tag v1.23.7 --notarize       # 正式发布：完整签名+公证+装订+回读
//   node scripts/build-mac-dmg.js --worktree <dir> --out <dir> --notarize
//   node scripts/build-mac-dmg.js --dry-run                      # 只打印计划与前置检查
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const {
  assertVersionIntegrity,
  assertMacDmgShippable,
  MAC_DMG_ASSET_NAME,
  MAC_DMG_SHA_ASSET_NAME,
  MAC_APP_NAME,
  MAC_EXT_NAME,
  MAC_APP_BUNDLE_ID,
  MAC_EXT_BUNDLE_ID,
} = require('./lib/release-gate.js');
const { mainLocalDir } = require('./lib/local-dir.js');
const { assembleHfsDmg, DEFAULT_VOL_NAME } = require('./lib/mac-dmg-layout.js');
const { parseEnvFile } = require('../build/backend-inject.js');

const ROOT = path.join(__dirname, '..');
const DEFAULT_APP_PROFILE = 'BelliedMonkey Translator Mac Direct';
const DEFAULT_EXT_PROFILE = 'BelliedMonkey Translator Ext Mac Direct';
const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

const USAGE = `用法:
  node scripts/build-mac-dmg.js [选项]

选项:
  --tag <tag>             对照的 git tag（默认 v<package.json version>）
  --worktree <dir>        在指定工作树中构建（默认当前仓库根）
  --out <dir>             产物输出目录（默认 <worktree>/dist-dmg）
  --notarize              提交 Apple notarytool 公证并 stapler 装订
  --allow-dirty           跳过版本完整性门禁（仅限本地验证，正式发布禁用）
  --build-number <n>      覆盖 CURRENT_PROJECT_VERSION（可选）
  --team <TEAM_ID>        Apple Development Team ID（默认自动从证书或 .local/keys.md 推导）
  --app-profile <name>    宿主 App MAC_APP_DIRECT 描述文件名（默认 "${DEFAULT_APP_PROFILE}"）
  --ext-profile <name>    扩展 MAC_APP_DIRECT 描述文件名（默认 "${DEFAULT_EXT_PROFILE}"）
  --preload-dir <dir>     可选：将已校验的端侧模型目录打入 DMG 包内 mt-preload/（BEL-455 拖入即用）
  --preload-pack-a        可选：自动从 .local/models-cache 预装 Pack A 与轻基础件进 DMG（等同 --preload-dir）
  --dry-run               只检查前置条件并打印计划，不执行归档与公证
  -h, --help              显示帮助`;

function parseArgs(argv, defaultRoot = ROOT) {
  const opts = {
    tag: null,
    worktree: defaultRoot,
    out: null,
    notarize: false,
    allowDirty: false,
    buildNumber: null,
    team: null,
    appProfile: process.env.MT_MAC_DIRECT_APP_PROFILE || DEFAULT_APP_PROFILE,
    extProfile: process.env.MT_MAC_DIRECT_EXT_PROFILE || DEFAULT_EXT_PROFILE,
    preloadDir: '',
    preloadPackA: false,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--tag') { opts.tag = argv[++i]; if (!opts.tag) throw new Error('--tag 缺少参数'); }
    else if (a === '--worktree') { opts.worktree = path.resolve(argv[++i] || ''); }
    else if (a === '--out') { opts.out = path.resolve(argv[++i] || ''); }
    else if (a === '--notarize') opts.notarize = true;
    else if (a === '--allow-dirty') opts.allowDirty = true;
    else if (a === '--build-number') { opts.buildNumber = argv[++i]; if (!opts.buildNumber) throw new Error('--build-number 缺少参数'); }
    else if (a === '--team') { opts.team = argv[++i]; if (!opts.team) throw new Error('--team 缺少参数'); }
    else if (a === '--app-profile') { opts.appProfile = argv[++i]; if (!opts.appProfile) throw new Error('--app-profile 缺少参数'); }
    else if (a === '--ext-profile') { opts.extProfile = argv[++i]; if (!opts.extProfile) throw new Error('--ext-profile 缺少参数'); }
    else if (a === '--preload-dir') { opts.preloadDir = path.resolve(argv[++i] || ''); if (!opts.preloadDir) throw new Error('--preload-dir 缺少参数'); }
    else if (a === '--preload-pack-a') opts.preloadPackA = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '-h' || a === '--help') opts.help = true;
    else throw new Error(`未知参数：${a}`);
  }
  if (!opts.out) opts.out = path.join(opts.worktree, 'dist-dmg');
  return opts;
}

function assertBuildEnvSafe(env = process.env) {
  if (env.MT_ALLOW_PLACEHOLDER_BACKEND === '1') {
    throw new Error('MT_ALLOW_PLACEHOLDER_BACKEND=1 禁止用于国际版 DMG 构建；请 unset 后重试。');
  }
  if (Object.prototype.hasOwnProperty.call(env, 'MARKETING_VERSION')) {
    throw new Error('环境里存在 MARKETING_VERSION（会覆盖 package.json 营销版本号）；请 unset 后重试。');
  }
}

function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function buildExportOptionsPlist({ teamId, appProfile, extProfile }) {
  if (!teamId) throw new Error('buildExportOptionsPlist: teamId is required');
  if (!appProfile || !extProfile) throw new Error('buildExportOptionsPlist: appProfile and extProfile are required');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '\t<key>method</key>',
    '\t<string>developer-id</string>',
    '\t<key>signingStyle</key>',
    '\t<string>manual</string>',
    '\t<key>teamID</key>',
    `\t<string>${xmlEscape(teamId)}</string>`,
    '\t<key>signingCertificate</key>',
    '\t<string>Developer ID Application</string>',
    '\t<key>provisioningProfiles</key>',
    '\t<dict>',
    `\t\t<key>${MAC_APP_BUNDLE_ID}</key>`,
    `\t\t<string>${xmlEscape(appProfile)}</string>`,
    `\t\t<key>${MAC_EXT_BUNDLE_ID}</key>`,
    `\t\t<string>${xmlEscape(extProfile)}</string>`,
    '\t</dict>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

function formatSha256Line(hex, assetName = MAC_DMG_ASSET_NAME) {
  if (!/^[0-9a-f]{64}$/i.test(String(hex || ''))) {
    throw new Error('formatSha256Line: invalid sha256 hex');
  }
  return `${String(hex).toLowerCase()}  ${assetName}\n`;
}

function extractDeveloperIdInfo(identitiesOutput) {
  const m = String(identitiesOutput || '').match(/"(Developer ID Application:[^"]+\(([A-Z0-9]{10})\))"/);
  if (!m) return null;
  return { identity: m[1], teamId: m[2] };
}

function readKeySlot(keysFile, name) {
  if (!keysFile || !fs.existsSync(keysFile)) return null;
  const m = new RegExp('^' + name + '[^\\S\\n]*=[^\\S\\n]*(\\S+)', 'm').exec(fs.readFileSync(keysFile, 'utf8'));
  return m ? m[1] : null;
}

function resolveKeysFile(workDir) {
  const local = path.join(workDir, '.local', 'keys.md');
  if (fs.existsSync(local)) return local;
  const main = path.join(mainLocalDir(workDir), 'keys.md');
  return fs.existsSync(main) ? main : null;
}

function resolveBackendEnv(workDir, baseEnv = process.env) {
  const env = Object.assign({}, baseEnv);
  delete env.NODE_OPTIONS;
  delete env.MARKETING_VERSION;
  delete env.MT_ALLOW_PLACEHOLDER_BACKEND;
  if (env.MT_BACKEND_URL && env.MT_BACKEND_ANON_KEY) return env;
  const candidates = [
    path.join(workDir, '.local', 'backend.env'),
    path.join(mainLocalDir(workDir), 'backend.env'),
  ];
  for (const f of candidates) {
    if (!fs.existsSync(f)) continue;
    const parsed = parseEnvFile(f);
    if (!env.MT_BACKEND_URL && parsed.MT_BACKEND_URL) env.MT_BACKEND_URL = parsed.MT_BACKEND_URL;
    if (!env.MT_BACKEND_ANON_KEY && parsed.MT_BACKEND_ANON_KEY) env.MT_BACKEND_ANON_KEY = parsed.MT_BACKEND_ANON_KEY;
    break;
  }
  return env;
}

function resolveNotaryCreds(workDir, env = process.env) {
  const keysFile = resolveKeysFile(workDir);
  const keyPathRaw = env.MT_ASC_KEY_PATH || readKeySlot(keysFile, 'ascKeyPath');
  const keyId = env.MT_ASC_KEY_ID || readKeySlot(keysFile, 'ascKeyId');
  const issuer = env.MT_ASC_ISSUER_ID || readKeySlot(keysFile, 'ascIssuerId');
  const missing = [];
  if (!keyPathRaw) missing.push('ascKeyPath / MT_ASC_KEY_PATH');
  if (!keyId) missing.push('ascKeyId / MT_ASC_KEY_ID');
  if (!issuer) missing.push('ascIssuerId / MT_ASC_ISSUER_ID');
  if (missing.length) {
    throw new Error(`--notarize 缺少 ASC API 凭证：${missing.join(', ')}`);
  }
  const keyPath = keyPathRaw.replace(/^~/, os.homedir());
  if (!fs.existsSync(keyPath)) {
    throw new Error('--notarize 指定的 .p8 私钥文件不存在');
  }
  return { keyPath, keyId, issuer };
}

function ensureNativeVendor(workDir) {
  const dst = path.join(workDir, 'app', 'native', 'vendor');
  const sentinel = path.join(dst, 'sherpa-onnx', 'Package.swift');
  if (fs.existsSync(sentinel)) return;
  const mainRoot = path.dirname(mainLocalDir(workDir));
  const mainVendor = path.join(mainRoot, 'app', 'native', 'vendor');
  if (mainVendor !== dst && fs.existsSync(path.join(mainVendor, 'sherpa-onnx', 'Package.swift'))) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.symlinkSync(mainVendor, dst);
    console.log('  ✓ worktree 已复挂主仓库 app/native/vendor/');
    return;
  }
  throw new Error('app/native/vendor/ 未就位 —— 请先运行 node scripts/fetch-native-deps.js');
}

function unregisterTempApps(roots) {
  const seen = new Set();
  const walk = (dir) => {
    if (!dir || !fs.existsSync(dir)) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink() || !e.isDirectory()) continue;
      if (e.name.endsWith('.app')) {
        if (seen.has(p)) continue;
        seen.add(p);
        const appex = path.join(p, 'Contents', 'PlugIns', MAC_EXT_NAME);
        if (fs.existsSync(appex)) spawnSync('pluginkit', ['-r', appex], { stdio: 'ignore' });
        if (fs.existsSync(LSREGISTER)) spawnSync(LSREGISTER, ['-u', p], { stdio: 'ignore' });
        continue;
      }
      walk(p);
    }
  };
  for (const r of roots) walk(r);
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(USAGE); return; }
  if (process.platform !== 'darwin') {
    console.error('✗ scripts/build-mac-dmg.js 只能在 macOS 上运行');
    process.exit(1);
  }
  assertBuildEnvSafe(process.env);

  const workDir = opts.worktree;
  const pkgPath = path.join(workDir, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    console.error(`✗ 找不到 ${pkgPath}`);
    process.exit(1);
  }
  const version = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version;

  console.log(`\n📦 国际版 macOS Developer ID DMG 构建 · v${version} (${MAC_APP_BUNDLE_ID})`);
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(`  工作树：${workDir}`);
  console.log(`  输出目录：${opts.out}`);
  console.log(`  目标资产：${MAC_DMG_ASSET_NAME} + ${MAC_DMG_SHA_ASSET_NAME}`);
  console.log(`  公证模式：${opts.notarize ? '开启（notarytool + stapler + Gatekeeper 回读）' : '关闭（仅签名打包 + 包体门禁，不可对外分发）'}`);

  assertVersionIntegrity({
    version,
    what: '国际版 macOS DMG',
    allowDirty: opts.allowDirty,
    tag: opts.tag,
    cwd: workDir,
  });

  // 探测 Developer ID Application 签名身份与 Team ID
  let devInfo = null;
  try {
    const idOut = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' });
    devInfo = extractDeveloperIdInfo(idOut);
  } catch (_) {}
  const keysFile = resolveKeysFile(workDir);
  const teamId = opts.team || process.env.MT_APPLE_TEAM_ID || (devInfo && devInfo.teamId) || readKeySlot(keysFile, 'appleTeamId');
  const signIdentity = (devInfo && devInfo.identity) || 'Developer ID Application';
  if (!teamId) {
    console.error('✗ 未能确定 Apple Team ID（找不到 Developer ID Application 证书，也未提供 --team）');
    process.exit(1);
  }
  const notaryCreds = opts.notarize ? resolveNotaryCreds(workDir, process.env) : null;
  const buildEnv = resolveBackendEnv(workDir, process.env);
  console.log(`  签名证书：${devInfo ? '已就绪 (Developer ID Application)' : '未在默认钥匙串检出'}`);
  console.log(`  描述文件：${opts.appProfile} / ${opts.extProfile}`);

  if (opts.dryRun) {
    console.log('\n✓ --dry-run 前置检查通过（未执行实际构建或公证）。');
    return;
  }
  if (!devInfo) {
    console.error('✗ 登录钥匙串中找不到有效的 Developer ID Application 证书，无法导出直装版');
    process.exit(1);
  }

  ensureNativeVendor(workDir);
  fs.mkdirSync(opts.out, { recursive: true });
  const outDmg = path.join(opts.out, MAC_DMG_ASSET_NAME);
  const outSha = path.join(opts.out, MAC_DMG_SHA_ASSET_NAME);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-mac-dmg-'));
  const tmpDD = path.join(tmpRoot, 'dd');
  const tmpArchive = path.join(tmpRoot, 'BelliedMonkey-macOS-direct.xcarchive');
  const tmpExport = path.join(tmpRoot, 'export');
  const tmpPlist = path.join(tmpRoot, 'ExportOptions-developer-id.plist');
  const tmpStage = path.join(tmpRoot, 'dmg-stage');

  let patchedDirect = false;
  try {
    // Step 1: 复用既有国际版构建链（绝不走 --macos-only 扁平树；MT_DIRECT_MACOS=1 保留完整 BYOK + Google）
    console.log('\n▶ Step 1/6  构建扩展 + 更新双平台 Safari Xcode 工程…');
    const bsEnv = Object.assign({}, buildEnv, { MT_DIRECT_MACOS: '1' });
    if (opts.buildNumber) bsEnv.BUILD_NUMBER = String(opts.buildNumber);
    execFileSync('bash', ['build-safari.sh', 'global', 'macos'], {
      cwd: workDir, env: bsEnv, input: 'n\n', stdio: ['pipe', 'inherit', 'inherit'],
    });

    console.log('\n▶ Step 2/6  同步宿主 App 资源（--direct-macos 渠道）+ 版本一致性校验…');
    const syncArgs = ['scripts/sync-app-assets.js', '--direct-macos'];
    const effectivePreload = opts.preloadDir || (opts.preloadPackA ? path.join(mainLocalDir(workDir), 'models-cache') : '');
    if (effectivePreload) {
      if (!fs.existsSync(effectivePreload)) {
        throw new Error(`--preload-pack-a / --preload-dir 目标不存在：${effectivePreload}`);
      }
      syncArgs.push('--preload-dir', effectivePreload);
      console.log(`  预装模型目录：${effectivePreload}`);
    }
    execFileSync(process.execPath, syncArgs, {
      cwd: workDir, env: buildEnv, stdio: 'inherit',
    });
    patchedDirect = true;
    execFileSync(process.execPath, ['scripts/verify-version-consistency.js'], {
      cwd: workDir, env: buildEnv, stdio: 'inherit',
    });

    // Step 2: Universal Release Archive + Hardened Runtime
    const xcodeproj = path.join(workDir, 'safari-project', 'BelliedMonkey Translator', 'BelliedMonkey Translator.xcodeproj');
    if (!fs.existsSync(xcodeproj)) throw new Error(`找不到 Xcode 工程：${xcodeproj}`);

    console.log('\n▶ Step 3/6  xcodebuild archive（Universal arm64 + x86_64 · Hardened Runtime）…');
    const archiveArgs = [
      '-project', xcodeproj,
      '-scheme', 'BelliedMonkey Translator (macOS)',
      '-configuration', 'Release',
      '-destination', 'generic/platform=macOS',
      '-derivedDataPath', tmpDD,
      '-archivePath', tmpArchive,
      `DEVELOPMENT_TEAM=${teamId}`,
      'ENABLE_HARDENED_RUNTIME=YES',
      'ARCHS=arm64 x86_64',
      'ONLY_ACTIVE_ARCH=NO',
    ];
    if (opts.buildNumber) archiveArgs.push(`CURRENT_PROJECT_VERSION=${opts.buildNumber}`);
    archiveArgs.push('archive');
    execFileSync('xcodebuild', archiveArgs, { cwd: workDir, env: buildEnv, stdio: 'inherit' });

    // Step 3: Developer ID manual exportArchive（离线，不传 -allowProvisioningUpdates）
    console.log('\n▶ Step 4/6  xcodebuild -exportArchive（method=developer-id · signingStyle=manual）…');
    fs.writeFileSync(tmpPlist, buildExportOptionsPlist({
      teamId,
      appProfile: opts.appProfile,
      extProfile: opts.extProfile,
    }));
    execFileSync('xcodebuild', [
      '-exportArchive',
      '-archivePath', tmpArchive,
      '-exportPath', tmpExport,
      '-exportOptionsPlist', tmpPlist,
    ], { cwd: workDir, env: buildEnv, stdio: 'inherit' });

    const exportedApp = path.join(tmpExport, MAC_APP_NAME);
    if (!fs.existsSync(exportedApp)) throw new Error(`exportArchive 未产出 ${MAC_APP_NAME}`);

    // Step 4: 无头组装 HFS+ 拖放安装 UDZO DMG（锁定 660×400 图标视图 + Retina 背景 + 卷图标）并签名 DMG 外壳
    console.log('\n▶ Step 5/6  封装 HFS+ UDZO DMG（.DS_Store 锁定图标视图 + Retina 背景 + /Applications 软链）并签名…');
    assembleHfsDmg({
      appPath: exportedApp,
      outDmg,
      tmpRoot,
      volName: DEFAULT_VOL_NAME,
      appName: MAC_APP_NAME,
      signIdentity,
    });

    // Step 5: 可选公证 + 装订
    if (opts.notarize) {
      console.log('\n▶ Step 6/6  Apple 公证（notarytool --wait）+ 装订（stapler）…');
      const submitRaw = execFileSync('xcrun', [
        'notarytool', 'submit', outDmg,
        '--key', notaryCreds.keyPath,
        '--key-id', notaryCreds.keyId,
        '--issuer', notaryCreds.issuer,
        '--wait',
        '--output-format', 'json',
      ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
      const submit = JSON.parse(submitRaw);
      console.log(`  notarytool submission=${submit.id || '(none)'} status=${submit.status || '(none)'}`);
      if (submit.status !== 'Accepted') {
        if (submit.id) {
          spawnSync('xcrun', [
            'notarytool', 'log', submit.id,
            '--key', notaryCreds.keyPath,
            '--key-id', notaryCreds.keyId,
            '--issuer', notaryCreds.issuer,
          ], { stdio: 'inherit' });
        }
        throw new Error(`Apple 公证未通过：status=${submit.status}`);
      }
      execFileSync('xcrun', ['stapler', 'staple', outDmg], { stdio: 'inherit' });
    } else {
      console.log('\n▶ Step 6/6  跳过 Apple 公证（未传 --notarize）');
    }

    // 生成 SHA-256 并跑单一真源发布门禁回读
    const shaHex = sha256File(outDmg);
    fs.writeFileSync(outSha, formatSha256Line(shaHex, MAC_DMG_ASSET_NAME));

    console.log('\n▶ 发布门禁回读（scripts/lib/release-gate.js）…');
    assertMacDmgShippable({
      dmgPath: outDmg,
      expectedVersion: version,
      requireSigned: true,
      requireNotarized: opts.notarize,
    });

    const bytes = fs.statSync(outDmg).size;
    console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.log(`✓ 国际版 DMG 构建完成：${outDmg}`);
    console.log(`  体积：${(bytes / (1024 * 1024)).toFixed(2)} MB (${bytes} bytes)`);
    console.log(`  SHA-256：${shaHex}`);
    console.log(`  校验文件：${outSha}`);
    if (!opts.notarize) {
      console.log('\x1b[33m⚠ 未执行公证，加 --notarize 后才可对外分发。\x1b[0m');
    }
  } finally {
    unregisterTempApps([tmpDD, tmpArchive, tmpExport, tmpStage]);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    if (patchedDirect) {
      // 恢复工作树内 safari-project 为标准 MAS 模式（dist-appstore + dist-app-appstore），避免下次商店构建误带 direct 配置
      spawnSync(process.execPath, ['build.js', '--appstore'], {
        cwd: workDir, env: buildEnv, stdio: 'ignore',
      });
      spawnSync(process.execPath, ['scripts/sync-app-assets.js'], {
        cwd: workDir, env: buildEnv, stdio: 'ignore',
      });
    }
  }
}

if (require.main === module) {
  try { main(); }
  catch (e) {
    console.error('✗ ' + ((e && e.message) || e));
    process.exit(1);
  }
}

module.exports = {
  parseArgs,
  assertBuildEnvSafe,
  buildExportOptionsPlist,
  formatSha256Line,
  extractDeveloperIdInfo,
  readKeySlot,
  DEFAULT_APP_PROFILE,
  DEFAULT_EXT_PROFILE,
};
