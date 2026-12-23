'use strict';
// eval/bench/lib/phonetic-hotword-guard.js — BEL-509 纯本地音近动态微热词 + 同音/数字/版本号硬锁守卫
//
// 隐私与治理不变量（BEL-509）：
//   1. 100% 本地离线纯函数，零网络请求、零遥测写入、零云端上报。
//   2. 仅作离线评测与候选安全过滤库，不直接修改 AsrSource 管道（接入主管道前须先过 docs/domain-design.md §2.4 审定）。
//   3. 硬锁门禁（延续 BEL-468 "$600→$500" 教训与 BEL-509 "queen cloud→QwenCloud" 实测）：
//      - 任何包含数字 / 货币 / 百分比 / 版本号（v2 / v3 / 1.25）的片段永久拒绝音近改写；
//      - 命中同音互斥黑名单（如 deep sea vs DeepSeek、queen cloud vs QwenCloud、poker vs Pokka）永久拒绝改写；
//      - 仅在音近匹配分达到阈值且长度/词数约束满足时返回 Top-K 动态候选。

const NUMERIC_OR_VERSION_RE = /\d|[$€£¥₩฿%]|\bv\d+(?:\.\d+)?\b/i;

// 轻量英文音近规范化（无外部依赖，纯确定性音素骨架，覆盖 BEL-509 实测正负样本）
function phoneticSkeletonEn(phrase) {
  const s = String(phrase || '').toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  let compact = s.replace(/\s+/g, '');
  // 常见英语同音拼写折叠（ph→f, ck→k, qu/qw→kw, x→ks, ee/ea→i, oo→u, silent e, double letters）
  compact = compact
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/q[uw]/g, 'kw')
    .replace(/q/g, 'k')
    .replace(/x/g, 'ks')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k')
    .replace(/ee|ea/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/y/g, 'i')
    .replace(/h(?=[aeiou])/g, '')
    .replace(/(.)\1+/g, '$1');
  if (compact.length > 3 && compact.endsWith('e')) compact = compact.slice(0, -1);
  return compact;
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

function phoneticSimilarity(a, b) {
  const sa = phoneticSkeletonEn(a);
  const sb = phoneticSkeletonEn(b);
  if (!sa || !sb) return 0;
  if (sa === sb) return 1.0;
  const maxLen = Math.max(sa.length, sb.length);
  return Number((1 - editDistance(sa, sb) / maxLen).toFixed(3));
}

// 中文拼音硬隔离表支持：同音/近音词对若在互斥黑名单内（如 "期权" vs "弃权"、"深蓝" vs "深澜"），必须硬拦截。
function isHardLockedSpan(span, candidate, opts) {
  const o = opts || {};
  const raw = String(span || '').trim();
  const cand = String(candidate || '').trim();
  if (!raw || !cand) return { locked: true, reason: 'empty' };
  if (NUMERIC_OR_VERSION_RE.test(raw) || NUMERIC_OR_VERSION_RE.test(cand)) {
    return { locked: true, reason: 'numeric_currency_version_lock' };
  }
  const blocklist = o.homophoneBlocklist || {};
  const key = raw.toLowerCase().replace(/\s+/g, ' ');
  const blockedTargets = blocklist[key];
  if (Array.isArray(blockedTargets)) {
    const lcCand = cand.toLowerCase();
    if (blockedTargets.some((t) => String(t).toLowerCase() === lcCand || t === '*')) {
      return { locked: true, reason: 'competitor_homophone_lock' };
    }
  }
  return { locked: false, reason: null };
}

