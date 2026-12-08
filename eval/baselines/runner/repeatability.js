'use strict';

// Compares two extract output directories. Wall clock, logs, checksums, and
// input paths are ignored. A match is not a quality pass.

const fs = require('fs');
const path = require('path');

function readJson(dir, name) {
  return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
}

function projectInputs(doc) {
  return (doc.entries || []).map((entry) => ({
    id: entry.id,
    format: entry.format,
    bytes: entry.bytes,
    expectedSha256: entry.expectedSha256,
    actualSha256: entry.actualSha256,
    match: entry.match,
  }));
}

function projectRecord(rec) {
  const latency = Object.assign({}, rec.latency);
  delete latency.wallClockMs;
  return {
    kind: rec.kind,
    mode: rec.mode,
    runClass: rec.runClass,
    officialRun: rec.officialRun,
    qualityPass: rec.qualityPass,
    semanticHumanReview: rec.semanticHumanReview,
    realUserFailureSet: rec.realUserFailureSet,
    measurement: rec.measurement,
    compositeScore: rec.compositeScore,
    thresholds: rec.thresholds,
    pin: rec.pin,
    quality: rec.quality,
    latency,
    cost: rec.cost,
  };
}

function projectRun(dir) {
  return {
    record: projectRecord(readJson(dir, 'record.json')),
    structure: readJson(dir, 'structure-summary.json'),
    units: readJson(dir, 'units.json'),
    inputs: projectInputs(readJson(dir, 'inputs-verified.json')),
    cost: readJson(dir, 'cost.json'),
    quality: readJson(dir, 'quality.json'),
  };
}

function diffValues(a, b, at, out) {
  if (out.length > 40) return;
  const ta = Array.isArray(a) ? 'array' : a === null ? 'null' : typeof a;
  const tb = Array.isArray(b) ? 'array' : b === null ? 'null' : typeof b;
  if (ta !== 'object' || tb !== 'object' || a === null || b === null) {
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push(at || '$');
    return;
  }
  const keys = new Set(Object.keys(a).concat(Object.keys(b)));
  for (const key of Array.from(keys).sort()) {
    diffValues(a[key], b[key], at ? at + '.' + key : key, out);
  }
}

function compareRuns(dirA, dirB) {
  const diffs = [];
  let error = null;
  try {
    diffValues(projectRun(dirA), projectRun(dirB), '', diffs);
  } catch (e) {
    error = (e && e.message) || String(e);
    diffs.push('unreadable');
  }
  const report = {
    match: diffs.length === 0,
    qualityPass: false,
    officialRun: false,
    measurement: 'none',
    semanticHumanReview: 0,
    realUserFailureSet: false,
    ignored: ['latency.wallClockMs', 'stdout.txt', 'stderr.txt', 'SHA256SUMS', 'input paths'],
    diffs,
    note: 'Repeatability of structure and unit hashes for one licensed-input extract. Not a quality pass and not an official measurement.',
  };
  if (error) report.error = error;
  return report;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw new Error('unexpected ' + arg);
    const value = argv[i + 1];
    if (value == null || value.startsWith('--')) throw new Error('missing ' + arg);
    out[arg.slice(2)] = value;
    i += 1;
  }
  return out;
}

function main(argv) {
  let args;
  try { args = parseArgs(argv); }
  catch (e) {
    console.error('usage: node eval/baselines/runner/repeatability.js --a <dir> --b <dir> --out <file>');
    return 1;
  }
  if (!args.a || !args.b || !args.out) {
    console.error('usage: node eval/baselines/runner/repeatability.js --a <dir> --b <dir> --out <file>');
    return 1;
  }
  const outFile = path.resolve(args.out);
  if (fs.existsSync(outFile)) {
    console.error('out-exists');
    return 1;
  }
  const report = compareRuns(path.resolve(args.a), path.resolve(args.b));
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n');
  console.log('repeatability match=' + report.match + ' qualityPass=false officialRun=false measurement=none');
  return report.match ? 0 : 1;
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = { compareRuns, projectRun, main };
