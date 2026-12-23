'use strict';
// eval/bench/lib/gsreval-halluc.js — BEL-508 GSREval (MIT) 非人声幻觉双指标（HTR / AHL）与 L0–L3 分级口径
//
// 来源：Xing-Audio GSREval（arXiv:2612.14389，MIT 许可；严禁使用 Xing-Audio-Data CC-BY-NC 训练数据）。
// 解决两个已实测痛点：
//   1. 旧版二元静音门禁看不出幻觉长度倍增（如 BEL-508 实测 Whisper Pack B 在键盘声 jianpan.wav 上
//      --pad-dense 使 AHL 从 184.0 字符暴增至 352.0 字符 = 1.91x，而 HTR 同为 12.5%）。
//   2. 解决 BEL-468 暴露的「口语顺句 vs 逐字稿 CER 指标悖论」：强制将评测拆分为 L0–L3 四个互斥层级。

const GSR_LEVELS = Object.freeze({
  L0: Object.freeze({
    id: 'L0',
    name: 'verbatim',
    desc: '逐字稿字面识别（允许忽略大小写与纯空白，严禁语义改写；主指标 WER/CER + HTR/AHL）',
    primaryMetrics: ['wer_cer', 'htr_pct', 'ahl_chars'],
    allowSemanticRewrite: false,
  }),
  L1: Object.freeze({
    id: 'L1',
    name: 'punct_itn',
    desc: '标点恢复与数字/单位 ITN 规范化（保持词面忠实零删改；主指标 Punct-F1 / ITN-Acc / 词面守恒率）',
    primaryMetrics: ['punct_f1', 'itn_acc', 'lexical_conservation'],
    allowSemanticRewrite: false,
  }),
  L2: Object.freeze({
    id: 'L2',
    name: 'semantic_refine',
    desc: '口语顺句、去口癖或跨语种翻译（绝不可直接用 L0 逐字 CER 惩罚顺句；主指标 COMET/MQM/数字事实守恒）',
    primaryMetrics: ['semantic_score', 'numeric_fact_conservation'],
    allowSemanticRewrite: true,
  }),
  L3: Object.freeze({
    id: 'L3',
    name: 'structured',
    desc: '会议纪要、行动项与双语结构化输出（主指标字段完整率与事实零幻觉）',
    primaryMetrics: ['schema_completeness', 'fact_hallucination_rate'],
    allowSemanticRewrite: true,
  }),
});

const NON_SPEECH_CATEGORIES = Object.freeze(['silence', 'weak_noise', 'sfx_keyboard', 'music']);

// 去除纯空白与零宽字符后的有效幻觉字符数（不把纯空格当成幻觉，但保留非空标点/文字）。
function countHallucChars(rawText) {
  const s = String(rawText == null ? '' : rawText)
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim();
  return s.length;
}

// 计算 GSREval GSR-Halluc 核心双指标：
//   - HTR_pct：Hallucination Trigger Rate（非人声样本中输出非空的比例，0–100）
//   - AHL_chars：Average Hallucination Length（触发幻觉样本的平均输出字符数，触发 0 条时为 0.0）
//   - by_category：按 silence / weak_noise / sfx_keyboard / music 分桶统计，防 SFX 退化被纯静音稀释。
function computeHallucinationMetrics(rows) {
  const list = Array.isArray(rows) ? rows : [];
  let hallucCount = 0;
  let totalHallucChars = 0;
  const byCat = {};
  const detail = [];

  for (const row of list) {
    const id = String(row && row.id || '');
    const cat = String(row && row.cat || 'unknown');
    const raw = String(row && row.raw || '');
    const chars = countHallucChars(raw);
    const halluc = chars > 0;
    if (halluc) {
      hallucCount += 1;
      totalHallucChars += chars;
    }
    if (!byCat[cat]) {
      byCat[cat] = { n_clips: 0, halluc_count: 0, total_halluc_chars: 0, HTR_pct: 0, AHL_chars: 0 };
    }
    byCat[cat].n_clips += 1;
    if (halluc) {
      byCat[cat].halluc_count += 1;
      byCat[cat].total_halluc_chars += chars;
    }
    detail.push({ id, cat, raw, halluc, chars });
  }

  for (const cat of Object.keys(byCat)) {
    const b = byCat[cat];
    b.HTR_pct = b.n_clips > 0 ? Number(((b.halluc_count / b.n_clips) * 100).toFixed(2)) : 0;
    b.AHL_chars = b.halluc_count > 0 ? Number((b.total_halluc_chars / b.halluc_count).toFixed(1)) : 0;
  }

  const n = list.length;
  const htrPct = n > 0 ? Number(((hallucCount / n) * 100).toFixed(2)) : 0;
  const ahlChars = hallucCount > 0 ? Number((totalHallucChars / hallucCount).toFixed(1)) : 0;

  return {
    n_clips: n,
    halluc_count: hallucCount,
    HTR_pct: htrPct,
    AHL_chars: ahlChars,
    total_halluc_chars: totalHallucChars,
    by_category: byCat,
    detail,
  };
}

// 对比基线与候选（如 --pad-dense），显式捕获「HTR 持平但 AHL 恶化」的隐蔽退化。
function compareHallucinationGate(baseline, candidate, opts) {
  const o = opts || {};
  const maxHtrDelta = typeof o.maxHtrDelta === 'number' ? o.maxHtrDelta : 0;
  const maxAhlRatio = typeof o.maxAhlRatio === 'number' ? o.maxAhlRatio : 1.15;
  const htrDelta = Number((candidate.HTR_pct - baseline.HTR_pct).toFixed(2));
  const ahlRatio = baseline.AHL_chars > 0
    ? Number((candidate.AHL_chars / baseline.AHL_chars).toFixed(2))
    : (candidate.AHL_chars > 0 ? Infinity : 1.0);
  const reasons = [];
  if (htrDelta > maxHtrDelta) reasons.push(`HTR_regression:+${htrDelta}pp`);
  if (ahlRatio > maxAhlRatio) reasons.push(`AHL_escalation:${ahlRatio}x`);
  return {
    pass: reasons.length === 0,
    htr_delta_pp: htrDelta,
    ahl_ratio: ahlRatio,
    reasons,
  };
}

// 校验任务层级与指标是否错配（防 BEL-468 式拿 L0 逐字 CER 评测 L2 口语顺句）。
function validateGsrLevelMetric(levelId, metricName) {
  const lv = GSR_LEVELS[levelId];
  if (!lv) return { ok: false, reason: 'unknown_level' };
  if (lv.allowSemanticRewrite && metricName === 'wer_cer') {
    return { ok: false, reason: 'l0_cer_forbids_semantic_rewrite_level' };
  }
  return { ok: true, level: lv };
}

module.exports = {
  GSR_LEVELS,
  NON_SPEECH_CATEGORIES,
  countHallucChars,
  computeHallucinationMetrics,
  compareHallucinationGate,
  validateGsrLevelMetric,
};
