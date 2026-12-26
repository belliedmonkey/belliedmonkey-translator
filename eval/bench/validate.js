'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const VALID_SUITES = ['BM-Model', 'BM-Realtime', 'BM-Web', 'BM-Docs', 'BM-UX'];
const VALID_TRACKS = new Set(['Track-P', 'Track-R', 'Track-S']);
const VALID_PROVENANCE = new Set(['self-measured', 'third-party', 'vendor-reported']);
const VALID_EXTERNAL_PROVENANCE = new Set(['third-party', 'vendor-reported']);
const VALID_SPEC_PROVENANCE = new Set(['self-measured', 'verified-product-spec']);
const VALID_REGION_SCOPE = new Set(['global', 'china', 'both']);
const VALID_BATTLEGROUNDS = new Set(['C1.1', 'C1.2', 'C1.3', 'C1.4', 'C1.5']);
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

  const ttsV2Path = path.join(rootDir, 'bench', 'results', 'models', 'model-tts-v2.json');
  if (fs.existsSync(ttsV2Path)) {
    const tts2 = JSON.parse(fs.readFileSync(ttsV2Path, 'utf8'));
    if (tts2.schema !== 'belliedmonkey.bm-bench-model-tts.v2') fail('model-tts-v2: invalid schema');
    if (!VALID_PROVENANCE.has(tts2.provenance)) fail('model-tts-v2: invalid provenance');
    if (!VALID_TRACKS.has(tts2.datasetTrack)) fail('model-tts-v2: invalid datasetTrack');
    if (tts2.freeCreditSpendUsd !== 0) fail('model-tts-v2: freeCreditSpendUsd must be 0');
    if (typeof tts2.mosHumanReview !== 'number' || tts2.mosHumanReview < 0) fail('model-tts-v2: mosHumanReview invalid');
    if (!tts2.dataset || tts2.dataset.itemCount !== 24) fail('model-tts-v2: dataset.itemCount must be 24');
    if (!tts2.costLedgerUsd || typeof tts2.costLedgerUsd.totalUsd !== 'number' || tts2.costLedgerUsd.freeCreditUsd !== 0) {
      fail('model-tts-v2: costLedgerUsd invalid or non-zero freeCreditUsd');
    }
    if (!Array.isArray(tts2.channels) || tts2.channels.length === 0) fail('model-tts-v2: channels must be non-empty');
    if (!Array.isArray(tts2.limitations) || tts2.limitations.length === 0) fail('model-tts-v2: limitations must be non-empty');
    errors.push(...checkTextHygiene(JSON.stringify(tts2), 'model-tts-v2'));
  }

  const mosManifestPath = path.join(rootDir, 'bench', 'results', 'models', 'tts-mos-blind-manifest.json');
  if (fs.existsSync(mosManifestPath)) {
    const man = JSON.parse(fs.readFileSync(mosManifestPath, 'utf8'));
    if (man.schema !== 'belliedmonkey.bm-bench-tts-mos-manifest.v1') fail('tts-mos-blind-manifest: invalid schema');
    if (typeof man.clipCount !== 'number' || man.clipCount < 30) fail('tts-mos-blind-manifest: clipCount must be >= 30');
    if (!Array.isArray(man.clips) || man.clips.length !== man.clipCount) fail('tts-mos-blind-manifest: clips length mismatch');
    if (!man.manifestSha256 || !man.sealedMappingSha256) fail('tts-mos-blind-manifest: missing SHA256 hashes');
    errors.push(...checkTextHygiene(JSON.stringify(man), 'tts-mos-blind-manifest'));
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

  const nfV2Path = path.join(rootDir, 'bench', 'results', 'models', 'model-mt-nonfleurs-v2.json');
  if (fs.existsSync(nfV2Path)) {
    const nf2 = JSON.parse(fs.readFileSync(nfV2Path, 'utf8'));
    errors.push(...validateNonFleursV2Ledger(nf2));
  }

  const r2Path = path.join(rootDir, 'bench', 'results', 'realtime-subtitles-v1.json');
  if (fs.existsSync(r2Path)) {
    const r2 = JSON.parse(fs.readFileSync(r2Path, 'utf8'));
    errors.push(...validateRealtimeSubtitlesLedger(r2));
  }

  const r2SvgPath = path.join(rootDir, 'bench', 'results', 'charts', 'bm-realtime-r2-subtitles.svg');
  if (fs.existsSync(r2SvgPath)) {
    const svg = fs.readFileSync(r2SvgPath, 'utf8');
    if (!svg.startsWith('<svg ') || !svg.trim().endsWith('</svg>')) {
      fail('bm-realtime-r2-subtitles.svg: invalid SVG document');
    }
    errors.push(...checkTextHygiene(svg, 'bm-realtime-r2-subtitles.svg'));
  }

  const compVendorPath = path.join(rootDir, 'bench', 'results', 'competitive', 'vendor-reported-paid-v1.json');
  if (fs.existsSync(compVendorPath)) {
    const cv = JSON.parse(fs.readFileSync(compVendorPath, 'utf8'));
    errors.push(...validateCompetitiveVendorDossier(cv));
  }

  const compWebPath = path.join(rootDir, 'bench', 'results', 'competitive', 'web-v1.json');
  if (fs.existsSync(compWebPath)) {
    const cw = JSON.parse(fs.readFileSync(compWebPath, 'utf8'));
    errors.push(...validateCompetitiveWebLedger(cw, rootDir));
  }

  const compRealtimePath = path.join(rootDir, 'bench', 'results', 'competitive', 'realtime-v1.json');
  if (fs.existsSync(compRealtimePath)) {
    const cr = JSON.parse(fs.readFileSync(compRealtimePath, 'utf8'));
    errors.push(...validateCompetitiveRealtimeLedger(cr, rootDir));
  }

  const compRealtimeSvgPath = path.join(rootDir, 'bench', 'results', 'charts', 'bm-comp-c1-realtime.svg');
  if (fs.existsSync(compRealtimeSvgPath)) {
    const svg = fs.readFileSync(compRealtimeSvgPath, 'utf8');
    if (!svg.startsWith('<svg ') || !svg.trim().endsWith('</svg>')) {
      fail('bm-comp-c1-realtime.svg: invalid SVG document');
    }
    errors.push(...checkTextHygiene(svg, 'bm-comp-c1-realtime.svg'));
  }

  const compDocsLearnPath = path.join(rootDir, 'bench', 'results', 'competitive', 'docs-learn-v1.json');
  if (fs.existsSync(compDocsLearnPath)) {
    const cdl = JSON.parse(fs.readFileSync(compDocsLearnPath, 'utf8'));
    errors.push(...validateCompDocsLearnLedger(cdl, rootDir));
  }

  const compDocsLearnSvgPath = path.join(rootDir, 'bench', 'results', 'charts', 'bm-comp-c1-docs-learn.svg');
  if (fs.existsSync(compDocsLearnSvgPath)) {
    const svg = fs.readFileSync(compDocsLearnSvgPath, 'utf8');
    if (!svg.startsWith('<svg ') || !svg.trim().endsWith('</svg>')) {
      fail('bm-comp-c1-docs-learn.svg: invalid SVG document');
    }
    errors.push(...checkTextHygiene(svg, 'bm-comp-c1-docs-learn.svg'));
  }

  const learnPath = path.join(rootDir, 'bench', 'results', 'learn-v1.json');
  if (fs.existsSync(learnPath)) {
    const learn = JSON.parse(fs.readFileSync(learnPath, 'utf8'));
    errors.push(...validateLearnLedger(learn, rootDir));
  }

  const learnSvgPath = path.join(rootDir, 'bench', 'results', 'charts', 'bm-learn-l1.svg');
  if (fs.existsSync(learnSvgPath)) {
    const svg = fs.readFileSync(learnSvgPath, 'utf8');
    if (!svg.startsWith('<svg ') || !svg.trim().endsWith('</svg>')) {
      fail('bm-learn-l1.svg: invalid SVG document');
    }
    errors.push(...checkTextHygiene(svg, 'bm-learn-l1.svg'));
  }

  const asrPath = path.join(rootDir, 'bench', 'results', 'models', 'model-asr-v1.json');
  if (fs.existsSync(asrPath)) {
    const asr = JSON.parse(fs.readFileSync(asrPath, 'utf8'));
    if (asr.schema !== 'belliedmonkey.bm-bench-model-asr.v1') fail('model-asr-v1: invalid schema');
    if (asr.freeCreditSpendUsd !== 0) fail('model-asr-v1: freeCreditSpendUsd must be 0');
    if (asr.compositeScore !== null) fail('model-asr-v1: compositeScore must be null');
    if (typeof asr.semanticHumanReview !== 'number' || asr.semanticHumanReview < 0) fail('model-asr-v1: semanticHumanReview invalid');
    if (typeof asr.costUsd !== 'number' || asr.costUsd < 0 || asr.costUsd > (asr.budgetCapUsd || 0.30)) {
      fail(`model-asr-v1: costUsd (${asr.costUsd}) exceeds budgetCapUsd (${asr.budgetCapUsd})`);
    }
    if (!Array.isArray(asr.engines) || asr.engines.length === 0) fail('model-asr-v1: engines must be non-empty');
    if (!asr.corpus || !asr.corpus.snrVerification || asr.corpus.snrVerification.maxAbsSnrErrorDb > 0.25) {
      fail('model-asr-v1: SNR verification missing or exceeds 0.25 dB tolerance');
    }
    if (!asr.vadEvaluation || !asr.lidEvaluation) fail('model-asr-v1: vadEvaluation and lidEvaluation required');
    if (!Array.isArray(asr.limitations) || asr.limitations.length === 0) fail('model-asr-v1: limitations must be non-empty');
    errors.push(...checkTextHygiene(JSON.stringify(asr), 'model-asr-v1'));
  }

  const r1Path = path.join(rootDir, 'bench', 'results', 'realtime-listen-v1.json');
  if (fs.existsSync(r1Path)) {
    const r1 = JSON.parse(fs.readFileSync(r1Path, 'utf8'));
    errors.push(...validateRealtimeListenLedger(r1, rootDir));
  }

  const r1SvgPath = path.join(rootDir, 'bench', 'results', 'charts', 'bm-realtime-r1-listen.svg');
  if (fs.existsSync(r1SvgPath)) {
    const svg = fs.readFileSync(r1SvgPath, 'utf8');
    if (!svg.startsWith('<svg ') || !svg.trim().endsWith('</svg>')) {
      fail('bm-realtime-r1-listen.svg: invalid SVG document');
    }
    errors.push(...checkTextHygiene(svg, 'bm-realtime-r1-listen.svg'));
  }

  const webV2Path = path.join(rootDir, 'bench', 'results', 'web-v2.json');
  if (fs.existsSync(webV2Path)) {
    const w2 = JSON.parse(fs.readFileSync(webV2Path, 'utf8'));
    errors.push(...validateWebV2Ledger(w2, rootDir));
  }

  const uxTier2Path = path.join(rootDir, 'bench', 'results', 'ux-tier2-v1.json');
  if (fs.existsSync(uxTier2Path)) {
    const ux2 = JSON.parse(fs.readFileSync(uxTier2Path, 'utf8'));
    errors.push(...validateUxTier2Ledger(ux2, rootDir));
  }

  const w2Ux2SvgPath = path.join(rootDir, 'bench', 'results', 'charts', 'bm-web-w2-ux2.svg');
  if (fs.existsSync(w2Ux2SvgPath)) {
    const svg = fs.readFileSync(w2Ux2SvgPath, 'utf8');
    if (!svg.startsWith('<svg ') || !svg.trim().endsWith('</svg>')) {
      fail('bm-web-w2-ux2.svg: invalid SVG document');
    }
    errors.push(...checkTextHygiene(svg, 'bm-web-w2-ux2.svg'));
  }

  const ocrQuickPath = path.join(rootDir, 'bench', 'results', 'ocr-quick-v1.json');
  if (fs.existsSync(ocrQuickPath)) {
    const oq = JSON.parse(fs.readFileSync(ocrQuickPath, 'utf8'));
    errors.push(...validateOcrQuickLedger(oq, rootDir));
  }

  const docsV2Path = path.join(rootDir, 'bench', 'results', 'docs-v2.json');
  if (fs.existsSync(docsV2Path)) {
    const d2 = JSON.parse(fs.readFileSync(docsV2Path, 'utf8'));
    errors.push(...validateDocsV2Ledger(d2, rootDir));
  }

  const d2SvgPath = path.join(rootDir, 'bench', 'results', 'charts', 'bm-docs-d2-ocr-quick.svg');
  if (fs.existsSync(d2SvgPath)) {
    const svg = fs.readFileSync(d2SvgPath, 'utf8');
    if (!svg.startsWith('<svg ') || !svg.trim().endsWith('</svg>')) {
      fail('bm-docs-d2-ocr-quick.svg: invalid SVG document');
    }
    errors.push(...checkTextHygiene(svg, 'bm-docs-d2-ocr-quick.svg'));
  }

  const m5Path = path.join(rootDir, 'bench', 'results', 'models', 'model-simul-v1.json');
  if (fs.existsSync(m5Path)) {
    const m5 = JSON.parse(fs.readFileSync(m5Path, 'utf8'));
    errors.push(...validateModelSimulLedger(m5, rootDir));
  }

  const m5SvgPath = path.join(rootDir, 'bench', 'results', 'charts', 'bm-model-m5-simul.svg');
  if (fs.existsSync(m5SvgPath)) {
    const svg = fs.readFileSync(m5SvgPath, 'utf8');
    if (!svg.startsWith('<svg ') || !svg.trim().endsWith('</svg>')) {
      fail('bm-model-m5-simul.svg: invalid SVG document');
    }
    errors.push(...checkTextHygiene(svg, 'bm-model-m5-simul.svg'));
  }

  const hmSvgPath = path.join(rootDir, 'bench', 'results', 'charts', 'bm-bench-degradation-heatmap.svg');
  if (fs.existsSync(hmSvgPath)) {
    const svg = fs.readFileSync(hmSvgPath, 'utf8');
    if (!svg.startsWith('<svg ') || !svg.trim().endsWith('</svg>')) {
      fail('bm-bench-degradation-heatmap.svg: invalid SVG document');
    }
    errors.push(...checkTextHygiene(svg, 'bm-bench-degradation-heatmap.svg'));
  }

  return errors;
}

