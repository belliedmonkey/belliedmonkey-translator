'use strict';
// test/bel509-phonetic-hotword.test.js — BEL-509 纯本地音近微热词与数字/版本号/同音硬锁单测

const { describe, test, ok, eq } = require('./harness');
const H = require('../eval/bench/lib/phonetic-hotword-guard.js');

describe('BEL-509 · 纯本地音近微热词召回与硬锁门禁（零遥测 / 零误改）', () => {
  const GLOSSARY = [
    'DeepSeek', 'Parakeet', 'Kokoro', 'OpenRouter', 'SenseVoice',
    'SherpaOnnx', 'CoreML', 'QwenCloud', 'Pokka', '期权',
  ];
  const BLOCKLIST = {
    'deep sea': ['DeepSeek'],
    'queen cloud': ['QwenCloud'],
    'poker': ['Pokka'],
    'open source': ['OpenRouter'],
    '弃权': ['期权'],
  };
  const ZH_PINYIN = {
    '期权': 'qiquan',
    '弃权': 'qiquan',
    '奇泉': 'qiquan',
  };

  test('英文与中文正例稳定召回（≤5 动态候选上限）', () => {
    const r1 = H.applyPhoneticMicroHotwords(
      'We tested deep seek and open router via sense voice on core M L.',
      GLOSSARY,
      { homophoneBlocklist: BLOCKLIST }
    );
    ok(r1.text.includes('DeepSeek'), r1.text);
    ok(r1.text.includes('OpenRouter'), r1.text);
    ok(r1.text.includes('SenseVoice'), r1.text);
    ok(r1.text.includes('CoreML'), r1.text);
    ok(r1.recalled.length <= 5, '动态召回不得超过 5 个热词');

    const rZh = H.applyPhoneticMicroHotwords(
      '请把奇泉合约条款发给我。',
      GLOSSARY,
      { homophoneBlocklist: BLOCKLIST, zhPinyinMap: ZH_PINYIN }
    );
    ok(rZh.text.includes('期权'), `中文同音专名应召回: ${rZh.text}`);
  });

  test('硬锁门禁：数字/金额/版本号（v2/v3/$600→$500）与同音互斥词误改率 0%', () => {
    const negatives = [
      'I read a deep sea paper about coral reefs.',
      'We need to release v2 before planning v3.',
      'The quote dropped from $600 to $500 this quarter.',
      'The plan costs $29.99 per year with 99.95% uptime.',
      'Keep this strictly open source under GPL version 3.',
      'They played poker after dinner near the beach.',
      'Let us watch the queen cloud drift over the bay.',
      '委员会投票决定弃权。',
    ];
    for (const s of negatives) {
      const res = H.applyPhoneticMicroHotwords(s, GLOSSARY, {
        homophoneBlocklist: BLOCKLIST,
        zhPinyinMap: ZH_PINYIN,
      });
      eq(res.text, s, `负样本严禁被误改: ${s} -> ${res.text}`);
      eq(res.accepted.length, 0, `负样本不应出现 accepted: ${s}`);
    }
    // 确认 queen cloud 与 弃权 确实是由同音硬锁主动拦下（不是未命中）
    const q = H.applyPhoneticMicroHotwords('Let us watch the queen cloud drift.', GLOSSARY, {
      homophoneBlocklist: BLOCKLIST,
    });
    ok(q.vetoed.some((v) => v.reason === 'competitor_homophone_lock'), 'queen cloud 必须命中 competitor_homophone_lock');
    const zhNeg = H.applyPhoneticMicroHotwords('委员会投票决定弃权。', GLOSSARY, {
      homophoneBlocklist: BLOCKLIST,
      zhPinyinMap: ZH_PINYIN,
    });
    ok(zhNeg.vetoed.some((v) => v.reason === 'competitor_homophone_lock'), '弃权 必须命中 competitor_homophone_lock');
  });
});
