'use strict';
// Aggregation, reliability (Pass^k), session snowball risk, bidirectional judge
// calibration (FP/FN), order-swapped pairwise ranking, and single-variable
// harness ablation gates for BM-Bench (e2e-b2c + BEL-530).
//
// Why repeated sampling exists: on 2026-11-18 the translation endpoint was
// measured with 6 repeats per item at temperature 0 and with an explicit
// `seed`. It returned 2 to 5 distinct outputs per item in every condition;
// `seed` is accepted (HTTP 200) but not honoured, and the response carries no
// `system_fingerprint`. The judges, by contrast, were stable at item level
// across 4 repeats on the same text (12 of 12 item/judge cells). So run-to-run
// noise lives in the translation, not in the verdict.
//
// Contract:
//   - a sample counts only when both judges returned a complete verdict
//   - a sample passes only when every dimension passed for both judges
//   - an item's score is its sample pass rate, not a binary vote
//   - an item with 0 < passCount < judged is `unstable` and must be reported
//   - `passPowK` requires every judged repeat on an item to pass (consecutive k/k)
//   - a run's score is the unweighted mean of item pass rates
//   - release gates stay binary checklist + hard veto; pairwise + A/B order swap
//     is reserved for post-gate subjective tie-breaking
//
// No dependencies, no network. Pure functions so the test suite pins them.

const DIMS = ['meaning', 'entities_numbers', 'negation', 'omission', 'hallucination', 'terminology', 'fluency'];

function round6(v) { return Math.round(v * 1e6) / 1e6; }

function populationStd(values) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((s, v) => s + (v - mean) * (v - mean), 0) / values.length;
  return round6(Math.sqrt(variance));
}

// One sample: { 'judge-a': {dimensions}, 'judge-b': {dimensions} }.
// Returns { complete, pass, failed } where failed maps judge -> failed dims.
function judgeSample(judges, dims) {
  const list = dims || DIMS;
  const failed = {};
  let complete = true;
  for (const [judgeId, verdict] of Object.entries(judges || {})) {
    const d = verdict && verdict.dimensions;
    if (!d) { complete = false; continue; }
    const missing = list.filter((dim) => !d[dim] || typeof d[dim].pass !== 'boolean');
    if (missing.length) { complete = false; continue; }
    const bad = list.filter((dim) => !d[dim].pass);
    if (bad.length) failed[judgeId] = bad;
  }
  // Both judges are required; one verdict alone cannot decide a sample.
  const haveBoth = !!(judges && judges['judge-a'] && judges['judge-b']);
  if (!haveBoth) complete = false;
  return { complete, pass: complete ? Object.keys(failed).length === 0 : null, failed };
}

// Accept either a raw judges map or an already-judged sample.
function normalizeSample(s) {
  if (s && typeof s.complete === 'boolean' && 'pass' in s) return s;
  return judgeSample(s);
}

// samples: array of raw judges maps or judgeSample() results (null for a failed call).
function aggregateItem(samples, opts) {
  const minJudged = (opts && opts.minJudged) || 1;
  const judged = (samples || []).map(normalizeSample).filter((s) => s && s.complete);
  const passCount = judged.filter((s) => s.pass).length;
  const n = judged.length;
  const passRate = n ? round6(passCount / n) : null;
  const explicitScores = (opts && Array.isArray(opts.sampleScores))
    ? opts.sampleScores.filter((v) => typeof v === 'number' && Number.isFinite(v))
    : null;
  const scoreValues = explicitScores && explicitScores.length
    ? explicitScores
    : judged.map((s) => (typeof s.score === 'number' && Number.isFinite(s.score) ? s.score : (s.pass ? 1 : 0)));
  const item = {
    samples: (samples || []).length,
    judged: n,
    passCount,
    failCount: n - passCount,
    passRate,
    passPowK: n > 0 ? passCount === n : null,
    passAtK: n > 0 ? passCount > 0 : null,
    passAllK: n > 0 && passCount === n ? 1 : 0,
    passPowKContinuous: n > 0 ? round6(Math.pow(passCount / n, n)) : null,
    scoreStd: scoreValues.length > 0 ? populationStd(scoreValues) : null,
    enoughSamples: n >= minJudged,
    // Unstable means the draw decides the verdict: some samples pass, some fail.
    unstable: n > 0 && passCount > 0 && passCount < n,
    unanimous: n > 0 && (passCount === n || passCount === 0),
    majority: n ? passCount / n > 0.5 : null,
    ci95: n ? wilson(passCount, n) : null,
    failedDims: mergeFailedDims(judged),
  };
  if (opts && typeof opts.toolSequenceConsistent === 'boolean') {
    item.toolSequenceConsistent = opts.toolSequenceConsistent;
  }
  return item;
}

