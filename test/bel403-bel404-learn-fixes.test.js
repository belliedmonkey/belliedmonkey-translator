// test/bel403-bel404-learn-fixes.test.js — Regression gates for BEL-403 & BEL-404.
//
// BEL-403: ASCII straight quote `"` is symmetric (both opener and closer).
// Treating it as an unconditional tail opener in LearnModel.splitSentences
// detached closing `"` onto the next segment and broke Rule ②b lowercase
// continuation (4/4 corrupted splits on al-quote-05..08 in BM-Learn L1.1).
//
// BEL-404: LearnScheduler sub-day collapse (S_MIN=0.02d) + DELTA_D[2]=0 created
// a 16-rep ease-hell trap, and unthrottled MIX.fresh injection caused a 180-day
// due-card avalanche (1,425 Light / 6,401 Heavy / unrecovered 7d lapse).
'use strict';

const fs = require('fs');
const path = require('path');
const { loadModule, describe, test, ok, eq, deepEq } = require('./harness');
const LearnBench = require('../eval/bench/runners/learn.js');

const ROOT = path.join(__dirname, '..');
const DAY = 86400000;
const T0 = Date.UTC(2026, 0, 1, 9, 0, 0);

function loadModel() {
  return loadModule('learn-model.js', { window: {} }).LearnModel;
}

function loadScheduler() {
  return loadModule('learn-scheduler.js', { window: {} }).LearnScheduler;
}

function makeCard(over) {
  return Object.assign({
    id: 'c-' + Math.random().toString(36).slice(2),
    sourceId: 'src-1',
    state: 'learning',
    salience: 0.6,
  }, over);
}

// ─── BEL-403: ASCII Straight-Quote Split Repair ──────────────────────────────

describe('BEL-403 — LearnModel.splitSentences & splitPair ASCII straight-quote handling', () => {
  test('ASCII straight-quote dialogue attributions stay single sentences (no detached leading ")', () => {
    const M = loadModel();
    deepEq(M.splitSentences('"Why?" she asked.', 'en'), ['"Why?" she asked.']);
    deepEq(M.splitSentences('"Why did it fail?" asked Maya.', 'en'), ['"Why did it fail?" asked Maya.']);
    deepEq(M.splitSentences('"Hold on," she whispered.', 'en'), ['"Hold on," she whispered.']);
    deepEq(M.splitSentences('"Stop!" shouted the captain.', 'en'), ['"Stop!" shouted the captain.']);
    deepEq(
      M.splitSentences('Every user wonders "why did the cache miss?" when latency spikes. Clear labels help.', 'en'),
      ['Every user wonders "why did the cache miss?" when latency spikes.', 'Clear labels help.'],
    );
  });

  test('closing ASCII straight quotes stay attached before capitalized or quoted next sentences', () => {
    const M = loadModel();
    deepEq(
      M.splitSentences('He said, "Hello." "How are you?"', 'en'),
      ['He said, "Hello."', '"How are you?"'],
    );
    deepEq(
      M.splitSentences('She said "yes." Then she left.', 'en'),
      ['She said "yes."', 'Then she left.'],
    );
    deepEq(
      M.splitSentences('He said, "First sentence. Second sentence." She nodded.', 'en'),
      ['He said, "First sentence.', 'Second sentence."', 'She nodded.'],
    );
    deepEq(
      M.splitSentences('The board is 6" wide. "Hello!" she said.', 'en'),
      ['The board is 6" wide.', '"Hello!" she said.'],
    );
  });

  test('genuine orphan openers (curly, CJK brackets, and attached opening ASCII ") still move forward', () => {
    const M = loadModel();
    deepEq(
      M.splitSentences('他回家了。他睡了。“我在哭，”她说。', 'zh'),
      ['他回家了。', '他睡了。', '“我在哭，”她说。'],
    );
    deepEq(
      M.splitSentences('彼は帰った。寝た。「泣いている」と彼女は言った。', 'ja'),
      ['彼は帰った。', '寝た。', '「泣いている」と彼女は言った。'],
    );
    deepEq(
      M.splitSentences('彼は寝た。『本当か』と聞いた。', 'ja'),
      ['彼は寝た。', '『本当か』と聞いた。'],
    );
    deepEq(
      M.splitSentences('He slept."I am crying," she said.', 'en'),
      ['He slept.', '"I am crying," she said.'],
    );
    deepEq(
      M.splitSentences('他回家了。他睡了。"我在哭，"她说。', 'zh'),
      ['他回家了。', '他睡了。', '"我在哭，"她说。'],
    );
    deepEq(
      M.splitSentences('He said "Wait.""Why?"', 'en'),
      ['He said "Wait."', '"Why?"'],
    );
    deepEq(
      M.splitSentences('He slept.("Hi," she said.)', 'en'),
      ['He slept.', '("Hi," she said.)'],
    );
  });

  test('all 4 BM-Learn L1.1 ASCII straight-quote adversarial pairs (al-quote-05..08) split 2:2 cleanly', () => {
    const M = loadModel();
    const ds = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/bench/datasets/learn-public-v1.json'), 'utf8'));
    for (const id of ['al-quote-05', 'al-quote-06', 'al-quote-07', 'al-quote-08']) {
      const p = ds.alignPairs.find((x) => x.id === id);
      ok(p, `missing dataset pair ${id}`);
      const res = M.splitPair(p.text, p.tr, p.lang, p.targetLang);
      eq(res.length, 2, `${id}: expected 2 aligned pairs, got ${res.length}: ${JSON.stringify(res)}`);
      ok(!res[1].text.startsWith('"'), `${id}: corrupted leading quote on pair[1]: ${res[1].text}`);
      ok(res[0].text.includes('"'), `${id}: missing quotes on pair[0]: ${res[0].text}`);
    }
  });

  test('full 64-pair learn-public-v1 corpus achieves 0 corrupted splits and 61/64 exact matches', async () => {
    const ds = LearnBench.loadDataset();
    const res = await LearnBench.runL1_1(ds);
    eq(res.corruptedSplitCount, 0, `corrupted pairs: ${JSON.stringify(res.corruptedIds)}`);
    eq(res.exactMatchCount, 61, `expected 61/64 exact matches, got ${res.exactMatchCount}`);
    eq(res.byCategory.embedded_quoted_question.exact, 8);
    eq(res.byCategory.embedded_quoted_question.corrupted, 0);
    eq(res.mismatchedSafeFallbackSpecificityPct, 100);
  });

  test('equal-count collision guard rejects over-split quote cancelling a translator merge (al-mis-03)', () => {
    const M = loadModel();
    const en = 'He asked "ready?" before leaving. The train arrived early. Everyone boarded quickly.';
    const zh = '出发前他问“准备好了吗？”然后立刻锁了门。火车早早就进站了，大家都迅速上了车。';
    const res = M.splitPair(en, zh, 'en', 'zh-CN');
    eq(res.length, 1, `must keep whole on over-split + merge count collision, got ${JSON.stringify(res)}`);
  });
});

