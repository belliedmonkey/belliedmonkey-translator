'use strict';
// test/qa-verified-retry.test.js — BEL-542 deterministic-verified bounded 1-retry & guardrails.

const { describe, test, ok, eq, deepEq } = require('./harness');
const {
  verifyDeterministicOutput,
  buildCorrectiveDirective,
  executeVerifiedSingleRetry,
} = require('../docs/qa/checks/verified-retry.js');

describe('BEL-542: deterministic-verified bounded 1-retry & real-time Pass^k separation', () => {
  test('P_PAGE clean pass exits in 1 attempt with zero retry overhead', async () => {
    let calls = 0;
    const res = await executeVerifiedSingleRetry({
      contract: 'P_PAGE',
      source: 'The FBI assigned 10 agents with 99.95% SLA.',
      initialCall: async () => { calls++; return { text: '联邦调查局指派了 10 名探员，SLA 为 99.95%。', finishReason: 'stop', costUsd: 0.0001 }; },
      retryCall: async () => { calls++; return { text: 'should not run', finishReason: 'stop', costUsd: 0.0001 }; },
    });
    eq(calls, 1);
    eq(res.attempts, 1);
    eq(res.retried, false);
    eq(res.finalAudit.passed, true);
  });

  test('P_PAGE missing number triggers exactly 1 targeted retry and repairs defect', async () => {
    let calls = 0;
    let seenDirective = '';
    const res = await executeVerifiedSingleRetry({
      contract: 'P_PAGE',
      source: 'Experiments confirmed precision to 10⁻¹² with budget $1,250.',
      initialCall: async () => {
        calls++;
        return { text: '实验证实了极高精度与预算控制。', finishReason: 'stop', costUsd: 0.0001 };
      },
      retryCall: async (directive) => {
        calls++;
        seenDirective = directive;
        return { text: '实验证实精度达到 10的负12次方，预算为 $1,250。', finishReason: 'stop', costUsd: 0.0001 };
      },
    });
    eq(calls, 2);
    eq(res.attempts, 2);
    eq(res.retried, true);
    eq(res.repaired, true);
    eq(res.finalAudit.passed, true);
    ok(seenDirective.includes('10^-12') && seenDirective.includes('1250'), 'directive must cite missing numbers: ' + seenDirective);
  });

  test('P_SEG_PROMPT invalid JSON triggers 1 bounded retry; never loops past attempt 2 even on persistent failure', async () => {
    let calls = 0;
    const res = await executeVerifiedSingleRetry({
      contract: 'P_SEG_PROMPT',
      source: 'Hello world.',
      initialCall: async () => { calls++; return { text: '<think>plan</think>not json', finishReason: 'stop', costUsd: 0.0001 }; },
      retryCall: async () => { calls++; return { text: 'still broken', finishReason: 'length', costUsd: 0.0001 }; },
    });
    eq(calls, 2);
    eq(res.attempts, 2);
    eq(res.retried, true);
    eq(res.repaired, false);
    eq(res.finalAudit.passed, false);
  });

  test('P_CORRECT and LIVE_STREAM real-time paths are hard-blocked from slow retries', async () => {
    const cases = [
      { contract: 'P_CORRECT', badRes: { text: 'Malformed without T:/X:', finishReason: 'stop', costUsd: 0.0001 } },
      { contract: 'LIVE_STREAM', badRes: { text: '<think>plan</think>Truncated stream', finishReason: 'length', costUsd: 0.0001 } },
    ];
    for (const c of cases) {
      let calls = 0;
      const res = await executeVerifiedSingleRetry({
        contract: c.contract,
        source: 'Hello world.',
        initialCall: async () => { calls++; return c.badRes; },
        retryCall: async () => { calls++; return { text: 'T: Hello\nX: 你好', finishReason: 'stop', costUsd: 0.0001 }; },
      });
      eq(calls, 1, c.contract + ' must never issue a second call');
      eq(res.attempts, 1);
      eq(res.retried, false);
      eq(res.retryBlockedRealtime, true, c.contract + ' must report retryBlockedRealtime=true');
    }
  });

  test('P_PAGE CJK Roman numerals (Basel III/II/I -> 巴塞尔协议III/II/I) avoid False-Fail retries', async () => {
    let calls = 0;
    const res = await executeVerifiedSingleRetry({
      contract: 'P_PAGE',
      source: 'Basel III builds upon Basel II (2004) and Basel I (1988).',
      initialCall: async () => {
        calls++;
        return {
          text: '《巴塞尔协议III》建立在2004年的《巴塞尔协议II》和1988年的《巴塞尔协议I》之上。',
          finishReason: 'stop',
          costUsd: 0.0001,
        };
      },
      retryCall: async () => { calls++; return { text: 'should not retry', finishReason: 'stop', costUsd: 0.0001 }; },
    });
    eq(calls, 1);
    eq(res.retried, false);
    eq(res.finalAudit.passed, true);
  });

  test('verifyDeterministicOutput catches finish_reason=length starvation and builds concise directive', () => {
    const v = verifyDeterministicOutput({
      contract: 'P_PAGE',
      source: 'Budget is $500.',
      translation: '预算为 $500',
      rawMeta: { finishReason: 'length' },
    });
    eq(v.passed, false);
    ok(v.reasons.includes('finish_reason_length'));
    ok(buildCorrectiveDirective(v).includes('truncation'));
  });
});