function mergeFailedDims(judged) {
  const out = {};
  for (const s of judged) {
    for (const [judgeId, dims] of Object.entries(s.failed || {})) {
      if (!out[judgeId]) out[judgeId] = new Set();
      for (const d of dims) out[judgeId].add(d);
    }
  }
  const res = {};
  for (const [judgeId, set] of Object.entries(out)) res[judgeId] = [...set].sort();
  return res;
}

// Wilson score interval, 95%.
function wilson(k, n, z) {
  if (!n) return null;
  const zz = z === undefined ? 1.959963984540054 : z;
  const p = k / n;
  const denom = 1 + (zz * zz) / n;
  const centre = p + (zz * zz) / (2 * n);
  const margin = zz * Math.sqrt((p * (1 - p)) / n + (zz * zz) / (4 * n * n));
  return {
    low: round6(Math.max(0, (centre - margin) / denom)),
    high: round6(Math.min(1, (centre + margin) / denom)),
  };
}

// items: array of aggregateItem() results (or pre-aggregated item objects carrying
// passRate / judged / passCount).
// score: unweighted mean of item pass rates.
// passPowK: fraction of items passing ALL judged repeats (consecutive k/k).
// passAtK: fraction of items passing AT LEAST ONE judged repeat (>=1/k).
function aggregateRun(items) {
  const usable = (items || []).filter((it) => it && typeof it.passRate === 'number');
  const nItems = usable.length;
  if (!nItems) {
    return {
      items: 0,
      score: null,
      se: null,
      ci95: null,
      passPowK: null,
      passAtK: null,
      passAllK: null,
      passPowKContinuous: null,
      passPowKCount: 0,
      passAtKCount: 0,
      meanRepeats: null,
      minRepeats: null,
      maxRepeats: null,
      flakyRate: null,
      consistentRate: null,
      meanScoreStd: null,
      toolConsistencyRate: null,
      unstableItems: [],
      unanimousItems: 0,
    };
  }
  const score = usable.reduce((s, it) => s + it.passRate, 0) / nItems;
  const variance = usable.reduce((s, it) => {
    const p = it.passRate;
    return s + (p * (1 - p)) / Math.max(1, it.judged);
  }, 0) / (nItems * nItems);
  const se = Math.sqrt(variance);

  const isPassPowK = (it) => (typeof it.passPowK === 'boolean'
    ? it.passPowK
    : (typeof it.passCount === 'number' && typeof it.judged === 'number' && it.judged > 0
      ? it.passCount === it.judged
      : it.passRate === 1));
  const isPassAtK = (it) => (typeof it.passAtK === 'boolean'
    ? it.passAtK
    : (typeof it.passAtK === 'number'
      ? it.passAtK > 0
      : (typeof it.passCount === 'number'
        ? it.passCount > 0
        : it.passRate > 0)));
  const isPassAllK = (it) => (typeof it.passAllK === 'number'
    ? it.passAllK > 0
    : (typeof it.passAllK === 'boolean' ? it.passAllK : isPassPowK(it)));
  const isUnstable = (it) => (typeof it.unstable === 'boolean'
    ? it.unstable
    : (it.passRate > 0 && it.passRate < 1));
  const isUnanimous = (it) => (typeof it.unanimous === 'boolean'
    ? it.unanimous
    : (it.passRate === 0 || it.passRate === 1));
  const itemPassPowKContinuous = (it) => {
    if (typeof it.passPowKContinuous === 'number' && Number.isFinite(it.passPowKContinuous)) {
      return it.passPowKContinuous;
    }
    const k = Number(it.judged) || 0;
    return k > 0 ? Math.pow(it.passRate, k) : it.passRate;
  };
  const itemScoreStd = (it) => {
    if (typeof it.scoreStd === 'number' && Number.isFinite(it.scoreStd)) return it.scoreStd;
    return Math.sqrt(Math.max(0, it.passRate * (1 - it.passRate)));
  };

  const passPowKCount = usable.filter(isPassPowK).length;
  const passAtKCount = usable.filter(isPassAtK).length;
  const passAllKCount = usable.filter(isPassAllK).length;
  const repeats = usable.map((it) => Number(it.judged) || 0);
  const meanRepeats = repeats.reduce((s, r) => s + r, 0) / nItems;
  const minRepeats = Math.min(...repeats);
  const maxRepeats = Math.max(...repeats);
  const flakyCount = usable.filter(isUnstable).length;
  const unanimousItems = usable.filter(isUnanimous).length;
  const passPowKContinuous = usable.reduce((s, it) => s + itemPassPowKContinuous(it), 0) / nItems;
  const meanScoreStd = usable.reduce((s, it) => s + itemScoreStd(it), 0) / nItems;
  const toolTracked = usable.filter((it) => typeof it.toolSequenceConsistent === 'boolean');
  const toolConsistencyRate = toolTracked.length > 0
    ? round6(toolTracked.filter((it) => it.toolSequenceConsistent).length / toolTracked.length)
    : null;

  return {
    items: nItems,
    score: round6(score),
    se: round6(se),
    ci95: { low: round6(Math.max(0, score - 1.959963984540054 * se)), high: round6(Math.min(1, score + 1.959963984540054 * se)) },
    passPowK: round6(passPowKCount / nItems),
    passAtK: round6(passAtKCount / nItems),
    passAllK: round6(passAllKCount / nItems),
    passPowKContinuous: round6(passPowKContinuous),
    passPowKCount,
    passAtKCount,
    meanRepeats: round6(meanRepeats),
    minRepeats,
    maxRepeats,
    flakyRate: round6(flakyCount / nItems),
    consistentRate: round6(unanimousItems / nItems),
    meanScoreStd: round6(meanScoreStd),
    toolConsistencyRate,
    unstableItems: usable.filter(isUnstable).map((it) => it.itemId).filter(Boolean),
    unanimousItems,
  };
}

