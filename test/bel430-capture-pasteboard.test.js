// test/bel430-capture-pasteboard.test.js — BEL-430 (PROD-Q1-01):
// Verifies MTQuickCapture atomic non-destructive clipboard snapshot/restore contract:
//   1. Static source invariants (all platforms): >=16 MiB Retina budget, explicit truncated state,
//      non-destructive restore (never calls clearContents when truncated), pre-Cmd+C abort when
//      truncated, and preservation of .tiff / .pdf / com.apple.flat-rtfd within budget.
//   2. Live macOS isolated pasteboard verification (com.belliedmonkey.bench.q1, NEVER touching
//      NSPasteboard.general):
//      - Unmodified eval/bench/runners/quick-pasteboard-mac.swift linked directly with
//        app/native/capture.swift: 10/10 (7/7 core + 3/3 edge-audit: PNG+TIFF, RTF+PDF+RTFD,
//        2.48 MiB Retina PNG) byte-for-byte exact + 3/3 privacy/echo guards + general untouched.
//      - Extended boundary & overflow suite: legitimately empty clipboard restores empty, exact
//        16 MiB boundary restores byte-for-byte, pathological >16 MiB single/multi-item/mixed
//        payloads return truncated=true and restore() leaves the pasteboard completely untouched.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { describe, test, run, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const CAPTURE_SWIFT = path.join(ROOT, 'app', 'native', 'capture.swift');
const QUICK_PB_HARNESS = path.join(ROOT, 'eval', 'bench', 'runners', 'quick-pasteboard-mac.swift');

function stripComments(src) {
  return src.replace(/\/\/.*$/gm, '');
}

function sliceBetween(src, startNeedle, endNeedle) {
  const a = src.indexOf(startNeedle);
  ok(a >= 0, `cannot find anchor: ${startNeedle}`);
  const b = endNeedle ? src.indexOf(endNeedle, a + startNeedle.length) : src.length;
  ok(b > a, `cannot find end anchor: ${endNeedle}`);
  return src.slice(a, b);
}

function parseByteExpr(expr) {
  const cleaned = expr.replace(/_/g, '').trim();
  const parts = cleaned.split('*').map((s) => Number(s.trim()));
  if (!parts.length || parts.some((n) => !Number.isFinite(n) || n <= 0)) return NaN;
  return parts.reduce((acc, n) => acc * n, 1);
}

