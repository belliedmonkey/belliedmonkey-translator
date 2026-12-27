'use strict';
// eval/bench/lib/meeteval-speaker-metrics.js — BEL-574 / BEL-239 流式多说话人评测指标（MeetEval cpWER/cpCER + D0→Dfin 说话人标签抖动率）
//
// 纯离线、零外部依赖（Node 20 原生实现），对齐 arXiv:2609.02812 Appendix B：
//   1. `computeCpError`（Concatenated Minimum-Permutation WER / CER）：
//      - 按说话人拼接参考与假设转写（保时间序），补齐不等说话人数的空槽，
//        以精确 O(k^3) 匈牙利算法求全局最优说话人置换与最小编辑距离（S / I / D 分解）。
//      - 支持 `mode: 'word' | 'char' | 'auto'`，全链路语种感知 Unicode NFC + Locale 折叠。
//   2. `computeSpeakerLabelChurn`（D0 → Dfin 流式说话人标签改判率）：
//      - 统计流式多说话人会议转写中，每个词从首次发射（D0）到定稿（Dfin）发生说话人标签翻转的比例
//        (`d0ToDfinFlipRatePct`)、全过程曾改判比例 (`anyRevisionChurnRatePct`) 与来回震荡次数 (`oscillationWords`)。

const { normalizeLocaleText, tokenizeScriptUnits } = require('./asr-adversarial-audit.js');

function round2(v) {
  return Math.round(v * 100) / 100;
}

function round4(v) {
  return Math.round(v * 10000) / 10000;
}

function tokenizeForCp(text, opts) {
  const mode = (opts && opts.mode) || 'auto';
  const locale = opts && opts.lang;
  if (mode === 'char') {
    const norm = normalizeLocaleText(text, locale);
    const out = [];
    for (const ch of norm) {
      if (/\p{L}|\p{N}/u.test(ch)) out.push(ch);
    }
    return out;
  }
  if (mode === 'word') {
    const norm = normalizeLocaleText(text, locale);
    if (!norm) return [];
    const out = [];
    const re = /[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu;
    let m;
    while ((m = re.exec(norm)) !== null) out.push(m[0]);
    return out;
  }
  return tokenizeScriptUnits(text, locale);
}

// Levenshtein alignment with exact substitution / insertion / deletion breakdown.
function editDistanceDetailed(ref, hyp) {
  const m = ref.length;
  const n = hyp.length;
  if (m === 0) return { distance: n, substitutions: 0, insertions: n, deletions: 0 };
  if (n === 0) return { distance: m, substitutions: 0, insertions: 0, deletions: m };

  // dpCost[i][j] = min edit distance, op[i][j]: 0=match, 1=sub, 2=del, 3=ins
  const width = n + 1;
  const dp = new Int32Array((m + 1) * width);
  const op = new Uint8Array((m + 1) * width);

  for (let i = 1; i <= m; i++) {
    dp[i * width] = i;
    op[i * width] = 2;
  }
  for (let j = 1; j <= n; j++) {
    dp[j] = j;
    op[j] = 3;
  }

  for (let i = 1; i <= m; i++) {
    const row = i * width;
    const prevRow = (i - 1) * width;
    for (let j = 1; j <= n; j++) {
      if (ref[i - 1] === hyp[j - 1]) {
        dp[row + j] = dp[prevRow + j - 1];
        op[row + j] = 0;
      } else {
        const sub = dp[prevRow + j - 1] + 1;
        const del = dp[prevRow + j] + 1;
        const ins = dp[row + j - 1] + 1;
        if (sub <= del && sub <= ins) {
          dp[row + j] = sub;
          op[row + j] = 1;
        } else if (del <= ins) {
          dp[row + j] = del;
          op[row + j] = 2;
        } else {
          dp[row + j] = ins;
          op[row + j] = 3;
        }
      }
    }
  }

  let i = m;
  let j = n;
  let substitutions = 0;
  let insertions = 0;
  let deletions = 0;
  while (i > 0 || j > 0) {
    const code = op[i * width + j];
    if (code === 0) {
      i -= 1;
      j -= 1;
    } else if (code === 1) {
      substitutions += 1;
      i -= 1;
      j -= 1;
    } else if (code === 2) {
      deletions += 1;
      i -= 1;
    } else {
      insertions += 1;
      j -= 1;
    }
  }

  return {
    distance: dp[m * width + n],
    substitutions,
    insertions,
    deletions,
  };
}

// Exact O(n^3) Hungarian algorithm for square non-negative cost matrices.
function solveMinCostAssignment(costMatrix) {
  const n = Array.isArray(costMatrix) ? costMatrix.length : 0;
  if (n === 0) return { assignment: [], totalCost: 0 };

  const u = new Float64Array(n + 1);
  const v = new Float64Array(n + 1);
  const p = new Int32Array(n + 1);
  const way = new Int32Array(n + 1);

  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Float64Array(n + 1);
    minv.fill(Infinity);
    const used = new Uint8Array(n + 1);
    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (!used[j]) {
          const cur = costMatrix[i0 - 1][j - 1] - u[i0] - v[j];
          if (cur < minv[j]) {
            minv[j] = cur;
            way[j] = j0;
          }
          if (minv[j] < delta) {
            delta = minv[j];
            j1 = j;
          }
        }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else {
          minv[j] -= delta;
        }
      }
      j0 = j1;
    } while (p[j0] !== 0);

    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0 !== 0);
  }

  const assignment = new Array(n).fill(-1);
  for (let j = 1; j <= n; j++) {
    if (p[j] > 0) assignment[p[j] - 1] = j - 1;
  }
  let totalCost = 0;
  for (let i = 0; i < n; i++) {
    totalCost += costMatrix[i][assignment[i]];
  }
  return { assignment, totalCost };
}

