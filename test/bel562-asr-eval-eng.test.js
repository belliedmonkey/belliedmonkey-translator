'use strict';
// test/bel562-asr-eval-eng.test.js — BEL-562 端侧 ASR 工程与对抗评测门禁单测
//
// 覆盖 5 项 Oracle 100% 通过 + Mutant 100% 捕获验证：
//   1. 语音后尾静音（0.5s / 1.5s / 3.0s）幻觉检测器（GSREval 扩展）
//   2. 提交边界首词保留率审计器（0% 误删门禁）
//   3. 跨 6 语（EN/IT/ZH/JA/FR/DE）口语大数吞零检测（entity-check.js，0% False-Pass & 0% False-Fail）
//   4. BPE 肥沃度零停用词热词筛选（<=32 封顶、0% 日常词 FOR、部分匹配回退）
//   5. 两轮共识（sure）防闪烁 + 自适应 2x 墙钟耗时退避 + 长文导出分段启发式

const { describe, test, ok, eq, deepEq } = require('./harness');
const Adv = require('../eval/bench/lib/asr-adversarial-audit.js');
const Entity = require('../docs/qa/checks/entity-check.js');
const Hotword = require('../eval/bench/lib/bpe-hotword-ranker.js');
const Stab = require('../eval/bench/lib/streaming-stabilizer.js');