// Suite-level stability gate (BEL-556): enforces minRepeats >= 2 so a single-run
// (N=1) evaluation can never pass a stability check, plus at least one concrete
// stability threshold (minPassPowK, minPassAllK, minPassPowKContinuous,
// maxFlakyRate, or minToolConsistency).
function checkMinStability(runSummary, opts) {
  const cfg = opts && typeof opts === 'object' ? opts : {};
  const reasons = [];
  const requestedMinRepeats = cfg.minRepeats === undefined ? 2 : cfg.minRepeats;
  if (!Number.isInteger(requestedMinRepeats) || requestedMinRepeats < 2) {
    reasons.push(`invalid minRepeats=${requestedMinRepeats}: stability gates require integer minRepeats >= 2`);
  }
  const requiredMinRepeats = Number.isInteger(requestedMinRepeats) && requestedMinRepeats >= 2
    ? requestedMinRepeats
    : 2;

  const thresholdKeys = [
    'minPassPowK',
    'minPassAllK',
    'minPassPowKContinuous',
    'maxFlakyRate',
    'minToolConsistency',
  ];
  const configuredThresholds = {};
  for (const key of thresholdKeys) {
    if (cfg[key] !== undefined && cfg[key] !== null) {
      if (typeof cfg[key] !== 'number' || !Number.isFinite(cfg[key]) || cfg[key] < 0 || cfg[key] > 1) {
        reasons.push(`invalid threshold ${key}=${cfg[key]}: expected number in [0, 1]`);
      } else {
        configuredThresholds[key] = cfg[key];
      }
    }
  }
  if (Object.keys(configuredThresholds).length === 0) {
    reasons.push('at least one stability threshold is required (minPassPowK, minPassAllK, minPassPowKContinuous, maxFlakyRate, or minToolConsistency)');
  }

  if (!runSummary || typeof runSummary !== 'object' || !runSummary.items) {
    reasons.push('runSummary has no evaluated items');
    return {
      pass: false,
      reasons,
      thresholds: Object.assign({ minRepeats: requiredMinRepeats }, configuredThresholds),
      observed: null,
    };
  }

  const observedMinRepeats = typeof runSummary.minRepeats === 'number'
    ? runSummary.minRepeats
    : (typeof runSummary.meanRepeats === 'number' ? runSummary.meanRepeats : 0);

  if (observedMinRepeats < requiredMinRepeats) {
    reasons.push(`minRepeats ${observedMinRepeats} < required ${requiredMinRepeats} (repeats must be >= 2 to prove stability)`);
  }

  if (configuredThresholds.minPassPowK !== undefined) {
    if (typeof runSummary.passPowK !== 'number' || runSummary.passPowK < configuredThresholds.minPassPowK) {
      reasons.push(`passPowK ${runSummary.passPowK} < minPassPowK ${configuredThresholds.minPassPowK}`);
    }
  }

  if (configuredThresholds.minPassAllK !== undefined) {
    const val = typeof runSummary.passAllK === 'number' ? runSummary.passAllK : runSummary.passPowK;
    if (typeof val !== 'number' || val < configuredThresholds.minPassAllK) {
      reasons.push(`passAllK ${val} < minPassAllK ${configuredThresholds.minPassAllK}`);
    }
  }

  if (configuredThresholds.minPassPowKContinuous !== undefined) {
    if (typeof runSummary.passPowKContinuous !== 'number' || runSummary.passPowKContinuous < configuredThresholds.minPassPowKContinuous) {
      reasons.push(`passPowKContinuous ${runSummary.passPowKContinuous} < minPassPowKContinuous ${configuredThresholds.minPassPowKContinuous}`);
    }
  }

  if (configuredThresholds.maxFlakyRate !== undefined) {
    if (typeof runSummary.flakyRate !== 'number' || runSummary.flakyRate > configuredThresholds.maxFlakyRate) {
      reasons.push(`flakyRate ${runSummary.flakyRate} > maxFlakyRate ${configuredThresholds.maxFlakyRate}`);
    }
  }

  if (configuredThresholds.minToolConsistency !== undefined) {
    if (typeof runSummary.toolConsistencyRate !== 'number' || runSummary.toolConsistencyRate < configuredThresholds.minToolConsistency) {
      reasons.push(`toolConsistencyRate ${runSummary.toolConsistencyRate} < minToolConsistency ${configuredThresholds.minToolConsistency}`);
    }
  }

  return {
    pass: reasons.length === 0,
    reasons,
    thresholds: Object.assign({ minRepeats: requiredMinRepeats }, configuredThresholds),
    observed: {
      items: runSummary.items,
      minRepeats: observedMinRepeats,
      maxRepeats: runSummary.maxRepeats !== undefined ? runSummary.maxRepeats : observedMinRepeats,
      passPowK: runSummary.passPowK,
      passAllK: runSummary.passAllK !== undefined ? runSummary.passAllK : runSummary.passPowK,
      passPowKContinuous: runSummary.passPowKContinuous !== undefined ? runSummary.passPowKContinuous : null,
      flakyRate: runSummary.flakyRate !== undefined ? runSummary.flakyRate : null,
      consistentRate: runSummary.consistentRate !== undefined ? runSummary.consistentRate : null,
      meanScoreStd: runSummary.meanScoreStd !== undefined ? runSummary.meanScoreStd : null,
      toolConsistencyRate: runSummary.toolConsistencyRate !== undefined ? runSummary.toolConsistencyRate : null,
    },
  };
}