function groupSpeakerTokens(segments, opts) {
  const list = Array.isArray(segments) ? segments : [];
  const indexed = list.map((seg, idx) => ({
    idx,
    start: typeof seg.startSec === 'number' && Number.isFinite(seg.startSec)
      ? seg.startSec
      : (typeof seg.startMs === 'number' && Number.isFinite(seg.startMs) ? seg.startMs / 1000 : null),
    speaker: String(seg && seg.speaker != null && seg.speaker !== '' ? seg.speaker : 'spk_0'),
    text: String(seg && seg.text != null ? seg.text : ''),
    lang: (seg && seg.lang) || (opts && opts.lang),
  }));
  const allTimed = indexed.length > 0 && indexed.every((x) => x.start !== null);
  if (allTimed) {
    indexed.sort((a, b) => (a.start - b.start) || (a.idx - b.idx));
  }

  const map = new Map();
  for (const item of indexed) {
    if (!map.has(item.speaker)) map.set(item.speaker, []);
    const toks = tokenizeForCp(item.text, { mode: opts && opts.mode, lang: item.lang });
    const arr = map.get(item.speaker);
    for (const t of toks) arr.push(t);
  }
  return [...map.entries()].map(([speaker, tokens]) => ({ speaker, tokens }));
}

// MeetEval-compatible Concatenated Minimum-Permutation WER / CER (cpWER / cpCER)
function computeCpError(refSegments, hypSegments, opts) {
  const cfg = opts || {};
  const mode = cfg.mode || 'auto';
  const metric = mode === 'char' ? 'cpCER' : 'cpWER';

  const refs = groupSpeakerTokens(refSegments, cfg);
  const hyps = groupSpeakerTokens(hypSegments, cfg);

  const nRef = refs.length;
  const nHyp = hyps.length;
  const k = Math.max(nRef, nHyp);

  if (k === 0) {
    return {
      metric,
      errorRate: 0,
      errorRatePct: 0,
      edits: 0,
      substitutions: 0,
      insertions: 0,
      deletions: 0,
      refLength: 0,
      hypLength: 0,
      refSpeakerCount: 0,
      hypSpeakerCount: 0,
      missedSpeakers: 0,
      extraSpeakers: 0,
      speakerMapping: {},
      perSpeaker: [],
    };
  }

  const details = Array.from({ length: k }, () => new Array(k));
  const costMatrix = Array.from({ length: k }, () => new Array(k).fill(0));

  for (let i = 0; i < k; i++) {
    const rToks = i < nRef ? refs[i].tokens : [];
    for (let j = 0; j < k; j++) {
      const hToks = j < nHyp ? hyps[j].tokens : [];
      const d = editDistanceDetailed(rToks, hToks);
      details[i][j] = d;
      costMatrix[i][j] = d.distance;
    }
  }

  const { assignment } = solveMinCostAssignment(costMatrix);

  let edits = 0;
  let substitutions = 0;
  let insertions = 0;
  let deletions = 0;
  let refLength = 0;
  let hypLength = 0;
  const speakerMapping = {};
  const perSpeaker = [];

  for (let i = 0; i < k; i++) {
    const j = assignment[i];
    const rObj = i < nRef ? refs[i] : null;
    const hObj = j < nHyp ? hyps[j] : null;
    const d = details[i][j];
    const rLen = rObj ? rObj.tokens.length : 0;
    const hLen = hObj ? hObj.tokens.length : 0;
    edits += d.distance;
    substitutions += d.substitutions;
    insertions += d.insertions;
    deletions += d.deletions;
    refLength += rLen;
    hypLength += hLen;

    if (rObj) {
      speakerMapping[rObj.speaker] = hObj ? hObj.speaker : null;
    }
    perSpeaker.push({
      refSpeaker: rObj ? rObj.speaker : null,
      hypSpeaker: hObj ? hObj.speaker : null,
      refLength: rLen,
      hypLength: hLen,
      edits: d.distance,
      substitutions: d.substitutions,
      insertions: d.insertions,
      deletions: d.deletions,
      errorRatePct: rLen > 0 ? round2((d.distance / rLen) * 100) : (d.distance > 0 ? 100 : 0),
    });
  }

  const errorRate = refLength > 0 ? round4(edits / refLength) : (edits > 0 ? 1 : 0);
  const errorRatePct = round2(errorRate * 100);

  return {
    metric,
    errorRate,
    errorRatePct,
    edits,
    substitutions,
    insertions,
    deletions,
    refLength,
    hypLength,
    refSpeakerCount: nRef,
    hypSpeakerCount: nHyp,
    missedSpeakers: Math.max(0, nRef - nHyp),
    extraSpeakers: Math.max(0, nHyp - nRef),
    speakerMapping,
    perSpeaker,
  };
}

