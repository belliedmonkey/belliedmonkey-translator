'use strict';

// BEL-251 P0 extract runner.
// --mode extract reads a licensed-public frozen set, checks input sha256,
// and writes one run directory. It does not call a translation API.
// --mode translate is refused. --allow-translate is still refused in this
// revision and does not open a network request.

const fs = require('fs');
const path = require('path');
const { findSet } = require('./sets.js');
const { verifyInputs } = require('./inputs.js');
const { loadDocProduct, extractEntry, summarizeRun } = require('./adapters/document.js');
const { readPin, buildRecord, reviewRecord, writeNamed, writeChecksums } = require('./record-writer.js');
const { compareRuns } = require('./repeatability.js');

function defaultRoot() {
  return path.resolve(__dirname, '..', '..', '..');
}

function parseArgs(argv) {
  const out = { allowTranslate: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--allow-translate') {
      out.allowTranslate = true;
      continue;
    }
    if (!arg.startsWith('--')) throw new Error('unexpected ' + arg);
    const value = argv[i + 1];
    if (value == null || value.startsWith('--')) throw new Error('missing ' + arg);
    out[arg.slice(2)] = value;
    i += 1;
  }
  return out;
}

function formatExtractLog(info) {
  const lines = [
    'mode=extract',
    'set=' + info.setVersion,
    'runClass=licensed-input-pipeline',
    'requests=0',
    'billed=none',
    'qualityPass=false',
    'officialRun=false',
    'measurement=none',
    'semanticHumanReview=0',
    'realUserFailureSet=false',
    'structureMatch=' + info.structureMatch,
  ];
  if (info.docxStructureMatch != null) lines.push('docxStructureMatch=' + info.docxStructureMatch);
  if (info.pdfStructureMatch != null) lines.push('pdfStructureMatch=' + info.pdfStructureMatch);
  lines.push('wallClockMs=' + info.wallClockMs);
  return lines.join('\n') + '\n';
}

function qualityFor(summary) {
  return {
    status: '待测',
    semantic: '待测',
    semanticHumanReview: 0,
    qualityPass: false,
    officialRun: false,
    mechanical: {
      structureMatch: summary.match,
      docxStructureMatch: summary.docxStructureMatch,
      pdfStructureMatch: summary.pdfStructureMatch,
      note: 'Mechanical structure observation only. The semantic dimension is 待测.',
    },
  };
}

function usage() {
  console.error('usage: node eval/baselines/runner/run.js --set <setVersion> --mode extract|translate --inputs <dir> --out <dir> [--product-root <dir>] [--flavor global|china] [--compare-to <dir>]');
  return 1;
}

async function main(argv) {
  let args;
  try { args = parseArgs(argv); }
  catch (e) { return usage(); }
  if (!args.mode) return usage();
  if (args.mode === 'translate') {
    console.error(args.allowTranslate ? 'blocked: translate-refused-no-paid-calls' : 'blocked: translate-disabled');
    return 5;
  }
  if (args.mode !== 'extract') return usage();
  if (!args.set || !args.inputs || !args.out) return usage();

  const root = path.resolve(args['product-root'] || defaultRoot());
  const found = findSet(root, args.set);
  if (!found.ok) {
    console.error(found.status);
    return found.code;
  }

  const inputsDir = path.resolve(args.inputs);
  const outDir = path.resolve(args.out);
  if (!fs.existsSync(inputsDir) || !fs.statSync(inputsDir).isDirectory()) {
    console.error('inputs-missing');
    return 1;
  }
  if (fs.existsSync(outDir)) {
    console.error('out-exists');
    return 1;
  }
  if (!fs.existsSync(path.dirname(outDir))) {
    console.error('out-parent-missing');
    return 1;
  }
  const compareTo = args['compare-to'] ? path.resolve(args['compare-to']) : '';
  if (compareTo && compareTo === outDir) {
    console.error('compare-to-is-out');
    return 1;
  }
  if (compareTo && !fs.existsSync(compareTo)) {
    console.error('compare-to-missing');
    return 1;
  }

  const verified = verifyInputs(inputsDir, found.set.entries);
  if (!verified.ok) {
    console.error(verified.status);
    return 1;
  }

  const started = Date.now();
  const product = loadDocProduct(root);
  const extracted = [];
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...items) => {
    warnings.push(items.map(String).join(' '));
    origWarn.apply(console, items);
  };
  try {
    for (const entry of found.set.entries) {
      const file = verified.byId[entry.id];
      const result = await extractEntry(product, entry, file.buf);
      extracted.push({ entry, result });
    }
  } finally {
    console.warn = origWarn;
  }
  const latencyMs = Date.now() - started;
  const summary = summarizeRun(found.set, extracted);
  const quality = qualityFor(summary);
  let pin;
  try {
    pin = readPin(root, found.set.setVersion, args.flavor || 'global');
  } catch (e) {
    console.error(e.code === 'flavor' ? 'flavor' : 'git-revision');
    return 1;
  }
  const record = buildRecord({ pin, latencyMs, quality });
  const reviewed = reviewRecord(record);
  if (!reviewed.ok) {
    console.error('record-invalid');
    for (const error of reviewed.errors) console.error(error);
    return 1;
  }

  const stdout = formatExtractLog({
    setVersion: found.set.setVersion,
    structureMatch: summary.match,
    docxStructureMatch: summary.docxStructureMatch,
    pdfStructureMatch: summary.pdfStructureMatch,
    wallClockMs: latencyMs,
  });
  if (/\b(compositeScore|blendedScore|overall|score)\b\s*[:=]\s*-?\d/.test(stdout)) {
    console.error('record-invalid');
    console.error('refused stdout');
    return 1;
  }

  const units = {
    setVersion: found.set.setVersion,
    runClass: 'licensed-input-pipeline',
    officialRun: false,
    qualityPass: false,
    measurement: 'none',
    semanticHumanReview: 0,
    entries: extracted.map(({ entry, result }) => ({
      id: entry.id,
      format: entry.format,
      sha256: entry.sha256,
      units: result.units,
    })),
  };
  const inputsVerified = {
    setVersion: found.set.setVersion,
    officialRun: false,
    qualityPass: false,
    measurement: 'none',
    entries: verified.verified.entries,
  };

  fs.mkdirSync(outDir);
  writeNamed(outDir, {
    'record.json': record,
    'inputs-verified.json': inputsVerified,
    'units.json': units,
    'structure-summary.json': summary,
    'quality.json': quality,
    'latency.json': record.latency,
    'cost.json': record.cost,
    'stdout.txt': stdout,
    'stderr.txt': warnings.length ? warnings.join('\n') + '\n' : '',
  });
  if (compareTo) {
    const report = compareRuns(compareTo, outDir);
    writeNamed(outDir, { 'repeatability.json': report });
  }
  writeChecksums(outDir);
  process.stdout.write(stdout);
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => {
    process.exit(code);
  }).catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
  });
}

module.exports = { main, parseArgs, formatExtractLog, defaultRoot };