// Minimum repeats to push the expected run-to-run SE of a 36-item score under a
// target. `unstableShare` is the share of items sitting near the threshold
// (measured: 1 of 6 probe items, i.e. about 0.17).
function requiredSamples(nItems, unstableShare, targetSe, perItemVariance) {
  const p = 0.5;
  const v = perItemVariance === undefined ? p * (1 - p) : perItemVariance;
  const n = Math.ceil((unstableShare * nItems * v) / (nItems * nItems * targetSe * targetSe));
  return Math.max(1, n);
}

// Long-session compounding failure probability: 1 - (1 - p)^N.
// Even a 1% per-segment fatal error rate produces 63.4% chance of >=1 visible
// failure over a 100-utterance live session.
function sessionSnowballRisk(perUnitErrorRate, turns) {
  const n = turns === undefined ? 100 : Number(turns);
  const p = Number(perUnitErrorRate);
  if (!Number.isFinite(p) || p < 0 || p > 1 || !Number.isInteger(n) || n < 1) {
    throw new Error(`Invalid sessionSnowballRisk input: rate=${perUnitErrorRate}, turns=${turns}`);
  }
  const survivalProb = Math.pow(1 - p, n);
  return {
    perUnitErrorRate: round6(p),
    turns: n,
    survivalProb: round6(survivalProb),
    atLeastOneFailureProb: round6(1 - survivalProb),
    expectedFailures: round6(p * n),
  };
}