const OVERFLOW_DRIVER_SWIFT = `
import Foundation
import AppKit
import CryptoKit

struct BoundaryCase: Codable {
    let id: String
    let truncated: Bool
    let snapshotCount: Int
    let beforeItemCount: Int
    let afterItemCount: Int
    let changeCountUnchanged: Bool
    let byteForByteExact: Bool
    let pass: Bool
}

struct BoundaryReport: Codable {
    let pasteboardName: String
    let generalPasteboardUntouched: Bool
    let generalChangeCountBefore: Int
    let generalChangeCountAfter: Int
    let totalCases: Int
    let passedCases: Int
    let cases: [BoundaryCase]
}

func sha256Hex(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

func makePayload(size: Int, seed: UInt8) -> Data {
    var data = Data(count: size)
    data.withUnsafeMutableBytes { raw in
        guard let ptr = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
        for i in 0..<size {
            ptr[i] = UInt8((i &+ Int(seed) &* 31) & 0xFF)
        }
    }
    return data
}

func dumpItems(_ pb: NSPasteboard) -> [[String: (Int, String)]] {
    (pb.pasteboardItems ?? []).map { item in
        var map: [String: (Int, String)] = [:]
        for t in item.types {
            if let d = item.data(forType: t) {
                map[t.rawValue] = (d.count, sha256Hex(d))
            }
        }
        return map
    }
}

func itemsEqual(_ a: [[String: (Int, String)]], _ b: [[String: (Int, String)]]) -> Bool {
    guard a.count == b.count else { return false }
    for i in 0..<a.count {
        guard a[i].count == b[i].count else { return false }
        for (k, v) in a[i] {
            guard let other = b[i][k], other.0 == v.0, other.1 == v.1 else { return false }
        }
    }
    return true
}

@main
enum Bel430BoundaryTest {
    static func main() throws {
        let generalBefore = NSPasteboard.general.changeCount
        let name = NSPasteboard.Name("com.belliedmonkey.bench.q1")
        let pb = NSPasteboard(name: name)
        defer { pb.releaseGlobally() }

        let customUti = NSPasteboard.PasteboardType("com.belliedmonkey.bench.bel430-v1")
        var results: [BoundaryCase] = []

        // 1. Legitimately empty clipboard -> truncated=false, restore clears simulated Cmd+C back to empty
        do {
            pb.clearContents()
            let before = dumpItems(pb)
            let snap = MTQuickCapture.snapshot(pb)
            pb.clearContents()
            pb.setString("SIMULATED_CMD_C_EMPTY_GUARD", forType: .string)
            guard pb.string(forType: .string) == "SIMULATED_CMD_C_EMPTY_GUARD" else {
                fputs("ERROR: failed to seed isolated pasteboard (check pboard Mach service access)\\n", stderr)
                exit(2)
            }
            MTQuickCapture.restore(snap, to: pb)
            let after = dumpItems(pb)
            let exact = after.isEmpty && pb.string(forType: .string) == nil
            let pass = !snap.truncated && snap.isEmpty && before.isEmpty && exact
            results.append(BoundaryCase(
                id: "empty-clipboard-restores-empty",
                truncated: snap.truncated,
                snapshotCount: snap.count,
                beforeItemCount: before.count,
                afterItemCount: after.count,
                changeCountUnchanged: false,
                byteForByteExact: exact,
                pass: pass
            ))
        }

        // 2. Exact 16 MiB budget boundary -> truncated=false, restored byte-for-byte after Cmd+C overwrite
        do {
            let exact16MiB = makePayload(size: 16 * 1024 * 1024, seed: 11)
            let item = NSPasteboardItem()
            item.setData(exact16MiB, forType: customUti)
            pb.clearContents()
            guard pb.writeObjects([item]) else {
                fputs("ERROR: failed to seed 16 MiB item on isolated pasteboard\\n", stderr)
                exit(2)
            }
            let before = dumpItems(pb)
            let snap = MTQuickCapture.snapshot(pb)
            pb.clearContents()
            pb.setString("SIMULATED_CMD_C_16MIB", forType: .string)
            MTQuickCapture.restore(snap, to: pb)
            let after = dumpItems(pb)
            let exact = itemsEqual(before, after)
            let pass = !snap.truncated && snap.count == 1 && exact
            results.append(BoundaryCase(
                id: "exact-16mib-budget-restores-exact",
                truncated: snap.truncated,
                snapshotCount: snap.count,
                beforeItemCount: before.count,
                afterItemCount: after.count,
                changeCountUnchanged: false,
                byteForByteExact: exact,
                pass: pass
            ))
        }

        // 3. Pathological >16 MiB single payload (17 MiB) -> truncated=true, restore() MUST NOT clearContents()
        do {
            let over17MiB = makePayload(size: 17 * 1024 * 1024, seed: 23)
            let item = NSPasteboardItem()
            item.setData(over17MiB, forType: .png)
            pb.clearContents()
            guard pb.writeObjects([item]) else {
                fputs("ERROR: failed to seed 17 MiB PNG item on isolated pasteboard\\n", stderr)
                exit(2)
            }
            let before = dumpItems(pb)
            let countBeforeRestore = pb.changeCount
            let snap = MTQuickCapture.snapshot(pb)
            MTQuickCapture.restore(snap, to: pb)
            let countAfterRestore = pb.changeCount
            let after = dumpItems(pb)
            let exact = itemsEqual(before, after)
            let unchanged = countBeforeRestore == countAfterRestore
            let pass = snap.truncated && snap.isEmpty && unchanged && before.count == 1 && after.count == 1 && exact
            results.append(BoundaryCase(
                id: "overflow-single-17mib-nondestructive",
                truncated: snap.truncated,
                snapshotCount: snap.count,
                beforeItemCount: before.count,
                afterItemCount: after.count,
                changeCountUnchanged: unchanged,
                byteForByteExact: exact,
                pass: pass
            ))
        }

        // 4. Pathological >16 MiB multi-item payload (10 MiB + 8 MiB = 18 MiB) -> atomic abort, zero wipe/partial drop
        do {
            let i1 = NSPasteboardItem()
            i1.setData(makePayload(size: 10 * 1024 * 1024, seed: 31), forType: customUti)
            let i2 = NSPasteboardItem()
            i2.setData(makePayload(size: 8 * 1024 * 1024, seed: 37), forType: customUti)
            pb.clearContents()
            guard pb.writeObjects([i1, i2]) else {
                fputs("ERROR: failed to seed 18 MiB multi-item pasteboard\\n", stderr)
                exit(2)
            }
            let before = dumpItems(pb)
            let countBeforeRestore = pb.changeCount
            let snap = MTQuickCapture.snapshot(pb)
            MTQuickCapture.restore(snap, to: pb)
            let countAfterRestore = pb.changeCount
            let after = dumpItems(pb)
            let exact = itemsEqual(before, after)
            let unchanged = countBeforeRestore == countAfterRestore
            let pass = snap.truncated && snap.isEmpty && unchanged && before.count == 2 && after.count == 2 && exact
            results.append(BoundaryCase(
                id: "overflow-multi-item-18mib-nondestructive",
                truncated: snap.truncated,
                snapshotCount: snap.count,
                beforeItemCount: before.count,
                afterItemCount: after.count,
                changeCountUnchanged: unchanged,
                byteForByteExact: exact,
                pass: pass
            ))
        }

        // 5. Pathological mixed light + >16 MiB heavy (.string + 17 MiB .tiff) -> atomic abort, preserves both
        do {
            let item = NSPasteboardItem()
            item.setString("Preserved caption alongside oversized TIFF", forType: .string)
            item.setData(makePayload(size: 17 * 1024 * 1024, seed: 41), forType: .tiff)
            pb.clearContents()
            guard pb.writeObjects([item]) else {
                fputs("ERROR: failed to seed mixed light + 17 MiB TIFF item\\n", stderr)
                exit(2)
            }
            let before = dumpItems(pb)
            let countBeforeRestore = pb.changeCount
            let snap = MTQuickCapture.snapshot(pb)
            MTQuickCapture.restore(snap, to: pb)
            let countAfterRestore = pb.changeCount
            let after = dumpItems(pb)
            let exact = itemsEqual(before, after)
            let unchanged = countBeforeRestore == countAfterRestore
            let pass = snap.truncated && snap.isEmpty && unchanged && before.count == 1 && after.count == 1 && exact
            results.append(BoundaryCase(
                id: "overflow-mixed-light-17mib-tiff-nondestructive",
                truncated: snap.truncated,
                snapshotCount: snap.count,
                beforeItemCount: before.count,
                afterItemCount: after.count,
                changeCountUnchanged: unchanged,
                byteForByteExact: exact,
                pass: pass
            ))
        }

        let generalAfter = NSPasteboard.general.changeCount
        let report = BoundaryReport(
            pasteboardName: name.rawValue,
            generalPasteboardUntouched: generalBefore == generalAfter,
            generalChangeCountBefore: generalBefore,
            generalChangeCountAfter: generalAfter,
            totalCases: results.count,
            passedCases: results.filter { $0.pass }.count,
            cases: results
        )
        let enc = JSONEncoder()
        enc.outputFormatting = [.prettyPrinted, .sortedKeys]
        FileHandle.standardOutput.write(try enc.encode(report))
        FileHandle.standardOutput.write(Data("\\n".utf8))
    }
}
`;

