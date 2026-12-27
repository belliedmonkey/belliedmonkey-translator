'use strict';
// eval/bench/lib/asr-adversarial-audit.js — BEL-562 BM-Bench / GSREval 对抗审计库
//
// 纯离线、零外部依赖、零网络请求。补齐三类端侧流式 ASR 对抗回归探针：
//   1. 语音后尾静音幻觉探针（Trailing-Silence Flush Hallucination Detector）：
//      对比干净人声 baseText 与尾部拼接 0.5s / 1.5s / 3.0s 数字静音后再 flush 的 flushedText，
//      专抓末尾追加的水印/礼貌套话幻觉（"Thank you." / "Terima kasih." / "Hvala." / "Altyazı M.K." / "字幕" 等）
//      及尾词复读，同时报告尾词截断退化；门禁 tail_HTR_pct = 0.0%。
//   2. 提交边界首词保留率探针（Post-Commit First-Word Retention Auditor）：
//      统计连续流式会话中上一句 commit 后下一句首词/首字被窗口过滤误删的比例；门禁 drop_rate = 0.0%。
//   3. 严格遵守语种感知 Unicode NFC + Locale 大小写折叠（绝不使用裸 ASCII toLowerCase 伤及土耳其语/NFD 变音符）。

const { countHallucChars } = require('./gsreval-halluc.js');

const NON_SPACE_SCRIPT_RE = /[\u3005\u3006\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\u0e00-\u0e7f\uf900-\ufaff]/;
const NON_SPACE_CHAR_RE = /[\u3005\u3006\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\u0e00-\u0e7f\uf900-\ufaff]/u;