// Bidirectional judge calibration audit (BEL-530).
// Defect is the positive class (refFail = !refPass, judgeFail = !judgePass):
//   - tp: true defect caught by judge
//   - fn: true defect missed by judge (Judge False-Pass / 误放)
//   - fp: true pass rejected by judge (Judge False-Fail / 误杀)
//   - tn: true pass accepted by judge
// Reports BOTH ground-truth rates (falsePassRateOnDefects, falseFailRateOnPasses)
// AND verdict-stratum error rates (judgePassErrorRate, judgeFailErrorRate).
function auditJudgeBidirectional(records) {
  const list = Array.isArray(records) ? records : [];
  let tp = 0; let fn = 0; let fp = 0; let tn = 0;
  for (const r of list) {
    if (!r || typeof r.refPass !== 'boolean' || typeof r.judgePass !== 'boolean') {
      throw new Error('auditJudgeBidirectional requires boolean refPass and judgePass on every record');
    }
    const refFail = !r.refPass;
    const judgeFail = !r.judgePass;
    if (refFail && judgeFail) tp++;
    else if (refFail && !judgeFail) fn++;
    else if (!refFail && judgeFail) fp++;
    else tn++;
  }
  const total = tp + fn + fp + tn;
  const trueDefects = tp + fn;
  const truePasses = tn + fp;
  const judgePassCount = tn + fn;
  const judgeFailCount = tp + fp;
  return {
    total,
    tp,
    fn,
    fp,
    tn,
    trueDefects,
    truePasses,
    judgePassCount,
    judgeFailCount,
    overallAgreement: total ? round6((tp + tn) / total) : null,
    defectRecall: trueDefects ? round6(tp / trueDefects) : null,
    falsePassRateOnDefects: trueDefects ? round6(fn / trueDefects) : null,
    falseFailRateOnPasses: truePasses ? round6(fp / truePasses) : null,
    judgePassErrorRate: judgePassCount ? round6(fn / judgePassCount) : null,
    judgeFailErrorRate: judgeFailCount ? round6(fp / judgeFailCount) : null,
  };
}

// Order-swapped blind pairwise aggregation (BEL-530).
// Reserve pairwise ranking strictly for candidates that ALREADY passed the
// binary hard-defect checklist. Each item runs twice:
//   - forward: presents (A, B) -> forwardPick in {'first','second','tie'}
//   - swapped: presents (B, A) -> swappedPick in {'first','second','tie'}
// Position-biased flips (e.g., always picking 'first') are discarded.
function aggregatePairwiseSwap(pairs, opts) {
  const minConsistency = (opts && typeof opts.minConsistency === 'number') ? opts.minConsistency : 0.85;
  const valid = new Set(['first', 'second', 'tie']);
  const mapForward = (pick) => (pick === 'first' ? 'A' : (pick === 'second' ? 'B' : 'tie'));
  const mapSwapped = (pick) => (pick === 'first' ? 'B' : (pick === 'second' ? 'A' : 'tie'));

  let winsA = 0; let winsB = 0; let ties = 0;
  let positionBiasFirst = 0; let positionBiasSecond = 0; let inconsistentOther = 0;
  const details = [];

  for (const p of (pairs || [])) {
    if (!p || !valid.has(p.forwardPick) || !valid.has(p.swappedPick)) {
      throw new Error(`Invalid pairwise pick on ${p && p.id}: expected 'first'|'second'|'tie'`);
    }
    const f = mapForward(p.forwardPick);
    const s = mapSwapped(p.swappedPick);
    let outcome;
    if (f === s) {
      if (f === 'A') { winsA++; outcome = 'consistent-A'; }
      else if (f === 'B') { winsB++; outcome = 'consistent-B'; }
      else { ties++; outcome = 'consistent-tie'; }
    } else if (p.forwardPick === 'first' && p.swappedPick === 'first') {
      positionBiasFirst++;
      outcome = 'discard-position-bias-first';
    } else if (p.forwardPick === 'second' && p.swappedPick === 'second') {
      positionBiasSecond++;
      outcome = 'discard-position-bias-second';
    } else {
      inconsistentOther++;
      outcome = 'discard-inconsistent';
    }
    details.push({ id: p.id || null, forwardCandidate: f, swappedCandidate: s, outcome });
  }

  const total = details.length;
  const consistentCount = winsA + winsB + ties;
  const positionBiasCount = positionBiasFirst + positionBiasSecond;
  const discardedCount = total - consistentCount;
  const decisiveCount = winsA + winsB;
  const consistencyRate = total ? round6(consistentCount / total) : null;

  return {
    total,
    consistentCount,
    discardedCount,
    consistencyRate,
    positionBiasCount,
    positionBiasFirst,
    positionBiasSecond,
    inconsistentOther,
    positionBiasRate: total ? round6(positionBiasCount / total) : null,
    winsA,
    winsB,
    ties,
    decisiveWinRateA: decisiveCount ? round6(winsA / decisiveCount) : null,
    minConsistency,
    gatePass: total > 0 && consistencyRate >= minConsistency,
    details,
  };
}

