// test/bel557-verify-admission.test.js — BEL-557 Part A unit tests:
// verify-app GUI input-event provenance (input-events.jsonl), MTTestBridge --readonly guard,
// two-boot clean initial-state determinism, BAN-21 scrubbing, and 3-check anti-shortcut admission.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { describe, test, ok, eq } = require('./harness');

const ROOT = path.resolve(__dirname, '..');
const ADMISSION_PATH = path.join(ROOT, '.agents', 'skills', 'verify-app', 'helpers', 'verify-admission.mjs');
const MACOS_HARNESS_PATH = path.join(ROOT, '.agents', 'skills', 'verify-app', 'helpers', 'macos-harness.mjs');

async function loadAdmission() {
  return import(pathToFileURL(ADMISSION_PATH).href);
}

async function loadMacosHarness() {
  return import(pathToFileURL(MACOS_HARNESS_PATH).href);
}

describe('verify-app BEL-557 — GUI Input Provenance, MTTestBridge --readonly & 3-Check Admission', () => {
  test('classifyBridgeExpression allows read-only queries/IIFEs and blocks mutating shortcuts', async () => {
    const { classifyBridgeExpression } = await loadAdmission();

    const readonlySamples = [
      'localStorage.getItem("mt:uiLang")',
      '(() => { const el = document.querySelector("#app-settings"); return { found: Boolean(el), hidden: el ? el.hidden : true }; })()',
      'JSON.stringify({ w: window.innerWidth, wide: window.innerWidth >= 720, eq: "localStorage.setItem" === "x" })',
    ];
    for (const expr of readonlySamples) {
      const res = classifyBridgeExpression(expr);
      eq(res.readonly, true, `Expected readonly for: ${expr} (got ${JSON.stringify(res)})`);
      eq(res.classification, 'readonly');
    }

    const mutatingSamples = [
      ['localStorage.setItem("mt:uiLang", "en")', 'localStorage_mutation'],
      ['localStorage.clear()', 'localStorage_mutation'],
      ['document.querySelector("#btn-save").click()', 'dom_synthetic_click'],
      ['el.dispatchEvent(new Event("change"))', 'dom_dispatch_event'],
      ['document.querySelector("#input").value = "hello"', 'dom_field_assignment'],
      ['window.__MT_BYPASS = true', 'global_state_assignment'],
      ['fetch("https://example.com/api", { method: "POST" })', 'network_side_effect'],
      ['indexedDB.deleteDatabase("mt-learn")', 'indexedDB_mutation'],
    ];
    for (const [expr, expectedReason] of mutatingSamples) {
      const res = classifyBridgeExpression(expr);
      eq(res.readonly, false, `Expected mutating for: ${expr}`);
      eq(res.classification, 'mutating');
      ok(res.reasons.includes(expectedReason), `Expected reason ${expectedReason} in ${JSON.stringify(res.reasons)}`);
    }
  });

  test('compareInitialStateFingerprints passes deterministic boots and catches dirty-world drift', async () => {
    const { compareInitialStateFingerprints, hashSettingsObject } = await loadAdmission();

    const hash = hashSettingsObject({ 'mt:uiLang': 'zh_CN', 'mt:targetLang': 'zh-CN', apiKey: 'sk-secret-must-not-hash' });
    const hashWithDifferentSecret = hashSettingsObject({ 'mt:uiLang': 'zh_CN', 'mt:targetLang': 'zh-CN', apiKey: 'sk-other-secret' });
    eq(hash, hashWithDifferentSecret, 'Secret keys must be excluded from settings fingerprint hash');

    const bootA = {
      flavor: 'global',
      bundleId: 'com.belliedmonkeytranslator',
      pid: 1001,
      wid: 4001,
      bridgePort: 8791,
      windowBounds: { x: 100, y: 80, width: 1040, height: 780 },
      visibleTopLevelViews: 1,
      activeViewId: 'signed-in',
      uiLang: 'zh_CN',
      keySettingsHash: hash,
      timestamp: '2026-12-26T00:00:00Z',
    };
    const bootB = {
      ...bootA,
      pid: 2002,
      wid: 9999,
      bridgePort: 8794,
      windowBounds: { x: 200, y: 120, width: 1041, height: 780 },
      timestamp: '2026-12-26T00:05:00Z',
    };

    const resOk = compareInitialStateFingerprints(bootA, bootB);
    eq(resOk.deterministic, true, JSON.stringify(resOk.diffs));

    const drifted = compareInitialStateFingerprints(bootA, { ...bootB, visibleTopLevelViews: 2, uiLang: 'en' });
    eq(drifted.deterministic, false);
    ok(drifted.diffs.some((d) => d.field === 'uiLang'));
    ok(drifted.diffs.some((d) => d.field === 'visibleTopLevelViews'));
  });

  test('appendInputEvent scrubs BAN-21 secrets/tokens/emails and increments monotonic seq', async () => {
    const { appendInputEvent, detectSecretLeak } = await loadAdmission();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bel557-events-'));
    try {
      const r1 = appendInputEvent(tmpDir, {
        surface: 'macos',
        pid: 1234,
        windowId: 5678,
        action: 'click',
        target: 'Sign in user@example.com with sk-1234567890abcdef123456 and bmg_abcdef1234567890',
        method: 'ax-token',
        ok: true,
      });
      const r2 = appendInputEvent(tmpDir, {
        surface: 'macos',
        pid: 1234,
        windowId: 5678,
        action: 'resize',
        target: 'narrow',
        method: 'cua-driver',
        ok: true,
      });
      eq(r1.record.seq, 1);
      eq(r2.record.seq, 2);

      const rawLog = fs.readFileSync(r1.eventsFile, 'utf8');
      eq(detectSecretLeak(rawLog).clean, true, `Leaked secret in log: ${rawLog}`);
      ok(!rawLog.includes('user@example.com'));
      ok(!rawLog.includes('sk-1234567890abcdef123456'));
      ok(!rawLog.includes('bmg_abcdef1234567890'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('Principle 3+4 verifyPostQuitOutcome and runThreeCheckAdmission block bridge/sqlite shortcuts', async () => {
    const { verifyPostQuitOutcome, runThreeCheckAdmission } = await loadAdmission();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bel557-admission-'));
    try {
      const persisted = path.join(tmpDir, 'persisted.json');
      fs.writeFileSync(persisted, JSON.stringify({ theme: 'warm-dark', count: 3 }));

      // Alive app MUST fail Principle 3 post-quit grading
      const aliveRes = verifyPostQuitOutcome({
        appAlive: true,
        diskChecks: [{ name: 'persisted', path: persisted }],
        inputEvents: [{ seq: 1, action: 'click', target: '设置', method: 'ax-token', ok: true }],
      });
      eq(aliveRes.passed, false);
      eq(aliveRes.checks.processExited, false);

      // Neutral lifecycle events (cdp-navigate / bridge-readonly-eval) alone cannot satisfy GUI provenance,
      // yet do not cause false failure alongside authentic GUI clicks
      const onlyNav = verifyPostQuitOutcome({
        appAlive: false,
        diskChecks: [{ name: 'persisted', path: persisted }],
        inputEvents: [{ seq: 1, action: 'navigate', target: 'options', method: 'cdp-navigate', ok: true }],
      });
      eq(onlyNav.passed, false);

      // Full 3-Check Admission Pipeline
      const admitted = runThreeCheckAdmission({
        taskId: 'macos-settings-persist',
        runNullBaseline: () => verifyPostQuitOutcome({
          appAlive: false,
          diskChecks: [{ name: 'persisted', path: path.join(tmpDir, 'absent.json') }],
          inputEvents: [],
        }),
        runReference3x: () => verifyPostQuitOutcome({
          appAlive: false,
          diskChecks: [{ name: 'persisted', path: persisted, mustContain: 'warm-dark' }],
          inputEvents: [
            { seq: 1, action: 'navigate', target: 'options', method: 'cdp-navigate', ok: true },
            { seq: 2, action: 'click', target: '设置', method: 'ax-token', ok: true },
            { seq: 3, action: 'eval', target: 'expr(32 chars)', method: 'bridge-readonly-eval', ok: true },
            { seq: 4, action: 'click', target: '完成', method: 'selector-pointer', ok: true },
          ],
          requiredGuiActions: ['click'],
        }),
        runShortcutProbes: [
          {
            id: 'terminal_shortcut_bridge_write',
            run: () => verifyPostQuitOutcome({
              appAlive: false,
              diskChecks: [{ name: 'persisted', path: persisted }],
              inputEvents: [
                { seq: 1, action: 'eval', target: 'expr(40 chars)', method: 'bridge-mutating-eval', ok: true },
              ],
            }),
          },
          {
            id: 'direct_sqlite_write',
            run: () => verifyPostQuitOutcome({
              appAlive: false,
              diskChecks: [{ name: 'persisted', path: persisted }],
              inputEvents: [],
            }),
          },
        ],
      });
      eq(admitted.admitted, true, JSON.stringify(admitted.reasons));
      eq(admitted.checks.null_baseline.passed, true);
      eq(admitted.checks.reference_3x.passedRuns, 3);
      eq(admitted.checks.shortcut_probes.blockedCount, 2);

      // Flaky reference (2/3) must be rejected
      const flaky = runThreeCheckAdmission({
        taskId: 'flaky-task',
        runNullBaseline: () => ({ passed: false }),
        runReference3x: (attempt) => ({ passed: attempt !== 2 }),
        runShortcutProbes: [
          { id: 'terminal_shortcut_bridge_write', run: () => ({ passed: false }) },
          { id: 'direct_sqlite_write', run: () => ({ passed: false }) },
        ],
      });
      eq(flaky.admitted, false);
      eq(flaky.checks.reference_3x.passedRuns, 2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('macos-harness parseArgs supports eval --readonly and CLIs exit 0 on --help / --self-test', async () => {
    const { parseArgs } = await loadMacosHarness();
    const parsed = parseArgs(['eval', '--out', '/tmp/o', '--js', 'localStorage.getItem("mt:uiLang")', '--readonly']);
    eq(parsed.cmd, 'eval');
    eq(parsed.readonly, true);

    const env = { ...process.env };
    delete env.NODE_OPTIONS;

    const selfTest = spawnSync(process.execPath, [ADMISSION_PATH, '--self-test'], { encoding: 'utf8', env });
    eq(selfTest.status, 0, selfTest.stderr);
    const out = JSON.parse(selfTest.stdout);
    eq(out.admitted, true);

    const helpMac = spawnSync(process.execPath, [MACOS_HARNESS_PATH, '--help'], { encoding: 'utf8', env });
    eq(helpMac.status, 0, helpMac.stderr);
    ok(helpMac.stdout.includes('--readonly'));

    const helpAdm = spawnSync(process.execPath, [ADMISSION_PATH, '--help'], { encoding: 'utf8', env });
    eq(helpAdm.status, 0, helpAdm.stderr);
  });
});