// 从本地热词表中按流式草稿召回 Top-K（默认 ≤5）安全候选，并在受控模式下应用替换与审计记录。
function applyPhoneticMicroHotwords(text, glossary, opts) {
  const o = opts || {};
  const threshold = typeof o.threshold === 'number' ? o.threshold : 0.78;
  const maxCandidates = typeof o.maxCandidates === 'number' ? o.maxCandidates : 5;
  const src = String(text || '');
  const terms = Array.isArray(glossary) ? glossary.filter(Boolean) : [];
  if (!src.trim() || !terms.length) {
    return { text: src, accepted: [], vetoed: [], recalled: [] };
  }

  // 按词界切片（保留原始空白与标点），扫描 1–3 词窗口匹配热词表
  const tokenRe = /[A-Za-z0-9$€£¥₩฿.%]+|[\u4e00-\u9fff]+/g;
  const matches = [];
  let m;
  while ((m = tokenRe.exec(src)) !== null) {
    matches.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  }

  const accepted = [];
  const vetoed = [];
  const recalledSet = new Set();
  const replacements = [];
  const pyMap = o.zhPinyinMap || {};
  const zhTerms = terms.filter((t) => /[\u4e00-\u9fff]/.test(t));

  for (let i = 0; i < matches.length; i++) {
    // 连续汉字片段无空格分词：按词典词长（2–4 字）滑动扫描同音候选并过硬锁。
    if (/^[\u4e00-\u9fff]+$/.test(matches[i].text) && zhTerms.length) {
      const run = matches[i].text;
      const baseOff = matches[i].start;
      for (let pos = 0; pos < run.length; pos++) {
        let zhBest = null;
        for (let len = 4; len >= 2; len--) {
          if (pos + len > run.length) continue;
          const sub = run.slice(pos, pos + len);
          const pySub = pyMap[sub];
          if (!pySub) continue;
          for (const term of zhTerms) {
            if (sub === term) continue;
            if (pyMap[term] && pyMap[term] === pySub) {
              zhBest = { start: baseOff + pos, end: baseOff + pos + len, old: sub, new: term, score: 1.0, len };
              break;
            }
          }
          if (zhBest) break;
        }
        if (!zhBest) continue;
        const lock = isHardLockedSpan(zhBest.old, zhBest.new, o);
        if (lock.locked) {
          vetoed.push({ old: zhBest.old, new: zhBest.new, score: zhBest.score, reason: lock.reason });
          pos += zhBest.len - 1;
          continue;
        }
        if (recalledSet.size >= maxCandidates && !recalledSet.has(zhBest.new)) continue;
        recalledSet.add(zhBest.new);
        replacements.push(zhBest);
        accepted.push({ old: zhBest.old, new: zhBest.new, score: zhBest.score });
        pos += zhBest.len - 1;
      }
      continue;
    }

    let best = null;
    for (let win = 3; win >= 1; win--) {
      if (i + win > matches.length) continue;
      // 窗口内相邻词之间不能跨句末标点
      const start = matches[i].start;
      const end = matches[i + win - 1].end;
      const span = src.slice(start, end);
      if (/[.,!?;:，。！？；：]/.test(span)) continue;
      for (const term of terms) {
        if (span === term || span.toLowerCase() === term.toLowerCase()) continue;
        if (/[\u4e00-\u9fff]/.test(span) || /[\u4e00-\u9fff]/.test(term)) continue;
        // 单词极短（≤3 字母）禁止盲目跨词匹配防误伤
        if (span.replace(/\s+/g, '').length <= 3) continue;
        const score = phoneticSimilarity(span, term);
        if (score >= threshold && (!best || score > best.score)) {
          best = { start, end, old: span, new: term, score, win };
        }
      }
    }
    if (!best) continue;
    const lock = isHardLockedSpan(best.old, best.new, o);
    if (lock.locked) {
      vetoed.push({ old: best.old, new: best.new, score: best.score, reason: lock.reason });
      continue;
    }
    if (recalledSet.size >= maxCandidates && !recalledSet.has(best.new)) continue;
    recalledSet.add(best.new);
    replacements.push(best);
    accepted.push({ old: best.old, new: best.new, score: best.score });
    i += best.win - 1;
  }

  let out = src;
  for (let k = replacements.length - 1; k >= 0; k--) {
    const r = replacements[k];
    out = out.slice(0, r.start) + r.new + out.slice(r.end);
  }
  return {
    text: out,
    accepted,
    vetoed,
    recalled: Array.from(recalledSet),
  };
}

module.exports = {
  NUMERIC_OR_VERSION_RE,
  phoneticSkeletonEn,
  phoneticSimilarity,
  isHardLockedSpan,
  applyPhoneticMicroHotwords,
};
