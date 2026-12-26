#!/usr/bin/env node
// eval/bench/headroom-and-heatmap.js — BM-Bench Saturation Detector, Pilot Headroom Gate,
// Shrinking Time-Budget Pareto Cutoff & Scale/Noise Degradation Heatmap SVG (BEL-557).
//
// Zero external dependencies, $0.00 API spend, $0.00 free credit spend.
// Grounded strictly in real frozen repo ledgers under bench/results/ (provenance: self-measured).
//
// Usage:
//   node eval/bench/headroom-and-heatmap.js --json
//   node eval/bench/headroom-and-heatmap.js --check [--strict]
//   node eval/bench/headroom-and-heatmap.js --svg <out.svg>
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');

const DEFAULT_TIME_BUDGETS_MS = Object.freeze([800, 1200, 1500, 2000, 2500, 3500]);

const KNOWN_DIFFICULTY_LEVERS = Object.freeze(new Set([
  'low_volume',
  'code_switch',
  'long_stream',
  'noisy_snr',
  'dense_dom',
  'native_sheet_dialog',
  'mid_session_switch',
  'homophone_asr_noise',
  'hard_numeric_tn',
  'terminology_consistency',
  'multilingual_script',
  'tight_latency_budget',
  'zh_tw_purity',
]));

function round1(v) { return Math.round(v * 10) / 10; }
function round2(v) { return Math.round(v * 100) / 100; }

function esc(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function percentile(values, p) {
  const nums = (values || []).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const idx = Math.min(nums.length - 1, Math.max(0, Math.ceil((p / 100) * nums.length) - 1));
  return Math.round(nums[idx]);
}

// ── 1. Saturation Detector (Principle 5) ──────────────────────────────────────

function extractRowValuePct(row, metricType) {
  if (!row || typeof row !== 'object') return null;
  if (metricType === 'error_rate') {
    if (typeof row.errorRatePct === 'number') return row.errorRatePct;
    if (typeof row.ratePct === 'number') return row.ratePct;
    if (typeof row.errorRate === 'number') return row.errorRate <= 1 ? row.errorRate * 100 : row.errorRate;
    if (typeof row.value === 'number') return row.value;
    return null;
  }
  if (typeof row.passRatePct === 'number') return row.passRatePct;
  if (typeof row.passRate === 'number') return row.passRate <= 1 ? row.passRate * 100 : row.passRate;
  if (typeof row.score === 'number') return row.score <= 1 ? row.score * 100 : row.score;
  if (typeof row.value === 'number') return row.value;
  return null;
}

function detectSaturation(suiteRows, opts = {}) {
  const metricType = opts.metricType === 'error_rate' ? 'error_rate' : 'pass_rate';
  const minModels = Number.isInteger(opts.minModels) && opts.minModels > 0 ? opts.minModels : 3;
  const passCeilingPct = typeof opts.passCeilingPct === 'number' ? opts.passCeilingPct : 98.0;
  const errorFloorPct = typeof opts.errorFloorPct === 'number' ? opts.errorFloorPct : 0.5;
  const suiteId = opts.suiteId || null;

  const valid = [];
  for (const row of (suiteRows || [])) {
    const val = extractRowValuePct(row, metricType);
    if (val === null || !Number.isFinite(val)) continue;
    valid.push({
      id: row.id || row.model || row.label || `model_${valid.length + 1}`,
      valuePct: round2(val),
    });
  }

  const totalModels = valid.length;
  if (totalModels < 2) {
    return {
      suiteId,
      metricType,
      saturated: false,
      saturatedCount: 0,
      totalModels,
      saturatedModels: [],
      maxSpreadPp: 0,
      topClusterSpreadPp: 0,
      headroomStatus: 'insufficient_models',
      recommendation: 'Need at least 2 measured models before judging suite saturation.',
    };
  }

  // Sort best-first (highest pass rate or lowest error rate)
  const sorted = valid.slice().sort((a, b) => (
    metricType === 'error_rate' ? a.valuePct - b.valuePct : b.valuePct - a.valuePct
  ));

  const isAtCeiling = (v) => (
    metricType === 'error_rate' ? v <= errorFloorPct : v >= passCeilingPct
  );
  const satEntries = sorted.filter((r) => isAtCeiling(r.valuePct));
  const saturatedCount = satEntries.length;
  const maxSpreadPp = round2(Math.abs(sorted[0].valuePct - sorted[sorted.length - 1].valuePct));
  const clusterSize = Math.min(minModels, sorted.length);
  const topClusterSpreadPp = round2(Math.abs(sorted[0].valuePct - sorted[clusterSize - 1].valuePct));

  // Count remaining discriminating items if per-item scores were supplied
  let discriminatingItems = null;
  if (Array.isArray(opts.itemPassRates) && opts.itemPassRates.length > 0) {
    discriminatingItems = opts.itemPassRates.filter((r) => (
      metricType === 'error_rate' ? r > errorFloorPct : r < passCeilingPct
    )).length;
  }

  const saturated = (saturatedCount >= minModels)
    || (totalModels >= 2 && saturatedCount === totalModels)
    || (discriminatingItems === 0 && saturatedCount >= 2);

  let headroomStatus;
  let recommendation;
  if (saturated) {
    headroomStatus = 'saturated_needs_headroom';
    recommendation = metricType === 'error_rate'
      ? `SATURATED: ${saturatedCount}/${totalModels} models hit <=${errorFloorPct}% error (top-${clusterSize} spread ${topClusterSpreadPp} pp). Add harder acoustic/domain difficulty levers or tighten latency cutoff before scaling.`
      : `SATURATED: ${saturatedCount}/${totalModels} models hit >=${passCeilingPct}% pass (top-${clusterSize} spread ${topClusterSpreadPp} pp). Escalate real-ASR/noise/contract difficulty or apply a tighter time-budget cutoff.`;
  } else if (saturatedCount >= 2 || (totalModels >= 3 && saturatedCount / totalModels >= 0.5)) {
    headroomStatus = 'approaching_ceiling';
    recommendation = `Approaching ceiling (${saturatedCount}/${totalModels} models at ceiling, spread ${maxSpreadPp} pp). Track headroom and keep harder slices active.`;
  } else {
    headroomStatus = 'healthy_headroom';
    recommendation = `Healthy headroom (${saturatedCount}/${totalModels} at ceiling, spread ${maxSpreadPp} pp across ${totalModels} models).`;
  }

  return {
    suiteId,
    metricType,
    saturated,
    saturatedCount,
    totalModels,
    saturatedModels: satEntries.map((e) => e.id),
    maxSpreadPp,
    topClusterSpreadPp,
    discriminatingItems,
    headroomStatus,
    recommendation,
  };
}

// ── 2. Pilot Headroom Gate (Principle 5: Measure Before Scaling) ──────────────

function evaluatePilotHeadroom(pilotSuite, opts = {}) {
  const minTasks = Number.isInteger(opts.minTasks) && opts.minTasks > 0 ? opts.minTasks : 1;
  const minFailingTasks = Number.isInteger(opts.minFailingTasks) && opts.minFailingTasks > 0 ? opts.minFailingTasks : 1;
  const requireKnownLevers = Boolean(opts.requireKnownLevers);
  const suiteId = (pilotSuite && pilotSuite.suiteId) || 'unnamed-pilot';
  const tasks = (pilotSuite && Array.isArray(pilotSuite.tasks)) ? pilotSuite.tasks : [];

  const reasons = [];
  const warnings = [];
  const tasksMissingLevers = [];
  const unknownLevers = [];
  const declaredLeversSet = new Set();
  const modelTotals = new Map();
  const tasksWithReferenceFailures = [];
  const tasksFailingAllReferenceModels = [];

  if (tasks.length < minTasks) {
    reasons.push(`Pilot suite has ${tasks.length} task(s); expected at least ${minTasks}.`);
  }

  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i] || {};
    const tid = t.id || `task_${i + 1}`;
    const levers = Array.isArray(t.difficultyLevers)
      ? t.difficultyLevers.map((l) => String(l || '').trim()).filter(Boolean)
      : (typeof t.difficultyLever === 'string' && t.difficultyLever.trim() ? [t.difficultyLever.trim()] : []);

    if (levers.length === 0) {
      tasksMissingLevers.push(tid);
    } else {
      for (const lv of levers) {
        declaredLeversSet.add(lv);
        if (requireKnownLevers && !KNOWN_DIFFICULTY_LEVERS.has(lv)) {
          unknownLevers.push({ taskId: tid, lever: lv });
        }
      }
    }

    const refResults = Array.isArray(t.referenceResults) ? t.referenceResults : [];
    let refFailCount = 0;
    let refEvalCount = 0;
    for (const rr of refResults) {
      if (!rr || typeof rr.pass !== 'boolean') continue;
      refEvalCount += 1;
      const mid = rr.modelId || rr.model || 'reference';
      if (!modelTotals.has(mid)) modelTotals.set(mid, { modelId: mid, passed: 0, total: 0 });
      const st = modelTotals.get(mid);
      st.total += 1;
      if (rr.pass) st.passed += 1;
      else refFailCount += 1;
    }
    if (refFailCount > 0) tasksWithReferenceFailures.push(tid);
    if (refEvalCount > 0 && refFailCount === refEvalCount) tasksFailingAllReferenceModels.push(tid);
  }

  if (tasksMissingLevers.length > 0) {
    reasons.push(`Tasks missing explicit difficultyLevers: ${tasksMissingLevers.join(', ')}`);
  }
  if (unknownLevers.length > 0) {
    reasons.push(`Unknown difficulty lever(s): ${unknownLevers.map((u) => `${u.taskId}:${u.lever}`).join(', ')}`);
  }
  if (modelTotals.size === 0) {
    reasons.push('Pilot suite has no reference model evaluation results (measure before scaling).');
  }
  if (tasksWithReferenceFailures.length < minFailingTasks) {
    reasons.push(`Zero/insufficient headroom: only ${tasksWithReferenceFailures.length} task(s) failed across reference models (need >= ${minFailingTasks}).`);
  }

  const referenceModelSummary = [...modelTotals.values()].map((m) => ({
    modelId: m.modelId,
    passed: m.passed,
    total: m.total,
    passRatePct: m.total > 0 ? round1((m.passed / m.total) * 100) : null,
  }));

  if (referenceModelSummary.length > 0 && referenceModelSummary.every((m) => m.passed === 0)) {
    warnings.push('All reference models scored 0%; verify tasks are solvable via 3-check reference path before scaling.');
  }

  return {
    suiteId,
    pass: reasons.length === 0,
    readyToScale: reasons.length === 0,
    taskCount: tasks.length,
    tasksWithLeversCount: tasks.length - tasksMissingLevers.length,
    tasksMissingLevers,
    declaredLevers: [...declaredLeversSet].sort(),
    tasksWithReferenceFailures,
    tasksFailingAllReferenceModels,
    referenceModelSummary,
    reasons,
    warnings,
  };
}

