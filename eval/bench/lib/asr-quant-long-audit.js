'use strict';
// eval/bench/lib/asr-quant-long-audit.js — BEL-574 量化口音边缘回归审计与长音频漂移/内存扩展门禁
//
// 纯离线、零依赖（仅复用仓库内 `asr-adversarial-audit.js` 与 `repetition-loop-guard.js`）：
//   1. Accent-Margin Quantization Stress Audit（VibeASR.cpp#7 教训）：
//      对量化/蒸馏 ASR 分别核算「标准口音（如 zh-CN / en-US）」与「边缘口音/方言（如 zh-TW / 地方口音）」的误差变化；
//      即使标准口音退化被控制在 +1.0 pp 以内，只要任意边缘口音相对劣化 >= 2.0x 或绝对上升 >= +10.0 pp，
//      门禁立即判 FAIL 并显式标记 `maskedByStandardAggregate = true`，防止总体均分掩盖长尾口音崩塌。
//   2. Long-Duration Feature-Drift & Memory Scaling Gate（VibeASR.cpp#6 教训）：
//      对照短音频（<=20s）与长音频（60s / 300s）四维不变量：
//        (a) 编码特征余弦相似度漂移（cosine < minFeatureCosine）；
//        (b) 长短句 WER/CER 退化（>= +10 pp 或 >= 2.0x）；
//        (c) 内存 RSS / phys_footprint 绝对上限与超线性扩展倍率（防 5 分钟 66 GB RSS 失控）；
//        (d) 复读循环或输出长度膨胀失控（经 `repetition-loop-guard.js` 判定）。

const { tokenizeScriptUnits } = require('./asr-adversarial-audit.js');
const { detectRepetitionLoop, sanitizeRepeatedText } = require('./repetition-loop-guard.js');
const { editDistanceDetailed } = require('./meeteval-speaker-metrics.js');

function round2(v) {
  return Math.round(v * 100) / 100;
}

function round4(v) {
  return Math.round(v * 10000) / 10000;
}

function computeCorpusErrorPct(items) {
  const list = Array.isArray(items) ? items : [];
  let totalRef = 0;
  let totalEdits = 0;
  for (const item of list) {
    const lang = item && item.lang;
    const refUnits = tokenizeScriptUnits(item && item.ref, lang);
    const hypUnits = tokenizeScriptUnits(item && item.hyp, lang);
    totalRef += refUnits.length;
    totalEdits += editDistanceDetailed(refUnits, hypUnits).distance;
  }
  if (totalRef === 0) return totalEdits > 0 ? 100 : 0;
  return round2((totalEdits / totalRef) * 100);
}

function summarizeAccentSlice(slice, opts) {
  const maxRatio = opts.maxMarginRatio;
  const maxDeltaPp = opts.maxMarginDeltaPp;
  const ratioMinDeltaPp = opts.ratioMinDeltaPp;
  const baselineErrPct = Number(slice.baselineErrPct);
  const candidateErrPct = Number(slice.candidateErrPct);
  if (!Number.isFinite(baselineErrPct) || !Number.isFinite(candidateErrPct) || baselineErrPct < 0 || candidateErrPct < 0) {
    throw new RangeError(`Invalid error percentages in slice ${slice.id || 'unknown'}`);
  }
  const deltaPp = round2(candidateErrPct - baselineErrPct);
  const ratio = baselineErrPct > 0
    ? round4(candidateErrPct / baselineErrPct)
    : (candidateErrPct > 0 ? Infinity : 1.0);
  const ratioBreach = baselineErrPct > 0
    ? ratio >= maxRatio
    : (candidateErrPct >= ratioMinDeltaPp);
  const deltaBreach = deltaPp >= maxDeltaPp;
  const pass = !ratioBreach && !deltaBreach;
  const reasons = [];
  if (ratioBreach) reasons.push(`margin_ratio_breach:${ratio}x>=${maxRatio}x`);
  if (deltaBreach) reasons.push(`margin_delta_breach:+${deltaPp}pp>=+${maxDeltaPp}pp`);
  return {
    id: String(slice.id || 'margin'),
    label: slice.label ? String(slice.label) : String(slice.id || 'margin'),
    baselineErrPct: round2(baselineErrPct),
    candidateErrPct: round2(candidateErrPct),
    deltaPp,
    ratio,
    ratioBreach,
    deltaBreach,
    pass,
    reasons,
  };
}