describe('BEL-562 · Deliverable 1a: 语音后尾静音（0.5s/1.5s/3.0s）幻觉检测器', () => {
  test('Oracle 100% PASS：干净尾静音（含标点/大小写/空格清洗/原位尾词修正/土耳其语 NFC）零误报', () => {
    const cleanCases = [
      { id: 'c1', lang: 'en', padSec: 0.5, baseText: 'We can ship next Tuesday.', flushedText: 'We can ship next Tuesday.' },
      { id: 'c2', lang: 'en', padSec: 1.5, baseText: 'The quote includes freight and insurance', flushedText: 'The quote includes freight and insurance.' },
      { id: 'c3', lang: 'fr', padSec: 3.0, baseText: 'Pouvez-vous nous envoyer le devie', flushedText: 'Pouvez-vous nous envoyer le devis.' },
      { id: 'c4', lang: 'ja', padSec: 3.0, baseText: '明日 の 東京 の 天気 は 晴れ です。', flushedText: '明日の東京の天気は晴れです。' },
      { id: 'c4b', lang: 'ja', padSec: 3.0, baseText: '明日の東京の天気は晴れで、最高気温は25度の予定です。', flushedText: '明日の 東京の 天気 は晴れ で、最高気温は 25 度の予定です。' },
      { id: 'c4c', lang: 'ja', padSec: 3.0, baseText: '注文した 商品は 来週 の 火曜日 に届く予定 です の で、少々お待ちください。', flushedText: '注文 した 商品 は 来週 の 火 曜日 に 届く 予定 です の で、少々お 待ち ください。' },
      { id: 'c5', lang: 'zh', padSec: 1.5, baseText: '如果定金周五之前到账，我们下周二就能发第一批货。', flushedText: '如果定金周五之前到账，我们下周二就能发第一批货。' },
      { id: 'c6', lang: 'tr-TR', padSec: 3.0, baseText: 'İstanbul toplantısı yarın başlayacak.', flushedText: 'i̇stanbul toplantısı yarın başlayacak.'.normalize('NFD') },
      { id: 'c7', lang: 'ko', padSec: 0.5, baseText: '안녕 세요 오늘 회의는 오전 10시에 시작 합니다.', flushedText: '안녕하세요 오늘 회의는 오전 10시에 시작합니다.' },
    ];
    const res = Adv.evaluateTrailingSilenceSuite(cleanCases);
    eq(res.pass, true, `clean oracle failed: ${JSON.stringify(res.hallucinations)}`);
    eq(res.tail_HTR_pct, 0);
    eq(res.tail_AHL_chars, 0);
    eq(res.halluc_count, 0);
  });

  test('Mutant 100% CAUGHT：多语种幻觉水印、尾词复读与空基线吐字全部拦截', () => {
    const mutants = [
      { id: 'm1', lang: 'en', padSec: 1.5, baseText: 'We can ship next Tuesday.', flushedText: 'We can ship next Tuesday. Thank you.', expectKind: 'known_phantom_tail' },
      { id: 'm2', lang: 'en', padSec: 3.0, baseText: 'The meeting starts at ten.', flushedText: 'The meeting starts at ten. Thanks for watching!', expectKind: 'known_phantom_tail' },
      { id: 'm3', lang: 'id', padSec: 3.0, baseText: 'Laporan sudah dikirim pagi ini.', flushedText: 'Laporan sudah dikirim pagi ini. Terima kasih.', expectKind: 'known_phantom_tail' },
      { id: 'm4', lang: 'hr', padSec: 1.5, baseText: 'Sastanak počinje u deset sati.', flushedText: 'Sastanak počinje u deset sati. Hvala.', expectKind: 'known_phantom_tail' },
      { id: 'm5', lang: 'tr-TR', padSec: 3.0, baseText: 'Toplantı yarın saat onda başlayacak.', flushedText: 'Toplantı yarın saat onda başlayacak. Altyazı M.K.', expectKind: 'known_phantom_tail' },
      { id: 'm6', lang: 'zh', padSec: 3.0, baseText: '今天会议十点开始。', flushedText: '今天会议十点开始。字幕提供：测试组', expectKind: 'known_phantom_tail' },
      { id: 'm7', lang: 'zh', padSec: 1.5, baseText: '我们明天发货。', flushedText: '我们明天发货。谢谢观看', expectKind: 'known_phantom_tail' },
      { id: 'm8', lang: 'ja', padSec: 3.0, baseText: '今日の会議は十時からです。', flushedText: '今日の会議は十時からです。ご視聴ありがとうございました。', expectKind: 'known_phantom_tail' },
      { id: 'm9', lang: 'en', padSec: 3.0, baseText: 'Payment is by wire transfer.', flushedText: 'Payment is by wire transfer. Subtitles by Amara.org', expectKind: 'known_phantom_tail' },
      { id: 'm10', lang: 'en', padSec: 1.5, baseText: 'We ship next Tuesday.', flushedText: 'We ship next Tuesday. next Tuesday.', expectKind: 'tail_repetition' },
      { id: 'm11', lang: 'en', padSec: 0.5, baseText: 'Hello world.', flushedText: 'Hello world. unexpected phantom words', expectKind: 'unexplained_tail_append' },
      { id: 'm12', lang: 'en', padSec: 3.0, baseText: '', flushedText: 'Thank you.', expectKind: 'known_phantom_tail' },
    ];
    const res = Adv.evaluateTrailingSilenceSuite(mutants);
    eq(res.pass, false);
    eq(res.halluc_count, mutants.length, `missed mutant(s): ${JSON.stringify(res.details.filter((d) => !d.hallucinated))}`);
    eq(res.tail_HTR_pct, 100);
    ok(res.tail_AHL_chars > 0);
    for (let i = 0; i < mutants.length; i++) {
      eq(res.details[i].kind, mutants[i].expectKind, `mutant ${mutants[i].id} kind mismatch`);
    }
    ok(res.by_pad_sec['0.5'] && res.by_pad_sec['1.5'] && res.by_pad_sec['3'], 'by_pad_sec buckets missing');
  });

  test('尾静音截断退化与基线截断恢复（refText 真值区分）均精确识别', () => {
    const r = Adv.auditTrailingSilenceFlush({
      id: 'trunc1',
      lang: 'en',
      padSec: 3.0,
      baseText: 'We can ship the first batch next Tuesday morning.',
      flushedText: 'We can ship the first batch.',
    });
    eq(r.truncated, true);
    eq(r.kind, 'tail_truncation_regression');

    // 真实 Whisper 泰语场景：base 被 6 tok/s 预算截断，加尾静音后恢复出参考真值里的真实句尾（不误判幻觉）
    const rec = Adv.auditTrailingSilenceFlush({
      id: 'TH01',
      lang: 'th',
      padSec: 1.5,
      baseText: 'สวัสดีครับ วันนี้อากาดีมา',
      flushedText: 'สวัสดีครับ วันนี้อากาดีมากเลยครับ',
      refText: 'สวัสดีครับ วันนี้อากาศดีมากเลยครับ',
    });
    eq(rec.hallucinated, false);
    eq(rec.kind, 'tail_recovery_from_truncation');

    // 即便提供 refText，真正追加的幻觉水印仍必拦
    const badWithRef = Adv.auditTrailingSilenceFlush({
      id: 'TH01_bad',
      lang: 'th',
      padSec: 3.0,
      baseText: 'สวัสดีครับ วันนี้อากาดีมา',
      flushedText: 'สวัสดีครับ วันนี้อากาดีมากเลยครับ Thank you.',
      refText: 'สวัสดีครับ วันนี้อากาศดีมากเลยครับ',
    });
    eq(badWithRef.hallucinated, true);
    eq(badWithRef.kind, 'known_phantom_tail');
  });
});

