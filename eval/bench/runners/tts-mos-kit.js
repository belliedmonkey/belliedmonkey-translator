#!/usr/bin/env node
'use strict';
// eval/bench/runners/tts-mos-kit.js — Blind Human MOS & A/B Listening Kit Generator & Importer (BEL-394)
//
// Exports a zero-server, loudness-normalized (ITU-T P.800 / EBU R128 -16 LUFS) blind evaluation kit
// with >=30 blinded individual MOS clips AND >=30 blinded A/B comparison pairs into a local scratch
// directory (keeping binary audio out of git), while writing a lightweight JSON manifest to git
// (`bench/results/models/tts-mos-blind-manifest.json`).
//
// Also provides `importMosRatings()` to unblind human ratings JSON, compute per-channel MOS means,
// standard errors, defect counts, and A/B win rates, and update `model-tts-v2.json`.
// Never fabricates human MOS scores (`mosHumanReview` stays 0 until imported).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DEFAULT_MANIFEST_PATH = path.join(ROOT, 'bench', 'results', 'models', 'tts-mos-blind-manifest.json');

function sha256(str) {
  return crypto.createHash('sha256').update(String(str)).digest('hex');
}

function makePrng(seedStr) {
  let state = crypto.createHash('sha256').update(String(seedStr)).digest();
  let offset = 0;
  return () => {
    if (offset + 4 > state.length) {
      state = crypto.createHash('sha256').update(state).digest();
      offset = 0;
    }
    const v = state.readUInt32BE(offset);
    offset += 4;
    return v / 0x100000000;
  };
}

