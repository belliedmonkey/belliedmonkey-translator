'use strict';
// eval/bench/lib/streaming-stabilizer.js — BEL-562 两轮重解码共识（sure）、自适应 2x 耗时退避与长文导出分段
//
// 纯离线、零依赖、零 GPL 复制（独立净室实现，对应 BEL-562 第 3、4 项验证）：
//   1. TwoPassConsensusStabilizer：
//      连续两次重解码均一致的前缀词/字集合晋升为 `sure`（已确认稳定前缀），与易变草稿尾 `draft` 显式分离；
//      量化流式字幕抖动率（rewrites/token）与稳态前缀回归次数（0 回归不变量）。
//   2. AdaptiveBackoffScheduler：
//      单次重解码墙钟耗时 `lastDecodeWallSec` 超预算时，将下次重解码间隔动态拉大至
//      `max(baseIntervalSec, 2.0 * trackedWallSec)`（上限 `maxIntervalSec`），
//      持续超载时自动降级草稿通道（优先保住 finalizer 与低端机热预算），从数学上把重解码占空比封顶在 <= 50%。
//   3. segmentTranscriptParagraphs（长视频/播客导出自动分段启发式）：
//      针对 >300 chars 长流式转写按 `minBlockChars=180 / targetMaxChars=300` 平衡断段，兼顾句末标点与自然停顿。

const NON_SPACE_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\u0e00-\u0e7f\uf900-\ufaff]/u;

function stripVolatileTrailingPunct(s) {
  return String(s || '').trim().replace(/[.。,，!！?？;；:：]+$/u, '').trim();
}

function isNonSpaceText(s) {
  for (const ch of String(s || '')) {
    if (NON_SPACE_CHAR_RE.test(ch)) return true;
  }
  return false;
}

function splitStableUnits(text) {
  const clean = stripVolatileTrailingPunct(text);
  if (!clean) return [];
  if (isNonSpaceText(clean)) {
    const out = [];
    const re = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]|[\u0e00-\u0e7f]\p{M}*|[^\s\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\u0e00-\u0e7f\uf900-\ufaff]+/gu;
    let m;
    while ((m = re.exec(clean)) !== null) out.push(m[0]);
    return out;
  }
  return clean.split(/\s+/).filter(Boolean);
}

function joinStableUnits(units) {
  let out = '';
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (i > 0 && !(NON_SPACE_CHAR_RE.test(units[i - 1]) && NON_SPACE_CHAR_RE.test(u))) {
      out += ' ';
    }
    out += u;
  }
  return out;
}

// 统计两次渲染文本之间的可见改写词/字数（公共前缀以外的被改写词数）
function countVisibleRewrites(prevText, nextText) {
  const a = splitStableUnits(prevText);
  const b = splitStableUnits(nextText);
  let k = 0;
  while (k < a.length && k < b.length && a[k] === b[k]) k += 1;
  // 被撤销/替换的旧词数即为闪烁改写数
  return a.length - k;
}

// ---------------------------------------------------------------------------
// 1. TwoPassConsensusStabilizer（两轮重解码共识 `sure`）
// ---------------------------------------------------------------------------
class TwoPassConsensusStabilizer {
  constructor(opts) {
    const o = opts || {};
    this.mode = o.mode === 'sure-only' ? 'sure-only' : 'sure+draft';
    this.caseSensitive = o.caseSensitive !== false;
    this.reset();
  }

  reset() {
    this.sureUnits = [];
    this.prevRawUnits = [];
    this.prevRawText = '';
    this.prevDisplayText = '';
    this.stepCount = 0;
    this.rawRewriteCount = 0;
    this.stabilizedRewriteCount = 0;
    this.prefixRegressions = 0;
    this.lastFinalTokenCount = 0;
  }

  _eqUnit(a, b) {
    if (this.caseSensitive) return a === b;
    return String(a).toLowerCase() === String(b).toLowerCase();
  }

