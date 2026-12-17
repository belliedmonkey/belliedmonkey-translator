// test/swift-sa-deadlock-gate.test.js — Static gate preventing Apple SpeechAnalyzer
// finalize(through:) deadlocks (BEL-428 / pstack /correct).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { describe, test, ok, eq, run } = require('./harness');
const Gate = require('../scripts/check-swift-sa-finalize.js');

const ROOT = path.join(__dirname, '..');
const CLI_PATH = path.join(ROOT, 'scripts', 'check-swift-sa-finalize.js');
const HOOKS_JSON_PATH = path.join(ROOT, '.agents', 'hooks.json');
const HOOK_SCRIPT_PATH = path.join(ROOT, 'scripts', 'pstack-deadlock-guard.js');

// Exact deadlock shape from the 2026-12-17 BEL-408 probe-cut.swift incident (hung >7h).
const PAST_MISTAKE_PROBE_CUT = `
import Foundation
import AVFoundation
import CoreMedia
import Speech

@available(macOS 26.0, *)
func testCut(url: URL, locale: String, cutSec: Double?, fedDelaySec: Double) async throws -> String {
    let file = try AVAudioFile(forReading: url)
    let speech = SpeechTranscriber(locale: Locale(identifier: locale), transcriptionOptions: [], reportingOptions: [.volatileResults], attributeOptions: [])
    let mod: any SpeechModule = speech
    guard let fmt = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [mod]) else { return "NO_FMT" }
    let (stream, cont) = AsyncStream<AnalyzerInput>.makeStream()
    let an = SpeechAnalyzer(inputSequence: stream, modules: [mod], options: nil, analysisContext: AnalysisContext(), volatileRangeChangedHandler: nil)
    try await an.prepareToAnalyze(in: fmt)
    var fed: Int64 = 0
    var didCut = false
    while file.framePosition < file.length {
        cont.yield(AnalyzerInput(buffer: out, bufferStartTime: CMTime(value: fed, timescale: CMTimeScale(fmt.sampleRate))))
        fed += Int64(out.frameLength)
        let fedSec = Double(fed) / fmt.sampleRate
        if let c = cutSec, !didCut, fedSec >= c + fedDelaySec {
            didCut = true
            let through = CMTime(value: Int64(c * fmt.sampleRate), timescale: CMTimeScale(fmt.sampleRate))
            try? await an.finalize(through: through)
        }
    }
    cont.finish()
    try await an.finalizeAndFinishThroughEndOfInput()
    return ""
}
`;

// Indirect deadlock shape: synchronous await inside an async helper called synchronously
// from a `.yield(...)` feed loop (reproduced in BEL-408 diag-sa.swift --await-finalize).
const PAST_MISTAKE_INDIRECT_HELPER = `
import Speech
import CoreMedia

@available(macOS 26.0, *)
func runOne(analyzer: SpeechAnalyzer, cont: AsyncStream<AnalyzerInput>.Continuation) async {
    func doCut(cut: Int64) async {
        let through = CMTime(value: cut, timescale: 16000)
        try? await analyzer.finalize(through: through)
    }
    for buf in buffers {
        cont.yield(AnalyzerInput(buffer: buf))
        await doCut(cut: 16000)
    }
    cont.finish()
}
`;

// Sequential stream deadlock shape: `.yield(` followed by sync `finalize(through:)` before `.finish()`.
const PAST_MISTAKE_SEQUENTIAL = `
import Speech
import CoreMedia

@available(macOS 26.0, *)
func feedTwo(analyzer: SpeechAnalyzer, cont: AsyncStream<AnalyzerInput>.Continuation) async throws {
    cont.yield(AnalyzerInput(buffer: buf1))
    try await analyzer.finalize(through: CMTime(value: 16000, timescale: 16000))
    cont.yield(AnalyzerInput(buffer: buf2))
    cont.finish()
}
`;

// Historical mistake documented in eval/baselines/asr/product-asr-mac.swift:959:
// racing SpeechAnalyzer finalize* inside withThrowingTaskGroup (finalize ignores cancellation).
const PAST_MISTAKE_TASKGROUP = `
import Speech
import CoreMedia

@available(macOS 26.0, *)
func probeWithDeadline(analyzer: SpeechAnalyzer, through: CMTime) async throws {
    try await withThrowingTaskGroup(of: Void.self) { group in
        group.addTask {
            try await analyzer.finalizeAndFinish(through: through)
        }
        group.addTask {
            try await Task.sleep(nanoseconds: 5_000_000_000)
            throw CancellationError()
        }
        try await group.next()
        group.cancelAll()
    }
}
`;

