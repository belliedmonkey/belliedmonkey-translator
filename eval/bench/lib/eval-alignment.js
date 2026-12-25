'use strict';
// eval/bench/lib/eval-alignment.js — Dataset authorship provenance gate & instruction rewrite-delta evaluator (BEL-550).
// Pure deterministic logic (zero network, zero external dependencies).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const AUTHORSHIP_MANIFEST_REL = 'eval/bench/datasets/authorship.manifest.json';
const AUTHORSHIP_SCHEMA = 'belliedmonkey.bm-bench-authorship-manifest.v1';
const NON_DATASET_META_FILES = new Set(['authorship.manifest.json', 'quarantined-items.json']);
const VALID_AUTHORSHIP = new Set([
  'human_authored',
  'human_locked_ai_expanded',
  'ai_synthetic_unreviewed',
]);
const BLOCKED_ADMISSION_VALUES = new Set(['pass', 'passed', 'approved', 'admitted', 'prod-pass']);

const HYGIENE_PATTERNS = [
  /\/workspace\//,
  /\/Users\/[A-Za-z0-9._-]+/,
  /\bAIza[0-9A-Za-z_-]{20,}\b/,
  /\bsk-[A-Za-z0-9]{20,}\b/,
  /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
];

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

function isLocalRef(ref) {
  return typeof ref === 'string' && ref.length > 0 && !/^https?:\/\//i.test(ref);
}

function checkAlignmentHygiene(text, label) {
  const errors = [];
  for (const re of HYGIENE_PATTERNS) {
    if (re.test(text)) {
      errors.push(`${label}: forbidden private path or secret pattern matched (${re})`);
    }
  }
  return errors;
}

function validateSuiteAuthorshipGate(doc, label = 'suite') {
  const errors = [];
  const checkNode = (node, nodeLabel) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    if (node.authorship === undefined) return;
    if (!VALID_AUTHORSHIP.has(node.authorship)) {
      errors.push(`${nodeLabel}: invalid authorship "${node.authorship}"`);
      return;
    }
    if (node.authorship === 'ai_synthetic_unreviewed') {
      if (node.qualityPass === true) {
        errors.push(`${nodeLabel}: ai_synthetic_unreviewed cannot be marked qualityPass=true`);
      }
      if (node.productionAdmissionAllowed === true) {
        errors.push(`${nodeLabel}: ai_synthetic_unreviewed cannot set productionAdmissionAllowed=true`);
      }
      if (typeof node.productionAdmission === 'string'
        && BLOCKED_ADMISSION_VALUES.has(node.productionAdmission.trim().toLowerCase())) {
        errors.push(`${nodeLabel}: ai_synthetic_unreviewed cannot set productionAdmission="${node.productionAdmission}"`);
      }
    }
  };
  checkNode(doc, label);
  if (doc && doc.suites && typeof doc.suites === 'object' && !Array.isArray(doc.suites)) {
    for (const [suiteId, suiteObj] of Object.entries(doc.suites)) {
      checkNode(suiteObj, `${label}.suites.${suiteId}`);
    }
  }
  return errors;
}

