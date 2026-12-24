// test/glossary-guard.test.js — BEL-533 词典防回声守卫、前置别名替换、Prompt Cache 友好 <glossary> 与 Agent 可维护词表门禁
'use strict';
const { describe, test, ok, eq, deepEq } = require('./harness');
const G = require('../extension/content/glossary-guard.js');

describe('BEL-533 · 人类与 Agent 可维护词表（纯文本 / CSV 往返与合并）', () => {
  test('纯文本 term = alias1, alias2 + [分类] + source -> target 完整解析与序列化往返', () => {
    const raw = [
      '# Developer glossary maintained by user or coding agent',
      'VoxtMini = Vox Tunew, Vox New',
      'Auralink = Or Link',
      '',
      '[DevTools]',
      'Tailscale = tail scale, Chaoskill',
      'Ghostty = ghosty, Gosty',
      'SherpaOnnx -> SherpaOnnx = Sherpa Unks, Shopee Hongkong',
    ].join('\n');
    const parsed = G.parseGlossaryText(raw);
    eq(parsed.length, 5);
    eq(parsed[0].term, 'VoxtMini');
    deepEq(parsed[0].aliases, ['Vox Tunew', 'Vox New']);
    eq(parsed[2].category, 'DevTools');
    eq(parsed[4].target, 'SherpaOnnx');

    const roundtrip = G.parseGlossaryText(G.serializeGlossaryText(parsed));
    eq(roundtrip.length, 5);
    deepEq(roundtrip.find((e) => e.term === 'Tailscale').aliases, ['tail scale', 'Chaoskill']);
  });

  test('CSV（带 UTF-8 BOM 与分号别名）往返与同名合并保留已有别名', () => {
    const csv = G.serializeGlossaryCsv([
      { term: 'Antigravity', aliases: ['anti gravity', 'anti-gravity'], note: 'IDE', category: 'Tools', target: 'Antigravity' },
      { term: 'OIDC', aliases: ['OIC', 'audit'], enabled: true, category: 'Infra' },
      { term: 'DisabledTerm', aliases: ['foo'], enabled: false },
    ]);
    ok(csv.startsWith('\uFEFF'), 'CSV 应带 UTF-8 BOM 方便表格软件打开');
    const parsed = G.parseGlossaryCsv(csv);
    eq(parsed.length, 3);
    eq(parsed[2].enabled, false);

    const merged = G.mergeEntries(parsed, [{ term: 'oidc', aliases: ['OIC', 'o i c'], note: 'Auth' }]);
    eq(merged.length, 3);
    deepEq(merged.find((e) => e.term === 'OIDC').aliases, ['OIC', 'audit', 'o i c']);
  });
});

describe('BEL-533 · 0.6B Top-30 上下文上限与频次/场景排序（绝不塞别名）', () => {
  test('当前场景分组最先，其次按 uses/lastUsed 降序，硬截断至 30 词且零别名泄露', () => {
    const entries = [];
    for (let i = 1; i <= 45; i++) {
      entries.push({ term: `Term${String(i).padStart(2, '0')}`, aliases: [`WrongAlias${i}`], uses: i, lastUsed: i * 10 });
    }
    entries.push({ term: 'ScopedWinner', aliases: ['WrongScoped'], scope: 'ide', uses: 0, lastUsed: 1 });
    entries.push({ term: 'OtherScope', aliases: ['WrongOther'], scope: 'browser', uses: 999, lastUsed: 9999 });

    const ctx = G.selectAsrContextTerms(entries, { cap: 30, activeScope: 'ide' });
    eq(ctx.length, 30);
    eq(ctx[0], 'ScopedWinner', '当前场景分组词条必须排在最前');
    eq(ctx[1], 'Term45', '全局词条按命中次数降序');
    ok(!ctx.includes('OtherScope'), '非当前场景分组词条不得混入');
    ok(ctx.every((t) => !t.startsWith('Wrong')), '错误别名严禁进入 ASR 热词提示');
  });
});

describe('BEL-533 · 前置确定性别名替换（dict.Replace）+ BEL-509 硬锁', () => {
  const glossary = [
    { term: 'Auralink', aliases: ['Or Link'] },
    { term: 'VoxtMini', aliases: ['Vox Tunew', 'Vox New', 'Voxt', 'Fox'] },
    { term: 'Tailscale', aliases: ['tail scale', 'Chaoskill'] },
    { term: 'Ghostty', aliases: ['ghosty', 'Gosty'] },
    { term: 'Antigravity', aliases: ['anti gravity', 'anti-gravity'] },
    { term: 'SherpaOnnx', aliases: ['Sherpa Unks', 'Shopee Hongkong'] },
    { term: 'DeepSeek', aliases: ['deep seek'], blocklist: ['deep sea'] },
    { term: 'QwenCloud', aliases: ['qwen cloud'], blocklist: ['queen cloud'] },
    { term: '豆包', aliases: ['逗包'] },
  ];

  test('修复真实 ASR 实测误听（qwen-audio-3.0/3.1 & Cohere Nano 实采输出）且幂等', () => {
    const r1 = G.replaceAliases('我们今天用Codex给Voxto维护词表，把Chaoskill、Gosty和Antigravity加上。', glossary);
    eq(r1.text, '我们今天用Codex给Voxto维护词表，把Tailscale、Ghostty和Antigravity加上。');

    const r2 = G.replaceAliases('Or  Link and Vox Tunew share 逗包 with tail-scale and Sherpa Unks.', glossary);
    eq(r2.text, 'Auralink and VoxtMini share 豆包 with Tailscale and SherpaOnnx.');
    eq(r2.changes.length, 5);

    // 幂等性：已经写对的词条二次执行零变化
    const r3 = G.replaceAliases(r2.text, glossary);
    eq(r3.text, r2.text);
    eq(r3.changes.length, 0);
  });

  test('硬锁保护数字、金额、版本号（v2/v3/$600/ARR）与同音互斥黑名单零误改', () => {
    const adversarial = [
      { term: 'VerThree', aliases: ['v2', 'v3', '$600', 'ARR'] },
      ...glossary,
    ];
    const line = '这次升级从 v2 到 v3，月度 ARR 涨到 $600，注意不是 $500，也不是 deep sea 或 queen cloud。';
    const r = G.replaceAliases(line, adversarial);
    eq(r.text, line, '数字/金额/版本号/同音互斥词不得发生任何改写');
    eq(r.changes.length, 0);
  });

  test('拉丁整词边界防截词误伤（Fox 不误伤 Firefox）', () => {
    const r = G.replaceAliases('Firefox runs great alongside Fox in terminal.', glossary);
    eq(r.text, 'Firefox runs great alongside VoxtMini in terminal.');
  });
});

