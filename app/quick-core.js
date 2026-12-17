// app/quick-core.js — 「交来的文字」这一种来源的纯逻辑（docs/domain-design.md §2.6；模块表里的 HandoffCore）。
// 没有 DOM、没有存储、没有网络 —— 全部可在 vm 里测。面板页（src/app/quick-model.js，原 app/quick.js）与之后的原生接线只调这里。
(function (root) {
  'use strict';

  const MAX_CAPTURE_CHARS = 2000;      // 超过照翻、不进复习库（与 AppHandoff.MAX_CHARS 同值，测试钉住）
  const MAX_UNIT_CHARS = 1200;         // 长文按段切；一段再长就在句末切（同文档翻译 §2.5 的每段上限）
  const VIAS = ['system', 'select', 'input', 'shot', 'service'];

  // ── 目标语言（§2.6 规则 1）────────────────────────────────────────────────
  // 系统与宿主 App 都不告诉我们语种。原文已经是目标语言 ⇒ 反向（中↔英），而不是回一句「无需翻译」。
  // isAlready 由调用方注入（生产里是 TranslationCore.isAlreadyTargetLanguage —— 它只在目标语言的文字系统
  // 能单独判定时才说「是」；拉丁字母的目标语言判不出 ⇒ 照常翻译，不为判语种多发一次请求）。
  function chooseTarget(text, target, isAlready) {
    const t = String(target || 'zh-CN');
    if (typeof isAlready === 'function' && isAlready(text, t)) {
      return { lang: /^en\b/i.test(t) ? 'zh-CN' : 'en', reversed: true, from: t };
    }
    return { lang: t, reversed: false, from: '' };
  }

  // ── 零权限路径的三个陷阱（§2.6 规则 4）────────────────────────────────────
  // clip: { text, concealed, types }；last: 上一次交来的文字。返回 { kind, text }：
  //   'concealed' 带隐藏 / 临时标记（密码管理器打的）—— 不读、不发、不存。硬规则，不是设置项。
  //   'empty'     空，或不是文字
  //   'same'      与上一次完全相同 —— 多半是忘了 ⌘C；显示上次的结果，不重发请求
  //   'ok'
  function classifyClipboard(clip, last) {
    const c = clip || {};
    if (c.concealed) return { kind: 'concealed', text: '' };
    const text = typeof c.text === 'string' ? c.text.trim() : '';
    if (!text) return { kind: 'empty', text: '' };
    if (c.own && typeof last === 'string' && last.trim()) return { kind: 'same', text: last.trim() };
    if (typeof last === 'string' && last.trim() === text) return { kind: 'same', text };
    return { kind: 'ok', text };
  }

  // 「没有可翻译的文字」：只有空白、数字与符号。
  function hasLetters(text) { return /\p{Letter}/u.test(String(text || '')); }

  // ── 长文：按段切，段内过长在句末切 ─────────────────────────────────────────
  function splitUnits(text, maxChars) {
    const cap = maxChars || MAX_UNIT_CHARS;
    const out = [];
    for (const para of String(text || '').split(/\n\s*\n|\r\n\s*\r\n/)) {
      let p = para.replace(/\s*\n\s*/g, ' ').trim();
      while (p.length > cap) {
        const head = p.slice(0, cap);
        // 最后一个句末标点；找不到就退到最后一个空白；再找不到只能硬切
        const m = head.match(/^[\s\S]*[\p{Sentence_Terminal}]["'”’）)]?\s*/u);
        let cut = m && m[0].length > cap * 0.4 ? m[0].length : head.lastIndexOf(' ');
        if (cut <= 0) cut = cap;
        out.push(p.slice(0, cut).trim()); p = p.slice(cut).trim();
      }
      if (p) out.push(p);
    }
    return out;
  }

  // ── 截图识别：行框 → 阅读顺序的段落 ────────────────────────────────────────
  // lines: [{ text, box: {x, y, w, h} }]，坐标归一化到 0–1、原点在左上（原生侧换算好再交过来）。
  // 同一行的判据是纵向中心相差不到半个行高；行距大于 0.8 个行高 ⇒ 另起一段。CJK 行之间不加空格。
  // 双栏排版（学术论文 / 报纸）先按纵缝分栏、逐栏自上而下拼段，多列表格与窄键值表保持同行顺序。
  function assembleLines(lines) {
    const ls = (lines || []).filter((l) => l && typeof l.text === 'string' && l.text.trim() && l.box)
      .map((l) => {
        const x = Number(l.box.x) || 0;
        const y = Number(l.box.y) || 0;
        const w = Number(l.box.w) || 0;
        const h = Number(l.box.h) || 0.02;
        return { text: l.text.trim(), x, y, w, h, r: x + w, b: y + h, yc: y + h / 2 };
      });
    if (!ls.length) return '';

    const cjkEnd = (s) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}，。、！？：；）」』]$/u.test(s);
    const cjkStart = (s) => /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}（「『]/u.test(s);

    function groupRows(items) {
      const sorted = items.slice().sort((a, b) => (a.y - b.y) || (a.x - b.x));
      const rows = [];
      for (const it of sorted) {
        const last = rows[rows.length - 1];
        if (last && Math.abs(last.yc - it.yc) < Math.min(last.h, it.h) / 2) {
          last.items.push(it);
          last.h = Math.max(last.h, it.h);
          last.yc = last.items.reduce((s, o) => s + o.yc, 0) / last.items.length;
        } else {
          rows.push({ yc: it.yc, h: it.h, items: [it] });
        }
      }
      for (const r of rows) r.items.sort((a, b) => a.x - b.x);
      return rows;
    }

    function assembleBand(items) {
      if (!items.length) return '';
      const ordered = [];
      for (const r of groupRows(items)) ordered.push(...r.items);
      let out = ordered[0].text;
      for (let i = 1; i < ordered.length; i++) {
        const prev = ordered[i - 1], cur = ordered[i];
        const sameRow = Math.abs(prev.yc - cur.yc) < Math.min(prev.h, cur.h) / 2;
        const gap = cur.y - (prev.y + prev.h);
        if (!sameRow && gap > 0.8 * Math.max(prev.h, cur.h)) { out += '\n\n' + cur.text; continue; }
        out += (cjkEnd(out) && cjkStart(cur.text) ? '' : ' ') + cur.text;
      }
      return out;
    }

    function p75(xs) {
      const s = xs.slice().sort((a, b) => a - b);
      return s[Math.min(s.length - 1, Math.floor((s.length - 1) * 0.75))] || 0;
    }

    function detectTwoColumns(items) {
      if (items.length < 6) return null;
      let minX = Infinity, maxR = -Infinity;
      for (const it of items) { if (it.x < minX) minX = it.x; if (it.r > maxR) maxR = it.r; }
      const span = maxR - minX;
      if (span <= 0.2) return null;
      const body = items.filter((it) => it.w <= span * 0.58);
      if (body.length < 6) return null;
      const hs = items.map((it) => it.h).sort((a, b) => a - b);
      const medianH = hs[Math.floor(hs.length / 2)] || 0.02;
      const loX = minX + span * 0.30;
      const hiX = minX + span * 0.70;
      const cands = [];
      for (const it of body) if (it.r >= loX && it.r <= hiX) cands.push(it.r + 0.0005);

      let best = null;
      for (const splitX of cands) {
        const left = [];
        const right = [];
        let bodyCross = 0;
        for (const it of body) {
          if (it.r <= splitX) left.push(it);
          else if (it.x >= splitX) right.push(it);
          else bodyCross++;
        }
        if (bodyCross > 0 || left.length < 3 || right.length < 3) continue;
        let leftMaxR = -Infinity, rightMinX = Infinity;
        let lMinY = Infinity, lMaxB = -Infinity, rMinY = Infinity, rMaxB = -Infinity;
        for (const it of left) {
          if (it.r > leftMaxR) leftMaxR = it.r;
          if (it.y < lMinY) lMinY = it.y;
          if (it.b > lMaxB) lMaxB = it.b;
        }
        for (const it of right) {
          if (it.x < rightMinX) rightMinX = it.x;
          if (it.y < rMinY) rMinY = it.y;
          if (it.b > rMaxB) rMaxB = it.b;
        }
        const gutter = rightMinX - leftMaxR;
        if (gutter < span * 0.015 || gutter > span * 0.35) continue;
        const overlapTop = Math.max(lMinY, rMinY);
        const overlapBot = Math.min(lMaxB, rMaxB);
        if (!(overlapBot > overlapTop)) continue;
        const leftIn = left.filter((it) => it.b >= overlapTop - medianH && it.y <= overlapBot + medianH);
        const rightIn = right.filter((it) => it.b >= overlapTop - medianH && it.y <= overlapBot + medianH);
        if (leftIn.length < 2 || rightIn.length < 2) continue;

        // Reject 3+ column tables: neither half should have >= 2 rows with horizontally separated cells.
        const countMultiRows = (arr) => {
          let n = 0;
          for (const row of groupRows(arr)) {
            if (row.items.length < 2) continue;
            for (let i = 1; i < row.items.length; i++) {
              if (row.items[i].x - row.items[i - 1].r >= span * 0.015) { n++; break; }
            }
          }
          return n;
        };
        if (countMultiRows(leftIn) >= 2 || countMultiRows(rightIn) >= 2) continue;

        // Reject narrow 2-column key-value tables: both columns must carry wrapped prose width.
        if (p75(leftIn.map((it) => it.w)) < span * 0.22 || p75(rightIn.map((it) => it.w)) < span * 0.22) continue;

        const midX = (leftMaxR + rightMinX) / 2;
        const score = gutter - Math.abs(midX - (minX + span * 0.5)) * 0.1;
        if (!best || score > best.score) {
          best = { splitX: midX, leftMaxR, rightMinX, overlapTop, medianH, score };
        }
      }
      return best;
    }

    const split = detectTwoColumns(ls);
    if (!split) return assembleBand(ls);

    const above = [];
    const rest = [];
    for (const it of ls) {
      if (it.b < split.overlapTop - split.medianH * 0.3) above.push(it);
      else rest.push(it);
    }

    const spanning = rest.filter((it) => it.x < split.leftMaxR && it.r > split.rightMinX)
      .sort((a, b) => a.y - b.y);
    const nonSpan = rest.filter((it) => !(it.x < split.leftMaxR && it.r > split.rightMinX));
    const parts = [];
    if (above.length) parts.push(assembleBand(above));

    const emitCols = (band) => {
      const lCol = band.filter((it) => it.r <= split.splitX);
      const rCol = band.filter((it) => it.x >= split.splitX);
      if (lCol.length) parts.push(assembleBand(lCol));
      if (rCol.length) parts.push(assembleBand(rCol));
    };

    if (!spanning.length) {
      emitCols(nonSpan);
    } else {
      let lo = -Infinity;
      for (const sp of spanning) {
        emitCols(nonSpan.filter((it) => it.yc > lo && it.yc < sp.yc));
        parts.push(assembleBand([sp]));
        lo = sp.yc;
      }
      emitCols(nonSpan.filter((it) => it.yc > lo));
    }

    return parts.filter(Boolean).join('\n\n');
  }

  // 这句进不进复习库（面板底栏要当场告诉用户；真正的门在 AppHandoff，这里只是同一判据的前置显示）。
  //   'saved' | 'off'（采集关着）| 'long'（太长）| ''（没翻成 / 译文等于原文：不显示任何状态）
  function captureState(text, tr, captureOn) {
    if (!tr || !String(tr).trim() || String(tr).trim() === String(text).trim()) return '';
    if (String(text).length > MAX_CAPTURE_CHARS) return 'long';
    return captureOn ? 'saved' : 'off';
  }

  const api = { MAX_CAPTURE_CHARS, MAX_UNIT_CHARS, VIAS, chooseTarget, classifyClipboard, hasLetters, splitUnits, assembleLines, captureState };
  root.HandoffCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
