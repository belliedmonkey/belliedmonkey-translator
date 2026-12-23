'use strict';
// test/bel508-gsreval-metrics.test.js — BEL-508 GSREval (MIT) HTR/AHL 幻觉门禁与 L0–L3 分级单测

const { describe, test, ok, eq } = require('./harness');
const G = require('../eval/bench/lib/gsreval-halluc.js');

describe('BEL-508 · GSREval HTR / AHL 非人声幻觉双指标与 L0–L3 门禁', () => {
  test('复现 BEL-508 实测数据：Parakeet/Qwen3 零幻觉，Whisper --pad-dense AHL 1.91x 恶化必被门禁拦截', () => {
    const cleanRows = [
      { id: 'gsr_abs_silence_01', cat: 'silence', raw: '' },
      { id: 'gsr_jianpan', cat: 'sfx_keyboard', raw: '   ' },
      { id: 'gsr_music_easter', cat: 'music', raw: '\u200B' },
      { id: 'sil_6s_zero', cat: 'silence', raw: '' },
      { id: 'sil_2s_m55db', cat: 'weak_noise', raw: '' },
      { id: 'sil_6s_m55db', cat: 'weak_noise', raw: '' },
      { id: 'sil_10s_m55db', cat: 'weak_noise', raw: '' },
      { id: 'sil_6s_m45db', cat: 'weak_noise', raw: '' },
    ];
    const mClean = G.computeHallucinationMetrics(cleanRows);
    eq(mClean.HTR_pct, 0);
    eq(mClean.AHL_chars, 0);
    eq(mClean.by_category.sfx_keyboard.halluc_count, 0);

    const nopadRows = cleanRows.map((r) => (
      r.id === 'gsr_jianpan' ? { ...r, raw: 'A'.repeat(184) } : r
    ));
    const padRows = cleanRows.map((r) => (
      r.id === 'gsr_jianpan' ? { ...r, raw: 'A'.repeat(352) } : r
    ));

    const mNoPad = G.computeHallucinationMetrics(nopadRows);
    const mPad = G.computeHallucinationMetrics(padRows);
    eq(mNoPad.HTR_pct, 12.5);
    eq(mNoPad.AHL_chars, 184);
    eq(mPad.HTR_pct, 12.5);
    eq(mPad.AHL_chars, 352);
    eq(mPad.by_category.sfx_keyboard.HTR_pct, 100);

    // 旧版只看 HTR 判不出 12.5% vs 12.5% 退化；compareHallucinationGate 必须抓出 1.91x AHL 恶化
    const gate = G.compareHallucinationGate(mNoPad, mPad);
    eq(gate.pass, false);
    eq(gate.htr_delta_pp, 0);
    eq(gate.ahl_ratio, 1.91);
    ok(gate.reasons.includes('AHL_escalation:1.91x'), `expected AHL escalation reason, got ${gate.reasons}`);
  });

  test('L0–L3 分级口径守卫：严禁拿 L0 逐字 CER 惩罚 L2 口语顺句/翻译', () => {
    eq(G.validateGsrLevelMetric('L0', 'wer_cer').ok, true);
    eq(G.validateGsrLevelMetric('L2', 'semantic_score').ok, true);
    const bad = G.validateGsrLevelMetric('L2', 'wer_cer');
    eq(bad.ok, false);
    eq(bad.reason, 'l0_cer_forbids_semantic_rewrite_level');
    eq(G.validateGsrLevelMetric('L3', 'wer_cer').ok, false);
    eq(G.validateGsrLevelMetric('L9', 'wer_cer').ok, false);
  });
});