// ── 3. Shrinking Time-Budget Pareto Curve (Essay 7) ───────────────────────────

function flattenTimeBudgetItems(items) {
  const flat = [];
  for (const entry of (items || [])) {
    if (!entry || typeof entry !== 'object') continue;
    // Grouped ledger format (e.g. model-mt-nonfleurs-v2.json models[])
    if (Array.isArray(entry.items)) {
      const modelId = entry.id || entry.model || 'unknown';
      const effort = entry.effort || (entry.thinkingTokensTotal > 0 ? 'thinking-on' : 'thinking-off');
      const label = entry.label || modelId;
      for (const it of entry.items) {
        if (Array.isArray(it.reps)) {
          for (const rep of it.reps) {
            flat.push({
              modelId,
              effort,
              label,
              itemId: it.itemId || null,
              pass: Boolean(rep.pass),
              latencyMs: Number(rep.latencyMs),
            });
          }
        } else if (typeof it.latencyMs === 'number') {
          flat.push({
            modelId,
            effort,
            label,
            itemId: it.itemId || null,
            pass: Boolean(it.pass),
            latencyMs: Number(it.latencyMs),
          });
        }
      }
      continue;
    }
    // Flat sample format: { modelId, effort?, label?, itemId?, pass, latencyMs }
    flat.push({
      modelId: entry.modelId || entry.id || entry.model || 'unknown',
      effort: entry.effort || 'default',
      label: entry.label || entry.modelId || entry.id || 'unknown',
      itemId: entry.itemId || null,
      pass: Boolean(entry.pass),
      latencyMs: Number(entry.latencyMs),
    });
  }
  return flat;
}