// Single-variable component / harness ablation gate (anti-HarnessTax, BEL-530).
// Fix model + corpus and toggle ONE prompt/harness/skill change at a time.
function evaluateHarnessAblation(baseline, candidate, opts) {
  const maxCostRatio = (opts && typeof opts.maxCostRatio === 'number') ? opts.maxCostRatio : 1.5;
  const minGainPp = (opts && typeof opts.minPassPowKGainPp === 'number') ? opts.minPassPowKGainPp : 5;
  const highGainOverridePp = (opts && typeof opts.highGainOverridePp === 'number') ? opts.highGainOverridePp : 10;

  if (!baseline || !candidate || typeof baseline.passPowK !== 'number' || typeof candidate.passPowK !== 'number') {
    throw new Error('evaluateHarnessAblation requires numeric passPowK on baseline and candidate');
  }
  const deltaPassPowKPp = round6((candidate.passPowK - baseline.passPowK) * 100);
  const deltaScorePp = (typeof baseline.score === 'number' && typeof candidate.score === 'number')
    ? round6((candidate.score - baseline.score) * 100)
    : null;
  const costRatio = (typeof baseline.costUsd === 'number' && baseline.costUsd > 0 && typeof candidate.costUsd === 'number')
    ? round6(candidate.costUsd / baseline.costUsd)
    : null;
  const latencyRatio = (typeof baseline.latencyMs === 'number' && baseline.latencyMs > 0 && typeof candidate.latencyMs === 'number')
    ? round6(candidate.latencyMs / baseline.latencyMs)
    : null;

  let verdict;
  let reason;
  if (deltaPassPowKPp < 0) {
    verdict = 'reject_regression';
    reason = `Pass^k regressed by ${deltaPassPowKPp} pp`;
  } else if (costRatio !== null && costRatio > maxCostRatio && deltaPassPowKPp < minGainPp) {
    verdict = 'reject_harness_tax';
    reason = `Cost ratio ${costRatio}x exceeds ${maxCostRatio}x while Pass^k gain (${deltaPassPowKPp} pp) is below ${minGainPp} pp`;
  } else if (costRatio !== null && costRatio < 0.85 && deltaPassPowKPp >= 0) {
    verdict = 'adopt_cost_win';
    reason = `Cut cost to ${costRatio}x with non-negative Pass^k delta (${deltaPassPowKPp} pp)`;
  } else if (deltaPassPowKPp >= highGainOverridePp || (deltaPassPowKPp >= minGainPp && (costRatio === null || costRatio <= maxCostRatio))) {
    verdict = 'adopt';
    reason = `Net Pass^k gain +${deltaPassPowKPp} pp within acceptable cost ratio (${costRatio === null ? 'n/a' : costRatio + 'x'})`;
  } else {
    verdict = 'park_marginal';
    reason = `Marginal Pass^k gain (+${deltaPassPowKPp} pp < ${minGainPp} pp); avoid adding harness maintenance debt`;
  }

  return {
    verdict,
    reason,
    deltaPassPowKPp,
    deltaScorePp,
    costRatio,
    latencyRatio,
    thresholds: { maxCostRatio, minPassPowKGainPp: minGainPp, highGainOverridePp },
  };
}

// ─── BEL-543: Effective Cost per Clean Unit, Harness Spec & Behavioral Regressions ───

const DEEPSEEK_FLASH_RATES = Object.freeze({
  off_peak: Object.freeze({ inputMissUsd: 0.15, inputCacheHitUsd: 0.003, outputUsd: 0.60 }),
  peak: Object.freeze({ inputMissUsd: 0.30, inputCacheHitUsd: 0.006, outputUsd: 1.20 }),
});

const REQUIRED_HARNESS_FIELDS = Object.freeze([
  'endpointHost', 'model', 'stream', 'maxTokens', 'reasoningParams',
  'concurrency', 'retryBudget', 'pricingWindow',
]);

const ALLOWED_PRICING_WINDOWS = new Set(['off_peak', 'peak', 'flat', 'local_free']);

