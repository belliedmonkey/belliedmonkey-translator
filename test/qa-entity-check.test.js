'use strict';
// Tests for docs/qa/checks/entity-check.js — the deterministic number/name check
// that backs the LLM judges.

const { describe, test, ok, eq, deepEq } = require('./harness');
const {
  checkPair, extractNumbers, extractLatinTokens, extractProperish, cnNumber,
} = require('../docs/qa/checks/entity-check.js');

const nums = (s) => extractNumbers(s).sort();

describe('qa entity check', () => {

test('entity-check: plain numbers and thousands separators', () => {
  deepEq(nums('from 1,694 to 2005'), ['1694', '2005'].sort());
  deepEq(nums('10 agents'), ['10']);
});

test('entity-check: composed and mixed fractions', () => {
  deepEq(nums('29¾ inches by 24½'), ['24.5', '29.75'].sort());
  deepEq(nums('29又四分之三英寸'), ['29.75']);
  deepEq(nums('24有二分之一英寸'), ['24.5']);
  deepEq(nums('29, 3/4 inches'), ['29.75']);
  deepEq(nums('two and a half hours'), ['2.5']);
});

test('entity-check: superscripts and exponents', () => {
  deepEq(nums('10¹² parts'), ['1012']);
  deepEq(nums('10⁻¹²'), ['10^-12']);
  deepEq(nums('10−12'), ['10^-12']);
  deepEq(nums('10^-12'), ['10^-12']);
  deepEq(nums('10^{-12}'), ['10^-12']);
});

test('entity-check: spoken English and Chinese negative-exponent prose (BEL-388)', () => {
  deepEq(nums('precision of 10 to the power of negative 12'), ['10^-12']);
  deepEq(nums('precision of 10 to the minus 12'), ['10^-12']);
  deepEq(nums('precision of 10 to the -12 power'), ['10^-12']);
  deepEq(nums('precision of 10 to the negative 12th power'), ['10^-12']);
  deepEq(nums('precision of ten to the power of negative twelve'), ['10^-12']);
  deepEq(nums('precision of ten to the minus twelfth power'), ['10^-12']);
  deepEq(nums('precision of 10 raised to -12'), ['10^-12']);
  deepEq(nums('精度达到 10的负12次方'), ['10^-12']);
  deepEq(nums('精度达到 10 的负 12 次幂'), ['10^-12']);
  deepEq(nums('精度达到十的负十二次方'), ['10^-12']);
  deepEq(nums('精度达到10的-12次方'), ['10^-12']);

  // Non-exponents & wrong-sign expressions must NOT collapse to 10^-12.
  deepEq(nums('from 10 to -12 degrees'), ['10', '12']);
  deepEq(nums('10 to the negative side'), ['10']);
  ok(!nums('10 to the 12th power').includes('10^-12'));
  ok(!nums('10的12次方').includes('10^-12'));

  // Pair matching: 10⁻¹² <-> English/Chinese negative-exponent prose passes.
  for (const translation of [
    'Experiments have confirmed this to a precision of 10 to the power of negative 12.',
    'Experiments have confirmed this to a precision of 10 to the minus 12.',
    'Experiments have confirmed this to a precision of 10 to the -12 power.',
    'Experiments have confirmed this to a precision of 10^-12.',
    '实验已将该精度验证至 10的负12次方。',
  ]) {
    const r = checkPair({ source: '目前实验已证实精度在 10⁻¹² 以内。', translation });
    eq(r.status, 'ok', 'expected ok for: ' + translation);
    deepEq(r.missingNumbers, []);
  }

  // Negative cases: missing sign, wrong exponent, or omitted exponent must STILL fail!
  for (const bad of [
    'Experiments have confirmed this to a precision of 10 to the 12th power.',
    'Experiments have confirmed this to a precision of 10 to the power of negative 11.',
    'Experiments have confirmed this to a very high precision.',
    '实验已将该精度验证至 10的12次方。',
  ]) {
    const r = checkPair({ source: '目前实验已证实精度在 10⁻¹² 以内。', translation: bad });
    eq(r.status, 'fail', 'expected fail for: ' + bad);
    deepEq(r.missingNumbers, ['10^-12']);
  }
});

test('entity-check: Chinese numerals need a measure word', () => {
  deepEq(nums('十三个州'), ['13']);
  deepEq(nums('五倍'), ['5']);
  deepEq(nums('一些公园'), []);       // 一 is an article here
  deepEq(nums('一张万能卡'), []);      // same
  deepEq(nums('二十四'), []);
});

test('entity-check: English number words', () => {
  deepEq(nums('ten agents'), ['10']);
  deepEq(nums('five times the force'), ['5']);
  deepEq(nums('no one knows'), []); // pronoun, not a number
});

test('entity-check: ratios stay whole', () => {
  deepEq(nums('1:1 and 3:2 and 5:2'), ['1:1', '3:2', '5:2']);
  deepEq(nums('1:1'), ['1:1']);
});

test('entity-check: cnNumber', () => {
  eq(cnNumber('十三'), 13);
  eq(cnNumber('二十四'), 24);
  eq(cnNumber('两百'), 200);
  eq(cnNumber('一千零五'), 1005);
  eq(cnNumber('一些'), null);
});

test('entity-check: a missing number fails the pair', () => {
  const r = checkPair({ source: 'The FBI must assign 10 agents.', translation: '联邦调查局必须指派探员。' });
  eq(r.status, 'fail');
  deepEq(r.missingNumbers, ['10']);
});

test('entity-check: spelled-out numbers satisfy the digit', () => {
  const r = checkPair({ source: '必须指派 10 名探员', translation: 'must assign ten agents' });
  eq(r.status, 'ok');
});

test('entity-check: an English month satisfies 12月', () => {
  const r = checkPair({ source: '于当年12月的一篇论文', translation: 'in a paper that December' });
  eq(r.status, 'ok');
  const bad = checkPair({ source: '于当年12月的一篇论文', translation: 'in a paper that year' });
  eq(bad.status, 'fail');
});

test('entity-check: a Latin token dropped from a Chinese source warns', () => {
  const r = checkPair({ source: '买一张万能卡（Wild Card）也有不少好处，带着这张卡可以进入南非的一些公园。', translation: 'Buying a Universal Card also has many benefits.' });
  eq(r.status, 'warn');
  deepEq(r.missingTerms, ['Wild']);
});

test('entity-check: glossary accepts listed renderings', () => {
  const g = [{ term: 'Wild Card', accept: ['Wild Card'] }];
  eq(checkPair({ source: 'buy a Wild Card', translation: '购买 Wild Card', glossary: g }).status, 'ok');
  eq(checkPair({ source: 'buy a Wild Card', translation: '购买野生卡', glossary: g }).status, 'warn');
});

test('entity-check: glossary matches whole Latin words only', () => {
  const g = [{ term: 'Sie', accept: ['Sie', '您'] }];
  // "Messier" contains the letters "sie" but is not the German pronoun.
  eq(checkPair({ source: 'The Messier catalogue', translation: '梅西耶星表', glossary: g }).status, 'ok');
  eq(checkPair({ source: 'the word Sie for you', translation: 'the letter C', glossary: g }).status, 'warn');
});

test('entity-check: names are reported as info, not as a defect', () => {
  const r = checkPair({ source: 'said Glen Cushing of the USGS', translation: '美国地质调查局的格伦·卡辛表示' });
  eq(r.status, 'ok');
  ok(r.infoNames.includes('Cushing'));
  ok(r.infoNames.includes('Glen'));
});

test('entity-check: latin token extraction and properish', () => {
  deepEq(extractLatinTokens('the USGS and FBI'), ['the', 'USGS', 'and', 'FBI']);
  ok(extractProperish('said Oliver Sacks in Flagstaff').includes('Oliver'));
  ok(!extractProperish('The cat sat').includes('The'));
});

test('entity-check: empty inputs do not throw', () => {
  eq(checkPair({ source: '', translation: '' }).status, 'ok');
  deepEq(extractNumbers(null), []);
});

test('entity-check: cnNumber extended magnitudes and decimals (BEL-540)', () => {
  eq(cnNumber('一百万'), 1000000);
  eq(cnNumber('一亿五千万'), 150000000);
  eq(cnNumber('一万亿'), 1e12);
  eq(cnNumber('十二点五'), 12.5);
  eq(cnNumber('零点五'), 0.5);
  eq(cnNumber('三万五千'), 35000);
  eq(cnNumber('万'), null);
  eq(cnNumber('亿'), null);
});

test('entity-check: BLE bidirectional sensitivity suite — positives (anti-FN) & negatives (anti-FP) (BEL-540)', () => {
  // Positive equivalent pairs (EN->ZH & ZH->EN): must ALL pass (0 FN).
  const positives = [
    ['$1,000,000', '100万美元'],
    ['$420,000', '42万美元'],
    ['100,000', '10万'],
    ['1.5 billion', '15亿'],
    ['2.5 million', '250万'],
    ['50%', '百分之五十'],
    ['100万', '1 million'],
    ['100万', '1,000,000'],
    ['1.5亿', '150 million'],
    ['1.5亿', '150,000,000'],
    ['3.2 billion', '32亿'],
    ['32亿', '3.2 billion'],
    ['$2.5 million', '250万美元'],
    ['250万美元', '$2.5 million'],
    ['10万', '100,000'],
    ['10万', 'one hundred thousand'],
    ['一百万', '1,000,000'],
    ['一百万', 'a million'],
    ['一亿五千万', '150 million'],
    ['1亿5千万', '150 million'],
    ['2亿3000万', '230 million'],
    ['1万2千5百', '12,500'],
    ['三万五千', '35,000'],
    ['1.5 trillion', '1.5万亿'],
    ['1.5万亿', '1.5 trillion'],
    ['10 billion', '100亿'],
    ['1,500', '1.5 thousand'],
    ['1.5 thousand', '1,500'],
    ['2千', '2,000'],
    ['2百', '200'],
    ['12.5%', '百分之十二点五'],
    ['百分之十二点五', '12.5%'],
    ['0.5%', '百分之零点五'],
    ['100%', '百分之一百'],
    ['100%', 'one hundred percent'],
    ['50%', '50 percent'],
    ['50%', 'fifty percent'],
    ['50%', '50％'],
    ['10–20%', '10%至20%'],
    ['10–20%', '百分之十到二十'],
    ['two and a half million', '250万'],
    ['一点五亿', '150 million'],
    ['1,500 million', '15亿'],
    ['2025年，公司营收1.5亿美元（增长50%）', 'In 2025, revenue reached 150 million USD (up fifty percent).'],
    ['威廉一世', 'William I'],
  ];

  for (const [source, translation] of positives) {
    const r = checkPair({ source, translation });
    eq(r.status, 'ok', `FN positive failed: ${source} -> ${translation} (missing=${r.missingNumbers.join(',')})`);
    deepEq(r.missingNumbers, []);
  }

  // Negative single-point corruptions (EN->ZH & ZH->EN): must ALL fail (0 FP).
  const negatives = [
    ['$420,000', '4.2万美元'],
    ['$420,000', '420万美元'],
    ['$420,000', '0美元'],
    ['$420,000', '金额变为0'],
    ['$1,000,000', '10万美元'],
    ['$1,000,000', '1000万美元'],
    ['100,000', '1万'],
    ['100,000', '100万'],
    ['1.5 billion', '1.5亿'],
    ['1.5 billion', '150亿'],
    ['2.5 million', '25万'],
    ['2.5 million', '2500万'],
    ['2.5 million', '2.5'],
    ['1.5 billion', '1.5'],
    ['100万', '100 thousand'],
    ['100万', '1 billion'],
    ['100万', '0万'],
    ['1.5亿', '15 million'],
    ['1.5亿', '1.5 billion'],
    ['1.5万亿', '1.5 billion'],
    ['50%', '百分之五'],
    ['50%', '5%'],
    ['50%', '50倍'],
    ['50%', '50'],
    ['10–20%', '10%至30%'],
    ['10^-12', '10^12'],
    ['目前实验已证实精度在 10⁻¹² 以内。', '实验已将精度证实至 10的12次方。'],
    ['威廉一世', 'William III'],
    ['King William I founded a dynasty.', '威廉三世建立了一个王朝。'],
  ];

  for (const [source, translation] of negatives) {
    const r = checkPair({ source, translation });
    eq(r.status, 'fail', `FP negative missed: ${source} -> ${translation} (status=${r.status})`);
    ok(r.missingNumbers.length > 0, `expected missingNumbers for: ${source} -> ${translation}`);
  }

  // Idioms, fractions, and boundary guards.
  for (const nonNum of ['千万别迟到', '万一出错了', '百般刁难', '十分感谢', '千方百计', '一千万分之一', '一百万分之一']) {
    deepEq(nums(nonNum), [], `non-numeric phrase should yield []: ${nonNum}`);
  }
  deepEq(nums('100万200万'), ['1000000', '2000000']);
  deepEq(nums('10–20%'), ['10%', '20%']);
  deepEq(nums('10−12.'), ['10^-12']);
});
});