function computeTimeBudgetCurve(items, budgetsMs = DEFAULT_TIME_BUDGETS_MS) {
  const flat = flattenTimeBudgetItems(items);
  const sortedBudgets = [...new Set((budgetsMs || DEFAULT_TIME_BUDGETS_MS).map(Number).filter((n) => Number.isFinite(n) && n > 0))]
    .sort((a, b) => a - b);

  const grouped = new Map();
  for (const row of flat) {
    const key = `${row.modelId}@${row.effort}`;
    if (!grouped.has(key)) {
      grouped.set(key, {
        key,
        modelId: row.modelId,
        effort: row.effort,
        label: row.label,
        samples: [],
      });
    }
    grouped.get(key).samples.push(row);
  }

  const series = [];
  for (const g of grouped.values()) {
    const total = g.samples.length;
    const latencies = g.samples.map((s) => s.latencyMs).filter(Number.isFinite);
    const unlimitedPassed = g.samples.filter((s) => s.pass).length;
    const points = sortedBudgets.map((budgetMs) => {
      const completed = g.samples.filter((s) => Number.isFinite(s.latencyMs) && s.latencyMs <= budgetMs);
      const passedWithin = completed.filter((s) => s.pass).length;
      return {
        budgetMs,
        passedCount: passedWithin,
        totalCount: total,
        passRatePct: total > 0 ? round1((passedWithin / total) * 100) : 0,
        completedWithinBudgetPct: total > 0 ? round1((completed.length / total) * 100) : 0,
        timedOutCount: total - completed.length,
      };
    });
    points.push({
      budgetMs: null,
      budgetLabel: 'Unlimited',
      passedCount: unlimitedPassed,
      totalCount: total,
      passRatePct: total > 0 ? round1((unlimitedPassed / total) * 100) : 0,
      completedWithinBudgetPct: 100,
      timedOutCount: 0,
    });

    series.push({
      key: g.key,
      modelId: g.modelId,
      effort: g.effort,
      label: g.label,
      totalSamples: total,
      p50Ms: percentile(latencies, 50),
      p90Ms: percentile(latencies, 90),
      unlimitedPassRatePct: total > 0 ? round1((unlimitedPassed / total) * 100) : 0,
      points,
    });
  }

  // Sort series by unlimitedPassRatePct desc, then p50Ms asc
  series.sort((a, b) => b.unlimitedPassRatePct - a.unlimitedPassRatePct || (a.p50Ms || 999999) - (b.p50Ms || 999999));

  const cutoffs = [...sortedBudgets, null];
  const leadersByBudget = [];
  const crossovers = [];
  let prevWinner = null;

  for (let idx = 0; idx < cutoffs.length; idx++) {
    const budgetMs = cutoffs[idx];
    const ranked = series
      .map((s) => ({ key: s.key, modelId: s.modelId, label: s.label, passRatePct: s.points[idx].passRatePct, p50Ms: s.p50Ms }))
      .sort((a, b) => b.passRatePct - a.passRatePct || (a.p50Ms || 999999) - (b.p50Ms || 999999));
    if (!ranked.length) continue;
    const top = ranked[0];
    const second = ranked[1] || null;
    const marginPp = second ? round1(top.passRatePct - second.passRatePct) : top.passRatePct;
    const entry = {
      budgetMs,
      budgetLabel: budgetMs === null ? 'Unlimited' : `${budgetMs}ms`,
      winnerKey: top.key,
      winnerModelId: top.modelId,
      winnerLabel: top.label,
      passRatePct: top.passRatePct,
      runnerUpKey: second ? second.key : null,
      marginPp,
    };
    leadersByBudget.push(entry);

    if (prevWinner && top.passRatePct > 0 && prevWinner.passRatePct > 0 && prevWinner.winnerKey !== top.key) {
      crossovers.push({
        fromBudget: prevWinner.budgetLabel,
        toBudget: entry.budgetLabel,
        previousLeader: prevWinner.winnerModelId,
        newLeader: entry.winnerModelId,
        newLeaderPassRatePct: entry.passRatePct,
      });
    }
    if (top.passRatePct > 0) prevWinner = entry;
  }

  return {
    budgetsMs: sortedBudgets,
    series,
    leadersByBudget,
    crossovers,
    hasCrossover: crossovers.length > 0,
  };
}

// ── 4. Scale / Difficulty Degradation Matrix & SVG Heatmap (Essay 7) ──────────

function buildDegradationMatrix(models, stages, opts = {}) {
  const metricMode = opts.metricMode === 'error_rate' ? 'error_rate' : 'pass_rate';
  const unit = opts.unit || '%';
  const stageList = (stages || []).map((st, idx) => (
    typeof st === 'string'
      ? { id: st, label: st, difficultyRank: idx + 1 }
      : { id: st.id, label: st.label || st.id, difficultyRank: st.difficultyRank ?? (idx + 1) }
  ));

  const rows = (models || []).map((m) => {
    const rawValues = m.values || {};
    const firstVal = stageList.length && typeof rawValues[stageList[0].id] === 'number'
      ? rawValues[stageList[0].id]
      : null;

    const cells = stageList.map((st) => {
      const v = rawValues[st.id];
      const hasVal = typeof v === 'number' && Number.isFinite(v);
      const rounded = hasVal ? round1(v) : null;
      const delta = (hasVal && firstVal !== null) ? round1(rounded - round1(firstVal)) : null;
      return {
        stageId: st.id,
        value: rounded,
        display: hasVal ? `${rounded.toFixed(1)}${unit}` : '—',
        deltaFromFirstStagePp: delta,
        missing: !hasVal,
      };
    });

    const numericCells = cells.filter((c) => !c.missing).map((c) => c.value);
    const firstNumeric = numericCells.length ? numericCells[0] : null;
    const lastNumeric = numericCells.length ? numericCells[numericCells.length - 1] : null;
    const degradationSpanPp = (firstNumeric !== null && lastNumeric !== null)
      ? round1(metricMode === 'error_rate' ? (lastNumeric - firstNumeric) : (firstNumeric - lastNumeric))
      : null;

    return {
      id: m.id,
      label: m.label || m.id,
      effort: m.effort || 'default',
      meta: m.meta || null,
      cells,
      degradationSpanPp,
    };
  });

  // Per-stage saturation check
  const stageSaturation = stageList.map((st, idx) => {
    const colRows = rows
      .filter((r) => !r.cells[idx].missing)
      .map((r) => ({ id: r.id, value: r.cells[idx].value }));
    return detectSaturation(colRows, {
      suiteId: `${opts.id || 'matrix'}:${st.id}`,
      metricType: metricMode,
      minModels: opts.saturationMinModels || 3,
      passCeilingPct: opts.passCeilingPct ?? 98.0,
      errorFloorPct: opts.errorFloorPct ?? 0.5,
    });
  });

  return {
    id: opts.id || 'degradation-matrix',
    title: opts.title || 'Difficulty / Scale Degradation Heatmap',
    subtitle: opts.subtitle || '',
    provenance: opts.provenance || 'self-measured',
    sourceLedger: opts.sourceLedger || null,
    metricMode,
    unit,
    stages: stageList,
    rows,
    stageSaturation,
  };
}

function heatCellPalette(value, metricMode) {
  if (value === null || !Number.isFinite(value)) {
    return { bg: '#211C19', border: '#342C27', text: '#7A7068' };
  }
  if (metricMode === 'error_rate') {
    if (value <= 5.0) return { bg: '#1B3426', border: '#2E5E42', text: '#6EE7B7' };
    if (value <= 12.0) return { bg: '#332917', border: '#6B5122', text: '#FCD34D' };
    if (value <= 25.0) return { bg: '#38211A', border: '#7C3E2A', text: '#FDBA74' };
    return { bg: '#3E1C1C', border: '#993333', text: '#FCA5A5' };
  }
  if (value >= 90.0) return { bg: '#1B3426', border: '#2E5E42', text: '#6EE7B7' };
  if (value >= 75.0) return { bg: '#243021', border: '#46613A', text: '#BEF264' };
  if (value >= 50.0) return { bg: '#332917', border: '#6B5122', text: '#FCD34D' };
  if (value >= 30.0) return { bg: '#38211A', border: '#7C3E2A', text: '#FDBA74' };
  return { bg: '#3E1C1C', border: '#993333', text: '#FCA5A5' };
}

