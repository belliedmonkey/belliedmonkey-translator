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

function compareSemver(a, b) {
  const pa = String(a || '').split('.').map(Number);
  const pb = String(b || '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

function resolveActiveLedgerPath(rootDir = ROOT) {
  const pkgVersion = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')).version;
  const resultsDir = path.join(rootDir, 'bench', 'results');
  const exact = path.join(resultsDir, `v${pkgVersion}.json`);
  if (fs.existsSync(exact)) return exact;
  if (fs.existsSync(resultsDir)) {
    const candidates = fs.readdirSync(resultsDir)
      .map((name) => {
        const m = /^v(\d+\.\d+\.\d+)\.json$/.exec(name);
        return m ? { name, ver: m[1] } : null;
      })
      .filter((x) => x && compareSemver(x.ver, pkgVersion) <= 0)
      .sort((a, b) => compareSemver(b.ver, a.ver));
    if (candidates.length > 0) return path.join(resultsDir, candidates[0].name);
  }
  return exact;
}

function validateLedger(ledger, rootDir = ROOT, opts = {}) {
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
  if (/^\d+\.\d+\.\d+$/.test(ledger.appVersion || '')) {
    const cmp = compareSemver(ledger.appVersion, pkgVersion);
    if (opts.exactPkgVersion ? cmp !== 0 : cmp > 0) {
      fail(`appVersion (${ledger.appVersion}) ${opts.exactPkgVersion ? '!=' : '>'} package.json (${pkgVersion})`);
    }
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

  const webPath = path.join(rootDir, 'bench', 'results', 'web-v1.json');
  if (fs.existsSync(webPath)) {
    const web = JSON.parse(fs.readFileSync(webPath, 'utf8'));
    if (web.schema !== 'belliedmonkey.bm-bench-web.v1') fail('web-v1: invalid schema');
    if (web.freeCreditSpendUsd !== 0) fail('web-v1: freeCreditSpendUsd must be 0');
    if (web.costUsd !== 0) fail('web-v1: offline simulator costUsd must be 0');
    if (!web.summary || web.summary.totalSilentDrops !== 0) fail('web-v1: totalSilentDrops must be 0');
    if (!web.summary || web.summary.lineBudgetCompliancePct !== 100) fail('web-v1: lineBudgetCompliancePct must be 100');
    errors.push(...checkTextHygiene(JSON.stringify(web), 'web-v1'));
  }

  const docsPath = path.join(rootDir, 'bench', 'results', 'docs-v1.json');
  if (fs.existsSync(docsPath)) {
    const docs = JSON.parse(fs.readFileSync(docsPath, 'utf8'));
    if (docs.schema !== 'belliedmonkey.bm-bench-docs.v1') fail('docs-v1: invalid schema');
    if (docs.freeCreditSpendUsd !== 0) fail('docs-v1: freeCreditSpendUsd must be 0');
    if (typeof docs.semanticHumanReview !== 'number' || docs.semanticHumanReview < 0) fail('docs-v1: semanticHumanReview invalid');
    if (!docs.translationPass || docs.translationPass.unitCountParityPct !== 100) fail('docs-v1: unitCountParityPct must be 100');
    errors.push(...checkTextHygiene(JSON.stringify(docs), 'docs-v1'));
  }

  const ttsPath = path.join(rootDir, 'bench', 'results', 'models', 'model-tts-v1.json');
  if (fs.existsSync(ttsPath)) {
    const tts = JSON.parse(fs.readFileSync(ttsPath, 'utf8'));
    if (tts.schema !== 'belliedmonkey.bm-bench-model-tts.v1') fail('model-tts-v1: invalid schema');
    if (tts.freeCreditSpendUsd !== 0) fail('model-tts-v1: freeCreditSpendUsd must be 0');
    if (typeof tts.mosHumanReview !== 'number' || tts.mosHumanReview < 0) fail('model-tts-v1: mosHumanReview invalid');
    if (!Array.isArray(tts.channels) || tts.channels.length === 0) fail('model-tts-v1: channels must be non-empty');
    errors.push(...checkTextHygiene(JSON.stringify(tts), 'model-tts-v1'));
  }

  const nfPath = path.join(rootDir, 'bench', 'results', 'models', 'model-mt-nonfleurs-v1.json');
  if (fs.existsSync(nfPath)) {
    const nf = JSON.parse(fs.readFileSync(nfPath, 'utf8'));
    if (nf.schema !== 'belliedmonkey.bm-bench-model-mt-nonfleurs.v1') fail('model-mt-nonfleurs-v1: invalid schema');
    if (nf.freeCreditSpendUsd !== 0) fail('model-mt-nonfleurs-v1: freeCreditSpendUsd must be 0');
    if (nf.asrSource !== 'synthetic-sa-homophone-noise') fail('model-mt-nonfleurs-v1: asrSource must be synthetic-sa-homophone-noise');
    if (!nf.dataset || nf.dataset.fleursItemCount !== 0 || nf.dataset.ascendItemCount !== 0) {
      fail('model-mt-nonfleurs-v1: fleursItemCount and ascendItemCount must be 0');
    }
    if (typeof nf.semanticHumanReview !== 'number' || nf.semanticHumanReview < 0) fail('model-mt-nonfleurs-v1: semanticHumanReview invalid');
    if (!Array.isArray(nf.models) || nf.models.length === 0) fail('model-mt-nonfleurs-v1: models must be non-empty');
    errors.push(...checkTextHygiene(JSON.stringify(nf), 'model-mt-nonfleurs-v1'));
  }

  return errors;
}

module.exports = {
  ROOT,
  VALID_SUITES,
  VALID_TRACKS,
  VALID_PROVENANCE,
  checkTextHygiene,
  compareSemver,
  resolveActiveLedgerPath,
  validateLedger,
};
