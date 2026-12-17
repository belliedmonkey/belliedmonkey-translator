// scripts/lib/mac-dmg-layout.js — 无头封装 HFS+ macOS 拖放安装 DMG（纯 JS .DS_Store + Carbon Alias v2 + Retina 背景）
//
// 为什么不用裸 `hdiutil create -srcfolder`（默认 APFS、无 .DS_Store）也不用 Finder AppleScript：
//   1. 无 .DS_Store 时，Finder 会继承用户当前默认视图模式（画廊/列表/分栏；画廊视图下中央大图无法拖入），
//      且图标按字母序倒置（Applications 在左、App 在右）、窗口尺寸与图标大小失控；
//   2. `SetFile -a C` 只有在挂载后的 HFS+ 卷根目录执行才会写进卷根 FinderInfo（avbstClinmedz），
//      仅在打包前对 staging 目录执行在 APFS 卷上无效；
//   3. Finder AppleScript (`osascript 'tell application "Finder"'`) 在无头/CI/未授权环境会触发
//      Automation TCC 弹窗卡死；纯 JS 写 Buddy allocator (.DS_Store) + Carbon Alias v2 零弹窗、零外部依赖。
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const DEFAULT_VOL_NAME = 'BelliedMonkey Translator';
const BG_FILE_NAME = '.background.tiff';
const DS_STORE_FILE_NAME = '.DS_Store';
const VOLUME_ICON_FILE_NAME = '.VolumeIcon.icns';
const DS_STORE_MAGIC = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x42, 0x75, 0x64, 0x31]); // \x00\x00\x00\x01Bud1

const DEFAULT_LAYOUT = Object.freeze({
  windowWidth: 660,
  windowHeight: 400,
  windowX: 120,
  windowY: 140,
  iconSize: 128,
  appPos: Object.freeze({ x: 195, y: 200 }),
  appsPos: Object.freeze({ x: 465, y: 200 }),
  bgColorRgb: Object.freeze([0.961, 0.918, 0.847]), // #f5ead8 Organic warm cream
});

const MAC_EPOCH_OFFSET_SEC = 2082844800; // 1904-01-01 .. 1970-01-01

function macEpochSec(date) {
  const d = date instanceof Date ? date : new Date(date || 0);
  const ms = Number.isFinite(d.getTime()) ? d.getTime() : 0;
  return (Math.floor(ms / 1000) + MAC_EPOCH_OFFSET_SEC) >>> 0;
}

