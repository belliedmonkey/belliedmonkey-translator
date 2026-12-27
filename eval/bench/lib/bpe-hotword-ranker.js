'use strict';
// eval/bench/lib/bpe-hotword-ranker.js — BEL-562 BPE 肥沃度零停用词热词自动筛选与部分匹配回退
//
// 纯本地、零依赖、零遥测、零 GPL 复制（独立净室实现，适用于端侧 ContextGraph ≤32 槽位与词表自动抽词）：
//   1. 利用模型自身 SentencePiece/BPE 词表（tokens.txt）的切分肥沃度（fertility = piece 数）：
//      单 piece 常见词（fertility == 1 且无特殊正字法信号）自动过滤，无需维护多语种停用词表，跨语种通用。
//   2. 当无模型词表时（如浏览器扩展侧无本地模型），自动降级为正字法稀缺度启发式（仍守住 0% 日常词误注 FOR）。
//   3. 硬锁过滤纯数字/货币/百分比/纯版本号（继承 BEL-509 硬锁），输出严格封顶 <= 32 高价值术语。
//   4. 部分匹配回退评分（Partial-Match Fallback）：多词热词在流式前缀命中部分词时给有界加分，不强行补全未说词。

const NUMERIC_LOCK_RE = /^(?:[$€£¥₩฿]?\d+(?:[.,\s\u00A0\u202F]\d+)*%?|v\d+(?:\.\d+)*|\d+(?:st|nd|rd|th|x|ms|s|gb|mb|kb|hz|khz|db))$/i;
const URL_OR_EMAIL_RE = /(?:https?:\/\/|www\.|@[\w.-]+\.[a-z]{2,})/i;
const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;
const ALPHA_WORD_RE = /^(?:(?![\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af])\p{L})(?:(?![\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af])[\p{L}\p{N}'’.\-/])*$/u;

// 解析 sherpa-onnx / SentencePiece tokens.txt（每行 `<piece> <id>`）
function loadPieceVocabFromTokensTxt(rawText) {
  const pieces = new Map();
  const lines = String(rawText || '').split(/\r?\n/);
  let maxLen = 0;
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx].trim();
    if (!line) continue;
    const m = /^(\S+)\s+(-?\d+)$/.exec(line);
    const piece = m ? m[1] : line;
    const id = m ? Number(m[2]) : idx;
    if (!piece || /^<.*>$/.test(piece)) {
      continue;
    }
    pieces.set(piece, id);
    if (piece.length > maxLen) maxLen = piece.length;
  }
  return {
    pieces,
    size: pieces.size,
    maxLen: Math.max(1, maxLen),
    usesSpPrefix: Array.from(pieces.keys()).some((k) => k.startsWith('▁')),
  };
}

function buildPieceVocab(pieceList) {
  const pieces = new Map();
  let maxLen = 1;
  (pieceList || []).forEach((p, idx) => {
    const s = String(p || '');
    if (!s) return;
    pieces.set(s, idx);
    if (s.length > maxLen) maxLen = s.length;
  });
  return {
    pieces,
    size: pieces.size,
    maxLen,
    usesSpPrefix: Array.from(pieces.keys()).some((k) => k.startsWith('▁')),
  };
}

// 确定性贪心最长子词切分（兼容 SentencePiece ▁ 词首标记与普通 BPE 词表）
function segmentIntoPieces(word, vocab) {
  const raw = String(word || '').trim();
  if (!raw || !vocab || !vocab.pieces || vocab.pieces.size === 0) return null;
  const lower = raw.toLowerCase();
  const target = vocab.usesSpPrefix ? ('▁' + lower) : lower;
  const out = [];
  let i = 0;
  while (i < target.length) {
    let matched = null;
    const limit = Math.min(vocab.maxLen, target.length - i);
    for (let len = limit; len >= 1; len--) {
      const sub = target.slice(i, i + len);
      if (vocab.pieces.has(sub)) {
        matched = { piece: sub, id: vocab.pieces.get(sub) };
        break;
      }
    }
    if (matched) {
      out.push(matched);
      i += matched.piece.length;
    } else {
      // 单字符 OOV 计为一个高稀缺碎片（不死循环）
      out.push({ piece: target[i], id: vocab.size + 1, oov: true });
      i += 1;
    }
  }
  return out;
}