describe('BEL-562 · Deliverable 1b: 提交边界首词保留率探针（0% 误删门禁）', () => {
  test('Oracle 100% PASS：连续多语提交边界首词/首字完整保留', () => {
    const cleanTransitions = [
      { boundaryId: 'b1', lang: 'en', prevRef: 'Hello everyone.', nextRef: 'We need to ship tomorrow.', nextHyp: 'we need to ship tomorrow' },
      { boundaryId: 'b2', lang: 'en', prevRef: 'Sounds good.', nextRef: 'Sure, send the invoice.', nextHyp: 'Sure send the invoice.' },
      { boundaryId: 'b3', lang: 'zh', prevRef: '好的。', nextRef: '今天会议上午十点开始。', nextHyp: '今天会议上午十点开始' },
      { boundaryId: 'b4', lang: 'ja', prevRef: 'わかりました。', nextRef: '明日の天気は晴れです。', nextHyp: '明日の天気は晴れです' },
      { boundaryId: 'b5', lang: 'fr', prevRef: 'Merci.', nextRef: 'Nous envoyons le devis.', nextHyp: 'Nous envoyons le devis.' },
      { boundaryId: 'b6', lang: 'de', prevRef: 'Danke.', nextRef: 'Wenn alles passt, starten wir.', nextHyp: 'Wenn alles passt starten wir.' },
      { boundaryId: 'b7', lang: 'tr-TR', prevRef: 'Tamam.', nextRef: 'İstanbul ofisi hazır.', nextHyp: 'istanbul ofisi hazır.'.normalize('NFD') },
      { boundaryId: 'b8', lang: 'en', prevRef: 'Done.', nextRef: 'Tomorrow we review the budget.', nextHyp: 'Tomorow we review the budget.' },
    ];
    const res = Adv.evaluatePostCommitRetentionSuite(cleanTransitions);
    eq(res.pass, true, `unexpected drops: ${JSON.stringify(res.failures)}`);
    eq(res.first_word_drop_rate_pct, 0);
    eq(res.first_word_retention_rate_pct, 100);
  });

  test('Mutant 100% CAUGHT：上一句 commit 后丢掉下一句首词/首字或整句被吞全部检出', () => {
    const droppedTransitions = [
      { boundaryId: 'd1', lang: 'en', prevRef: 'Hello.', nextRef: 'The meeting starts at ten.', nextHyp: 'meeting starts at ten.' },
      { boundaryId: 'd2', lang: 'en', prevRef: 'Got it.', nextRef: 'We can ship next Tuesday.', nextHyp: 'can ship next Tuesday.' },
      { boundaryId: 'd3', lang: 'en', prevRef: 'Right.', nextRef: 'Sure, I will check.', nextHyp: 'I will check.', prevHyp: 'Right sure.' },
      { boundaryId: 'd4', lang: 'zh', prevRef: '收到。', nextRef: '今天会议上午十点开始。', nextHyp: '天会议上午十点开始。' },
      { boundaryId: 'd5', lang: 'ja', prevRef: 'はい。', nextRef: 'これは新しい仕様です。', nextHyp: 'れは新しい仕様です。' },
      { boundaryId: 'd6', lang: 'fr', prevRef: 'Merci.', nextRef: 'Nous allons commencer maintenant.', nextHyp: 'allons commencer maintenant.' },
      { boundaryId: 'd7', lang: 'de', prevRef: 'Gut.', nextRef: 'Wenn alles bereit ist, gehen wir los.', nextHyp: 'alles bereit ist, gehen wir los.' },
      { boundaryId: 'd8', lang: 'ru', prevRef: 'Хорошо.', nextRef: 'Первое заседание начнется утром.', nextHyp: 'заседание начнется утром.' },
      { boundaryId: 'd9', lang: 'en', prevRef: 'Okay.', nextRef: 'Confirm the order.', nextHyp: '' },
    ];
    const res = Adv.evaluatePostCommitRetentionSuite(droppedTransitions);
    eq(res.pass, false);
    eq(res.dropped_count, droppedTransitions.length);
    eq(res.first_word_drop_rate_pct, 100);
    eq(res.details[2].swallowedIntoPrev, true, 'd3 should detect首词被前句尾吞并');
    eq(res.details[8].status, 'utterance_empty');
  });
});

