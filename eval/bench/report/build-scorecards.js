'use strict';

const fs = require('fs');
const path = require('path');
const { resolveActiveLedgerPath } = require('../validate.js');
const {
  analyzeRepoLedgers,
  renderDegradationHeatmapSvg,
  renderRepoHeadroomAndHeatmapSvg,
} = require('../headroom-and-heatmap.js');

const ROOT = path.join(__dirname, '..', '..', '..');

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function summarizePerfLedger(rootDir = ROOT) {
  const ledger = require(path.join(rootDir, 'build', 'perf-ledger.config.js'));
  const hosts = new Set();
  const verdicts = { adopted: 0, rejected: 0, reachable: 0, inferred: 0, unreachable: 0 };
  const thinkingWins = [];

  for (const row of ledger) {
    hosts.add(row.host);
    if (Object.prototype.hasOwnProperty.call(verdicts, row.verdict)) {
      verdicts[row.verdict] += 1;
    }
    if (row.verdict === 'adopted' && row.baseline && typeof row.baseline.ms === 'number' && Array.isArray(row.tried)) {
      const matched = row.tried.find((t) => JSON.stringify(t.params) === JSON.stringify(row.adopted))
        || row.tried.find((t) => typeof t.ms === 'number' && t.ms > 0);
      if (matched && typeof matched.ms === 'number' && matched.ms > 0 && row.baseline.ms > matched.ms * 1.8) {
        const speedup = row.baseline.ms / matched.ms;
        thinkingWins.push({
          host: row.host,
          model: row.model,
          date: row.date,
          baselineMs: row.baseline.ms,
          tunedMs: matched.ms,
          baselineThink: row.baseline.thinkTokens,
          tunedThink: matched.thinkTokens,
          starved: row.baseline.outChars === 0 && row.baseline.finish === 'length',
          timeout: row.baseline.ms >= 100000,
          speedup,
        });
      }
    }
  }

  thinkingWins.sort((a, b) => b.baselineMs - a.baselineMs);
  return {
    totalRows: ledger.length,
    hostCount: hosts.size,
    verdicts,
    thinkingWins,
  };
}