function computeEffectiveCostPerCleanUnit(params) {
  if (!params || typeof params !== 'object') {
    throw new Error('computeEffectiveCostPerCleanUnit requires params object');
  }
  const pricingWindow = params.pricingWindow || 'off_peak';
  if (!ALLOWED_PRICING_WINDOWS.has(pricingWindow)) {
    throw new Error('Invalid pricingWindow: ' + pricingWindow);
  }
  const rates = params.ratesPer1M
    || (pricingWindow === 'local_free'
      ? { inputMissUsd: 0, inputCacheHitUsd: 0, outputUsd: 0 }
      : (DEEPSEEK_FLASH_RATES[pricingWindow] || DEEPSEEK_FLASH_RATES.off_peak));

  const promptTokens = Math.max(0, Number(params.promptTokens || 0));
  const cacheHitTokens = Math.min(promptTokens, Math.max(0, Number(params.cacheHitTokens || 0)));
  const cacheMissTokens = Math.max(0, promptTokens - cacheHitTokens);
  const completionTokens = Math.max(0, Number(params.completionTokens || 0));
  const totalAttempts = Math.max(1, Number(params.totalAttempts || 1));
  const cleanPassedAttempts = Math.min(totalAttempts, Math.max(0, Number(params.cleanPassedAttempts != null ? params.cleanPassedAttempts : totalAttempts)));
  const totalSourceChars = Math.max(0, Number(params.totalSourceChars || 0));
  const cleanSourceChars = Math.min(totalSourceChars, Math.max(0, Number(params.cleanSourceChars != null ? params.cleanSourceChars : Math.round(totalSourceChars * (cleanPassedAttempts / totalAttempts)))));

  const rawCostUsd =
    (cacheMissTokens / 1e6) * rates.inputMissUsd +
    (cacheHitTokens / 1e6) * rates.inputCacheHitUsd +
    (completionTokens / 1e6) * rates.outputUsd;

  const noCacheInCost = (promptTokens / 1e6) * rates.inputMissUsd;
  const actualInCost = (cacheMissTokens / 1e6) * rates.inputMissUsd + (cacheHitTokens / 1e6) * rates.inputCacheHitUsd;
  const cacheSavingsUsd = Math.max(0, noCacheInCost - actualInCost);
  const cacheHitRatePct = promptTokens > 0 ? Math.round((cacheHitTokens / promptTokens) * 1000) / 10 : 0;

  const cleanPassRate = cleanPassedAttempts / totalAttempts;
  const wastedSpendUsd = params.wastedSpendUsd !== undefined
    ? Math.max(0, Math.min(rawCostUsd, Number(params.wastedSpendUsd)))
    : rawCostUsd * (1 - cleanPassRate);
  const wastedSpendRatioPct = rawCostUsd > 0 ? Math.round((wastedSpendUsd / rawCostUsd) * 1000) / 10 : 0;

  const effectiveCostPer10kCleanCharsUsd = cleanSourceChars > 0
    ? round6((rawCostUsd / cleanSourceChars) * 10000) : null;
  const effectiveCostPer1kCleanCardsUsd = cleanPassedAttempts > 0
    ? round6((rawCostUsd / cleanPassedAttempts) * 1000) : null;

  return {
    pricingWindow,
    ratesPer1M: Object.assign({}, rates),
    promptTokens,
    cacheHitTokens,
    cacheMissTokens,
    completionTokens,
    cacheHitRatePct,
    totalAttempts,
    cleanPassedAttempts,
    cleanPassRatePct: Math.round(cleanPassRate * 1000) / 10,
    rawCostUsd: round6(rawCostUsd),
    cacheSavingsUsd: round6(cacheSavingsUsd),
    wastedSpendUsd: round6(wastedSpendUsd),
    wastedSpendRatioPct,
    effectiveCostPer10kCleanCharsUsd,
    effectiveCostPer1kCleanCardsUsd,
  };
}

function validateHarnessSpec(spec) {
  const missingFields = [];
  const invalidFields = [];
  if (!spec || typeof spec !== 'object') {
    return { pass: false, missingFields: REQUIRED_HARNESS_FIELDS.slice(), invalidFields: [] };
  }
  for (const field of REQUIRED_HARNESS_FIELDS) {
    if (spec[field] === undefined || spec[field] === null || spec[field] === '') {
      missingFields.push(field);
    }
  }
  if (spec.stream !== undefined && typeof spec.stream !== 'boolean') invalidFields.push('stream');
  if (spec.maxTokens !== undefined && (!Number.isInteger(spec.maxTokens) || spec.maxTokens <= 0)) invalidFields.push('maxTokens');
  if (spec.concurrency !== undefined && (!Number.isInteger(spec.concurrency) || spec.concurrency <= 0)) invalidFields.push('concurrency');
  if (spec.retryBudget !== undefined && (!Number.isInteger(spec.retryBudget) || spec.retryBudget < 0)) invalidFields.push('retryBudget');
  if (spec.pricingWindow !== undefined && !ALLOWED_PRICING_WINDOWS.has(spec.pricingWindow)) invalidFields.push('pricingWindow');
  return { pass: missingFields.length === 0 && invalidFields.length === 0, missingFields, invalidFields };
}