describe('BEL-430 (PROD-Q1-01) — MTQuickCapture atomic non-destructive clipboard snapshot & restore', () => {
  const raw = fs.readFileSync(CAPTURE_SWIFT, 'utf8');
  const code = stripComments(raw);

  test('static: maxSnapshotBytes >= 16 MiB Retina budget and Snapshot explicitly exposes truncated: Bool', () => {
    const m = /maxSnapshotBytes\s*=\s*([^\n]+)/.exec(code);
    ok(m, 'capture.swift must declare maxSnapshotBytes');
    const budget = parseByteExpr(m[1]);
    ok(budget >= 16 * 1024 * 1024, `maxSnapshotBytes must be >= 16 MiB for macOS Retina PNG, got ${m[1]} (${budget})`);
    ok(budget <= 64 * 1024 * 1024, `maxSnapshotBytes must stay memory-bounded (<= 64 MiB), got ${budget}`);
    ok(/struct\s+Snapshot\b/.test(code), 'MTQuickCapture.Snapshot must be a struct distinguishing overflow from empty');
    ok(/let\s+truncated\s*:\s*Bool/.test(code), 'MTQuickCapture.Snapshot must expose let truncated: Bool');
  });

  test('static: restore(_:to:) never calls clearContents() when snapshot is truncated', () => {
    const restoreFn = sliceBetween(code, 'static func restore(_ snap: Snapshot, to pb: NSPasteboard)', 'static func captureSelection(');
    const guardIdx = restoreFn.search(/guard\s+!snap\.truncated\s+else\s*\{\s*return\s*\}|if\s+snap\.truncated\s*\{\s*return\s*\}/);
    const clearIdx = restoreFn.indexOf('pb.clearContents()');
    ok(guardIdx >= 0, 'restore(_:to:) must short-circuit when snap.truncated is true');
    ok(clearIdx > guardIdx, 'snap.truncated guard must execute strictly before pb.clearContents()');
  });

  test('static: captureSelection refuses to post synthetic Cmd+C when snapshot overflowed (truncated)', () => {
    const capFn = sliceBetween(code, 'static func captureSelection(', null);
    const snapIdx = capFn.indexOf('let before = snapshot(pb)');
    const truncIdx = capFn.search(/if\s+before\.truncated\s*\{[^}]*return\s*\}/);
    const postIdx = capFn.indexOf('down?.post(tap: .cghidEventTap)');
    ok(snapIdx >= 0, 'captureSelection must call snapshot(pb)');
    ok(truncIdx > snapIdx, 'captureSelection must check before.truncated right after snapshot(pb)');
    ok(postIdx > truncIdx, 'captureSelection must abort before posting synthetic Cmd+C when before.truncated');
  });

  test('static: snapshot(_:) preserves .tiff / .pdf / com.apple.flat-rtfd within budget instead of unconditional drop', () => {
    const snapFn = sliceBetween(code, 'static func snapshot(_ pb: NSPasteboard) -> Snapshot', 'static func restore(');
    ok(!/if\s+hasPng\s*&&\s*t\s*==\s*\.tiff\s*\{\s*continue\s*\}/.test(snapFn),
      'snapshot(_:) must not unconditionally drop .tiff when .png is present');
    ok(!/if\s+hasLight\s*&&\s*heavyPromisedTypes\.contains\(t\)\s*\{\s*continue\s*\}/.test(snapFn),
      'snapshot(_:) must not unconditionally drop heavyPromisedTypes (.pdf / flat-rtfd / .tiff) when light types fit within budget');
    ok(/truncated:\s*true/.test(snapFn) && /truncated:\s*false/.test(snapFn),
      'snapshot(_:) must explicitly return truncated: true on overflow and truncated: false on complete capture');
  });

  test('static: isolated pasteboard harnesses never mutate NSPasteboard.general', () => {
    const benchSwift = fs.readFileSync(QUICK_PB_HARNESS, 'utf8');
    const mutateRe = /NSPasteboard\.general\.(clearContents|writeObjects|setData|setString)/;
    ok(!mutateRe.test(benchSwift), 'quick-pasteboard-mac.swift must never mutate NSPasteboard.general');
    ok(!mutateRe.test(OVERFLOW_DRIVER_SWIFT), 'BEL-430 boundary driver must never mutate NSPasteboard.general');
  });

  test('macOS live isolated pasteboard: quick-pasteboard-mac.swift achieves 10/10 (7/7 core + 3/3 edge-audit) & general untouched', () => {
    const hasSwiftc = process.platform === 'darwin'
      && spawnSync('which', ['swiftc'], { stdio: 'ignore' }).status === 0;
    if (!hasSwiftc) return; // Non-macOS CI relies on static contract assertions above.

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-bel430-q1-'));
    const cacheDir = path.join(os.tmpdir(), 'mt-swift-mc');
    fs.mkdirSync(cacheDir, { recursive: true });
    try {
      const bin = path.join(tmp, 'quick-pasteboard-mac');
      try {
        execFileSync('swiftc', [
          '-O', '-module-cache-path', cacheDir,
          CAPTURE_SWIFT, QUICK_PB_HARNESS,
          '-o', bin,
          '-framework', 'AppKit',
          '-framework', 'Carbon',
        ], { cwd: tmp, stdio: 'pipe' });
      } catch (e) {
        const msg = String(e.stderr || e.stdout || e.message);
        throw new Error('quick-pasteboard-mac Swift compile failed:\n' + msg.split('\n').slice(0, 25).join('\n'));
      }

      const runRes = spawnSync(bin, [], { cwd: tmp, encoding: 'utf8', timeout: 60000 });
      eq(runRes.status, 0, `quick-pasteboard-mac failed (exit ${runRes.status}): ${runRes.stderr || runRes.stdout}`);
      const report = JSON.parse(runRes.stdout);

      eq(report.pasteboardName, 'com.belliedmonkey.bench.q1');
      eq(report.generalPasteboardUntouched, true, 'SAFETY VIOLATION: NSPasteboard.general.changeCount mutated');
      eq(report.generalChangeCountBefore, report.generalChangeCountAfter);
      eq(report.coreCasesTotal, 7);
      eq(report.coreCasesExact, 7);
      eq(report.coreByteExactRatePct, 100);
      eq(report.edgeAuditCasesTotal, 3);
      eq(report.edgeAuditCasesExact, 3,
        `expected 3/3 edge-audit exact (PNG+TIFF, RTF+PDF+RTFD, 2.48 MiB PNG), got ${report.edgeAuditCasesExact}/3:\n`
        + report.cases.filter((c) => !c.byteForByteExact).map((c) => `${c.id}: missing=${JSON.stringify(c.missingTypes)} afterItems=${c.afterItemCount}`).join('\n'));
      eq(report.cases.length, 10);
      for (const c of report.cases) {
        eq(c.byteForByteExact, true, `${c.id} failed exact restore: missing=${JSON.stringify(c.missingTypes)} mismatched=${JSON.stringify(c.mismatchedTypes)} extra=${JSON.stringify(c.extraTypes)}`);
        eq(c.beforeItemCount, c.afterItemCount, `${c.id} item count changed`);
      }
      const bigPng = report.cases.find((c) => c.id === 'pb-10-edge-oversized-3mb-png');
      ok(bigPng && bigPng.snapshotItemCount === 1 && bigPng.snapshotTotalBytes > 2 * 1024 * 1024,
        '2.48 MiB Retina PNG must be fully captured and restored');
      eq(report.guards.concealedTypeDetected, true);
      eq(report.guards.transientTypeDetected, true);
      eq(report.guards.ownChangeCountGuardMatches, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('macOS live isolated pasteboard: empty clipboard, exact 16 MiB cap, and >16 MiB non-destructive overflow guards', () => {
    const hasSwiftc = process.platform === 'darwin'
      && spawnSync('which', ['swiftc'], { stdio: 'ignore' }).status === 0;
    if (!hasSwiftc) return;

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-bel430-boundary-'));
    const cacheDir = path.join(os.tmpdir(), 'mt-swift-mc');
    fs.mkdirSync(cacheDir, { recursive: true });
    try {
      const driverPath = path.join(tmp, 'BoundaryDriver.swift');
      const bin = path.join(tmp, 'bel430-boundary');
      fs.writeFileSync(driverPath, OVERFLOW_DRIVER_SWIFT, 'utf8');
      try {
        execFileSync('swiftc', [
          '-O', '-module-cache-path', cacheDir,
          CAPTURE_SWIFT, driverPath,
          '-o', bin,
          '-framework', 'AppKit',
          '-framework', 'Carbon',
        ], { cwd: tmp, stdio: 'pipe' });
      } catch (e) {
        const msg = String(e.stderr || e.stdout || e.message);
        throw new Error('bel430-boundary Swift compile failed:\n' + msg.split('\n').slice(0, 25).join('\n'));
      }

      const runRes = spawnSync(bin, [], { cwd: tmp, encoding: 'utf8', timeout: 60000 });
      eq(runRes.status, 0, `bel430-boundary failed (exit ${runRes.status}): ${runRes.stderr || runRes.stdout}`);
      const report = JSON.parse(runRes.stdout);

      eq(report.pasteboardName, 'com.belliedmonkey.bench.q1');
      eq(report.generalPasteboardUntouched, true, 'SAFETY VIOLATION: NSPasteboard.general.changeCount mutated');
      eq(report.generalChangeCountBefore, report.generalChangeCountAfter);
      eq(report.totalCases, 5);
      eq(report.passedCases, 5,
        'boundary cases failed:\n' + report.cases.filter((c) => !c.pass).map((c) => JSON.stringify(c)).join('\n'));
      for (const c of report.cases) {
        eq(c.pass, true, `case ${c.id} failed: ${JSON.stringify(c)}`);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

if (require.main === module) {
  run().then((pass) => process.exit(pass ? 0 : 1));
}