// ── 1. Pure-JS macOS Carbon Alias v2 builder (HFS+ volume root -> file) ──────
function buildHfsAliasV2({
  volName,
  volCreatedAt,
  fileName,
  fileInode,
  fileCreatedAt,
  parentInode = 2,
}) {
  if (!volName) throw new Error('buildHfsAliasV2: volName is required');
  if (!fileName) throw new Error('buildHfsAliasV2: fileName is required');
  if (!Number.isInteger(fileInode) || fileInode <= 0) {
    throw new Error(`buildHfsAliasV2: fileInode must be a positive integer, got ${fileInode}`);
  }
  const volNameBuf = Buffer.from(volName, 'utf8');
  const fileNameBuf = Buffer.from(fileName, 'utf8');
  if (volNameBuf.length > 27) throw new Error(`HFS+ alias volName > 27 bytes: ${volName}`);
  if (fileNameBuf.length > 63) throw new Error(`HFS+ alias fileName > 63 bytes: ${fileName}`);

  const volNameFixed = Buffer.alloc(28);
  volNameFixed[0] = volNameBuf.length;
  volNameBuf.copy(volNameFixed, 1);

  const fileNameFixed = Buffer.alloc(64);
  fileNameFixed[0] = fileNameBuf.length;
  fileNameBuf.copy(fileNameFixed, 1);

  const tlvs = [];
  const addTlv = (type, payload) => {
    const pad = payload.length % 2 === 1 ? 1 : 0;
    const b = Buffer.alloc(4 + payload.length + pad);
    b.writeInt16BE(type, 0);
    b.writeUInt16BE(payload.length, 2);
    payload.copy(b, 4);
    tlvs.push(b);
  };

  // Tag 0: parent directory name (volume root name)
  addTlv(0, volNameBuf);
  // Tag 1: CNID path (parent = HFS+ root CNID 2)
  const cnidPath = Buffer.alloc(4);
  cnidPath.writeUInt32BE(parentInode >>> 0, 0);
  addTlv(1, cnidPath);
  // Tag 2: Carbon HFS path "VolName:fileName"
  addTlv(2, Buffer.from(`${volName}:${fileName}`, 'utf8'));
  // Tag 14: Unicode filename (uint16 UTF-16 code unit count + UTF-16BE)
  const u16File = Buffer.from(fileName, 'utf16le').swap16();
  const tag14 = Buffer.alloc(2 + u16File.length);
  tag14.writeUInt16BE(fileName.length, 0);
  u16File.copy(tag14, 2);
  addTlv(14, tag14);
  // Tag 15: Unicode volume name
  const u16Vol = Buffer.from(volName, 'utf16le').swap16();
  const tag15 = Buffer.alloc(2 + u16Vol.length);
  tag15.writeUInt16BE(volName.length, 0);
  u16Vol.copy(tag15, 2);
  addTlv(15, tag15);
  // Tag 18: POSIX path relative to volume root
  addTlv(18, Buffer.from(`/${fileName}`, 'utf8'));
  // Tag 19: Volume mount point
  addTlv(19, Buffer.from(`/Volumes/${volName}`, 'utf8'));
  // End marker (-1, length 0)
  const endMarker = Buffer.alloc(4);
  endMarker.writeInt16BE(-1, 0);
  endMarker.writeUInt16BE(0, 2);
  tlvs.push(endMarker);

  const tlvBuf = Buffer.concat(tlvs);
  const headerLen = 150;
  const totalLen = headerLen + tlvBuf.length;

  const hdr = Buffer.alloc(headerLen);
  let o = 0;
  hdr.writeUInt32BE(0, o); o += 4;                             // user type
  hdr.writeUInt16BE(totalLen, o); o += 2;                      // record size
  hdr.writeUInt16BE(2, o); o += 2;                             // alias version 2
  hdr.writeUInt16BE(0, o); o += 2;                             // kind: 0 = file
  volNameFixed.copy(hdr, o); o += 28;                          // Pascal volName (1+27)
  hdr.writeUInt32BE(macEpochSec(volCreatedAt), o); o += 4;     // volume creation date
  hdr.write('H+', o, 2, 'ascii'); o += 2;                      // HFS+ filesystem signature
  hdr.writeUInt16BE(5, o); o += 2;                             // disk type: 5 = ejectable/other
  hdr.writeUInt32BE(parentInode >>> 0, o); o += 4;             // parent CNID (2 = root)
  fileNameFixed.copy(hdr, o); o += 64;                         // Pascal fileName (1+63)
  hdr.writeUInt32BE(fileInode >>> 0, o); o += 4;               // file CNID
  hdr.writeUInt32BE(macEpochSec(fileCreatedAt), o); o += 4;    // file creation date
  hdr.writeUInt32BE(0, o); o += 4;                             // file type
  hdr.writeUInt32BE(0, o); o += 4;                             // file creator
  hdr.writeInt16BE(0, o); o += 2;                              // nlvlFrom
  hdr.writeInt16BE(0, o); o += 2;                              // nlvlTo
  hdr.writeUInt32BE(0x00000d02, o); o += 4;                    // volume attributes
  hdr.writeUInt16BE(0, o); o += 2;                             // volume fs id
  // remaining 10 bytes reserved zero
  return Buffer.concat([hdr, tlvBuf]);
}