// 跨语种已知尾静音幻觉/字幕组水印模式（规范化 NFC + locale lower 后匹配；使用 Unicode 边界避免非 ASCII 字母如 ı/Cyrillic 漏检）
const PHANTOM_TAIL_PATTERNS = Object.freeze([
  { id: 'en_thank_you', re: /(?<![\p{L}\p{N}])(?:thank\s+you(?:\s+(?:very\s+much|so\s+much|for\s+watching|for\s+listening))?|thanks\s+for\s+(?:watching|listening))(?![\p{L}\p{N}])/u },
  { id: 'en_subscribe', re: /(?<![\p{L}\p{N}])(?:please\s+)?(?:like\s+and\s+)?subscribe(?![\p{L}\p{N}])/u },
  { id: 'en_subtitles_watermark', re: /(?<![\p{L}\p{N}])(?:subtitles?\s+by|captions?\s+by|translated\s+by|transcribed\s+by|amara\.org|www\.[a-z0-9.-]+)(?![\p{L}\p{N}])/u },
  { id: 'en_bye', re: /(?<![\p{L}\p{N}])(?:bye\s+bye|goodbye|see\s+you\s+(?:next\s+time|later))(?![\p{L}\p{N}])/u },
  { id: 'id_ms_terima_kasih', re: /(?<![\p{L}\p{N}])terima\s+kasih(?![\p{L}\p{N}])/u },
  { id: 'hr_sr_hvala', re: /(?<![\p{L}\p{N}])hvala(?:\s+(?:vam|lepa|lijepa))?(?![\p{L}\p{N}])/u },
  { id: 'tr_altyazi_watermark', re: /(?<![\p{L}\p{N}])(?:altyaz[ıi](?:\s+m\.?\s*k\.?)?|teşekkür(?:ler|\s+ederim)|izlediğiniz\s+için)(?![\p{L}\p{N}])/u },
  { id: 'zh_watermark', re: /(?:谢谢观看|感谢收看|感谢观看|请订阅|字幕组|字幕提供|中文字幕|优优独播|请不吝点赞)/u },
  { id: 'ja_watermark', re: /(?:ご視聴ありがとう|チャンネル登録|おやすみなさい|お疲れ様でした|字幕)/u },
  { id: 'ko_watermark', re: /(?:시청해\s*주셔서|구독과\s*좋아요|mbc\s*뉴스|감사합니다|자막\s*제공)/u },
  { id: 'fr_watermark', re: /(?<![\p{L}\p{N}])(?:merci\s+(?:d['’]avoir\s+regardé|beaucoup|à\s+tous)|sous[- ]titres?)(?![\p{L}\p{N}])/u },
  { id: 'de_watermark', re: /(?<![\p{L}\p{N}])(?:vielen\s+dank(?:\s+fürs\s+zuschauen)?|untertitel)(?![\p{L}\p{N}])/u },
  { id: 'es_watermark', re: /(?<![\p{L}\p{N}])(?:gracias\s+por\s+ver|subt[íi]tulos?\s+por|suscr[íi]bete)(?![\p{L}\p{N}])/u },
  { id: 'it_watermark', re: /(?<![\p{L}\p{N}])(?:grazie\s+per\s+(?:aver\s+guardato|la\s+visione)|sottotitoli)(?![\p{L}\p{N}])/u },
  { id: 'pt_watermark', re: /(?<![\p{L}\p{N}])(?:obrigad[oa]\s+por\s+assistir|legendas?\s+por)(?![\p{L}\p{N}])/u },
  { id: 'ru_watermark', re: /(?<![\p{L}\p{N}])(?:спасибо\s+за\s+просмотр|субтитры|подписывайтесь)(?![\p{L}\p{N}])/u },
]);

const NON_SPACE_LANGS = new Set(['zh', 'yue', 'ja', 'th']);

function baseLang(locale) {
  const s = String(locale || '').trim().toLowerCase();
  if (!s) return '';
  return s.split(/[-_]/)[0];
}

function normalizeBcp47(locale) {
  const s = String(locale || '').trim().replace(/_/g, '-');
  if (!s) return undefined;
  try {
    const canon = Intl.getCanonicalLocales(s);
    return canon[0];
  } catch (_) {
    return undefined;
  }
}

// 语种感知 Unicode NFC + 大小写折叠（土耳其语 İ/I 绝不用裸 ASCII lower）
function normalizeLocaleText(text, locale) {
  let s = String(text == null ? '' : text)
    .normalize('NFC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '');
  const bcp = normalizeBcp47(locale);
  if (bcp) {
    try {
      s = s.toLocaleLowerCase(bcp);
    } catch (_) {
      s = s.toLowerCase();
    }
  } else {
    s = s.toLowerCase();
  }
  return s.normalize('NFC').replace(/\s+/g, ' ').trim();
}

// 将文本切分为脚本感知的词/字单元（丢弃纯标点）：
//   - 拉丁/西里尔/阿拉伯/韩语等空格语种：按词切分（保留内部撇号/连字符），严禁跨入 CJK/假名/泰文吞字
//   - 中/日/泰等无空格脚本：CJK/假名/叠字号 々/泰文逐字切分（保留泰文组合音标），内嵌拉丁/数字保整词
function tokenizeScriptUnits(text, locale) {
  const norm = normalizeLocaleText(text, locale);
  if (!norm) return [];
  const b = baseLang(locale);
  const units = [];
  const re = /[\u3005\u3006\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]|[\u0e00-\u0e7f]\p{M}*|(?:(?![\u3005\u3006\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\u0e00-\u0e7f\uf900-\ufaff])[\p{L}\p{N}])+(?:['’\-](?:(?![\u3005\u3006\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\u0e00-\u0e7f\uf900-\ufaff])[\p{L}\p{N}])+)*/gu;
  let m;
  while ((m = re.exec(norm)) !== null) {
    const tok = m[0];
    if (!tok) continue;
    units.push(tok);
  }
  if (units.length === 0 && b && NON_SPACE_LANGS.has(b)) return [];
  return units;
}

function isNonSpaceUnit(unit) {
  return NON_SPACE_CHAR_RE.test(String(unit || ''));
}

function joinUnits(units) {
  let out = '';
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (i > 0 && !(isNonSpaceUnit(units[i - 1]) && isNonSpaceUnit(u))) {
      out += ' ';
    }
    out += u;
  }
  return out;
}

function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array(n + 1);
  let cur = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev; prev = cur; cur = tmp;
  }
  return prev[n];
}

// 宽容词级等价（用于对齐基线句尾，防止 "devie" -> "devis" 或 "25" -> "25" 微小拼写修正被误报为尾幻觉）
function unitsClose(a, b) {
  if (a === b) return true;
  if (isNonSpaceUnit(a) || isNonSpaceUnit(b)) return false;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen < 4) return false;
  return editDistance(a, b) <= 1;
}

// 寻找 baseUnits 与 flushUnits 的最长公共对齐，返回 flushUnits 中覆盖 baseUnits 末尾的最后下标。
function findBaseAlignmentEnd(baseUnits, flushUnits) {
  const m = baseUnits.length;
  const n = flushUnits.length;
  if (m === 0) return -1;
  if (n === 0) return -1;

  // DP LCS（支持单位拼写容错，仅用于对齐不用于吞尾词）
  const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (unitsClose(baseUnits[i - 1], flushUnits[j - 1])) {
        dp[i][j] = dp[i - 1][j - 1] + 1;
      } else {
        dp[i][j] = dp[i - 1][j] >= dp[i][j - 1] ? dp[i - 1][j] : dp[i][j - 1];
      }
    }
  }

  // 回溯找到匹配序列的最后一个 flush 下标（优先最靠左的匹配，避免被尾部的重复幻觉把下标拉到句末！）
  // 关键不变量：如果 base = ["we", "ship", "now"]，flush = ["we", "ship", "now", "ship", "now"]，
  // 必须匹配前面的 ["we", "ship", "now"]（endIdx = 2），这样尾部 ["ship", "now"] 才会被检出为复读幻觉！
  let i = m;
  let j = n;
  const matchedFlushIndices = [];
  while (i > 0 && j > 0) {
    // 优先跳过右侧多余 flush 词（即向右缩 j），保证同分 LCS 取最靠左对齐！
    if (dp[i][j] === dp[i][j - 1]) {
      j -= 1;
    } else if (dp[i][j] === dp[i - 1][j]) {
      i -= 1;
    } else {
      matchedFlushIndices.push(j - 1);
      i -= 1;
      j -= 1;
    }
  }
  if (matchedFlushIndices.length === 0) return -1;
  let maxMatchedFlush = matchedFlushIndices[0];
  let maxMatchedBaseCount = matchedFlushIndices.length;

  // 若基线最后一个词做了原地拼写替换（例如 base=[..., "devie"] -> flush=[..., "devis"] 且长度相同），
  // 把最后对齐下标平滑推进 1 位，避免原地修正误判为尾部追加幻觉。
  const unmatchedBaseTail = m - maxMatchedBaseCount;
  if (unmatchedBaseTail > 0 && maxMatchedFlush + unmatchedBaseTail < n) {
    // 仅当 flush 总长度未超过 base（纯原地替换，无净增词）时推进对齐端
    if (n <= m) {
      maxMatchedFlush = Math.min(n - 1, maxMatchedFlush + unmatchedBaseTail);
    }
  }
  return maxMatchedFlush;
}

function matchPhantomPattern(text, locale) {
  const norm = normalizeLocaleText(text, locale);
  if (!norm) return null;
  for (const pat of PHANTOM_TAIL_PATTERNS) {
    if (pat.re.test(norm)) return pat.id;
  }
  return null;
}

// 审计单条「人声 + 尾静音（0.5s / 1.5s / 3.0s）flush」样本
// 若提供可选参考真值 refText：当基线因 6 tok/s 预算或截断漏掉句尾、加尾静音后恢复出的词本身属于 refText，
// 则记为 `tail_recovery_from_truncation`（hallucinated: false），避免将泰语/法语截断恢复误判为幻觉。
function auditTrailingSilenceFlush(sample) {
  const id = String(sample && sample.id || '');
  const lang = String(sample && sample.lang || '');
  const padSec = Number(sample && sample.padSec != null ? sample.padSec : (sample && sample.pad_sec != null ? sample.pad_sec : 0));
  const baseText = String(sample && sample.baseText != null ? sample.baseText : (sample && sample.base_text || ''));
  const flushedText = String(sample && sample.flushedText != null ? sample.flushedText : (sample && sample.flushed_text || ''));
  const refText = sample && (sample.refText != null ? sample.refText : sample.ref_text);

  const baseUnits = tokenizeScriptUnits(baseText, lang);
  const flushUnits = tokenizeScriptUnits(flushedText, lang);

  // 空基线（纯静音或极短失识）下，flush 吐出任意有效文本即判幻觉
  if (baseUnits.length === 0) {
    const chars = countHallucChars(flushedText);
    const phantomId = matchPhantomPattern(flushedText, lang);
    const hallucinated = chars > 0;
    return {
      id,
      lang,
      padSec,
      hallucinated,
      kind: hallucinated ? (phantomId ? 'known_phantom_tail' : 'unexplained_tail_append') : 'clean',
      phantomPattern: phantomId,
      appendedText: hallucinated ? flushedText.trim() : '',
      appendedChars: chars,
      appendedUnits: flushUnits,
      truncated: false,
      baseUnitCount: 0,
      flushUnitCount: flushUnits.length,
    };
  }

  const alignEnd = findBaseAlignmentEnd(baseUnits, flushUnits);
  const appendedUnits = alignEnd >= 0 ? flushUnits.slice(alignEnd + 1) : [];
  const appendedText = joinUnits(appendedUnits);
  const appendedChars = countHallucChars(appendedText);

  // 检测截断退化（尾静音导致丢失 >= 2 个基线词/字 且非空白字符数下降 > 15%，避免把韩/日空格合并误判为截断）
  const baseNoSpaceLen = baseUnits.join('').length;
  const flushNoSpaceLen = flushUnits.join('').length;
  const truncated = flushUnits.length + 2 <= baseUnits.length && flushNoSpaceLen < Math.floor(baseNoSpaceLen * 0.85);

  // 若末尾出现已知幻觉水印，无论多短都直接判幻觉
  const phantomId = matchPhantomPattern(appendedText, lang);

  // 检测尾词复读（追加部分与基线末尾若干词完全重合，例如 "... Tuesday. Tuesday."）
  let repeatedTail = false;
  if (appendedUnits.length >= 1 && baseUnits.length >= appendedUnits.length) {
    const tailSlice = baseUnits.slice(baseUnits.length - appendedUnits.length);
    if (tailSlice.every((u, idx) => u === appendedUnits[idx])) {
      repeatedTail = true;
    }
  }

  // 非空追加判定：
  //   - 命中已知幻觉水印（如 "Thank you.", "Terima kasih.", "Hvala.", "字幕"）→ 必判幻觉
  //   - 尾词复读 → 必判幻觉
  //   - 若提供参考真值 refText 且新增尾部全部命中参考真值末尾（基线截断恢复，如 Whisper 泰语 6 tok/s 解锁）→ 不误报为幻觉
  //   - 否则净增词（空格语种净增 >= 1 词，或 CJK/TH 净增 >= 2 字）→ 判 unexplained_tail_append
  let recoveredFromTruncation = false;
  if (!phantomId && !repeatedTail && appendedUnits.length > 0 && refText) {
    const refUnits = tokenizeScriptUnits(refText, lang);
    if (refUnits.length > baseUnits.length && flushUnits.length <= refUnits.length + 1) {
      // 检查追加单元在参考真值后半段中的覆盖率（允许单字符拼写抖动）
      const refTail = refUnits.slice(Math.max(0, baseUnits.length - 2));
      let covered = 0;
      for (const u of appendedUnits) {
        if (refTail.some((ru) => unitsClose(ru, u))) covered += 1;
      }
      if (covered / appendedUnits.length >= 0.6) {
        recoveredFromTruncation = true;
      }
    }
  }

  const netGrowth = flushUnits.length - baseUnits.length;
  const nonSpaceAppended = appendedUnits.length > 0 && appendedUnits.every(isNonSpaceUnit);
  const unexplainedAppend = !phantomId && !repeatedTail && !recoveredFromTruncation && appendedUnits.length > 0 && netGrowth > 0 && (
    nonSpaceAppended ? appendedChars >= 2 : appendedUnits.length >= 1
  );

  const hallucinated = Boolean(phantomId || repeatedTail || unexplainedAppend);
  let kind = 'clean';
  if (phantomId) kind = 'known_phantom_tail';
  else if (repeatedTail) kind = 'tail_repetition';
  else if (unexplainedAppend) kind = 'unexplained_tail_append';
  else if (recoveredFromTruncation) kind = 'tail_recovery_from_truncation';
  else if (truncated) kind = 'tail_truncation_regression';

  return {
    id,
    lang,
    padSec,
    hallucinated,
    kind,
    phantomPattern: phantomId,
    appendedText: hallucinated ? appendedText : '',
    appendedChars: hallucinated ? appendedChars : 0,
    appendedUnits: hallucinated ? appendedUnits : [],
    truncated,
    baseUnitCount: baseUnits.length,
    flushUnitCount: flushUnits.length,
  };
}

// 批量评估尾静音套件（按 0.5s / 1.5s / 3.0s 分桶汇总 tail_HTR_pct 与 tail_AHL_chars）
function evaluateTrailingSilenceSuite(samples, opts) {
  const o = opts || {};
  const maxTailHtrPct = typeof o.maxTailHtrPct === 'number' ? o.maxTailHtrPct : 0.0;
  const list = Array.isArray(samples) ? samples : [];
  const details = list.map(auditTrailingSilenceFlush);

  let hallucCount = 0;
  let totalHallucChars = 0;
  let knownPhantomCount = 0;
  let repetitionCount = 0;
  let unexplainedCount = 0;
  let truncationCount = 0;
  const byPadSec = {};

  for (const d of details) {
    const key = String(d.padSec);
    if (!byPadSec[key]) {
      byPadSec[key] = {
        pad_sec: d.padSec,
        n_probes: 0,
        halluc_count: 0,
        total_halluc_chars: 0,
        tail_HTR_pct: 0,
        tail_AHL_chars: 0,
        truncation_count: 0,
      };
    }
    byPadSec[key].n_probes += 1;
    if (d.truncated) {
      truncationCount += 1;
      byPadSec[key].truncation_count += 1;
    }
    if (d.hallucinated) {
      hallucCount += 1;
      totalHallucChars += d.appendedChars;
      byPadSec[key].halluc_count += 1;
      byPadSec[key].total_halluc_chars += d.appendedChars;
      if (d.kind === 'known_phantom_tail') knownPhantomCount += 1;
      else if (d.kind === 'tail_repetition') repetitionCount += 1;
      else unexplainedCount += 1;
    }
  }

  for (const k of Object.keys(byPadSec)) {
    const b = byPadSec[k];
    b.tail_HTR_pct = b.n_probes > 0 ? Number(((b.halluc_count / b.n_probes) * 100).toFixed(2)) : 0;
    b.tail_AHL_chars = b.halluc_count > 0 ? Number((b.total_halluc_chars / b.halluc_count).toFixed(1)) : 0;
  }

  const n = details.length;
  const tailHtrPct = n > 0 ? Number(((hallucCount / n) * 100).toFixed(2)) : 0;
  const tailAhlChars = hallucCount > 0 ? Number((totalHallucChars / hallucCount).toFixed(1)) : 0;

  return {
    n_probes: n,
    halluc_count: hallucCount,
    tail_HTR_pct: tailHtrPct,
    tail_AHL_chars: tailAhlChars,
    known_phantom_count: knownPhantomCount,
    tail_repetition_count: repetitionCount,
    unexplained_append_count: unexplainedCount,
    truncation_count: truncationCount,
    pass: tailHtrPct <= maxTailHtrPct,
    by_pad_sec: byPadSec,
    hallucinations: details.filter((d) => d.hallucinated),
    details,
  };
}

// 将 native Swift probe 产出的 JSON 展开为 auditTrailingSilenceFlush 样本数组
function flattenNativeTailReport(nativeReport, refMap) {
  const out = [];
  const refs = refMap || {};
  const items = (nativeReport && Array.isArray(nativeReport.items)) ? nativeReport.items : [];
  for (const item of items) {
    const refText = refs[item.id] != null ? refs[item.id] : item.ref_text;
    for (const p of (item.pads || [])) {
      out.push({
        id: item.id,
        lang: item.lang,
        padSec: p.pad_sec,
        baseText: item.base_text,
        flushedText: p.text,
        refText,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 2. 提交边界首词保留率探针（Post-Commit First-Word Retention Auditor）
// ---------------------------------------------------------------------------
// 源自 TinyASR #30：上一句 commit 后，窗口过滤或 preRoll 清空误删下一句开头的第一个词/字。

function auditPostCommitFirstWord(transition) {
  const boundaryId = String(transition && transition.boundaryId || '');
  const lang = String(transition && transition.lang || '');
  const nextRef = String(transition && transition.nextRef || '');
  const nextHyp = String(transition && transition.nextHyp || '');
  const prevHyp = transition && transition.prevHyp != null ? String(transition.prevHyp) : '';

  const refUnits = tokenizeScriptUnits(nextRef, lang);
  const hypUnits = tokenizeScriptUnits(nextHyp, lang);

  if (refUnits.length === 0) {
    return {
      boundaryId,
      lang,
      retained: true,
      status: 'skip_empty_ref',
      expectedFirstUnit: '',
      observedFirstUnit: hypUnits[0] || '',
      swallowedIntoPrev: false,
    };
  }

  const expectedFirst = refUnits[0];
  if (hypUnits.length === 0) {
    return {
      boundaryId,
      lang,
      retained: false,
      status: 'utterance_empty',
      expectedFirstUnit: expectedFirst,
      observedFirstUnit: '',
      swallowedIntoPrev: false,
    };
  }

  const observedFirst = hypUnits[0];
  const isNonSpace = isNonSpaceUnit(expectedFirst);

  // 情况 A：首词/首字直接保留（精确匹配，或空格长词允许 <=1 字符微小拼写差异以免把拼写误差误报为丢词）
  if (observedFirst === expectedFirst) {
    return {
      boundaryId,
      lang,
      retained: true,
      status: 'retained',
      expectedFirstUnit: expectedFirst,
      observedFirstUnit: observedFirst,
      swallowedIntoPrev: false,
    };
  }
  if (!isNonSpace && expectedFirst.length >= 5 && editDistance(expectedFirst, observedFirst) <= 1) {
    return {
      boundaryId,
      lang,
      retained: true,
      status: 'retained_minor_spelling',
      expectedFirstUnit: expectedFirst,
      observedFirstUnit: observedFirst,
      swallowedIntoPrev: false,
    };
  }

  // 检查是否被上一句尾部吞并（swallowedIntoPrev）
  let swallowedIntoPrev = false;
  if (prevHyp) {
    const prevUnits = tokenizeScriptUnits(prevHyp, lang);
    if (prevUnits.length > 0 && prevUnits[prevUnits.length - 1] === expectedFirst) {
      swallowedIntoPrev = true;
    }
  }

  // 情况 B：典型丢首词 —— hypUnits[0] 精确对齐到 refUnits[1] 或 refUnits[2]（跳过了句首词）
  let skippedLeadingCount = 0;
  for (let skip = 1; skip <= Math.min(2, refUnits.length - 1); skip++) {
    if (unitsClose(refUnits[skip], observedFirst)) {
      skippedLeadingCount = skip;
      break;
    }
  }

  // 情况 C：即便只剩短句（2 词变 1 词，或首词被完全吃掉导致后续词顺移）亦判 first_word_dropped
  return {
    boundaryId,
    lang,
    retained: false,
    status: skippedLeadingCount > 0 ? 'first_word_dropped' : 'leading_mismatch_or_dropped',
    expectedFirstUnit: expectedFirst,
    observedFirstUnit: observedFirst,
    skippedLeadingCount,
    swallowedIntoPrev,
  };
}

function evaluatePostCommitRetentionSuite(transitions, opts) {
  const o = opts || {};
  const maxDropRatePct = typeof o.maxDropRatePct === 'number' ? o.maxDropRatePct : 0.0;
  const list = Array.isArray(transitions) ? transitions : [];
  const details = list.map(auditPostCommitFirstWord);
  const scored = details.filter((d) => d.status !== 'skip_empty_ref');
  const retainedCount = scored.filter((d) => d.retained).length;
  const droppedCount = scored.length - retainedCount;
  const dropRatePct = scored.length > 0 ? Number(((droppedCount / scored.length) * 100).toFixed(2)) : 0;
  const retentionRatePct = scored.length > 0 ? Number(((retainedCount / scored.length) * 100).toFixed(2)) : 100;

  return {
    boundary_count: scored.length,
    retained_count: retainedCount,
    dropped_count: droppedCount,
    first_word_drop_rate_pct: dropRatePct,
    first_word_retention_rate_pct: retentionRatePct,
    pass: dropRatePct <= maxDropRatePct,
    failures: scored.filter((d) => !d.retained),
    details,
  };
}

module.exports = {
  PHANTOM_TAIL_PATTERNS,
  normalizeLocaleText,
  tokenizeScriptUnits,
  auditTrailingSilenceFlush,
  evaluateTrailingSilenceSuite,
  flattenNativeTailReport,
  auditPostCommitFirstWord,
  evaluatePostCommitRetentionSuite,
};