// ─── BEL-404: FSRS Ease-Hell & Backlog-Aware New-Card Throttling ─────────────

describe('BEL-404 — LearnScheduler ease-hell recovery & sub-day stability floor', () => {
  test('after 3 consecutive daily lapses, recovery to s >= 1.0d takes <= 3 Good reviews', () => {
    const S = loadScheduler();
    let sched = S.applyReview(null, 0, T0);
    sched = S.applyReview(sched, 0, T0 + DAY);
    sched = S.applyReview(sched, 0, T0 + 2 * DAY);

    ok(sched.s >= 0.15, `expected post-lapse stability floor >= 0.15d, got ${sched.s}`);
    ok(S.retrievability(sched, T0 + 3 * DAY) > 0.4, 'next-day R must not collapse near zero');

    let t = T0 + 3 * DAY;
    let reps = 0;
    const dBefore = sched.d;
    while (sched.s < 1.0 && reps < 20) {
      sched = S.applyReview(sched, 2, t);
      t = sched.dueAt;
      reps++;
    }
    ok(reps <= 3, `expected <= 3 Good reviews to reach s >= 1.0d, needed ${reps} (final s=${sched.s})`);
    ok(sched.d < dBefore, `Good reviews must ease difficulty down from ${dBefore}, got ${sched.d}`);
  });

  test('even at maximum difficulty d=10 and s=S_MIN, on-time Good reviews reach s >= 1.0d in <= 3 reps', () => {
    const S = loadScheduler();
    let sched = { s: S.DEFAULTS.S_MIN, d: 10, lastReviewAt: T0, dueAt: T0 + S.DEFAULTS.S_MIN * DAY, reps: 5, lapses: 5 };
    let t = sched.dueAt;
    let reps = 0;
    while (sched.s < 1.0 && reps < 20) {
      sched = S.applyReview(sched, 2, t);
      t = sched.dueAt;
      reps++;
    }
    ok(reps <= 3, `at d=10 on-time, expected <= 3 Good reps to reach 1.0d, needed ${reps}`);
    ok(sched.d < 10, `difficulty must recover below 10 after Good reps, got ${sched.d}`);
  });

  test('sub-day relearn path preserves grade monotonicity, difficulty ordering, late-review bonus & continuity', () => {
    const S = loadScheduler();
    const minSched = { s: S.DEFAULTS.S_MIN, d: 10, lastReviewAt: T0, reps: 3, lapses: 3 };
    const iv = S.previewIntervals(minSched, T0);
    ok(iv[0] < iv[1] && iv[1] < iv[2] && iv[2] < iv[3], `non-monotonic intervals at S_MIN: ${iv.join(',')}`);

    const easySub = { s: 0.2, d: 2, lastReviewAt: T0 - DAY, reps: 2, lapses: 1 };
    const hardSub = { s: 0.2, d: 9, lastReviewAt: T0 - DAY, reps: 2, lapses: 1 };
    ok(S.applyReview(easySub, 2, T0).s > S.applyReview(hardSub, 2, T0).s, 'harder sub-day card must grow slower');

    const onTimeSub = S.applyReview({ s: 0.2, d: 7, lastReviewAt: T0 - 0.2 * DAY, reps: 2, lapses: 1 }, 2, T0);
    const lateSub = S.applyReview({ s: 0.2, d: 7, lastReviewAt: T0 - 2 * DAY, reps: 2, lapses: 1 }, 2, T0);
    ok(lateSub.s > onTimeSub.s, `late sub-day review (${lateSub.s}) must earn more than on-time (${onTimeSub.s})`);

    // Continuity at constant R=0.9 across prev.s = 1.0 boundary for every passing grade
    for (const g of [1, 2, 3]) {
      const below = S.applyReview({ s: 0.99, d: 5, lastReviewAt: T0 - 0.99 * DAY, reps: 2, lapses: 0 }, g, T0).s;
      const above = S.applyReview({ s: 1.01, d: 5, lastReviewAt: T0 - 1.01 * DAY, reps: 2, lapses: 0 }, g, T0).s;
      ok(above >= below, `grade ${g} stability dropped across s=1.0 (${below} -> ${above})`);
    }
  });
});