function validateCompetitiveVendorDossier(doc) {
  const errors = [];
  const fail = (msg) => errors.push(`competitive/vendor-reported-paid-v1: ${msg}`);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ['competitive/vendor-reported-paid-v1: must be JSON object'];
  if (doc.schema !== 'belliedmonkey.bm-bench-comp-vendor.v1') fail('invalid schema');
  if (doc.compositeScore !== null) fail('compositeScore must be null');
  if (doc.freeCreditSpendUsd !== 0) fail('freeCreditSpendUsd must be 0');
  if (doc.costUsd !== 0) fail('costUsd must be 0');
  if (doc.provenanceScope !== 'external-only') fail('provenanceScope must be external-only');

  if (!Array.isArray(doc.entries) || doc.entries.length === 0) {
    fail('entries must be non-empty');
  } else {
    for (const e of doc.entries) {
      if (!e.id || !e.vendor || !e.product) fail(`entry missing id/vendor/product: ${e && e.id}`);
      if (!VALID_BATTLEGROUNDS.has(e.battleground)) fail(`entry ${e.id}: invalid battleground "${e.battleground}"`);
      if (!VALID_EXTERNAL_PROVENANCE.has(e.provenance)) {
        fail(`entry ${e.id}: provenance must be vendor-reported or third-party (got "${e.provenance}") — never blend self-measured`);
      }
      if (typeof e.chinaAvailable !== 'boolean') fail(`entry ${e.id}: chinaAvailable must be boolean`);
      if (!VALID_REGION_SCOPE.has(e.regionScope)) fail(`entry ${e.id}: invalid regionScope "${e.regionScope}"`);
      if (!e.sourceUrl || !/^https:\/\//.test(e.sourceUrl)) fail(`entry ${e.id}: missing https sourceUrl`);
      if (!Array.isArray(e.methodologyCaveats) || e.methodologyCaveats.length === 0) {
        fail(`entry ${e.id}: methodologyCaveats must be non-empty`);
      }
    }
  }

  if (!Array.isArray(doc.competitorStrengths) || doc.competitorStrengths.length === 0) {
    fail('competitorStrengths must be non-empty (mandatory honesty disclosure)');
  } else {
    for (const s of doc.competitorStrengths) {
      if (!VALID_BATTLEGROUNDS.has(s.battleground)) fail(`competitorStrengths invalid battleground "${s.battleground}"`);
      if (!s.competitor || !s.area || !s.detail) fail(`competitorStrengths entry incomplete (${s.competitor})`);
      if (typeof s.chinaAvailable !== 'boolean') fail(`competitorStrengths (${s.competitor}): chinaAvailable must be boolean`);
      if (!VALID_REGION_SCOPE.has(s.regionScope)) fail(`competitorStrengths (${s.competitor}): invalid regionScope "${s.regionScope}"`);
    }
  }

  errors.push(...checkTextHygiene(JSON.stringify(doc), 'competitive/vendor-reported-paid-v1'));
  return errors;
}

function validateCompetitiveWebLedger(doc, rootDir = ROOT) {
  const errors = [];
  const fail = (msg) => errors.push(`competitive/web-v1: ${msg}`);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ['competitive/web-v1: must be JSON object'];
  if (doc.schema !== 'belliedmonkey.bm-bench-comp-web.v1') fail('invalid schema');
  if (doc.battleground !== 'C1.1') fail('battleground must be C1.1');
  if (doc.compositeScore !== null) fail('compositeScore must be null');
  if (doc.freeCreditSpendUsd !== 0) fail('freeCreditSpendUsd must be 0');
  if (doc.costUsd !== 0) fail('costUsd must be 0');

  if (!doc.selfMeasured || doc.selfMeasured.provenance !== 'self-measured') {
    fail('selfMeasured.provenance must be self-measured');
  } else if (!doc.selfMeasured.belliedMonkey || !Array.isArray(doc.selfMeasured.belliedMonkey.scenarios)
    || doc.selfMeasured.belliedMonkey.scenarios.length !== 12) {
    fail('selfMeasured.belliedMonkey.scenarios must have 12 entries');
  }

  if (!Array.isArray(doc.freeTierCapabilityMatrix) || doc.freeTierCapabilityMatrix.length === 0) {
    fail('freeTierCapabilityMatrix must be non-empty');
  } else {
    for (const row of doc.freeTierCapabilityMatrix) {
      if (!row.id || !row.name) fail(`freeTierCapabilityMatrix row missing id/name`);
      if (typeof row.chinaAvailable !== 'boolean') fail(`freeTierCapabilityMatrix ${row.id}: chinaAvailable must be boolean`);
      if (!VALID_REGION_SCOPE.has(row.regionScope)) fail(`freeTierCapabilityMatrix ${row.id}: invalid regionScope "${row.regionScope}"`);
      if (!VALID_SPEC_PROVENANCE.has(row.provenance)) fail(`freeTierCapabilityMatrix ${row.id}: invalid provenance "${row.provenance}"`);
      if (row.liveRunStatus !== 'measured' && row.provenance === 'self-measured') {
        fail(`freeTierCapabilityMatrix ${row.id}: non-measured competitor must not claim provenance="self-measured"`);
      }
      if (!row.officialSpecUrl || !/^https:\/\//.test(row.officialSpecUrl)) {
        fail(`freeTierCapabilityMatrix ${row.id}: missing https officialSpecUrl`);
      }
    }
  }

  if (!doc.vendorReportedPaidTiers || doc.vendorReportedPaidTiers.provenanceScope !== 'external-only'
    || !Array.isArray(doc.vendorReportedPaidTiers.entries) || doc.vendorReportedPaidTiers.entries.length === 0) {
    fail('vendorReportedPaidTiers must be external-only with non-empty entries');
  } else {
    if (doc.vendorReportedPaidTiers.ledgerRef && !fs.existsSync(path.join(rootDir, doc.vendorReportedPaidTiers.ledgerRef))) {
      fail(`missing vendorReportedPaidTiers.ledgerRef: ${doc.vendorReportedPaidTiers.ledgerRef}`);
    }
    for (const e of doc.vendorReportedPaidTiers.entries) {
      if (!VALID_EXTERNAL_PROVENANCE.has(e.provenance)) {
        fail(`vendorReportedPaidTiers ${e.id}: provenance must be vendor-reported or third-party (got "${e.provenance}")`);
      }
      if (typeof e.chinaAvailable !== 'boolean') fail(`vendorReportedPaidTiers ${e.id}: chinaAvailable must be boolean`);
      if (!VALID_REGION_SCOPE.has(e.regionScope)) fail(`vendorReportedPaidTiers ${e.id}: invalid regionScope "${e.regionScope}"`);
      if (!e.sourceUrl || !/^https:\/\//.test(e.sourceUrl)) fail(`vendorReportedPaidTiers ${e.id}: missing https sourceUrl`);
    }
  }

  if (!Array.isArray(doc.competitorStrengths) || doc.competitorStrengths.length === 0) {
    fail('competitorStrengths must be non-empty (mandatory honesty disclosure)');
  } else {
    for (const s of doc.competitorStrengths) {
      if (!s.competitor || !s.area || !s.detail) fail('competitorStrengths entry missing competitor/area/detail');
      if (typeof s.chinaAvailable !== 'boolean') fail(`competitorStrengths (${s.competitor}): chinaAvailable must be boolean`);
      if (!VALID_REGION_SCOPE.has(s.regionScope)) fail(`competitorStrengths (${s.competitor}): invalid regionScope "${s.regionScope}"`);
    }
  }

  errors.push(...checkTextHygiene(JSON.stringify(doc), 'competitive/web-v1'));
  return errors;
}

const VALID_COMP_REALTIME_ROOM_STATUS = new Set(['pending-daytime-acoustic-capture', 'measured-imported']);

function validateCompetitiveRealtimeLedger(doc, rootDir = ROOT) {
  const errors = [];
  const fail = (msg) => errors.push(`competitive/realtime-v1: ${msg}`);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ['competitive/realtime-v1: must be JSON object'];
  if (doc.schema !== 'belliedmonkey.bm-bench-comp-realtime.v1') fail('invalid schema');
  if (!Array.isArray(doc.battlegrounds) || !doc.battlegrounds.includes('C1.2') || !doc.battlegrounds.includes('C1.3')) {
    fail('battlegrounds must include both C1.2 and C1.3');
  }
  if (doc.compositeScore !== null) fail('compositeScore must be null');
  if (doc.freeCreditSpendUsd !== 0) fail('freeCreditSpendUsd must be 0');
  if (doc.costUsd !== 0) fail('costUsd must be 0');
  if (typeof doc.semanticHumanReview !== 'number' || doc.semanticHumanReview < 0) {
    fail('semanticHumanReview must be >= 0');
  }

  if (!doc.selfMeasured || doc.selfMeasured.provenance !== 'self-measured') {
    fail('selfMeasured.provenance must be self-measured');
  } else {
    const bm = doc.selfMeasured.belliedMonkey;
    if (!bm || !Array.isArray(bm.scenarios) || bm.scenarios.length !== 16) {
      fail('selfMeasured.belliedMonkey.scenarios must have 16 entries (8 C1.2 + 8 C1.3)');
    } else {
      const c12 = bm.scenarios.filter((s) => s.battleground === 'C1.2');
      const c13 = bm.scenarios.filter((s) => s.battleground === 'C1.3');
      if (c12.length !== 8 || c13.length !== 8) {
        fail(`selfMeasured.belliedMonkey.scenarios must split 8 C1.2 / 8 C1.3 (got ${c12.length}/${c13.length})`);
      }
      for (const sc of bm.scenarios) {
        if (sc.provenance !== 'self-measured') {
          fail(`scenario ${sc.scenarioId}: provenance must be self-measured`);
        }
      }
    }
    const comp = doc.selfMeasured.competitors;
    if (!comp || !VALID_COMP_REALTIME_ROOM_STATUS.has(comp.status)) {
      fail('selfMeasured.competitors.status must be pending-daytime-acoustic-capture or measured-imported');
    } else if (comp.status === 'pending-daytime-acoustic-capture') {
      if (comp.importedCount !== 0 || !Array.isArray(comp.runs) || comp.runs.length !== 0) {
        fail('pending-daytime-acoustic-capture must have importedCount=0 and empty runs (zero fabricated competitor scores)');
      }
    } else if (!Array.isArray(comp.runs) || comp.runs.length === 0) {
      fail('measured-imported must include non-empty runs');
    }
  }

  const m = doc.freeTierCapabilityMatrix;
  if (!m || !Array.isArray(m.c12RealtimeListen) || m.c12RealtimeListen.length < 7
    || !Array.isArray(m.c13RealtimeSubtitles) || m.c13RealtimeSubtitles.length < 5) {
    fail('freeTierCapabilityMatrix must have >=7 C1.2 rows and >=5 C1.3 rows');
  } else {
    for (const [group, expectedBg, rows] of [
      ['c12RealtimeListen', 'C1.2', m.c12RealtimeListen],
      ['c13RealtimeSubtitles', 'C1.3', m.c13RealtimeSubtitles],
    ]) {
      for (const row of rows) {
        if (!row.id || !row.name) fail(`${group} row missing id/name`);
        if (row.battleground !== expectedBg) fail(`${group} ${row.id}: battleground must be ${expectedBg}`);
        if (typeof row.chinaAvailable !== 'boolean') fail(`${group} ${row.id}: chinaAvailable must be boolean`);
        if (!VALID_REGION_SCOPE.has(row.regionScope)) fail(`${group} ${row.id}: invalid regionScope "${row.regionScope}"`);
        if (!VALID_SPEC_PROVENANCE.has(row.provenance)) fail(`${group} ${row.id}: invalid provenance "${row.provenance}"`);
        if (row.liveRunStatus !== 'measured' && row.provenance === 'self-measured') {
          fail(`${group} ${row.id}: non-measured competitor must not claim provenance="self-measured"`);
        }
        if (row.liveRunStatus === 'pending-daytime-acoustic-capture' && row.selfMeasuredRoomMetrics != null) {
          fail(`${group} ${row.id}: pending competitor must not carry selfMeasuredRoomMetrics (zero fabricated scores)`);
        }
        if (!row.officialSpecUrl || !/^https:\/\//.test(row.officialSpecUrl)) {
          fail(`${group} ${row.id}: missing https officialSpecUrl`);
        }
      }
    }
  }

  if (!doc.vendorReportedPaidTiers || doc.vendorReportedPaidTiers.provenanceScope !== 'external-only'
    || !Array.isArray(doc.vendorReportedPaidTiers.entries) || doc.vendorReportedPaidTiers.entries.length === 0) {
    fail('vendorReportedPaidTiers must be external-only with non-empty entries');
  } else {
    if (doc.vendorReportedPaidTiers.ledgerRef && !fs.existsSync(path.join(rootDir, doc.vendorReportedPaidTiers.ledgerRef))) {
      fail(`missing vendorReportedPaidTiers.ledgerRef: ${doc.vendorReportedPaidTiers.ledgerRef}`);
    }
    for (const e of doc.vendorReportedPaidTiers.entries) {
      if (!VALID_EXTERNAL_PROVENANCE.has(e.provenance)) {
        fail(`vendorReportedPaidTiers ${e.id}: provenance must be vendor-reported or third-party (got "${e.provenance}")`);
      }
      if (typeof e.chinaAvailable !== 'boolean') fail(`vendorReportedPaidTiers ${e.id}: chinaAvailable must be boolean`);
      if (!VALID_REGION_SCOPE.has(e.regionScope)) fail(`vendorReportedPaidTiers ${e.id}: invalid regionScope "${e.regionScope}"`);
      if (!e.sourceUrl || !/^https:\/\//.test(e.sourceUrl)) fail(`vendorReportedPaidTiers ${e.id}: missing https sourceUrl`);
      if (!Array.isArray(e.methodologyCaveats) || e.methodologyCaveats.length === 0) {
        fail(`vendorReportedPaidTiers ${e.id}: methodologyCaveats must be non-empty`);
      }
    }
  }

  if (!Array.isArray(doc.competitorStrengths) || doc.competitorStrengths.length === 0) {
    fail('competitorStrengths must be non-empty (mandatory honesty disclosure)');
  } else {
    const hasC12 = doc.competitorStrengths.some((s) => s.battleground === 'C1.2');
    const hasC13 = doc.competitorStrengths.some((s) => s.battleground === 'C1.3');
    if (!hasC12 || !hasC13) {
      fail('competitorStrengths must cover BOTH C1.2 and C1.3');
    }
    for (const s of doc.competitorStrengths) {
      if (!s.competitor || !s.area || !s.detail) fail('competitorStrengths entry missing competitor/area/detail');
      if (typeof s.chinaAvailable !== 'boolean') fail(`competitorStrengths (${s.competitor}): chinaAvailable must be boolean`);
      if (!VALID_REGION_SCOPE.has(s.regionScope)) fail(`competitorStrengths (${s.competitor}): invalid regionScope "${s.regionScope}"`);
    }
  }

  if (!Array.isArray(doc.limitations) || doc.limitations.length === 0) {
    fail('limitations must be non-empty');
  }

  errors.push(...checkTextHygiene(JSON.stringify(doc), 'competitive/realtime-v1'));
  return errors;
}

const VALID_COMP_DOCS_LEARN_CAPTURE_STATUS = new Set(['pending-manual-browser-capture', 'measured-imported']);
const FORBIDDEN_SHA_FIELD_RE = /(?:sha256.*(?:key|token|secret)|(?:key|token|secret).*sha256)/i;

function findForbiddenShaFieldNames(node, prefix = '', hits = []) {
  if (!node || typeof node !== 'object') return hits;
  if (Array.isArray(node)) {
    node.forEach((v, i) => findForbiddenShaFieldNames(v, `${prefix}[${i}]`, hits));
    return hits;
  }
  for (const [k, v] of Object.entries(node)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (FORBIDDEN_SHA_FIELD_RE.test(k)) hits.push(full);
    findForbiddenShaFieldNames(v, full, hits);
  }
  return hits;
}

function validateCompDocsLearnLedger(doc, rootDir = ROOT) {
  const errors = [];
  const fail = (msg) => errors.push(`competitive/docs-learn-v1: ${msg}`);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ['competitive/docs-learn-v1: must be JSON object'];
  if (doc.schema !== 'belliedmonkey.bm-bench-comp-docs-learn.v1') fail('invalid schema');
  if (!Array.isArray(doc.battlegrounds) || !doc.battlegrounds.includes('C1.4') || !doc.battlegrounds.includes('C1.5')) {
    fail('battlegrounds must include both C1.4 and C1.5');
  }
  if (doc.compositeScore !== null) fail('compositeScore must be null');
  if (doc.qualityPass !== false) fail('qualityPass must be false');
  if (doc.freeCreditSpendUsd !== 0) fail('freeCreditSpendUsd must be 0');
  if (doc.costUsd !== 0) fail('costUsd must be 0');
  if (typeof doc.semanticHumanReview !== 'number' || doc.semanticHumanReview < 0) {
    fail('semanticHumanReview must be >= 0');
  }

  const badShaFields = findForbiddenShaFieldNames(doc);
  if (badShaFields.length) {
    fail(`forbidden SHA-256 field name(s) matching *Key*/*Token*/*Secret*: ${badShaFields.join(', ')}`);
  }

  if (!doc.selfMeasured || doc.selfMeasured.provenance !== 'self-measured') {
    fail('selfMeasured.provenance must be self-measured');
  } else {
    const bm = doc.selfMeasured.belliedMonkey;
    if (!bm || !Array.isArray(bm.scenarios) || bm.scenarios.length !== 16) {
      fail('selfMeasured.belliedMonkey.scenarios must have 16 entries (8 C1.4 + 8 C1.5)');
    } else {
      const c14 = bm.scenarios.filter((s) => s.battleground === 'C1.4');
      const c15 = bm.scenarios.filter((s) => s.battleground === 'C1.5');
      if (c14.length !== 8 || c15.length !== 8) {
        fail(`selfMeasured.belliedMonkey.scenarios must split 8 C1.4 / 8 C1.5 (got ${c14.length}/${c15.length})`);
      }
      for (const sc of bm.scenarios) {
        if (sc.provenance !== 'self-measured') {
          fail(`scenario ${sc.scenarioId}: provenance must be self-measured`);
        }
      }
    }
    const comp = doc.selfMeasured.competitors;
    if (!comp || !VALID_COMP_DOCS_LEARN_CAPTURE_STATUS.has(comp.status)) {
      fail('selfMeasured.competitors.status must be pending-manual-browser-capture or measured-imported');
    } else if (comp.status === 'pending-manual-browser-capture') {
      if (comp.importedCount !== 0 || !Array.isArray(comp.runs) || comp.runs.length !== 0) {
        fail('pending-manual-browser-capture must have importedCount=0 and empty runs (zero fabricated competitor scores)');
      }
    } else if (!Array.isArray(comp.runs) || comp.runs.length === 0) {
      fail('measured-imported must include non-empty runs');
    }
  }

  const m = doc.freeTierCapabilityMatrix;
  if (!m || !Array.isArray(m.c14DocumentsOcr) || m.c14DocumentsOcr.length < 5
    || !Array.isArray(m.c15LanguageLearning) || m.c15LanguageLearning.length < 5) {
    fail('freeTierCapabilityMatrix must have >=5 C1.4 rows and >=5 C1.5 rows');
  } else {
    for (const [group, expectedBg, rows] of [
      ['c14DocumentsOcr', 'C1.4', m.c14DocumentsOcr],
      ['c15LanguageLearning', 'C1.5', m.c15LanguageLearning],
    ]) {
      for (const row of rows) {
        if (!row.id || !row.name) fail(`${group} row missing id/name`);
        if (row.battleground !== expectedBg) fail(`${group} ${row.id}: battleground must be ${expectedBg}`);
        if (typeof row.chinaAvailable !== 'boolean') fail(`${group} ${row.id}: chinaAvailable must be boolean`);
        if (!VALID_REGION_SCOPE.has(row.regionScope)) fail(`${group} ${row.id}: invalid regionScope "${row.regionScope}"`);
        if (!VALID_SPEC_PROVENANCE.has(row.provenance)) fail(`${group} ${row.id}: invalid provenance "${row.provenance}"`);
        if (row.liveRunStatus !== 'measured' && row.provenance === 'self-measured') {
          fail(`${group} ${row.id}: non-measured competitor must not claim provenance="self-measured"`);
        }
        if (row.liveRunStatus === 'pending-manual-browser-capture' && row.selfMeasuredCaptureMetrics != null) {
          fail(`${group} ${row.id}: pending competitor must not carry selfMeasuredCaptureMetrics (zero fabricated scores)`);
        }
        if (!row.officialSpecUrl || !/^https:\/\//.test(row.officialSpecUrl)) {
          fail(`${group} ${row.id}: missing https officialSpecUrl`);
        }
      }
    }
  }

  if (!doc.vendorReportedPaidTiers || doc.vendorReportedPaidTiers.provenanceScope !== 'external-only'
    || !Array.isArray(doc.vendorReportedPaidTiers.entries) || doc.vendorReportedPaidTiers.entries.length === 0) {
    fail('vendorReportedPaidTiers must be external-only with non-empty entries');
  } else {
    if (doc.vendorReportedPaidTiers.ledgerRef && !fs.existsSync(path.join(rootDir, doc.vendorReportedPaidTiers.ledgerRef))) {
      fail(`missing vendorReportedPaidTiers.ledgerRef: ${doc.vendorReportedPaidTiers.ledgerRef}`);
    }
    for (const e of doc.vendorReportedPaidTiers.entries) {
      if (!VALID_EXTERNAL_PROVENANCE.has(e.provenance)) {
        fail(`vendorReportedPaidTiers ${e.id}: provenance must be vendor-reported or third-party (got "${e.provenance}")`);
      }
      if (typeof e.chinaAvailable !== 'boolean') fail(`vendorReportedPaidTiers ${e.id}: chinaAvailable must be boolean`);
      if (!VALID_REGION_SCOPE.has(e.regionScope)) fail(`vendorReportedPaidTiers ${e.id}: invalid regionScope "${e.regionScope}"`);
      if (!e.sourceUrl || !/^https:\/\//.test(e.sourceUrl)) fail(`vendorReportedPaidTiers ${e.id}: missing https sourceUrl`);
      if (!Array.isArray(e.methodologyCaveats) || e.methodologyCaveats.length === 0) {
        fail(`vendorReportedPaidTiers ${e.id}: methodologyCaveats must be non-empty`);
      }
    }
  }

  if (!Array.isArray(doc.competitorStrengths) || doc.competitorStrengths.length === 0) {
    fail('competitorStrengths must be non-empty (mandatory honesty disclosure)');
  } else {
    const hasC14 = doc.competitorStrengths.some((s) => s.battleground === 'C1.4');
    const hasC15 = doc.competitorStrengths.some((s) => s.battleground === 'C1.5');
    if (!hasC14 || !hasC15) {
      fail('competitorStrengths must cover BOTH C1.4 and C1.5');
    }
    for (const s of doc.competitorStrengths) {
      if (!s.competitor || !s.area || !s.detail || !s.actionableGapForBelliedMonkey) {
        fail('competitorStrengths entry missing competitor/area/detail/actionableGapForBelliedMonkey');
      }
      if (typeof s.chinaAvailable !== 'boolean') fail(`competitorStrengths (${s.competitor}): chinaAvailable must be boolean`);
      if (!VALID_REGION_SCOPE.has(s.regionScope)) fail(`competitorStrengths (${s.competitor}): invalid regionScope "${s.regionScope}"`);
    }
  }

  if (!Array.isArray(doc.belliedMonkeyGaps) || doc.belliedMonkeyGaps.length === 0) {
    fail('belliedMonkeyGaps must be non-empty (mandatory honest gap disclosure)');
  } else {
    const hasC14 = doc.belliedMonkeyGaps.some((g) => g.battleground === 'C1.4');
    const hasC15 = doc.belliedMonkeyGaps.some((g) => g.battleground === 'C1.5');
    if (!hasC14 || !hasC15) {
      fail('belliedMonkeyGaps must cover BOTH C1.4 and C1.5');
    }
    for (const g of doc.belliedMonkeyGaps) {
      if (!g.id || !g.area || !g.detail) fail('belliedMonkeyGaps entry missing id/area/detail');
      if (typeof g.chinaAvailable !== 'boolean') fail(`belliedMonkeyGaps (${g.id}): chinaAvailable must be boolean`);
      if (!VALID_REGION_SCOPE.has(g.regionScope)) fail(`belliedMonkeyGaps (${g.id}): invalid regionScope "${g.regionScope}"`);
    }
  }

  if (!Array.isArray(doc.limitations) || doc.limitations.length === 0) {
    fail('limitations must be non-empty');
  }

  errors.push(...checkTextHygiene(JSON.stringify(doc), 'competitive/docs-learn-v1'));
  return errors;
}

const LEARN_SUBMODULES = [
  'L1_1_alignCollect',
  'L1_2_aiNotes',
  'L1_3_exercisesGrading',
  'L1_4_schedulerSimulation',
  'L1_5_drivingPlayback',
  'L1_6_syncQuotaStress',
];

function validateLearnLedger(learn) {
  const errors = [];
  const fail = (msg) => errors.push(`learn-v1: ${msg}`);
  if (!learn || typeof learn !== 'object' || Array.isArray(learn)) {
    return ['learn-v1: must be a JSON object'];
  }
  if (learn.schema !== 'belliedmonkey.bm-bench-learn.v1') fail('invalid schema');
  if (learn.compositeScore !== null) fail('compositeScore must stay null');
  if (learn.freeCreditSpendUsd !== 0) fail('freeCreditSpendUsd must be 0');
  if (!learn.costLedgerUsd || learn.costLedgerUsd.freeCreditUsd !== 0) fail('costLedgerUsd.freeCreditUsd must be 0');
  if (typeof learn.costUsd !== 'number' || learn.costUsd < 0 || learn.costUsd > 0.20) {
    fail(`costUsd out of [0, 0.20] cap (${learn.costUsd})`);
  }
  if (!VALID_PROVENANCE.has(learn.provenance)) fail(`invalid provenance "${learn.provenance}"`);
  if (typeof learn.humanAuditCount !== 'number' || learn.humanAuditCount < 0) fail('humanAuditCount must be >= 0');

  const subs = learn.submodules;
  if (!subs || typeof subs !== 'object') {
    fail('submodules missing');
  } else {
    for (const key of LEARN_SUBMODULES) {
      const s = subs[key];
      if (!s || typeof s !== 'object') { fail(`missing submodule ${key}`); continue; }
      if (!VALID_PROVENANCE.has(s.provenance)) fail(`${key}: invalid provenance`);
      if (!VALID_TRACKS.has(s.datasetTrack)) fail(`${key}: invalid datasetTrack`);
      if (typeof s.humanAuditCount !== 'number' || s.humanAuditCount < 0) fail(`${key}: invalid humanAuditCount`);
      if (!Array.isArray(s.limitations) || s.limitations.length === 0) fail(`${key}: limitations must be non-empty`);
    }
    if (subs.L1_1_alignCollect && (!subs.L1_1_alignCollect.sinkInvariance || !subs.L1_1_alignCollect.sinkInvariance.byteIdenticalOnVsOff)) {
      fail('L1_1_alignCollect: BAN-30 sinkInvariance.byteIdenticalOnVsOff must be true');
    }
    if (subs.L1_4_schedulerSimulation) {
      if (subs.L1_4_schedulerSimulation.totalDailyNewCapViolations !== 0) fail('L1_4_schedulerSimulation: totalDailyNewCapViolations must be 0');
      if (!subs.L1_4_schedulerSimulation.utcBoundaryStability || !subs.L1_4_schedulerSimulation.utcBoundaryStability.rolloverDeterministic) {
        fail('L1_4_schedulerSimulation: utcBoundaryStability.rolloverDeterministic must be true');
      }
    }
    if (subs.L1_5_drivingPlayback && subs.L1_5_drivingPlayback.decks) {
      for (const dk of ['cards20', 'cards50']) {
        const d = subs.L1_5_drivingPlayback.decks[dk];
        if (!d || d.silentStalls !== 0 || d.writeNothingViolations !== 0) {
          fail(`L1_5_drivingPlayback.${dk}: silentStalls and writeNothingViolations must be 0`);
        }
      }
    }
    if (subs.L1_6_syncQuotaStress) {
      const s6 = subs.L1_6_syncQuotaStress;
      if (!s6.concurrentTwoDevice || !s6.concurrentTwoDevice.convergedExact || s6.concurrentTwoDevice.silentDataLoss !== 0) {
        fail('L1_6_syncQuotaStress: concurrentTwoDevice must converge with 0 silentDataLoss');
      }
      if (!s6.watermarkLoopFreedom || !s6.watermarkLoopFreedom.deviceAIdleAllZero || !s6.watermarkLoopFreedom.deviceBIdleAllZero) {
        fail('L1_6_syncQuotaStress: BAN-34 idle syncs must be 0/0 on both devices');
      }
      if (!s6.quota50MbStress || s6.quota50MbStress.localSilentDataDrops !== 0 || !s6.quota50MbStress.pushedWatermarkHeld) {
        fail('L1_6_syncQuotaStress: 50MB quota must have 0 localSilentDataDrops and hold pushed watermark');
      }
    }
  }

  errors.push(...checkTextHygiene(JSON.stringify(learn), 'learn-v1'));
  return errors;
}

function validateRealtimeListenLedger(r1, rootDir = ROOT) {
  const errors = [];
  const fail = (msg) => errors.push(`realtime-listen-v1: ${msg}`);
  if (!r1 || typeof r1 !== 'object' || Array.isArray(r1)) {
    return ['realtime-listen-v1: must be a JSON object'];
  }
  if (r1.schema !== 'belliedmonkey.bm-bench-realtime-listen.v1') fail('invalid schema');
  if (r1.compositeScore !== null) fail('compositeScore must stay null');
  if (r1.freeCreditSpendUsd !== 0) fail('freeCreditSpendUsd must be 0');
  if (!r1.costLedgerUsd || r1.costLedgerUsd.freeCreditUsd !== 0) fail('costLedgerUsd.freeCreditUsd must be 0');
  const cap = typeof r1.budgetCapUsd === 'number' && r1.budgetCapUsd > 0 ? r1.budgetCapUsd : 0.30;
  if (typeof r1.costUsd !== 'number' || r1.costUsd < 0 || r1.costUsd > cap) {
    fail(`costUsd (${r1.costUsd}) out of [0, ${cap}] cap`);
  }
  if (!VALID_PROVENANCE.has(r1.provenance)) fail(`invalid provenance "${r1.provenance}"`);
  if (typeof r1.semanticHumanReview !== 'number' || r1.semanticHumanReview < 0) fail('semanticHumanReview must be >= 0');
  if (!Array.isArray(r1.limitations) || r1.limitations.length === 0) fail('limitations must be non-empty');

  if (!r1.scenarioD_echoGate || r1.scenarioD_echoGate.status !== 'pass' || r1.scenarioD_echoGate.echoLeakedTotal !== 0) {
    fail('scenarioD_echoGate must pass with 0 echoLeakedTotal');
  }
  if (!r1.scenarioE_endurance || !r1.scenarioE_endurance.resources || r1.scenarioE_endurance.resources.leakedActiveTimersAfterEnd !== 0) {
    fail('scenarioE_endurance must finish with 0 leakedActiveTimersAfterEnd');
  }
  if (!r1.stageAttribution || typeof r1.stageAttribution !== 'object' || Object.keys(r1.stageAttribution).length < 2) {
    fail('stageAttribution must include at least 2 live BYOK MT routes');
  }
  if (!r1.latencyWaterfall || !r1.latencyWaterfall.byRoute || !r1.latencyWaterfall.ttsTtfaOnDeviceAvSpeechMs) {
    fail('latencyWaterfall missing required route/TTS latency blocks');
  }
  if (!r1.physicalDeviceBaseline || r1.physicalDeviceBaseline.provenance !== 'self-measured' || !r1.physicalDeviceBaseline.evidenceDoc) {
    fail('physicalDeviceBaseline missing or invalid provenance');
  } else if (!fs.existsSync(path.join(rootDir, r1.physicalDeviceBaseline.evidenceDoc))) {
    fail(`physicalDeviceBaseline missing evidenceDoc: ${r1.physicalDeviceBaseline.evidenceDoc}`);
  }
  if (r1.dualJudgeAudit && r1.dualJudgeAudit.blindHumanReviewSheet) {
    const sheet = r1.dualJudgeAudit.blindHumanReviewSheet;
    if (typeof sheet.itemCount !== 'number' || sheet.itemCount < 30) fail('blindHumanReviewSheet.itemCount must be >= 30');
    if (!sheet.sealedMappingSha256) fail('blindHumanReviewSheet.sealedMappingSha256 required');
    if (sheet.path && !fs.existsSync(path.join(rootDir, sheet.path))) {
      fail(`blindHumanReviewSheet missing file: ${sheet.path}`);
    }
  } else {
    fail('dualJudgeAudit.blindHumanReviewSheet missing');
  }

  errors.push(...checkTextHygiene(JSON.stringify(r1), 'realtime-listen-v1'));
  return errors;
}

function validateNonFleursV2Ledger(nf2) {
  const errors = [];
  const fail = (msg) => errors.push(`model-mt-nonfleurs-v2: ${msg}`);
  if (!nf2 || typeof nf2 !== 'object' || Array.isArray(nf2)) return ['model-mt-nonfleurs-v2: must be JSON object'];
  if (nf2.schema !== 'belliedmonkey.bm-bench-model-mt-nonfleurs.v2') fail('invalid schema');
  if (nf2.compositeScore !== null) fail('compositeScore must stay null');
  if (nf2.freeCreditSpendUsd !== 0) fail('freeCreditSpendUsd must be 0');
  if (nf2.asrSource !== 'apple-speech-analyzer-ondevice') fail('asrSource must be apple-speech-analyzer-ondevice');
  if (!nf2.audioOrigin || typeof nf2.audioOrigin !== 'string') fail('audioOrigin required');
  if (!nf2.dataset || nf2.dataset.fleursItemCount !== 0 || nf2.dataset.ascendItemCount !== 0) {
    fail('fleursItemCount and ascendItemCount must be 0');
  }
  if (!nf2.dataset || typeof nf2.dataset.itemCount !== 'number' || nf2.dataset.itemCount < 16) {
    fail('dataset.itemCount must be >= 16');
  }
  if (typeof nf2.semanticHumanReview !== 'number' || nf2.semanticHumanReview < 0) fail('semanticHumanReview invalid');
  if (!nf2.costLedgerUsd || nf2.costLedgerUsd.freeCreditUsd !== 0 || typeof nf2.costLedgerUsd.totalUsd !== 'number' || nf2.costLedgerUsd.totalUsd > 0.25) {
    fail('costLedgerUsd invalid or exceeds cap');
  }
  if (!Array.isArray(nf2.models) || nf2.models.length < 4) fail('models must have >= 4 entries');
  if (!Array.isArray(nf2.limitations) || nf2.limitations.length === 0) fail('limitations must be non-empty');
  errors.push(...checkTextHygiene(JSON.stringify(nf2), 'model-mt-nonfleurs-v2'));
  return errors;
}

function validateRealtimeSubtitlesLedger(r2) {
  const errors = [];
  const fail = (msg) => errors.push(`realtime-subtitles-v1: ${msg}`);
  if (!r2 || typeof r2 !== 'object' || Array.isArray(r2)) return ['realtime-subtitles-v1: must be JSON object'];
  if (r2.schema !== 'belliedmonkey.bm-bench-realtime-subtitles.v1') fail('invalid schema');
  if (r2.compositeScore !== null) fail('compositeScore must stay null (strictly separate from R1)');
  if (r2.strictlySeparateFromR1 !== true) fail('strictlySeparateFromR1 must be true');
  if (r2.segRouteVerified !== 'legacy') fail('segRouteVerified must be legacy');
  if (r2.freeCreditSpendUsd !== 0) fail('freeCreditSpendUsd must be 0');
  if (typeof r2.semanticHumanReview !== 'number' || r2.semanticHumanReview < 0) fail('semanticHumanReview invalid');
  if (typeof r2.costUsd !== 'number' || r2.costUsd < 0 || r2.costUsd > (r2.budgetCapUsd || 0.25)) {
    fail(`costUsd (${r2.costUsd}) exceeds budgetCapUsd (${r2.budgetCapUsd})`);
  }
  if (typeof r2.combinedWave2Bel397CostUsd === 'number' && r2.combinedWave2Bel397CostUsd > 0.25) {
    fail(`combinedWave2Bel397CostUsd (${r2.combinedWave2Bel397CostUsd}) exceeds $0.25 cap`);
  }
  if (!r2.snrVerification || r2.snrVerification.maxAbsSnrErrorDb > 0.25) {
    fail('snrVerification missing or exceeds 0.25 dB tolerance');
  }
  if (!r2.byCondition || !r2.byCondition.clean || !r2.byCondition.snr15 || !r2.byCondition.snr8) {
    fail('byCondition must include clean, snr15, and snr8');
  }
  if (!r2.endurance15m || r2.endurance15m.audioDurationSec < 900 || r2.endurance15m.silentDroppedLines !== 0) {
    fail('endurance15m must cover >= 900s with 0 silentDroppedLines');
  }
  if (!r2.displayContract || !r2.displayContract.layoutCaptionModule || r2.displayContract.layoutCaptionModule.compliancePct !== 100) {
    fail('displayContract.layoutCaptionModule must be 100% compliant');
  }
  if (!r2.summary || r2.summary.totalSilentDroppedLines !== 0) {
    fail('summary.totalSilentDroppedLines must be 0 (UX-12)');
  }
  if (!Array.isArray(r2.clips) || r2.clips.length < 20) {
    fail('clips must contain >= 20 evaluated subtitle clips');
  }
  if (!Array.isArray(r2.limitations) || r2.limitations.length === 0) fail('limitations must be non-empty');
  errors.push(...checkTextHygiene(JSON.stringify(r2), 'realtime-subtitles-v1'));
  return errors;
}

const RAW_DEVICE_UDID_RE = /(?:[0-9A-Fa-f]{8}-[0-9A-Fa-f]{12,16}|[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}|\b[0-9A-Fa-f]{40}\b)/;

function validateWebV2Ledger(w2, rootDir = ROOT) {
  const errors = [];
  const fail = (msg) => errors.push(`web-v2: ${msg}`);
  if (!w2 || typeof w2 !== 'object' || Array.isArray(w2)) return ['web-v2: must be a JSON object'];
  if (w2.schema !== 'belliedmonkey.bm-bench-web.v2') fail('invalid schema');
  if (w2.compositeScore !== null) fail('compositeScore must stay null');
  if (w2.freeCreditSpendUsd !== 0) fail('freeCreditSpendUsd must be 0');
  if (!w2.costLedgerUsd || w2.costLedgerUsd.freeCreditUsd !== 0) fail('costLedgerUsd.freeCreditUsd must be 0');
  const cap = typeof w2.budgetCapUsd === 'number' && w2.budgetCapUsd > 0 ? w2.budgetCapUsd : 0.20;
  if (typeof w2.costUsd !== 'number' || w2.costUsd < 0 || w2.costUsd > cap) {
    fail(`costUsd (${w2.costUsd}) out of [0, ${cap}] cap`);
  }
  if (!VALID_PROVENANCE.has(w2.provenance)) fail(`invalid provenance "${w2.provenance}"`);
  if (typeof w2.semanticHumanReview !== 'number' || w2.semanticHumanReview < 0) fail('semanticHumanReview must be >= 0');
  if (w2.semanticHumanReview === 0 && w2.qualityPass !== false) fail('qualityPass must be false when semanticHumanReview=0');

  if (!w2.dataset || w2.dataset.webpageSliceCount !== 10 || w2.dataset.mediaStreamCount !== 5 || w2.dataset.track !== 'Track-P') {
    fail('dataset must be Track-P with 10 webpage slices and 5 media streams');
  } else if (w2.dataset.path && !fs.existsSync(path.join(rootDir, w2.dataset.path))) {
    fail(`dataset.path missing: ${w2.dataset.path}`);
  }

  if (!w2.chromeDom || (w2.chromeDom.status === 'measured' && w2.chromeDom.slicesRun !== 10)) {
    fail('chromeDom measured run must cover all 10 webpage slices');
  }

  if (!w2.ux1314 || typeof w2.ux1314.foreignFalseSkipRatePct !== 'number' || typeof w2.ux1314.nativeLeakRatePct !== 'number'
    || !w2.ux1314.safariParity || w2.ux1314.safariParity.passed !== true) {
    fail('ux1314 missing required classification rates or Safari parity check');
  }

  if (!w2.mediaSuite || w2.mediaSuite.streamCount !== 5 || w2.mediaSuite.totalSilentDrops !== 0
    || w2.mediaSuite.lineBudgetCompliancePct !== 100) {
    fail('mediaSuite must cover 5 streams with 0 silent drops (UX-12) and 100% single-line budget compliance');
  }

  if (!w2.liveByok || typeof w2.liveByok !== 'object') {
    fail('liveByok block missing');
  } else if (w2.liveByok.status === 'measured') {
    if (!Array.isArray(w2.liveByok.models) || w2.liveByok.models.length === 0) {
      fail('liveByok measured run must include at least 1 model');
    } else {
      for (const m of w2.liveByok.models) {
        if (m.status !== 'measured') continue;
        if (!m.terminologyConsistency || !m.pronounConsistency || !m.codeUrlMathProtection) {
          fail(`liveByok model ${m.id} missing consistency/protection metrics`);
        }
      }
    }
  }

  if (!Array.isArray(w2.limitations) || w2.limitations.length === 0) fail('limitations must be non-empty');
  const raw = JSON.stringify(w2);
  if (RAW_DEVICE_UDID_RE.test(raw)) fail('BAN-21 violation: raw device UDID detected in web-v2');
  errors.push(...checkTextHygiene(raw, 'web-v2'));
  return errors;
}

function validateUxTier2Ledger(ux2, rootDir = ROOT) {
  const errors = [];
  const fail = (msg) => errors.push(`ux-tier2-v1: ${msg}`);
  if (!ux2 || typeof ux2 !== 'object' || Array.isArray(ux2)) return ['ux-tier2-v1: must be a JSON object'];
  if (ux2.schema !== 'belliedmonkey.bm-bench-ux-tier2.v1') fail('invalid schema');
  if (ux2.compositeScore !== null) fail('compositeScore must stay null');
  if (ux2.freeCreditSpendUsd !== 0) fail('freeCreditSpendUsd must be 0');
  if (ux2.costUsd !== 0) fail('costUsd must be 0');
  if (ux2.silentExecution !== true) fail('silentExecution must be true');
  if (!VALID_PROVENANCE.has(ux2.provenance)) fail(`invalid provenance "${ux2.provenance}"`);
  if (typeof ux2.semanticHumanReview !== 'number' || ux2.semanticHumanReview < 0) fail('semanticHumanReview must be >= 0');
  if (ux2.semanticHumanReview === 0 && ux2.qualityPass !== false) fail('qualityPass must be false when semanticHumanReview=0');

  const bm = ux2.bel339Matrix;
  if (!bm || bm.totalCells !== 16 || bm.measuredCells !== 12 || bm.pendingCells !== 4
    || !Array.isArray(bm.cells) || bm.cells.length !== 16) {
    fail('bel339Matrix must preserve 16 cells (12 measured + 4 pending)');
  } else {
    if (bm.sourceDoc && !fs.existsSync(path.join(rootDir, bm.sourceDoc))) {
      fail(`bel339Matrix.sourceDoc missing: ${bm.sourceDoc}`);
    }
    const pendingCells = bm.cells.filter((c) => c.status === 'pending-non-destructive-daytime-install');
    if (pendingCells.length !== 4) fail(`expected 4 pending-non-destructive-daytime-install cells, got ${pendingCells.length}`);
    for (const c of pendingCells) {
      if (c.metrics !== null || c.provenance === 'self-measured') {
        fail(`cell ${c.id}: pending Tier 2 cell must have metrics=null and provenance!="self-measured" (zero fabrication)`);
      }
    }
  }

  const usb = ux2.usbDeviceTopology;
  if (!usb || usb.rawUdidIncluded !== false || !Array.isArray(usb.physicalDevices)) {
    fail('usbDeviceTopology missing or rawUdidIncluded !== false');
  } else {
    for (const d of usb.physicalDevices) {
      if (d.udid !== '<REDACTED>') fail(`physical device ${d.model} udid must be "<REDACTED>"`);
    }
  }

  const res = ux2.macOnDeviceResources;
  if (!res || !Array.isArray(res.stages) || res.stages.length < 6) {
    fail('macOnDeviceResources.stages must have >= 6 entries');
  } else {
    for (const st of res.stages) {
      if (st.status === 'not-installed-locally') {
        if (st.peakRssMb !== null || st.coldStartTtiMs !== null || st.provenance === 'self-measured') {
          fail(`stage ${st.id}: not-installed-locally must not carry fabricated RSS/TTI or provenance="self-measured"`);
        }
      }
    }
  }

  const end = ux2.endurance30Min;
  if (!end || end.simulatedDurationSec < 1800 || end.totalLeakedTimers !== 0 || end.totalSilentDropsOrStalls !== 0
    || !end.listenModel || end.listenModel.status !== 'pass'
    || !end.learnPlayer || end.learnPlayer.status !== 'pass') {
    fail('endurance30Min must run >= 1800s with both listenModel & learnPlayer passing, 0 leaked timers, and 0 drops/stalls');
  }

  const bat = ux2.physicalBatteryThermal;
  if (!bat || !bat.status) {
    fail('physicalBatteryThermal missing');
  } else if (bat.status === 'pending-daytime-battery-run'
    && (bat.batteryDrainPctPerHr !== null || bat.thermalStatePeak !== null)) {
    fail('physicalBatteryThermal pending-daytime-battery-run must keep null metrics (zero fabrication)');
  }

  if (!Array.isArray(ux2.limitations) || ux2.limitations.length === 0) fail('limitations must be non-empty');
  const raw = JSON.stringify(ux2);
  if (RAW_DEVICE_UDID_RE.test(raw)) fail('BAN-21 violation: raw device UDID detected in ux-tier2-v1');
  errors.push(...checkTextHygiene(raw, 'ux-tier2-v1'));
  return errors;
}

function validateOcrQuickLedger(doc, rootDir = ROOT) {
  const errors = [];
  const fail = (msg) => errors.push(`ocr-quick-v1: ${msg}`);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ['ocr-quick-v1: must be JSON object'];
  if (doc.schema !== 'belliedmonkey.bm-bench-ocr-quick.v1') fail('invalid schema');
  if (doc.compositeScore !== null) fail('compositeScore must stay null');
  if (doc.freeCreditSpendUsd !== 0) fail('freeCreditSpendUsd must be 0');
  if (!VALID_PROVENANCE.has(doc.provenance)) fail(`invalid provenance "${doc.provenance}"`);
  if (typeof doc.semanticHumanReview !== 'number' || doc.semanticHumanReview < 0) fail('semanticHumanReview invalid');
  if (doc.semanticHumanReview === 0 && doc.qualityPass !== false) fail('qualityPass must be false when semanticHumanReview=0');
  if (doc.silentZeroAudio !== true) fail('silentZeroAudio must be true');

  const cap = typeof doc.budgetCapUsd === 'number' && doc.budgetCapUsd > 0 ? doc.budgetCapUsd : 0.25;
  if (!doc.costLedgerUsd || doc.costLedgerUsd.freeCreditUsd !== 0
    || typeof doc.costLedgerUsd.totalUsd !== 'number'
    || doc.costLedgerUsd.totalUsd < 0
    || doc.costLedgerUsd.totalUsd > cap) {
    fail(`costLedgerUsd invalid or exceeds $${cap} cap`);
  }

  if (!doc.dataset || doc.dataset.ocrImageCount !== 20 || !doc.dataset.itemsSha256) {
    fail('dataset must specify ocrImageCount=20 and itemsSha256');
  }

  const d2a = doc.d2aOcr;
  if (!d2a || d2a.imageCount !== 20) {
    fail('d2aOcr missing or imageCount != 20');
  } else {
    if (!Array.isArray(d2a.onDevice) || d2a.onDevice.length < 2) fail('d2aOcr.onDevice must include >= 2 Apple Vision modes');
    if (!Array.isArray(d2a.chinaReachable) || d2a.chinaReachable.length < 1) fail('d2aOcr.chinaReachable must be non-empty');
    if (!Array.isArray(d2a.globalReachable) || d2a.globalReachable.length < 2) fail('d2aOcr.globalReachable must include >= 2 models');
    for (const e of d2a.onDevice || []) {
      if (e.usdPerPage !== 0 || e.totalCostUsd !== 0) fail(`onDevice ${e.id}: cost must be $0`);
      if (e.imagesTotal !== 20) fail(`onDevice ${e.id}: expected 20 images`);
    }
    for (const e of d2a.chinaReachable || []) {
      if (e.chinaAvailable !== true || e.regionGroup !== 'china') fail(`chinaReachable ${e.id}: must have chinaAvailable=true and regionGroup=china`);
      if (e.imagesTotal !== 20) fail(`chinaReachable ${e.id}: expected 20 images`);
    }
    for (const e of d2a.globalReachable || []) {
      if (e.chinaAvailable !== false || e.regionGroup !== 'global') fail(`globalReachable ${e.id}: must have chinaAvailable=false and regionGroup=global`);
      if (e.imagesTotal !== 20) fail(`globalReachable ${e.id}: expected 20 images`);
    }
  }

  const q1 = doc.q1Quick;
  if (!q1 || !q1.quickModel || !q1.pasteboardZeroPollution || !q1.translateExt) {
    fail('q1Quick missing quickModel, pasteboardZeroPollution, or translateExt');
  } else {
    const pb = q1.pasteboardZeroPollution;
    if (pb.generalPasteboardUntouched !== true) fail('q1Quick.pasteboardZeroPollution.generalPasteboardUntouched must be true');
    if (!pb.pasteboardName || /general/i.test(pb.pasteboardName)) fail('q1Quick.pasteboardZeroPollution must use isolated named pasteboard');
    if (pb.coreByteExactRatePct !== 100) fail('q1Quick.pasteboardZeroPollution.coreByteExactRatePct must be 100');
    if (!q1.quickModel.saveToReviewCapture || q1.quickModel.saveToReviewCapture.completenessPct !== 100) {
      fail('q1Quick.quickModel.saveToReviewCapture.completenessPct must be 100');
    }
    if (!q1.quickModel.errorAndGuardChecks || q1.quickModel.errorAndGuardChecks.allPass !== true) {
      fail('q1Quick.quickModel.errorAndGuardChecks.allPass must be true');
    }
    if (!q1.translateExt.handoffCoreChunkingOffline16 || q1.translateExt.handoffCoreChunkingOffline16.zeroTruncationRatePct !== 100) {
      fail('q1Quick.translateExt.handoffCoreChunkingOffline16.zeroTruncationRatePct must be 100');
    }
  }

  if (doc.docsV2Ref && !fs.existsSync(path.join(rootDir, doc.docsV2Ref))) {
    fail(`missing docsV2Ref: ${doc.docsV2Ref}`);
  }
  if (!Array.isArray(doc.limitations) || doc.limitations.length === 0) fail('limitations must be non-empty');

  const raw = JSON.stringify(doc);
  if (/"[^"]*(?:Key|Token|Secret)Sha256"/i.test(raw)) {
    fail('forbidden SHA-256 field naming containing Key/Token/Secret');
  }
  errors.push(...checkTextHygiene(raw, 'ocr-quick-v1'));
  return errors;
}

function validateDocsV2Ledger(doc, rootDir = ROOT) {
  const errors = [];
  const fail = (msg) => errors.push(`docs-v2: ${msg}`);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ['docs-v2: must be JSON object'];
  if (doc.schema !== 'belliedmonkey.bm-bench-docs.v2') fail('invalid schema');
  if (doc.compositeScore !== null) fail('compositeScore must stay null');
  if (doc.freeCreditSpendUsd !== 0) fail('freeCreditSpendUsd must be 0');
  if (!VALID_PROVENANCE.has(doc.provenance)) fail(`invalid provenance "${doc.provenance}"`);
  if (typeof doc.semanticHumanReview !== 'number' || doc.semanticHumanReview < 0) fail('semanticHumanReview invalid');
  if (doc.semanticHumanReview === 0 && doc.qualityPass !== false) fail('qualityPass must be false when semanticHumanReview=0');
  if (doc.v1BaselineIntact !== true) fail('v1BaselineIntact must be true');
  const v1Rel = doc.v1BaselineRef || 'bench/results/docs-v1.json';
  if (!fs.existsSync(path.join(rootDir, v1Rel))) fail(`missing v1BaselineRef: ${v1Rel}`);

  if (!doc.d2bFixtures || !doc.d2bFixtures.zhBilingualTwoColDocx || !doc.d2bFixtures.cleanTaggedPdfControl) {
    fail('d2bFixtures missing required DOCX / clean tagged PDF fixtures');
  } else {
    if (doc.d2bFixtures.zhBilingualTwoColDocx.zeroDroppedParagraphs !== true) {
      fail('d2bFixtures.zhBilingualTwoColDocx.zeroDroppedParagraphs must be true');
    }
    if (doc.d2bFixtures.cleanTaggedPdfControl.zeroDroppedParagraphs !== true) {
      fail('d2bFixtures.cleanTaggedPdfControl.zeroDroppedParagraphs must be true');
    }
  }

  const ab = doc.terminologyAB;
  if (!ab || typeof ab.repeats !== 'number' || ab.repeats < 2 || !Array.isArray(ab.tracks) || ab.tracks.length < 2) {
    fail('terminologyAB must include >= 2 tracks with repeats >= 2');
  } else {
    for (const tr of ab.tracks) {
      if (!tr.defaultArm || !tr.domainPromptArm
        || typeof tr.defaultArm.meanPct !== 'number'
        || typeof tr.defaultArm.sePct !== 'number'
        || typeof tr.domainPromptArm.meanPct !== 'number'
        || typeof tr.domainPromptArm.sePct !== 'number'
        || typeof tr.consistencyLiftPp !== 'number') {
        fail(`terminologyAB track ${tr.id}: missing mean/SE/lift stats`);
      }
    }
  }

  if (!Array.isArray(doc.limitations) || doc.limitations.length === 0) fail('limitations must be non-empty');
  errors.push(...checkTextHygiene(JSON.stringify(doc), 'docs-v2'));
  return errors;
}

const VALID_M5_PROVENANCE = new Set(['self-measured', 'archival-self-measured', 'vendor-reported', 'unreachable']);

function validateModelSimulLedger(m5, rootDir = ROOT) {
  const errors = [];
  const fail = (msg) => errors.push(`model-simul-v1: ${msg}`);
  if (!m5 || typeof m5 !== 'object' || Array.isArray(m5)) return ['model-simul-v1: must be JSON object'];
  if (m5.schema !== 'belliedmonkey.bm-bench-model-simul.v1') fail('invalid schema');
  if (m5.subTablesStrictlySeparated !== true) fail('subTablesStrictlySeparated must be true (never blend M5a & M5b)');
  if (m5.compositeScore !== null) fail('compositeScore must stay null');
  if (m5.freeCreditSpendUsd !== 0) fail('freeCreditSpendUsd must be 0');
  if (m5.qualityPass !== false) fail('qualityPass must stay false while semanticHumanReview === 0');
  if (typeof m5.semanticHumanReview !== 'number' || m5.semanticHumanReview < 0) fail('semanticHumanReview invalid');
  const cap = typeof m5.budgetCapUsd === 'number' && m5.budgetCapUsd > 0 ? m5.budgetCapUsd : 0.35;
  if (typeof m5.costUsd !== 'number' || m5.costUsd < 0 || m5.costUsd > cap) {
    fail(`costUsd (${m5.costUsd}) out of [0, ${cap}] cap`);
  }
  if (!m5.costLedgerUsd || m5.costLedgerUsd.freeCreditUsd !== 0 || m5.costLedgerUsd.withinCap !== true) {
    fail('costLedgerUsd invalid or non-zero freeCreditUsd');
  }
  if (!m5.dataset || m5.dataset.itemCount !== 24 || !m5.dataset.itemsSha256) {
    fail('dataset must have itemCount=24 and itemsSha256');
  }

  const m5a = m5.m5a_dedicatedTextMt;
  if (!m5a || m5a.strictlySeparateFromM5b !== true || m5a.compositeScore !== null) {
    fail('m5a_dedicatedTextMt missing or violates separation/compositeScore=null');
  } else {
    if (!Array.isArray(m5a.liveModels) || m5a.liveModels.length < 5) {
      fail('m5a_dedicatedTextMt.liveModels must have >= 5 measured models');
    } else {
      for (const row of m5a.liveModels) {
        if (!row.id || !row.model) fail('M5a live row missing id/model');
        if (!VALID_M5_PROVENANCE.has(row.provenance)) fail(`M5a ${row.id}: invalid provenance "${row.provenance}"`);
        if (typeof row.chinaReachable !== 'boolean') fail(`M5a ${row.id}: chinaReachable must be boolean`);
        if (!row.zhTwGate || row.zhTwGate.itemCount !== 4) fail(`M5a ${row.id}: zhTwGate must cover 4 zh-TW items`);
      }
    }
    if (!Array.isArray(m5a.archivalOnDeviceControls) || m5a.archivalOnDeviceControls.length < 2) {
      fail('m5a_dedicatedTextMt.archivalOnDeviceControls must include Apple TranslationSession & Hy-MT2 1.8B');
    } else {
      for (const a of m5a.archivalOnDeviceControls) {
        if (a.provenance !== 'archival-self-measured') fail(`M5a archival ${a.id}: provenance must be archival-self-measured`);
        if (!a.evidenceDoc || !fs.existsSync(path.join(rootDir, a.evidenceDoc))) {
          fail(`M5a archival ${a.id}: missing evidenceDoc "${a.evidenceDoc}"`);
        }
      }
    }
  }

  const m5b = m5.m5b_realtimeSimulMtAndS2s;
  if (!m5b || m5b.strictlySeparateFromM5a !== true || m5b.compositeScore !== null) {
    fail('m5b_realtimeSimulMtAndS2s missing or violates separation/compositeScore=null');
  } else {
    if (!Array.isArray(m5b.entries) || m5b.entries.length < 5) {
      fail('m5b_realtimeSimulMtAndS2s.entries must have >= 5 entries');
    } else {
      for (const e of m5b.entries) {
        if (!e.id || !e.label) fail('M5b entry missing id/label');
        if (!VALID_M5_PROVENANCE.has(e.provenance)) fail(`M5b ${e.id}: invalid provenance "${e.provenance}"`);
        if (typeof e.chinaReachable !== 'boolean') fail(`M5b ${e.id}: chinaReachable must be boolean`);
        if (typeof e.audioLeavesDevice !== 'boolean') fail(`M5b ${e.id}: audioLeavesDevice must be boolean`);
        if (e.provenance === 'unreachable' && e.qualitySummary !== null) {
          fail(`M5b ${e.id}: unreachable system must not fabricate qualitySummary`);
        }
        if (e.evidenceDoc && !fs.existsSync(path.join(rootDir, e.evidenceDoc))) {
          fail(`M5b ${e.id}: missing evidenceDoc "${e.evidenceDoc}"`);
        }
      }
    }
  }

  if (!Array.isArray(m5.limitations) || m5.limitations.length === 0) fail('limitations must be non-empty');
  const raw = JSON.stringify(m5);
  if (/"[^"]*(?:Key|Token|Secret)Sha256"\s*:/i.test(raw)) {
    fail('forbidden *Key*/*Token*/*Secret* SHA-256 field name found');
  }
  errors.push(...checkTextHygiene(raw, 'model-simul-v1'));
  return errors;
}

const VALID_QUARANTINE_STATUS = new Set([
  'quarantined-overlap-caveat',
  'amended-glossary-pinned',
  'superseded-by-v2',
  'retired',
]);

function validateQuarantineRegistry(reg, rootDir = ROOT) {
  const errors = [];
  const fail = (msg) => errors.push(`quarantined-items: ${msg}`);
  if (!reg || typeof reg !== 'object' || Array.isArray(reg)) {
    return ['quarantined-items: must be a JSON object'];
  }
  if (reg.schema !== 'belliedmonkey.bm-bench-quarantine.v1') fail('invalid schema');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(reg.updatedOn || '')) fail('updatedOn must be YYYY-MM-DD');
  if (!Array.isArray(reg.entries) || reg.entries.length === 0) {
    fail('entries must be a non-empty array');
  } else {
    const seen = new Set();
    for (const e of reg.entries) {
      if (!e.id || seen.has(e.id)) fail(`missing or duplicate entry id: ${e.id}`);
      seen.add(e.id);
      if (!e.datasetId || !e.datasetVersion) fail(`${e.id}: missing datasetId/datasetVersion`);
      if (!VALID_QUARANTINE_STATUS.has(e.status)) fail(`${e.id}: invalid status "${e.status}"`);
      if (!Array.isArray(e.itemIds) || e.itemIds.length === 0) fail(`${e.id}: itemIds must be non-empty`);
      if (!e.reason || !e.mitigation) fail(`${e.id}: missing reason/mitigation`);
      if (!e.evidenceDoc || !fs.existsSync(path.join(rootDir, e.evidenceDoc))) {
        fail(`${e.id}: missing evidenceDoc "${e.evidenceDoc}"`);
      }
    }
  }
  errors.push(...checkTextHygiene(JSON.stringify(reg), 'quarantined-items'));
  return errors;
}

function validateEvalHardeningLedger(h, rootDir = ROOT) {
  const errors = [];
  const fail = (msg) => errors.push(`eval-hardening-v1: ${msg}`);
  if (!h || typeof h !== 'object' || Array.isArray(h)) {
    return ['eval-hardening-v1: must be a JSON object'];
  }
  if (h.schema !== 'belliedmonkey.bm-bench-eval-hardening.v1') fail('invalid schema');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(h.generatedOn || '')) fail('generatedOn must be YYYY-MM-DD');
  if (h.compositeScore !== null) fail('compositeScore must stay null');
  if (h.freeCreditSpendUsd !== 0) fail('freeCreditSpendUsd must be 0');
  if (h.apiSpendUsd !== 0) fail('apiSpendUsd must be 0 for offline replay');
  if (!h.m2b_nonFleursV2PassPow2Replay || !Array.isArray(h.m2b_nonFleursV2PassPow2Replay.models) || h.m2b_nonFleursV2PassPow2Replay.models.length < 4) {
    fail('m2b_nonFleursV2PassPow2Replay missing or incomplete');
  }
  if (!h.m2_9ModelPassPow3Replay || !Array.isArray(h.m2_9ModelPassPow3Replay.models) || h.m2_9ModelPassPow3Replay.models.length !== 9) {
    fail('m2_9ModelPassPow3Replay must cover all 9 M2 models');
  } else {
    for (const m of h.m2_9ModelPassPow3Replay.models) {
      if (typeof m.passPowKPct !== 'number' || typeof m.meanPassRatePct !== 'number') {
        fail(`M2 model ${m.id}: numeric passPowKPct and meanPassRatePct required`);
      }
      if (m.passPowKPct > m.meanPassRatePct + 0.1) {
        fail(`M2 model ${m.id}: passPowKPct (${m.passPowKPct}) cannot exceed meanPassRatePct (${m.meanPassRatePct})`);
      }
      if (!m.sixTupleCard) fail(`M2 model ${m.id}: missing sixTupleCard`);
    }
  }
  if (!h.judgeCalibrationBidirectional40 || !h.judgeCalibrationBidirectional40.evaluators || !h.judgeCalibrationBidirectional40.evaluators.dualBlindJudges) {
    fail('judgeCalibrationBidirectional40 missing dualBlindJudges');
  } else {
    const dual = h.judgeCalibrationBidirectional40.evaluators.dualBlindJudges;
    if (dual.total !== 40) fail(`judgeCalibrationBidirectional40 total must be 40 (got ${dual.total})`);
    if (typeof dual.falsePassRateOnDefects !== 'number' || typeof dual.falseFailRateOnPasses !== 'number') {
      fail('judgeCalibrationBidirectional40 missing stratified FP/FN rates');
    }
  }
  if (!h.realtime100UtteranceSnowball || !Array.isArray(h.realtime100UtteranceSnowball.projections) || h.realtime100UtteranceSnowball.projections.length < 3) {
    fail('realtime100UtteranceSnowball missing projections');
  }
  if (!h.quarantinedItemsSummary || !fs.existsSync(path.join(rootDir, h.quarantinedItemsSummary.registryPath))) {
    fail('quarantinedItemsSummary missing or points to non-existent registryPath');
  }
  errors.push(...checkTextHygiene(JSON.stringify(h), 'eval-hardening-v1'));
  return errors;
}