// ── 2. Pure-JS macOS .DS_Store Buddy-allocator + B-tree writer ───────────────
function encodeDsStoreRecord({ fileName, structId, dataType, value }) {
  const nameU16 = Buffer.from(fileName, 'utf16le').swap16();
  const nameLen = Buffer.alloc(4);
  nameLen.writeUInt32BE(fileName.length, 0);
  const sId = Buffer.from(structId, 'ascii');
  const dType = Buffer.from(dataType, 'ascii');
  if (sId.length !== 4) throw new Error(`structId must be 4 ascii chars: ${structId}`);
  if (dType.length !== 4) throw new Error(`dataType must be 4 ascii chars: ${dataType}`);

  let payload;
  if (dataType === 'blob') {
    const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(buf.length, 0);
    payload = Buffer.concat([len, buf]);
  } else if (dataType === 'long') {
    payload = Buffer.alloc(4);
    payload.writeUInt32BE(value >>> 0, 0);
  } else if (dataType === 'type') {
    payload = Buffer.from(value, 'ascii');
    if (payload.length !== 4) throw new Error(`type value must be 4 ascii chars: ${value}`);
  } else {
    throw new Error(`Unsupported DS_Store dataType: ${dataType}`);
  }
  return Buffer.concat([nameLen, nameU16, sId, dType, payload]);
}

function compareDsStoreRecords(a, b) {
  const fa = a.fileName.toLowerCase();
  const fb = b.fileName.toLowerCase();
  if (fa !== fb) return fa < fb ? -1 : 1;
  if (a.structId !== b.structId) return a.structId < b.structId ? -1 : 1;
  return 0;
}

function encodeIlocBlob(x, y) {
  const b = Buffer.alloc(16);
  b.writeUInt32BE(Math.round(x) >>> 0, 0);
  b.writeUInt32BE(Math.round(y) >>> 0, 4);
  b.writeUInt32BE(0xffffffff, 8);
  b.writeUInt32BE(0xffff0000, 12);
  return b;
}

function buildDsStoreBuffer(records) {
  const sorted = [...records].sort(compareDsStoreRecords);
  const encoded = sorted.map(encodeDsStoreRecord);

  // Leaf B-tree node (block 2, 4096 bytes)
  const leafSize = 4096;
  const leaf = Buffer.alloc(leafSize);
  let lo = 0;
  leaf.writeUInt32BE(0, lo); lo += 4;               // P = 0 (leaf)
  leaf.writeUInt32BE(encoded.length, lo); lo += 4;  // record count
  for (const r of encoded) {
    if (lo + r.length > leafSize) throw new Error('DS_Store leaf node overflow (>4096B)');
    r.copy(leaf, lo);
    lo += r.length;
  }

  // B-tree superblock DSDB (block 1, 32 bytes)
  const dsdb = Buffer.alloc(32);
  dsdb.writeUInt32BE(2, 0);               // root block id = 2
  dsdb.writeUInt32BE(0, 4);               // tree height = 0 (root is leaf)
  dsdb.writeUInt32BE(encoded.length, 8);  // total records
  dsdb.writeUInt32BE(1, 12);              // node count = 1
  dsdb.writeUInt32BE(leafSize, 16);       // page size = 4096

  // Buddy allocator layout (offsets relative to byte 4 after alignment dword):
  //   Block 0 (allocator bookkeeping): offset 0x2000 (8192), size 2048 (2^11)
  //   Block 1 (DSDB):                  offset 0x0020 (32),   size 32   (2^5)
  //   Block 2 (leaf node):             offset 0x1000 (4096), size 4096 (2^12)
  const dataAreaSize = 16384;
  const rootOff = 0x2000;
  const rootSize = 2048;

  const alloc = Buffer.alloc(rootSize);
  let ao = 0;
  alloc.writeUInt32BE(3, ao); ao += 4; // 3 blocks (0, 1, 2)
  alloc.writeUInt32BE(0, ao); ao += 4; // unknown = 0
  alloc.writeUInt32BE(rootOff | 11, ao); ao += 4; // block 0
  alloc.writeUInt32BE(0x0020 | 5, ao); ao += 4;   // block 1
  alloc.writeUInt32BE(0x1000 | 12, ao); ao += 4;  // block 2
  ao += (256 - 3) * 4;                            // remaining 253 slots in 256-entry block table

  // TOC: 1 entry ("DSDB" -> block 1)
  alloc.writeUInt32BE(1, ao); ao += 4;
  alloc[ao++] = 4;
  alloc.write('DSDB', ao, 4, 'ascii'); ao += 4;
  alloc.writeUInt32BE(1, ao); ao += 4;

  // Exact power-of-2 free lists partitioning unused bytes inside [0, 16384):
  const freeByPow = new Map([
    [6, [64]],
    [7, [128]],
    [8, [256]],
    [9, [512]],
    [10, [1024]],
    [11, [2048, 10240]],
    [12, [12288]],
  ]);
  for (let pow = 0; pow < 32; pow++) {
    const list = freeByPow.get(pow) || [];
    alloc.writeUInt32BE(list.length, ao); ao += 4;
    for (const addr of list) {
      alloc.writeUInt32BE(addr, ao); ao += 4;
    }
  }

  const file = Buffer.alloc(4 + dataAreaSize);
  DS_STORE_MAGIC.copy(file, 0);
  file.writeUInt32BE(rootOff, 8);
  file.writeUInt32BE(rootSize, 12);
  file.writeUInt32BE(rootOff, 16);
  dsdb.copy(file, 4 + 0x0020);
  leaf.copy(file, 4 + 0x1000);
  alloc.copy(file, 4 + rootOff);
  return file;
}