// 判断一个词是否带有正字法专名/技术词信号（跨语种零停用词表）
function orthographicSignals(token, isSentenceStart) {
  const t = String(token || '').trim();
  const isAllCapsAcronym = /^[A-Z]{2,8}$/.test(t);
  const isCamelOrMixedCase = /[a-z][A-Z]/.test(t) || /^[A-Z]{2,}[a-z]+[A-Z]/.test(t) || /^[A-Z][a-z]+[A-Z]/.test(t);
  const hasAlphaAndDigit = /[A-Za-z]/.test(t) && /\d/.test(t) && !NUMERIC_LOCK_RE.test(t);
  const hasTechPunct = /[A-Za-z0-9][.\-_/][A-Za-z0-9]/.test(t) && !URL_OR_EMAIL_RE.test(t);
  const isMidSentenceCap = !isSentenceStart && /^[A-Z][a-z]{2,}$/.test(t);
  const score =
    (isCamelOrMixedCase ? 2.6 : 0) +
    (isAllCapsAcronym ? 2.4 : 0) +
    (hasAlphaAndDigit ? 2.2 : 0) +
    (hasTechPunct ? 1.8 : 0) +
    (isMidSentenceCap ? 1.1 : 0);
  return {
    isAllCapsAcronym,
    isCamelOrMixedCase,
    hasAlphaAndDigit,
    hasTechPunct,
    isMidSentenceCap,
    strong: isAllCapsAcronym || isCamelOrMixedCase || hasAlphaAndDigit || hasTechPunct,
    score,
  };
}

