'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const VALID_SUITES = ['BM-Model', 'BM-Realtime', 'BM-Web', 'BM-Docs', 'BM-UX'];
const VALID_TRACKS = new Set(['Track-P', 'Track-R', 'Track-S']);
const VALID_PROVENANCE = new Set(['self-measured', 'third-party', 'vendor-reported']);
const VALID_STATUS = new Set(['measured', 'partial', 'structural-only', 'phase1-ready', 'phase2-planned']);
const SECRET_PATTERNS = [
  /\/workspace\//,
  /\bAIza[0-9A-Za-z_-]{20,}\b/,
  /\bsk-[A-Za-z0-9]{20,}\b/,
  /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
];

function checkTextHygiene(text, label) {
  const errors = [];
  for (const re of SECRET_PATTERNS) {
    if (re.test(text)) {
      errors.push(`${label}: forbidden private path or secret pattern matched (${re})`);
    }
  }
  return errors;
}

function validateLedger(ledger, rootDir = ROOT) {
  const errors = [];
  const fail = (msg) => errors.push(msg);

  if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger)) {
    return ['ledger must be a JSON object'];
  }
  if (ledger.schema !== 'belliedmonkey.bm-bench.v1') fail('schema must be belliedmonkey.bm-bench.v1');
  if (!ledger.benchVersion || typeof ledger.benchVersion !== 'string') fail('benchVersion missing');
  if (!/^\d+\.\d+\.\d+$/.test(ledger.appVersion || '')) fail('appVersion must be semver');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ledger.generatedOn || '')) fail('generatedOn must be YYYY-MM-DD');
  if (ledger.compositeScore !== null) fail('compositeScore must stay null (never blend tracks into one score)');

  const pkgVersion = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')).version;
  if (ledger.appVersion !== pkgVersion) {
    fail(`appVersion (${ledger.appVersion}) != package.json (${pkgVersion})`);
  }

  for (const trackId of VALID_TRACKS) {
    if (!ledger.tracks || !ledger.tracks[trackId]) fail(`missing track taxonomy entry: ${trackId}`);
  }

  if (!ledger.suites || typeof ledger.suites !== 'object') {
    fail('suites object missing');
  } else {
    for (const suiteId of VALID_SUITES) {
      const s = ledger.suites[suiteId];
      if (!s || typeof s !== 'object') {
        fail(`missing suite: ${suiteId}`);
        continue;
      }
      if (!VALID_STATUS.has(s.status)) fail(`${suiteId}: invalid status "${s.status}"`);
      if (!Array.isArray(s.tracks) || s.tracks.length === 0) fail(`${suiteId}: tracks must be non-empty array`);
      else {
        for (const t of s.tracks) if (!VALID_TRACKS.has(t)) fail(`${suiteId}: unknown track "${t}"`);
      }
      if (!VALID_PROVENANCE.has(s.provenance)) fail(`${suiteId}: invalid provenance "${s.provenance}"`);
      if (typeof s.humanAuditCount !== 'number' || s.humanAuditCount < 0) fail(`${suiteId}: humanAuditCount must be >= 0`);
      if (!Array.isArray(s.limitations) || s.limitations.length === 0) fail(`${suiteId}: limitations must be non-empty`);
      if (!Array.isArray(s.evidenceDocs) || s.evidenceDocs.length === 0) {
        fail(`${suiteId}: evidenceDocs must be non-empty`);
      } else {
        for (const rel of s.evidenceDocs) {
          if (!fs.existsSync(path.join(rootDir, rel))) {
            fail(`${suiteId}: missing evidenceDoc "${rel}"`);
          }
        }
      }
    }
  }

  if (!Array.isArray(ledger.highlights) || ledger.highlights.length === 0) {
    fail('highlights must be non-empty');
  } else {
    for (const h of ledger.highlights) {
      if (!h.id || !h.suite || !VALID_SUITES.includes(h.suite)) fail(`highlight invalid suite: ${h.id}`);
      if (!VALID_TRACKS.has(h.track)) fail(`highlight ${h.id}: invalid track "${h.track}"`);
      if (!VALID_PROVENANCE.has(h.provenance)) fail(`highlight ${h.id}: invalid provenance`);
      if (typeof h.before !== 'number' || typeof h.after !== 'number') fail(`highlight ${h.id}: before/after must be numbers`);
      if (!h.evidenceDoc || !fs.existsSync(path.join(rootDir, h.evidenceDoc))) {
        fail(`highlight ${h.id}: missing evidenceDoc "${h.evidenceDoc}"`);
      }
    }
  }

  if (!Array.isArray(ledger.rejectedModels) || ledger.rejectedModels.length === 0) {
    fail('rejectedModels must be non-empty');
  } else {
    for (const r of ledger.rejectedModels) {
      if (!r.slug || !r.model || !r.task || !r.summary) fail(`rejectedModel missing required fields: ${r.slug}`);
      if (!VALID_PROVENANCE.has(r.provenance)) fail(`rejectedModel ${r.slug}: invalid provenance`);
      if (!r.evidenceDoc || !fs.existsSync(path.join(rootDir, r.evidenceDoc))) {
        fail(`rejectedModel ${r.slug}: missing evidenceDoc "${r.evidenceDoc}"`);
      }
    }
  }

  errors.push(...checkTextHygiene(JSON.stringify(ledger), 'ledger'));

  const mtPath = path.join(rootDir, 'bench', 'results', 'models', 'model-mt-v1.json');
  if (fs.existsSync(mtPath)) {
    const mt = JSON.parse(fs.readFileSync(mtPath, 'utf8'));
    if (mt.schema !== 'belliedmonkey.bm-bench-model-mt.v1') fail('model-mt-v1: invalid schema');
    if (mt.freeCreditSpendUsd !== 0) fail('model-mt-v1: freeCreditSpendUsd must be 0');
    if (!Array.isArray(mt.models) || mt.models.length === 0) fail('model-mt-v1: models must be non-empty');
    if (typeof mt.semanticHumanReview !== 'number' || mt.semanticHumanReview < 0) fail('model-mt-v1: semanticHumanReview invalid');
    errors.push(...checkTextHygiene(JSON.stringify(mt), 'model-mt-v1'));
  }

  return errors;
}

module.exports = {
  ROOT,
  VALID_SUITES,
  VALID_TRACKS,
  VALID_PROVENANCE,
  checkTextHygiene,
  validateLedger,
};