function buildBwspPlistXml(layout = DEFAULT_LAYOUT) {
  const x = layout.windowX != null ? layout.windowX : DEFAULT_LAYOUT.windowX;
  const y = layout.windowY != null ? layout.windowY : DEFAULT_LAYOUT.windowY;
  const w = layout.windowWidth != null ? layout.windowWidth : DEFAULT_LAYOUT.windowWidth;
  const h = layout.windowHeight != null ? layout.windowHeight : DEFAULT_LAYOUT.windowHeight;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    '  <key>ContainerShowSidebar</key><false/>',
    '  <key>PreviewPaneVisibility</key><false/>',
    '  <key>ShowPathbar</key><false/>',
    '  <key>ShowSidebar</key><false/>',
    '  <key>ShowStatusBar</key><false/>',
    '  <key>ShowTabView</key><false/>',
    '  <key>ShowToolbar</key><false/>',
    '  <key>SidebarWidth</key><integer>180</integer>',
    `  <key>WindowBounds</key><string>{{${x}, ${y}}, {${w}, ${h}}}</string>`,
    '</dict></plist>',
  ].join('\n');
}

function buildIcvpPlistXml({ aliasBuf, layout = DEFAULT_LAYOUT }) {
  const iconSize = layout.iconSize != null ? layout.iconSize : DEFAULT_LAYOUT.iconSize;
  const rgb = layout.bgColorRgb || DEFAULT_LAYOUT.bgColorRgb;
  const aliasLine = aliasBuf
    ? `  <key>backgroundImageAlias</key><data>${aliasBuf.toString('base64')}</data>\n  <key>backgroundType</key><integer>2</integer>`
    : '  <key>backgroundType</key><integer>1</integer>';
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    '  <key>arrangeBy</key><string>none</string>',
    `  <key>backgroundColorBlue</key><real>${rgb[2]}</real>`,
    `  <key>backgroundColorGreen</key><real>${rgb[1]}</real>`,
    `  <key>backgroundColorRed</key><real>${rgb[0]}</real>`,
    aliasLine,
    '  <key>gridOffsetX</key><real>0.0</real>',
    '  <key>gridOffsetY</key><real>0.0</real>',
    '  <key>gridSpacing</key><real>100.0</real>',
    `  <key>iconSize</key><real>${iconSize.toFixed(1)}</real>`,
    '  <key>labelOnBottom</key><true/>',
    '  <key>scrollPositionX</key><real>0.0</real>',
    '  <key>scrollPositionY</key><real>0.0</real>',
    '  <key>showIconPreview</key><false/>',
    '  <key>showItemInfo</key><false/>',
    '  <key>textSize</key><real>12.0</real>',
    '  <key>viewOptionsVersion</key><integer>1</integer>',
    '</dict></plist>',
  ].join('\n');
}