function validateDatasetAuthorshipEntry(entry, label, rootDir, opts = {}) {
  const checkFiles = opts.checkFiles !== false;
  const errors = [];
  const fail = (msg) => errors.push(`${label}: ${msg}`);

  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return [`${label}: authorship entry must be an object`];
  }
  if (!VALID_AUTHORSHIP.has(entry.authorship)) {
    fail(`invalid authorship "${entry.authorship}" (expected one of ${[...VALID_AUTHORSHIP].join(', ')})`);
  }

  const hlc = entry.humanLockedCriteria;
  if (!hlc || typeof hlc !== 'object' || Array.isArray(hlc)) {
    fail('missing required humanLockedCriteria object');
  } else {
    if (typeof hlc.locked !== 'boolean') fail('humanLockedCriteria.locked must be boolean');
    if (typeof hlc.summary !== 'string' || !hlc.summary.trim()) {
      fail('humanLockedCriteria.summary must be non-empty string');
    }
    if (hlc.criteriaRef !== null && (typeof hlc.criteriaRef !== 'string' || !hlc.criteriaRef.trim())) {
      fail('humanLockedCriteria.criteriaRef must be non-empty string or null');
    }
    if (hlc.lockedBy !== null && (typeof hlc.lockedBy !== 'string' || !hlc.lockedBy.trim())) {
      fail('humanLockedCriteria.lockedBy must be non-empty string or null');
    }
    if (hlc.lockedOn !== null && !/^\d{4}-\d{2}-\d{2}$/.test(hlc.lockedOn)) {
      fail('humanLockedCriteria.lockedOn must be YYYY-MM-DD or null');
    }
  }

  const fe = entry.failureExemplars;
  if (!fe || typeof fe !== 'object' || Array.isArray(fe)) {
    fail('missing required failureExemplars object');
  } else {
    if (!Number.isInteger(fe.count) || fe.count < 0) {
      fail('failureExemplars.count must be a non-negative integer');
    }
    if (typeof fe.sourceKind !== 'string' || !fe.sourceKind.trim()) {
      fail('failureExemplars.sourceKind must be non-empty string');
    }
    if (!Array.isArray(fe.refs) || fe.refs.some((r) => typeof r !== 'string' || !r.trim())) {
      fail('failureExemplars.refs must be an array of non-empty strings');
    }
  }

  if (typeof entry.productionAdmissionAllowed !== 'boolean') {
    fail('productionAdmissionAllowed must be boolean');
  }

  // Enforce hard provenance gates
  errors.push(...validateSuiteAuthorshipGate(entry, label));

  if (entry.authorship === 'human_authored' || entry.authorship === 'human_locked_ai_expanded') {
    if (!hlc || hlc.locked !== true) {
      fail(`${entry.authorship} requires humanLockedCriteria.locked=true`);
    }
    if (!hlc || !hlc.criteriaRef) {
      fail(`${entry.authorship} requires humanLockedCriteria.criteriaRef`);
    } else if (checkFiles && rootDir && isLocalRef(hlc.criteriaRef)) {
      const abs = path.join(rootDir, hlc.criteriaRef);
      if (!fs.existsSync(abs)) {
        fail(`humanLockedCriteria.criteriaRef missing on disk: ${hlc.criteriaRef}`);
      }
    }
  }

  if (entry.authorship === 'human_locked_ai_expanded') {
    if (!fe || fe.count < 1 || !Array.isArray(fe.refs) || fe.refs.length < 1) {
      fail('human_locked_ai_expanded requires failureExemplars.count >= 1 and non-empty refs');
    } else if (checkFiles && rootDir) {
      for (const ref of fe.refs) {
        if (isLocalRef(ref) && !fs.existsSync(path.join(rootDir, ref))) {
          fail(`failureExemplars ref missing on disk: ${ref}`);
        }
      }
    }
  }

  errors.push(...checkAlignmentHygiene(JSON.stringify(entry), label));
  return errors;
}

