// test/bm-bench-eval-hardening.test.js — BEL-530 Pass^k, FP/FN bidirectional audit,
// quarantined-items registry, and anti-HarnessTax validation gates.
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq } = require('./harness');
const {
  validateQuarantineRegistry,
  validateEvalHardeningLedger,
} = require('../eval/bench/validate.js');
const AuditHardening = require('../eval/bench/runners/audit-eval-hardening.js');

const ROOT = path.join(__dirname, '..');

describe('BM-Bench BEL-530 — Eval Hardening Gates & Offline Replay', () => {
  test('quarantined-items.json exists, passes strict schema & evidence validation, and rejects bad mutations', () => {
    const qPath = path.join(ROOT, 'eval', 'bench', 'datasets', 'quarantined-items.json');
    ok(fs.existsSync(qPath), 'missing eval/bench/datasets/quarantined-items.json');
    const q = JSON.parse(fs.readFileSync(qPath, 'utf8'));
    const errs = validateQuarantineRegistry(q, ROOT);
    ok(errs.length === 0, errs.join('\n'));
    ok(q.entries.some((e) => e.id === 'Q-01' && e.datasetId === 'model-mt-public-v1'), 'Q-01 FLEURS overlap quarantine must be recorded');

    // Mutation verification (TST-13): broken evidenceDoc & unknown status must fail
    const badDoc = JSON.parse(JSON.stringify(q));
    badDoc.entries[0].evidenceDoc = 'docs/does-not-exist.md';
    ok(validateQuarantineRegistry(badDoc, ROOT).some((e) => e.includes('missing evidenceDoc')), 'must reject missing evidenceDoc');

    const badStatus = JSON.parse(JSON.stringify(q));
    badStatus.entries[0].status = 'ignored-silently';
    ok(validateQuarantineRegistry(badStatus, ROOT).some((e) => e.includes('invalid status')), 'must reject invalid quarantine status');
  });

  test('bench/results/eval-hardening-v1.json passes strict schema, zero-spend, and mathematical invariants', () => {
    const hPath = path.join(ROOT, 'bench', 'results', 'eval-hardening-v1.json');
    ok(fs.existsSync(hPath), 'missing bench/results/eval-hardening-v1.json');
    const h = JSON.parse(fs.readFileSync(hPath, 'utf8'));
    const errs = validateEvalHardeningLedger(h, ROOT);
    ok(errs.length === 0, errs.join('\n'));
    eq(h.compositeScore, null);
    eq(h.freeCreditSpendUsd, 0);
    eq(h.apiSpendUsd, 0);

    // M2 replay reveals real >5pp Pass^3 gap and rank inversion
    ok(h.m2_9ModelPassPow3Replay.maxGapMeanMinusPassPowKPp >= 5, 'expected M2 Pass^3 gap >= 5 pp');
    eq(h.m2_9ModelPassPow3Replay.rankChangedUnderPassPowK, true);

    // Live repo-self-contained M2b v2 replay matches committed artifact
    const liveM2b = AuditHardening.replayNonFleursV2(ROOT);
    eq(liveM2b.models.length, h.m2b_nonFleursV2PassPow2Replay.models.length);
    for (let i = 0; i < liveM2b.models.length; i++) {
      eq(liveM2b.models[i].id, h.m2b_nonFleursV2PassPow2Replay.models[i].id);
      eq(liveM2b.models[i].passPowKPct, h.m2b_nonFleursV2PassPow2Replay.models[i].passPowKPct);
      eq(liveM2b.models[i].meanPassRatePct, h.m2b_nonFleursV2PassPow2Replay.models[i].meanPassRatePct);
    }

    // Mutation verification (TST-13): impossible Pass^k > mean or non-null compositeScore must fail
    const badPassPow = JSON.parse(JSON.stringify(h));
    badPassPow.m2_9ModelPassPow3Replay.models[0].passPowKPct = 99.9;
    ok(validateEvalHardeningLedger(badPassPow, ROOT).some((e) => e.includes('cannot exceed meanPassRatePct')), 'must reject passPowK > meanPassRate');

    const badComp = JSON.parse(JSON.stringify(h));
    badComp.compositeScore = 88;
    ok(validateEvalHardeningLedger(badComp, ROOT).some((e) => e.includes('compositeScore')), 'must reject non-null compositeScore');
  });
});
