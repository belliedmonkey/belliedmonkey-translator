// test/baseline-protocol.test.js — offline contract for the baseline inventory.
// Proves the checker, not translation quality. The synthetic fixture is tool-only.
'use strict';

const { describe, test, ok, eq } = require('./harness');
const {
  loadInventory, sampleEligible, checkAll,
} = require('../eval/baselines/check.js');
const { validateRunRecord, setVersionMustChange } = require('../eval/baselines/record.js');

describe('baseline protocol — inventory contract, not a quality score', () => {
  test('the offline check is clean', () => {
    const errors = checkAll();
    ok(errors.length === 0, errors.join('\n'));
  });

  test('measurement, thresholds, and composite score stay unset', () => {
    const inv = loadInventory();
    eq(inv.measurement, 'none');
    eq(inv.compositeScore, null);
    eq(inv.thresholds.length, 0);
    ok(inv.forms.every((f) => f.measure === 'pending'), 'a form was marked measured');
  });

  test('a tool-only fixture is not a baseline item', () => {
    const gate = sampleEligible({
      form: 'webpage-text',
      stage: 'translation',
      text: 'TOOL_ONLY_SYNTHETIC_SENTENCE',
      authorization: { kind: 'tool-only', note: 'checker fixture' },
      redaction: { identity: true, text: true, audio: false },
      setVersion: 'should-not-matter',
    });
    eq(gate.ok, false);
    eq(gate.reason, 'tool-only');
  });

  test('an authorized record still needs identity redaction and a set version', () => {
    const noRedaction = sampleEligible({
      form: 'document', stage: 'ocr',
      authorization: { kind: 'public-license' },
      redaction: { identity: false },
      setVersion: 'samples-1',
    });
    eq(noRedaction.ok, false);
    eq(noRedaction.reason, 'redaction-identity');
    const okRecord = sampleEligible({
      form: 'document', stage: 'ocr',
      authorization: { kind: 'public-license', note: 'license name required in a real record' },
      redaction: { identity: true, text: true, audio: false },
      setVersion: 'samples-1',
    });
    eq(okRecord.ok, true);
  });

  test('a run record keeps quality, latency, and cost apart', () => {
    const pin = {
      gitRevision: 'a'.repeat(40),
      packageVersion: '1.23.5',
      flavor: 'global',
      platform: 'app-ios',
      providerId: 'unset',
      model: 'unset',
      promptPin: 'P_CORRECT',
      route: 'subtitle-pass',
      setVersion: 'none',
    };
    const okRecord = validateRunRecord({
      kind: 'schema-demo',
      pin,
      quality: { status: '待测' },
      latency: { status: '待测' },
      cost: { status: '待测' },
      thresholds: [{ id: 'suggestion-only', suggestion: true, gate: false, n: 0 }],
      compositeScore: null,
    });
    eq(okRecord.ok, true);
    const blended = validateRunRecord({
      pin,
      quality: { status: '待测' },
      latency: { status: '待测' },
      cost: { status: '待测' },
      thresholds: [],
      compositeScore: 0.9,
    });
    eq(blended.ok, false);
    const gated = validateRunRecord({
      pin,
      quality: { status: '待测' },
      latency: { status: '待测' },
      cost: { status: '待测' },
      thresholds: [{ suggestion: true, gate: true }],
    });
    eq(gated.ok, false);
    const publicAsFailure = validateRunRecord({
      kind: 'public-comparison',
      realUserFailureSet: true,
      pin,
      quality: { status: '待测' },
      latency: { status: '待测' },
      cost: { status: '待测' },
      thresholds: [],
      compositeScore: null,
    });
    eq(publicAsFailure.ok, false);
  });

  test('editing a frozen set requires a new version', () => {
    const same = setVersionMustChange(['a'], ['a'], 'v1', 'v1');
    eq(same.ok, true);
    eq(same.changed, false);
    const edited = setVersionMustChange(['a'], ['b'], 'v1', 'v1');
    eq(edited.ok, false);
    eq(edited.reason, 'set-version');
    const versioned = setVersionMustChange(['a'], ['b'], 'v1', 'v2');
    eq(versioned.ok, true);
    eq(versioned.changed, true);
  });
});
