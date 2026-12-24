#!/usr/bin/env node
// 拉取宿主 App 的原生二进制依赖（本机离线朗读：sherpa-onnx + onnxruntime 的静态 xcframework），
// 钉版本 + sha256，解到 app/native/vendor/（gitignored），并生成两个**本地** SwiftPM 包。
//
//   node scripts/fetch-native-deps.js          # 缺什么下什么；校验和不对就报错退出
//   node scripts/fetch-native-deps.js --check  # 只检查，不联网
//
// 为什么是本地包而不是远程 SPM 依赖（learning-design §9.1）：xcodebuild 解析远程二进制
// 目标时不走 shell 的代理，在这台机器上实测卡死；本地包让构建机不依赖 GitHub，且校验和
// 在这个仓库里只写一处（下面这张表）。为什么不用 SPM 的 checksum 字段：那是给远程 url 用的，
// `binaryTarget(path:)` 不校验 —— 所以校验在这里做，下载完立刻算。
//
// 版本升级：改下面四行 url/sha256 + SHERPA_SWIFT_SHA，删掉 app/native/vendor/ 重跑。
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const VENDOR = path.join(ROOT, 'app', 'native', 'vendor');
const OS_FLOOR = require(path.join(ROOT, 'build', 'os-floor.config.js'));
const SHERPA_VERSION = '1.13.8';
const ORT_VERSION = '1.28.2';
const POKKA_VERSION = '1.0.5-bel520';

// BEL-505/BEL-520：可选纯 Rust CPU+AMX 流式多语 TTS 静态 XCFramework（1.0.5 NORMALIZER_VERSION=5.0.2 / 零 Metal / 含 pokka_synth_stream_ja）。
// 传 `--pokka`（或 `MT_FETCH_POKKA=1`）即可免装 Rust 工具链一键拉取并校验 SHA-256。
const POKKA_ARTIFACT = {
  pkg: 'pokka-core',
  name: 'PokkaCore.xcframework',
  url: `https://github.com/belliedmonkey/belliedmonkey-translator/releases/download/device-models-3/PokkaCore-v${POKKA_VERSION}.xcframework.zip`,
  sha256: '9b8b8ec4ba41c57e4746cf445d38b97f4e77231f0f8f0efb9ef149f88d7c17d8',
};
const POKKA_PACKAGE_SWIFT = `// swift-tools-version: 5.9
// 由 scripts/fetch-native-deps.js --pokka 生成 —— 别手改。纯 Rust CPU+AMX PokkaCore 本地静态包（零 Metal）。
import PackageDescription
let package = Package(
  name: "pokka-core",
  platforms: [.iOS(.v16), .macOS(.v13)],
  products: [
    .library(name: "pokka-core", targets: ["PokkaCore"]),
  ],
  targets: [
    .binaryTarget(name: "PokkaCore", path: "PokkaCore.xcframework"),
  ]
)
`;

// BEL-525 Route A：零 espeak-ng / 零 GPL-3.0 静态编译版（-DSHERPA_ONNX_ENABLE_TTS=OFF，由 scripts/build-sherpa-no-espeak.sh 产出并经 --strict-binary 实测 0 espeak 符号）。
const ARTIFACTS = [
  { pkg: 'sherpa-onnx', slice: 'ios', name: 'sherpa-onnx.xcframework',
    url: `https://deps.belliedmonkey.cc/sherpa-onnx/v${SHERPA_VERSION}-no-tts/sherpa-onnx-v${SHERPA_VERSION}-no-tts-ios-static.xcframework.zip`,
    sha256: '272ea71bfba7cc33aac80a9c9e4ec16e7fa3ae052b56008288c8c33ef2bdc69c' },
  { pkg: 'sherpa-onnx', slice: 'macos', name: 'sherpa-onnx.xcframework',
    url: `https://deps.belliedmonkey.cc/sherpa-onnx/v${SHERPA_VERSION}-no-tts/sherpa-onnx-v${SHERPA_VERSION}-no-tts-macos-static.xcframework.zip`,
    sha256: '064493e7fe31a79084a60fd1f3a5693e03cc3dad75aab5f7224ca36ee064b1ea' },
  { pkg: 'onnxruntime-libs', slice: 'ios', name: 'onnxruntime.xcframework',
    url: `https://github.com/csukuangfj/onnxruntime-libs/releases/download/v${ORT_VERSION}/onnxruntime-ios-static-xcframework-${ORT_VERSION}.xcframework.zip`,
    // 2026-09-28：上游在 09-17 重打了同名 asset（tag 不动、包重传，内容同为 1.28.2 xcframework，
    // 结构与头文件核过），sha 跟进。旧值 306b740d…（ios）/ 39f816ca…（macos）。
    sha256: '2c2299acbb461d26d4bac4bc85985d40e7c7177ed6072703ae0846d88b0b4599' },
  { pkg: 'onnxruntime-libs', slice: 'macos', name: 'onnxruntime.xcframework',
    url: `https://github.com/csukuangfj/onnxruntime-libs/releases/download/v${ORT_VERSION}/onnxruntime-macos-static-xcframework-${ORT_VERSION}.xcframework.zip`,
    sha256: 'cb0b0bec912c77229517c463e28a3fac9674c521f9599919efff1ef2b42f3da0' },
];
// 去 TTS 版 Swift 包装（由 scripts/build-sherpa-no-espeak.sh 产出，对应零 espeak 静态库）。同样钉住。
const SHERPA_SWIFT = {
  url: `https://deps.belliedmonkey.cc/sherpa-onnx/v${SHERPA_VERSION}-no-tts/SherpaOnnx-no-tts.swift`,
  sha256: '8a62b915b92ba106fbe466728dd3343b2fc24c36410da0466aabb83badac4984',
  dst: path.join(VENDOR, 'sherpa-onnx', 'Sources', 'SherpaOnnx', 'SherpaOnnx.swift'),
};