  update(rawHyp) {
    const hyp = String(rawHyp || '').trim();
    const rawUnits = splitStableUnits(hyp);
    this.stepCount += 1;

    if (this.stepCount > 1) {
      this.rawRewriteCount += countVisibleRewrites(this.prevRawText, hyp);
    }

    // 两轮共识：计算上一轮假设与本轮假设的最长公共词/字前缀
    let agreedLen = 0;
    while (agreedLen < this.prevRawUnits.length && agreedLen < rawUnits.length &&
      this._eqUnit(this.prevRawUnits[agreedLen], rawUnits[agreedLen])) {
      agreedLen += 1;
    }

    // 仅当两轮共识前缀延伸并覆盖现有 sureUnits 时单调增长（绝不把已确认的 sure 词无故闪烁回退）
    let sureStillMatchesAgreed = true;
    if (agreedLen >= this.sureUnits.length) {
      for (let i = 0; i < this.sureUnits.length; i++) {
        if (!this._eqUnit(this.sureUnits[i], rawUnits[i])) {
          sureStillMatchesAgreed = false;
          break;
        }
      }
      if (sureStillMatchesAgreed && agreedLen > this.sureUnits.length) {
        this.sureUnits = rawUnits.slice(0, agreedLen);
      }
    }

    // 构造 draft 尾（仅保留超出 sureUnits 长度的未确认尾部）
    let draftUnits = [];
    if (rawUnits.length > this.sureUnits.length) {
      draftUnits = rawUnits.slice(this.sureUnits.length);
    }

    const sureText = joinStableUnits(this.sureUnits);
    const draftText = joinStableUnits(draftUnits);
    let displayText;
    if (this.mode === 'sure-only') {
      displayText = sureText;
    } else {
      displayText = sureText && draftText
        ? joinStableUnits(this.sureUnits.concat(draftUnits))
        : (sureText || draftText);
    }

    if (this.stepCount > 1) {
      this.stabilizedRewriteCount += countVisibleRewrites(this.prevDisplayText, displayText);
      // 检查 sureText 是否发生单调性回归
      const prevSureUnits = splitStableUnits(this.prevSureText || '');
      if (this.sureUnits.length < prevSureUnits.length) {
        this.prefixRegressions += 1;
      } else {
        for (let i = 0; i < prevSureUnits.length; i++) {
          if (!this._eqUnit(prevSureUnits[i], this.sureUnits[i])) {
            this.prefixRegressions += 1;
            break;
          }
        }
      }
    }

    this.prevRawUnits = rawUnits;
    this.prevRawText = hyp;
    this.prevDisplayText = displayText;
    this.prevSureText = sureText;
    this.lastFinalTokenCount = Math.max(this.lastFinalTokenCount, rawUnits.length);

    return {
      sure: sureText,
      draft: draftText,
      display: displayText,
      sureCount: this.sureUnits.length,
      draftCount: draftUnits.length,
    };
  }

  finalize(finalHyp) {
    const finalText = String(finalHyp || '').trim();
    const finalUnits = splitStableUnits(finalText);
    this.lastFinalTokenCount = Math.max(1, finalUnits.length);
    if (this.stepCount > 0) {
      this.rawRewriteCount += countVisibleRewrites(this.prevRawText, finalText);
      this.stabilizedRewriteCount += countVisibleRewrites(this.prevDisplayText, finalText);
    }
    const rawRate = Number((this.rawRewriteCount / this.lastFinalTokenCount).toFixed(4));
    const stabRate = Number((this.stabilizedRewriteCount / this.lastFinalTokenCount).toFixed(4));
    const reductionPct = this.rawRewriteCount > 0
      ? Number((((this.rawRewriteCount - this.stabilizedRewriteCount) / this.rawRewriteCount) * 100).toFixed(2))
      : 0;
    const sureCoveragePct = Number(((Math.min(this.sureUnits.length, finalUnits.length) / this.lastFinalTokenCount) * 100).toFixed(2));
    return {
      finalText,
      steps: this.stepCount,
      finalTokens: this.lastFinalTokenCount,
      rawRewrites: this.rawRewriteCount,
      stabilizedRewrites: this.stabilizedRewriteCount,
      rawRewritesPerToken: rawRate,
      stabilizedRewritesPerToken: stabRate,
      flickerReductionPct: reductionPct,
      sureCoveragePct,
      prefixRegressions: this.prefixRegressions,
    };
  }
}

