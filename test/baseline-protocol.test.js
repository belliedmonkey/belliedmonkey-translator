// test/baseline-protocol.test.js — offline contract for the baseline inventory.
// Proves the checker, not translation quality. The synthetic fixture is tool-only.
'use strict';

const fs = require('fs');
const path = require('path');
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

  test('s0 stays the only catalog set; the licensed-public file is not a quality pass', () => {
    const root = path.join(__dirname, '..');
    const frozen = JSON.parse(fs.readFileSync(path.join(root, 'eval/baselines/frozen-sets.json'), 'utf8'));
    const samples = JSON.parse(fs.readFileSync(path.join(root, 'eval/baselines/samples.json'), 'utf8'));
    eq(frozen.sets.length, 1);
    eq(frozen.sets[0].id, 'bel251-set-20261201-s0');
    eq(frozen.sets[0].setVersion, 'bel251-set-20261201-s0');
    eq(frozen.sets[0].kind, 'authorized-empty-catalog');
    eq(samples.version, 'samples-0');
    eq(samples.records.length, 0);
    const lp = JSON.parse(fs.readFileSync(path.join(root, 'eval/baselines/frozen-sets/bel251-lp-documents-20261208-v1.json'), 'utf8'));
    eq(lp.id, 'bel251-lp-documents-20261208-v1');
    eq(lp.kind, 'licensed-public-input');
    eq(lp.realUserFailureSet, false);
    eq(lp.realUserFailureSampleCount, 0);
    eq(lp.fillsRealUserZero, false);
    eq(lp.goldTranslations, 0);
    eq(lp.officialRun, false);
    eq(lp.qualityPass, false);
    eq(lp.semanticHumanReview, 0);
    eq(lp.measurement, 'none');
    eq(lp.compositeScore, null);
    eq(lp.thresholds.length, 0);
    eq(lp.officialFilesInTree, false);
    eq(lp.entries.length, 2);
    eq(lp.entries[0].sha256, '60b1171cd91b2481dc230b34bb889867a65dff37a98f99343956b456dc946881');
    eq(lp.entries[0].structureAnchors.tables, 14);
    eq(lp.entries[0].structureAnchors.rows, 65);
    eq(lp.entries[0].structureAnchors.cells, 254);
    eq(lp.entries[0].structureAnchors.rowspanSum, 258);
    eq(lp.entries[0].structureAnchors.nonemptyCells, 245);
    eq(lp.entries[0].structureAnchors.footer4.tables, 1);
    eq(lp.entries[0].structureAnchors.footer4.rows, 3);
    eq(lp.entries[0].structureAnchors.footer4.cells, 5);
    eq(lp.entries[1].sha256, '73a7e9c0f9df3de7426e6694ced841a6217128782a096bc794d6f95e07a61022');
    eq(lp.entries[1].structureAnchors.visibleDataTablePages.join(','), '12,14,15,16,17,18,19,20,21');
    const v2 = JSON.parse(fs.readFileSync(path.join(root, 'eval/baselines/frozen-sets/bel251-lp-documents-20261208-v2.json'), 'utf8'));
    eq(v2.id, 'bel251-lp-documents-20261208-v2');
    eq(v2.setVersion, 'bel251-lp-documents-20261208-v2');
    eq(v2.kind, 'licensed-public-input');
    eq(v2.realUserFailureSet, false);
    eq(v2.fillsRealUserZero, false);
    eq(v2.goldTranslations, 0);
    eq(v2.officialRun, false);
    eq(v2.qualityPass, false);
    eq(v2.semanticHumanReview, 0);
    eq(v2.measurement, 'none');
    eq(v2.compositeScore, null);
    eq(v2.officialFilesInTree, false);
    eq(v2.entries.length, 4);
    eq(v2.entries[0].sha256, lp.entries[0].sha256);
    eq(v2.entries[1].sha256, lp.entries[1].sha256);
    eq(JSON.stringify(v2.entries[0].structureAnchors), JSON.stringify(lp.entries[0].structureAnchors));
    eq(JSON.stringify(v2.entries[1].structureAnchors), JSON.stringify(lp.entries[1].structureAnchors));
    eq(v2.entries[2].id, 'tna-ogl-information-provider-guidance-pdf');
    eq(v2.entries[2].sha256, 'b5fb17ca371d1c13cfcdc4ba8403ecce41e0e6844d4dfe26204054f553f21980');
    eq(v2.entries[2].bytes, 95531);
    eq(v2.entries[2].structureAnchors.visibleDataTablePages.length, 0);
    eq(v2.entries[3].id, 'dwp-leaders-guide-on-accessibility-v0.1-docx');
    eq(v2.entries[3].sha256, 'c6652b14fa13f99871681bd36a04b10aa40889a56b6430781930083158fc2341');
    eq(v2.entries[3].bytes, 42664);
    eq(v2.entries[3].structureAnchors.tables, 0);
    eq(v2.entries[3].qualityPass, false);
    eq(v2.entries[3].measurement, 'none');
    ok(checkAll().length === 0, 'licensed-public set must keep the offline check green');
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