const PACKAGE_SWIFT = {
  'onnxruntime-libs': `// swift-tools-version: 5.9
// 由 scripts/fetch-native-deps.js 生成 —— 别手改。onnxruntime ${ORT_VERSION} 静态 xcframework 的本地包。
import PackageDescription
let package = Package(
  name: "onnxruntime-libs",
  platforms: [.iOS(.v15), .macOS(.v10_15)],
  products: [
    .library(name: "onnxruntime-ios", targets: ["OnnxruntimeIOS"]),
    .library(name: "onnxruntime-macos", targets: ["OnnxruntimeMacOS"]),
  ],
  targets: [
    .binaryTarget(name: "OnnxruntimeIOS", path: "ios/onnxruntime.xcframework"),
    .binaryTarget(name: "OnnxruntimeMacOS", path: "macos/onnxruntime.xcframework"),
  ]
)
`,
  'sherpa-onnx': `// swift-tools-version: 5.9
// 由 scripts/fetch-native-deps.js 生成 —— 别手改。sherpa-onnx ${SHERPA_VERSION} 静态 xcframework 的本地包，
// 产品名与上游一致（"sherpa-onnx"，模块 SherpaOnnx；C 类型在 SherpaOnnxC）。
import PackageDescription
let package = Package(
  name: "sherpa-onnx",
  platforms: [.iOS(.v15), .macOS(.v10_15)],
  products: [.library(name: "sherpa-onnx", targets: ["SherpaOnnx"])],
  dependencies: [.package(path: "../onnxruntime-libs")],
  targets: [
    .binaryTarget(name: "SherpaOnnxIOS", path: "ios/sherpa-onnx.xcframework"),
    .binaryTarget(name: "SherpaOnnxMacOS", path: "macos/sherpa-onnx.xcframework"),
    .target(
      name: "SherpaOnnx",
      dependencies: [
        .product(name: "onnxruntime-ios", package: "onnxruntime-libs", condition: .when(platforms: [.iOS])),
        .product(name: "onnxruntime-macos", package: "onnxruntime-libs", condition: .when(platforms: [.macOS])),
        .target(name: "SherpaOnnxIOS", condition: .when(platforms: [.iOS])),
        .target(name: "SherpaOnnxMacOS", condition: .when(platforms: [.macOS])),
      ],
      path: "Sources/SherpaOnnx",
      linkerSettings: [.linkedLibrary("c++"), .linkedFramework("Foundation"), .linkedFramework("CoreML")]
    ),
  ]
)
`,
};

