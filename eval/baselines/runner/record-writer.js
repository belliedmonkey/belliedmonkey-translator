'use strict';

// Assembles a record.js run record and refuses blended result fields before writing.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { validateRunRecord } = require('../record.js');

const SCORE_KEYS = new Set(['score', 'blendedScore', 'overall']);
const CURRENCY_KEYS = ['usd', 'dollars', 'amount', 'costUsd', 'price', 'currencyAmount'];

function readPin(productRoot, setVersion, flavor) {
  if (flavor !== 'global' && flavor !== 'china') {
    const err = new Error('flavor');
    err.code = 'flavor';
    throw err;
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(productRoot, 'package.json'), 'utf8'));
  const gitRevision = execFileSync('git', ['-C', productRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  return {
    gitRevision,
    packageVersion: pkg.version,
    flavor,
    platform: 'extension',
    providerId: 'not-applicable',
    model: 'not-applicable',
    promptPin: 'not-applicable',
    route: 'doc-text',
    setVersion,
  };
}

function buildRecord({ pin, latencyMs, quality }) {
  return {
    kind: 'licensed-public-input',
    mode: 'extract',
    runClass: 'licensed-input-pipeline',
    officialRun: false,
    qualityPass: false,
    semanticHumanReview: 0,
    realUserFailureSet: false,
    measurement: 'none',
    pin,
    quality,
    latency: {
      scope: 'extract-wall-clock',
      n: 1,
      wallClockMs: latencyMs,
      note: 'Extract mode wall clock only. Not a translation latency distribution. Percentiles are not recorded.',
    },
    cost: {
      requests: 0,
      billed: 'none',
      note: 'No translation request was sent. billed "none" means there is no bill to record. It is not a measured currency total.',
    },
    thresholds: [],
    compositeScore: null,
  };
}

function findForbidden(value, at, errors) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => findForbidden(item, at + '[' + index + ']', errors));
    return;
  }
  for (const key of Object.keys(value)) {
    const next = at ? at + '.' + key : key;
    if (SCORE_KEYS.has(key)) errors.push('refused ' + next);
    if (key === 'compositeScore') {
      const allowed = at === '' && value[key] === null;
      if (!allowed) errors.push(at === '' ? 'compositeScore must stay null' : 'refused ' + next);
    }
    findForbidden(value[key], next, errors);
  }
}

function reviewRecord(rec) {
  const errors = [];
  findForbidden(rec, '', errors);
  if (!rec || rec.compositeScore !== null) errors.push('compositeScore must stay null');
  if (!rec || rec.runClass !== 'licensed-input-pipeline') errors.push('runClass');
  if (!rec || rec.officialRun !== false || rec.qualityPass !== false) errors.push('markers');
  if (!rec || rec.realUserFailureSet !== false) errors.push('realUserFailureSet');
  if (!rec || rec.semanticHumanReview !== 0) errors.push('semanticHumanReview');
  if (!rec || !rec.cost || rec.cost.requests !== 0) errors.push('cost.requests');
  if (!rec || !rec.cost || rec.cost.billed !== 'none') errors.push('cost.billed');
  if (rec && rec.cost) {
    for (const key of CURRENCY_KEYS) {
      if (Object.prototype.hasOwnProperty.call(rec.cost, key)) errors.push('cost.' + key);
    }
  }
  const validated = validateRunRecord(rec);
  if (!validated.ok) errors.push(...validated.errors);
  return { ok: errors.length === 0, errors };
}

function writeNamed(outDir, files) {
  for (const name of Object.keys(files)) {
    if (name.includes('/') || name.includes('\\') || name === 'SHA256SUMS') {
      throw new Error('bad-output-name ' + name);
    }
    const value = files[name];
    const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n';
    fs.writeFileSync(path.join(outDir, name), text);
  }
}

function writeChecksums(outDir) {
  const names = fs.readdirSync(outDir).filter((name) => name !== 'SHA256SUMS').sort();
  const lines = names.map((name) => {
    const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(outDir, name))).digest('hex');
    return hash + '  ' + name;
  });
  fs.writeFileSync(path.join(outDir, 'SHA256SUMS'), lines.join('\n') + '\n');
}

module.exports = {
  readPin,
  buildRecord,
  reviewRecord,
  writeNamed,
  writeChecksums,
};