// 批量回放多条流式改写轨迹，对比原始输出 vs sure+draft vs sure-only 的闪烁降低幅度
function benchmarkStreamingTraces(traces) {
  const list = Array.isArray(traces) ? traces : [];
  let sumTokens = 0;
  let sumRawRewrites = 0;
  let sumHybridRewrites = 0;
  let sumSureOnlyRewrites = 0;
  let sumRegressions = 0;
  const perTrace = [];

  for (const tr of list) {
    const hybrid = new TwoPassConsensusStabilizer({ mode: 'sure+draft' });
    const sureOnly = new TwoPassConsensusStabilizer({ mode: 'sure-only' });
    for (const h of (tr.partials || [])) {
      hybrid.update(h);
      sureOnly.update(h);
    }
    const fHybrid = hybrid.finalize(tr.final || (tr.partials && tr.partials[tr.partials.length - 1]) || '');
    const fSure = sureOnly.finalize(tr.final || (tr.partials && tr.partials[tr.partials.length - 1]) || '');
    sumTokens += fHybrid.finalTokens;
    sumRawRewrites += fHybrid.rawRewrites;
    sumHybridRewrites += fHybrid.stabilizedRewrites;
    sumSureOnlyRewrites += fSure.stabilizedRewrites;
    sumRegressions += fHybrid.prefixRegressions + fSure.prefixRegressions;
    perTrace.push({
      id: tr.id,
      lang: tr.lang || 'en',
      rawRewrites: fHybrid.rawRewrites,
      hybridRewrites: fHybrid.stabilizedRewrites,
      sureOnlyRewrites: fSure.stabilizedRewrites,
      hybridReductionPct: fHybrid.flickerReductionPct,
      sureOnlyReductionPct: fSure.flickerReductionPct,
      sureCoveragePct: fHybrid.sureCoveragePct,
      prefixRegressions: fHybrid.prefixRegressions,
    });
  }

  const denom = Math.max(1, sumTokens);
  return {
    trace_count: list.length,
    total_final_tokens: sumTokens,
    raw_rewrites: sumRawRewrites,
    hybrid_rewrites: sumHybridRewrites,
    sure_only_rewrites: sumSureOnlyRewrites,
    raw_rewrites_per_token: Number((sumRawRewrites / denom).toFixed(4)),
    hybrid_rewrites_per_token: Number((sumHybridRewrites / denom).toFixed(4)),
    sure_only_rewrites_per_token: Number((sumSureOnlyRewrites / denom).toFixed(4)),
    hybrid_flicker_reduction_pct: sumRawRewrites > 0 ? Number((((sumRawRewrites - sumHybridRewrites) / sumRawRewrites) * 100).toFixed(2)) : 0,
    sure_only_flicker_reduction_pct: sumRawRewrites > 0 ? Number((((sumRawRewrites - sumSureOnlyRewrites) / sumRawRewrites) * 100).toFixed(2)) : 0,
    prefix_regressions: sumRegressions,
    per_trace: perTrace,
  };
}

// ---------------------------------------------------------------------------
// 2. AdaptiveBackoffScheduler（自适应 2x 耗时退避 + 超载自动降级草稿通道）
// ---------------------------------------------------------------------------
class AdaptiveBackoffScheduler {
  constructor(opts) {
    const o = opts || {};
    this.minSpeechSec = typeof o.minSpeechSec === 'number' ? o.minSpeechSec : 0.60;
    this.baseIntervalSec = typeof o.baseIntervalSec === 'number' ? o.baseIntervalSec : 0.55;
    this.backoffMultiplier = typeof o.backoffMultiplier === 'number' ? o.backoffMultiplier : 2.0;
    this.maxIntervalSec = typeof o.maxIntervalSec === 'number' ? o.maxIntervalSec : 4.0;
    this.degradeThresholdSec = typeof o.degradeThresholdSec === 'number' ? o.degradeThresholdSec : 1.2;
    this.degradeConsecutive = typeof o.degradeConsecutive === 'number' ? o.degradeConsecutive : 2;
    this.reset();
  }