function sha256(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function download(url, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  // curl 而不是 fetch：走用户 shell 的代理设置，且大文件不占 Node 内存。
  execFileSync('curl', ['-sSL', '--fail', '--max-time', '1800', '-o', dst, url], { stdio: 'inherit' });
}

function fetchPokkaCore(checkOnly, problems, vendorDir = VENDOR) {
  const dir = path.join(vendorDir, POKKA_ARTIFACT.pkg);
  const out = path.join(dir, POKKA_ARTIFACT.name);
  const stamp = path.join(dir, '.sha256');
  const pkgPath = path.join(dir, 'Package.swift');
  if (fs.existsSync(out) && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === POKKA_ARTIFACT.sha256) {
    console.log(`  ✓ ${POKKA_ARTIFACT.pkg}/${POKKA_ARTIFACT.name}（已就位）`);
  } else if (checkOnly) {
    problems.push(`${POKKA_ARTIFACT.pkg}/${POKKA_ARTIFACT.name} 缺失或校验和不符`);
  } else {
    const zip = path.join(dir, 'download.zip');
    console.log(`  ↓ ${POKKA_ARTIFACT.url}`);
    download(POKKA_ARTIFACT.url, zip);
    const got = sha256(zip);
    if (got !== POKKA_ARTIFACT.sha256) {
      fs.unlinkSync(zip);
      problems.push(`${POKKA_ARTIFACT.pkg}: sha256 不符 —— 期望 ${POKKA_ARTIFACT.sha256.slice(0, 12)}… 实得 ${got.slice(0, 12)}…`);
      return;
    }
    fs.rmSync(out, { recursive: true, force: true });
    execFileSync('unzip', ['-qo', zip, '-d', dir]);
    fs.unlinkSync(zip);
    if (!fs.existsSync(out)) { problems.push(`${POKKA_ARTIFACT.pkg}: 解压后没有 ${POKKA_ARTIFACT.name}`); return; }
    fs.writeFileSync(stamp, POKKA_ARTIFACT.sha256 + '\n');
    console.log(`  ✓ ${POKKA_ARTIFACT.pkg}/${POKKA_ARTIFACT.name}`);
  }
  if (!checkOnly) {
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(pkgPath) || fs.readFileSync(pkgPath, 'utf8') !== POKKA_PACKAGE_SWIFT) {
      fs.writeFileSync(pkgPath, POKKA_PACKAGE_SWIFT);
    }
  } else if (!fs.existsSync(pkgPath) || fs.readFileSync(pkgPath, 'utf8') !== POKKA_PACKAGE_SWIFT) {
    problems.push(`${POKKA_ARTIFACT.pkg}/Package.swift 缺失或过期`);
  }
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const wantPokka = process.argv.includes('--pokka') || process.env.MT_FETCH_POKKA === '1';
  const pokkaOnly = process.argv.includes('--pokka-only');
  const problems = [];
  if (pokkaOnly) {
    fetchPokkaCore(checkOnly, problems);
    if (problems.length) {
      console.error('✗ PokkaCore 原生依赖未就位：\n  - ' + problems.join('\n  - '));
      process.exit(1);
    }
    console.log(`PokkaCore 就位：${POKKA_VERSION} → app/native/vendor/pokka-core/`);
    return;
  }
  for (const a of ARTIFACTS) {
    const dir = path.join(VENDOR, a.pkg, a.slice);
    const out = path.join(dir, a.name);
    const stamp = path.join(dir, '.sha256');
    if (fs.existsSync(out) && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === a.sha256) {
      console.log(`  ✓ ${a.pkg}/${a.slice}/${a.name}（已就位）`); continue;
    }
    if (checkOnly) { problems.push(`${a.pkg}/${a.slice} 缺失或校验和不符`); continue; }
    const zip = path.join(dir, 'download.zip');
    console.log(`  ↓ ${a.url}`);
    download(a.url, zip);
    const got = sha256(zip);
    if (got !== a.sha256) {
      fs.unlinkSync(zip);
      problems.push(`${a.pkg}/${a.slice}: sha256 不符 —— 期望 ${a.sha256.slice(0, 12)}… 实得 ${got.slice(0, 12)}…（上游改了包？别放过）`);
      continue;
    }
    fs.rmSync(out, { recursive: true, force: true });
    execFileSync('unzip', ['-qo', zip, '-d', dir]);
    fs.unlinkSync(zip);
    if (!fs.existsSync(out)) { problems.push(`${a.pkg}/${a.slice}: 解压后没有 ${a.name}`); continue; }
    fs.writeFileSync(stamp, a.sha256 + '\n');
    console.log(`  ✓ ${a.pkg}/${a.slice}/${a.name}`);
  }
  normalizeIosMinOS(checkOnly, problems);
  normalizeMacosBundleShape(checkOnly, problems);
  // Swift 包装源
  if (!(fs.existsSync(SHERPA_SWIFT.dst) && sha256(SHERPA_SWIFT.dst) === SHERPA_SWIFT.sha256)) {
    if (checkOnly) problems.push('SherpaOnnx.swift 缺失或校验和不符');
    else {
      download(SHERPA_SWIFT.url, SHERPA_SWIFT.dst);
      const got = sha256(SHERPA_SWIFT.dst);
      if (got !== SHERPA_SWIFT.sha256) { fs.unlinkSync(SHERPA_SWIFT.dst); problems.push(`SherpaOnnx.swift sha256 不符（实得 ${got.slice(0, 12)}…）`); }
      else console.log('  ✓ SherpaOnnx.swift');
    }
  } else console.log('  ✓ SherpaOnnx.swift（已就位）');
  // 两个 Package.swift（内容确定，每次重写，幂等）
  for (const [pkg, text] of Object.entries(PACKAGE_SWIFT)) {
    const p = path.join(VENDOR, pkg, 'Package.swift');
    if (!checkOnly) { fs.mkdirSync(path.dirname(p), { recursive: true }); if (!fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== text) fs.writeFileSync(p, text); }
    else if (!fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== text) problems.push(`${pkg}/Package.swift 缺失或过期`);
  }
  if (wantPokka) fetchPokkaCore(checkOnly, problems);
  if (problems.length) {
    console.error('✗ 原生依赖未就位：\n  - ' + problems.join('\n  - '));
    if (checkOnly) console.error('  跑 `node scripts/fetch-native-deps.js` 拉取');
    process.exit(1);
  }
  console.log(`原生依赖就位：sherpa-onnx ${SHERPA_VERSION} · onnxruntime ${ORT_VERSION} → app/native/vendor/`);
}