function xmlPlistToBinary(xml, _deps = {}) {
  const runExecFile = _deps.execFileSync || execFileSync;
  return runExecFile('plutil', ['-convert', 'binary1', '-o', '-', '-'], {
    input: Buffer.from(xml, 'utf8'),
  });
}

function buildDmgDsStore({
  volName = DEFAULT_VOL_NAME,
  appName = 'BelliedMonkey Translator.app',
  bgFileName = BG_FILE_NAME,
  volCreatedAt,
  bgInode,
  bgCreatedAt,
  layout = DEFAULT_LAYOUT,
  _deps = {},
}) {
  const aliasBuf = bgInode
    ? buildHfsAliasV2({
        volName,
        volCreatedAt,
        fileName: bgFileName,
        fileInode: bgInode,
        fileCreatedAt: bgCreatedAt || volCreatedAt,
      })
    : null;

  const toBin = _deps.xmlPlistToBinary || ((xml) => xmlPlistToBinary(xml, _deps));
  const bwspBin = toBin(buildBwspPlistXml(layout));
  const icvpBin = toBin(buildIcvpPlistXml({ aliasBuf, layout }));
  const appPos = layout.appPos || DEFAULT_LAYOUT.appPos;
  const appsPos = layout.appsPos || DEFAULT_LAYOUT.appsPos;

  return buildDsStoreBuffer([
    { fileName: '.', structId: 'bwsp', dataType: 'blob', value: bwspBin },
    { fileName: '.', structId: 'icvp', dataType: 'blob', value: icvpBin },
    { fileName: '.', structId: 'vSrn', dataType: 'long', value: 1 },
    { fileName: '.', structId: 'vstl', dataType: 'type', value: 'icnv' },
    { fileName: appName, structId: 'Iloc', dataType: 'blob', value: encodeIlocBlob(appPos.x, appPos.y) },
    { fileName: 'Applications', structId: 'Iloc', dataType: 'blob', value: encodeIlocBlob(appsPos.x, appsPos.y) },
  ]);
}

function isValidDsStoreHeader(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 36) return false;
  return buf.subarray(0, DS_STORE_MAGIC.length).equals(DS_STORE_MAGIC);
}