  reset() {
    this.lastDecodeWallSec = 0;
    this.consecutiveSlow = 0;
    this.draftDegraded = false;
  }

  effectiveIntervalSec() {
    const backedOff = this.lastDecodeWallSec * this.backoffMultiplier;
    return Number(Math.min(this.maxIntervalSec, Math.max(this.baseIntervalSec, backedOff)).toFixed(4));
  }

  recordDecodeWall(wallSec) {
    const w = Math.max(0, Number(wallSec) || 0);
    this.lastDecodeWallSec = w;
    if (w >= this.degradeThresholdSec) {
      this.consecutiveSlow += 1;
      if (this.consecutiveSlow >= this.degradeConsecutive) {
        this.draftDegraded = true;
      }
    } else if (w <= this.degradeThresholdSec * 0.7) {
      this.consecutiveSlow = 0;
      this.draftDegraded = false;
    } else {
      this.consecutiveSlow = 0;
    }
    return {
      effectiveIntervalSec: this.effectiveIntervalSec(),
      draftDegraded: this.draftDegraded,
      consecutiveSlow: this.consecutiveSlow,
    };
  }

  shouldFire({ speechSec, elapsedSinceLastSec, isBusy, finalPending }) {
    if (isBusy || finalPending || this.draftDegraded) return false;
    if (speechSec < this.minSpeechSec) return false;
    return elapsedSinceLastSec >= this.effectiveIntervalSec();
  }
}

// 对比固定节流 vs 自适应 2x 退避在低端/降频设备上的 CPU 占空比与草稿降级保护
function simulateAdaptiveBackoff(opts) {
  const o = opts || {};
  const durationSec = typeof o.durationSec === 'number' ? o.durationSec : 12.0;
  const tickSec = typeof o.tickSec === 'number' ? o.tickSec : 0.05;
  const decodeWallFn = typeof o.decodeWallFn === 'function' ? o.decodeWallFn : () => 0.45;
  const baseIntervalSec = typeof o.baseIntervalSec === 'number' ? o.baseIntervalSec : 0.55;
  const minSpeechSec = typeof o.minSpeechSec === 'number' ? o.minSpeechSec : 0.60;
  const degradeThresholdSec = typeof o.degradeThresholdSec === 'number' ? o.degradeThresholdSec : 1.2;

  function runOne(adaptive) {
    const sched = new AdaptiveBackoffScheduler({
      minSpeechSec,
      baseIntervalSec,
      backoffMultiplier: adaptive ? 2.0 : 0.0,
      degradeThresholdSec: adaptive ? degradeThresholdSec : Infinity,
    });
    let busyUntil = 0;
    let lastFire = 0;
    let totalDecodeSec = 0;
    let decodeCount = 0;
    let busySkips = 0;
    let degradedTicks = 0;

    for (let t = tickSec; t <= durationSec + 1e-9; t += tickSec) {
      const isBusy = t < busyUntil - 1e-9;
      const elapsed = t - lastFire;
      if (sched.draftDegraded) degradedTicks += 1;
      if (isBusy && t >= minSpeechSec && elapsed >= baseIntervalSec) {
        busySkips += 1;
        continue;
      }
      if (sched.shouldFire({ speechSec: t, elapsedSinceLastSec: elapsed, isBusy, finalPending: false })) {
        const w = decodeWallFn(t, decodeCount);
        busyUntil = t + w;
        lastFire = t;
        totalDecodeSec += Math.min(w, Math.max(0, durationSec - t));
        decodeCount += 1;
        sched.recordDecodeWall(w);
      }
    }
    const dutyCyclePct = Number(((totalDecodeSec / durationSec) * 100).toFixed(2));
    return {
      adaptive,
      decodeCount,
      totalDecodeSec: Number(totalDecodeSec.toFixed(3)),
      cpuDutyCyclePct: dutyCyclePct,
      busySkips,
      draftDegraded: sched.draftDegraded,
      degradedTicks,
      finalEffectiveIntervalSec: sched.effectiveIntervalSec(),
    };
  }

  const fixed = runOne(false);
  const adaptive = runOne(true);
  return {
    fixed,
    adaptive,
    dutyCycleDeltaPp: Number((adaptive.cpuDutyCyclePct - fixed.cpuDutyCyclePct).toFixed(2)),
  };
}

