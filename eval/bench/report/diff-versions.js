#!/usr/bin/env node
'use strict';
// eval/bench/report/diff-versions.js — BM-Bench Version Delta Engine (BEL-385)
//
// Compares any two BM-Bench version ledgers (or model-level ledgers) with delta,
// relative % / speedup, and statistical significance gating:
//   |delta| > 2 * combinedSE  -> SIGNIFICANT
//   |delta| <= 2 * combinedSE -> NOISE (when SE is provided)
//   no SE (exact count/point) -> DETERMINISTIC
//
// Usage:
//   node eval/bench/report/diff-versions.js [--from <path-or-ver>] [--to <path-or-ver>]
//     [--format md|json] [--svg <outPath>] [--out <outPath>]
//     [--from-models <path>] [--to-models <path>] [--fail-on-regression]

const fs = require('fs');
const path = require('path');
const { summarizePerfLedger } = require('./build-scorecards.js');
const { resolveActiveLedgerPath } = require('../validate.js');

const ROOT = path.resolve(__dirname, '..', '..', '..');

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round6(n) {
  return Math.round(n * 1e6) / 1e6;
}

function escXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getPkgVersion(rootDir = ROOT) {
  return JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')).version;
}

function resolveLedgerRef(ref, { rootDir = ROOT, role = 'from' } = {}) {
  if (!ref) {
    const abs = role === 'from'
      ? path.join(rootDir, 'bench', 'results', 'history', 'v1.23.6.json')
      : resolveActiveLedgerPath(rootDir);
    if (!fs.existsSync(abs)) {
      throw new Error(`Default --${role} ledger not found: ${path.relative(rootDir, abs)}`);
    }
    return abs;
  }

  const direct = path.isAbsolute(ref) ? ref : path.resolve(rootDir, ref);
  if (fs.existsSync(direct) && fs.statSync(direct).isFile()) {
    return direct;
  }

  const normalizedVer = String(ref).trim().replace(/^v/i, '');
  const candidates = role === 'from'
    ? [
        path.join(rootDir, 'bench', 'results', 'history', `v${normalizedVer}.json`),
        path.join(rootDir, 'bench', 'results', `v${normalizedVer}.json`),
      ]
    : [
        path.join(rootDir, 'bench', 'results', `v${normalizedVer}.json`),
        path.join(rootDir, 'bench', 'results', 'history', `v${normalizedVer}.json`),
      ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error(`Could not resolve --${role} ledger "${ref}" (tried path and bench/results/[history/]v${normalizedVer}.json)`);
}

function classifySignificance(delta, seFrom, seTo) {
  const hasFrom = typeof seFrom === 'number' && Number.isFinite(seFrom);
  const hasTo = typeof seTo === 'number' && Number.isFinite(seTo);
  if (!hasFrom && !hasTo) {
    return { combinedSe: null, significance: 'DETERMINISTIC' };
  }
  const s1 = hasFrom ? seFrom : 0;
  const s2 = hasTo ? seTo : 0;
  const combinedSe = Math.sqrt(s1 * s1 + s2 * s2);
  const significance = Math.abs(delta) > 2 * combinedSe ? 'SIGNIFICANT' : 'NOISE';
  return { combinedSe: round6(combinedSe), significance };
}

function inferMetricDirection(metricName) {
  const k = String(metricName || '').toLowerCase();
  if (/(ms|latency|p50|p90|p99|jank|drop|badcut|fallback|dup|fail|cost|usd|overflow|leak|tax|starved|error)/.test(k)) {
    return 'lower-is-better';
  }
  if (/(pass|rate|pct|parity|compliance|alignment|preservation|ok|score|hit|audit|abbr2|measured|extracted|fidelity)/.test(k)) {
    return 'higher-is-better';
  }
  return 'neutral';
}

function compareScalar(fromVal, toVal, { direction = 'neutral', seFrom = null, seTo = null, unit = '' } = {}) {
  const delta = round6(toVal - fromVal);
  const relativePct = fromVal !== 0 ? round2(((toVal - fromVal) / Math.abs(fromVal)) * 100) : null;
  let speedup = null;
  if (fromVal > 0 && toVal > 0) {
    if (direction === 'lower-is-better') speedup = round2(fromVal / toVal);
    else if (direction === 'higher-is-better') speedup = round2(toVal / fromVal);
  }
  const { combinedSe, significance } = classifySignificance(delta, seFrom, seTo);
  let trend = 'unchanged';
  if (Math.abs(delta) > 1e-12) {
    if (direction === 'lower-is-better') trend = delta < 0 ? 'improved' : 'regressed';
    else if (direction === 'higher-is-better') trend = delta > 0 ? 'improved' : 'regressed';
    else trend = 'changed';
  }
  return {
    from: fromVal,
    to: toVal,
    unit,
    direction,
    delta,
    relativePct,
    speedup,
    seFrom: typeof seFrom === 'number' && Number.isFinite(seFrom) ? round6(seFrom) : null,
    seTo: typeof seTo === 'number' && Number.isFinite(seTo) ? round6(seTo) : null,
    combinedSe,
    significance,
    trend,
  };
}

function diffHighlights(fromLedger, toLedger) {
  const fromMap = new Map((fromLedger.highlights || []).map((h) => [h.id, h]));
  const toMap = new Map((toLedger.highlights || []).map((h) => [h.id, h]));
  const ids = [...new Set([...fromMap.keys(), ...toMap.keys()])];
  const rows = [];

  for (const id of ids) {
    const a = fromMap.get(id);
    const b = toMap.get(id);
    if (a && !b) {
      rows.push({
        id,
        label: a.label,
        suite: a.suite,
        track: a.track,
        status: 'removed',
        from: a.after,
        to: null,
        unit: a.unit || '',
        direction: a.direction || 'lower-is-better',
        delta: null,
        relativePct: null,
        speedup: null,
        combinedSe: null,
        significance: 'DETERMINISTIC',
        trend: 'removed',
      });
      continue;
    }
    if (!a && b) {
      rows.push({
        id,
        label: b.label,
        suite: b.suite,
        track: b.track,
        status: 'added',
        from: null,
        to: b.after,
        unit: b.unit || '',
        direction: b.direction || 'lower-is-better',
        delta: null,
        relativePct: null,
        speedup: null,
        combinedSe: null,
        significance: 'DETERMINISTIC',
        trend: 'added',
      });
      continue;
    }
    const dir = b.direction || a.direction || 'lower-is-better';
    const seFrom = typeof a.afterSe === 'number' ? a.afterSe : (typeof a.se === 'number' ? a.se : null);
    const seTo = typeof b.afterSe === 'number' ? b.afterSe : (typeof b.se === 'number' ? b.se : null);
    const cmp = compareScalar(a.after, b.after, {
      direction: dir,
      seFrom,
      seTo,
      unit: b.unit || a.unit || '',
    });
    rows.push({
      id,
      label: b.label || a.label,
      suite: b.suite || a.suite,
      track: b.track || a.track,
      status: 'compared',
      ...cmp,
    });
  }
  return rows;
}

function diffSuiteMetrics(fromMetrics = {}, toMetrics = {}) {
  const keys = [...new Set([...Object.keys(fromMetrics || {}), ...Object.keys(toMetrics || {})])];
  const rows = [];

  for (const key of keys) {
    const a = fromMetrics ? fromMetrics[key] : undefined;
    const b = toMetrics ? toMetrics[key] : undefined;
    const numOf = (v) => {
      if (typeof v === 'number' && Number.isFinite(v)) return { val: v, se: null };
      if (v && typeof v === 'object' && typeof v.after === 'number' && Number.isFinite(v.after)) {
        const se = typeof v.afterSe === 'number' ? v.afterSe : (typeof v.se === 'number' ? v.se : null);
        return { val: v.after, se };
      }
      return null;
    };
    const na = numOf(a);
    const nb = numOf(b);
    if (!na && !nb) continue;
    const direction = inferMetricDirection(key);
    if (na && !nb) {
      rows.push({ metric: key, status: 'removed', from: na.val, to: null, delta: null, significance: 'DETERMINISTIC', trend: 'removed' });
    } else if (!na && nb) {
      rows.push({ metric: key, status: 'added', from: null, to: nb.val, delta: null, significance: 'DETERMINISTIC', trend: 'added' });
    } else {
      const cmp = compareScalar(na.val, nb.val, { direction, seFrom: na.se, seTo: nb.se });
      rows.push({ metric: key, status: 'compared', ...cmp });
    }
  }
  return rows;
}

function diffSuites(fromLedger, toLedger) {
  const fromSuites = fromLedger.suites || {};
  const toSuites = toLedger.suites || {};
  const ids = [...new Set([...Object.keys(fromSuites), ...Object.keys(toSuites)])];
  const out = [];

  for (const id of ids) {
    const a = fromSuites[id];
    const b = toSuites[id];
    if (!a || !b) {
      out.push({
        id,
        status: !a ? 'added' : 'removed',
        fromStatus: a ? a.status : null,
        toStatus: b ? b.status : null,
        statusChanged: true,
        humanAuditCount: {
          from: a ? a.humanAuditCount : null,
          to: b ? b.humanAuditCount : null,
          delta: (a && b) ? b.humanAuditCount - a.humanAuditCount : null,
          significance: 'DETERMINISTIC',
        },
        metrics: [],
      });
      continue;
    }
    const auditCmp = compareScalar(a.humanAuditCount || 0, b.humanAuditCount || 0, {
      direction: 'higher-is-better',
      unit: 'items',
    });
    const costCmp = (typeof a.costUsd === 'number' && typeof b.costUsd === 'number')
      ? compareScalar(a.costUsd, b.costUsd, { direction: 'lower-is-better', unit: 'USD' })
      : null;
    out.push({
      id,
      status: 'compared',
      fromStatus: a.status,
      toStatus: b.status,
      statusChanged: a.status !== b.status,
      fromMeasuredDate: a.measuredDate || null,
      toMeasuredDate: b.measuredDate || null,
      humanAuditCount: auditCmp,
      costUsd: costCmp,
      metrics: diffSuiteMetrics(a.metrics, b.metrics),
    });
  }
  return out;
}

function extractModelsArray(ledger, explicitModelsLedger, rootDir = ROOT) {
  if (explicitModelsLedger && Array.isArray(explicitModelsLedger.models)) {
    return explicitModelsLedger.models;
  }
  if (ledger && Array.isArray(ledger.models)) {
    return ledger.models;
  }
  const rel = ledger && ledger.suites && ledger.suites['BM-Model']
    && ledger.suites['BM-Model'].subSuites
    && ledger.suites['BM-Model'].subSuites.M2_translationPareto
    && ledger.suites['BM-Model'].subSuites.M2_translationPareto.resultsFile;
  if (rel) {
    const abs = path.join(rootDir, rel);
    if (fs.existsSync(abs)) {
      try {
        const loaded = JSON.parse(fs.readFileSync(abs, 'utf8'));
        if (Array.isArray(loaded.models)) return loaded.models;
      } catch (_) { /* ignore malformed optional file */ }
    }
  }
  return null;
}

function diffModels(fromModels, toModels) {
  if (!Array.isArray(fromModels) && !Array.isArray(toModels)) return [];
  const fromMap = new Map((fromModels || []).map((m) => [m.id, m]));
  const toMap = new Map((toModels || []).map((m) => [m.id, m]));
  const ids = [...new Set([...fromMap.keys(), ...toMap.keys()])];
  const rows = [];

  for (const id of ids) {
    const a = fromMap.get(id);
    const b = toMap.get(id);
    if (a && !b) {
      rows.push({ id, label: a.label || id, status: 'removed', overall: null, byContract: {}, latencyMs: null, costPer10k: null });
      continue;
    }
    if (!a && b) {
      rows.push({ id, label: b.label || id, status: 'added', overall: null, byContract: {}, latencyMs: null, costPer10k: null });
      continue;
    }

    const overall = (a.overall && b.overall && typeof a.overall.score === 'number' && typeof b.overall.score === 'number')
      ? {
          ...compareScalar(a.overall.score, b.overall.score, {
            direction: 'higher-is-better',
            seFrom: a.overall.se,
            seTo: b.overall.se,
            unit: 'ratio',
          }),
          deltaPp: round2((b.overall.score - a.overall.score) * 100),
        }
      : null;

    const byContract = {};
    const contracts = [...new Set([
      ...Object.keys(a.byContract || {}),
      ...Object.keys(b.byContract || {}),
    ])];
    for (const c of contracts) {
      const ca = a.byContract && a.byContract[c];
      const cb = b.byContract && b.byContract[c];
      if (ca && cb && typeof ca.score === 'number' && typeof cb.score === 'number') {
        byContract[c] = {
          ...compareScalar(ca.score, cb.score, {
            direction: 'higher-is-better',
            seFrom: ca.se,
            seTo: cb.se,
            unit: 'ratio',
          }),
          deltaPp: round2((cb.score - ca.score) * 100),
        };
      }
    }

    const latA = a.latencyMs && (a.latencyMs.pageP50 ?? a.latencyMs.p50 ?? a.latencyMs.allP50);
    const latB = b.latencyMs && (b.latencyMs.pageP50 ?? b.latencyMs.p50 ?? b.latencyMs.allP50);
    const latencyMs = (typeof latA === 'number' && typeof latB === 'number')
      ? compareScalar(latA, latB, { direction: 'lower-is-better', unit: 'ms' })
      : null;

    const costA = a.cost && a.cost.usdPer10kChars;
    const costB = b.cost && b.cost.usdPer10kChars;
    const costPer10k = (typeof costA === 'number' && typeof costB === 'number')
      ? compareScalar(costA, costB, { direction: 'lower-is-better', unit: 'USD/10k' })
      : null;

    rows.push({
      id,
      label: b.label || a.label || id,
      status: 'compared',
      overall,
      byContract,
      latencyMs,
      costPer10k,
    });
  }
  return rows;
}

function diffPerfLedger(fromLedger, toLedger, rootDir = ROOT) {
  const live = summarizePerfLedger(rootDir);
  const fromPerf = fromLedger.perfStats || {
    totalRows: live.totalRows,
    hostCount: live.hostCount,
    verdicts: live.verdicts,
    source: 'live-perf-ledger.config.js',
  };
  const toPerf = toLedger.perfStats || {
    totalRows: live.totalRows,
    hostCount: live.hostCount,
    verdicts: live.verdicts,
    source: 'live-perf-ledger.config.js',
  };

  const verdictKeys = [...new Set([
    ...Object.keys(fromPerf.verdicts || {}),
    ...Object.keys(toPerf.verdicts || {}),
  ])];
  const verdicts = {};
  for (const k of verdictKeys) {
    verdicts[k] = compareScalar(
      Number((fromPerf.verdicts && fromPerf.verdicts[k]) || 0),
      Number((toPerf.verdicts && toPerf.verdicts[k]) || 0),
      { direction: 'neutral', unit: 'probes' }
    );
  }
  return {
    totalRows: compareScalar(fromPerf.totalRows, toPerf.totalRows, { direction: 'higher-is-better', unit: 'probes' }),
    hostCount: compareScalar(fromPerf.hostCount, toPerf.hostCount, { direction: 'higher-is-better', unit: 'hosts' }),
    verdicts,
    source: (fromLedger.perfStats || toLedger.perfStats) ? 'ledger-snapshot' : 'live-perf-ledger.config.js',
  };
}

function diffLedgers(fromLedger, toLedger, { rootDir = ROOT, fromModels = null, toModels = null } = {}) {
  const highlights = diffHighlights(fromLedger, toLedger);
  const suites = diffSuites(fromLedger, toLedger);
  const perfLedger = diffPerfLedger(fromLedger, toLedger, rootDir);

  const resolvedFromModels = extractModelsArray(fromLedger, fromModels, rootDir);
  const resolvedToModels = extractModelsArray(toLedger, toModels, rootDir);
  const models = diffModels(resolvedFromModels, resolvedToModels);

  const summary = {
    significantCount: 0,
    noiseCount: 0,
    deterministicCount: 0,
    improvedCount: 0,
    regressedCount: 0,
    unchangedCount: 0,
    addedCount: 0,
    removedCount: 0,
  };

  const tally = (entry) => {
    if (!entry) return;
    if (entry.significance === 'SIGNIFICANT') summary.significantCount += 1;
    else if (entry.significance === 'NOISE') summary.noiseCount += 1;
    else if (entry.significance === 'DETERMINISTIC') summary.deterministicCount += 1;

    if (entry.trend === 'improved') summary.improvedCount += 1;
    else if (entry.trend === 'regressed') summary.regressedCount += 1;
    else if (entry.trend === 'unchanged') summary.unchangedCount += 1;
    else if (entry.trend === 'added') summary.addedCount += 1;
    else if (entry.trend === 'removed') summary.removedCount += 1;
  };

  for (const h of highlights) tally(h);
  for (const s of suites) {
    for (const m of s.metrics) tally(m);
  }
  for (const m of models) {
    if (m.overall) tally(m.overall);
    if (m.status === 'added') summary.addedCount += 1;
    if (m.status === 'removed') summary.removedCount += 1;
  }

  return {
    schema: 'belliedmonkey.bm-bench-diff.v1',
    compositeScore: null,
    significanceRule: '|delta| > 2 * sqrt(se_from^2 + se_to^2) -> SIGNIFICANT; else NOISE (when SE present) or DETERMINISTIC (exact counts)',
    from: {
      appVersion: fromLedger.appVersion || null,
      benchVersion: fromLedger.benchVersion || null,
      generatedOn: fromLedger.generatedOn || null,
    },
    to: {
      appVersion: toLedger.appVersion || null,
      benchVersion: toLedger.benchVersion || null,
      generatedOn: toLedger.generatedOn || null,
    },
    summary,
    perfLedger,
    highlights,
    suites,
    models,
  };
}

function fmtVal(val, unit = '') {
  if (val === null || val === undefined) return '—';
  if (unit === 'ratio') return `${(val * 100).toFixed(1)}%`;
  if (unit === '%') return `${Number(val).toFixed(2)}%`;
  if (unit === 's') return `${Number(val).toFixed(2)}s`;
  if (unit === 'ms') return `${Number(val).toFixed(1)}ms`;
  if (unit === 'USD/10k') return `$${Number(val).toFixed(4)}`;
  if (unit === 'USD') return `$${Number(val).toFixed(4)}`;
  return `${val}${unit ? ` ${unit}` : ''}`;
}

function fmtDelta(cmp) {
  if (!cmp || cmp.delta === null || cmp.delta === undefined) return '—';
  const sign = cmp.delta > 0 ? '+' : '';
  if (cmp.unit === 'ratio') {
    const pp = typeof cmp.deltaPp === 'number' ? cmp.deltaPp : round2(cmp.delta * 100);
    return `${pp > 0 ? '+' : ''}${pp.toFixed(1)}pp`;
  }
  const unitSuffix = !cmp.unit || cmp.unit === 'items'
    ? ''
    : /^[a-z]{3,}$/i.test(cmp.unit) ? ` ${cmp.unit}` : cmp.unit;
  const base = `${sign}${cmp.delta}${unitSuffix}`;
  const extras = [];
  if (typeof cmp.relativePct === 'number' && Math.abs(cmp.delta) > 1e-12) {
    extras.push(`${cmp.relativePct > 0 ? '+' : ''}${cmp.relativePct}%`);
  }
  if (typeof cmp.speedup === 'number' && Math.abs(cmp.speedup - 1) >= 0.05) {
    extras.push(`${cmp.speedup.toFixed(2)}x`);
  }
  return extras.length ? `${base} (${extras.join(' · ')})` : base;
}

function renderDiffMarkdown(diff) {
  const fromTag = diff.from.appVersion ? `v${diff.from.appVersion}` : 'baseline';
  const toTag = diff.to.appVersion ? `v${diff.to.appVersion}` : 'current';
  const lines = [];

  lines.push(`# BM-Bench Version Delta: ${fromTag} → ${toTag}`);
  lines.push('');
  lines.push(`- **From**: ${fromTag} (${diff.from.generatedOn || 'unknown'} · ${diff.from.benchVersion || 'n/a'})`);
  lines.push(`- **To**: ${toTag} (${diff.to.generatedOn || 'unknown'} · ${diff.to.benchVersion || 'n/a'})`);
  lines.push(`- **Significance Gate**: \`|delta| > 2 * combinedSE\` → \`SIGNIFICANT\`, else \`NOISE\` (or \`DETERMINISTIC\` for exact counts)`);
  lines.push(`- **Summary**: ${diff.summary.improvedCount} improved · ${diff.summary.regressedCount} regressed · ${diff.summary.unchangedCount} unchanged (${diff.summary.significantCount} SIGNIFICANT · ${diff.summary.noiseCount} NOISE · ${diff.summary.deterministicCount} DETERMINISTIC)`);
  lines.push('');

  lines.push('## Engineering Highlights Delta');
  lines.push('');
  lines.push('| Highlight | Suite | From | To | Delta | Gate | Trend |');
  lines.push('|---|---|---:|---:|---:|---|---|');
  for (const h of diff.highlights) {
    lines.push(`| ${h.label} | \`${h.suite}\` | ${fmtVal(h.from, h.unit)} | ${fmtVal(h.to, h.unit)} | ${fmtDelta(h)} | \`${h.significance}\` | ${h.trend} |`);
  }
  lines.push('');

  lines.push('## Five-Track Suite Status & Metrics');
  lines.push('');
  lines.push('| Suite | Status | Human Audit | Key Metric Changes |');
  lines.push('|---|---|---:|---|');
  for (const s of diff.suites) {
    const statusCell = s.statusChanged ? `\`${s.fromStatus}\` → \`${s.toStatus}\`` : `\`${s.toStatus}\``;
    const auditCell = s.humanAuditCount && s.humanAuditCount.delta
      ? `${s.humanAuditCount.from} → ${s.humanAuditCount.to} (${s.humanAuditCount.delta > 0 ? '+' : ''}${s.humanAuditCount.delta})`
      : `${s.humanAuditCount ? s.humanAuditCount.to : '—'}`;
    const changed = (s.metrics || []).filter((m) => m.trend !== 'unchanged');
    const metricNote = changed.length === 0
      ? `0 metric changes (${(s.metrics || []).length} checked)`
      : changed.slice(0, 4).map((m) => `\`${m.metric}\`: ${m.from}→${m.to} (${m.significance})`).join('; ');
    lines.push(`| \`${s.id}\` | ${statusCell} | ${auditCell} | ${metricNote} |`);
  }
  lines.push('');

  lines.push('## Live Endpoint Ledger (`build/perf-ledger.config.js`)');
  lines.push('');
  const pl = diff.perfLedger;
  lines.push(`- **Probes**: ${pl.totalRows.from} → ${pl.totalRows.to} (\`${fmtDelta(pl.totalRows)}\`) across **${pl.hostCount.to}** hosts`);
  const verdictSummary = Object.entries(pl.verdicts)
    .map(([k, v]) => `${k}: ${v.to}${v.delta ? ` (${v.delta > 0 ? '+' : ''}${v.delta})` : ''}`)
    .join(' · ');
  lines.push(`- **Verdicts**: ${verdictSummary}`);
  lines.push('');

  if (diff.models && diff.models.length) {
    lines.push('## Model-Level Delta (`BM-Model M2`)');
    lines.push('');
    lines.push('| Model | Overall From | Overall To | Delta (±2×SE Gate) | P50 Latency | Cost / 10k |');
    lines.push('|---|---:|---:|---:|---:|---:|');
    for (const m of diff.models) {
      if (m.status !== 'compared') {
        lines.push(`| ${m.label} | — | — | \`${m.status.toUpperCase()}\` | — | — |`);
        continue;
      }
      const ov = m.overall;
      const ovFrom = ov ? `${(ov.from * 100).toFixed(1)}% ±${((ov.seFrom || 0) * 100).toFixed(1)}pp` : '—';
      const ovTo = ov ? `${(ov.to * 100).toFixed(1)}% ±${((ov.seTo || 0) * 100).toFixed(1)}pp` : '—';
      const ovDelta = ov ? `${ov.deltaPp > 0 ? '+' : ''}${ov.deltaPp.toFixed(1)}pp (\`${ov.significance}\`)` : '—';
      const lat = m.latencyMs ? `${m.latencyMs.from}ms → ${m.latencyMs.to}ms (${fmtDelta(m.latencyMs)})` : '—';
      const cost = m.costPer10k ? `${fmtVal(m.costPer10k.from, 'USD/10k')} → ${fmtVal(m.costPer10k.to, 'USD/10k')}` : '—';
      lines.push(`| ${m.label} | ${ovFrom} | ${ovTo} | ${ovDelta} | ${lat} | ${cost} |`);
    }
    lines.push('');
  }

  lines.push(`> Provenance: self-measured · \`compositeScore === null\` (never blended across tracks) · Reproducible via \`npm run bench:diff\`.`);
  lines.push('');
  return lines.join('\n');
}

function renderDiffSvg(diff) {
  const fromTag = diff.from.appVersion ? `v${diff.from.appVersion}` : 'baseline';
  const toTag = diff.to.appVersion ? `v${diff.to.appVersion}` : 'current';

  // Pick rows: model deltas if present (up to 6), plus highlights (up to 5)
  const displayRows = [];
  for (const h of diff.highlights.slice(0, 5)) {
    displayRows.push({
      title: h.label,
      sub: `${h.suite} · ${h.track}`,
      fromStr: fmtVal(h.from, h.unit),
      toStr: fmtVal(h.to, h.unit),
      deltaStr: h.delta === 0 ? '0 (no change)' : fmtDelta(h),
      sig: h.significance,
      trend: h.trend,
    });
  }
  for (const m of (diff.models || []).slice(0, 6)) {
    if (m.status !== 'compared' || !m.overall) continue;
    const ov = m.overall;
    displayRows.push({
      title: m.label,
      sub: `BM-Model M2 · combinedSE=±${((ov.combinedSe || 0) * 100).toFixed(1)}pp`,
      fromStr: `${(ov.from * 100).toFixed(1)}%`,
      toStr: `${(ov.to * 100).toFixed(1)}%`,
      deltaStr: `${ov.deltaPp > 0 ? '+' : ''}${ov.deltaPp.toFixed(1)}pp`,
      sig: ov.significance,
      trend: ov.trend,
    });
  }

  const W = 860;
  const rowH = 44;
  const H = 132 + Math.max(1, displayRows.length) * rowH + 46;

  const badgeColors = (sig, trend) => {
    if (sig === 'SIGNIFICANT' && trend === 'improved') return { bg: '#1F3327', border: '#2F593F', text: '#6EE7B7' };
    if (sig === 'SIGNIFICANT' && trend === 'regressed') return { bg: '#3A1F1E', border: '#B94A48', text: '#FCA5A5' };
    if (sig === 'NOISE') return { bg: '#332818', border: '#6B4E23', text: '#FCD34D' };
    if (trend === 'improved') return { bg: '#1F3327', border: '#2F593F', text: '#6EE7B7' };
    if (trend === 'regressed') return { bg: '#3A1F1E', border: '#B94A48', text: '#FCA5A5' };
    return { bg: '#25201D', border: '#3E3530', text: '#C7BEB6' };
  };

  const rowsXml = displayRows.map((r, idx) => {
    const y = 112 + idx * rowH;
    const c = badgeColors(r.sig, r.trend);
    return `
  <g transform="translate(0,${y})">
    <text x="28" y="14" fill="#F4EFEA" font-size="12.5" font-weight="600">${escXml(r.title)}</text>
    <text x="28" y="29" fill="#9E948C" font-size="10.5">${escXml(r.sub)}</text>
    <text x="360" y="20" text-anchor="end" fill="#BDB3AB" font-size="11.5" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${escXml(r.fromStr)}</text>
    <text x="382" y="20" text-anchor="middle" fill="#857B74" font-size="11">→</text>
    <text x="480" y="20" text-anchor="end" fill="#F4EFEA" font-size="11.5" font-weight="600" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${escXml(r.toStr)}</text>
    <text x="688" y="20" text-anchor="end" fill="${c.text}" font-size="11" font-weight="600" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${escXml(r.deltaStr)}</text>
    <rect x="704" y="5" width="128" height="22" rx="11" fill="${c.bg}" stroke="${c.border}" stroke-width="1"/>
    <text x="768" y="20" text-anchor="middle" fill="${c.text}" font-size="10" font-weight="700">${escXml(r.sig)}</text>
  </g>`;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="BM-Bench Version Delta ${escXml(fromTag)} to ${escXml(toTag)}">
  <defs>
    <linearGradient id="delta-bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#191513"/>
      <stop offset="100%" stop-color="#120F0E"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" rx="14" fill="url(#delta-bg)" stroke="#2E2723" stroke-width="1.2"/>
  <rect x="28" y="20" width="126" height="22" rx="11" fill="#2F1F16" stroke="#C67139" stroke-width="1"/>
  <text x="91" y="35" text-anchor="middle" fill="#E89B63" font-size="11" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">BM-BENCH DELTA</text>
  <text x="166" y="36" fill="#F4EFEA" font-size="17" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Version Comparison: ${escXml(fromTag)} → ${escXml(toTag)}</text>
  <text x="28" y="61" fill="#A89E96" font-size="11.5" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Summary: ${diff.summary.improvedCount} improved · ${diff.summary.regressedCount} regressed · ${diff.summary.unchangedCount} unchanged (${diff.summary.significantCount} SIGNIFICANT · ${diff.summary.noiseCount} NOISE · ${diff.summary.deterministicCount} DETERMINISTIC)</text>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif" font-size="10.5" fill="#9E948C">
    <text x="28" y="92">Metric / Model</text>
    <text x="360" y="92" text-anchor="end">From (${escXml(fromTag)})</text>
    <text x="480" y="92" text-anchor="end">To (${escXml(toTag)})</text>
    <text x="688" y="92" text-anchor="end">Delta</text>
    <text x="768" y="92" text-anchor="middle">Gate</text>
  </g>
  <line x1="28" y1="100" x2="832" y2="100" stroke="#292320" stroke-width="1"/>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">${rowsXml}
  </g>
  <text x="28" y="${H - 18}" fill="#857B74" font-size="10.2" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Provenance: self-measured · Gate: |delta| &gt; 2×SE (SIGNIFICANT vs NOISE) or DETERMINISTIC · No blended composite score · npm run bench:diff</text>
</svg>
`;
}

function isActionableRegression(entry) {
  return Boolean(
    entry
    && entry.trend === 'regressed'
    && (entry.significance === 'SIGNIFICANT' || entry.significance === 'DETERMINISTIC')
  );
}

function collectActionableRegressions(diff) {
  const regressions = [];
  if (!diff || typeof diff !== 'object') return regressions;

  for (const h of (diff.highlights || [])) {
    if (isActionableRegression(h)) {
      regressions.push({
        section: 'highlights',
        id: h.id || h.label || 'unknown',
        label: h.label || h.id || 'unknown',
        suite: h.suite || null,
        from: h.from,
        to: h.to,
        delta: h.delta,
        significance: h.significance,
        trend: h.trend,
      });
    }
  }

  for (const s of (diff.suites || [])) {
    for (const m of ((s && s.metrics) || [])) {
      if (isActionableRegression(m)) {
        regressions.push({
          section: 'suites',
          id: `${s.id}.${m.metric}`,
          label: `${s.id}.${m.metric}`,
          suite: s.id,
          metric: m.metric,
          from: m.from,
          to: m.to,
          delta: m.delta,
          significance: m.significance,
          trend: m.trend,
        });
      }
    }
  }

  for (const m of (diff.models || [])) {
    if (!m || typeof m !== 'object') continue;
    if (isActionableRegression(m.overall)) {
      regressions.push({
        section: 'models',
        id: `${m.id}.overall`,
        label: m.label || m.id,
        metric: 'overall',
        from: m.overall.from,
        to: m.overall.to,
        delta: m.overall.delta,
        significance: m.overall.significance,
        trend: m.overall.trend,
      });
    } else if (!m.overall && isActionableRegression(m)) {
      regressions.push({
        section: 'models',
        id: m.id || m.label || 'unknown',
        label: m.label || m.id || 'unknown',
        metric: 'overall',
        from: m.from,
        to: m.to,
        delta: m.delta,
        significance: m.significance,
        trend: m.trend,
      });
    }
    for (const [contract, cRow] of Object.entries(m.byContract || {})) {
      if (isActionableRegression(cRow)) {
        regressions.push({
          section: 'models',
          id: `${m.id}.${contract}`,
          label: `${m.label || m.id} (${contract})`,
          metric: contract,
          from: cRow.from,
          to: cRow.to,
          delta: cRow.delta,
          significance: cRow.significance,
          trend: cRow.trend,
        });
      }
    }
  }

  return regressions;
}

function hasActionableRegression(diff) {
  return collectActionableRegressions(diff).length > 0;
}

function parseArgs(argv) {
  const opts = {
    from: null,
    to: null,
    format: 'md',
    svg: null,
    out: null,
    fromModels: null,
    toModels: null,
    failOnRegression: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--from') opts.from = argv[++i];
    else if (a.startsWith('--from=')) opts.from = a.slice(7);
    else if (a === '--to') opts.to = argv[++i];
    else if (a.startsWith('--to=')) opts.to = a.slice(5);
    else if (a === '--format') opts.format = argv[++i];
    else if (a.startsWith('--format=')) opts.format = a.slice(9);
    else if (a === '--svg') opts.svg = argv[++i];
    else if (a.startsWith('--svg=')) opts.svg = a.slice(6);
    else if (a === '--out') opts.out = argv[++i];
    else if (a.startsWith('--out=')) opts.out = a.slice(6);
    else if (a === '--from-models') opts.fromModels = argv[++i];
    else if (a.startsWith('--from-models=')) opts.fromModels = a.slice(14);
    else if (a === '--to-models') opts.toModels = argv[++i];
    else if (a.startsWith('--to-models=')) opts.toModels = a.slice(12);
    else if (a === '--fail-on-regression') opts.failOnRegression = true;
  }
  return opts;
}

function main(argv = process.argv.slice(2), rootDir = ROOT) {
  const opts = parseArgs(argv);
  const fromPath = resolveLedgerRef(opts.from, { rootDir, role: 'from' });
  const toPath = resolveLedgerRef(opts.to, { rootDir, role: 'to' });
  const fromLedger = JSON.parse(fs.readFileSync(fromPath, 'utf8'));
  const toLedger = JSON.parse(fs.readFileSync(toPath, 'utf8'));

  const readOpt = (p) => (p ? JSON.parse(fs.readFileSync(path.isAbsolute(p) ? p : path.resolve(rootDir, p), 'utf8')) : null);
  const fromModels = readOpt(opts.fromModels);
  const toModels = readOpt(opts.toModels);

  const diff = diffLedgers(fromLedger, toLedger, { rootDir, fromModels, toModels });

  if (opts.svg) {
    const svgPath = path.isAbsolute(opts.svg) ? opts.svg : path.resolve(rootDir, opts.svg);
    fs.mkdirSync(path.dirname(svgPath), { recursive: true });
    fs.writeFileSync(svgPath, renderDiffSvg(diff), 'utf8');
  }

  const output = opts.format === 'json'
    ? JSON.stringify(diff, null, 2) + '\n'
    : renderDiffMarkdown(diff);

  if (opts.out) {
    const outPath = path.isAbsolute(opts.out) ? opts.out : path.resolve(rootDir, opts.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, output, 'utf8');
  } else {
    process.stdout.write(output);
  }

  if (opts.failOnRegression) {
    const regressions = collectActionableRegressions(diff);
    if (regressions.length > 0) {
      const summary = regressions
        .slice(0, 8)
        .map((r) => `${r.section}:${r.id} (${r.from}→${r.to}, ${r.significance})`)
        .join('; ');
      process.stderr.write(`✗ BM-Bench regression gate failed: ${regressions.length} actionable regression(s): ${summary}\n`);
      process.exit(1);
    }
  }
  return diff;
}

if (require.main === module) {
  main();
}

module.exports = {
  resolveLedgerRef,
  classifySignificance,
  compareScalar,
  diffLedgers,
  collectActionableRegressions,
  hasActionableRegression,
  parseArgs,
  renderDiffMarkdown,
  renderDiffSvg,
  main,
};
