// test/bel406-notes-rec.test.js — BEL-406 Item 4 regression suite:
//   1. Independent AI Sentence-Notes (`capability: 'notes'`) recommendations in
//      build/recommend.config.js, docs/model-recommendations.md, and bm-bench-{global,china}.json
//      with strict China compliance (0 foreign brands) and frozen provider/notes guardrails intact.
//   2. L1.2 grounding taxonomy classifier `classifyNoteGrounding(phrase, sentence, translation)`
//      distinguishing exact_verbatim, benign_discontinuous_or_lemma, and wrong_side_or_hallucinated,
//      while keeping checkStrictSourceGrounded & frozen bench/results/learn-v1.json 100% intact.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { describe, test, ok, eq, loadModule, run } = require('./harness');
const { AXES, PICKS } = require('../build/recommend.config.js');
const PROVIDERS = require('../build/providers.config.js');
const ChinaGate = require('../build/china-gate.js');
const ExportSiteData = require('../eval/bench/report/export-site-data.js');
const LearnBench = require('../eval/bench/runners/learn.js');

const ROOT = path.join(__dirname, '..');

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

describe('BEL-406 Item 4 — Independent AI Sentence-Notes Recommendations & China Compliance', () => {
  test('recommend.config.js declares evidence-backed notes picks for deepseek, qianwen, and openrouter', () => {
    const notesPicks = PICKS.filter((p) => p.capability === 'notes');
    eq(notesPicks.length, 7, `expected 7 notes picks, got ${notesPicks.length}`);

    const find = (plat, axis) => notesPicks.find((p) => p.platform === plat && p.axis === axis);

    const dsDef = find('deepseek', 'default');
    ok(dsDef, 'missing deepseek/notes/default');
    eq(dsDef.model, 'deepseek-v4-flash');
    eq(dsDef.basis, 'default');
    ok(dsDef.why.includes('1,682') && dsDef.why.includes('$0.164') && dsDef.why.includes('75.0%') && dsDef.why.includes('93.8%'));

    const dsFast = find('deepseek', 'fast');
    ok(dsFast, 'missing deepseek/notes/fast');
    eq(dsFast.model, 'deepseek-v4-flash');
    eq(dsFast.basis, 'latency');
    ok(dsFast.why.includes('1,682'));

    const qwDef = find('qianwen', 'default');
    ok(qwDef, 'missing qianwen/notes/default');
    eq(qwDef.model, 'qwen-plus');
    eq(qwDef.basis, 'default');
    ok(qwDef.why.includes('45.8%') && qwDef.why.includes('89.8%') && qwDef.why.includes('6,637') && qwDef.why.includes('$0.108'));
    ok(qwDef.why.includes('qwen3.8-max') && qwDef.why.includes('qwen3.8-flash') && qwDef.why.includes('deepseek-v4-flash'));

    const qwQual = find('qianwen', 'quality');
    ok(qwQual, 'missing qianwen/notes/quality');
    eq(qwQual.model, 'qwen3.8-max');
    eq(qwQual.basis, 'quality');
    ok(qwQual.why.includes('87.5%') && qwQual.why.includes('98.0%') && qwQual.why.includes('5,314') && qwQual.why.includes('$0.404'));
    ok(qwQual.why.includes('humanAuditCount=0') && /bm-bench-l1-learn/i.test(qwQual.why));

    const qwCheap = find('qianwen', 'cheap');
    ok(qwCheap, 'missing qianwen/notes/cheap');
    eq(qwCheap.model, 'qwen3.8-flash');
    eq(qwCheap.basis, 'cost');
    ok(qwCheap.why.includes('$0.040') && qwCheap.why.includes('2,701') && qwCheap.why.includes('58.3%') && qwCheap.why.includes('90.9%'));

    const qwFast = find('qianwen', 'fast');
    ok(qwFast, 'missing qianwen/notes/fast');
    eq(qwFast.model, 'qwen3.8-flash');
    eq(qwFast.basis, 'latency');
    ok(qwFast.why.includes('2,701'));

    const orDef = find('openrouter', 'default');
    ok(orDef, 'missing openrouter/notes/default');
    eq(orDef.model, 'google/gemini-3.7-flash');
    eq(orDef.basis, 'default');
    // Exact frozen learn-v1.json figures for openrouter-gemini-3.7-flash (62.5% / 93.7% / 3,000ms / $0.792/1k)
    ok(orDef.why.includes('62.5%') && orDef.why.includes('93.7%') && orDef.why.includes('3,000') && orDef.why.includes('$0.792'));

    ok(AXES.quality.includes('BM-Learn L1.2'), 'AXES.quality must document BM-Learn L1.2 support for notes');
  });

  test('bm-bench-china.json includes China notes picks verbatim, excludes openrouter, and has 0 foreign brand hits', () => {
    const cnRaw = fs.readFileSync(path.join(ROOT, 'bench', 'results', 'site', 'bm-bench-china.json'), 'utf8');
    const glRaw = fs.readFileSync(path.join(ROOT, 'bench', 'results', 'site', 'bm-bench-global.json'), 'utf8');
    const cn = JSON.parse(cnRaw);
    const gl = JSON.parse(glRaw);

    const cnNotes = cn.recommendations.picks.filter((p) => p.capability === 'notes');
    const glNotes = gl.recommendations.picks.filter((p) => p.capability === 'notes');

    eq(cnNotes.length, 6, `expected 6 China notes picks (2 deepseek + 4 qianwen), got ${cnNotes.length}`);
    eq(glNotes.length, 7, `expected 7 Global notes picks, got ${glNotes.length}`);
    ok(!cnNotes.some((p) => p.platform === 'openrouter' || p.host === 'openrouter.ai'),
      'openrouter notes pick must never leak into bm-bench-china.json');
    ok(cnNotes.every((p) => p.why.length > 80 && !p.why.includes(' — basis: ')),
      'China notes picks must preserve full China-compliant why copy without stub fallback');

    eq(ExportSiteData.assertChinaCompliant(cnRaw, 'bm-bench-china.json'), true);
    eq(ChinaGate.scan([{ name: 'bm-bench-china.json', text: cnRaw }]).length, 0);
  });

  test('docs/model-recommendations.md renders notes tables and refreshed quality audit status', () => {
    const md = fs.readFileSync(path.join(ROOT, 'docs', 'model-recommendations.md'), 'utf8');
    ok(md.includes('**句子解析 / AI 题包（notesProvider / notesModel）**'), 'missing notes section header');
    ok(md.includes('semanticHumanReview=40'), 'missing M2 calibrated human audit status');
    ok(md.includes('M2b Real-SA v2'), 'missing M2b Real-SA v2 status');
    ok(md.includes('BM-Learn L1.2') && md.includes('humanAuditCount=0'), 'missing L1.2 humanAuditCount=0 status');
    ok(md.includes('aiAudioMosReview=44') && md.includes('mosHumanReview=0'), 'missing M4 AI-Audio MOS + mosHumanReview=0 status');
  });

  test('guardrails preserved: qwen.defaultModel stays qwen-plus, notesMatchSentence stays some(), learn-v1.json untouched', () => {
    const qwen = PROVIDERS.find((p) => p.id === 'qwen');
    ok(qwen, 'missing qwen provider');
    eq(qwen.defaultModel, 'qwen-plus', 'qwen.defaultModel must stay qwen-plus for M2 P_SEG/P_CORRECT & CN grant relay');

    const LN = loadModule('learn/notes.js', { window: {} }).LearnNotes;
    const sent = 'Not only did the platinum catalyst halve the activation energy, but it also prevented unwanted side reactions at lower temperatures.';
    // Must STILL pass when ≥1 verbatim entry coexists with benign discontinuous frame
    eq(LN.notesMatchSentence({
      words: [{ w: 'catalyst', g: '催化剂' }],
      phrases: [{ p: 'Not only ... but also ...', g: '不仅……而且……' }],
      grammar: '倒装结构',
    }, sent), true, 'notesMatchSentence must keep some() semantics to preserve discontinuous frames & lemmas');

    // Must STILL block 0-hit Safari und wrong-side output
    eq(LN.notesMatchSentence({
      words: [{ w: '铂催化剂', g: 'platinum catalyst' }, { w: '活化能', g: 'activation energy' }],
      phrases: [{ p: '不仅……还……', g: 'not only ... but also ...' }],
      grammar: '中文复句',
    }, sent), false, 'notesMatchSentence must still reject 0-hit wrong-side translation notes');

    // Frozen learn-v1.json SHA-256 unchanged
    const sums = fs.readFileSync(
      path.join(ROOT, 'docs', 'qa', 'experiments', 'bm-bench-l1-learn-20261216', 'SHA256SUMS'),
      'utf8',
    );
    const learnLine = sums.split(/\r?\n/).find((l) => l.endsWith('bench/results/learn-v1.json'));
    ok(learnLine, 'missing learn-v1.json entry in SHA256SUMS');
    eq(sha256File(path.join(ROOT, 'bench', 'results', 'learn-v1.json')), learnLine.split(/\s+/)[0]);
  });
});

