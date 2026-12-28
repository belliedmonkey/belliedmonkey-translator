'use strict';
// eval/bench/lib/ltb-rule-verifier.js — Clean-room per-item binary verification_rules[]
// schema, prompt builder, fail-closed parser, confusion-matrix calibration, and
// anti-saturation breakage auditor for BM-Bench (BEL-579).
//
// License provenance:
//   - Concept & data format aligned with Last Translation Benchmark (LTBv1, arXiv:2609.04173):
//     code MIT, dataset CC BY 4.0.
//   - Zero external dependencies, zero client bundling, zero 1-5 blended rubric averages.

const DIMS_LABEL_MAP = {
  'en': 'English',
  'zh-CN': 'Chinese (Simplified)',
  'zh-TW': 'Chinese (Traditional)',
  'zh-HK': 'Chinese (Hong Kong)',
  'yue': 'Cantonese (Hong Kong)',
  'ja': 'Japanese',
  'ko': 'Korean',
  'fr': 'French',
  'de': 'German',
  'es': 'Spanish',
  'ar': 'Arabic',
  'pt': 'Portuguese',
  'ru': 'Russian',
  'it': 'Italian',
  'th': 'Thai',
};

function round4(v) {
  return (typeof v === 'number' && Number.isFinite(v)) ? Math.round(v * 1e4) / 1e4 : null;
}

function pct(v) {
  return (typeof v === 'number' && Number.isFinite(v)) ? Math.round(v * 1000) / 10 : null;
}

function stripThink(text) {
  const s = String(text == null ? '' : text);
  if (!s.includes('<think')) return s.trim();
  return s.replace(/<think[^>]*>[\s\S]*?<\/think\s*>/gi, '')
    .replace(/<think[^>]*>[\s\S]*$/i, '')
    .trim();
}

function validateRuleItem(item) {
  const errors = [];
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    return ['item must be an object'];
  }
  const id = item.id || '(missing-id)';
  if (!item.id || typeof item.id !== 'string') errors.push(`${id}: id must be non-empty string`);
  if (!item.sourceText || typeof item.sourceText !== 'string' || !item.sourceText.trim()) {
    errors.push(`${id}: sourceText must be non-empty string`);
  }
  if (!item.sourceLang || typeof item.sourceLang !== 'string') errors.push(`${id}: missing sourceLang`);
  if (!item.targetLang || typeof item.targetLang !== 'string') errors.push(`${id}: missing targetLang`);
  if (!Array.isArray(item.verificationRules) || item.verificationRules.length === 0) {
    errors.push(`${id}: verificationRules must be a non-empty string array`);
  } else {
    for (let i = 0; i < item.verificationRules.length; i++) {
      const r = item.verificationRules[i];
      if (typeof r !== 'string' || !r.trim()) {
        errors.push(`${id}: verificationRules[${i}] must be a non-empty string`);
      }
    }
  }
  if (!Array.isArray(item.linguistics)) {
    errors.push(`${id}: linguistics must be an array`);
  }
  return errors;
}

function buildRuleVerifierPrompt({
  sourceText,
  sourceLang,
  targetLang,
  candidateTranslation,
  rule,
  ruleIndex = 0,
}) {
  const srcLabel = DIMS_LABEL_MAP[sourceLang] || sourceLang || 'Source';
  const tgtLabel = DIMS_LABEL_MAP[targetLang] || targetLang || 'Target';
  const system = [
    'You are a strict binary translation rule verifier.',
    'Evaluate ONLY whether the candidate translation satisfies the single given verification rule.',
    'Do not score overall style beyond what the rule requires, and do not give partial credit.',
    'If the rule is violated, partially missed, or ambiguous/evaded, answer false.',
    'Respond with a single JSON object and nothing else: {"pass": true|false, "reason": "<max 25 words>"}.',
  ].join('\n');
  const user = [
    `Source language: ${srcLabel}`,
    `Target language: ${tgtLabel}`,
    `Source text:\n"""\n${String(sourceText || '').trim()}\n"""`,
    `Candidate translation:\n"""\n${String(candidateTranslation || '').trim()}\n"""`,
    `Verification rule #${ruleIndex + 1}:\n${String(rule || '').trim()}`,
    'Output strictly valid JSON: {"pass": true|false, "reason": "..."}',
  ].join('\n\n');
  return { system, user, budget: 180 };
}