function validateAuthorshipManifest(rootDir, opts = {}) {
  const manifestPath = path.join(rootDir, AUTHORSHIP_MANIFEST_REL);
  const datasetsDir = path.join(rootDir, 'eval', 'bench', 'datasets');
  const errors = [];
  const fail = (msg) => errors.push(`authorship-manifest: ${msg}`);

  if (!fs.existsSync(manifestPath)) {
    return [`missing required dataset authorship manifest: ${AUTHORSHIP_MANIFEST_REL}`];
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    return [`${AUTHORSHIP_MANIFEST_REL}: invalid JSON (${e.message})`];
  }

  if (manifest.schema !== AUTHORSHIP_SCHEMA) fail(`schema must be ${AUTHORSHIP_SCHEMA}`);
  if (!manifest.version || typeof manifest.version !== 'string') fail('version missing');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(manifest.updatedOn || '')) fail('updatedOn must be YYYY-MM-DD');
  if (!Array.isArray(manifest.datasets) || manifest.datasets.length === 0) {
    fail('datasets must be a non-empty array');
    return errors;
  }

  const diskDatasets = fs.readdirSync(datasetsDir)
    .filter((f) => f.endsWith('.json') && !NON_DATASET_META_FILES.has(f))
    .sort()
    .map((f) => `eval/bench/datasets/${f}`);

  const seen = new Set();
  for (const entry of manifest.datasets) {
    const rel = entry && entry.datasetFile;
    if (typeof rel !== 'string' || !/^eval\/bench\/datasets\/[^/]+\.json$/.test(rel)) {
      fail(`invalid datasetFile "${rel}"`);
      continue;
    }
    if (seen.has(rel)) {
      fail(`duplicate datasetFile entry: ${rel}`);
      continue;
    }
    seen.add(rel);

    const abs = path.join(rootDir, rel);
    if (!fs.existsSync(abs)) {
      fail(`datasetFile missing on disk: ${rel}`);
      continue;
    }
    if (!/^[0-9a-f]{64}$/.test(entry.datasetSha256 || '')) {
      fail(`${rel}: datasetSha256 must be 64-char lowercase hex`);
    } else {
      const actualSha = sha256File(abs);
      if (actualSha !== entry.datasetSha256) {
        fail(`${rel}: datasetSha256 mismatch (manifest ${entry.datasetSha256.slice(0, 12)} != disk ${actualSha.slice(0, 12)})`);
      }
    }

    errors.push(...validateDatasetAuthorshipEntry(entry, `authorship-manifest[${rel}]`, rootDir, opts));

    // If a dataset file also embeds inline authorship fields, verify consistency and hard gates
    try {
      const dsObj = JSON.parse(fs.readFileSync(abs, 'utf8'));
      if (dsObj.authorship !== undefined || dsObj.humanLockedCriteria !== undefined || dsObj.failureExemplars !== undefined) {
        errors.push(...validateDatasetAuthorshipEntry(dsObj, `inline[${rel}]`, rootDir, opts));
        if (dsObj.authorship !== entry.authorship) {
          fail(`${rel}: inline authorship "${dsObj.authorship}" disagrees with manifest "${entry.authorship}"`);
        }
      }
      errors.push(...validateSuiteAuthorshipGate(dsObj, `dataset[${rel}]`));
    } catch (e) {
      fail(`${rel}: invalid JSON (${e.message})`);
    }
  }

  for (const diskRel of diskDatasets) {
    if (!seen.has(diskRel)) {
      fail(`dataset missing from authorship.manifest.json: ${diskRel}`);
    }
  }

  errors.push(...checkAlignmentHygiene(JSON.stringify(manifest), AUTHORSHIP_MANIFEST_REL));
  return errors;
}