// ── 3. Native macOS CoreGraphics Retina background TIFF generator ────────────
// 使用系统内置 Swift + AppKit/CoreGraphics + tiffutil 生成 1x/2x HiDPI TIFF，零第三方依赖。
const SWIFT_BG_RENDERER = `
import AppKit
import CoreGraphics
import Foundation

func render(to path: String, scale: Int) throws {
    let s = CGFloat(scale)
    let W = 660 * scale
    let H = 400 * scale
    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: W,
        pixelsHigh: H,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    ) else {
        throw NSError(domain: "DmgBg", code: 1, userInfo: [NSLocalizedDescriptionKey: "Failed to allocate bitmap"])
    }

    guard let gctx = NSGraphicsContext(bitmapImageRep: rep) else {
        throw NSError(domain: "DmgBg", code: 2, userInfo: [NSLocalizedDescriptionKey: "Failed to create graphics context"])
    }
    let flipped = NSGraphicsContext(cgContext: gctx.cgContext, flipped: true)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = flipped
    let cg = flipped.cgContext

    // Flip coordinate system so y=0 is top, matching Finder Iloc layout
    cg.translateBy(x: 0, y: CGFloat(H))
    cg.scaleBy(x: 1, y: -1)

    // 1. Warm Organic cream gradient (#f8f1e5 -> #f0e5d3)
    let cs = CGColorSpaceCreateDeviceRGB()
    let colors = [
        CGColor(colorSpace: cs, components: [248.0/255.0, 241.0/255.0, 229.0/255.0, 1.0])!,
        CGColor(colorSpace: cs, components: [240.0/255.0, 229.0/255.0, 211.0/255.0, 1.0])!,
    ] as CFArray
    if let grad = CGGradient(colorsSpace: cs, colors: colors, locations: [0.0, 1.0]) {
        cg.drawLinearGradient(
            grad,
            start: CGPoint(x: 0, y: 0),
            end: CGPoint(x: 0, y: CGFloat(H)),
            options: []
        )
    }

    // 2. Smooth vector terracotta arrow centered between App (x=195,y=200) and Applications (x=465,y=200)
    let cx = 330.0 * s
    let cy = 198.0 * s
    let shaftHalf = 30.0 * s
    let head = 13.5 * s
    cg.setStrokeColor(CGColor(colorSpace: cs, components: [178.0/255.0, 98.0/255.0, 45.0/255.0, 1.0])!)
    cg.setLineWidth(3.6 * s)
    cg.setLineCap(.round)
    cg.setLineJoin(.round)

    cg.beginPath()
    cg.move(to: CGPoint(x: cx - shaftHalf, y: cy))
    cg.addLine(to: CGPoint(x: cx + shaftHalf - 1.5 * s, y: cy))
    cg.strokePath()

    cg.beginPath()
    cg.move(to: CGPoint(x: cx + shaftHalf - head, y: cy - head))
    cg.addLine(to: CGPoint(x: cx + shaftHalf, y: cy))
    cg.addLine(to: CGPoint(x: cx + shaftHalf - head, y: cy + head))
    cg.strokePath()

    // 3. Crisp bilingual typography (native SF Pro + PingFang SC fallback)
    let para = NSMutableParagraphStyle()
    para.alignment = .center

    let titleAttrs: [NSAttributedString.Key: Any] = [
        .font: NSFont.systemFont(ofSize: 22.0 * s, weight: .semibold),
        .foregroundColor: NSColor(calibratedRed: 32.0/255.0, green: 30.0/255.0, blue: 29.0/255.0, alpha: 1.0),
        .paragraphStyle: para,
    ]
    let title = "BelliedMonkey Translator" as NSString
    title.draw(in: NSRect(x: 0, y: 38.0 * s, width: CGFloat(W), height: 34.0 * s), withAttributes: titleAttrs)

    let subAttrs: [NSAttributedString.Key: Any] = [
        .font: NSFont.systemFont(ofSize: 13.0 * s, weight: .regular),
        .foregroundColor: NSColor(calibratedRed: 106.0/255.0, green: 98.0/255.0, blue: 85.0/255.0, alpha: 1.0),
        .paragraphStyle: para,
    ]
    let sub = "Drag to Applications  \\u{00B7}  \\u{62D6}\\u{5165}\\u{53F3}\\u{4FA7}\\u{300C}\\u{5E94}\\u{7528}\\u{7A0B}\\u{5E8F}\\u{300D}\\u{5B8C}\\u{6210}\\u{5B89}\\u{88C5}" as NSString
    sub.draw(in: NSRect(x: 0, y: 74.0 * s, width: CGFloat(W), height: 24.0 * s), withAttributes: subAttrs)

    NSGraphicsContext.restoreGraphicsState()

    guard let png = rep.representation(using: .png, properties: [:]) else {
        throw NSError(domain: "DmgBg", code: 3, userInfo: [NSLocalizedDescriptionKey: "Failed to encode PNG"])
    }
    try png.write(to: URL(fileURLWithPath: path))
}

let args = CommandLine.arguments
guard args.count >= 3 else {
    fputs("Usage: swift - <bg1x.png> <bg2x.png>\\n", stderr)
    exit(2)
}
try render(to: args[1], scale: 1)
try render(to: args[2], scale: 2)
`;