function renderDegradationHeatmapSvg(matrix, opts = {}) {
  const m = matrix || { stages: [], rows: [], stageSaturation: [], metricMode: 'pass_rate' };
  const stages = m.stages || [];
  const rows = m.rows || [];
  const W = Math.max(900, Number(opts.width || 920));
  const rowStep = 34;
  const labelColW = 248;
  const effortColW = 86;
  const deltaColW = 76;
  const padX = 28;
  const gridX0 = padX + labelColW + effortColW;
  const gridW = W - gridX0 - deltaColW - padX;
  const colW = stages.length > 0 ? Math.floor(gridW / stages.length) : 80;
  const cellW = Math.max(54, colW - 8);
  const headerY = 104;
  const rowsY0 = 136;
  const tableBottom = rowsY0 + Math.max(1, rows.length) * rowStep;
  const H = Math.max(420, tableBottom + 66);

  const stageHeaders = stages.map((st, idx) => {
    const cx = gridX0 + idx * colW + Math.floor(cellW / 2);
    const sat = m.stageSaturation && m.stageSaturation[idx];
    const satBadge = sat && sat.saturated
      ? `<rect x="${cx - 20}" y="${headerY - 26}" width="40" height="14" rx="7" fill="#3E1C1C" stroke="#B94A48" stroke-width="0.8"/>
    <text x="${cx}" y="${headerY - 16}" text-anchor="middle" fill="#FCA5A5" font-size="8.5" font-weight="700">SAT!</text>`
      : '';
    return `${satBadge}
    <text x="${cx}" y="${headerY}" text-anchor="middle" fill="#D4CBC3" font-size="10.5" font-weight="600">${esc(st.label)}</text>`;
  }).join('\n    ');

  const rowEls = rows.map((r, rIdx) => {
    const y = rowsY0 + rIdx * rowStep;
    const cells = r.cells.map((c, cIdx) => {
      const x = gridX0 + cIdx * colW;
      const pal = heatCellPalette(c.value, m.metricMode);
      return `<rect x="${x}" y="${y}" width="${cellW}" height="24" rx="5" fill="${pal.bg}" stroke="${pal.border}" stroke-width="1"/>
      <text x="${x + Math.floor(cellW / 2)}" y="${y + 16}" text-anchor="middle" fill="${pal.text}" font-size="10.5" font-weight="600" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${esc(c.display)}</text>`;
    }).join('\n      ');

    const deltaX = W - padX;
    let deltaStr = '—';
    let deltaCol = '#8E847C';
    if (typeof r.degradationSpanPp === 'number') {
      if (m.metricMode === 'error_rate') {
        deltaStr = `${r.degradationSpanPp >= 0 ? '+' : ''}${r.degradationSpanPp.toFixed(1)}pp`;
        deltaCol = r.degradationSpanPp > 10 ? '#FCA5A5' : (r.degradationSpanPp > 3 ? '#FCD34D' : '#6EE7B7');
      } else {
        deltaStr = `-${r.degradationSpanPp.toFixed(1)}pp`;
        deltaCol = r.degradationSpanPp > 35 ? '#FCA5A5' : (r.degradationSpanPp > 15 ? '#FCD34D' : '#6EE7B7');
      }
    }

    return `
    <g>
      <text x="${padX}" y="${y + 16}" fill="#F4EFEA" font-size="11.5" font-weight="600">${esc(r.label)}</text>
      <text x="${padX + labelColW}" y="${y + 16}" fill="#9E948C" font-size="10" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${esc(r.effort)}</text>
      ${cells}
      <text x="${deltaX}" y="${y + 16}" text-anchor="end" fill="${deltaCol}" font-size="10.5" font-weight="700" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${esc(deltaStr)}</text>
    </g>`;
  }).join('');

  const directionHint = m.metricMode === 'error_rate'
    ? 'Lower error % is better (green <=5%, amber <=12%, red >25%)'
    : 'Higher pass % is better (green >=90%, amber 50-75%, red <30%)';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(m.title)}">
  <defs>
    <linearGradient id="bg-hm" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#191513"/>
      <stop offset="100%" stop-color="#120F0E"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" rx="14" fill="url(#bg-hm)" stroke="#2E2723" stroke-width="1.2"/>
  <rect x="28" y="20" width="128" height="22" rx="11" fill="#2F1F16" stroke="#C67139" stroke-width="1"/>
  <text x="92" y="35" text-anchor="middle" fill="#E89B63" font-size="10.5" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">BM-BENCH HEATMAP</text>
  <text x="168" y="36" fill="#F4EFEA" font-size="16.5" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">${esc(m.title)}</text>
  <text x="28" y="61" fill="#A89E96" font-size="11.5" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">${esc(m.subtitle || directionHint)}</text>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">
    <text x="${padX}" y="${headerY}" fill="#9E948C" font-size="10.5" font-weight="600">Model / Engine</text>
    <text x="${padX + labelColW}" y="${headerY}" fill="#9E948C" font-size="10.5" font-weight="600">Effort</text>
    ${stageHeaders}
    <text x="${W - padX}" y="${headerY}" text-anchor="end" fill="#9E948C" font-size="10.5" font-weight="600">Drift Δ</text>
  </g>
  <line x1="28" y1="${headerY + 12}" x2="${W - 28}" y2="${headerY + 12}" stroke="#292320" stroke-width="1"/>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">${rowEls}
  </g>
  <text x="28" y="${H - 18}" fill="#857B74" font-size="10" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Provenance: ${esc(m.provenance)} · ${esc(directionHint)}${m.sourceLedger ? ` · Source: ${esc(m.sourceLedger)}` : ''}</text>
</svg>
`;
}

// ── 5. Real Repo Ledger Loaders & Combined Report SVG ─────────────────────────

function readJsonIfExists(absPath) {
  if (!fs.existsSync(absPath)) return null;
  return JSON.parse(fs.readFileSync(absPath, 'utf8'));
}

function shortMtName(id) {
  return {
    'deepseek-v4-flash': 'deepseek-v4-flash',
    'openrouter-gpt-5-mini': 'gpt-5-mini (OR)',
    'dashscope-qwen3.8-flash': 'qwen3.8-flash',
    'dashscope-qwen3.8-max': 'qwen3.8-max',
    'qwencloud-qwen3.7-plus': 'qwen3.7-plus',
    'openrouter-gemini-3.7-flash': 'gemini-3.7-flash',
    'openrouter-gemini-helium': 'gemini-helium',
    'dashscope-qwen-plus': 'qwen-plus',
    'openrouter-gemini-3.1-flash-lite': 'gemini-3.1-lite',
  }[id] || id;
}

function effortTagForMtModel(m) {
  const thinkTok = Number(m?.cost?.reasoningTokens || 0);
  if (m.capsRow === 'openrouter-gemini-minimal') return 'minimal(0)';
  if (m.capsRow === 'openrouter-reasoning') return 'low-think';
  if (thinkTok > 10000) return 'think-leak';
  if (thinkTok > 0) return 'think-on';
  return 'think-off';
}

function loadM2ContractMatrix(rootDir = ROOT) {
  const mt = readJsonIfExists(path.join(rootDir, 'bench', 'results', 'models', 'model-mt-v1.json'));
  if (!mt || !Array.isArray(mt.models)) return null;

  const stages = [
    { id: 'P_PAGE', label: 'P_PAGE (18)', difficultyRank: 1 },
    { id: 'P_SEG_PROMPT', label: 'P_SEG (6)', difficultyRank: 2 },
    { id: 'P_CORRECT', label: 'P_CORR (12)', difficultyRank: 3 },
  ];

  const models = mt.models
    .slice()
    .sort((a, b) => (b.overall?.score || 0) - (a.overall?.score || 0))
    .map((m) => ({
      id: m.id,
      label: shortMtName(m.id),
      effort: effortTagForMtModel(m),
      values: {
        P_PAGE: round1((m.byContract?.P_PAGE?.score || 0) * 100),
        P_SEG_PROMPT: round1((m.byContract?.P_SEG_PROMPT?.score || 0) * 100),
        P_CORRECT: round1((m.byContract?.P_CORRECT?.score || 0) * 100),
      },
      meta: {
        overallPct: round1((m.overall?.score || 0) * 100),
        pageP50Ms: m.latencyMs?.pageP50 ?? null,
        reasoningTokens: m.cost?.reasoningTokens ?? 0,
      },
    }));

  return buildDegradationMatrix(models, stages, {
    id: 'm2-contract-degradation',
    title: 'BM-Model M2 App-Contract Degradation (Clean -> JSON -> Noisy ASR)',
    subtitle: '9 live BYOK models × effort tier across escalating App contracts (model-mt-v1.json, N=3, $0 free credit).',
    provenance: mt.provenance || 'self-measured',
    sourceLedger: 'bench/results/models/model-mt-v1.json',
    metricMode: 'pass_rate',
  });
}

function meanPair(a, b) {
  const hasA = typeof a === 'number' && Number.isFinite(a);
  const hasB = typeof b === 'number' && Number.isFinite(b);
  if (hasA && hasB) return round2((a + b) / 2);
  if (hasA) return round2(a);
  if (hasB) return round2(b);
  return null;
}

function loadM3NoiseDegradationMatrix(rootDir = ROOT) {
  const asr = readJsonIfExists(path.join(rootDir, 'bench', 'results', 'models', 'model-asr-v1.json'));
  if (!asr || !Array.isArray(asr.engines)) return null;

  const stages = [
    { id: 'clean', label: 'Clean', difficultyRank: 1 },
    { id: 'snr20', label: '20 dB', difficultyRank: 2 },
    { id: 'snr10', label: '10 dB', difficultyRank: 3 },
    { id: 'snr5', label: '5 dB', difficultyRank: 4 },
    { id: 'vol58', label: 'vol58', difficultyRank: 5 },
    { id: 'long10m', label: '>10m', difficultyRank: 6 },
  ];

  const measured = asr.engines.filter((e) => e.status === 'measured');
  const models = measured.map((e) => {
    const b3 = e.buckets?.B3_snr_noise_ladder || {};
    const b4 = e.buckets?.B4_vol58_lowlevel || {};
    const b5 = e.buckets?.B5_long_audio_stability || {};
    const b5En = b5['b5-long-en-10m']?.status === 'ok' ? b5['b5-long-en-10m'].ratePct : null;
    const b5Zh = b5['b5-long-zh-10m']?.status === 'ok' ? b5['b5-long-zh-10m'].ratePct : null;
    return {
      id: e.id,
      label: e.shortLabel || e.id,
      effort: e.deployment === 'on-device' ? 'on-device' : 'cloud-api',
      values: {
        clean: meanPair(b3.en?.clean?.ratePct, b3.zh?.clean?.ratePct),
        snr20: meanPair(b3.en?.snr20?.ratePct, b3.zh?.snr20?.ratePct),
        snr10: meanPair(b3.en?.snr10?.ratePct, b3.zh?.snr10?.ratePct),
        snr5: meanPair(b3.en?.snr5?.ratePct, b3.zh?.snr5?.ratePct),
        vol58: meanPair(b4.vol58_en?.ratePct, b4.vol58_zh?.ratePct),
        long10m: meanPair(b5En, b5Zh),
      },
      meta: {
        p50Ms: e.latencyMs?.p50 ?? null,
        b5EnRatePct: b5En,
        b5ZhRatePct: b5Zh,
      },
    };
  });

  // Sort by SNR 5 dB error rate ascending (most noise-resilient first)
  models.sort((a, b) => (a.values.snr5 ?? 999) - (b.values.snr5 ?? 999));

  return buildDegradationMatrix(models, stages, {
    id: 'm3-asr-noise-degradation',
    title: 'BM-Model M3 ASR Noise & Duration Degradation Ladder',
    subtitle: 'EN WER / ZH CER mean error % across Clean -> 20 dB -> 10 dB -> 5 dB -> vol58 -> >10m (model-asr-v1.json; — = not run).',
    provenance: asr.provenance || 'self-measured',
    sourceLedger: 'bench/results/models/model-asr-v1.json',
    metricMode: 'error_rate',
  });
}

function loadM2bTimeBudgetCurve(rootDir = ROOT, budgetsMs = DEFAULT_TIME_BUDGETS_MS) {
  const nf2 = readJsonIfExists(path.join(rootDir, 'bench', 'results', 'models', 'model-mt-nonfleurs-v2.json'));
  if (!nf2 || !Array.isArray(nf2.models)) return null;
  const enriched = nf2.models.map((m) => ({
    ...m,
    label: shortMtName(m.id),
    effort: Number(m.thinkingTokensTotal || 0) > 0 ? 'think-on' : 'think-off',
  }));
  return {
    sourceLedger: 'bench/results/models/model-mt-nonfleurs-v2.json',
    provenance: nf2.provenance || 'self-measured',
    datasetId: nf2.dataset?.id || 'p-correct-nonfleurs-v2',
    ...computeTimeBudgetCurve(enriched, budgetsMs),
  };
}

function analyzeRepoLedgers(rootDir = ROOT) {
  const nf1 = readJsonIfExists(path.join(rootDir, 'bench', 'results', 'models', 'model-mt-nonfleurs-v1.json'));
  const nf2 = readJsonIfExists(path.join(rootDir, 'bench', 'results', 'models', 'model-mt-nonfleurs-v2.json'));
  const mt = readJsonIfExists(path.join(rootDir, 'bench', 'results', 'models', 'model-mt-v1.json'));
  const asr = readJsonIfExists(path.join(rootDir, 'bench', 'results', 'models', 'model-asr-v1.json'));
  const tts2 = readJsonIfExists(path.join(rootDir, 'bench', 'results', 'models', 'model-tts-v2.json'));

  const saturationAudit = [];

  if (nf1 && Array.isArray(nf1.models)) {
    saturationAudit.push({
      historical: true,
      sourceLedger: 'bench/results/models/model-mt-nonfleurs-v1.json',
      ...detectSaturation(
        nf1.models.map((m) => ({ id: m.id, score: m.overall?.score })),
        { suiteId: 'M2b_v1_synthetic', metricType: 'pass_rate', minModels: 3 },
      ),
    });
  }

  if (nf2 && Array.isArray(nf2.models)) {
    saturationAudit.push({
      historical: false,
      sourceLedger: 'bench/results/models/model-mt-nonfleurs-v2.json',
      ...detectSaturation(
        nf2.models.map((m) => ({ id: m.id, score: m.overall?.score })),
        { suiteId: 'M2b_v2_realSA', metricType: 'pass_rate', minModels: 3 },
      ),
    });
  }

  if (mt && Array.isArray(mt.models)) {
    saturationAudit.push({
      historical: false,
      sourceLedger: 'bench/results/models/model-mt-v1.json',
      ...detectSaturation(
        mt.models.map((m) => ({ id: m.id, score: m.overall?.score })),
        { suiteId: 'M2_overall', metricType: 'pass_rate', minModels: 3 },
      ),
    });
    for (const contract of ['P_PAGE', 'P_SEG_PROMPT', 'P_CORRECT']) {
      saturationAudit.push({
        historical: false,
        sourceLedger: 'bench/results/models/model-mt-v1.json',
        ...detectSaturation(
          mt.models.map((m) => ({ id: m.id, score: m.byContract?.[contract]?.score })),
          { suiteId: `M2_${contract}`, metricType: 'pass_rate', minModels: 3 },
        ),
      });
    }
  }

  const m3Matrix = loadM3NoiseDegradationMatrix(rootDir);
  if (m3Matrix) {
    for (const stSat of m3Matrix.stageSaturation) {
      saturationAudit.push({
        historical: stSat.suiteId.endsWith(':vol58'),
        sourceLedger: 'bench/results/models/model-asr-v1.json',
        ...stSat,
      });
    }
  }

  if (tts2 && Array.isArray(tts2.channels)) {
    const metrics = [
      { key: 'enWer', label: 'M4_TTS_v2_enWer' },
      { key: 'frWer', label: 'M4_TTS_v2_frWer' },
      { key: 'jaCer', label: 'M4_TTS_v2_jaCer' },
      { key: 'zhCer', label: 'M4_TTS_v2_zhCer' },
      { key: 'mixedMer', label: 'M4_TTS_v2_mixedMer' },
    ];
    for (const met of metrics) {
      const rows = tts2.channels
        .filter((c) => c.status === 'measured' && c.roundTripIntelligibility?.[met.key] && typeof c.roundTripIntelligibility[met.key].ratePct === 'number')
        .map((c) => ({ id: c.id, errorRatePct: c.roundTripIntelligibility[met.key].ratePct }));
      if (rows.length >= 2) {
        saturationAudit.push({
          historical: met.key === 'enWer' || met.key === 'frWer' || met.key === 'jaCer',
          sourceLedger: 'bench/results/models/model-tts-v2.json',
          ...detectSaturation(rows, { suiteId: met.label, metricType: 'error_rate', minModels: 3 }),
        });
      }
    }
  }

  const m2Matrix = loadM2ContractMatrix(rootDir);
  const m2bV2TimeBudget = loadM2bTimeBudgetCurve(rootDir);
  const saturatedSuites = saturationAudit.filter((s) => s.saturated);

  return {
    schema: 'belliedmonkey.bm-bench-headroom-heatmap.v1',
    provenance: 'self-measured',
    compositeScore: null,
    freeCreditSpendUsd: 0,
    apiSpendUsd: 0,
    saturationSummary: {
      totalAudited: saturationAudit.length,
      saturatedCount: saturatedSuites.length,
      saturatedSuiteIds: saturatedSuites.map((s) => s.suiteId),
      healthyCount: saturationAudit.filter((s) => s.headroomStatus === 'healthy_headroom').length,
      approachingCount: saturationAudit.filter((s) => s.headroomStatus === 'approaching_ceiling').length,
    },
    saturationAudit,
    matrices: {
      m2Contracts: m2Matrix,
      m3NoiseLadder: m3Matrix,
    },
    timeBudget: {
      m2bV2RealSa: m2bV2TimeBudget,
    },
  };
}

// ── Combined Multi-Panel Deterministic SVG for build-scorecards.js ────────────

function renderRepoHeadroomAndHeatmapSvg(analysis) {
  const m3 = analysis?.matrices?.m3NoiseLadder;
  const m2 = analysis?.matrices?.m2Contracts;
  const tb = analysis?.timeBudget?.m2bV2RealSa;
  if (!m3 && !m2) return null;

  const W = 940;
  const H = 740;

  // Panel 1 (Top-Left): M3 ASR Noise & Duration Degradation Heatmap
  const m3Rows = (m3?.rows || []).slice(0, 8);
  const m3Stages = m3?.stages || [];
  const p1X = 28;
  const p1Y = 82;
  const p1W = 556;
  const p1H = 310;
  const m3CellW = 52;
  const m3ColStep = 57;
  const m3GridX = p1X + 198;

  const m3StageHdrs = m3Stages.map((st, idx) => {
    const cx = m3GridX + idx * m3ColStep + Math.floor(m3CellW / 2);
    const sat = m3.stageSaturation?.[idx]?.saturated;
    return `${sat ? `<rect x="${cx - 17}" y="${p1Y + 26}" width="34" height="12" rx="6" fill="#3E1C1C" stroke="#B94A48" stroke-width="0.7"/>
      <text x="${cx}" y="${p1Y + 35}" text-anchor="middle" fill="#FCA5A5" font-size="7.5" font-weight="700">SAT</text>` : ''}
      <text x="${cx}" y="${p1Y + 50}" text-anchor="middle" fill="#BDB3AB" font-size="9.5" font-weight="600">${esc(st.label)}</text>`;
  }).join('\n      ');

  const m3RowEls = m3Rows.map((r, rIdx) => {
    const y = p1Y + 62 + rIdx * 28;
    const cells = r.cells.map((c, cIdx) => {
      const x = m3GridX + cIdx * m3ColStep;
      const pal = heatCellPalette(c.value, 'error_rate');
      return `<rect x="${x}" y="${y}" width="${m3CellW}" height="21" rx="4" fill="${pal.bg}" stroke="${pal.border}" stroke-width="0.9"/>
      <text x="${x + Math.floor(m3CellW / 2)}" y="${y + 14}" text-anchor="middle" fill="${pal.text}" font-size="9.5" font-weight="600" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${esc(c.display)}</text>`;
    }).join('\n      ');
    const shortLbl = r.label.length > 22 ? r.label.slice(0, 21) + '…' : r.label;
    return `
      <text x="${p1X + 12}" y="${y + 14}" fill="#F4EFEA" font-size="10.2" font-weight="${rIdx < 3 ? '700' : '500'}">${esc(shortLbl)}</text>
      <text x="${p1X + 190}" y="${y + 14}" text-anchor="end" fill="#8E847C" font-size="8.5" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${esc(r.effort === 'on-device' ? 'local' : 'cloud')}</text>
      ${cells}`;
  }).join('');

  // Panel 2 (Top-Right): M2 Contract Degradation Heatmap (9 models × 3 contracts)
  const m2Rows = (m2?.rows || []).slice(0, 9);
  const m2Stages = m2?.stages || [];
  const p2X = 596;
  const p2Y = 82;
  const p2W = 316;
  const p2H = 310;
  const m2CellW = 46;
  const m2ColStep = 50;
  const m2GridX = p2X + 158;

  const m2StageHdrs = m2Stages.map((st, idx) => {
    const cx = m2GridX + idx * m2ColStep + Math.floor(m2CellW / 2);
    const shortHdr = st.id === 'P_PAGE' ? 'PAGE' : (st.id === 'P_SEG_PROMPT' ? 'SEG' : 'CORR');
    return `<text x="${cx}" y="${p2Y + 46}" text-anchor="middle" fill="#BDB3AB" font-size="9.5" font-weight="600">${esc(shortHdr)}</text>`;
  }).join('\n      ');

  const m2RowEls = m2Rows.map((r, rIdx) => {
    const y = p2Y + 56 + rIdx * 26;
    const cells = r.cells.map((c, cIdx) => {
      const x = m2GridX + cIdx * m2ColStep;
      const pal = heatCellPalette(c.value, 'pass_rate');
      return `<rect x="${x}" y="${y}" width="${m2CellW}" height="19" rx="4" fill="${pal.bg}" stroke="${pal.border}" stroke-width="0.9"/>
      <text x="${x + Math.floor(m2CellW / 2)}" y="${y + 13}" text-anchor="middle" fill="${pal.text}" font-size="9" font-weight="600" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${esc(c.display)}</text>`;
    }).join('\n      ');
    return `
      <text x="${p2X + 12}" y="${y + 13}" fill="#F4EFEA" font-size="9.6" font-weight="${rIdx < 2 ? '700' : '500'}">${esc(r.label)}</text>
      ${cells}`;
  }).join('');

  // Panel 3 (Bottom): M2b Real-SA v2 Shrinking Time-Budget Pareto Cutoff Curve
  const p3X = 28;
  const p3Y = 406;
  const p3W = 884;
  const p3H = 248;
  const cx0 = p3X + 64;
  const cx1 = p3X + 556;
  const cy0 = p3Y + 46;
  const cy1 = p3Y + 204;

  const seriesColors = ['#6EE7B7', '#F59E0B', '#60A5FA', '#E06C5A'];
  const tbSeries = tb?.series || [];
  const xLabels = (tb?.budgetsMs || DEFAULT_TIME_BUDGETS_MS).map((b) => `${b}ms`).concat(['Unlimited']);
  const xAt = (i) => cx0 + (xLabels.length > 1 ? (i / (xLabels.length - 1)) * (cx1 - cx0) : 0);
  const yAt = (pct) => cy1 - (Math.max(0, Math.min(100, pct)) / 100) * (cy1 - cy0);

  const tbGrid = [0, 25, 50, 75, 100].map((tick) => {
    const y = Math.round(yAt(tick));
    return `<line x1="${cx0}" y1="${y}" x2="${cx1}" y2="${y}" stroke="#26211E" stroke-width="1"/>
      <text x="${cx0 - 8}" y="${y + 3}" text-anchor="end" fill="#8E847C" font-size="9.5" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${tick}%</text>`;
  }).join('\n      ');

  const tbXAxis = xLabels.map((lbl, idx) => {
    const x = Math.round(xAt(idx));
    return `<line x1="${x}" y1="${cy0}" x2="${x}" y2="${cy1}" stroke="#221D1A" stroke-width="1"/>
      <text x="${x}" y="${cy1 + 16}" text-anchor="middle" fill="#9E948C" font-size="9.5" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${esc(lbl)}</text>`;
  }).join('\n      ');

  const tbLines = tbSeries.map((s, sIdx) => {
    const col = seriesColors[sIdx % seriesColors.length];
    const pts = s.points.map((pt, i) => `${Math.round(xAt(i))},${Math.round(yAt(pt.passRatePct))}`).join(' ');
    const dots = s.points.map((pt, i) => (
      `<circle cx="${Math.round(xAt(i))}" cy="${Math.round(yAt(pt.passRatePct))}" r="3.6" fill="${col}" stroke="#161311" stroke-width="1.2"/>`
    )).join('');
    return `<polyline fill="none" stroke="${col}" stroke-width="2.2" points="${pts}"/>
      ${dots}`;
  }).join('\n      ');

  const tbLegend = tbSeries.map((s, sIdx) => {
    const col = seriesColors[sIdx % seriesColors.length];
    const ly = p3Y + 62 + sIdx * 34;
    const p1500 = s.points.find((pt) => pt.budgetMs === 1500)?.passRatePct ?? 0;
    const p2500 = s.points.find((pt) => pt.budgetMs === 2500)?.passRatePct ?? 0;
    return `
      <rect x="${cx1 + 20}" y="${ly - 9}" width="10" height="10" rx="2" fill="${col}"/>
      <text x="${cx1 + 36}" y="${ly}" fill="#F4EFEA" font-size="10.2" font-weight="600">${esc(s.label)} (${esc(s.effort)})</text>
      <text x="${cx1 + 36}" y="${ly + 14}" fill="#9E948C" font-size="8.6" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">P50 ${s.p50Ms}ms · 1.5s ${p1500.toFixed(1)}% · 2.5s ${p2500.toFixed(1)}% · Max ${s.unlimitedPassRatePct.toFixed(1)}%</text>`;
  }).join('');

  const satList = (analysis?.saturationSummary?.saturatedSuiteIds || []).join(', ') || 'none';
  const crossoverSummary = (tb?.crossovers || [])
    .map((c) => `${c.previousLeader} -> ${c.newLeader} @ ${c.toBudget}`)
    .join(' · ') || 'No leader crossover';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="BM-Bench Degradation Heatmaps, Saturation Audit, and Shrinking Time-Budget Pareto">
  <defs>
    <linearGradient id="bg-all" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#191513"/>
      <stop offset="100%" stop-color="#120F0E"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" rx="14" fill="url(#bg-all)" stroke="#2E2723" stroke-width="1.2"/>
  <rect x="28" y="20" width="142" height="22" rx="11" fill="#2F1F16" stroke="#C67139" stroke-width="1"/>
  <text x="99" y="35" text-anchor="middle" fill="#E89B63" font-size="10.5" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">BM-BENCH HEADROOM</text>
  <text x="182" y="36" fill="#F4EFEA" font-size="16.5" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Degradation Heatmaps &amp; Shrinking Time-Budget Pareto (Zero-Cash Replay)</text>
  <text x="28" y="61" fill="#A89E96" font-size="11.5" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Replayed from frozen self-measured BM-Bench ledgers ($0.00 API / $0.00 free credit). Exposes acoustic cliffs, contract drops &amp; latency crossovers.</text>

  <!-- Panel 1: M3 ASR Degradation Heatmap -->
  <rect x="${p1X}" y="${p1Y}" width="${p1W}" height="${p1H}" rx="10" fill="#1C1815" stroke="#2B2420" stroke-width="1"/>
  <text x="${p1X + 12}" y="${p1Y + 20}" fill="#E7DDD5" font-size="11.5" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">M3 ASR Noise &amp; Duration Ladder (EN/ZH Error % ↓)</text>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">
    ${m3StageHdrs}
    ${m3RowEls}
  </g>

  <!-- Panel 2: M2 App-Contract Degradation Heatmap -->
  <rect x="${p2X}" y="${p2Y}" width="${p2W}" height="${p2H}" rx="10" fill="#1C1815" stroke="#2B2420" stroke-width="1"/>
  <text x="${p2X + 12}" y="${p2Y + 20}" fill="#E7DDD5" font-size="11.5" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">M2 Contract Cliff (Pass % ↑)</text>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">
    ${m2StageHdrs}
    ${m2RowEls}
  </g>

  <!-- Panel 3: M2b Real-SA v2 Shrinking Time-Budget Pareto -->
  <rect x="${p3X}" y="${p3Y}" width="${p3W}" height="${p3H}" rx="10" fill="#1C1815" stroke="#2B2420" stroke-width="1"/>
  <text x="${p3X + 14}" y="${p3Y + 22}" fill="#E7DDD5" font-size="11.8" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">M2b Real-SA v2 Shrinking Time-Budget Pareto (128 Live Calls, Pass Within Latency Cutoff ↑)</text>
  <text x="${p3X + 14}" y="${p3Y + 37}" fill="#9E948C" font-size="9.8" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Pareto crossovers: ${esc(crossoverSummary)}</text>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">
    ${tbGrid}
    ${tbXAxis}
    <rect x="${cx0}" y="${cy0}" width="${cx1 - cx0}" height="${cy1 - cy0}" fill="none" stroke="#3A312C" stroke-width="1"/>
    ${tbLines}
    ${tbLegend}
  </g>

  <!-- Bottom Saturation Audit Bar -->
  <rect x="28" y="668" width="884" height="34" rx="8" fill="#211C19" stroke="#302824" stroke-width="1"/>
  <text x="42" y="689" fill="#E5DCD5" font-size="10.2" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif"><tspan fill="#FCA5A5" font-weight="700">SATURATION AUDIT:</tspan> Flagged ${analysis.saturationSummary.saturatedCount}/${analysis.saturationSummary.totalAudited} audited slices (${esc(satList.slice(0, 96))}${satList.length > 96 ? '…' : ''})</text>
  <text x="28" y="722" fill="#857B74" font-size="9.5" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Provenance: self-measured · Sources: model-asr-v1.json, model-mt-v1.json, model-mt-nonfleurs-v1/v2.json, model-tts-v2.json · No composite score · BEL-557</text>
</svg>
`;
}

// ── CLI ───────────────────────────────────────────────────────────────────────

function usage() {
  console.log(`Usage:
  node eval/bench/headroom-and-heatmap.js --json                 # print full saturation, degradation & time-budget analysis JSON
  node eval/bench/headroom-and-heatmap.js --check [--strict]     # print human-readable saturation audit (--strict fails on non-historical saturation)
  node eval/bench/headroom-and-heatmap.js --svg <out.svg>        # render deterministic dark-theme degradation & time-budget SVG

Notes:
  - Always prefix with \`env -u NODE_OPTIONS\` (PIT-28).
  - Zero API calls ($0.00 spend, $0.00 free credit); replays frozen bench/results/ ledgers only.`);
}