describe('BEL-406 Item 4 — L1.2 Grounding Taxonomy Classifier (classifyNoteGrounding)', () => {
  const classify = LearnBench.classifyNoteGrounding;

  test('classifies exact_verbatim entries across EN, JA, ZH and case/whitespace normalization', () => {
    const enSent = 'Under Basel III, systemically important banks must hold higher Common Equity Tier 1 capital ratios against liquidity shocks.';
    const enTr = '根据巴塞尔协议 III，系统重要性银行必须持有更高的普通股一级资本充足率以抵御流动性冲击。';
    eq(classify('Basel III', enSent, enTr), 'exact_verbatim');
    eq(classify('liquidity shocks', enSent, enTr), 'exact_verbatim');
    eq(classify('  COMMON   EQUITY TIER 1 ', enSent, enTr), 'exact_verbatim');

    const jaSent = 'どれほど精密な予測モデルを構築したところで、突発的な供給途絶までは完全に見通せない。';
    const jaTr = '无论构建多么精密的预测模型，都无法完全预见突发的供应中断。';
    eq(classify('予測モデル', jaSent, jaTr), 'exact_verbatim');
    eq(classify('供給途絶', jaSent, jaTr), 'exact_verbatim');

    const zhSent = '这份方案本身已经足够简洁，再强行塞入多余的审批环节无异于画蛇添足。';
    const zhTr = 'This proposal is already concise enough; forcing extra approval layers into it would only ruin it with superfluous additions.';
    eq(classify('画蛇添足', zhSent, zhTr), 'exact_verbatim');
    eq(classify('审批环节', zhSent, zhTr), 'exact_verbatim');
  });

  test('classifies benign_discontinuous_or_lemma across real EN, JA, and ZH L1.2 patterns', () => {
    // EN discontinuous frames & placeholder patterns
    const en05 = 'Not only did the platinum catalyst halve the activation energy, but it also prevented unwanted side reactions at lower temperatures.';
    const en05Tr = '铂催化剂不仅将活化能减半，还在较低温度下防止了不必要的副反应。';
    eq(classify('Not only ... but also ...', en05, en05Tr), 'benign_discontinuous_or_lemma');
    eq(classify('Not only ... but also', en05, en05Tr), 'benign_discontinuous_or_lemma');
    eq(classify('not only...but also...', en05, en05Tr), 'benign_discontinuous_or_lemma');
    eq(classify('Not only did ... but it also', en05, en05Tr), 'benign_discontinuous_or_lemma');
    eq(classify('Not only... but it also...', en05, en05Tr), 'benign_discontinuous_or_lemma');

    const en03 = 'Under Basel III, systemically important banks must hold higher Common Equity Tier 1 capital ratios against liquidity shocks.';
    const en03Tr = '根据巴塞尔协议 III，系统重要性银行必须持有更高的普通股一级资本充足率以抵御流动性冲击。';
    eq(classify('hold ... against', en03, en03Tr), 'benign_discontinuous_or_lemma');
    eq(classify('hold sth against sth', en03, en03Tr), 'benign_discontinuous_or_lemma');

    const en04 = 'The witness could barely bear the strain as the prosecution moved to bear down on the inconsistencies in his ledger.';
    const en04Tr = '随着检方开始紧追其账本中的矛盾之处，证人几乎承受不住压力。';
    eq(classify('move to do sth', en04, en04Tr), 'benign_discontinuous_or_lemma');
    eq(classify('move to do something', en04, en04Tr), 'benign_discontinuous_or_lemma');

    // EN omitted internal modifier / inflectional lemmas
    const en08 = 'Because the utility plans to levy a peak-hour charge, commuters prefer to charge their compact sedans overnight at home.';
    const en08Tr = '由于电力公司计划征收高峰时段附加费，通勤者更愿意夜间在家给紧凑型轿车充电。';
    eq(classify('levy a charge', en08, en08Tr), 'benign_discontinuous_or_lemma');

    const en02 = 'Seldom have central banks tightened monetary policy so rapidly while labor markets remained historically resilient.';
    const en02Tr = '各国央行很少在劳动力市场保持历史性韧性的同时如此迅速地收紧货币政策。';
    eq(classify('labor markets remained resilient', en02, en02Tr), 'benign_discontinuous_or_lemma');

    const en01 = 'After weeks of postponing the migration, the engineering team finally decided to bite the bullet and rewrite the storage layer.';
    eq(classify('postpone', en01, ''), 'benign_discontinuous_or_lemma');
    eq(classify('bit the bullet', en01, ''), 'benign_discontinuous_or_lemma');

    // JA discontinuous frames & dictionary-form verb lemmas
    const ja04 = '彼は顧客の信頼を懸けて交渉に臨み、重要な会議に三時間も時間をかけた。';
    const ja04Tr = '他赌上客户的信任投入谈判，在重要会议上花费了整整三个小时。';
    eq(classify('信頼を懸ける', ja04, ja04Tr), 'benign_discontinuous_or_lemma');
    eq(classify('交渉に臨む', ja04, ja04Tr), 'benign_discontinuous_or_lemma');
    eq(classify('時間をかける', ja04, ja04Tr), 'benign_discontinuous_or_lemma');

    const ja02 = 'どれほど精密な予測モデルを構築したところで、突発的な供給途絶までは完全に見通せない。';
    const ja02Tr = '无论构建多么精密的预测模型，都无法完全预见突发的供应中断。';
    eq(classify('どれほど〜たところで', ja02, ja02Tr), 'benign_discontinuous_or_lemma');
    eq(classify('予測モデルを構築する', ja02, ja02Tr), 'benign_discontinuous_or_lemma');
    eq(classify('見通す', ja02, ja02Tr), 'benign_discontinuous_or_lemma');
    eq(classify('～たところで', ja02, ja02Tr), 'benign_discontinuous_or_lemma');

    const ja01 = '繁忙期の店舗は猫の手も借りたいほど忙しく、アルバイトのシフト調整が追いつかない。';
    const ja01Tr = '旺季的门店忙得不可开交，兼职员工的排班调整根本跟不上。';
    eq(classify('～が追いつかない', ja01, ja01Tr), 'benign_discontinuous_or_lemma');
    eq(classify('～ほど', ja01, ja01Tr), 'benign_discontinuous_or_lemma');
    eq(classify('〜ほど忙しく', ja01, ja01Tr), 'benign_discontinuous_or_lemma');
    eq(classify('忙しい', ja01, ja01Tr), 'benign_discontinuous_or_lemma');

    const ja03 = '東海道新幹線のN700S系はバッテリー自走システムを備え、停電時でも安全な場所まで移動できる。';
    eq(classify('備える', ja03, ''), 'benign_discontinuous_or_lemma');

    const ja06 = '予算が限られているとはいえ、安全基準を妥協するわけにはいかない。';
    eq(classify('限る', ja06, ''), 'benign_discontinuous_or_lemma');

    // ZH discontinuous frames & separable verb-object lemmas (离合词)
    const zh02 = '与其事后耗费大量人力逐条排查故障，不如在发布前就把自动化门禁跑透。';
    const zh02Tr = 'Rather than spending massive effort troubleshooting incidents afterward, it is far better to run automated gates thoroughly before release.';
    eq(classify('与其……不如……', zh02, zh02Tr), 'benign_discontinuous_or_lemma');

    const zh04 = '老张打算趁天晴去集市打二两香油，顺便给远方的朋友打个电话问候近况。';
    const zh04Tr = 'Old Zhang plans to buy two taels of sesame oil at the market while the weather is clear, and call a distant friend to ask how things are going.';
    eq(classify('打电话', zh04, zh04Tr), 'benign_discontinuous_or_lemma');
    eq(classify('打香油', zh04, zh04Tr), 'benign_discontinuous_or_lemma');
  });

  test('catches Safari und wrong-side translation leaks and genuine hallucinations cleanly', () => {
    // 1. Safari und wrong-side leaks (EN sentence, ZH translation)
    const en05 = 'Not only did the platinum catalyst halve the activation energy, but it also prevented unwanted side reactions at lower temperatures.';
    const en05Tr = '铂催化剂不仅将活化能减半，还在较低温度下防止了不必要的副反应。';
    eq(classify('铂催化剂', en05, en05Tr), 'wrong_side_or_hallucinated');
    eq(classify('活化能', en05, en05Tr), 'wrong_side_or_hallucinated');
    eq(classify('不仅……还……', en05, en05Tr), 'wrong_side_or_hallucinated');
    eq(classify('副反应', en05, en05Tr), 'wrong_side_or_hallucinated');

    // 2. Wrong-side leaks (ZH sentence, EN translation)
    const zh02 = '与其事后耗费大量人力逐条排查故障，不如在发布前就把自动化门禁跑透。';
    const zh02Tr = 'Rather than spending massive effort troubleshooting incidents afterward, it is far better to run automated gates thoroughly before release.';
    eq(classify('rather than', zh02, zh02Tr), 'wrong_side_or_hallucinated');
    eq(classify('troubleshooting', zh02, zh02Tr), 'wrong_side_or_hallucinated');
    eq(classify('automated gates', zh02, zh02Tr), 'wrong_side_or_hallucinated');

    // 3. Wrong-side leaks (JA sentence, ZH translation — including partial Kanji overlap!)
    const ja02 = 'どれほど精密な予測モデルを構築したところで、突発的な供給途絶までは完全に見通せない。';
    const ja02Tr = '无论构建多么精密的预测模型，都无法完全预见突发的供应中断。';
    eq(classify('无法完全预见', ja02, ja02Tr), 'wrong_side_or_hallucinated');
    eq(classify('供应中断', ja02, ja02Tr), 'wrong_side_or_hallucinated');
    eq(classify('预测模型', ja02, ja02Tr), 'wrong_side_or_hallucinated');
    eq(classify('无论……都……', ja02, ja02Tr), 'wrong_side_or_hallucinated');

    // 4. Genuine hallucinations (including partial-overlap traps!)
    const en02 = 'Seldom have central banks tightened monetary policy so rapidly while labor markets remained historically resilient.';
    eq(classify('not only ... but also', en02, ''), 'wrong_side_or_hallucinated');
    eq(classify('quantitative easing', en02, ''), 'wrong_side_or_hallucinated');
    eq(classify('monetary stimulus', en02, ''), 'wrong_side_or_hallucinated');
    eq(classify('central committee', en02, ''), 'wrong_side_or_hallucinated');

    const en01 = 'After weeks of postponing the migration, the engineering team finally decided to bite the bullet and rewrite the storage layer.';
    eq(classify('bite the dust', en01, ''), 'wrong_side_or_hallucinated');

    const ja04 = '彼は顧客の信頼を懸けて交渉に臨み、重要な会議に三時間も時間をかけた。';
    eq(classify('信頼を裏切る', ja04, ''), 'wrong_side_or_hallucinated');
    eq(classify('時間を守る', ja04, ''), 'wrong_side_or_hallucinated');
    eq(classify('見直す', ja02, ja02Tr), 'wrong_side_or_hallucinated');

    const zh01 = '这份方案本身已经足够简洁，再强行塞入多余的审批环节无异于画蛇添足。';
    eq(classify('画龙点睛', zh01, ''), 'wrong_side_or_hallucinated');
    eq(classify('虽然……但是……', zh02, zh02Tr), 'wrong_side_or_hallucinated');

    // 5. Degenerate / placeholder-only / stopword-only traps
    const en04 = 'The witness could barely bear the strain as the prosecution moved to bear down on the inconsistencies in his ledger.';
    eq(classify('', en02, ''), 'wrong_side_or_hallucinated');
    eq(classify('   ', en02, ''), 'wrong_side_or_hallucinated');
    eq(classify('...', en05, en05Tr), 'wrong_side_or_hallucinated');
    eq(classify('〜', ja02, ja02Tr), 'wrong_side_or_hallucinated');
    eq(classify('do sth', en04, ''), 'wrong_side_or_hallucinated');
    eq(classify('something', en04, ''), 'wrong_side_or_hallucinated');
    eq(classify('in the', 'in a small room near the door', ''), 'wrong_side_or_hallucinated');
  });

  test('checkStrictSourceGrounded stays backward-compatible and exposes groundingBreakdown taxonomy', () => {
    const sent = 'Not only did the platinum catalyst halve the activation energy, but it also prevented unwanted side reactions at lower temperatures.';
    const tr = '铂催化剂不仅将活化能减半，还在较低温度下防止了不必要的副反应。';
    const res = LearnBench.checkStrictSourceGrounded({
      words: [
        { w: 'catalyst', g: '催化剂' },
        { w: '铂催化剂', g: 'wrong-side leak' },
      ],
      phrases: [
        { p: 'Not only ... but also ...', g: '不仅……而且……' },
        { p: 'quantum entanglement', g: 'hallucination' },
      ],
    }, sent, tr);

    eq(res.allGrounded, false);
    eq(res.totalEntries, 4);
    eq(res.groundedEntries, 1);
    eq(res.ungrounded.length, 3);
    eq(res.groundingBreakdown.exact_verbatim, 1);
    eq(res.groundingBreakdown.benign_discontinuous_or_lemma, 1);
    eq(res.groundingBreakdown.wrong_side_or_hallucinated, 2);
    ok(res.wrongSideOrHallucinated.includes('word:铂催化剂'));
    ok(res.wrongSideOrHallucinated.includes('phrase:quantum entanglement'));
    ok(!res.wrongSideOrHallucinated.includes('phrase:Not only ... but also ...'));
  });

  test('read-only audit over frozen bench/results/learn-v1.json archived ungroundedSamples confirms 18/18 benign cards (23/23 entries)', () => {
    const learn = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'learn-v1.json'), 'utf8'));
    const ds = LearnBench.loadDataset();
    const byId = Object.fromEntries(ds.noteSentences.map((n) => [n.id, n]));

    let sampleCards = 0;
    let sampleEntries = 0;
    let benignEntries = 0;
    let hallucinatedEntries = 0;

    for (const m of learn.submodules.L1_2_aiNotes.models) {
      for (const s of m.ungroundedSamples || []) {
        sampleCards++;
        const item = byId[s.id];
        ok(item, `missing dataset item ${s.id}`);
        for (const raw of s.ungrounded || []) {
          sampleEntries++;
          const phrase = raw.replace(/^(?:word|phrase):/, '');
          const cls = classify(phrase, item.text, item.tr);
          if (cls === 'benign_discontinuous_or_lemma') benignEntries++;
          else if (cls === 'wrong_side_or_hallucinated') hallucinatedEntries++;
        }
      }
    }

    eq(sampleCards, 18);
    eq(sampleEntries, 23);
    eq(benignEntries, 23);
    eq(hallucinatedEntries, 0);
  });
});

if (require.main === module) {
  run().then((pass) => process.exit(pass ? 0 : 1));
}