function auditSaturationSummary(rootDir = ROOT) {
  const { analyzeRepoLedgers } = require('./headroom-and-heatmap.js');
  const analysis = analyzeRepoLedgers(rootDir);
  return {
    summary: analysis.saturationSummary,
    audit: analysis.saturationAudit,
    activeSaturated: analysis.saturationAudit.filter((s) => s.saturated && !s.historical),
    historicalSaturated: analysis.saturationAudit.filter((s) => s.saturated && s.historical),
  };
}

module.exports = {
  ROOT,
  VALID_SUITES,
  VALID_TRACKS,
  VALID_PROVENANCE,
  VALID_EXTERNAL_PROVENANCE,
  VALID_REGION_SCOPE,
  RAW_DEVICE_UDID_RE,
  checkTextHygiene,
  compareSemver,
  resolveActiveLedgerPath,
  validateLedger,
  validateCompetitiveVendorDossier,
  validateCompetitiveWebLedger,
  validateCompetitiveRealtimeLedger,
  validateCompDocsLearnLedger,
  validateLearnLedger,
  validateRealtimeListenLedger,
  validateNonFleursV2Ledger,
  validateRealtimeSubtitlesLedger,
  validateWebV2Ledger,
  validateUxTier2Ledger,
  validateOcrQuickLedger,
  validateDocsV2Ledger,
  validateModelSimulLedger,
  validateQuarantineRegistry,
  validateEvalHardeningLedger,
  auditSaturationSummary,
};