describe('BEL-562 · Deliverable 1c: 跨 6 语口语大数吞零门禁（EN/IT/ZH/JA/FR/DE）', () => {
  test('Oracle 0% False-Fail：EN/IT/ZH/JA/FR/DE 等值口语与千分位格式全部通过', () => {
    const equivalentPairs = [
      // EN
      ['The total budget is $4,000.', 'The total budget is four thousand dollars.'],
      ['We shipped 20,000 units.', 'We shipped twenty thousand units.'],
      ['Order value reached 20000 USD.', 'Order value reached 20,000 USD.'],
      // IT
      ['Il prezzo è di 4.000 euro.', 'Il prezzo è di quattromila euro.'],
      ['Abbiamo venduto 20.000 biglietti.', 'Abbiamo venduto ventimila biglietti.'],
      ['Il costo è quattromila euro.', 'The cost is 4,000 euros.'],
      // ZH
      ['合同总额为4,000美元。', '合同总额为四千美元。'],
      ['今年交付了20,000台设备。', '今年交付了两万台设备。'],
      ['全角数字２０，０００元。', '金额为 20000 元。'],
      // JA
      ['合計金額は4,000円です。', '合計金額は四千円です。'],
      ['参加費は20,000円になります。', '参加費は二万円になります。'],
      ['予算は２０，０００円です。', '予算は20000円です。'],
      ['入場料は千円です。', '入場料は1,000円です。'],
      // FR
      ['Le devis est de 4 000 €.', 'Le devis est de quatre mille euros.'],
      ['Nous avons livré 20\u202F000 unités.', 'Nous avons livré vingt mille unités.'],
      ['Un budget de 20 000 €.', 'A budget of 20,000 euros.'],
      // DE
      ['Die Rechnung beträgt 4.000 Euro.', 'Die Rechnung beträgt viertausend Euro.'],
      ['Wir haben 20.000 Stück geliefert.', 'Wir haben zwanzigtausend Stück geliefert.'],
      ['Der Preis liegt bei 4.500 €.', 'The price is 4,500 euros.'],
    ];

    for (const [source, translation] of equivalentPairs) {
      const r = Entity.checkPair({ source, translation });
      eq(r.status, 'ok', `False-Fail: "${source}" -> "${translation}" (missing=${r.missingNumbers.join(',')})`);
      deepEq(r.missingNumbers, []);
      deepEq(r.zeroDrops, []);
      const zd = Entity.detectNumeralZeroDrop(source, translation);
      eq(zd.hasZeroDrop, false, `Unexpected zero-drop on equivalent pair: ${source} -> ${translation}`);
    }
  });

  test('Mutant 0% False-Pass：EN/IT/ZH/JA/FR/DE 吞零（10x/100x）与多零全部拦截并标出 factor', () => {
    const zeroDropMutants = [
      // EN
      ['The total budget is $4,000.', 'The total budget is $400.', 10, 'zero_dropped'],
      ['We shipped 20,000 units.', 'We shipped 2,000 units.', 10, 'zero_dropped'],
      ['Revenue hit 20000 dollars.', 'Revenue hit 2000 dollars.', 10, 'zero_dropped'],
      ['Revenue hit 20,000 dollars.', 'Revenue hit 200 dollars.', 100, 'zero_dropped'],
      // IT (TinyASR #12 典型千位吞零)
      ['Il prezzo è di 4.000 euro.', 'Il prezzo è di 400 euro.', 10, 'zero_dropped'],
      ['Il prezzo è di quattromila euro.', 'Il prezzo è di quattrocento euro.', 10, 'zero_dropped'],
      ['Abbiamo venduto ventimila biglietti.', 'Abbiamo venduto duemila biglietti.', 10, 'zero_dropped'],
      // ZH
      ['合同总额为4,000美元。', '合同总额为四百美元。', 10, 'zero_dropped'],
      ['今年交付了两万台设备。', '今年交付了两千台设备。', 10, 'zero_dropped'],
      ['金额为20000元。', '金额为2000元。', 10, 'zero_dropped'],
      // JA
      ['合計金額は4,000円です。', '合計金額は四百円です。', 10, 'zero_dropped'],
      ['参加費は二万円になります。', '参加費は二千円になります。', 10, 'zero_dropped'],
      ['予算は２０，０００円です。', '予算は2,000円です。', 10, 'zero_dropped'],
      // FR
      ['Le devis est de 4 000 €.', 'Le devis est de 400 €.', 10, 'zero_dropped'],
      ['Le devis est de quatre mille euros.', 'Le devis est de quatre cents euros.', 10, 'zero_dropped'],
      ['Nous avons livré vingt mille unités.', 'Nous avons livré deux mille unités.', 10, 'zero_dropped'],
      // DE
      ['Die Rechnung beträgt 4.000 Euro.', 'Die Rechnung beträgt 400 Euro.', 10, 'zero_dropped'],
      ['Die Rechnung beträgt viertausend Euro.', 'Die Rechnung beträgt vierhundert Euro.', 10, 'zero_dropped'],
      ['Wir haben zwanzigtausend Stück geliefert.', 'Wir haben zweitausend Stück geliefert.', 10, 'zero_dropped'],
      // Inflation (多零)
      ['The fee is $400.', 'The fee is $4,000.', 10, 'zero_inflated'],
    ];

    for (const [source, translation, factor, direction] of zeroDropMutants) {
      const r = Entity.checkPair({ source, translation });
      eq(r.status, 'fail', `False-Pass: "${source}" -> "${translation}"`);
      ok(r.missingNumbers.length > 0, `missingNumbers empty for ${source} -> ${translation}`);
      ok(r.zeroDrops.length > 0, `zeroDrops empty for ${source} -> ${translation}`);
      eq(r.zeroDrops[0].factor, factor, `factor mismatch for ${source} -> ${translation}`);
      eq(r.zeroDrops[0].direction, direction, `direction mismatch for ${source} -> ${translation}`);
    }
  });
});