// Accent-Margin Quantization Stress Audit (VibeASR.cpp#7)
// Accepts either:
//   - Pre-aggregated metrics: { standard: { id?, baselineErrPct, candidateErrPct }, margins: [{ id, baselineErrPct, candidateErrPct }, ...] }
//   - Raw paired utterances:  { standardItems: [{ lang, ref, baselineHyp, candidateHyp }], marginItems: [{ accent, lang, ref, baselineHyp, candidateHyp }] }
function auditAccentMarginQuantization(input, opts) {
  const cfg = opts || {};
  const maxStandardDeltaPp = typeof cfg.maxStandardDeltaPp === 'number' ? cfg.maxStandardDeltaPp : 1.0;
  const maxMarginRatio = typeof cfg.maxMarginRatio === 'number' ? cfg.maxMarginRatio : 2.0;
  const maxMarginDeltaPp = typeof cfg.maxMarginDeltaPp === 'number' ? cfg.maxMarginDeltaPp : 10.0;
  const ratioMinDeltaPp = typeof cfg.ratioMinDeltaPp === 'number' ? cfg.ratioMinDeltaPp : 2.0;

  let stdSlice = input && input.standard;
  if (!stdSlice && Array.isArray(input && input.standardItems)) {
    stdSlice = {
      id: 'standard',
      baselineErrPct: computeCorpusErrorPct(input.standardItems.map((x) => ({ lang: x.lang, ref: x.ref, hyp: x.baselineHyp }))),
      candidateErrPct: computeCorpusErrorPct(input.standardItems.map((x) => ({ lang: x.lang, ref: x.ref, hyp: x.candidateHyp }))),
    };
  }
  if (!stdSlice) {
    throw new TypeError('auditAccentMarginQuantization requires standard metrics or standardItems');
  }

  let marginSlices = [];
  if (Array.isArray(input && input.margins)) {
    marginSlices = input.margins;
  } else if (input && input.margin) {
    marginSlices = [input.margin];
  } else if (Array.isArray(input && input.marginItems)) {
    const groups = new Map();
    for (const row of input.marginItems) {
      const key = String(row.accent || row.lang || 'margin');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    for (const [accent, rows] of groups.entries()) {
      marginSlices.push({
        id: accent,
        baselineErrPct: computeCorpusErrorPct(rows.map((x) => ({ lang: x.lang, ref: x.ref, hyp: x.baselineHyp }))),
        candidateErrPct: computeCorpusErrorPct(rows.map((x) => ({ lang: x.lang, ref: x.ref, hyp: x.candidateHyp }))),
      });
    }
  }

  if (marginSlices.length === 0) {
    throw new TypeError('auditAccentMarginQuantization requires at least one margin accent slice');
  }

  const stdBase = Number(stdSlice.baselineErrPct);
  const stdCand = Number(stdSlice.candidateErrPct);
  const stdDeltaPp = round2(stdCand - stdBase);
  const stdRatio = stdBase > 0 ? round4(stdCand / stdBase) : (stdCand > 0 ? Infinity : 1.0);
  const standardWithinBudget = stdDeltaPp <= maxStandardDeltaPp;

  const margins = marginSlices.map((m) => {
    const res = summarizeAccentSlice(m, { maxMarginRatio, maxMarginDeltaPp, ratioMinDeltaPp });
    return {
      ...res,
      maskedByStandard: standardWithinBudget && !res.pass,
    };
  });

  const failedMargins = margins.filter((m) => !m.pass);
  const maskedByStandardAggregate = standardWithinBudget && failedMargins.length > 0;
  const reasons = [];
  if (!standardWithinBudget) {
    reasons.push(`standard_accent_regression:+${stdDeltaPp}pp>+${maxStandardDeltaPp}pp`);
  }
  for (const fm of failedMargins) {
    reasons.push(`${fm.id}:${fm.reasons.join(',')}`);
  }

  return {
    pass: standardWithinBudget && failedMargins.length === 0,
    standard: {
      id: String(stdSlice.id || 'standard'),
      baselineErrPct: round2(stdBase),
      candidateErrPct: round2(stdCand),
      deltaPp: stdDeltaPp,
      ratio: stdRatio,
      withinBudget: standardWithinBudget,
      maxStandardDeltaPp,
    },
    margins,
    failedMargins,
    maskedByStandardAggregate,
    reasons,
  };
}

function computeCosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) {
    return null;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = Number(a[i]);
    const y = Number(b[i]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA <= 0 || normB <= 0) return null;
  const cos = dot / Math.sqrt(normA * normB);
  return round4(Math.max(-1, Math.min(1, cos)));
}