describe('BEL-533 · 非语音词典回声守卫（复现 2026-12-24 现网 qwen3-asr-flash 实采回声）', () => {
  const ctx14 = [
    'codex', 'voxt', 'tailscale', 'ghostty', 'antigravity', 'subagent',
    'tla+', 'fuzz', 'debian', 'oidc', 'SherpaOnnx', 'SenseVoice', 'DeepSeek', 'OpenRouter',
  ];

  test('100% 捕获现网 qwen3-asr-flash 静音全量复读回声', () => {
    const realLiveEcho = 'codex voxt tailscale ghostty antigravity subagent tla+ fuzz debian oidc SherpaOnnx SenseVoice DeepSeek OpenRouter';
    const res = G.detectDictionaryEcho(realLiveEcho, ctx14);
    eq(res.isEcho, true);
    eq(res.fullEcho, true);
    eq(res.echoCount, 14);
    eq(res.strippedText, '');
    eq(res.needsNoContextRetry, true);

    // Hyphenated context term (`sherpa-onnx`) must still match space-split ASR echo (`sherpa onnx`)
    const resHyphen = G.detectDictionaryEcho(
      'codex voxt tailscale sherpa onnx',
      ['Codex', 'Voxt', 'Tailscale', 'sherpa-onnx'],
    );
    eq(resHyphen.isEcho, true);
    eq(resHyphen.fullEcho, true);
    eq(resHyphen.echoCount, 4);
  });

  test('100% 捕获尾句复读回声（VoxtMini #24 案例）且不误伤正常语句', () => {
    const tailEcho = '这个 Bot 的文本处理还是很拉的，嗯。voxt，DeepSeek，OpenRouter。';
    const r1 = G.detectDictionaryEcho(tailEcho, ctx14);
    eq(r1.isEcho, true);
    eq(r1.tailEcho, true);
    eq(r1.strippedText, '这个 Bot 的文本处理还是很拉的，嗯。');

    const normal = '我们今天用 codex 给 voxt 维护词表，把 tailscale 加上。';
    const r2 = G.detectDictionaryEcho(normal, ctx14);
    eq(r2.isEcho, false);
    eq(r2.needsNoContextRetry, false);
  });
});

describe('BEL-533 · Prompt Cache 友好 <glossary> 分层布局与 GER/FOR 门禁', () => {
  const baseSys = 'Translate faithfully.';

  test('<=30 词固定在 system 保持 Prefix Cache 稳定；>30 词规则锁 system、命中词放 user <glossary>', () => {
    const small = Array.from({ length: 10 }, (_, i) => ({ term: `Term${i}` }));
    const pSmall = G.buildGlossaryPromptParts(baseSys, 'Use Term1 now.', small);
    eq(pSmall.mode, 'system_static');
    ok(pSmall.system.includes('Term1'));
    eq(pSmall.user, 'Use Term1 now.');

    const large = Array.from({ length: 130 }, (_, i) => ({ term: `TechWord${i}` }));
    const p1 = G.buildGlossaryPromptParts(baseSys, 'Check TechWord5 please.', large);
    const p2 = G.buildGlossaryPromptParts(baseSys, 'Check TechWord99 please.', large);
    eq(p1.mode, 'user_glossary');
    eq(p1.system, p2.system, '不同句子的 system prompt 必须逐字节相同以保住 Prefix Cache');
    ok(p1.user.startsWith('<glossary>\nTechWord5\n</glossary>'));
    ok(!p1.user.includes('TechWord99'));

    const pNeg = G.buildGlossaryPromptParts(baseSys, 'Good morning everyone.', large);
    eq(pNeg.mode, 'user_glossary_empty');
    eq(pNeg.system, p1.system, '未命中词条时 system 仍逐字节相同');
    eq(pNeg.user, 'Good morning everyone.');
  });

  test('scoreGlossaryEval 硬门禁：GER>=90%、FOR=0%、DER_echo=0%、tagLeak=0', () => {
    const okScore = G.scoreGlossaryEval([
      { output: 'We updated Tailscale and Ghostty.', mustContain: ['Tailscale', 'Ghostty'], mustNotContain: ['VoxtMini'] },
      { output: '', isNonSpeech: true, echoDetected: false },
    ]);
    eq(okScore.gerPct, 100);
    eq(okScore.forPct, 0);
    eq(okScore.derEchoPct, 0);
    eq(okScore.passAllHardGates, true);

    const failLeak = G.scoreGlossaryEval([
      { output: '<glossary>Tailscale</glossary> We updated Tailscale.', mustContain: ['Tailscale'] },
    ]);
    eq(failLeak.tagLeakCount, 1);
    eq(failLeak.passAllHardGates, false);
  });
});