function main(argv = process.argv.slice(2), rootDir = ROOT) {
  if (argv.includes('-h') || argv.includes('--help')) {
    usage();
    return 0;
  }

  const analysis = analyzeRepoLedgers(rootDir);
  const svgIdx = argv.indexOf('--svg');
  if (svgIdx >= 0) {
    const outPath = argv[svgIdx + 1];
    if (!outPath) throw new Error('--svg requires an output path');
    const svg = renderRepoHeadroomAndHeatmapSvg(analysis);
    const abs = path.resolve(outPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, svg, 'utf8');
    console.log(`✓ Wrote degradation & time-budget heatmap SVG to ${abs} (${svg.length} bytes)`);
    return 0;
  }

  if (argv.includes('--json') || argv.length === 0) {
    process.stdout.write(JSON.stringify(analysis, null, 2) + '\n');
    return 0;
  }

  if (argv.includes('--check')) {
    const strict = argv.includes('--strict');
    console.log(`BM-Bench Saturation & Headroom Audit (${analysis.saturationSummary.totalAudited} slices, $0.00 offline replay)`);
    for (const s of analysis.saturationAudit) {
      const tag = s.saturated ? (s.historical ? 'SATURATED [historical]' : 'SATURATED [ACTIVE]') : s.headroomStatus.toUpperCase();
      console.log(`  - ${s.suiteId.padEnd(28)} ${tag.padEnd(24)} (${s.saturatedCount}/${s.totalModels} at ceiling, spread=${s.maxSpreadPp}pp)`);
    }
    const tb = analysis.timeBudget.m2bV2RealSa;
    if (tb && tb.crossovers.length) {
      console.log('\nM2b Real-SA v2 Time-Budget Pareto Crossovers:');
      for (const c of tb.crossovers) {
        console.log(`  - ${c.fromBudget} -> ${c.toBudget}: ${c.previousLeader} overtaken by ${c.newLeader} (${c.newLeaderPassRatePct}%)`);
      }
    }
    const activeSat = analysis.saturationAudit.filter((s) => s.saturated && !s.historical);
    if (strict && activeSat.length > 0) {
      console.error(`✗ ${activeSat.length} active non-historical suite(s) are saturated.`);
      return 1;
    }
    return 0;
  }

  usage();
  return 2;
}

if (require.main === module) {
  try {
    const code = main(process.argv.slice(2));
    process.exit(code);
  } catch (err) {
    console.error('✗', err && err.message ? err.message : err);
    process.exit(1);
  }
}

module.exports = {
  ROOT,
  DEFAULT_TIME_BUDGETS_MS,
  KNOWN_DIFFICULTY_LEVERS,
  detectSaturation,
  evaluatePilotHeadroom,
  computeTimeBudgetCurve,
  buildDegradationMatrix,
  renderDegradationHeatmapSvg,
  loadM2ContractMatrix,
  loadM3NoiseDegradationMatrix,
  loadM2bTimeBudgetCurve,
  analyzeRepoLedgers,
  renderRepoHeadroomAndHeatmapSvg,
  main,
};