function deterministicShuffle(arr, seedStr) {
  const out = arr.slice();
  const rnd = makePrng(seedStr);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

function encodeSealedMap(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
}

function decodeSealedMap(b64) {
  return JSON.parse(Buffer.from(String(b64 || ''), 'base64').toString('utf8'));
}

function transcodeToNormalizedMp3(srcPath, dstPath) {
  fs.mkdirSync(path.dirname(dstPath), { recursive: true });
  // Compact 16kHz mono 64kbps MP3 normalized to -16 LUFS so loudness differences
  // do not bias perceptual blind MOS scoring.
  execFileSync('ffmpeg', [
    '-y', '-v', 'error',
    '-i', srcPath,
    '-ar', '16000',
    '-ac', '1',
    '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11',
    '-codec:a', 'libmp3lame',
    '-b:a', '64k',
    dstPath,
  ], { timeout: 30000 });
}

function selectStratifiedClips(allClips, targetMin = 36) {
  // Prefer a rich, balanced set of sentences across all 4 buckets and all working engines.
  const valid = allClips.filter((c) => c && c.ok && c.audioPath && fs.existsSync(c.audioPath));
  const byItem = new Map();
  for (const c of valid) {
    if (!byItem.has(c.itemId)) byItem.set(c.itemId, []);
    byItem.get(c.itemId).push(c);
  }

  // Prioritize items with >=2 working channels (enables A/B pairs) across all 4 buckets
  const bucketsOrder = [
    'short_conversational',
    'long_prose',
    'code_switching',
    'trap_anti_hallucination_numeric',
  ];
  const candidateItems = [...byItem.entries()]
    .map(([itemId, clips]) => ({
      itemId,
      bucket: clips[0].bucket,
      lang: clips[0].lang,
      roundTripSubset: !!clips[0].roundTripSubset,
      clips,
    }))
    .sort((a, b) => {
      if (a.roundTripSubset !== b.roundTripSubset) return a.roundTripSubset ? -1 : 1;
      if (b.clips.length !== a.clips.length) return b.clips.length - a.clips.length;
      return a.itemId.localeCompare(b.itemId);
    });

  // Pick 2 items per bucket (8 items × 5–6 engines ≈ 38–44 clips) so every bucket,
  // language, and engine is represented cleanly without overwhelming a human listener.
  const chosenItems = [];
  const chosenSet = new Set();
  for (let round = 0; round < 2 && chosenItems.length < 8; round++) {
    for (const bkt of bucketsOrder) {
      const next = candidateItems.find((x) => x.bucket === bkt && !chosenSet.has(x.itemId));
      if (next) {
        chosenItems.push(next);
        chosenSet.add(next.itemId);
      }
    }
  }

  const selected = [];
  const seenKey = new Set();
  const addClip = (c) => {
    const k = `${c.channelId}::${c.itemId}`;
    if (seenKey.has(k)) return;
    seenKey.add(k);
    selected.push(c);
  };

  for (const item of chosenItems) {
    for (const c of item.clips) addClip(c);
  }
  // Top up if fewer than targetMin
  for (const item of candidateItems) {
    if (selected.length >= targetMin) break;
    for (const c of item.clips) {
      addClip(c);
      if (selected.length >= targetMin) break;
    }
  }
  return selected;
}

function buildAbPairs(blindClips, sealedClipMap, seedStr, maxPairs = 36) {
  // Group blind clips by itemId and construct balanced cross-engine A/B pairs
  const byItem = new Map();
  for (const bc of blindClips) {
    if (!byItem.has(bc.itemId)) byItem.set(bc.itemId, []);
    byItem.get(bc.itemId).push(bc);
  }

  const rawPairs = [];
  const rnd = makePrng(`${seedStr}:ab-flip`);
  for (const [itemId, clips] of byItem.entries()) {
    if (clips.length < 2) continue;
    for (let i = 0; i < clips.length; i++) {
      for (let j = i + 1; j < clips.length; j++) {
        const flip = rnd() < 0.5;
        const a = flip ? clips[j] : clips[i];
        const b = flip ? clips[i] : clips[j];
        rawPairs.push({
          itemId,
          bucket: a.bucket,
          lang: a.lang,
          text: a.text,
          clipA: a.blindId,
          clipB: b.blindId,
          audioA: a.audioRelPath,
          audioB: b.audioRelPath,
          channelA: sealedClipMap[a.blindId].channelId,
          channelB: sealedClipMap[b.blindId].channelId,
        });
      }
    }
  }

  // Prioritize diverse channel-pair matchups (especially on-device vs cloud and CN vs Global)
  const shuffled = deterministicShuffle(rawPairs, `${seedStr}:ab-order`);
  const matchupCounts = new Map();
  const picked = [];
  const remaining = [];
  for (const p of shuffled) {
    const key = [p.channelA, p.channelB].sort().join('__vs__');
    const c = matchupCounts.get(key) || 0;
    if (c < 3 && picked.length < maxPairs) {
      matchupCounts.set(key, c + 1);
      picked.push(p);
    } else {
      remaining.push(p);
    }
  }
  for (const p of remaining) {
    if (picked.length >= maxPairs) break;
    picked.push(p);
  }

  const publicPairs = [];
  const sealedPairMap = {};
  picked.forEach((p, idx) => {
    const pairId = `PAIR-${String(idx + 1).padStart(2, '0')}`;
    publicPairs.push({
      pairId,
      itemId: p.itemId,
      bucket: p.bucket,
      lang: p.lang,
      text: p.text,
      clipA: p.clipA,
      clipB: p.clipB,
      audioA: p.audioA,
      audioB: p.audioB,
    });
    sealedPairMap[pairId] = {
      itemId: p.itemId,
      clipA: p.clipA,
      clipB: p.clipB,
      channelA: p.channelA,
      channelB: p.channelB,
    };
  });

  return { publicPairs, sealedPairMap };
}

function renderBlindPlayerHtml(publicManifest) {
  const embedded = JSON.stringify(publicManifest).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>BelliedMonkey BM-Model M4 — Blind Human MOS &amp; A/B Listening Kit</title>
<style>
  :root {
    --bg: #14110f; --card: #1d1815; --card2: #241e1a; --border: #332a25;
    --text: #f3ede7; --muted: #a69c94; --accent: #d97c3e; --accent2: #4ade80;
    --danger: #f87171; --warn: #fbbf24;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 24px; background: var(--bg); color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
    line-height: 1.5;
  }
  .wrap { max-width: 980px; margin: 0 auto; }
  header {
    background: var(--card); border: 1px solid var(--border); border-radius: 14px;
    padding: 20px 24px; margin-bottom: 18px;
  }
  .badge {
    display: inline-block; padding: 3px 10px; border-radius: 999px;
    background: #2f1f16; border: 1px solid var(--accent); color: #f0a875;
    font-size: 11px; font-weight: 700; letter-spacing: 0.04em;
  }
  h1 { margin: 10px 0 6px; font-size: 22px; }
  .sub { color: var(--muted); font-size: 13px; margin: 0; }
  .toolbar {
    display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between;
    margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--border);
  }
  .tabs { display: flex; gap: 8px; }
  .tab, .btn {
    border: 1px solid var(--border); background: var(--card2); color: var(--text);
    padding: 8px 14px; border-radius: 9px; font-size: 13px; font-weight: 600; cursor: pointer;
  }
  .tab.active { background: #312118; border-color: var(--accent); color: #f7c39c; }
  .btn.primary { background: var(--accent); border-color: var(--accent); color: #16110e; }
  .btn.primary:hover { filter: brightness(1.08); }
  .progress { font-size: 13px; color: var(--muted); font-family: ui-monospace, Menlo, monospace; }
  .card {
    background: var(--card); border: 1px solid var(--border); border-radius: 12px;
    padding: 16px 18px; margin-bottom: 14px;
  }
  .card.rated { border-color: #2f593f; }
  .meta { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 8px; }
  .pill {
    font-size: 11px; padding: 2px 8px; border-radius: 6px;
    background: #29221e; color: #cfc5bd; font-family: ui-monospace, Menlo, monospace;
  }
  .pill.done { background: #1d3326; color: #6ee7b7; }
  .ref {
    background: #171311; border: 1px solid #2b231f; border-radius: 8px;
    padding: 10px 12px; font-size: 15px; margin: 8px 0 12px; color: #fbf6f0;
  }
  audio { width: 100%; height: 38px; margin-bottom: 10px; }
  .grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; }
  .scale-label { font-size: 12px; color: var(--muted); margin-bottom: 6px; display: block; }
  .scale { display: flex; gap: 6px; }
  .scale button {
    flex: 1; padding: 8px 4px; border-radius: 8px; border: 1px solid var(--border);
    background: var(--card2); color: var(--text); font-weight: 600; cursor: pointer; font-size: 13px;
  }
  .scale button.sel { background: var(--accent); color: #16110e; border-color: var(--accent); }
  .flags { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 10px; font-size: 12px; color: #d4cac2; }
  .flags label { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; }
  .note {
    width: 100%; margin-top: 10px; background: #151210; color: var(--text);
    border: 1px solid var(--border); border-radius: 8px; padding: 7px 10px; font-size: 12.5px;
  }
  .ab-row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 10px; }
  .ab-box { background: #171311; border: 1px solid var(--border); border-radius: 9px; padding: 10px 12px; }
  .ab-title { font-size: 12px; font-weight: 700; color: #f0a875; margin-bottom: 6px; }
  .reviewer-bar { display: flex; gap: 10px; align-items: center; margin-top: 12px; flex-wrap: wrap; }
  .reviewer-bar input {
    background: #151210; color: var(--text); border: 1px solid var(--border);
    border-radius: 8px; padding: 6px 10px; font-size: 13px; width: 220px;
  }
  .hidden { display: none; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <span class="badge">BM-MODEL M4 · BLIND MOS &amp; A/B KIT</span>
    <h1>BelliedMonkey TTS Blind Human Evaluation Player</h1>
    <p class="sub">
      All engine identities are hidden and clips are loudness-normalized to -16 LUFS (16 kHz mono MP3).
      Rate Naturalness &amp; Intelligibility (1 = Bad, 2 = Poor, 3 = Fair, 4 = Good, 5 = Excellent), or compare A vs B pairs.
      Progress auto-saves in browser localStorage. When finished, click <strong>Export JSON</strong> and run
      <code>node eval/bench/runners/model-tts-v2.js --import-mos=mos-ratings.json</code>.
    </p>
    <div class="reviewer-bar">
      <label class="sub">Reviewer alias (optional, no email/PII):</label>
      <input id="reviewer" type="text" placeholder="e.g. reviewer-1" />
      <span class="progress" id="progressText"></span>
    </div>
    <div class="toolbar">
      <div class="tabs">
        <button class="tab active" id="tabClips">Individual MOS Clips (<span id="clipTotal">0</span>)</button>
        <button class="tab" id="tabPairs">Blind A/B Pairs (<span id="pairTotal">0</span>)</button>
      </div>
      <div style="display:flex;gap:8px;">
        <button class="btn" id="btnReset">Reset Draft</button>
        <button class="btn primary" id="btnExport">Export JSON Ratings</button>
      </div>
    </div>
  </header>

  <main id="clipsView"></main>
  <main id="pairsView" class="hidden"></main>
</div>

<script>
const MANIFEST = ${embedded};
const STORE_KEY = 'bm_m4_mos_draft_' + MANIFEST.manifestSha256.slice(0, 12);
const DEFECTS = [
  ['truncated', 'Truncated / cut off'],
  ['silence', 'Silent / dropout'],
  ['wrong_number', 'Mispronounced number/symbol'],
  ['wrong_lang', 'Wrong language / heavy accent'],
  ['hallucination', 'Chat reply / added words'],
  ['robotic_artifact', 'Glitch / click / metallic'],
];

let state = { reviewer: '', clips: {}, pairs: {} };
try {
  const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
  if (saved && typeof saved === 'object') state = Object.assign(state, saved);
} catch (_) {}

function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (_) {}
  updateProgress();
}

function updateProgress() {
  const cDone = MANIFEST.clips.filter((c) => state.clips[c.blindId] && state.clips[c.blindId].naturalness && state.clips[c.blindId].intelligibility).length;
  const pDone = MANIFEST.pairs.filter((p) => state.pairs[p.pairId] && state.pairs[p.pairId].winner).length;
  document.getElementById('progressText').textContent =
    'MOS: ' + cDone + '/' + MANIFEST.clips.length + ' · A/B: ' + pDone + '/' + MANIFEST.pairs.length;
}

function makeScale(selected, onPick) {
  const div = document.createElement('div');
  div.className = 'scale';
  const labels = ['1 Bad', '2 Poor', '3 Fair', '4 Good', '5 Exc'];
  for (let v = 1; v <= 5; v++) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = labels[v - 1];
    if (selected === v) b.classList.add('sel');
    b.onclick = () => {
      onPick(v);
      Array.from(div.children).forEach((el, idx) => el.classList.toggle('sel', idx + 1 === v));
    };
    div.appendChild(b);
  }
  return div;
}

function renderClips() {
  const host = document.getElementById('clipsView');
  host.innerHTML = '';
  for (const c of MANIFEST.clips) {
    const rec = state.clips[c.blindId] || (state.clips[c.blindId] = { naturalness: null, intelligibility: null, defects: [], replays: 0, note: '' });
    const card = document.createElement('section');
    card.className = 'card' + (rec.naturalness && rec.intelligibility ? ' rated' : '');

    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.innerHTML =
      '<span class="pill">' + c.blindId + '</span>' +
      '<span class="pill">' + c.lang + '</span>' +
      '<span class="pill">' + c.bucket + '</span>' +
      '<span class="pill" data-status>' + (rec.naturalness && rec.intelligibility ? 'RATED' : 'UNRATED') + '</span>';
    if (rec.naturalness && rec.intelligibility) meta.querySelector('[data-status]').classList.add('done');

    const ref = document.createElement('div');
    ref.className = 'ref';
    ref.textContent = c.text;

    const audio = document.createElement('audio');
    audio.controls = true;
    audio.preload = 'none';
    audio.src = c.audioRelPath;
    audio.onplay = () => { rec.replays = (rec.replays || 0) + 1; save(); };

    const grid = document.createElement('div');
    grid.className = 'grid2';

    const syncRated = () => {
      const done = !!(rec.naturalness && rec.intelligibility);
      card.classList.toggle('rated', done);
      const st = meta.querySelector('[data-status]');
      st.textContent = done ? 'RATED' : 'UNRATED';
      st.classList.toggle('done', done);
      save();
    };

    const g1 = document.createElement('div');
    const l1 = document.createElement('span'); l1.className = 'scale-label'; l1.textContent = 'Naturalness / Prosody (MOS 1–5)';
    g1.appendChild(l1);
    g1.appendChild(makeScale(rec.naturalness, (v) => { rec.naturalness = v; syncRated(); }));

    const g2 = document.createElement('div');
    const l2 = document.createElement('span'); l2.className = 'scale-label'; l2.textContent = 'Intelligibility / Verbatim Accuracy (1–5)';
    g2.appendChild(l2);
    g2.appendChild(makeScale(rec.intelligibility, (v) => { rec.intelligibility = v; syncRated(); }));

    grid.appendChild(g1); grid.appendChild(g2);

    const flags = document.createElement('div');
    flags.className = 'flags';
    for (const [code, label] of DEFECTS) {
      const lb = document.createElement('label');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = Array.isArray(rec.defects) && rec.defects.includes(code);
      cb.onchange = () => {
        const set = new Set(rec.defects || []);
        if (cb.checked) set.add(code); else set.delete(code);
        rec.defects = Array.from(set);
        save();
      };
      lb.appendChild(cb);
      lb.appendChild(document.createTextNode(label));
      flags.appendChild(lb);
    }

    const note = document.createElement('input');
    note.className = 'note';
    note.placeholder = 'Optional listening note...';
    note.value = rec.note || '';
    note.oninput = () => { rec.note = note.value; save(); };

    card.append(meta, ref, audio, grid, flags, note);
    host.appendChild(card);
  }
}

function renderPairs() {
  const host = document.getElementById('pairsView');
  host.innerHTML = '';
  for (const p of MANIFEST.pairs) {
    const rec = state.pairs[p.pairId] || (state.pairs[p.pairId] = { winner: null, note: '' });
    const card = document.createElement('section');
    card.className = 'card' + (rec.winner ? ' rated' : '');

    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.innerHTML =
      '<span class="pill">' + p.pairId + '</span>' +
      '<span class="pill">' + p.lang + '</span>' +
      '<span class="pill">' + p.bucket + '</span>' +
      '<span class="pill" data-status>' + (rec.winner ? ('PICKED: ' + rec.winner) : 'UNRATED') + '</span>';
    if (rec.winner) meta.querySelector('[data-status]').classList.add('done');

    const ref = document.createElement('div');
    ref.className = 'ref';
    ref.textContent = p.text;

    const row = document.createElement('div');
    row.className = 'ab-row';
    for (const [tag, src] of [['Sample A', p.audioA], ['Sample B', p.audioB]]) {
      const box = document.createElement('div');
      box.className = 'ab-box';
      const t = document.createElement('div'); t.className = 'ab-title'; t.textContent = tag;
      const au = document.createElement('audio'); au.controls = true; au.preload = 'none'; au.src = src;
      box.append(t, au);
      row.appendChild(box);
    }

    const pick = document.createElement('div');
    pick.className = 'scale';
    for (const [val, lbl] of [['A', 'Prefer A'], ['tie', 'Tie / Equal'], ['B', 'Prefer B']]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = lbl;
      if (rec.winner === val) b.classList.add('sel');
      b.onclick = () => {
        rec.winner = val;
        card.classList.add('rated');
        const st = meta.querySelector('[data-status]');
        st.textContent = 'PICKED: ' + val;
        st.classList.add('done');
        Array.from(pick.children).forEach((el) => el.classList.remove('sel'));
        b.classList.add('sel');
        save();
      };
      pick.appendChild(b);
    }

    const note = document.createElement('input');
    note.className = 'note';
    note.placeholder = 'Optional A/B comparison note...';
    note.value = rec.note || '';
    note.oninput = () => { rec.note = note.value; save(); };

    card.append(meta, ref, row, pick, note);
    host.appendChild(card);
  }
}

document.getElementById('clipTotal').textContent = String(MANIFEST.clips.length);
document.getElementById('pairTotal').textContent = String(MANIFEST.pairs.length);
const revIn = document.getElementById('reviewer');
revIn.value = state.reviewer || '';
revIn.oninput = () => { state.reviewer = revIn.value.trim(); save(); };

document.getElementById('tabClips').onclick = () => {
  document.getElementById('tabClips').classList.add('active');
  document.getElementById('tabPairs').classList.remove('active');
  document.getElementById('clipsView').classList.remove('hidden');
  document.getElementById('pairsView').classList.add('hidden');
};
document.getElementById('tabPairs').onclick = () => {
  document.getElementById('tabPairs').classList.add('active');
  document.getElementById('tabClips').classList.remove('active');
  document.getElementById('pairsView').classList.remove('hidden');
  document.getElementById('clipsView').classList.add('hidden');
};
document.getElementById('btnReset').onclick = () => {
  if (!confirm('Clear all saved draft ratings in this browser?')) return;
  localStorage.removeItem(STORE_KEY);
  state = { reviewer: '', clips: {}, pairs: {} };
  revIn.value = '';
  renderClips(); renderPairs(); updateProgress();
};
document.getElementById('btnExport').onclick = () => {
  const payload = {
    schema: 'belliedmonkey.bm-bench-tts-mos-ratings.v1',
    exportedAt: new Date().toISOString(),
    manifestSha256: MANIFEST.manifestSha256,
    reviewer: state.reviewer || 'anonymous-reviewer',
    clipRatings: Object.entries(state.clips)
      .filter(([, r]) => r && r.naturalness && r.intelligibility)
      .map(([blindId, r]) => ({
        blindId,
        naturalness: Number(r.naturalness),
        intelligibility: Number(r.intelligibility),
        defects: Array.isArray(r.defects) ? r.defects : [],
        replays: Number(r.replays || 0),
        note: String(r.note || '').slice(0, 300),
      })),
    pairRatings: Object.entries(state.pairs)
      .filter(([, r]) => r && r.winner)
      .map(([pairId, r]) => ({
        pairId,
        winner: r.winner,
        note: String(r.note || '').slice(0, 300),
      })),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2) + '\\n'], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'bm-m4-tts-mos-ratings.json';
  a.click();
};

renderClips();
renderPairs();
updateProgress();
</script>
</body>
</html>
`;
}

function buildBlindMosKit({
  clips,
  manifestOutPath = DEFAULT_MANIFEST_PATH,
  kitDir,
  seed = 'bm-m4-tts-v2-2026-12-16',
  targetMinClips = 36,
  targetPairs = 36,
  transcode = true,
} = {}) {
  if (!Array.isArray(clips) || clips.length === 0) {
    throw new Error('buildBlindMosKit requires non-empty clips array');
  }
  const selected = selectStratifiedClips(clips, targetMinClips);
  const shuffled = deterministicShuffle(selected, `${seed}:clips`);

  const publicClips = [];
  const sealedClipMap = {};

  if (kitDir) {
    fs.mkdirSync(path.join(kitDir, 'audio'), { recursive: true });
  }

  shuffled.forEach((c, idx) => {
    const blindId = `M4-${String(idx + 1).padStart(2, '0')}`;
    const audioFile = `${blindId}.mp3`;
    const audioRelPath = `audio/${audioFile}`;
    if (kitDir && transcode && c.audioPath && fs.existsSync(c.audioPath)) {
      transcodeToNormalizedMp3(c.audioPath, path.join(kitDir, audioRelPath));
    }
    publicClips.push({
      blindId,
      itemId: c.itemId,
      bucket: c.bucket,
      lang: c.lang,
      text: c.text,
      audioRelPath,
    });
    sealedClipMap[blindId] = {
      channelId: c.channelId,
      channelLabel: c.channelLabel || c.channelId,
      itemId: c.itemId,
      bucket: c.bucket,
      lang: c.lang,
      voice: c.voice || null,
    };
  });

  const { publicPairs, sealedPairMap } = buildAbPairs(publicClips, sealedClipMap, seed, targetPairs);

  const sealedPayload = { clips: sealedClipMap, pairs: sealedPairMap };
  const sealedMappingSha256 = sha256(JSON.stringify(sealedPayload));
  const manifestCore = {
    schema: 'belliedmonkey.bm-bench-tts-mos-manifest.v1',
    generatedOn: '2026-12-16',
    linear: 'BEL-394',
    loudnessNorm: 'EBU R128 loudnorm I=-16 LUFS, TP=-1.5 dB, 16kHz mono 64kbps MP3',
    clipCount: publicClips.length,
    pairCount: publicPairs.length,
    channelsIncludedCount: new Set(Object.values(sealedClipMap).map((x) => x.channelId)).size,
    sealedMappingSha256,
    clips: publicClips,
    pairs: publicPairs,
  };
  const manifestSha256 = sha256(JSON.stringify(manifestCore));

  // Committed git manifest includes sealed base64 map so --import-mos works reproducibly
  // without committing large binary MP3s or spoiling casual readers.
  const fullManifest = {
    ...manifestCore,
    manifestSha256,
    sealedMapBase64: encodeSealedMap(sealedPayload),
  };

  if (manifestOutPath) {
    fs.mkdirSync(path.dirname(manifestOutPath), { recursive: true });
    fs.writeFileSync(manifestOutPath, JSON.stringify(fullManifest, null, 2) + '\n', 'utf8');
  }

  let playerHtmlPath = null;
  if (kitDir) {
    playerHtmlPath = path.join(kitDir, 'mos-blind-player.html');
    const htmlPublic = { ...manifestCore, manifestSha256 }; // ZERO engine IDs in HTML!
    fs.writeFileSync(playerHtmlPath, renderBlindPlayerHtml(htmlPublic), 'utf8');
    fs.writeFileSync(
      path.join(kitDir, 'key-sealed.json'),
      JSON.stringify({ manifestSha256, sealedMappingSha256, ...sealedPayload }, null, 2) + '\n',
      'utf8'
    );
  }

  return {
    manifest: fullManifest,
    manifestOutPath,
    kitDir: kitDir || null,
    playerHtmlPath,
  };
}

function meanAndSe(nums) {
  if (!nums.length) return { mean: null, se: null, n: 0 };
  const n = nums.length;
  const mean = nums.reduce((a, b) => a + b, 0) / n;
  if (n === 1) return { mean: Math.round(mean * 1000) / 1000, se: 0, n };
  const variance = nums.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / (n - 1);
  const se = Math.sqrt(variance / n);
  return {
    mean: Math.round(mean * 1000) / 1000,
    se: Math.round(se * 1000) / 1000,
    n,
  };
}

function importMosRatings(ratingsJson, manifest, resultV2 = null) {
  if (!ratingsJson || ratingsJson.schema !== 'belliedmonkey.bm-bench-tts-mos-ratings.v1') {
    throw new Error('Invalid MOS ratings schema (expected belliedmonkey.bm-bench-tts-mos-ratings.v1)');
  }
  if (!manifest || manifest.schema !== 'belliedmonkey.bm-bench-tts-mos-manifest.v1') {
    throw new Error('Invalid MOS blind manifest schema');
  }
  if (ratingsJson.manifestSha256 && manifest.manifestSha256 && ratingsJson.manifestSha256 !== manifest.manifestSha256) {
    throw new Error(`MOS manifestSha256 mismatch: ratings=${ratingsJson.manifestSha256} vs manifest=${manifest.manifestSha256}`);
  }

  const sealed = decodeSealedMap(manifest.sealedMapBase64);
  const byChannel = {};
  const ensureCh = (chId) => {
    if (!byChannel[chId]) {
      byChannel[chId] = {
        channelId: chId,
        naturalnessScores: [],
        intelligibilityScores: [],
        defects: {},
        abWins: 0,
        abLosses: 0,
        abTies: 0,
      };
    }
    return byChannel[chId];
  };

  let validClipRatings = 0;
  for (const r of (ratingsJson.clipRatings || [])) {
    const meta = sealed.clips && sealed.clips[r.blindId];
    if (!meta) throw new Error(`Unknown blindId in ratings: ${r.blindId}`);
    const nat = Number(r.naturalness);
    const intel = Number(r.intelligibility);
    if (!Number.isFinite(nat) || nat < 1 || nat > 5 || !Number.isFinite(intel) || intel < 1 || intel > 5) {
      throw new Error(`Invalid MOS score range for ${r.blindId}: nat=${r.naturalness}, intel=${r.intelligibility}`);
    }
    const ch = ensureCh(meta.channelId);
    ch.naturalnessScores.push(nat);
    ch.intelligibilityScores.push(intel);
    for (const d of (r.defects || [])) {
      ch.defects[d] = (ch.defects[d] || 0) + 1;
    }
    validClipRatings += 1;
  }

  let validPairRatings = 0;
  for (const pr of (ratingsJson.pairRatings || [])) {
    const meta = sealed.pairs && sealed.pairs[pr.pairId];
    if (!meta) throw new Error(`Unknown pairId in ratings: ${pr.pairId}`);
    if (!['A', 'B', 'tie'].includes(pr.winner)) {
      throw new Error(`Invalid pair winner for ${pr.pairId}: ${pr.winner}`);
    }
    const chA = ensureCh(meta.channelA);
    const chB = ensureCh(meta.channelB);
    if (pr.winner === 'A') { chA.abWins += 1; chB.abLosses += 1; }
    else if (pr.winner === 'B') { chB.abWins += 1; chA.abLosses += 1; }
    else { chA.abTies += 1; chB.abTies += 1; }
    validPairRatings += 1;
  }

  const channelSummaries = Object.values(byChannel).map((c) => {
    const nat = meanAndSe(c.naturalnessScores);
    const intel = meanAndSe(c.intelligibilityScores);
    const abTotal = c.abWins + c.abLosses + c.abTies;
    return {
      channelId: c.channelId,
      ratedClips: nat.n,
      naturalnessMos: nat.mean,
      naturalnessSe: nat.se,
      intelligibilityMos: intel.mean,
      intelligibilitySe: intel.se,
      defectCounts: c.defects,
      abComparison: {
        wins: c.abWins,
        losses: c.abLosses,
        ties: c.abTies,
        total: abTotal,
        winRatePct: abTotal ? Math.round(((c.abWins + 0.5 * c.abTies) / abTotal) * 10000) / 100 : null,
      },
    };
  }).sort((a, b) => (b.naturalnessMos || 0) - (a.naturalnessMos || 0));

  const mosSummary = {
    importedAt: new Date().toISOString(),
    reviewer: String(ratingsJson.reviewer || 'anonymous-reviewer'),
    manifestSha256: manifest.manifestSha256,
    ratedClipCount: validClipRatings,
    ratedPairCount: validPairRatings,
    channels: channelSummaries,
  };

  if (resultV2) {
    resultV2.mosHumanReview = validClipRatings;
    resultV2.mosSummary = mosSummary;
    if (Array.isArray(resultV2.channels)) {
      const idx = new Map(channelSummaries.map((c) => [c.channelId, c]));
      for (const ch of resultV2.channels) {
        if (idx.has(ch.id)) ch.humanMos = idx.get(ch.id);
      }
    }
  }

  return { mosSummary, updatedResult: resultV2 };
}

module.exports = {
  DEFAULT_MANIFEST_PATH,
  deterministicShuffle,
  encodeSealedMap,
  decodeSealedMap,
  selectStratifiedClips,
  buildBlindMosKit,
  importMosRatings,
};