describe('BEL-404 — LearnScheduler.buildDeck backlog-aware new-card throttling', () => {
  function corpusWith(nDue, nCand) {
    const items = [];
    for (let i = 0; i < nDue; i++) {
      items.push(makeCard({
        id: 'due-' + i,
        sourceId: 'dsrc-' + (i % 6),
        state: 'learning',
        sched: { s: 2, d: 5, lastReviewAt: T0 - 10 * DAY, reps: 2, lapses: 0 },
      }));
    }
    for (let i = 0; i < nCand; i++) {
      items.push(makeCard({
        id: 'cand-' + i,
        sourceId: 'csrc-' + (i % 6),
        state: 'candidate',
        sched: null,
        salience: 0.9 - i * 0.001,
      }));
    }
    return items;
  }

  test('normal load (due <= deckSize) preserves full MIX.fresh new-card budget unchanged', () => {
    const S = loadScheduler();
    for (const dueN of [0, 10, 20]) {
      const deck = S.buildDeck(corpusWith(dueN, 30), T0, { deckSize: 20, dailyNew: 15 }, 0);
      const freshCount = deck.filter((x) => x.state === 'candidate').length;
      eq(freshCount, 4, `at due=${dueN} (<= deckSize 20), expected 4 fresh cards, got ${freshCount}`);
    }
  });

  test('moderate backlog (deckSize < due < 2*deckSize) tapers fresh cards smoothly', () => {
    const S = loadScheduler();
    const deck = S.buildDeck(corpusWith(30, 30), T0, { deckSize: 20, dailyNew: 15 }, 0);
    const freshCount = deck.filter((x) => x.state === 'candidate').length;
    eq(freshCount, 2, `at due=30 (midpoint of 20..40), expected 2 fresh cards, got ${freshCount}`);
    eq(deck.length, 20);
  });

  test('heavy backlog (due >= 2*deckSize) pauses new cards completely so sessions clear debt', () => {
    const S = loadScheduler();
    for (const dueN of [40, 100]) {
      const deck = S.buildDeck(corpusWith(dueN, 30), T0, { deckSize: 20, dailyNew: 15 }, 0);
      const freshCount = deck.filter((x) => x.state === 'candidate').length;
      eq(freshCount, 0, `at due=${dueN} (>= 2*deckSize), expected 0 fresh cards, got ${freshCount}`);
      eq(deck.length, 20, 'deck must remain full with overdue learning cards');
    }
  });

  test('180-day BM-Learn L1.4 simulation eliminates ease-hell & backlog avalanche across all 3 profiles', () => {
    const res = LearnBench.runL1_4();
    eq(res.totalDailyNewCapViolations, 0);
    eq(res.totalSourceRunViolations, 0);
    ok(res.easeHellProbe.consecutiveGoodRepsToReachOneDay <= 3,
      `expected <= 3 Good reps to 1d, got ${res.easeHellProbe.consecutiveGoodRepsToReachOneDay}`);
    ok(res.profiles.light_10_per_day.day180.peakDailyDueLoad < 150,
      `Light 180d peak due too high: ${res.profiles.light_10_per_day.day180.peakDailyDueLoad}`);
    ok(res.profiles.heavy_50_per_day.day180.peakDailyDueLoad < 400,
      `Heavy 180d peak due too high: ${res.profiles.heavy_50_per_day.day180.peakDailyDueLoad}`);
    ok(res.profiles.lapse_7d_comeback.lapseRecoveryDays !== null && res.profiles.lapse_7d_comeback.lapseRecoveryDays <= 14,
      `7d-lapse failed to recover cleanly: ${res.profiles.lapse_7d_comeback.lapseRecoveryDays}`);
    ok(res.profiles.light_10_per_day.day180.knownCards > 0, 'Light 180d must graduate known cards');
    ok(res.profiles.heavy_50_per_day.day180.knownCards > 0, 'Heavy 180d must graduate known cards');
    ok(res.profiles.lapse_7d_comeback.day180.knownCards > 0, '7d-lapse 180d must graduate known cards');
  });
});