// iOS 切片里各 .framework 的 Info.plist MinimumOSVersion 抬到 App 的系统下限（build/os-floor.config.js）。
//
// 2026-09-14 真实报障：TestFlight 上传后 Apple 回 ITMS-90208「onnxruntime.framework does not support the minimum
// OS Version specified in the Info.plist」。上游 onnxruntime 的 iOS 切片是**静态库**、Info.plist 写着 13.0；
// SwiftPM 把它包成随 App 带的动态框架时，二进制按 App 的部署目标（16.4）链出来，Info.plist 却原样沿用 13.0 ——
// 声明比二进制低，整包判无效（归档、导出、altool 上传都不报，隔几分钟邮件才来）。
// 抬到下限而不是删键：比二进制高是允许的（SherpaOnnxC 的二进制是 13.0，抬到 16.4 也合法）。
// 改的是解压出来的文件，不是 zip，所以 .sha256 戳（校验的是 zip）不受影响；每次跑都重判，幂等。
function normalizeIosMinOS(checkOnly, problems) {
  const floor = OS_FLOOR.FLOOR.ios;
  for (const a of ARTIFACTS.filter((x) => x.slice === 'ios')) {
    const xc = path.join(VENDOR, a.pkg, a.slice, a.name);
    if (!fs.existsSync(xc)) continue;
    for (const slice of fs.readdirSync(xc)) {
      const sliceDir = path.join(xc, slice);
      if (!fs.statSync(sliceDir).isDirectory()) continue;
      for (const fw of fs.readdirSync(sliceDir).filter((n) => n.endsWith('.framework'))) {
        const plist = path.join(sliceDir, fw, 'Info.plist');
        if (!fs.existsSync(plist)) continue;
        let cur = '';
        try { cur = execFileSync('plutil', ['-extract', 'MinimumOSVersion', 'raw', plist], { encoding: 'utf8' }).trim(); } catch (_) { cur = ''; }
        if (cur && OS_FLOOR.cmp(cur, floor) >= 0) continue;
        const where = `${a.pkg}/${a.slice}/${a.name}/${slice}/${fw}`;
        if (checkOnly) { problems.push(`${where} 的 MinimumOSVersion=${cur || '（无）'} 低于 App 下限 ${floor}（上传会被 ITMS-90208 拒）`); continue; }
        execFileSync('plutil', ['-replace', 'MinimumOSVersion', '-string', floor, plist]);
        console.log(`  ✓ ${where} MinimumOSVersion ${cur || '（无）'} → ${floor}`);
      }
    }
  }
}