// ---------------------------------------------------------------------------
// 3. 长视频/播客导出自动分段启发式（clean-room `tinypar`-inspired paragrapher）
// ---------------------------------------------------------------------------
// 约束：短于 <= targetMaxChars (300) 的转写保持单段；超过 300 chars 时在句子/停顿边界按
// `minBlockChars=180` 与长度均衡度切分，避免产出零碎短行或千字无换行长墙。
function segmentTranscriptParagraphs(input, opts) {
  const o = opts || {};
  const targetMaxChars = typeof o.targetMaxChars === 'number' ? o.targetMaxChars : 300;
  const minBlockChars = typeof o.minBlockChars === 'number' ? o.minBlockChars : 180;
  const pauseBreakSec = typeof o.pauseBreakSec === 'number' ? o.pauseBreakSec : 2.0;

  // 支持纯文本或带时间戳的句段数组 [{ text, startSec, endSec }]
  let sentences = [];
  if (Array.isArray(input)) {
    for (let i = 0; i < input.length; i++) {
      const seg = input[i];
      const txt = String(seg && seg.text || '').trim();
      if (!txt) continue;
      const prevEnd = i > 0 && typeof input[i - 1].endSec === 'number' ? input[i - 1].endSec : null;
      const gapSec = (prevEnd != null && typeof seg.startSec === 'number') ? Math.max(0, seg.startSec - prevEnd) : 0;
      sentences.push({ text: txt, gapSec });
    }
  } else {
    const raw = String(input || '').trim();
    if (!raw) return [];
    const parts = raw.split(/(?<=[.!?。！？])\s+/u).map((s) => s.trim()).filter(Boolean);
    sentences = parts.map((text) => ({ text, gapSec: 0 }));
  }

  if (sentences.length === 0) return [];
  const fullJoined = joinSentences(sentences.map((s) => s.text));
  if (fullJoined.length <= targetMaxChars) {
    return [fullJoined];
  }

  const paragraphs = [];
  let cur = [];
  let curLen = 0;

  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i];
    const addLen = s.text.length + (cur.length > 0 ? 1 : 0);
    const remainingText = joinSentences(sentences.slice(i).map((x) => x.text));

    // 若当前已有满足 minBlockChars 的段落，且遇到长停顿或加入新句后超过 targetMaxChars
    // 并且剩余内容足以构成合理段落（避免把最后 40 字孤立成碎尾段），则在此分段落。
    const strongPause = s.gapSec >= pauseBreakSec && curLen >= minBlockChars;
    const exceedsTarget = curLen >= minBlockChars && (curLen + addLen > targetMaxChars);
    const tailNotTooTiny = remainingText.length >= Math.floor(minBlockChars * 0.55) || (curLen + addLen > targetMaxChars * 1.45);

    if (cur.length > 0 && (strongPause || (exceedsTarget && tailNotTooTiny))) {
      paragraphs.push(joinSentences(cur));
      cur = [s.text];
      curLen = s.text.length;
    } else {
      cur.push(s.text);
      curLen += addLen;
    }
  }
  if (cur.length > 0) {
    paragraphs.push(joinSentences(cur));
  }
  return paragraphs;
}

function joinSentences(list) {
  let out = '';
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (i > 0) {
      const prevLast = out[out.length - 1] || '';
      const nextFirst = s[0] || '';
      if (!(NON_SPACE_CHAR_RE.test(prevLast) && NON_SPACE_CHAR_RE.test(nextFirst))) {
        out += ' ';
      }
    }
    out += s;
  }
  return out;
}

module.exports = {
  TwoPassConsensusStabilizer,
  benchmarkStreamingTraces,
  AdaptiveBackoffScheduler,
  simulateAdaptiveBackoff,
  segmentTranscriptParagraphs,
};