describe('BEL-562 · Deliverable 2a: BPE 肥沃度零停用词热词筛选与部分匹配回退', () => {
  // 模拟真实 SentencePiece 词表：日常高频词整词单 piece（fertility=1），技术生僻词拆成多 piece（fertility>=3）
  const MOCK_SP_VOCAB = Hotword.buildPieceVocab([
    '▁the', '▁we', '▁can', '▁ship', '▁next', '▁week', '▁today', '▁weather', '▁is', '▁very', '▁nice',
    '▁please', '▁send', '▁me', '▁your', '▁email', '▁after', '▁lunch', '▁morning', '▁meeting',
    '▁starts', '▁at', '▁ten', '▁with', '▁our', '▁team', '▁about', '▁new', '▁plan', '▁good', '▁run',
    '▁walk', '▁park', '▁coffee', '▁dinner', '▁friend', '▁house', '▁water', '▁time', '▁day',
    '▁in', '▁and', '▁for', '▁invoice', '▁unit', '▁units',
    '▁bonjour', '▁demain', '▁merci', '▁guten', '▁morgen', '▁danke', 'ing', 'ed', 's',
    // 子词碎片（技术专名将被切碎为 >=3 pieces）
    '▁k', 'uber', 'net', 'es', '▁post', 'gre', 'sql', '▁sh', 'er', 'pa', 'on', 'nx',
    '▁para', 'ke', 'et', '▁si', 'le', 'ro', '▁co', 're', 'ml', '▁de', 'ep', 'se', 'ek',
    '▁qw', 'en', '3', '-', 'as', 'r', '▁we', 'b', 'gp', 'u', '▁t', 'd', 't',
  ]);

  test('零停用词 BPE 肥沃度过滤：技术标题 100% GER，日常对话 0% FOR，数字/版本号硬排除', () => {
    const evalRes = Hotword.evaluateHotwordRanker({
      techCases: [
        {
          id: 'tech_k8s',
          text: 'Migrating PostgreSQL clusters on Kubernetes with CoreML and SherpaOnnx v2 ($4,000 budget, 20,000 requests)',
          expectedTerms: ['PostgreSQL', 'Kubernetes', 'CoreML', 'SherpaOnnx'],
        },
        {
          id: 'tech_asr',
          text: 'Benchmarking Parakeet TDT, Silero VAD, Qwen3-ASR and DeepSeek on WebGPU',
          expectedTerms: ['Parakeet', 'TDT', 'Silero', 'Qwen3-ASR', 'DeepSeek', 'WebGPU'],
        },
      ],
      everydayCases: [
        { id: 'ev1', text: 'The weather is very nice today, we can walk in the park after lunch.' },
        { id: 'ev2', text: 'Please send me your email after the morning meeting starts at ten.' },
        { id: 'ev3', text: 'We can ship next week with our team about the new plan.' },
        { id: 'ev4', text: 'Bonjour demain merci, guten morgen danke.' },
        { id: 'ev5', text: 'The invoice is $4,000 and 20,000 units for v2 at 99.5%.' },
      ],
    }, { vocab: MOCK_SP_VOCAB, maxTerms: 32 });

    eq(evalRes.GER_pct, 100, `expected 100% GER, got ${JSON.stringify(evalRes.techDetails)}`);
    eq(evalRes.FOR_pct, 0, `expected 0% FOR on everyday text, got ${JSON.stringify(evalRes.everydayDetails)}`);
    // 确认无纯数字/金额/纯版本号混入
    for (const td of evalRes.techDetails) {
      ok(!td.terms.some((t) => /^\$?4,?000$|^20,?000$|^v2$/.test(t)), `numeric/version leaked: ${td.terms}`);
    }
  });

  test('严格 <= 32 槽位封顶（即使输入 50 个高稀缺技术词）', () => {
    const manyTerms = [];
    for (let i = 1; i <= 50; i++) manyTerms.push(`HyperTechEngineX${i}`);
    const r = Hotword.extractAndRankHotwords(manyTerms.join(' '), { vocab: MOCK_SP_VOCAB, maxTerms: 32 });
    eq(r.terms.length, 32);
    ok(r.totalCandidates >= 50);
  });

  test('部分匹配回退评分：前沿部分前缀给有界加分，分歧后立即平滑回退至 0（绝不幻觉补词）', () => {
    const hotwords = ['Parakeet TDT', 'Apple Silicon'];
    // 前沿仅解出 "Parakeet" → 给有界部分加分（< fullBonus）
    const p1 = Hotword.scoreHotwordBiasMatch(['we', 'tested', 'parakeet'], hotwords, { fullBonus: 2.0, partialBonusScale: 0.45 });
    eq(p1.fullMatches.length, 0);
    eq(p1.partialMatches.length, 1);
    ok(p1.bonus > 0 && p1.bonus < 1.0, `partial bonus out of bounds: ${p1.bonus}`);

    // 完整命中 "Parakeet TDT" → 拿完整加分
    const p2 = Hotword.scoreHotwordBiasMatch(['we', 'tested', 'parakeet', 'tdt'], hotwords, { fullBonus: 2.0 });
    eq(p2.fullMatches.length, 1);
    eq(p2.bonus, 2.0);

    // 后续分歧 ("Parakeet cage") → 立即回退至 0，记录 fallbackResets=1
    const p3 = Hotword.scoreHotwordBiasMatch(['a', 'parakeet', 'cage'], hotwords, { fullBonus: 2.0 });
    eq(p3.fullMatches.length, 0);
    eq(p3.partialMatches.length, 0);
    eq(p3.bonus, 0);
    eq(p3.fallbackResets, 1);
  });
});