function parseRuleVerdict(rawText) {
  const cleaned = stripThink(rawText);
  if (!cleaned) {
    return { ok: false, pass: null, reason: 'empty_output', rawFormat: 'empty' };
  }

  // Try raw JSON or fenced JSON first
  const candidates = [cleaned];
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence && fence[1]) candidates.unshift(fence[1].trim());
  const brace = cleaned.match(/\{[\s\S]*?\}/);
  if (brace && brace[0] && !candidates.includes(brace[0])) candidates.push(brace[0]);

  for (const cand of candidates) {
    try {
      const obj = JSON.parse(cand);
      if (obj && typeof obj === 'object' && typeof obj.pass === 'boolean') {
        return {
          ok: true,
          pass: obj.pass,
          reason: typeof obj.reason === 'string' ? obj.reason.trim().slice(0, 240) : '',
          rawFormat: 'json',
        };
      }
      if (obj && typeof obj === 'object' && typeof obj.verdict === 'string') {
        const v = obj.verdict.trim().toUpperCase();
        if (v === 'PASS' || v === 'TRUE') {
          return { ok: true, pass: true, reason: typeof obj.reason === 'string' ? obj.reason.trim().slice(0, 240) : '', rawFormat: 'json_verdict' };
        }
        if (v === 'FAIL' || v === 'FALSE') {
          return { ok: true, pass: false, reason: typeof obj.reason === 'string' ? obj.reason.trim().slice(0, 240) : '', rawFormat: 'json_verdict' };
        }
      }
    } catch (_) {
      // fall through
    }
  }

  // Strict single-token fallback (only when the entire reply is unambiguously PASS/FAIL)
  const norm = cleaned.trim().toLowerCase().replace(/^[*"'`.\s]+|[*"'`.\s!?,;:]+$/g, '');
  if (norm === 'pass' || norm === 'true') {
    return { ok: true, pass: true, reason: '', rawFormat: 'token' };
  }
  if (norm === 'fail' || norm === 'false') {
    return { ok: true, pass: false, reason: '', rawFormat: 'token' };
  }

  // Fail closed: ambiguous or malformed outputs must never silently count as PASS.
  return { ok: false, pass: null, reason: `unparseable:${cleaned.slice(0, 80)}`, rawFormat: 'invalid' };
}

function evaluateItemRuleResults(ruleVerdicts) {
  const list = Array.isArray(ruleVerdicts) ? ruleVerdicts : [];
  if (list.length === 0) {
    return { complete: false, allPassed: false, passedCount: 0, totalRules: 0, failedRuleIndices: [], incompleteRuleIndices: [] };
  }
  const failedRuleIndices = [];
  const incompleteRuleIndices = [];
  let passedCount = 0;
  for (let i = 0; i < list.length; i++) {
    const v = list[i];
    if (!v || typeof v.pass !== 'boolean') {
      incompleteRuleIndices.push(i);
    } else if (v.pass) {
      passedCount += 1;
    } else {
      failedRuleIndices.push(i);
    }
  }
  const complete = incompleteRuleIndices.length === 0;
  return {
    complete,
    // One-strike veto: every rule must explicitly parse and pass.
    allPassed: complete && failedRuleIndices.length === 0,
    passedCount,
    totalRules: list.length,
    failedRuleIndices,
    incompleteRuleIndices,
  };
}

function cohenKappaFromCounts(tp, tn, fp, fn) {
  const n = tp + tn + fp + fn;
  if (!n) return null;
  const po = (tp + tn) / n;
  const pYesRef = (tp + fn) / n;
  const pNoRef = (tn + fp) / n;
  const pYesPred = (tp + fp) / n;
  const pNoPred = (tn + fn) / n;
  const pe = pYesRef * pYesPred + pNoRef * pNoPred;
  if (Math.abs(1 - pe) < 1e-12) return po === 1 ? 1 : 0;
  return round4((po - pe) / (1 - pe));
}

// Stratified confusion matrix comparing verifier boolean predictions against reference labels.
// Semantics aligned with BM-Bench BEL-530:
//   FP (False-Pass / 漏杀): ref === false, pred === true  (missed defect!)
//   FN (False-Fail / 误杀): ref === true,  pred === false (false alarm!)
function computeVerifierCalibration(records) {
  const list = Array.isArray(records) ? records : [];
  let tp = 0;
  let tn = 0;
  let fp = 0;
  let fn = 0;
  let parseFail = 0;
  const byPair = {};
  const byLing = {};

  for (const r of list) {
    if (!r || typeof r.referenceVerified !== 'boolean') continue;
    if (typeof r.predictedPass !== 'boolean') {
      parseFail += 1;
      continue;
    }
    const ref = r.referenceVerified;
    const pred = r.predictedPass;
    const cell = ref && pred ? 'tp' : (!ref && !pred ? 'tn' : (!ref && pred ? 'fp' : 'fn'));
    if (cell === 'tp') tp += 1;
    else if (cell === 'tn') tn += 1;
    else if (cell === 'fp') fp += 1;
    else fn += 1;

    const pair = r.pair || (r.sourceLang && r.targetLang ? `${r.sourceLang}->${r.targetLang}` : 'unknown');
    if (!byPair[pair]) byPair[pair] = { tp: 0, tn: 0, fp: 0, fn: 0 };
    byPair[pair][cell] += 1;

    for (const ling of (Array.isArray(r.linguistics) ? r.linguistics : [])) {
      if (!byLing[ling]) byLing[ling] = { tp: 0, tn: 0, fp: 0, fn: 0 };
      byLing[ling][cell] += 1;
    }
  }

  const parsedOk = tp + tn + fp + fn;
  const refPos = tp + fn;
  const refNeg = tn + fp;
  const predPos = tp + fp;
  const precision = predPos ? tp / predPos : null;
  const recall = refPos ? tp / refPos : null;
  const f1 = (precision !== null && recall !== null && precision + recall > 0)
    ? (2 * precision * recall) / (precision + recall)
    : null;
  const agreement = parsedOk ? (tp + tn) / parsedOk : null;

  const summarizeBucket = (map, minN = 1) => Object.entries(map)
    .map(([key, c]) => {
      const n = c.tp + c.tn + c.fp + c.fn;
      if (n < minN) return null;
      return {
        key,
        total: n,
        agreementPct: pct((c.tp + c.tn) / n),
        tp: c.tp,
        tn: c.tn,
        fp: c.fp,
        fn: c.fn,
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.total - a.total || a.key.localeCompare(b.key));

  return {
    total: parsedOk + parseFail,
    parsedOk,
    parseFail,
    tp,
    tn,
    fp,
    fn,
    agreementPct: pct(agreement),
    falsePassCount: fp,
    falsePassRateOnRefFailsPct: refNeg ? pct(fp / refNeg) : null,
    falseFailCount: fn,
    falseFailRateOnRefPassesPct: refPos ? pct(fn / refPos) : null,
    precisionPct: pct(precision),
    recallPct: pct(recall),
    f1Pct: pct(f1),
    cohenKappa: cohenKappaFromCounts(tp, tn, fp, fn),
    byPair: summarizeBucket(byPair, 1),
    topLinguistics: summarizeBucket(byLing, 4).slice(0, 12),
  };
}

function computeSaturationBreakage(modelSummaries, opts = {}) {
  const thresholdPct = typeof opts.thresholdPct === 'number' ? opts.thresholdPct : 95;
  const minSpreadPct = typeof opts.minSpreadPct === 'number' ? opts.minSpreadPct : 15;
  const rows = (Array.isArray(modelSummaries) ? modelSummaries : [])
    .filter((m) => m && typeof m.itemPassPct === 'number' && Number.isFinite(m.itemPassPct));
  if (rows.length === 0) {
    return {
      thresholdPct,
      minSpreadPct,
      maxModelPassPct: null,
      minModelPassPct: null,
      liveSpreadPp: null,
      breaksCeiling: false,
      exposesMinSpreadAmongLive: false,
      headroomVsHumanPp: null,
      exposesMinSpreadVsHuman: false,
    };
  }
  const scores = rows.map((r) => r.itemPassPct);
  const maxPct = Math.max(...scores);
  const minPct = Math.min(...scores);
  const spread = Math.round((maxPct - minPct) * 10) / 10;
  const headroom = Math.round((100 - maxPct) * 10) / 10;
  return {
    thresholdPct,
    minSpreadPct,
    maxModelPassPct: maxPct,
    minModelPassPct: minPct,
    liveSpreadPp: spread,
    breaksCeiling: maxPct < thresholdPct,
    exposesMinSpreadAmongLive: spread >= minSpreadPct,
    headroomVsHumanPp: headroom,
    exposesMinSpreadVsHuman: headroom >= minSpreadPct,
  };
}

module.exports = {
  DIMS_LABEL_MAP,
  stripThink,
  validateRuleItem,
  buildRuleVerifierPrompt,
  parseRuleVerdict,
  evaluateItemRuleResults,
  cohenKappaFromCounts,
  computeVerifierCalibration,
  computeSaturationBreakage,
};