const THINK_OR_META_RE = /<\/?think>|<\/?glossary>|^(?:here(?:'s|\s+is)\s+the\s+translation|translation\s*:|\u8bd1\u6587\s*[\uff1a:])/i;
const CJK_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;

function maxExpansionFor(src, out) {
  const sCjk = CJK_RE.test(src);
  const oCjk = CJK_RE.test(out);
  if (sCjk && !oCjk) return 4.8;
  if (!sCjk && oCjk) return 2.0;
  return 2.5;
}

function auditBehavioralRegressions(samples) {
  const list = Array.isArray(samples) ? samples : [];
  let protocolTagLeakCount = 0;
  let emptyOrTruncatedCount = 0;
  let lengthBlowupCount = 0;
  let errorCount = 0;
  let cleanSamples = 0;
  let totalCostUsd = 0;
  let wastedCostUsd = 0;
  const flagged = [];

  for (let i = 0; i < list.length; i++) {
    const s = list[i] || {};
    const id = s.id || ('sample_' + (i + 1));
    const contract = String(s.contract || 'P_PAGE');
    const src = String(s.sourceText || '').trim();
    const out = String(s.outputText || '').trim();
    const cost = Math.max(0, Number(s.costUsd || 0));
    totalCostUsd += cost;

    const reasons = [];
    if (s.error) { errorCount++; reasons.push('error'); }
    if (!out || String(s.finishReason || '').toLowerCase() === 'length') {
      emptyOrTruncatedCount++;
      reasons.push(!out ? 'empty_output' : 'finish_reason_length');
    }

    let protoBad = false;
    if (s.hadThinkLeak === true || (out && THINK_OR_META_RE.test(out))) protoBad = true;
    if (!protoBad && out && (contract === 'P_SEG_PROMPT' || contract === 'BM_LEARN')) {
      try {
        const cleaned = out.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
        const parsed = JSON.parse(cleaned);
        if (!parsed || typeof parsed !== 'object') protoBad = true;
      } catch (_) { protoBad = true; }
    }
    if (!protoBad && out && contract === 'P_CORRECT') {
      if (!/(?:^|\n)T\s*[:\uff1a]/m.test(out) || !/(?:^|\n)X\s*[:\uff1a]/m.test(out)) protoBad = true;
    }
    if (protoBad) { protocolTagLeakCount++; reasons.push('protocol_tag_leak'); }

    if (contract === 'P_PAGE' && src.length >= 16 && out.length > 0) {
      const limit = maxExpansionFor(src, out);
      if (out.length / src.length > limit) {
        lengthBlowupCount++;
        reasons.push('length_blowup');
      }
    }

    if (reasons.length === 0) cleanSamples++;
    else { wastedCostUsd += cost; flagged.push({ id, reasons }); }
  }

  const totalSamples = list.length;
  const wastedCallCount = totalSamples - cleanSamples;
  return {
    totalSamples,
    cleanSamples,
    errorCount,
    protocolTagLeakCount,
    emptyOrTruncatedCount,
    lengthBlowupCount,
    wastedCallCount,
    wastedCallRatioPct: totalSamples > 0 ? Math.round((wastedCallCount / totalSamples) * 1000) / 10 : 0,
    wastedSpendRatioPct: totalCostUsd > 0 ? Math.round((wastedCostUsd / totalCostUsd) * 1000) / 10 : 0,
    regressionFree: wastedCallCount === 0,
    flagged,
  };
}

module.exports = {
  DIMS,
  judgeSample,
  aggregateItem,
  aggregateRun,
  checkMinStability,
  populationStd,
  wilson,
  requiredSamples,
  sessionSnowballRisk,
  auditJudgeBidirectional,
  aggregatePairwiseSwap,
  evaluateHarnessAblation,
  DEEPSEEK_FLASH_RATES,
  REQUIRED_HARNESS_FIELDS,
  computeEffectiveCostPerCleanUnit,
  validateHarnessSpec,
  auditBehavioralRegressions,
};