function generateDmgBackgroundTiff(outTiffPath, _deps = {}) {
  const runExecFile = _deps.execFileSync || execFileSync;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-dmg-bg-'));
  const bg1x = path.join(tmpDir, 'bg-1x.png');
  const bg2x = path.join(tmpDir, 'bg-2x.png');
  const modCache = path.join(tmpDir, 'modcache');
  fs.mkdirSync(modCache, { recursive: true });
  try {
    runExecFile('swift', ['-module-cache-path', modCache, '-', bg1x, bg2x], {
      input: SWIFT_BG_RENDERER,
      env: Object.assign({}, process.env, {
        CLANG_MODULE_CACHE_PATH: modCache,
        SWIFT_MODULECACHE_PATH: modCache,
      }),
      stdio: ['pipe', 'inherit', 'inherit'],
    });
    runExecFile('tiffutil', ['-cathidpicheck', bg1x, bg2x, '-out', outTiffPath], {
      stdio: 'inherit',
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function dirSizeBytes(rootDir) {
  let total = 0;
  const stack = [rootDir];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) {
      const p = path.join(cur, e.name);
      try {
        const st = fs.lstatSync(p);
        if (st.isDirectory() && !st.isSymbolicLink()) stack.push(p);
        else total += st.size;
      } catch (_) {}
    }
  }
  return total;
}

function computeHfsResizeMiB(stageBytes) {
  const stageMiB = Math.ceil(stageBytes / (1024 * 1024));
  const headroom = Math.max(40, Math.ceil(stageMiB * 0.35));
  return Math.max(80, stageMiB + headroom);
}

// ── 4. End-to-end headless HFS+ DMG assembler ────────────────────────────────
function assembleHfsDmg({
  appPath,
  outDmg,
  tmpRoot,
  volName = DEFAULT_VOL_NAME,
  appName = 'BelliedMonkey Translator.app',
  signIdentity = null,
  layout = DEFAULT_LAYOUT,
  _deps = {},
}) {
  if (!appPath || !fs.existsSync(appPath)) throw new Error(`assembleHfsDmg: appPath not found: ${appPath}`);
  if (!outDmg) throw new Error('assembleHfsDmg: outDmg is required');
  const runExecFile = _deps.execFileSync || execFileSync;
  const runSpawn = _deps.spawnSync || spawnSync;
  const genBg = _deps.generateDmgBackgroundTiff || generateDmgBackgroundTiff;

  const ownTmp = !tmpRoot;
  const workTmp = tmpRoot || fs.mkdtempSync(path.join(os.tmpdir(), 'mt-hfs-dmg-'));
  const stageDir = path.join(workTmp, 'dmg-stage');
  const rwDmg = path.join(workTmp, 'rw.dmg');
  const rwMnt = path.join(workTmp, 'rw-mnt');

  fs.mkdirSync(stageDir, { recursive: true });
  fs.mkdirSync(rwMnt, { recursive: true });

  try {
    // 1. Copy signed .app (stripping macOS provenance/quarantine xattrs) + /Applications symlink
    runExecFile('ditto', ['--noextattr', appPath, path.join(stageDir, appName)], { stdio: 'inherit' });
    fs.symlinkSync('/Applications', path.join(stageDir, 'Applications'));

    // 2. Volume icon + HiDPI Retina background TIFF
    const appIcns = path.join(appPath, 'Contents', 'Resources', 'AppIcon.icns');
    const hasVolIcon = fs.existsSync(appIcns);
    if (hasVolIcon) {
      fs.copyFileSync(appIcns, path.join(stageDir, VOLUME_ICON_FILE_NAME));
    }
    genBg(path.join(stageDir, BG_FILE_NAME), _deps);

    // 3. Create writable HFS+ UDRW image with dynamic headroom for .DS_Store + Finder metadata
    const resizeMiB = computeHfsResizeMiB(dirSizeBytes(stageDir));
    fs.rmSync(rwDmg, { force: true });
    runExecFile('hdiutil', [
      'create',
      '-volname', volName,
      '-srcfolder', stageDir,
      '-fs', 'HFS+',
      '-format', 'UDRW',
      '-ov',
      rwDmg,
    ], { stdio: 'inherit' });
    runExecFile('hdiutil', ['resize', '-size', `${resizeMiB}m`, rwDmg], { stdio: 'inherit' });

    // 4. Mount read-write (-nobrowse), activate volume icon + hidden flags, write pure-JS .DS_Store
    runExecFile('hdiutil', ['attach', rwDmg, '-readwrite', '-nobrowse', '-mountpoint', rwMnt], { stdio: 'inherit' });
    try {
      // Clear stray provenance xattrs BEFORE SetFile (SetFile stores flags in com.apple.FinderInfo)
      runSpawn('xattr', ['-cr', rwMnt], { stdio: 'ignore' });
      runSpawn('SetFile', ['-a', 'V', path.join(rwMnt, BG_FILE_NAME)], { stdio: 'ignore' });
      if (hasVolIcon) {
        runSpawn('SetFile', ['-a', 'V', path.join(rwMnt, VOLUME_ICON_FILE_NAME)], { stdio: 'ignore' });
        runExecFile('SetFile', ['-a', 'C', rwMnt], { stdio: 'inherit' });
      }

      const volStat = fs.statSync(rwMnt);
      const bgStat = fs.statSync(path.join(rwMnt, BG_FILE_NAME));
      const dsBuf = buildDmgDsStore({
        volName,
        appName,
        bgFileName: BG_FILE_NAME,
        volCreatedAt: volStat.birthtime || volStat.ctime,
        bgInode: bgStat.ino,
        bgCreatedAt: bgStat.birthtime || bgStat.ctime,
        layout,
        _deps,
      });
      fs.writeFileSync(path.join(rwMnt, DS_STORE_FILE_NAME), dsBuf);
      fs.rmSync(path.join(rwMnt, '.fseventsd'), { recursive: true, force: true });

      // Ensure HFS+ round-trip kept deep code signature intact
      runExecFile('codesign', ['--verify', '--deep', '--strict', path.join(rwMnt, appName)], { stdio: 'inherit' });
    } finally {
      runSpawn('hdiutil', ['detach', rwMnt, '-force'], { stdio: 'inherit' });
    }

    // 5. Compress to read-only UDZO (zlib-level=9) and Developer ID sign outer DMG
    fs.rmSync(outDmg, { force: true });
    runExecFile('hdiutil', [
      'convert', rwDmg,
      '-format', 'UDZO',
      '-imagekey', 'zlib-level=9',
      '-o', outDmg,
    ], { stdio: 'inherit' });

    if (signIdentity) {
      runExecFile('codesign', ['--force', '--sign', signIdentity, '--timestamp', outDmg], { stdio: 'inherit' });
    }

    return { stageDir, resizeMiB };
  } finally {
    if (ownTmp) fs.rmSync(workTmp, { recursive: true, force: true });
  }
}

module.exports = {
  DEFAULT_VOL_NAME,
  BG_FILE_NAME,
  DS_STORE_FILE_NAME,
  VOLUME_ICON_FILE_NAME,
  DS_STORE_MAGIC,
  DEFAULT_LAYOUT,
  macEpochSec,
  buildHfsAliasV2,
  encodeDsStoreRecord,
  compareDsStoreRecords,
  encodeIlocBlob,
  buildDsStoreBuffer,
  buildBwspPlistXml,
  buildIcvpPlistXml,
  xmlPlistToBinary,
  buildDmgDsStore,
  isValidDsStoreHeader,
  generateDmgBackgroundTiff,
  computeHfsResizeMiB,
  assembleHfsDmg,
};