function renderWinsSvg(ledger, perfStats, layoutFixtureCount) {
  const W = 860;
  const H = 446;
  const items = ledger.highlights;
  const rows = items.map((item, idx) => {
    const y = 104 + idx * 54;
    const barX = 286;
    const barMaxW = 360;
    const ratio = item.before > 0 ? Math.max(0.06, item.after / item.before) : 0.1;
    const afterW = Math.round(barMaxW * ratio);
    const fmt = (v, u) => (u === '%' ? `${v.toFixed(2)}%` : u === 's' ? `${v.toFixed(1)}s` : `${v.toFixed(1)}ms`);
    return `
  <g transform="translate(0,${y})">
    <text x="28" y="15" fill="#F4EFEA" font-size="13" font-weight="600">${esc(item.label)}</text>
    <text x="28" y="32" fill="#9E948C" font-size="11">${esc(item.sublabel)}</text>
    <rect x="${barX}" y="3" width="${barMaxW}" height="12" rx="4" fill="#3D2926"/>
    <rect x="${barX}" y="3" width="${barMaxW}" height="12" rx="4" fill="#E06C5A" opacity="0.82"/>
    <text x="${barX + barMaxW + 8}" y="13" fill="#E89A8E" font-size="11" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${esc(fmt(item.before, item.unit))}</text>
    <rect x="${barX}" y="20" width="${barMaxW}" height="12" rx="4" fill="#25201D"/>
    <rect x="${barX}" y="20" width="${afterW}" height="12" rx="4" fill="#4ADE80"/>
    <text x="${barX + afterW + 8}" y="30" fill="#86EFAC" font-size="11" font-weight="600" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${esc(fmt(item.after, item.unit))}</text>
    <rect x="728" y="8" width="108" height="22" rx="11" fill="#1F3327" stroke="#2F593F" stroke-width="1"/>
    <text x="782" y="23" text-anchor="middle" fill="#6EE7B7" font-size="11" font-weight="700">${esc(item.deltaBadge)}</text>
  </g>`;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="BelliedMonkey BM-Bench v${esc(ledger.appVersion)} Before vs After Engineering Wins">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#191513"/>
      <stop offset="100%" stop-color="#120F0E"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" rx="14" fill="url(#bg)" stroke="#2E2723" stroke-width="1.2"/>
  <rect x="28" y="22" width="112" height="22" rx="11" fill="#2F1F16" stroke="#C67139" stroke-width="1"/>
  <text x="84" y="37" text-anchor="middle" fill="#E89B63" font-size="11" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">BM-BENCH v${esc(ledger.appVersion)}</text>
  <text x="152" y="38" fill="#F4EFEA" font-size="17" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Measured Before-vs-After Engineering Wins</text>
  <text x="28" y="64" fill="#A89E96" font-size="12" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Self-measured on real endpoints, real WKWebView / Swift /perf, and physical iPhone (DIAG_SYMS=0). Lower bar is better.</text>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">
    <rect x="286" y="76" width="10" height="10" rx="2" fill="#E06C5A" opacity="0.85"/>
    <text x="302" y="85" fill="#C7BEB6" font-size="11">Baseline (Before)</text>
    <rect x="424" y="76" width="10" height="10" rx="2" fill="#4ADE80"/>
    <text x="440" y="85" fill="#C7BEB6" font-size="11">Optimized (After · v${esc(ledger.appVersion)})</text>
  </g>
  <line x1="28" y1="94" x2="832" y2="94" stroke="#292320" stroke-width="1"/>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">${rows}
  </g>
  <rect x="28" y="378" width="808" height="32" rx="8" fill="#211C19" stroke="#302824" stroke-width="1"/>
  <text x="42" y="398" fill="#E5DCD5" font-size="10.5" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Also measured: <tspan fill="#6EE7B7" font-weight="700">1,400x</tspan> tts-probe main-thread (85.9ms -&gt; 0.07ms)  ·  <tspan fill="#6EE7B7" font-weight="700">1,270x</tspan> Keychain peak (38.1ms -&gt; 0.03ms, main=0)  ·  <tspan fill="#E89B63" font-weight="700">${perfStats.totalRows}</tspan> live probes  ·  <tspan fill="#E89B63" font-weight="700">${layoutFixtureCount}</tspan> layout gates</text>
  <text x="28" y="430" fill="#857B74" font-size="10.5" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Provenance: self-measured · Generated from bench/results/v${esc(ledger.appVersion)}.json &amp; build/perf-ledger.config.js · No composite score · docs/benchmarks.md</text>
</svg>
`;
}

function renderThinkingTaxSvg(ledger, perfStats) {
  const shortHost = (h) => ({
    'ark.cn-beijing.volces.com': 'Ark / Volcengine',
    'dashscope.aliyuncs.com': 'DashScope',
    'api.openai.com': 'OpenAI',
    'api.moonshot.ai': 'Moonshot',
    'open.bigmodel.cn': 'BigModel',
    'openrouter.ai': 'OpenRouter',
    'api.deepseek.com': 'DeepSeek',
  }[h] || h);

  const selected = perfStats.thinkingWins
    .filter((w) => w.baselineMs >= 3000)
    .slice(0, 8);

  const W = 860;
  const H = 136 + selected.length * 42 + 44;
  const maxMs = Math.max(...selected.map((w) => w.baselineMs), 1);
  const barX = 286;
  const barMaxW = 345;

  const rows = selected.map((w, idx) => {
    const y = 104 + idx * 42;
    const baseW = Math.max(8, Math.round((w.baselineMs / maxMs) * barMaxW));
    const tunedW = Math.max(4, Math.round((w.tunedMs / maxMs) * barMaxW));
    const tag = w.timeout ? 'TIMEOUT -> OK' : w.starved ? '0-CHAR STARVED' : `${w.speedup.toFixed(1)}x faster`;
    const fmtS = (ms) => `${(ms / 1000).toFixed(1)}s`;
    const sub = `${shortHost(w.host)}${w.baselineThink ? ` · ${w.baselineThink} -> ${w.tunedThink ?? 0} think tok` : ''}`;
    return `
  <g transform="translate(0,${y})">
    <text x="28" y="13" fill="#F4EFEA" font-size="12.5" font-weight="600">${esc(w.model)}</text>
    <text x="28" y="28" fill="#9E948C" font-size="10.5">${esc(sub)}</text>
    <rect x="${barX}" y="2" width="${baseW}" height="10" rx="3" fill="#E06C5A" opacity="0.85"/>
    <text x="${barX + baseW + 7}" y="11" fill="#E89A8E" font-size="10.5" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${esc(fmtS(w.baselineMs))}</text>
    <rect x="${barX}" y="16" width="${tunedW}" height="10" rx="3" fill="#C67139"/>
    <text x="${barX + tunedW + 7}" y="25" fill="#F2B88C" font-size="10.5" font-weight="600" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${esc(fmtS(w.tunedMs))}</text>
    <rect x="708" y="5" width="128" height="20" rx="10" fill="${w.starved || w.timeout ? '#3A1F1E' : '#26201C'}" stroke="${w.starved || w.timeout ? '#B94A48' : '#4C3B31'}" stroke-width="1"/>
    <text x="772" y="19" text-anchor="middle" fill="${w.starved || w.timeout ? '#FCA5A5' : '#F2B88C'}" font-size="10" font-weight="700">${esc(tag)}</text>
  </g>`;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Thinking-Token Tax Across Live LLM Endpoints">
  <rect width="${W}" height="${H}" rx="14" fill="#161311" stroke="#2E2723" stroke-width="1.2"/>
  <rect x="28" y="20" width="96" height="22" rx="11" fill="#2F1F16" stroke="#C67139" stroke-width="1"/>
  <text x="76" y="35" text-anchor="middle" fill="#E89B63" font-size="11" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">BM-MODEL M1</text>
  <text x="136" y="36" fill="#F4EFEA" font-size="17" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Hidden Thinking-Token Tax Across Live Translation APIs</text>
  <text x="28" y="61" fill="#A89E96" font-size="12" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Same 870-char paragraph across ${perfStats.totalRows} live probes (${perfStats.hostCount} API hosts). Untuned defaults starve output budget or stall for 20-120s.</text>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">
    <rect x="286" y="74" width="10" height="10" rx="2" fill="#E06C5A" opacity="0.85"/>
    <text x="302" y="83" fill="#C7BEB6" font-size="11">Default API Call (Untuned)</text>
    <rect x="466" y="74" width="10" height="10" rx="2" fill="#C67139"/>
    <text x="482" y="83" fill="#C7BEB6" font-size="11">With BelliedMonkey Measured Params</text>
  </g>
  <line x1="28" y1="93" x2="832" y2="93" stroke="#292320" stroke-width="1"/>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">${rows}
  </g>
  <text x="28" y="${H - 18}" fill="#857B74" font-size="10.5" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Source: build/perf-ledger.config.js (${perfStats.verdicts.adopted} adopted · ${perfStats.verdicts.rejected} rejected · ${perfStats.verdicts.reachable} reachable) · Full ledger: docs/model-recommendations.md</text>
</svg>
`;
}

function renderRejectedVsCascadeSvg(ledger) {
  const rowsData = ledger.headToHeadRejections || [];
  const W = 860;
  const H = 134 + rowsData.length * 54 + 44;
  const barX = 248;
  const barMaxW = 240;

  const rows = rowsData.map((r, idx) => {
    const y = 104 + idx * 54;
    const oursW = Math.max(10, Math.round((r.oursValue / r.maxScale) * barMaxW));
    const candW = Math.max(10, Math.round((r.candidateValue / r.maxScale) * barMaxW));
    const diff = (r.oursValue - r.candidateValue).toFixed(1);
    const oursText = `${r.oursValue} · ${r.oursLabel}`;
    const candText = `${r.candidateValue} · ${r.candidateLabel}`;
    return `
  <g transform="translate(0,${y})">
    <text x="28" y="14" fill="#F4EFEA" font-size="12.5" font-weight="600">${esc(r.label)}</text>
    <text x="28" y="31" fill="#9E948C" font-size="10.5">${esc(r.note)}</text>
    <rect x="${barX}" y="2" width="${oursW}" height="12" rx="3" fill="#4ADE80"/>
    <text x="${barX + oursW + 8}" y="12" fill="#86EFAC" font-size="11" font-weight="600" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${esc(oursText)}</text>
    <rect x="${barX}" y="19" width="${candW}" height="12" rx="3" fill="#78716C"/>
    <text x="${barX + candW + 8}" y="29" fill="#D6D3D1" font-size="11" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${esc(candText)}</text>
    <rect x="752" y="8" width="84" height="22" rx="11" fill="#1F3327" stroke="#2F593F" stroke-width="1"/>
    <text x="794" y="23" text-anchor="middle" fill="#6EE7B7" font-size="11" font-weight="700">+${esc(diff)}</text>
  </g>`;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Why BelliedMonkey Rejected Flagship Models on Head-to-Head Evaluations">
  <rect width="${W}" height="${H}" rx="14" fill="#161311" stroke="#2E2723" stroke-width="1.2"/>
  <rect x="28" y="20" width="116" height="22" rx="11" fill="#3A1F1E" stroke="#B94A48" stroke-width="1"/>
  <text x="86" y="35" text-anchor="middle" fill="#FCA5A5" font-size="11" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">REJECTED MODELS</text>
  <text x="156" y="36" fill="#F4EFEA" font-size="17" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Why We Rejected Flagship S2S &amp; On-Device Models (Head-to-Head)</text>
  <text x="28" y="61" fill="#A89E96" font-size="12" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Higher is better. Every rejection stays permanently archived in models/ with methodology, cost, and limitations.</text>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">
    <rect x="248" y="74" width="10" height="10" rx="2" fill="#4ADE80"/>
    <text x="264" y="83" fill="#C7BEB6" font-size="11">Shipped / Research Cascade Baseline</text>
    <rect x="466" y="74" width="10" height="10" rx="2" fill="#78716C"/>
    <text x="482" y="83" fill="#C7BEB6" font-size="11">Evaluated Candidate (Rejected)</text>
  </g>
  <line x1="28" y1="93" x2="832" y2="93" stroke="#292320" stroke-width="1"/>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">${rows}
  </g>
  <text x="28" y="${H - 18}" fill="#857B74" font-size="10.5" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Self-measured research studies (qualityPass=false; human blind review n=16 on BEL-256) · Records in models/README.md &amp; docs/evaluations.md</text>
</svg>
`;
}

function renderMtParetoSvg(mtLedger) {
  const W = 920;
  const models = (mtLedger && Array.isArray(mtLedger.models)) ? mtLedger.models : [];
  if (!models.length) return null;
  const rowStep = 30;
  const matrixBottomY = 144 + models.length * rowStep;
  const panelH = Math.max(356, matrixBottomY - 80 + 30);
  const H = 80 + panelH + 78;

  // Plot geometry (left panel: P_PAGE Quality vs P_PAGE P50 Latency)
  const px0 = 76;
  const px1 = 438;
  const py0 = 126;
  const py1 = 80 + panelH - 50;
  const minMs = 600;
  const maxMs = 4000;
  const minPct = 84;
  const maxPct = 100;

  const xOf = (ms) => px0 + ((Math.max(minMs, Math.min(maxMs, ms)) - minMs) / (maxMs - minMs)) * (px1 - px0);
  const yOf = (pct) => py1 - ((Math.max(minPct, Math.min(maxPct, pct)) - minPct) / (maxPct - minPct)) * (py1 - py0);

  const shortName = (id) => ({
    'deepseek-v4-flash': 'deepseek-v4-flash',
    'openrouter-gpt-5-mini': 'gpt-5-mini (OR)',
    'dashscope-qwen3.8-flash': 'qwen3.8-flash',
    'dashscope-qwen3.8-max': 'qwen3.8-max',
    'qwencloud-qwen3.7-plus': 'qwen3.7-plus',
    'openrouter-gemini-3.7-flash': 'gemini-3.7-flash',
    'openrouter-gemini-helium': 'gemini-helium',
    'dashscope-qwen-plus': 'qwen-plus',
    'openrouter-gemini-3.1-flash-lite': 'gemini-3.1-lite',
  }[id] || id);

  const costColor = (usd10k) => {
    if (usd10k <= 0.005) return '#4ADE80';
    if (usd10k <= 0.02) return '#F59E0B';
    return '#F87171';
  };

  // Non-overlapping label placements tuned to exact measured coordinates
  const labelOffsets = {
    'deepseek-v4-flash': { dx: 11, dy: 4, anchor: 'start' },
    'dashscope-qwen3.8-flash': { dx: -11, dy: 4, anchor: 'end' },
    'openrouter-gemini-3.1-flash-lite': { dx: 11, dy: 4, anchor: 'start' },
    'openrouter-gemini-helium': { dx: -11, dy: 4, anchor: 'end' },
    'openrouter-gemini-3.7-flash': { dx: 0, dy: 20, anchor: 'middle' },
    'dashscope-qwen3.8-max': { dx: 0, dy: -12, anchor: 'middle' },
    'qwencloud-qwen3.7-plus': { dx: 10, dy: 4, anchor: 'start' },
    'dashscope-qwen-plus': { dx: 0, dy: 20, anchor: 'middle' },
    'openrouter-gpt-5-mini': { dx: -11, dy: -10, anchor: 'end' },
  };

  // Grid lines
  const yTicks = [84, 88, 92, 96, 100];
  const xTicks = [1000, 2000, 3000, 4000];
  const grid = [
    ...yTicks.map((t) => {
      const y = Math.round(yOf(t));
      return `<line x1="${px0}" y1="${y}" x2="${px1}" y2="${y}" stroke="#26211E" stroke-width="1"/>
    <text x="${px0 - 8}" y="${y + 4}" text-anchor="end" fill="#8E847C" font-size="10" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${t}%</text>`;
    }),
    ...xTicks.map((t) => {
      const x = Math.round(xOf(t));
      return `<line x1="${x}" y1="${py0}" x2="${x}" y2="${py1}" stroke="#26211E" stroke-width="1"/>
    <text x="${x}" y="${py1 + 16}" text-anchor="middle" fill="#8E847C" font-size="10" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${(t / 1000).toFixed(0)}s</text>`;
    }),
  ].join('\n    ');

  const points = models.map((m) => {
    const pct = (m.byContract.P_PAGE.score || 0) * 100;
    const ms = m.latencyMs.pageP50 || m.latencyMs.allP50 || 2000;
    const cx = Math.round(xOf(ms));
    const cy = Math.round(yOf(pct));
    const col = costColor(m.cost.usdPer10kChars || 0);
    const off = labelOffsets[m.id] || { dx: 10, dy: 4, anchor: 'start' };
    const r = m.id === 'deepseek-v4-flash' || m.id === 'openrouter-gemini-3.7-flash' ? 7 : 6;
    const stroke = m.id === 'deepseek-v4-flash' ? '#ECFDF5' : '#161311';
    return `
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="${col}" stroke="${stroke}" stroke-width="1.6"/>
    <text x="${cx + off.dx}" y="${cy + off.dy}" text-anchor="${off.anchor}" fill="#EFE8E2" font-size="10.5" font-weight="${m.id === 'deepseek-v4-flash' || m.id === 'openrouter-gemini-3.7-flash' ? '700' : '500'}">${esc(shortName(m.id))}</text>`;
  }).join('');

  // Right panel: 3-contract pass-rate matrix sorted by overall score desc
  const ranked = models.slice().sort((a, b) => (b.overall.score || 0) - (a.overall.score || 0));
  const pillStyle = (pct) => {
    if (pct >= 90) return { bg: '#1D3326', border: '#2E5C41', text: '#6EE7B7' };
    if (pct >= 70) return { bg: '#332818', border: '#6B4E23', text: '#FCD34D' };
    if (pct >= 40) return { bg: '#31211B', border: '#6E3B2B', text: '#FDBA74' };
    return { bg: '#3B1C1C', border: '#8F3131', text: '#FCA5A5' };
  };
  const cell = (x, y, pct) => {
    const st = pillStyle(pct);
    return `<rect x="${x}" y="${y}" width="54" height="20" rx="5" fill="${st.bg}" stroke="${st.border}" stroke-width="0.9"/>
    <text x="${x + 27}" y="${y + 14}" text-anchor="middle" fill="${st.text}" font-size="10.5" font-weight="600" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${pct.toFixed(1)}%</text>`;
  };

  const matrixRows = ranked.map((m, idx) => {
    const y = 144 + idx * rowStep;
    const pPage = (m.byContract.P_PAGE.score || 0) * 100;
    const pCorr = (m.byContract.P_CORRECT.score || 0) * 100;
    const pSeg = (m.byContract.P_SEG_PROMPT.score || 0) * 100;
    const costStr = `$${(m.cost.usdPer10kChars || 0).toFixed(4)}`;
    return `
    <g>
      <text x="484" y="${y + 14}" fill="#F4EFEA" font-size="11" font-weight="${idx < 2 ? '700' : '500'}">${esc(shortName(m.id))}</text>
      ${cell(614, y, pPage)}
      ${cell(676, y, pCorr)}
      ${cell(738, y, pSeg)}
      <text x="884" y="${y + 14}" text-anchor="end" fill="${costColor(m.cost.usdPer10kChars || 0)}" font-size="10.5" font-weight="600" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${esc(costStr)}</text>
    </g>`;
  }).join('');

  const totalCalls = models.reduce((s, m) => s + Number(m.callsTotal || 0), 0);
  const legendY = 80 + panelH - 12;
  const noteY = 80 + panelH - 10;
  const calloutY = 80 + panelH + 12;
  const footerY = H - 15;
  const reviewNote = mtLedger.semanticHumanReview > 0
    ? `semanticHumanReview=${mtLedger.semanticHumanReview} (${mtLedger.humanReviewProvenance || 'confirmed'}${mtLedger.humanCalibration ? `, ${mtLedger.humanCalibration.dualAgreeRatePct}% agree` : ''})`
    : 'semanticHumanReview=0 (40-item blind sheet queued)';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="BelliedMonkey BM-Model M2 Multi-Model Translation Quality vs Latency vs Cost Pareto">
  <rect width="${W}" height="${H}" rx="14" fill="#161311" stroke="#2E2723" stroke-width="1.2"/>
  <rect x="28" y="20" width="102" height="22" rx="11" fill="#2F1F16" stroke="#C67139" stroke-width="1"/>
  <text x="79" y="35" text-anchor="middle" fill="#E89B63" font-size="11" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">BM-MODEL M2</text>
  <text x="142" y="36" fill="#F4EFEA" font-size="17" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">App-Contract Translation Pareto: Quality × Latency × Cost (${models.length} Live Models)</text>
  <text x="28" y="61" fill="#A89E96" font-size="11.5" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">36 frozen Track-P items × N=3 repeats (${totalCalls.toLocaleString()} calls, dual blind judges, $${esc(mtLedger.costLedgerUsd.totalUsd.toFixed(2))} BYOK, $0 free credit). Top-left is better.</text>

  <!-- Left panel: Scatter -->
  <rect x="28" y="80" width="430" height="${panelH}" rx="10" fill="#1C1815" stroke="#2B2420" stroke-width="1"/>
  <text x="42" y="102" fill="#E7DDD5" font-size="11.8" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">P_PAGE Quality vs. P50 Latency</text>
  <text x="444" y="102" text-anchor="end" fill="#8E847C" font-size="10" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">faster &lt;- X | Y -&gt; higher pass</text>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">
    ${grid}
    <rect x="${px0}" y="${py0}" width="${px1 - px0}" height="${py1 - py0}" fill="none" stroke="#3A312C" stroke-width="1"/>
    ${points}
  </g>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif" font-size="10">
    <circle cx="48" cy="${legendY}" r="4.5" fill="#4ADE80"/><text x="58" y="${legendY + 3}" fill="#BDB3AB">&lt; $0.005/10k</text>
    <circle cx="152" cy="${legendY}" r="4.5" fill="#F59E0B"/><text x="162" y="${legendY + 3}" fill="#BDB3AB">$0.005-$0.02/10k</text>
    <circle cx="278" cy="${legendY}" r="4.5" fill="#F87171"/><text x="288" y="${legendY + 3}" fill="#BDB3AB">&gt; $0.02/10k chars</text>
  </g>

  <!-- Right panel: 3-contract pass-rate matrix -->
  <rect x="470" y="80" width="422" height="${panelH}" rx="10" fill="#1C1815" stroke="#2B2420" stroke-width="1"/>
  <text x="484" y="102" fill="#E7DDD5" font-size="12" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">All 3 App Contracts (Sorted by Overall Pass Rate)</text>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif" font-size="10" fill="#9E948C">
    <text x="484" y="128">Model</text>
    <text x="641" y="128" text-anchor="middle">P_PAGE</text>
    <text x="703" y="128" text-anchor="middle">P_CORR</text>
    <text x="765" y="128" text-anchor="middle">P_SEG</text>
    <text x="884" y="128" text-anchor="end">$/10k ch</text>
  </g>
  <line x1="484" y1="135" x2="884" y2="135" stroke="#2C2521" stroke-width="1"/>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">${matrixRows}
  </g>
  <text x="484" y="${noteY}" fill="#9E948C" font-size="9.2" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">SE ±1.1–1.9pp · helium @ minimal (0 think) · gpt-5-mini P_CORR starved</text>

  <!-- Bottom callout -->
  <rect x="28" y="${calloutY}" width="864" height="32" rx="8" fill="#211C19" stroke="#302824" stroke-width="1"/>
  <text x="42" y="${calloutY + 20}" fill="#E5DCD5" font-size="11" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">No single winner: <tspan fill="#6EE7B7" font-weight="700">deepseek-v4-flash</tspan> leads P_PAGE (98.1%, 979ms, $0.0045) &amp; P_SEG (100%); <tspan fill="#F2B88C" font-weight="700">gemini-3.7-flash</tspan> leads overall (89.8%) &amp; P_CORR (80.6%).</text>
  <text x="28" y="${footerY}" fill="#857B74" font-size="9.4" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Self-measured ${esc(mtLedger.generatedOn)} · Dual blind judges (gpt-4.1-mini + qwen3-235b) + entity-check.js · ${esc(reviewNote)} · model-mt-v1.json</text>
</svg>
`;
}

function buildCharts(rootDir = ROOT, { write = true } = {}) {
  const ledgerPath = resolveActiveLedgerPath(rootDir);
  const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const perfStats = summarizePerfLedger(rootDir);
  const layoutFixtureCount = fs.readdirSync(path.join(rootDir, 'test', 'layout', 'fixtures'))
    .filter((f) => f.endsWith('.html')).length;

  const charts = {
    'bm-bench-wins.svg': renderWinsSvg(ledger, perfStats, layoutFixtureCount),
    'bm-bench-thinking-tax.svg': renderThinkingTaxSvg(ledger, perfStats),
    'bm-bench-rejected-vs-cascade.svg': renderRejectedVsCascadeSvg(ledger),
  };

  const mtPath = path.join(rootDir, 'bench', 'results', 'models', 'model-mt-v1.json');
  if (fs.existsSync(mtPath)) {
    const mtLedger = JSON.parse(fs.readFileSync(mtPath, 'utf8'));
    const mtSvg = renderMtParetoSvg(mtLedger);
    if (mtSvg) charts['bm-bench-mt-pareto.svg'] = mtSvg;
  }

  const compWebPath = path.join(rootDir, 'bench', 'results', 'competitive', 'web-v1.json');
  if (fs.existsSync(compWebPath)) {
    const compWebLedger = JSON.parse(fs.readFileSync(compWebPath, 'utf8'));
    const { renderCompWebSvg } = require('../runners/comp-web.js');
    const compSvg = renderCompWebSvg(compWebLedger);
    if (compSvg) charts['bm-comp-c1-web.svg'] = compSvg;
  }

  const big3Path = path.join(rootDir, 'bench', 'results', 'models', 'realtime-big3-v1.json');
  if (fs.existsSync(big3Path)) {
    const big3Ledger = JSON.parse(fs.readFileSync(big3Path, 'utf8'));
    const { renderRealtimeBig3ParetoSvg, renderRealtimeBig3PitfallsSvg } = require('./build-realtime-big3-charts.js');
    charts['bm-realtime-big3-pareto.svg'] = renderRealtimeBig3ParetoSvg(big3Ledger);
    charts['bm-realtime-big3-pitfalls.svg'] = renderRealtimeBig3PitfallsSvg(big3Ledger);
  }

  const headroomAnalysis = analyzeRepoLedgers(rootDir);
  const heatmapSvg = renderRepoHeadroomAndHeatmapSvg(headroomAnalysis);
  if (heatmapSvg) {
    charts['bm-bench-degradation-heatmap.svg'] = heatmapSvg;
  }

  if (write) {
    const outDir = path.join(rootDir, 'bench', 'results', 'charts');
    fs.mkdirSync(outDir, { recursive: true });
    for (const [name, svg] of Object.entries(charts)) {
      fs.writeFileSync(path.join(outDir, name), svg, 'utf8');
    }
  }
  return { ledger, perfStats, layoutFixtureCount, charts };
}

module.exports = {
  summarizePerfLedger,
  buildCharts,
  renderDegradationHeatmapSvg,
  renderRepoHeadroomAndHeatmapSvg,
};
