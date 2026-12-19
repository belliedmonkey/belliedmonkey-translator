'use strict';
// eval/bench/report/build-realtime-big3-charts.js — Deterministic SVG Scorecards for Realtime Voice Big-3 (BEL-418/421/422)

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const FONT = '-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif';
const MONO = 'ui-monospace,SFMono-Regular,Menlo,monospace';

function renderRealtimeBig3ParetoSvg(ledger) {
  const W = 1040;
  const H = 588;
  const sysById = new Map((ledger.systems || []).map((s) => [s.id, s]));

  const rows = [
    {
      name: 'BM Cascade (On-Device)',
      sub: 'Shipped Default · 0 audio leaves device',
      shortVal: 85.0,
      shortText: '85% R2*',
      blindText: 'On-device',
      costText: '$0.01–$0.09/hr',
      barColor: '#4ADE80',
      costColor: '#4ADE80',
      verdict: 'DEFAULT',
      verdictBg: '#143322',
      verdictStroke: '#4ADE80',
      verdictFg: '#86EFAC',
    },
    {
      name: 'Google gemini-live-1 (S2S)',
      sub: 'TEXT 1007 rejected · 70% HK Cantonese',
      shortVal: sysById.get('gemini_live_1_s2s').shortMetrics.core60PassPct,
      shortText: '81.7%',
      blindText: '90.6% (4.53)',
      costText: '$3.95–$7.48/hr',
      barColor: '#60A5FA',
      costColor: '#F87171',
      verdict: 'REJECTED',
      verdictBg: '#361919',
      verdictStroke: '#F87171',
      verdictFg: '#FCA5A5',
    },
    {
      name: 'OpenAI gpt-rt-2.1-mini (S2T)',
      sub: 'Text only · 14/14 zh-TW · 95.8% cache',
      shortVal: sysById.get('openai_21mini_s2t').shortMetrics.core60PassPct,
      shortText: '63.3%',
      blindText: '65.6% (3.84)',
      costText: '$0.45–$0.80/hr',
      barColor: '#F59E0B',
      costColor: '#FBBF24',
      verdict: 'PARKED',
      verdictBg: '#332614',
      verdictStroke: '#F59E0B',
      verdictFg: '#FCD34D',
    },
    {
      name: 'Soniox stt-rt-v6 (S2T)',
      sub: 'STT 6.75% · 0% yue · zh-TW 400 reject',
      shortVal: sysById.get('soniox_s2t').shortMetrics.core60PassPct,
      shortText: '51.7%',
      blindText: '46.9% (3.31)',
      costText: '$0.12–$0.18/hr',
      barColor: '#38BDF8',
      costColor: '#6EE7B7',
      verdict: 'PARKED',
      verdictBg: '#332614',
      verdictStroke: '#F59E0B',
      verdictFg: '#FCD34D',
    },
    {
      name: 'Google gemini-4-live-tr (S2S)',
      sub: 'Dedicated S2S · Gap 40 (BEL-340 reused)',
      shortVal: sysById.get('gemini_4_translate').shortMetrics.gap40PassPct,
      shortText: '50.0%*',
      blindText: '45.8% (3.25)',
      costText: '$2.21/hr',
      barColor: '#A78BFA',
      costColor: '#FB923C',
      verdict: 'REJECTED',
      verdictBg: '#361919',
      verdictStroke: '#F87171',
      verdictFg: '#FCA5A5',
    },
    {
      name: 'OpenAI gpt-rt-2.1-mini (S2S)',
      sub: 'Audio mode · S2S 26 matched subset',
      shortVal: sysById.get('openai_21mini_s2s').shortMetrics.s2s26PassPct,
      shortText: '42.3%*',
      blindText: '33.3% (3.14)',
      costText: '$1.73–$2.13/hr',
      barColor: '#FB923C',
      costColor: '#FB923C',
      verdict: 'PARKED',
      verdictBg: '#332614',
      verdictStroke: '#F59E0B',
      verdictFg: '#FCD34D',
    },
    {
      name: 'OpenAI gpt-rt-translate (S2S)',
      sub: 'Dedicated S2S · 3 empty drops · 0% CS',
      shortVal: sysById.get('openai_translate').shortMetrics.core60PassPct,
      shortText: '30.0%',
      blindText: '28.1% (2.63)',
      costText: '$2.04/hr',
      barColor: '#F87171',
      costColor: '#FB923C',
      verdict: 'REJECTED',
      verdictBg: '#361919',
      verdictStroke: '#F87171',
      verdictFg: '#FCA5A5',
    },
  ];

  // Left panel: x=28..604 (width 576)
  // Name/sub: x=42..255 | Bar: x=264..398 (w=134) | shortText: x=406..464 | cost/badge: right-aligned x=590
  const leftRows = rows.map((r, i) => {
    const y = 132 + i * 53;
    const bw = Math.round((r.shortVal / 100) * 134);
    return `
    <g>
      <text x="42" y="${y + 13}" fill="#F4EFEA" font-size="11.5" font-weight="700" font-family="${FONT}">${esc(r.name)}</text>
      <text x="42" y="${y + 28}" fill="#978D85" font-size="9.2" font-family="${FONT}">${esc(r.sub)}</text>
      <rect x="264" y="${y + 4}" width="134" height="14" rx="4" fill="#2A2420"/>
      <rect x="264" y="${y + 4}" width="${bw}" height="14" rx="4" fill="${r.barColor}"/>
      <text x="406" y="${y + 15}" fill="#F4EFEA" font-size="10.4" font-weight="700" font-family="${MONO}">${esc(r.shortText)}</text>
      <text x="264" y="${y + 31}" fill="#B5ABA3" font-size="9.2" font-family="${MONO}">AI Blind: ${esc(r.blindText)}</text>
      <text x="590" y="${y + 15}" text-anchor="end" fill="${r.costColor}" font-size="10.4" font-weight="700" font-family="${MONO}">${esc(r.costText)}</text>
      <rect x="530" y="${y + 20}" width="60" height="15" rx="4" fill="${r.verdictBg}" stroke="${r.verdictStroke}" stroke-width="0.8"/>
      <text x="560" y="${y + 30.5}" text-anchor="middle" fill="${r.verdictFg}" font-size="8.2" font-weight="700" font-family="${FONT}">${esc(r.verdict)}</text>
    </g>`;
  }).join('');

  // Right panel: x=618..1012 (width 394)
  const cliffCards = [
    {
      title: 'gemini-live-1 (Turn-Based S2S)',
      shortPct: 81.7,
      longPct: 0.0,
      shortLbl: 'Short 60: 81.7% (90.6% blind)',
      longLbl: '10m & 15m: 0/8 (0%) · Barge-in chops tails',
      accent: '#F87171',
      detail: '6/7 blind defects = barge-in · 15m cache 67% -> $7.48/hr marg.',
    },
    {
      title: 'gpt-rt-2.1-mini (S2T · interrupt_response:false)',
      shortPct: 63.3,
      longPct: 83.3,
      shortLbl: 'Short 60: 63.3% (72% excl. yue)',
      longLbl: '10m EN: 83.3% (ZH 50%) · 95.8% cache',
      accent: '#4ADE80',
      detail: '0 barge-in · post_instructions:3000 missed 4,710 inAudio tok',
    },
    {
      title: 'Soniox stt-rt-v6 (15.3m Single WS)',
      shortPct: 62.0,
      longPct: 0.0,
      shortLbl: 'Short 50 (excl. yue): 62.0% · STT 6.75%',
      longLbl: '15.3m STT 0 drift (4.1% WER) · 2m NMT 0/3',
      accent: '#38BDF8',
      detail: 'Rock-solid $0.12/hr STT · pair w/ LLM instead of built-in NMT',
    },
    {
      title: 'Dedicated S2S (gpt-rt-tr & gemini-4-tr)',
      shortPct: 40.0,
      longPct: 58.3,
      shortLbl: 'Short: 30.0% (OAI) / 50.0% (Gem-4)',
      longLbl: '10m linear: 66.7% (OAI) / 50%* (Gem-4)',
      accent: '#FB923C',
      detail: 'True mid-sentence S2S (*4/8 corr., 2/8 raw), 36-39x cost',
    },
  ];

  const rightCards = cliffCards.map((c, i) => {
    const y = 124 + i * 95;
    const barW = 342;
    const sw = Math.round((c.shortPct / 100) * barW);
    const lw = Math.max(4, Math.round((c.longPct / 100) * barW));
    return `
    <g>
      <rect x="632" y="${y}" width="366" height="85" rx="8" fill="#171412" stroke="#2D2622" stroke-width="1"/>
      <text x="644" y="${y + 17}" fill="#F4EFEA" font-size="11" font-weight="700" font-family="${FONT}">${esc(c.title)}</text>
      <text x="644" y="${y + 33}" fill="#B8AEA6" font-size="9.2" font-family="${MONO}">${esc(c.shortLbl)}</text>
      <rect x="644" y="${y + 38}" width="${barW}" height="6" rx="3" fill="#2A2420"/>
      <rect x="644" y="${y + 38}" width="${Math.min(barW, sw)}" height="6" rx="3" fill="#94A3B8"/>
      <text x="644" y="${y + 57}" fill="${c.accent}" font-size="9.2" font-weight="700" font-family="${MONO}">${esc(c.longLbl)}</text>
      <rect x="644" y="${y + 61}" width="${barW}" height="6" rx="3" fill="#2A2420"/>
      <rect x="644" y="${y + 61}" width="${Math.min(barW, lw)}" height="6" rx="3" fill="${c.accent}"/>
      <text x="644" y="${y + 79}" fill="#8F857D" font-size="8.7" font-family="${FONT}">${esc(c.detail)}</text>
    </g>`;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="BM-Bench Realtime Voice Big-3 Short-Clip Quality vs 10m-15m Continuity Cliff and Real Hourly Cost">
  <rect width="${W}" height="${H}" rx="14" fill="#161311" stroke="#2E2723" stroke-width="1.2"/>
  <rect x="28" y="20" width="142" height="22" rx="11" fill="#2F1F16" stroke="#C67139" stroke-width="1"/>
  <text x="99" y="35" text-anchor="middle" fill="#E89B63" font-size="10.8" font-weight="700" font-family="${FONT}">BM-BENCH · REALTIME</text>
  <text x="182" y="36" fill="#F4EFEA" font-size="17.5" font-weight="700" font-family="${FONT}">Cloud Realtime Voice Big-3 vs. On-Device Cascade: Quality × Cost × Continuity</text>
  <text x="28" y="61" fill="#A89E96" font-size="10.8" font-family="${FONT}">Same 91 frozen 16kHz PCM16 clips (Core 60 + 10m/15.3m streams + silence/idle probes) · $5.92 BYOK ($0 free credit) · 36-item isolated AI blind audit (89.0% agree, κ=0.779)</text>

  <!-- Left panel -->
  <rect x="28" y="80" width="576" height="432" rx="10" fill="#1C1815" stroke="#2B2420" stroke-width="1"/>
  <text x="42" y="102" fill="#E7DDD5" font-size="12" font-weight="700" font-family="${FONT}">Short-Clip Dual-Judge Pass &amp; Real Hourly Cost (USD/hr)</text>
  <text x="590" y="102" text-anchor="end" fill="#8E847C" font-size="9.5" font-family="${FONT}">*sub-slice or shipped R2</text>
  <line x1="42" y1="112" x2="590" y2="112" stroke="#2C2521" stroke-width="1"/>
  <g>${leftRows}</g>

  <!-- Right panel -->
  <rect x="618" y="80" width="394" height="432" rx="10" fill="#1C1815" stroke="#2B2420" stroke-width="1"/>
  <text x="632" y="102" fill="#E7DDD5" font-size="12" font-weight="700" font-family="${FONT}">The Continuity Cliff: Short Clips vs. 10m–15m Streams</text>
  <line x1="632" y1="112" x2="998" y2="112" stroke="#2C2521" stroke-width="1"/>
  <g>${rightCards}</g>

  <!-- Bottom callout -->
  <rect x="28" y="524" width="984" height="32" rx="8" fill="#211C19" stroke="#302824" stroke-width="1"/>
  <text x="42" y="544" fill="#E5DCD5" font-size="11" font-family="${FONT}">Verdict: <tspan fill="#6EE7B7" font-weight="700">On-Device Cascade ($0.01–$0.09/hr)</tspan> stays default (0 audio leaves device, dual-region, 0 barge-in). Cloud S2S costs <tspan fill="#FCA5A5" font-weight="700">36–134×</tspan> more &amp; hits real-stream cliffs.</text>
  <text x="28" y="574" fill="#857B74" font-size="9.3" font-family="${FONT}">Self-measured 2026-12-18 (BEL-418/421/422) · Dual judges (gpt-4.1-mini + qwen3-235b) · semanticHumanReview=0, qualityPass=false (36-item isolated AI blind audit) · realtime-big3-v1.json</text>
</svg>
`;
}

function renderRealtimeBig3PitfallsSvg(ledger) {
  const W = 1020;
  const H = 646;
  const cards = [
    {
      badge: 'OPENAI · gpt-realtime-translate',
      badgeW: 214,
      badgeColor: '#F87171',
      title: '1. The 556 ms Silent-PCM TTFA Mirage',
      bigStat: '556 ms → 3,044 ms',
      bigSub: '5.5× slower once gated by RMS > -45 dBFS true speech onset',
      lines: [
        '• Emits all-zero silent PCM frames starting at 556ms p50',
        '• True voiced TTFA is 3,044ms p50 (p90 4,956ms)',
        '• Ranked LAST: 30.0% Core 60 · 28.1% AI blind · 3 empty drops',
      ],
    },
    {
      badge: 'GOOGLE · gemini-live-1',
      badgeW: 162,
      badgeColor: '#F87171',
      title: '2. Barge-In Chops Continuous Speech',
      bigStat: '90.6% → 0/8 (0%)',
      bigSub: '6 of 7 isolated blind-audit defects were barge-in truncation',
      lines: [
        '• Short clips: #1 (81.7% judge / 90.6% blind / 70% Cantonese)',
        '• 10m & 15m streams: next sentence cuts prior translation tail',
        '• 15m 2nd/1st output ratio fell to 0.596 (7-char fragments)',
      ],
    },
    {
      badge: 'GOOGLE · gemini-live-1',
      badgeW: 162,
      badgeColor: '#FB923C',
      title: '3. 95% Cache Myth → $7.48/hr Marginal',
      bigStat: '67.3% hit · $7.48/hr',
      bigSub: '134× BelliedMonkey on-device cascade ($0.056/hr)',
      lines: [
        '• Real 15m implicit cache hit 67.3% (10m: 61.6%), not 95%',
        '• 4× 0% cache-miss spikes ($0.066–$0.072 per single 8s turn)',
        '• Plus TEXT modality hard-rejected (WS 1007) at session setup',
      ],
    },
    {
      badge: 'GOOGLE · gemini-live-1',
      badgeW: 162,
      badgeColor: '#FBBF24',
      title: '4. 120.36 s Hard Drop (Zero GoAway)',
      bigStat: '120,356 ms · WS 1008',
      bigSub: 'goAwayFired=false · sessionResumption recovers in 1,436 ms',
      lines: [
        '• Stopping audio during 130s silence killed WS at 120.36s',
        '• No GoAway warning sent; WS ping/pong does not reset timer',
        '• Pure digital-zero frames kept alive 170s ($0 VAD-dropped)',
      ],
    },
    {
      badge: 'SONIOX + GEMINI-4 + OPENAI-TR',
      badgeW: 204,
      badgeColor: '#A78BFA',
      title: '5. Cantonese → vi/th Mis-LID & zh-TW 400',
      bigStat: '3/4 Vendors Failed yue',
      bigSub: 'Soniox 0/10 · Gemini-4-Tr 1/10 · OpenAI-Tr 1/10',
      lines: [
        '• Soniox & OpenAI mis-LID’d yue-hk-02 as vi; Gem-4 → th/vi',
        '• Soniox & gpt-rt-translate API-reject zh-TW (100% SC leak)',
        '• Only gemini-live-1 passed Cantonese (70%); 2.1-mini 100% zh-TW',
      ],
    },
    {
      badge: 'SONIOX + OPENAI 2.1-MINI',
      badgeW: 178,
      badgeColor: '#38BDF8',
      title: '6. Silence Billing & inAudio Truncation Trap',
      bigStat: '21.4 s 408 · 4,710 tok',
      bigSub: 'Two real-world billing leaks caught in 10m & 60s probes',
      lines: [
        '• Soniox: 21.4s idle -> 408; 5s keepalive bills 100% wall-clock',
        '• 2.1-mini: post_instructions:3000 missed 4,710 inAudio tokens',
        '• Lifted S2T 10m cost $0.45 -> $0.80/hr + 2 pause hallucinations',
      ],
    },
  ];

  const cardXml = cards.map((c, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = 28 + col * 492;
    const y = 82 + row * 158;
    const cw = 472;
    return `
    <g>
      <rect x="${x}" y="${y}" width="${cw}" height="146" rx="10" fill="#1C1815" stroke="#2D2622" stroke-width="1"/>
      <rect x="${x + 14}" y="${y + 12}" width="${c.badgeW}" height="18" rx="4" fill="#27211D" stroke="${c.badgeColor}" stroke-width="0.8"/>
      <text x="${x + 22}" y="${y + 24.5}" fill="${c.badgeColor}" font-size="8.8" font-weight="700" font-family="${MONO}">${esc(c.badge)}</text>
      <text x="${x + cw - 14}" y="${y + 25.5}" text-anchor="end" fill="${c.badgeColor}" font-size="12.2" font-weight="700" font-family="${MONO}">${esc(c.bigStat)}</text>
      <text x="${x + 14}" y="${y + 49}" fill="#F4EFEA" font-size="13.2" font-weight="700" font-family="${FONT}">${esc(c.title)}</text>
      <text x="${x + 14}" y="${y + 65}" fill="#A89E96" font-size="9.6" font-family="${FONT}">${esc(c.bigSub)}</text>
      <line x1="${x + 14}" y1="${y + 74}" x2="${x + cw - 14}" y2="${y + 74}" stroke="#2A231F" stroke-width="1"/>
      <text x="${x + 14}" y="${y + 92}" fill="#D6CEC7" font-size="10.2" font-family="${FONT}">${esc(c.lines[0])}</text>
      <text x="${x + 14}" y="${y + 111}" fill="#D6CEC7" font-size="10.2" font-family="${FONT}">${esc(c.lines[1])}</text>
      <text x="${x + 14}" y="${y + 130}" fill="#D6CEC7" font-size="10.2" font-family="${FONT}">${esc(c.lines[2])}</text>
    </g>`;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Six Production Pitfalls Proven Live Across Soniox, Gemini Live, and OpenAI GPT Realtime">
  <rect width="${W}" height="${H}" rx="14" fill="#161311" stroke="#2E2723" stroke-width="1.2"/>
  <rect x="28" y="20" width="154" height="22" rx="11" fill="#2F1F16" stroke="#C67139" stroke-width="1"/>
  <text x="105" y="35" text-anchor="middle" fill="#E89B63" font-size="10.8" font-weight="700" font-family="${FONT}">LIVE STRESS PROBES</text>
  <text x="194" y="36" fill="#F4EFEA" font-size="17.5" font-weight="700" font-family="${FONT}">6 Real-World Pitfalls Vendor Docs Never Tell You (Soniox · Gemini · OpenAI)</text>
  <text x="28" y="61" fill="#A89E96" font-size="11" font-family="${FONT}">Measured live on identical 16kHz PCM16 audio (2026-12-18) · Every number reproducible from public CC-BY / CC0 audio + JSON ledger</text>

  <g>${cardXml}</g>

  <rect x="28" y="566" width="964" height="36" rx="8" fill="#211C19" stroke="#302824" stroke-width="1"/>
  <text x="42" y="588" fill="#E5DCD5" font-size="10.8" font-family="${FONT}">Best cloud engineering hybrids if needed (Global BYOK only): <tspan fill="#38BDF8" font-weight="700">Soniox Pure STT ($0.12/hr) + BYOK LLM</tspan> (~$0.15/hr, VAD disconnect) or <tspan fill="#FCD34D" font-weight="700">2.1-mini S2T</tspan> (tighter truncation).</text>
  <text x="28" y="625" fill="#857B74" font-size="9.3" font-family="${FONT}">Self-measured 2026-12-18 (BEL-418/421/422, $${esc(ledger.spendLedgerUsd.grandTotalActualUsd.toFixed(2))} BYOK, $0 free credit) · semanticHumanReview=0, qualityPass=false (36-item isolated AI blind audit, 89.0% agree) · realtime-big3-v1.json</text>
</svg>
`;
}

module.exports = {
  renderRealtimeBig3ParetoSvg,
  renderRealtimeBig3PitfallsSvg,
};