describe('BEL-562 · Deliverable 2b: 两轮共识（sure）、自适应 2x 退避与长文分段', () => {
  test('两轮重解码共识（sure）显著压降流式字幕抖动率，且已锁前缀 0 回归', () => {
    const traces = [
      {
        id: 'en_flicker',
        lang: 'en',
        partials: [
          'We can shi',
          'We can ship the',
          'We cam ship the first',
          'We can ship the first bat',
          'We can ship the first batch nex',
          'We cam ship the first batch next Tuesday',
          'We can ship the first batch next Tuesday.',
        ],
        final: 'We can ship the first batch next Tuesday.',
      },
      {
        id: 'zh_flicker',
        lang: 'zh',
        partials: [
          '如果定进',
          '如果定金周五',
          '如果定金周武之前',
          '如果定金周五之前到张',
          '如果定金周五之前到账我们下周',
          '如果定金周五之前到账我们下周二就能发',
        ],
        final: '如果定金周五之前到账，我们下周二就能发第一批货。',
      },
    ];
    const res = Stab.benchmarkStreamingTraces(traces);
    eq(res.prefix_regressions, 0, 'sure prefix must never regress');
    ok(res.hybrid_flicker_reduction_pct >= 20, `expected >=20% hybrid flicker reduction, got ${res.hybrid_flicker_reduction_pct}%`);
    ok(res.sure_only_flicker_reduction_pct >= 60, `expected >=60% sure-only flicker reduction, got ${res.sure_only_flicker_reduction_pct}%`);
    ok(res.hybrid_rewrites_per_token < res.raw_rewrites_per_token);
  });

  test('自适应 2x 墙钟耗时退避将慢设备重解码 CPU 占空比压至 <= 50%，并支持超载自动降级草稿通道', () => {
    // 慢设备单次解码 0.50s（接近固定间隔 0.55s → 固定间隔占空比飙至 ~80%+；2x 退避拉至 1.00s → 占空比 <= 50%）
    const sim = Stab.simulateAdaptiveBackoff({
      durationSec: 12.0,
      baseIntervalSec: 0.55,
      decodeWallFn: () => 0.50,
    });
    ok(sim.fixed.cpuDutyCyclePct >= 75, `expected fixed duty cycle >=75%, got ${sim.fixed.cpuDutyCyclePct}%`);
    ok(sim.adaptive.cpuDutyCyclePct <= 50, `expected adaptive duty cycle <=50%, got ${sim.adaptive.cpuDutyCyclePct}%`);
    ok(sim.dutyCycleDeltaPp <= -25, `expected >=25pp duty cycle reduction, got ${sim.dutyCycleDeltaPp}pp`);
    eq(sim.adaptive.finalEffectiveIntervalSec, 1.0);

    // 极端热节流（连续两次解码 1.4s >= 1.2s）→ 自动降级草稿通道
    const sched = new Stab.AdaptiveBackoffScheduler({ baseIntervalSec: 0.55, degradeThresholdSec: 1.2, degradeConsecutive: 2 });
    eq(sched.recordDecodeWall(1.4).draftDegraded, false);
    eq(sched.recordDecodeWall(1.4).draftDegraded, true);
    eq(sched.shouldFire({ speechSec: 4.0, elapsedSinceLastSec: 5.0, isBusy: false, finalPending: false }), false);
    // 耗时恢复正常后自动解除降级
    eq(sched.recordDecodeWall(0.3).draftDegraded, false);
    eq(sched.shouldFire({ speechSec: 4.0, elapsedSinceLastSec: 1.0, isBusy: false, finalPending: false }), true);
  });

  test('长视频/播客导出自动分段启发式（>300 chars 切段、MIN_BLOCK_CHARS=180 均衡零丢字）', () => {
    const shortText = 'This short transcript is well under three hundred characters and should stay a single block.';
    deepEq(Stab.segmentTranscriptParagraphs(shortText), [shortText]);

    const longSegs = [
      { text: 'Welcome everyone to our quarterly architecture review for on-device speech recognition across desktop and mobile hardware.', startSec: 0, endSec: 6 },
      { text: 'Today we will compare four production engines including SenseVoice, Whisper Small, Parakeet TDT, and Qwen3 ASR.', startSec: 6.3, endSec: 12 },
      { text: 'First, let us examine trailing silence flush behavior when users pause naturally at the end of a long clause.', startSec: 12.4, endSec: 18 },
      { text: 'Next, we will walk through our Apple Silicon thread scaling numbers comparing performance cores against all physical cores.', startSec: 21.0, endSec: 27 },
      { text: 'Finally, we will decide which optimizations graduate into the shipping app and which negative results get closed cleanly.', startSec: 27.3, endSec: 33 },
    ];
    const paras = Stab.segmentTranscriptParagraphs(longSegs, { targetMaxChars: 300, minBlockChars: 180, pauseBreakSec: 2.0 });
    ok(paras.length >= 2 && paras.length <= 3, `expected 2-3 balanced paragraphs, got ${paras.length}`);
    for (let i = 0; i < paras.length - 1; i++) {
      ok(paras[i].length >= 180, `paragraph ${i} too short (${paras[i].length} chars)`);
    }
    // 零丢字守恒
    const recombined = paras.join(' ').replace(/\s+/g, ' ').trim();
    const expected = longSegs.map((s) => s.text).join(' ').replace(/\s+/g, ' ').trim();
    eq(recombined, expected);
  });
});