// Streaming Speaker-Label Churn (D0 -> Dfin, arXiv:2609.02812 App. B)
// snapshots: Array<Array<{ wordId, speaker, text? }> | { words: Array<{ wordId, speaker, text? }> }>
function computeSpeakerLabelChurn(snapshots, opts) {
  const cfg = opts || {};
  const maxD0ToDfinFlipPct = typeof cfg.maxD0ToDfinFlipPct === 'number' ? cfg.maxD0ToDfinFlipPct : 10.0;
  const maxAnyChurnPct = typeof cfg.maxAnyChurnPct === 'number' ? cfg.maxAnyChurnPct : 15.0;
  const list = Array.isArray(snapshots) ? snapshots : [];

  const words = new Map();

  for (let sIdx = 0; sIdx < list.length; sIdx++) {
    const snap = list[sIdx];
    const items = Array.isArray(snap) ? snap : (Array.isArray(snap && snap.words) ? snap.words : []);
    for (let i = 0; i < items.length; i++) {
      const w = items[i];
      if (!w) continue;
      const wordId = w.wordId != null ? String(w.wordId) : String(i);
      const speaker = w.speaker != null ? String(w.speaker) : '';
      if (!speaker) continue;
      if (!words.has(wordId)) {
        words.set(wordId, {
          wordId,
          text: w.text != null ? String(w.text) : '',
          d0Speaker: speaker,
          dfinSpeaker: speaker,
          lastSpeaker: speaker,
          transitions: 0,
          firstSnapshotIndex: sIdx,
          lastSnapshotIndex: sIdx,
        });
      } else {
        const rec = words.get(wordId);
        if (speaker !== rec.lastSpeaker) {
          rec.transitions += 1;
          rec.lastSpeaker = speaker;
        }
        rec.dfinSpeaker = speaker;
        rec.lastSnapshotIndex = sIdx;
      }
    }
  }

  let totalWords = 0;
  let d0ToDfinFlippedWords = 0;
  let anyChurnWords = 0;
  let oscillationWords = 0;
  let totalTransitions = 0;
  const relabeledDetails = [];

  for (const rec of words.values()) {
    totalWords += 1;
    const d0ToDfinFlipped = rec.d0Speaker !== rec.dfinSpeaker;
    const anyChurn = rec.transitions > 0;
    const oscillated = rec.transitions >= 2 && !d0ToDfinFlipped;
    if (d0ToDfinFlipped) d0ToDfinFlippedWords += 1;
    if (anyChurn) anyChurnWords += 1;
    if (oscillated) oscillationWords += 1;
    totalTransitions += rec.transitions;
    if (anyChurn) {
      relabeledDetails.push({
        wordId: rec.wordId,
        text: rec.text,
        d0Speaker: rec.d0Speaker,
        dfinSpeaker: rec.dfinSpeaker,
        transitions: rec.transitions,
        oscillated,
      });
    }
  }

  const d0ToDfinFlipRatePct = totalWords > 0 ? round2((d0ToDfinFlippedWords / totalWords) * 100) : 0;
  const anyRevisionChurnRatePct = totalWords > 0 ? round2((anyChurnWords / totalWords) * 100) : 0;
  const avgTransitionsPerWord = totalWords > 0 ? round4(totalTransitions / totalWords) : 0;
  const reasons = [];
  if (d0ToDfinFlipRatePct > maxD0ToDfinFlipPct) {
    reasons.push(`d0_to_dfin_flip_exceeded:${d0ToDfinFlipRatePct}%>${maxD0ToDfinFlipPct}%`);
  }
  if (anyRevisionChurnRatePct > maxAnyChurnPct) {
    reasons.push(`any_revision_churn_exceeded:${anyRevisionChurnRatePct}%>${maxAnyChurnPct}%`);
  }

  return {
    pass: reasons.length === 0,
    totalWords,
    d0ToDfinFlippedWords,
    d0ToDfinFlipRatePct,
    anyChurnWords,
    anyRevisionChurnRatePct,
    oscillationWords,
    totalTransitions,
    avgTransitionsPerWord,
    relabeledDetails,
    reasons,
  };
}

function evaluateStreamingDiarizationGate(input, opts) {
  const cfg = opts || {};
  const maxCpErrorPct = typeof cfg.maxCpErrorPct === 'number' ? cfg.maxCpErrorPct : 25.0;
  const cp = computeCpError(input && input.refSegments, input && input.hypSegments, cfg);
  const churn = computeSpeakerLabelChurn(input && input.snapshots, cfg);
  const reasons = [];
  if (cp.errorRatePct > maxCpErrorPct) {
    reasons.push(`${cp.metric}_exceeded:${cp.errorRatePct}%>${maxCpErrorPct}%`);
  }
  for (const r of churn.reasons) reasons.push(r);
  return {
    pass: reasons.length === 0,
    cp,
    churn,
    reasons,
  };
}

module.exports = {
  tokenizeForCp,
  editDistanceDetailed,
  solveMinCostAssignment,
  computeCpError,
  computeSpeakerLabelChurn,
  evaluateStreamingDiarizationGate,
};