// macOS 切片里各 .framework 的符号链接整理（ITMS-90332，issue #500）。
//
// 2026-09-28 发版实测：上游 csukuangfj/onnxruntime-libs 09-17 重打的 macOS 切片在 Versions/A 里
// 带三条解析不了的符号链接 —— Versions/A/A（自指循环）、Versions/A/Headers/Headers 与
// Versions/A/Resources/Resources（按自身目录解析后悬空）。altool 上传报「No errors」（那只覆盖
// 传输），ASC 侧 build 静默消失、不进 PROCESSING，只有收件箱「Action needed」邮件里躺着
// ITMS-90332。当天手工删链接救急；这里根治：解压后自动做同样的事，每次跑都重判，幂等。
//
// 判定按「链接解析后是否存在」（悬空与自指循环 fs.existsSync 都为假），不点名三条路径 ——
// 上游再重打时坏链可能换名字。规则只有两条：
//   · Versions/<ver>/ 内部解析不了的链接：删（就是那次的三条）；
//   · 其它位置（框架顶层四链接、Versions/Current）解析不了：**不删**，报问题 —— 那说明上游
//     换了形状，删顶层链接只会把「形状坏了」变成「文件丢了」。macOS 合法形状不止一种
//     （deep bundle 与扁平都行），所以这道门只钉「没有解析不了的链接」，不钉骨架。
function normalizeMacosBundleShape(checkOnly, problems, vendorDir = VENDOR) {
  for (const a of ARTIFACTS.filter((x) => x.slice === 'macos')) {
    const xc = path.join(vendorDir, a.pkg, a.slice, a.name);
    if (!fs.existsSync(xc)) continue;
    for (const slice of fs.readdirSync(xc)) {
      const sliceDir = path.join(xc, slice);
      if (!fs.statSync(sliceDir).isDirectory()) continue;
      for (const fw of fs.readdirSync(sliceDir).filter((n) => n.endsWith('.framework'))) {
        normalizeOneMacosFramework(path.join(sliceDir, fw), `${a.pkg}/${a.slice}/${a.name}/${slice}/${fw}`, checkOnly, problems);
      }
    }
  }
}

// 收集一个 framework 里全部符号链接（不跟进 —— 跟进会在自指循环上转圈）。
function frameworkSymlinks(fwDir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) out.push(p);
      else if (e.isDirectory()) walk(p);
    }
  };
  walk(fwDir);
  return out;
}

function normalizeOneMacosFramework(fwDir, where, checkOnly, problems) {
  const rel = (p) => path.relative(fwDir, p);
  const links = frameworkSymlinks(fwDir);
  const junk = new Set();
  for (const link of links) {
    if (fs.existsSync(link)) continue; // 解析得了的不归这道门管
    // 链接自身在 Versions/<ver>/ 或更深才算内部垃圾；顶层与 Versions/ 直下（如 Current 选择符）是
    // 结构位，走下面的只报不删。parent 相对深度 ≥2 ⇔ 链接至少在某个版本目录之内。
    const depthInVersions = rel(link).split(path.sep)[0] === 'Versions' && rel(path.dirname(link)).split(path.sep).length >= 2;
    if (depthInVersions) junk.add(link);
  }
  for (const link of junk) {
    if (checkOnly) { problems.push(`${where}: 符号链接 ${rel(link)} 悬空/自指（ITMS-90332：上传后 ASC 静默拒包）—— 跑 node scripts/fetch-native-deps.js 修`); continue; }
    fs.unlinkSync(link);
    console.log(`  ✓ ${where}: 删悬空/自指符号链接 ${rel(link)}`);
  }
  // 结构校验（只报，不删）：除内部垃圾外，框架里仍不许有解析不了的链接 —— 顶层结构坏了说明
  // 上游换了形状，删顶层链接只会把「形状坏了」变成「文件丢了」。
  for (const link of links) {
    if (junk.has(link) || fs.existsSync(link)) continue;
    problems.push(`${where}: 结构符号链接 ${rel(link)} 解析不了 —— 上游形状变了，先比对 #500 记录的形状再定`);
  }
}

if (require.main === module) main();
module.exports = { ARTIFACTS, SHERPA_SWIFT, PACKAGE_SWIFT, POKKA_ARTIFACT, POKKA_PACKAGE_SWIFT, POKKA_VERSION, fetchPokkaCore, VENDOR, SHERPA_VERSION, ORT_VERSION, normalizeIosMinOS, normalizeMacosBundleShape };