// Safe compliant patterns matching app/native/speech-bridge.swift and eval/bench/runners/sa-batch-mac.swift.
const SAFE_PATTERNS = `
import Speech
import CoreMedia

@available(macOS 26.0, *)
func safeStreaming(an: SpeechAnalyzer, cont: AsyncStream<AnalyzerInput>.Continuation) async throws {
    var finalizeTasks: [Task<Void, Never>] = []
    while hasMore() {
        cont.yield(AnalyzerInput(buffer: nextBuf()))
        if shouldCut() {
            let through = CMTime(value: 16000, timescale: 16000)
            Task { try? await an.finalize(through: through) }
            finalizeTasks.append(Task(priority: .userInitiated) { try? await an.finalize(through: through) })
            Task.detached { try? await an.finalize(through: through) }
        }
    }
    cont.finish()
    try await an.finalizeAndFinish(through: CMTime(value: 32000, timescale: 16000))
    // Comments and strings must never trigger false positives:
    // try? await an.finalize(through: through)
    /* outer /* nested try? await an.finalize(through: through) */ still comment */
    let doc = """
        try? await an.finalize(through: through)
    """
    let raw = #"try? await an.finalize(through: through)"#
    _ = (doc, raw, finalizeTasks)
}

@available(macOS 26.0, *)
func safeAssetDownloadTaskGroup(request: AssetInstallationRequest) async throws {
    try await withThrowingTaskGroup(of: Void.self) { group in
        group.addTask { try await request.downloadAndInstall() }
        group.addTask { try await Task.sleep(nanoseconds: 1_000_000_000) }
        try await group.next()
        group.cancelAll()
    }
}
`;