// 切分原文中的候选词与位置（使用 Unicode 字母类避免切断法/西/德变音符词如 réunion/mañana；记录是否句首）
function scanCandidatesFromText(text) {
  const src = String(text || '').normalize('NFC');
  const tokens = [];
  const re = /https?:\/\/\S+|[\w.%+-]+@[\w.-]+\.[A-Za-z]{2,}|(?:(?![\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af])\p{L})(?:(?![\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af])[\p{L}\p{N}'’.\-/])*|[\u4e00-\u9fff]{2,8}|[0-9$€£¥₩฿.,%]+|[.!?:;\n。！？：；]/gu;
  let sentenceStart = true;
  let m;
  while ((m = re.exec(src)) !== null) {
    const raw = m[0];
    if (/^[.!?:;\n。！？：；]$/.test(raw)) {
      sentenceStart = true;
      continue;
    }
    if (URL_OR_EMAIL_RE.test(raw)) {
      sentenceStart = false;
      continue;
    }
    // 剥离尾部标点（保留内部缩写点如 Node.js / v3.1）
    const clean = raw.replace(/^[('“"‘]+|[)'”"’.,:;!?]+$/g, '');
    if (!clean) {
      sentenceStart = false;
      continue;
    }
    tokens.push({
      raw: clean,
      start: m.index,
      end: m.index + raw.length,
      isSentenceStart: sentenceStart,
      isCjk: CJK_RE.test(clean),
      isNumericLocked: NUMERIC_LOCK_RE.test(clean) || /^[\d$€£¥₩฿.,%\-+]+$/.test(clean),
    });
    sentenceStart = false;
  }
  return tokens;
}

// 评估单个词的 BPE 肥沃度与稀缺分
function scoreSingleToken(tok, vocab, opts) {
  const o = opts || {};
  const minWordLen = typeof o.minWordLen === 'number' ? o.minWordLen : 2;
  const word = tok.raw;
  if (tok.isNumericLocked || word.length < minWordLen) return null;

  const ortho = orthographicSignals(word, tok.isSentenceStart);
  if (ALPHA_WORD_RE.test(word) && word.length < 3 && !ortho.strong) return null;

  // 路径 A：提供真实模型词表（SentencePiece / BPE）→ 零停用词表的肥沃度筛选
  // 实测发现（BEL-562）：多语压缩词表（如 Parakeet 25 语 8k vocab，单语均摊仅 ~320 pieces）
  // 会将日常词（meeting=4, weather=3）也切碎，因此按词表规模自适应：
  //   - 充裕词表（>=16k，或显式 compactMultilingual=false）：fertility==1 过滤所有高频词，fertility>=3 直接放行生僻词；
  //   - 多语紧凑词表（<16k，如 Parakeet 8k）：仍用 fertility>=2 自动零停用词剔除全部单 piece 虚词，
  //     同时要求具备强正字法或句中专名信号（或可选放宽），避免把日常词误抽进 ContextGraph 造成过偏（FOR）。
  if (vocab && vocab.size > 0 && ALPHA_WORD_RE.test(word)) {
    const pieces = segmentIntoPieces(word, vocab);
    const fertility = pieces ? pieces.length : 1;
    const normLen = word.length;
    const avgCharsPerPiece = normLen / Math.max(1, fertility);
    const maxPieceId = pieces ? pieces.reduce((acc, p) => Math.max(acc, p.id), 0) : 0;
    const pieceRarity = vocab.size > 0 ? Math.min(1.5, maxPieceId / vocab.size) : 0;
    const hasOov = pieces ? pieces.some((p) => p.oov) : false;
    const compactMultilingual = typeof o.compactMultilingual === 'boolean'
      ? o.compactMultilingual
      : (vocab.size >= 1000 && vocab.size < 16000);

    if (fertility <= 1 && !ortho.strong) {
      return null;
    }
    if (compactMultilingual) {
      // 8k 多语紧凑词表：需要正字法稀缺或句中专名特征（若全小写普通词则需极高碎片度 + OOV 才放行）
      if (!ortho.strong && !ortho.isMidSentenceCap && !hasOov) {
        return null;
      }
      if (!ortho.strong && o.germanNounSafe && tok.sentenceHasMultipleCaps && !hasOov && fertility < 4) {
        return null;
      }
    } else if (fertility === 2 && !ortho.strong && !ortho.isMidSentenceCap && !hasOov && avgCharsPerPiece > 2.6) {
      return null;
    }
    const fertilityScore = (fertility - 1) * 1.35 + (avgCharsPerPiece <= 2.5 ? 0.8 : 0) + pieceRarity + (hasOov ? 1.0 : 0);
    return {
      term: word,
      fertility,
      pieces: pieces ? pieces.map((p) => p.piece) : [],
      orthoScore: Number(ortho.score.toFixed(3)),
      fertilityScore: Number(fertilityScore.toFixed(3)),
      score: Number((fertilityScore + ortho.score).toFixed(3)),
      reason: fertility >= 3 ? 'high_bpe_fertility' : (ortho.strong ? 'orthographic_tech_token' : 'rare_bpe_subwords'),
    };
  }

  // 路径 B：无模型词表时的正字法稀缺回退（零停用词表，只收强正字法技术词与显式专名，确保日常文本 FOR = 0%）
  if (ALPHA_WORD_RE.test(word)) {
    if (!ortho.strong && !ortho.isMidSentenceCap) return null;
    // 无词表时对纯句中首字母大写短普通词更保守：至少 4 字符或具备强技术特征
    if (!ortho.strong && word.length < 4) return null;
    return {
      term: word,
      fertility: null,
      pieces: [],
      orthoScore: Number(ortho.score.toFixed(3)),
      fertilityScore: 0,
      score: Number((ortho.score + Math.min(1.0, word.length / 12)).toFixed(3)),
      reason: ortho.strong ? 'orthographic_tech_token' : 'mid_sentence_proper_noun',
    };
  }

  // CJK 候选：仅在显式提供用户词表/词频表或 CJK 词表肥沃度高时收录（默认避免把日常中文词句误抽为热词）
  if (tok.isCjk && vocab && vocab.size > 0) {
    const pieces = segmentIntoPieces(word, vocab);
    const oovCount = pieces ? pieces.filter((p) => p.oov).length : 0;
    if (oovCount > 0 && word.length >= 2 && word.length <= 6) {
      return {
        term: word,
        fertility: pieces.length,
        pieces: pieces.map((p) => p.piece),
        orthoScore: 0,
        fertilityScore: Number((oovCount * 1.5).toFixed(3)),
        score: Number((oovCount * 1.5).toFixed(3)),
        reason: 'cjk_rare_oov_piece',
      };
    }
  }
  return null;
}

// 从一段或多段上下文文本（视频标题/简介/会议议程）自动提取并排序 <= 32 条高价值热词
function extractAndRankHotwords(sources, opts) {
  const o = opts || {};
  const maxTerms = Math.min(32, Math.max(1, typeof o.maxTerms === 'number' ? o.maxTerms : 32));
  const vocab = o.vocab || null;
  const docs = Array.isArray(sources) ? sources : [String(sources || '')];

  const byKey = new Map();
  const docFreq = new Map();

  for (const doc of docs) {
    const tokens = scanCandidatesFromText(doc);
    const seenInDoc = new Set();
    const tokenScores = tokens.map((tk) => scoreSingleToken(tk, vocab, o));

    // 1) 单词候选
    for (let i = 0; i < tokens.length; i++) {
      const sc = tokenScores[i];
      if (!sc) continue;
      const key = sc.term.toLowerCase();
      seenInDoc.add(key);
      const prev = byKey.get(key);
      if (!prev) {
        byKey.set(key, { ...sc, count: 1, isPhrase: false });
      } else {
        prev.count += 1;
        if (sc.score > prev.score) {
          prev.score = sc.score;
          prev.fertilityScore = sc.fertilityScore;
          prev.orthoScore = sc.orthoScore;
        }
        // 优先保留带大小写特征的规范拼写（如 Kubernetes > kubernetes）
        if (/[A-Z]/.test(sc.term) && !/[A-Z]/.test(prev.term)) prev.term = sc.term;
      }
    }

    // 2) 相邻 2 词技术短语（如 "Parakeet TDT", "Smart Turn", "Apple Silicon"）
    //    仅当两词均独立通过稀缺门禁且原文中紧密相邻时组合，严禁把日常介词/动词拼入热词。
    for (let i = 0; i + 1 < tokens.length; i++) {
      const a = tokenScores[i];
      const b = tokenScores[i + 1];
      if (!a || !b) continue;
      const gap = tokens[i + 1].start - tokens[i].end;
      if (gap < 0 || gap > 2) continue;
      const phrase = a.term + ' ' + b.term;
      const pKey = phrase.toLowerCase();
      seenInDoc.add(pKey);
      const pScore = Number(((a.score + b.score) * 0.65 + 0.6).toFixed(3));
      const prev = byKey.get(pKey);
      if (!prev) {
        byKey.set(pKey, {
          term: phrase,
          fertility: (a.fertility != null && b.fertility != null) ? (a.fertility + b.fertility) : null,
          pieces: [].concat(a.pieces, b.pieces),
          orthoScore: Number((a.orthoScore + b.orthoScore).toFixed(3)),
          fertilityScore: Number((a.fertilityScore + b.fertilityScore).toFixed(3)),
          score: pScore,
          count: 1,
          isPhrase: true,
          reason: 'collocated_rare_phrase',
        });
      } else {
        prev.count += 1;
      }
    }

    for (const k of seenInDoc) {
      docFreq.set(k, (docFreq.get(k) || 0) + 1);
    }
  }

  const nDocs = Math.max(1, docs.length);
  const ranked = Array.from(byKey.values()).map((entry) => {
    const df = docFreq.get(entry.term.toLowerCase()) || 1;
    const idf = nDocs > 1 ? Math.log((nDocs + 1) / (df + 0.5)) : 0;
    const tfBonus = Math.min(0.6, Math.log2(entry.count) * 0.25);
    const finalScore = Number((entry.score + tfBonus + Math.max(0, idf) * 0.35).toFixed(3));
    return { ...entry, finalScore };
  });

  ranked.sort((a, b) => {
    if (b.finalScore !== a.finalScore) return b.finalScore - a.finalScore;
    if ((b.fertility || 0) !== (a.fertility || 0)) return (b.fertility || 0) - (a.fertility || 0);
    return a.term.localeCompare(b.term);
  });

  const capped = ranked.slice(0, maxTerms);
  return {
    terms: capped.map((x) => x.term),
    entries: capped,
    totalCandidates: ranked.length,
    cappedAt: maxTerms,
  };
}

// 部分匹配回退评分器（Partial-Match Fallback）：
//   在多词热词（如 "Parakeet TDT" / "Apple Silicon"）的流式解码前沿，
//   若当前已解码词匹配热词的严格前缀（k < L 词），给予有界部分偏置分；
//   若后续词分歧则立即平滑回退至 0，绝不强行补出未说出的剩余词。
function scoreHotwordBiasMatch(hypothesisTokens, hotwords, opts) {
  const o = opts || {};
  const fullBonus = typeof o.fullBonus === 'number' ? o.fullBonus : 2.0;
  const partialBonusScale = typeof o.partialBonusScale === 'number' ? o.partialBonusScale : 0.45;
  const hyp = (hypothesisTokens || []).map((t) => String(t || '').trim().toLowerCase()).filter(Boolean);
  const list = (hotwords || []).map((h) => ({
    raw: String(h || '').trim(),
    parts: String(h || '').trim().toLowerCase().split(/\s+/).filter(Boolean),
  })).filter((h) => h.parts.length > 0);

  if (hyp.length === 0 || list.length === 0) {
    return { bonus: 0, fullMatches: [], partialMatches: [], fallbackResets: 0 };
  }

  const fullMatches = [];
  const partialMatches = [];
  let fallbackResets = 0;

  for (const h of list) {
    const L = h.parts.length;
    // 1) 完整匹配检测（检查任意连续窗口）
    let foundFull = false;
    for (let i = 0; i + L <= hyp.length; i++) {
      let ok = true;
      for (let k = 0; k < L; k++) {
        if (hyp[i + k] !== h.parts[k]) { ok = false; break; }
      }
      if (ok) {
        foundFull = true;
        fullMatches.push({ term: h.raw, index: i, bonus: fullBonus });
        break;
      }
    }
    if (foundFull) continue;

    // 2) 仅在解码前沿（hyp 末尾）给予多词热词有界部分前缀加分
    let matchedAtFrontier = false;
    for (let k = Math.min(L - 1, hyp.length); k >= 1; k--) {
      let ok = true;
      for (let j = 0; j < k; j++) {
        if (hyp[hyp.length - k + j] !== h.parts[j]) { ok = false; break; }
      }
      if (ok) {
        const frac = k / L;
        partialMatches.push({
          term: h.raw,
          matchedWords: k,
          totalWords: L,
          bonus: Number((fullBonus * partialBonusScale * frac).toFixed(3)),
        });
        matchedAtFrontier = true;
        break;
      }
    }

    // 3) 若曾匹配首词但后续词分歧（非前沿），记录一次平滑回退（0 分，不强行补全）
    if (!matchedAtFrontier && L >= 2) {
      for (let i = 0; i + 1 < hyp.length; i++) {
        if (hyp[i] === h.parts[0] && hyp[i + 1] !== h.parts[1]) {
          fallbackResets += 1;
          break;
        }
      }
    }
  }

  const totalBonus = Number((
    fullMatches.reduce((s, x) => s + x.bonus, 0) +
    partialMatches.reduce((s, x) => s + x.bonus, 0)
  ).toFixed(3));

  return {
    bonus: totalBonus,
    fullMatches,
    partialMatches,
    fallbackResets,
  };
}

// 评测工具：计算技术场景 GER（术语抽词召回率）与日常对话场景 FOR（误抽/过偏率，门禁 0.0%）
function evaluateHotwordRanker(spec, opts) {
  const techCases = (spec && spec.techCases) || [];
  const everydayCases = (spec && spec.everydayCases) || [];

  let expectedTotal = 0;
  let recalledTotal = 0;
  const techDetails = [];
  for (const tc of techCases) {
    const res = extractAndRankHotwords(tc.text, opts);
    const extractedLower = new Set(res.terms.map((t) => t.toLowerCase()));
    const expected = tc.expectedTerms || [];
    let hits = 0;
    const missed = [];
    for (const exp of expected) {
      expectedTotal += 1;
      const hit = extractedLower.has(exp.toLowerCase()) ||
        res.terms.some((t) => t.toLowerCase().includes(exp.toLowerCase()));
      if (hit) { hits += 1; recalledTotal += 1; }
      else missed.push(exp);
    }
    techDetails.push({
      id: tc.id,
      extractedCount: res.terms.length,
      cappedValid: res.terms.length <= (opts && opts.maxTerms || 32),
      hits,
      expected: expected.length,
      missed,
      terms: res.terms,
    });
  }

  let everydayChecked = 0;
  let everydayFalsePositives = 0;
  const everydayDetails = [];
  for (const ec of everydayCases) {
    everydayChecked += 1;
    const res = extractAndRankHotwords(ec.text, opts);
    if (res.terms.length > 0) everydayFalsePositives += 1;
    everydayDetails.push({
      id: ec.id,
      falseTerms: res.terms,
      clean: res.terms.length === 0,
    });
  }

  const gerPct = expectedTotal > 0 ? Number(((recalledTotal / expectedTotal) * 100).toFixed(2)) : 100;
  const forPct = everydayChecked > 0 ? Number(((everydayFalsePositives / everydayChecked) * 100).toFixed(2)) : 0;

  return {
    GER_pct: gerPct,
    FOR_pct: forPct,
    recalled_terms: recalledTotal,
    expected_terms: expectedTotal,
    everyday_cases: everydayChecked,
    everyday_false_positives: everydayFalsePositives,
    techDetails,
    everydayDetails,
  };
}

module.exports = {
  loadPieceVocabFromTokensTxt,
  buildPieceVocab,
  segmentIntoPieces,
  orthographicSignals,
  extractAndRankHotwords,
  scoreHotwordBiasMatch,
  evaluateHotwordRanker,
};
