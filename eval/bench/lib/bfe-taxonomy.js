'use strict';
// eval/bench/lib/bfe-taxonomy.js — Clean-room structural band metadata validator
// for BM-Bench (BEL-579).
//
// Compliance boundary:
//   Conceptual taxonomy inspired by Benchmarks' First Exam (BFE 1.1, arXiv:2612.02337).
//   Because the BFE 1.1 paper text and figures are licensed under CC BY-NC-SA 4.0,
//   all definitions and labels in BM-Bench are written clean-room in our own words
//   with academic citation only — zero verbatim prose or figures copied.

const VALID_ANSWER_STATUS = new Set(['known-before-run', 'unknown-before-run']);
const VALID_SCOPE_BANDS = new Set([
  'band-1-static-known',    // L0-L2: static lookup, quiz, or hard single-answer problems
  'band-2-live-env',        // L3-L5: live runtime/device/browser environments & real workflows
  'band-3-evaluator-meta',  // L6-L8: grader verification, contamination audits, bounded self-improvement
  'band-4-open-unknown',    // L9-L12: open problems / future events whose answers do not exist pre-run
]);
const VALID_VERIFIER_MODALITIES = new Set([
  'binary-rules',
  'deterministic-code',
  'dual-blind-llm',
  'acoustic-probe',
  'human-blind-audit',
  'hybrid',
]);
const LEVEL_RANGE_RE = /^L(?:[0-9]|1[0-2])(?:-L(?:[0-9]|1[0-2]))?$/;

const BAND_EXPECTED_LEVELS = {
  'band-1-static-known': [0, 2],
  'band-2-live-env': [3, 5],
  'band-3-evaluator-meta': [6, 8],
  'band-4-open-unknown': [9, 12],
};

function parseLevelBounds(levelRange) {
  if (typeof levelRange !== 'string' || !LEVEL_RANGE_RE.test(levelRange)) return null;
  const parts = levelRange.split('-').map((p) => Number(p.slice(1)));
  const lo = parts[0];
  const hi = parts.length === 2 ? parts[1] : parts[0];
  if (hi < lo) return null;
  return [lo, hi];
}

function validateBfeTag(tag, label = 'bfe') {
  const errors = [];
  if (!tag || typeof tag !== 'object' || Array.isArray(tag)) {
    return [`${label}: must be an object`];
  }
  if (!VALID_ANSWER_STATUS.has(tag.answerStatus)) {
    errors.push(`${label}: invalid answerStatus "${tag.answerStatus}"`);
  }
  if (!VALID_SCOPE_BANDS.has(tag.taskScopeBand)) {
    errors.push(`${label}: invalid taskScopeBand "${tag.taskScopeBand}"`);
  }
  const bounds = parseLevelBounds(tag.levelRange);
  if (!bounds) {
    errors.push(`${label}: invalid levelRange "${tag.levelRange}"`);
  } else if (VALID_SCOPE_BANDS.has(tag.taskScopeBand)) {
    const [bandLo, bandHi] = BAND_EXPECTED_LEVELS[tag.taskScopeBand];
    if (bounds[0] < bandLo || bounds[1] > bandHi) {
      errors.push(`${label}: levelRange "${tag.levelRange}" outside ${tag.taskScopeBand} (L${bandLo}-L${bandHi})`);
    }
  }
  if (tag.taskScopeBand === 'band-4-open-unknown' && tag.answerStatus !== 'unknown-before-run') {
    errors.push(`${label}: band-4-open-unknown requires answerStatus="unknown-before-run"`);
  }
  if (tag.taskScopeBand && tag.taskScopeBand !== 'band-4-open-unknown' && tag.answerStatus === 'unknown-before-run') {
    errors.push(`${label}: ${tag.taskScopeBand} cannot have answerStatus="unknown-before-run"`);
  }
  if (!VALID_VERIFIER_MODALITIES.has(tag.verifierModality)) {
    errors.push(`${label}: invalid verifierModality "${tag.verifierModality}"`);
  }
  if (typeof tag.knownCutoff !== 'string' || !tag.knownCutoff.trim()) {
    errors.push(`${label}: knownCutoff must be a non-empty string`);
  }
  return errors;
}

function validateBfeTaxonomyLedger(doc) {
  const errors = [];
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return ['bfe-taxonomy: must be an object'];
  }
  if (doc.schema !== 'belliedmonkey.bm-bench-bfe-taxonomy.v1') {
    errors.push('bfe-taxonomy: invalid schema');
  }
  if (!doc.cleanRoomNotice || !/CC BY-NC-SA 4\.0/i.test(doc.cleanRoomNotice) || !/2612\.02337/.test(doc.cleanRoomNotice)) {
    errors.push('bfe-taxonomy: cleanRoomNotice must cite arXiv:2612.02337 and note CC BY-NC-SA 4.0 clean-room boundary');
  }
  if (doc.compositeScore !== null) {
    errors.push('bfe-taxonomy: compositeScore must remain null');
  }
  if (!Array.isArray(doc.tracks) || doc.tracks.length === 0) {
    errors.push('bfe-taxonomy: tracks must be a non-empty array');
  } else {
    const seen = new Set();
    for (const t of doc.tracks) {
      const id = t && t.trackId ? t.trackId : '(missing)';
      if (seen.has(id)) errors.push(`bfe-taxonomy: duplicate trackId "${id}"`);
      seen.add(id);
      if (!t.suite || !t.scoredOutcome || !t.evaluatorKnowledge || !t.verifierProcedure || !t.bandRationale) {
        errors.push(`bfe-taxonomy: track "${id}" missing required clean-room card fields`);
      }
      errors.push(...validateBfeTag(t.bfe, `bfe-taxonomy.tracks[${id}].bfe`));
    }
  }
  if (!doc.bandSummary || typeof doc.bandSummary !== 'object') {
    errors.push('bfe-taxonomy: missing bandSummary');
  } else {
    const counted = {
      'band-1-static-known': 0,
      'band-2-live-env': 0,
      'band-3-evaluator-meta': 0,
      'band-4-open-unknown': 0,
    };
    for (const t of (doc.tracks || [])) {
      if (t && t.bfe && Object.prototype.hasOwnProperty.call(counted, t.bfe.taskScopeBand)) {
        counted[t.bfe.taskScopeBand] += 1;
      }
    }
    for (const [k, v] of Object.entries(counted)) {
      if (doc.bandSummary[k] !== v) {
        errors.push(`bfe-taxonomy: bandSummary.${k}=${doc.bandSummary[k]} != actual ${v}`);
      }
    }
  }
  return errors;
}

module.exports = {
  VALID_ANSWER_STATUS,
  VALID_SCOPE_BANDS,
  VALID_VERIFIER_MODALITIES,
  BAND_EXPECTED_LEVELS,
  parseLevelBounds,
  validateBfeTag,
  validateBfeTaxonomyLedger,
};