describe('BEL-428 Swift SpeechAnalyzer deadlock static gate', () => {
  test('every tracked Swift file under app/, eval/, and scripts/ passes with 0 violations', () => {
    const res = Gate.checkRepo(ROOT);
    ok(res.filesScanned >= 40, `Expected >= 40 Swift files scanned, got ${res.filesScanned}`);
    eq(
      res.violations.map((v) => `${v.rule} ${v.file}:${v.line}`).join('\n'),
      '',
      `Swift SpeechAnalyzer deadlock violations found:\n${JSON.stringify(res.violations, null, 2)}`
    );
  });

  test('proves gate FAILS on real 2026-12-17 probe-cut.swift sync finalize(through:) deadlock', () => {
    const vs = Gate.checkSwiftSource(PAST_MISTAKE_PROBE_CUT, 'scratch/probe-cut.swift');
    eq(vs.length, 1, `Expected 1 violation, got ${JSON.stringify(vs)}`);
    eq(vs[0].rule, 'SA_SYNC_FINALIZE_IN_FEED_LOOP');
    ok(vs[0].code.includes('an.finalize(through: through)'), `Unexpected line: ${vs[0].code}`);
    ok(vs[0].fix.includes('Task {'), `Fix hint must name the safe Task wrapper: ${vs[0].fix}`);
  });

  test('proves gate FAILS on indirect async helper awaited inside a .yield() feed loop', () => {
    const vs = Gate.checkSwiftSource(PAST_MISTAKE_INDIRECT_HELPER, 'scratch/diag-sa.swift');
    eq(vs.length, 1, `Expected 1 violation, got ${JSON.stringify(vs)}`);
    eq(vs[0].rule, 'SA_SYNC_FINALIZE_IN_FEED_LOOP');
    ok(vs[0].message.includes('doCut'), `Expected helper name in diagnostic: ${vs[0].message}`);
  });

  test('proves gate FAILS on sequential .yield() -> sync finalize(through:) -> .finish()', () => {
    const vs = Gate.checkSwiftSource(PAST_MISTAKE_SEQUENTIAL, 'scratch/seq.swift');
    eq(vs.length, 1, `Expected 1 violation, got ${JSON.stringify(vs)}`);
    eq(vs[0].rule, 'SA_SYNC_FINALIZE_IN_FEED_LOOP');
  });

  test('proves gate FAILS even when the entire feed loop is wrapped inside an outer Task { ... }', () => {
    const outerTaskLoop = `
      import Speech
      import CoreMedia
      Task {
          while hasMore() {
              cont.yield(AnalyzerInput(buffer: buf))
              try? await an.finalize(through: CMTime(value: 16000, timescale: 16000))
          }
          cont.finish()
      }
    `;
    const vs = Gate.checkSwiftSource(outerTaskLoop, 'scratch/outer-task-loop.swift');
    eq(vs.length, 1, `Expected 1 violation, got ${JSON.stringify(vs)}`);
    eq(vs[0].rule, 'SA_SYNC_FINALIZE_IN_FEED_LOOP');

    const outerTaskSeq = `
      import Speech
      import CoreMedia
      Task {
          cont.yield(AnalyzerInput(buffer: buf1))
          try? await an.finalize(through: CMTime(value: 16000, timescale: 16000))
          cont.finish()
      }
    `;
    const vsSeq = Gate.checkSwiftSource(outerTaskSeq, 'scratch/outer-task-seq.swift');
    eq(vsSeq.length, 1, `Expected 1 violation, got ${JSON.stringify(vsSeq)}`);
    eq(vsSeq[0].rule, 'SA_SYNC_FINALIZE_IN_FEED_LOOP');
  });

  test('proves gate FAILS on SpeechAnalyzer finalize* inside withThrowingTaskGroup (product-asr-mac.swift:959)', () => {
    const vs = Gate.checkSwiftSource(PAST_MISTAKE_TASKGROUP, 'scratch/taskgroup-race.swift');
    eq(vs.length, 1, `Expected 1 violation, got ${JSON.stringify(vs)}`);
    eq(vs[0].rule, 'SA_TASKGROUP_CANCEL_FINALIZE');
    ok(vs[0].fix.includes('external'), `Fix hint must recommend external process timeout: ${vs[0].fix}`);
  });

  test('allows Task-wrapped mid-stream finalize, post-finish finalize, non-finalize TaskGroups, and comments/strings', () => {
    const vs = Gate.checkSwiftSource(SAFE_PATTERNS, 'safe.swift');
    eq(vs.length, 0, `Unexpected violations on safe Swift patterns: ${JSON.stringify(vs)}`);
  });

  test('ignores unrelated Swift files that do not reference SpeechAnalyzer or AnalyzerInput', () => {
    const unrelated = `
      struct CustomStream {
          func run() async {
              while ok {
                  cont.yield(1)
                  await encoder.finalize(through: 10)
              }
          }
      }
    `;
    eq(Gate.checkSwiftSource(unrelated, 'unrelated.swift').length, 0);
  });

  test('enforces pstack-allow expiry and required metadata fields', () => {
    const withValidAllow = PAST_MISTAKE_PROBE_CUT.replace(
      'try? await an.finalize(through: through)',
      'try? await an.finalize(through: through) // pstack-allow: SA_SYNC_FINALIZE_IN_FEED_LOOP (reason: controlled repro, expires: 2027-01-15, approved-by: user)'
    );
    eq(Gate.checkSwiftSource(withValidAllow, 'allow-ok.swift', { nowDate: new Date('2026-12-17T00:00:00Z') }).length, 0);

    const withExpiredAllow = PAST_MISTAKE_PROBE_CUT.replace(
      'try? await an.finalize(through: through)',
      'try? await an.finalize(through: through) // pstack-allow: SA_SYNC_FINALIZE_IN_FEED_LOOP (reason: old, expires: 2026-12-01, approved-by: user)'
    );
    const expiredVs = Gate.checkSwiftSource(withExpiredAllow, 'allow-expired.swift', { nowDate: new Date('2026-12-17T00:00:00Z') });
    eq(expiredVs.length, 1);
    ok(String(expiredVs[0].allowError || '').includes('expired'), `Expected expiry error: ${JSON.stringify(expiredVs[0])}`);
  });

  test('CLI --stdin --json contract exits 1 on bad Swift and 0 on safe Swift (PreToolUse hook dependency)', () => {
    const bad = spawnSync(process.execPath, [CLI_PATH, '--stdin', '--json', '--path', 'scratch/probe-cut.swift'], {
      input: PAST_MISTAKE_PROBE_CUT,
      encoding: 'utf8',
    });
    eq(bad.status, 1, `Expected exit 1 on bad Swift, got ${bad.status}: ${bad.stderr}`);
    const badJson = JSON.parse(bad.stdout);
    eq(badJson.ok, false);
    eq(badJson.violations.length, 1);
    eq(badJson.violations[0].rule, 'SA_SYNC_FINALIZE_IN_FEED_LOOP');

    const good = spawnSync(process.execPath, [CLI_PATH, '--stdin', '--json', '--path', 'safe.swift'], {
      input: SAFE_PATTERNS,
      encoding: 'utf8',
    });
    eq(good.status, 0, `Expected exit 0 on safe Swift, got ${good.status}: ${good.stderr}`);
    const goodJson = JSON.parse(good.stdout);
    eq(goodJson.ok, true);
    eq(goodJson.violations.length, 0);
  });

  test('.agents/hooks.json wires pstack-deadlock-guard PreToolUse hook with valid relative command', () => {
    ok(fs.existsSync(HOOKS_JSON_PATH), 'Missing .agents/hooks.json');
    ok(fs.existsSync(HOOK_SCRIPT_PATH), 'Missing scripts/pstack-deadlock-guard.js');
    const cfg = JSON.parse(fs.readFileSync(HOOKS_JSON_PATH, 'utf8'));
    const entry = cfg['pstack-deadlock-guard'];
    ok(entry && entry.enabled === true, 'pstack-deadlock-guard hook must be enabled');
    ok(Array.isArray(entry.PreToolUse) && entry.PreToolUse.length === 1);
    const group = entry.PreToolUse[0];
    ok(group.matcher.includes('write_file') && group.matcher.includes('edit_file') && group.matcher.includes('run_command'));
    const cmd = group.hooks[0].command;
    ok(cmd.includes('../scripts/pstack-deadlock-guard.js'), `Unexpected hook command: ${cmd}`);
    const resolved = path.resolve(path.dirname(HOOKS_JSON_PATH), '../scripts/pstack-deadlock-guard.js');
    eq(resolved, HOOK_SCRIPT_PATH);
  });

  test('PreToolUse hook blocks scratch probe-cut.swift write_file & edit_file, and injects default run_command timeout', () => {
    const runHook = (payload) => {
      const res = spawnSync(process.execPath, ['../scripts/pstack-deadlock-guard.js'], {
        cwd: path.join(ROOT, '.agents'),
        input: JSON.stringify(payload),
        encoding: 'utf8',
      });
      eq(res.status, 0, `Hook must exit 0 to return JSON decision, got ${res.status}: ${res.stderr}`);
      return JSON.parse(res.stdout);
    };

    // 1. write_file on out-of-repo scratch Swift file with deadlock -> deny
    const denyWrite = runHook({
      hookEventName: 'PreToolUse',
      toolCall: {
        name: 'write_file',
        args: { Path: '/tmp/scratch/probe-cut.swift', Content: PAST_MISTAKE_PROBE_CUT },
      },
    });
    eq(denyWrite.decision, 'deny');
    ok(String(denyWrite.reason || '').includes('SA_SYNC_FINALIZE_IN_FEED_LOOP'));

    // 2. write_file on safe Swift file -> allow ({})
    const allowWrite = runHook({
      hookEventName: 'PreToolUse',
      toolCall: {
        name: 'write_file',
        args: { Path: '/tmp/scratch/safe.swift', Content: SAFE_PATTERNS },
      },
    });
    eq(JSON.stringify(allowWrite), '{}');

    // 3. edit_file introducing deadlock into an existing safe Swift file -> deny
    const tmpFile = path.join(os.tmpdir(), `bel428-hook-test-${process.pid}.swift`);
    try {
      fs.writeFileSync(tmpFile, SAFE_PATTERNS, 'utf8');
      const denyEdit = runHook({
        hookEventName: 'PreToolUse',
        toolCall: {
          name: 'edit_file',
          args: {
            Path: tmpFile,
            Target: 'Task { try? await an.finalize(through: through) }',
            Replacement: 'try? await an.finalize(through: through)',
          },
        },
      });
      eq(denyEdit.decision, 'deny');
      ok(String(denyEdit.reason || '').includes('SA_SYNC_FINALIZE_IN_FEED_LOOP'));
    } finally {
      try { fs.unlinkSync(tmpFile); } catch (_) {}
    }

    // 4. run_command without NotificationTimeoutSeconds -> overwrite with 180
    const injectTimeout = runHook({
      hookEventName: 'PreToolUse',
      toolCall: {
        name: 'run_command',
        args: { CommandLine: '/tmp/probe-cut-bel408', WaitMsBeforeAsync: 10000 },
      },
    });
    eq(injectTimeout.decision, 'allow');
    eq(injectTimeout.overwrite && injectTimeout.overwrite.NotificationTimeoutSeconds, 180);

    // 5. run_command with explicit NotificationTimeoutSeconds or IsDaemon=true -> pass through ({})
    eq(
      JSON.stringify(runHook({
        hookEventName: 'PreToolUse',
        toolCall: { name: 'run_command', args: { CommandLine: 'npm test', NotificationTimeoutSeconds: 300 } },
      })),
      '{}'
    );
    eq(
      JSON.stringify(runHook({
        hookEventName: 'PreToolUse',
        toolCall: { name: 'run_command', args: { CommandLine: 'npm run dev', IsDaemon: true } },
      })),
      '{}'
    );
  });
});

if (require.main === module) {
  run().then((pass) => process.exit(pass ? 0 : 1));
}
