'use strict';
// Tests for docs/qa/checks/repro-aggregate.js — the repeated-sample contract
// that keeps a rerun from looking like a regression.

const { describe, test, ok, eq, deepEq } = require('./harness');
const {
  DIMS, judgeSample, aggregateItem, aggregateRun, wilson, requiredSamples,
  sessionSnowballRisk, auditJudgeBidirectional, aggregatePairwiseSwap, evaluateHarnessAblation,
  computeEffectiveCostPerCleanUnit, validateHarnessSpec, auditBehavioralRegressions,
} = require('../docs/qa/checks/repro-aggregate.js');

function verdict(failedDims) {
  const dimensions = {};
  for (const d of DIMS) dimensions[d] = { pass: !(failedDims || []).includes(d), note: '' };
  return { dimensions };
}
const pass = () => verdict([]);
const failOn = (dims) => verdict(dims);
const sample = (a, b) => ({ 'judge-a': a, 'judge-b': b });
const allPass = () => [sample(pass(), pass()), sample(pass(), pass()), sample(pass(), pass())];

describe('qa repro aggregate', () => {

test('repro: a sample needs both judges and all seven dimensions', () => {
  eq(judgeSample(sample(pass(), pass())).pass, true);
  eq(judgeSample(sample(pass(), failOn(['meaning']))).pass, false);
  eq(judgeSample(sample(pass(), failOn(['entities_numbers']))).failed['judge-b'].join(','), 'entities_numbers');
  // one judge only is not a sample
  eq(judgeSample({ 'judge-a': pass() }).complete, false);
  eq(judgeSample({ 'judge-a': pass() }).pass, null);
  // a dimension missing from a verdict is a parse failure, not a pass
  const broken = pass();
  delete broken.dimensions.fluency;
  eq(judgeSample(sample(broken, pass())).complete, false);
});

test('repro: majority needs strictly more than half', () => {
  const two = aggregateItem([sample(pass(), pass()), sample(pass(), pass()), sample(pass(), failOn(['meaning']))]);
  eq(two.passRate, 0.666667);
  eq(two.majority, true);
  eq(two.unstable, true);
  const one = aggregateItem([sample(pass(), pass()), sample(pass(), failOn(['meaning'])), sample(pass(), failOn(['meaning']))]);
  eq(one.majority, false);
  eq(one.passRate, 0.333333);
});

test('repro: unfinished calls are excluded, not counted as failures', () => {
  const a = aggregateItem([sample(pass(), pass()), null, sample(pass(), pass())]);
  eq(a.judged, 2);
  eq(a.passRate, 1);
  eq(a.samples, 3);
  const b = aggregateItem([sample(pass(), pass()), { 'judge-a': pass() }, null]);
  eq(b.judged, 1);
  eq(b.passRate, 1);
  const c = aggregateItem([null, null]);
  eq(c.judged, 0);
  eq(c.passRate, null);
  eq(c.majority, null);
});

test('repro: unstable is a flag, not a verdict', () => {
  eq(aggregateItem(allPass()).unstable, false);
  eq(aggregateItem(allPass()).unanimous, true);
  const split = aggregateItem([sample(pass(), pass()), sample(pass(), pass()), sample(pass(), failOn(['meaning'])), sample(pass(), failOn(['meaning'])), sample(pass(), failOn(['meaning'])), sample(pass(), failOn(['meaning']))]);
  eq(split.passCount, 2);
  eq(split.unstable, true);
  eq(split.unanimous, false);
});

test('repro: failed dimensions merge per judge across samples', () => {
  const it = aggregateItem([
    sample(pass(), failOn(['meaning', 'omission'])),
    sample(failOn(['hallucination']), failOn(['meaning'])),
  ]);
  deepEq(it.failedDims['judge-a'], ['hallucination']);
  deepEq(it.failedDims['judge-b'], ['meaning', 'omission']);
});

test('repro: minJudged gates a thin item', () => {
  const it = aggregateItem([sample(pass(), pass())], { minJudged: 3 });
  eq(it.enoughSamples, false);
  eq(aggregateItem(allPass(), { minJudged: 3 }).enoughSamples, true);
});

test('repro: Wilson interval brackets the observed rate', () => {
  const w = wilson(3, 6);
  ok(w.low < 0.5 && w.high > 0.5);
  ok(w.low >= 0 && w.high <= 1);
  const fixed = wilson(6, 6);
  eq(fixed.high, 1);
  ok(fixed.low > 0.5);
  eq(wilson(0, 0), null);
});

test('repro: run score is the mean of item rates, and SE shrinks with repeats', () => {
  const items = [
    aggregateItem(allPass()),
    aggregateItem([sample(pass(), pass()), sample(pass(), failOn(['meaning']))]),
    aggregateItem([sample(pass(), failOn(['meaning'])), sample(pass(), failOn(['meaning']))]),
  ];
  const r = aggregateRun(items);
  eq(r.items, 3);
  eq(r.score, round6((1 + 0.5 + 0) / 3));
  ok(r.se > 0);
  ok(r.ci95.low < r.score && r.ci95.high > r.score);

  // same three items, same p, more samples: narrower band
  const more = [
    aggregateItem(new Array(6).fill(sample(pass(), pass()))),
    aggregateItem([sample(pass(), pass()), sample(pass(), pass()), sample(pass(), pass()), sample(pass(), failOn(['meaning'])), sample(pass(), failOn(['meaning'])), sample(pass(), failOn(['meaning']))]),
    aggregateItem(new Array(6).fill(sample(pass(), failOn(['meaning'])))),
  ];
  const r2 = aggregateRun(more);
  eq(r2.score, r.score);
  ok(r2.se < r.se);
});

test('repro: unstable items are surfaced by id', () => {
  const items = [
    Object.assign(aggregateItem([sample(pass(), pass()), sample(pass(), failOn(['meaning']))]), { itemId: 'a' }),
    Object.assign(aggregateItem(allPass()), { itemId: 'b' }),
  ];
  deepEq(aggregateRun(items).unstableItems, ['a']);
  eq(aggregateRun([]).score, null);
});

test('repro: sample count needed for a 36-item score target', () => {
  // 1 of 6 items near the threshold, p=0.5: 1 point needs 12 repeats, 2 points 3.
  eq(requiredSamples(36, 1 / 6, 0.01), 12);
  eq(requiredSamples(36, 1 / 6, 0.02), 3);
  ok(requiredSamples(36, 1 / 6, 0.005) > 12);
  eq(requiredSamples(36, 0, 0.01), 1);
});

test('repro (BEL-530): Pass^k requires all k repeats to pass while Pass@k needs >=1', () => {
  const itAll = aggregateItem(allPass());
  const itSplit = aggregateItem([sample(pass(), pass()), sample(pass(), pass()), sample(pass(), failOn(['meaning']))]);
  const itFail = aggregateItem([sample(pass(), failOn(['meaning'])), sample(pass(), failOn(['meaning'])), sample(pass(), failOn(['meaning']))]);
  eq(itAll.passPowK, true);
  eq(itAll.passAtK, true);
  eq(itSplit.passPowK, false);
  eq(itSplit.passAtK, true);
  eq(itFail.passPowK, false);
  eq(itFail.passAtK, false);

  const run = aggregateRun([itAll, itSplit, itFail]);
  // mean passRate = (1 + 2/3 + 0)/3 = 5/9 = 0.555556
  // Pass^3 = 1/3 = 0.333333 (itSplit drops out!)
  // Pass@3 = 2/3 = 0.666667
  eq(run.score, round6(5 / 9));
  eq(run.passPowK, round6(1 / 3));
  eq(run.passAtK, round6(2 / 3));
  eq(run.passPowKCount, 1);
  eq(run.passAtKCount, 2);
  eq(run.meanRepeats, 3);
});

test('repro (BEL-530): sessionSnowballRisk computes 1 - (1 - p)^N accurately', () => {
  const r = sessionSnowballRisk(0.01, 100);
  eq(r.atLeastOneFailureProb, 0.633968);
  eq(r.survivalProb, 0.366032);
  eq(r.expectedFailures, 1);
  eq(sessionSnowballRisk(0, 100).atLeastOneFailureProb, 0);
  eq(sessionSnowballRisk(1, 100).atLeastOneFailureProb, 1);
  let threw = false;
  try { sessionSnowballRisk(-0.01, 100); } catch (_) { threw = true; }
  ok(threw, 'negative error rate must throw');
});

test('repro (BEL-530): auditJudgeBidirectional separates False-Pass (误放) and False-Fail (误杀) across both strata', () => {
  // 40-item shape: 13 caught defects (tp), 3 slipped defects (fn = False-Pass), 1 false fail (fp), 23 true passes (tn)
  const recs = [
    ...Array.from({ length: 13 }, () => ({ refPass: false, judgePass: false })),
    ...Array.from({ length: 3 }, () => ({ refPass: false, judgePass: true })),
    ...Array.from({ length: 1 }, () => ({ refPass: true, judgePass: false })),
    ...Array.from({ length: 23 }, () => ({ refPass: true, judgePass: true })),
  ];
  const a = auditJudgeBidirectional(recs);
  eq(a.total, 40);
  eq(a.overallAgreement, 0.9);
  eq(a.defectRecall, 0.8125);
  eq(a.falsePassRateOnDefects, 0.1875);
  eq(a.falseFailRateOnPasses, round6(1 / 24));
  eq(a.judgePassErrorRate, round6(3 / 26));
  eq(a.judgeFailErrorRate, round6(1 / 14));
});

test('repro (BEL-530): aggregatePairwiseSwap discards position-biased flips and enforces minConsistency', () => {
  const clean = aggregatePairwiseSwap([
    { id: '1', forwardPick: 'first', swappedPick: 'second' },  // consistent A
    { id: '2', forwardPick: 'second', swappedPick: 'first' },  // consistent B
    { id: '3', forwardPick: 'first', swappedPick: 'second' },  // consistent A
    { id: '4', forwardPick: 'tie', swappedPick: 'tie' },       // consistent tie
    { id: '5', forwardPick: 'first', swappedPick: 'second' },  // consistent A
    { id: '6', forwardPick: 'first', swappedPick: 'second' },  // consistent A
    { id: '7', forwardPick: 'first', swappedPick: 'first' },   // pure first-position bias -> discard!
  ]);
  eq(clean.total, 7);
  eq(clean.consistentCount, 6);
  eq(clean.positionBiasFirst, 1);
  eq(clean.discardedCount, 1);
  eq(clean.winsA, 4);
  eq(clean.winsB, 1);
  eq(clean.ties, 1);
  eq(clean.decisiveWinRateA, 0.8);
  eq(clean.gatePass, true); // 6/7 = 85.7% >= 85%

  const biased = aggregatePairwiseSwap([
    { id: '1', forwardPick: 'first', swappedPick: 'first' },
    { id: '2', forwardPick: 'second', swappedPick: 'second' },
    { id: '3', forwardPick: 'first', swappedPick: 'second' },
  ]);
  eq(biased.consistentCount, 1);
  eq(biased.positionBiasCount, 2);
  eq(biased.gatePass, false); // 33.3% < 85%
});

test('repro (BEL-530): evaluateHarnessAblation blocks HarnessTax and Pass^k regressions', () => {
  eq(evaluateHarnessAblation(
    { passPowK: 0.75, costUsd: 0.01 },
    { passPowK: 0.77, costUsd: 0.021 },
  ).verdict, 'reject_harness_tax');

  eq(evaluateHarnessAblation(
    { passPowK: 0.75, costUsd: 0.01 },
    { passPowK: 0.72, costUsd: 0.01 },
  ).verdict, 'reject_regression');

  eq(evaluateHarnessAblation(
    { passPowK: 0.75, costUsd: 0.0248 },
    { passPowK: 0.75, costUsd: 0.0109 },
  ).verdict, 'adopt_cost_win');

  eq(evaluateHarnessAblation(
    { passPowK: 0.70, costUsd: 0.01 },
    { passPowK: 0.78, costUsd: 0.012 },
  ).verdict, 'adopt');

  eq(evaluateHarnessAblation(
    { passPowK: 0.70, costUsd: 0.01 },
    { passPowK: 0.72, costUsd: 0.011 },
  ).verdict, 'park_marginal');
});

test('BEL-543: computeEffectiveCostPerCleanUnit accounts for cache-hit, Off-Peak/Peak, and wasted spend', () => {
  const clean = computeEffectiveCostPerCleanUnit({
    promptTokens: 20000,
    cacheHitTokens: 17200,
    completionTokens: 12000,
    pricingWindow: 'off_peak',
    totalAttempts: 36,
    cleanPassedAttempts: 36,
    totalSourceChars: 10000,
  });
  eq(clean.cacheHitRatePct, 86);
  eq(clean.wastedSpendRatioPct, 0);
  ok(clean.effectiveCostPer10kCleanCharsUsd > 0 && clean.effectiveCostPer10kCleanCharsUsd < 0.01);
  ok(clean.cacheSavingsUsd > 0);

  const wasted = computeEffectiveCostPerCleanUnit({
    promptTokens: 20000,
    cacheHitTokens: 0,
    completionTokens: 12000,
    pricingWindow: 'peak',
    totalAttempts: 10,
    cleanPassedAttempts: 7,
    totalSourceChars: 10000,
  });
  eq(wasted.wastedSpendRatioPct, 30);
  ok(wasted.effectiveCostPer10kCleanCharsUsd > wasted.rawCostUsd);
});

test('BEL-543: validateHarnessSpec requires full parallel harness constraints next to $/task', () => {
  const good = validateHarnessSpec({
    endpointHost: 'api.deepseek.com',
    model: 'deepseek-flash',
    stream: false,
    maxTokens: 2000,
    reasoningParams: { thinking: { type: 'disabled' } },
    concurrency: 3,
    retryBudget: 1,
    pricingWindow: 'off_peak',
  });
  eq(good.pass, true);

  const bad = validateHarnessSpec({ endpointHost: 'api.deepseek.com', maxTokens: -1, pricingWindow: 'invalid' });
  eq(bad.pass, false);
  ok(bad.missingFields.includes('reasoningParams'));
  ok(bad.invalidFields.includes('maxTokens'));
  ok(bad.invalidFields.includes('pricingWindow'));
});

test('BEL-543: auditBehavioralRegressions catches think leaks, broken JSON/T:X:, truncation, and blowups', () => {
  const res = auditBehavioralRegressions([
    { id: 'ok-page', contract: 'P_PAGE', sourceText: 'Rendered obsolete in 1906 by HMS Dreadnought.', outputText: '1906年因无畏号战列舰的出现而过时。', finishReason: 'stop', costUsd: 0.001 },
    { id: 'think-leak', contract: 'P_PAGE', sourceText: 'Rendered obsolete in 1906.', outputText: '<think>hmm</think>1906年过时。', finishReason: 'stop', costUsd: 0.001 },
    { id: 'starved', contract: 'P_PAGE', sourceText: 'Long paragraph text for test.', outputText: '截断...', finishReason: 'length', costUsd: 0.001 },
    { id: 'bad-json', contract: 'P_SEG_PROMPT', sourceText: 'Hello world.', outputText: 'not-json', finishReason: 'stop', costUsd: 0.001 },
    { id: 'bad-tx', contract: 'P_CORRECT', sourceText: 'Hello world.', outputText: 'Only one line without X', finishReason: 'stop', costUsd: 0.001 },
    { id: 'blowup', contract: 'P_PAGE', sourceText: 'Audio never leaves your laptop.', outputText: 'Audio never leaves your laptop. '.repeat(6), finishReason: 'stop', costUsd: 0.001 },
  ]);
  eq(res.regressionFree, false);
  eq(res.cleanSamples, 1);
  eq(res.protocolTagLeakCount, 3);
  eq(res.emptyOrTruncatedCount, 1);
  eq(res.lengthBlowupCount, 1);
  eq(res.wastedCallCount, 5);
});

});

function round6(v) { return Math.round(v * 1e6) / 1e6; }
