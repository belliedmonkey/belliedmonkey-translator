'use strict';
// docs/qa/checks/verified-retry.js — BEL-542: Deterministic-verified bounded 1-retry
// vs real-time Pass^k first-try separation.
//
// Core invariant (from Fireworks SII DeepSWE pass@3 vs pass^3 insight):
//   - Verifiable offline/batch contracts (P_PAGE with entity-check.js, P_SEG_PROMPT /
//     BM_LEARN with JSON schema) can pair a low-cost fast model with AT MOST ONE targeted
//     corrective retry triggered strictly on deterministic failure.
//   - Unverifiable real-time paths (P_CORRECT / LIVE_STREAM) must NEVER block on multi-turn
//     retries; they optimize for first-try Pass^k consistency and low latency.
//
// Zero external dependencies, pure JS so unit tests and BM-Bench runners share one truth.

const EntityCheck = require('./entity-check.js');
const ReproAgg = require('./repro-aggregate.js');

const VERIFIABLE_CONTRACTS = new Set(['P_PAGE', 'P_SEG_PROMPT', 'BM_LEARN']);
const REALTIME_NO_RETRY_CONTRACTS = new Set(['P_CORRECT', 'LIVE_STREAM']);

function verifyDeterministicOutput(opts) {
  const contract = String((opts && opts.contract) || 'P_PAGE');
  const source = String((opts && opts.source) || '');
  const translation = String((opts && opts.translation) || '');
  const rawMeta = (opts && opts.rawMeta) || {};

  const behavioral = ReproAgg.auditBehavioralRegressions([{
    id: (opts && opts.id) || 'item',
    contract,
    sourceText: source,
    outputText: translation,
    finishReason: rawMeta.finishReason || 'stop',
    hadThinkLeak: rawMeta.hadThinkLeak === true,
    error: rawMeta.error || null,
    costUsd: rawMeta.costUsd || 0,
  }]);

  const reasons = [];
  let missingNumbers = [];
  if (!behavioral.regressionFree) {
    for (const f of behavioral.flagged) reasons.push(...f.reasons);
  }

  if (contract === 'P_PAGE' && source.trim() && translation.trim()) {
    const ec = EntityCheck.checkPair({ source, translation });
    if (ec.status === 'fail') {
      missingNumbers = ec.missingNumbers.slice();
      reasons.push('entity_missing_numbers:' + missingNumbers.join(','));
    }
  }

  return {
    passed: reasons.length === 0,
    reasons,
    missingNumbers,
    behavioral,
  };
}

function buildCorrectiveDirective(verification) {
  if (!verification || verification.passed) return '';
  const hints = [];
  if (verification.missingNumbers && verification.missingNumbers.length) {
    hints.push('Preserve these exact numbers/values faithfully: ' + verification.missingNumbers.join(', ') + '.');
  }
  if (verification.reasons.includes('protocol_tag_leak')) {
    hints.push('Return strictly clean target format with zero <think> blocks, markdown fences, or commentary.');
  }
  if (verification.reasons.includes('finish_reason_length') || verification.reasons.includes('empty_output')) {
    hints.push('Be concise and complete the entire translation without truncation.');
  }
  if (verification.reasons.includes('length_blowup')) {
    hints.push('Translate concisely without repeating clauses or adding explanations.');
  }
  return hints.join(' ');
}

/**
 * Execute a translation/notes call with strictly bounded <=1 deterministic-verified retry.
 * - Real-time contracts (P_CORRECT, LIVE_STREAM): NEVER retried (retryBlockedRealtime=true).
 * - Verifiable contracts (P_PAGE, P_SEG_PROMPT, BM_LEARN): retries AT MOST ONCE when
 *   verifyDeterministicOutput fails.
 */
async function executeVerifiedSingleRetry(opts) {
  const contract = String((opts && opts.contract) || 'P_PAGE');
  const source = String((opts && opts.source) || '');
  const initialRes = await opts.initialCall();
  const initialAudit = verifyDeterministicOutput({
    id: opts.id,
    contract,
    source,
    translation: initialRes && initialRes.text,
    rawMeta: initialRes,
  });

  if (initialAudit.passed) {
    return {
      finalText: initialRes.text,
      attempts: 1,
      retried: false,
      repaired: false,
      retryBlockedRealtime: false,
      initialAudit,
      finalAudit: initialAudit,
      directive: '',
      totalCostUsd: Number(initialRes.costUsd || 0),
    };
  }

  if (REALTIME_NO_RETRY_CONTRACTS.has(contract) || !VERIFIABLE_CONTRACTS.has(contract) || typeof opts.retryCall !== 'function') {
    return {
      finalText: initialRes.text,
      attempts: 1,
      retried: false,
      repaired: false,
      retryBlockedRealtime: REALTIME_NO_RETRY_CONTRACTS.has(contract),
      initialAudit,
      finalAudit: initialAudit,
      directive: '',
      totalCostUsd: Number(initialRes.costUsd || 0),
    };
  }

  const directive = buildCorrectiveDirective(initialAudit);
  const retryRes = await opts.retryCall(directive, initialAudit);
  const finalAudit = verifyDeterministicOutput({
    id: opts.id,
    contract,
    source,
    translation: retryRes && retryRes.text,
    rawMeta: retryRes,
  });

  // Never regress a non-empty initial translation into an empty retry output.
  const useRetry = Boolean(retryRes && String(retryRes.text || '').trim()) && (finalAudit.passed || !initialRes.text || initialAudit.reasons.includes('finish_reason_length'));
  return {
    finalText: useRetry ? retryRes.text : initialRes.text,
    attempts: 2,
    retried: true,
    repaired: !initialAudit.passed && finalAudit.passed,
    retryBlockedRealtime: false,
    initialAudit,
    finalAudit: useRetry ? finalAudit : initialAudit,
    directive,
    totalCostUsd: Number(initialRes.costUsd || 0) + Number((retryRes && retryRes.costUsd) || 0),
  };
}

module.exports = {
  VERIFIABLE_CONTRACTS,
  REALTIME_NO_RETRY_CONTRACTS,
  verifyDeterministicOutput,
  buildCorrectiveDirective,
  executeVerifiedSingleRetry,
};