function durationBucketOf(sec) {
  if (sec <= 20) return '<=20s';
  if (sec <= 90) return '60s';
  if (sec <= 360) return '300s';
  return '>360s';
}

function effectiveMemoryMb(run) {
  if (run && typeof run.peakFootprintMb === 'number' && Number.isFinite(run.peakFootprintMb)) {
    return run.peakFootprintMb;
  }
  if (run && typeof run.peakRssMb === 'number' && Number.isFinite(run.peakRssMb)) {
    return run.peakRssMb;
  }
  return null;
}

// Long-Duration Feature-Drift & Memory Scaling Gate (VibeASR.cpp#6)
function evaluateLongDurationScalingGate(input, opts) {
  const cfg = opts || {};
  const shortMaxSec = typeof cfg.shortMaxSec === 'number' ? cfg.shortMaxSec : 20;
  const minFeatureCosine = typeof cfg.minFeatureCosine === 'number' ? cfg.minFeatureCosine : 0.95;
  const maxWerDriftPp = typeof cfg.maxWerDriftPp === 'number' ? cfg.maxWerDriftPp : 10.0;
  const maxWerDriftRatio = typeof cfg.maxWerDriftRatio === 'number' ? cfg.maxWerDriftRatio : 2.0;
  const maxMemoryMb = typeof cfg.maxMemoryMb === 'number' ? cfg.maxMemoryMb : 2048;
  const maxMemoryMultiplier = typeof cfg.maxMemoryMultiplier === 'number' ? cfg.maxMemoryMultiplier : 2.5;
  const maxExpansionRatio = typeof cfg.maxExpansionRatio === 'number' ? cfg.maxExpansionRatio : 1.8;

  const shortRuns = Array.isArray(input && input.shortRuns) ? input.shortRuns : [];
  const longRuns = Array.isArray(input && input.longRuns) ? input.longRuns : [];
  if (shortRuns.length === 0 || longRuns.length === 0) {
    throw new TypeError('evaluateLongDurationScalingGate requires non-empty shortRuns and longRuns');
  }

  for (const r of shortRuns) {
    if (typeof r.durationSec !== 'number' || r.durationSec > shortMaxSec) {
      throw new RangeError(`shortRun ${r.id || ''} exceeds shortMaxSec=${shortMaxSec}`);
    }
  }

  const shortErrs = shortRuns.map((r) => Number(r.errorPct)).filter(Number.isFinite);
  const shortMeanErrPct = shortErrs.length > 0
    ? round2(shortErrs.reduce((a, b) => a + b, 0) / shortErrs.length)
    : 0;
  const shortMems = shortRuns.map(effectiveMemoryMb).filter((v) => v !== null);
  const shortPeakMemMb = shortMems.length > 0 ? round2(Math.max(...shortMems)) : null;

  const longResults = [];
  const byDurationBucket = {};
  const failedAxes = new Set();
  const reasons = [];

  for (const run of longRuns) {
    const id = String(run.id || `long_${run.durationSec}s`);
    const durationSec = Number(run.durationSec);
    const bucket = durationBucketOf(durationSec);
    const itemReasons = [];

    // 1) Feature cosine drift
    let featureCosine = null;
    if (typeof run.featureCosine === 'number' && Number.isFinite(run.featureCosine)) {
      featureCosine = round4(run.featureCosine);
    } else if (Array.isArray(run.featureVector) && Array.isArray(run.refFeatureVector)) {
      featureCosine = computeCosineSimilarity(run.featureVector, run.refFeatureVector);
    }
    const cosineFail = featureCosine !== null && featureCosine < minFeatureCosine;
    if (cosineFail) {
      failedAxes.add('feature_cosine_drift');
      itemReasons.push(`feature_cosine_drift:${featureCosine}<${minFeatureCosine}`);
    }

    // 2) Long vs short WER/CER drift
    const errPct = typeof run.errorPct === 'number' && Number.isFinite(run.errorPct) ? round2(run.errorPct) : null;
    let werDeltaPp = null;
    let werRatio = null;
    let werFail = false;
    if (errPct !== null) {
      werDeltaPp = round2(errPct - shortMeanErrPct);
      werRatio = shortMeanErrPct > 0 ? round4(errPct / shortMeanErrPct) : (errPct > 0 ? Infinity : 1.0);
      const ratioFail = shortMeanErrPct >= 1.0 && werRatio >= maxWerDriftRatio;
      const deltaFail = werDeltaPp >= maxWerDriftPp;
      werFail = ratioFail || deltaFail;
      if (werFail) {
        failedAxes.add('long_wer_drift');
        itemReasons.push(`long_wer_drift:+${werDeltaPp}pp(${werRatio}x)`);
      }
    }

    // 3) Memory cap & scaling multiplier
    const memMb = effectiveMemoryMb(run);
    let memMultiplier = null;
    let memFail = false;
    if (memMb !== null) {
      if (shortPeakMemMb !== null && shortPeakMemMb > 0) {
        memMultiplier = round4(memMb / shortPeakMemMb);
      }
      if (memMb > maxMemoryMb) {
        memFail = true;
        failedAxes.add('memory_cap_exceeded');
        itemReasons.push(`memory_cap_exceeded:${round2(memMb)}MB>${maxMemoryMb}MB`);
      }
      if (memMultiplier !== null && memMultiplier > maxMemoryMultiplier) {
        memFail = true;
        failedAxes.add('memory_scaling_blowup');
        itemReasons.push(`memory_scaling_blowup:${memMultiplier}x>${maxMemoryMultiplier}x`);
      }
    }

    // 4) Repetition loop or runaway expansion blowup
    let loopMatch = null;
    if (Array.isArray(run.tokens) && run.tokens.length > 0) {
      loopMatch = detectRepetitionLoop(run.tokens);
    }
    if (!loopMatch && typeof run.text === 'string' && run.text.length > 0) {
      const san = sanitizeRepeatedText(run.text, { lang: run.lang });
      if (san.truncated) loopMatch = san.match;
    }
    let expansionRatio = null;
    if (typeof run.expectedChars === 'number' && run.expectedChars > 0 && typeof run.text === 'string') {
      expansionRatio = round4(run.text.trim().length / run.expectedChars);
    }
    const repFail = Boolean(loopMatch) || (expansionRatio !== null && expansionRatio > maxExpansionRatio);
    if (repFail) {
      failedAxes.add('repetition_blowup');
      if (loopMatch) {
        itemReasons.push(`repetition_loop:p${loopMatch.period}x${loopMatch.repeatCount}`);
      }
      if (expansionRatio !== null && expansionRatio > maxExpansionRatio) {
        itemReasons.push(`output_expansion:${expansionRatio}x>${maxExpansionRatio}x`);
      }
    }

    const itemPass = itemReasons.length === 0;
    if (!itemPass) {
      reasons.push(`${id}(${bucket}):${itemReasons.join(';')}`);
    }

    const entry = {
      id,
      durationSec,
      bucket,
      pass: itemPass,
      featureCosine,
      cosineFail,
      errorPct: errPct,
      werDeltaPp,
      werRatio,
      werFail,
      memoryMb: memMb !== null ? round2(memMb) : null,
      memoryMultiplier: memMultiplier,
      memFail,
      repetitionLoop: loopMatch,
      expansionRatio,
      repFail,
      reasons: itemReasons,
    };
    longResults.push(entry);

    if (!byDurationBucket[bucket]) {
      byDurationBucket[bucket] = { count: 0, passCount: 0, failCount: 0, maxMemoryMb: null, minFeatureCosine: null, maxErrorPct: null };
    }
    const b = byDurationBucket[bucket];
    b.count += 1;
    if (itemPass) b.passCount += 1; else b.failCount += 1;
    if (memMb !== null) b.maxMemoryMb = b.maxMemoryMb === null ? round2(memMb) : Math.max(b.maxMemoryMb, round2(memMb));
    if (featureCosine !== null) b.minFeatureCosine = b.minFeatureCosine === null ? featureCosine : Math.min(b.minFeatureCosine, featureCosine);
    if (errPct !== null) b.maxErrorPct = b.maxErrorPct === null ? errPct : Math.max(b.maxErrorPct, errPct);
  }

  return {
    pass: reasons.length === 0,
    shortBaseline: {
      count: shortRuns.length,
      meanErrorPct: shortMeanErrPct,
      peakMemoryMb: shortPeakMemMb,
    },
    longResults,
    byDurationBucket,
    failedAxes: [...failedAxes].sort(),
    reasons,
  };
}

module.exports = {
  computeCorpusErrorPct,
  auditAccentMarginQuantization,
  computeCosineSimilarity,
  evaluateLongDurationScalingGate,
};