function normalizeRunItems(run, label) {
  if (!run || typeof run !== 'object' || !Array.isArray(run.items) || run.items.length === 0) {
    throw new Error(`${label}: items must be a non-empty array`);
  }
  const byId = new Map();
  for (const it of run.items) {
    if (!it || typeof it.id !== 'string' || !it.id.trim()) {
      throw new Error(`${label}: item missing id`);
    }
    if (byId.has(it.id)) throw new Error(`${label}: duplicate item id "${it.id}"`);
    let rounds;
    if (Array.isArray(it.rounds) && it.rounds.length > 0) {
      rounds = it.rounds.map((v) => {
        if (v === true || v === 1) return 1;
        if (v === false || v === 0) return 0;
        throw new Error(`${label}[${it.id}]: round verdict must be boolean or 0/1`);
      });
    } else if (it.pass === true || it.pass === 1 || it.pass === false || it.pass === 0) {
      rounds = [it.pass === true || it.pass === 1 ? 1 : 0];
    } else {
      throw new Error(`${label}[${it.id}]: must provide rounds[] or pass`);
    }
    byId.set(it.id, {
      id: it.id,
      group: typeof it.group === 'string' ? it.group : null,
      rounds,
    });
  }
  return byId;
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function meanAndSe(values) {
  const n = values.length;
  if (n === 0) return { mean: 0, se: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { mean, se: 0 };
  const variance = values.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / (n - 1);
  return { mean, se: Math.sqrt(variance / n) };
}

function evaluateInstructionRewriteDelta(baselineRun, rewrittenRun, opts = {}) {
  const thresholdPp = typeof opts.thresholdPp === 'number' ? opts.thresholdPp : 5.0;
  const noisePp = typeof opts.noisePp === 'number' ? opts.noisePp : 2.0;
  const baseMap = normalizeRunItems(baselineRun, 'baselineRun');
  const nextMap = normalizeRunItems(rewrittenRun, 'rewrittenRun');

  if (baseMap.size !== nextMap.size) {
    throw new Error(`item count mismatch: baseline=${baseMap.size}, rewritten=${nextMap.size}`);
  }
  const ids = [...baseMap.keys()].sort();
  for (const id of ids) {
    if (!nextMap.has(id)) throw new Error(`missing item "${id}" in rewrittenRun`);
  }

  let maxRounds = 0;
  const baseItemMeans = [];
  const nextItemMeans = [];
  let totalRoundPairs = 0;
  let totalRoundFlips = 0;
  const flippedItems = [];
  const groupStats = new Map();

  for (const id of ids) {
    const b = baseMap.get(id);
    const r = nextMap.get(id);
    const bMean = b.rounds.reduce((a, v) => a + v, 0) / b.rounds.length;
    const rMean = r.rounds.reduce((a, v) => a + v, 0) / r.rounds.length;
    baseItemMeans.push(bMean);
    nextItemMeans.push(rMean);
    const bMaj = bMean > 0.5 ? 1 : (bMean < 0.5 ? 0 : (b.rounds[0] || 0));
    const rMaj = rMean > 0.5 ? 1 : (rMean < 0.5 ? 0 : (r.rounds[0] || 0));

    const pairedRounds = Math.min(b.rounds.length, r.rounds.length);
    maxRounds = Math.max(maxRounds, b.rounds.length, r.rounds.length);
    for (let k = 0; k < pairedRounds; k++) {
      totalRoundPairs++;
      if (b.rounds[k] !== r.rounds[k]) totalRoundFlips++;
    }

    if (bMaj !== rMaj) {
      flippedItems.push({
        id,
        group: b.group || r.group || null,
        baselinePassRate: round4(bMean),
        rewrittenPassRate: round4(rMean),
        direction: bMaj === 1 ? 'pass_to_fail' : 'fail_to_pass',
        deltaPp: round2((rMean - bMean) * 100),
      });
    }

    const grp = b.group || r.group;
    if (grp) {
      if (!groupStats.has(grp)) groupStats.set(grp, { base: [], next: [] });
      groupStats.get(grp).base.push(bMean);
      groupStats.get(grp).next.push(rMean);
    }
  }

  const basePassRate = baseItemMeans.reduce((a, v) => a + v, 0) / ids.length;
  const nextPassRate = nextItemMeans.reduce((a, v) => a + v, 0) / ids.length;
  const deltaPassRate = nextPassRate - basePassRate;
  const deltaPp = deltaPassRate * 100;
  const absDeltaPp = Math.abs(deltaPp);

  // Per-round aggregate pass rates (for across-round SE when N >= 2)
  const baseRoundRates = [];
  const nextRoundRates = [];
  for (let k = 0; k < maxRounds; k++) {
    const bSlice = ids.map((id) => baseMap.get(id).rounds[k]).filter((v) => v === 0 || v === 1);
    const rSlice = ids.map((id) => nextMap.get(id).rounds[k]).filter((v) => v === 0 || v === 1);
    if (bSlice.length === ids.length) baseRoundRates.push(bSlice.reduce((a, v) => a + v, 0) / bSlice.length);
    if (rSlice.length === ids.length) nextRoundRates.push(rSlice.reduce((a, v) => a + v, 0) / rSlice.length);
  }
  const baseAgg = meanAndSe(baseRoundRates.length ? baseRoundRates : [basePassRate]);
  const nextAgg = meanAndSe(nextRoundRates.length ? nextRoundRates : [nextPassRate]);

  // Check subgroup ranking direction flips (if >= 2 groups present)
  const byGroup = {};
  const groupKeys = [...groupStats.keys()].sort();
  for (const g of groupKeys) {
    const st = groupStats.get(g);
    const bm = st.base.reduce((a, v) => a + v, 0) / st.base.length;
    const nm = st.next.reduce((a, v) => a + v, 0) / st.next.length;
    byGroup[g] = {
      count: st.base.length,
      baselinePassRate: round4(bm),
      rewrittenPassRate: round4(nm),
      deltaPp: round2((nm - bm) * 100),
    };
  }
  let rankDirectionFlipped = false;
  for (let i = 0; i < groupKeys.length; i++) {
    for (let j = i + 1; j < groupKeys.length; j++) {
      const a = byGroup[groupKeys[i]];
      const b = byGroup[groupKeys[j]];
      const baseDiff = a.baselinePassRate - b.baselinePassRate;
      const nextDiff = a.rewrittenPassRate - b.rewrittenPassRate;
      if (baseDiff * nextDiff < 0) {
        rankDirectionFlipped = true;
      }
    }
  }

  const passToFail = flippedItems.filter((f) => f.direction === 'pass_to_fail').length;
  const failToPass = flippedItems.filter((f) => f.direction === 'fail_to_pass').length;
  const leakageDetected = absDeltaPp >= thresholdPp || rankDirectionFlipped;
  const verdict = leakageDetected
    ? 'leaky_leading_instruction'
    : (absDeltaPp >= noisePp ? 'watch_borderline' : 'stable_aligned');

  let humanGoldCalibration = null;
  if (opts.humanGold && typeof opts.humanGold === 'object') {
    const calcCal = (map) => {
      let agree = 0, total = 0, defTotal = 0, defCaught = 0, passTotal = 0, falseFail = 0;
      for (const id of ids) {
        if (!(id in opts.humanGold)) continue;
        const g = opts.humanGold[id] === true || opts.humanGold[id] === 1 ? 1 : 0;
        const rec = map.get(id);
        const m = rec.rounds.reduce((a, v) => a + v, 0) / rec.rounds.length;
        const pred = m > 0.5 ? 1 : (m < 0.5 ? 0 : (rec.rounds[0] || 0));
        total++;
        if (pred === g) agree++;
        if (g === 0) {
          defTotal++;
          if (pred === 0) defCaught++;
        } else {
          passTotal++;
          if (pred === 0) falseFail++;
        }
      }
      return {
        items: total,
        agreement: total ? round4(agree / total) : null,
        defectTpr: defTotal ? round4(defCaught / defTotal) : null,
        falseFailRate: passTotal ? round4(falseFail / passTotal) : null,
        defectsCaught: defCaught,
        defectsTotal: defTotal,
        falseFails: falseFail,
        goldPassesTotal: passTotal,
      };
    };
    const bCal = calcCal(baseMap);
    const nCal = calcCal(nextMap);
    humanGoldCalibration = {
      baseline: bCal,
      rewritten: nCal,
      deltaAgreementPp: (bCal.agreement !== null && nCal.agreement !== null)
        ? round2((nCal.agreement - bCal.agreement) * 100)
        : null,
      deltaDefectTprPp: (bCal.defectTpr !== null && nCal.defectTpr !== null)
        ? round2((nCal.defectTpr - bCal.defectTpr) * 100)
        : null,
    };
  }

  return {
    schema: 'belliedmonkey.eval-rewrite-delta.v1',
    baselineLabel: baselineRun.label || 'baseline',
    rewrittenLabel: rewrittenRun.label || 'rewritten',
    baselinePromptSha256: baselineRun.promptSha256 || null,
    rewrittenPromptSha256: rewrittenRun.promptSha256 || null,
    itemCount: ids.length,
    roundsPerItem: maxRounds,
    thresholdPp,
    noisePp,
    baselinePassRate: round4(basePassRate),
    baselinePassRatePct: round2(basePassRate * 100),
    baselineRoundSePct: round2(baseAgg.se * 100),
    rewrittenPassRate: round4(nextPassRate),
    rewrittenPassRatePct: round2(nextPassRate * 100),
    rewrittenRoundSePct: round2(nextAgg.se * 100),
    deltaPassRate: round4(deltaPassRate),
    deltaPp: round2(deltaPp),
    absDeltaPp: round2(absDeltaPp),
    baselineRoundPassRatesPct: baseRoundRates.map((v) => round2(v * 100)),
    rewrittenRoundPassRatesPct: nextRoundRates.map((v) => round2(v * 100)),
    flippedItems,
    passToFailCount: passToFail,
    failToPassCount: failToPass,
    bidirectionalItemFlips: passToFail > 0 && failToPass > 0,
    totalRoundPairs,
    totalRoundFlips,
    roundFlipRate: totalRoundPairs ? round4(totalRoundFlips / totalRoundPairs) : 0,
    byGroup,
    rankDirectionFlipped,
    leakageDetected,
    verdict,
    humanGoldCalibration,
  };
}

module.exports = {
  AUTHORSHIP_MANIFEST_REL,
  AUTHORSHIP_SCHEMA,
  VALID_AUTHORSHIP,
  checkAlignmentHygiene,
  validateSuiteAuthorshipGate,
  validateDatasetAuthorshipEntry,
  validateAuthorshipManifest,
  evaluateInstructionRewriteDelta,
};
