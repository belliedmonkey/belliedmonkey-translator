// src/shared/doc-export-drawer.js — Variant B local bilingual export drawer (BEL-435).
//
// Shared by BOTH Extension (learn/docs.html) and Host App (#app-docs).
// Breakpoint: @media (min-width: 720px)
//   - Narrow (<720px): bottom sheet with grabber, scrollable body, sticky full-width CTA (>=44pt)
//   - Wide (>=720px): right slide-over drawer keeping document visible on left (>=44pt touch targets;
//     hover accents strictly gated by @media (hover: hover) and (pointer: fine))
// Accessibility: uses acquireModalInert(overlay) for WKWebView sibling inertion.
import { acquireModalInert } from './modal-inert.js';

const STYLE = `
  .docv-exp-ov {
    position: fixed;
    inset: 0;
    z-index: 1200;
    background: rgba(32, 30, 29, 0.44);
    display: flex;
    align-items: flex-end;
    justify-content: center;
  }
  .docv-exp-panel {
    position: relative;
    width: 100%;
    max-height: 88vh;
    background: var(--card-bg, #ffffff);
    color: var(--text, #201e1d);
    border: 1px solid var(--border, #dcd3c4);
    border-bottom: 0;
    border-radius: 24px 24px 0 0;
    box-shadow: 0 20px 48px rgba(32, 30, 29, 0.34);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .docv-exp-grab {
    width: 38px;
    height: 4px;
    border-radius: 999px;
    background: var(--border, #dcd3c4);
    margin: 8px auto 0;
    flex: none;
  }
  .docv-exp-hd {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 16px 10px;
    border-bottom: 1px solid var(--border, #dcd3c4);
    flex: none;
  }
  .docv-exp-hd h2 {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    color: var(--text, #201e1d);
  }
  .docv-exp-close {
    width: 44px;
    height: 44px;
    min-width: 44px;
    min-height: 44px;
    padding: 0;
    border-radius: 999px;
    border: 1px solid var(--border, #dcd3c4);
    background: var(--section-bg, #f9f4ed);
    color: var(--text, #201e1d);
    font-size: 20px;
    line-height: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }
  .docv-exp-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .docv-exp-sec {
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .docv-exp-sec-hd {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 12.5px;
    font-weight: 700;
    color: var(--text-secondary, #6a6255);
  }
  .docv-exp-sec-meta {
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .docv-exp-fmt-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }
  .docv-exp-fmt-card {
    text-align: left;
    padding: 11px;
    border-radius: 16px;
    border: 1.5px solid var(--border, #dcd3c4);
    background: var(--section-bg, #f9f4ed);
    color: var(--text, #201e1d);
    display: flex;
    flex-direction: column;
    gap: 7px;
    min-height: 48px;
    cursor: pointer;
    font: inherit;
    width: 100%;
  }
  .docv-exp-fmt-card[aria-pressed="true"] {
    border-color: var(--accent, #ac6231);
    background: var(--card-bg, #ffffff);
    box-shadow: inset 0 0 0 1px var(--accent, #ac6231);
  }
  .docv-exp-fmt-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .docv-exp-fmt-title {
    font-weight: 700;
    font-size: 14px;
    color: var(--text, #201e1d);
  }
  .docv-exp-ext {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: 6px;
    background: var(--accent-track, #ffe1d0);
    color: var(--accent-deep, #8c491a);
  }
  .docv-exp-wire {
    background: var(--card-bg, #ffffff);
    border: 1px solid var(--border, #dcd3c4);
    border-radius: 8px;
    padding: 7px 8px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .docv-exp-wline {
    height: 5px;
    border-radius: 3px;
    background: var(--border, #dcd3c4);
    width: 72%;
  }
  .docv-exp-wline.tr {
    background: var(--sage, #728157);
    width: 88%;
  }
  .docv-exp-wtbl {
    display: grid;
    grid-template-columns: 1fr 1fr 1fr;
    gap: 2px;
    margin-top: 2px;
  }
  .docv-exp-wtbl span {
    height: 9px;
    border-radius: 2px;
    background: var(--section-bg, #f9f4ed);
    border: 1px solid var(--border, #dcd3c4);
  }
  .docv-exp-wtbl span.span2 {
    grid-column: span 2;
    background: var(--sage-light, #e1eecc);
  }
  .docv-exp-fmt-desc {
    font-size: 12px;
    color: var(--text-secondary, #6a6255);
    line-height: 1.45;
  }
  .docv-exp-banner {
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--section-bg, #f9f4ed);
    border: 1.5px solid var(--accent, #ac6231);
    border-left-width: 4px;
    font-size: 12.5px;
    line-height: 1.5;
    color: var(--text, #201e1d);
    margin: 0;
  }
  .docv-exp-banner.ok {
    border-color: var(--sage, #728157);
    color: var(--sage-text, #3d472b);
  }
  .docv-exp-radios {
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .docv-exp-radio {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    min-height: 46px;
    padding: 9px 12px;
    border-radius: 12px;
    border: 1.5px solid var(--border, #dcd3c4);
    background: var(--section-bg, #f9f4ed);
    color: var(--text, #201e1d);
    text-align: left;
    width: 100%;
    cursor: pointer;
    font: inherit;
  }
  .docv-exp-radio[aria-checked="true"] {
    border-color: var(--accent, #ac6231);
    background: var(--card-bg, #ffffff);
    box-shadow: inset 0 0 0 1px var(--accent, #ac6231);
  }
  .docv-exp-radio:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .docv-exp-dot {
    flex: none;
    width: 18px;
    height: 18px;
    margin-top: 2px;
    border-radius: 50%;
    border: 2px solid var(--border, #dcd3c4);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .docv-exp-radio[aria-checked="true"] .docv-exp-dot {
    border-color: var(--accent, #ac6231);
  }
  .docv-exp-radio[aria-checked="true"] .docv-exp-dot::after {
    content: "";
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--accent, #ac6231);
  }
  .docv-exp-rtxt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .docv-exp-rhead {
    font-size: 13.5px;
    font-weight: 600;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    color: var(--text, #201e1d);
  }
  .docv-exp-rdesc {
    font-size: 12px;
    color: var(--text-secondary, #6a6255);
    line-height: 1.45;
    text-wrap: pretty;
  }
  .docv-exp-tag {
    font-size: 11px;
    font-weight: 700;
    padding: 1px 7px;
    border-radius: 999px;
    background: var(--sage-light, #e1eecc);
    color: var(--sage-text, #3d472b);
  }
  .docv-exp-seg {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .docv-exp-seg-btn {
    min-height: 44px;
    padding: 8px 10px;
    border-radius: 12px;
    border: 1.5px solid var(--border, #dcd3c4);
    background: var(--section-bg, #f9f4ed);
    color: var(--text, #201e1d);
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    text-align: center;
    text-wrap: balance;
    width: 100%;
  }
  .docv-exp-seg-btn[aria-pressed="true"] {
    border-color: var(--accent, #ac6231);
    background: var(--card-bg, #ffffff);
    color: var(--accent-deep, #8c491a);
    box-shadow: inset 0 0 0 1px var(--accent, #ac6231);
  }
  .docv-exp-seg-btn:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .docv-exp-note {
    font-size: 12px;
    line-height: 1.45;
    color: var(--text-secondary, #6a6255);
    margin: 0;
  }
  .docv-exp-boundary {
    font-size: 12px;
    line-height: 1.45;
    color: var(--text-secondary, #6a6255);
    padding: 9px 11px;
    border-radius: 10px;
    background: var(--section-bg, #f9f4ed);
    border: 1px dashed var(--border, #dcd3c4);
    margin: 0;
  }
  .docv-exp-progress {
    padding: 11px 12px;
    border-radius: 12px;
    background: var(--section-bg, #f9f4ed);
    border: 1.5px solid var(--accent, #ac6231);
    color: var(--accent-deep, #8c491a);
    font-size: 13px;
    font-weight: 600;
  }
  .docv-exp-error {
    padding: 11px 12px;
    border-radius: 12px;
    background: var(--section-bg, #f9f4ed);
    border: 1.5px solid var(--danger, #b3261e);
    color: var(--danger, #b3261e);
    display: flex;
    flex-direction: column;
    gap: 8px;
    font-size: 12.5px;
    line-height: 1.45;
  }
  .docv-exp-error-acts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .docv-exp-err-btn {
    min-height: 44px;
    padding: 0 14px;
    border-radius: 999px;
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    width: auto;
  }
  .docv-exp-err-retry {
    border: 0;
    background: var(--danger, #b3261e);
    color: #ffffff;
  }
  .docv-exp-err-alt {
    border: 1.5px solid var(--border, #dcd3c4);
    background: var(--card-bg, #ffffff);
    color: var(--text, #201e1d);
  }
  .docv-exp-ft {
    position: relative;
    flex: none;
    padding: 10px 16px 14px;
    border-top: 1px solid var(--border, #dcd3c4);
    background: var(--card-bg, #ffffff);
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .docv-exp-panel[data-more-below="1"] .docv-exp-ft::before {
    content: "";
    position: absolute;
    left: 0;
    right: 0;
    top: -25px;
    height: 24px;
    pointer-events: none;
    background: linear-gradient(to bottom, transparent, var(--card-bg, #ffffff));
  }
  .docv-exp-ft-row {
    display: flex;
    flex-direction: column-reverse;
    gap: 8px;
  }
  .docv-exp-primary {
    min-height: 48px;
    padding: 0 18px;
    border-radius: 999px;
    border: 0;
    background: var(--cta-bg, var(--accent, #ac6231));
    color: var(--cta-fg, #ffffff);
    font: inherit;
    font-size: 14.5px;
    font-weight: 700;
    cursor: pointer;
    box-shadow: var(--shadow-sm, 0 1px 2px rgba(46, 43, 37, 0.14));
    width: 100%;
  }
  .docv-exp-primary:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .docv-exp-secondary {
    min-height: 48px;
    padding: 0 16px;
    border-radius: 999px;
    border: 1.5px solid var(--border, #dcd3c4);
    background: var(--card-bg, #ffffff);
    color: var(--text, #201e1d);
    font: inherit;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
    width: 100%;
  }
  .docv-exp-secondary:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .docv-exp-foot-note {
    margin: 0;
    font-size: 11.5px;
    color: var(--text-secondary, #6a6255);
    text-align: center;
  }
  @media (min-width: 720px) {
    .docv-exp-ov {
      align-items: stretch;
      justify-content: flex-end;
    }
    .docv-exp-panel {
      width: 432px;
      max-width: 92vw;
      max-height: 100vh;
      height: 100%;
      border-right: 0;
      border-top: 0;
      border-bottom: 0;
      border-radius: 22px 0 0 22px;
    }
    .docv-exp-grab {
      display: none;
    }
    .docv-exp-ft-row {
      flex-direction: row;
      align-items: center;
    }
    .docv-exp-secondary {
      width: auto;
      flex: 0 0 auto;
    }
    .docv-exp-primary {
      flex: 1;
      width: auto;
    }
  }
  @media (hover: hover) and (pointer: fine) {
    .docv-exp-close:hover:not(:disabled),
    .docv-exp-fmt-card:hover:not(:disabled),
    .docv-exp-radio:hover:not(:disabled),
    .docv-exp-seg-btn:hover:not(:disabled),
    .docv-exp-secondary:hover:not(:disabled),
    .docv-exp-err-alt:hover:not(:disabled) {
      border-color: var(--accent, #ac6231);
    }
    .docv-exp-primary:hover:not(:disabled) {
      background: var(--accent-hover, #8c491a);
      color: #ffffff;
    }
  }
`;

function injectStyle(doc) {
  if (!doc || !doc.head) return;
  if (doc.getElementById && doc.getElementById('docv-export-style')) return;
  const s = doc.createElement('style');
  s.id = 'docv-export-style';
  s.textContent = STYLE;
  doc.head.appendChild(s);
}

function fill(tmpl, vars) {
  let out = String(tmpl || '');
  for (const [k, v] of Object.entries(vars || {})) {
    out = out.split('{' + k + '}').join(String(v == null ? '' : v));
  }
  return out;
}

function open(opts) {
  const o = opts || {};
  const doc = o.doc || (typeof document !== 'undefined' ? document : null);
  if (!doc || !doc.body) return { close() {} };
  injectStyle(doc);

  // Close any stale overlay first so two drawers never stack
  const prev = doc.getElementById && doc.getElementById('docv-export-overlay');
  if (prev && prev.remove) prev.remove();

  const t = o.t || ((_k, fb) => fb);
  const el = (tag, cls, txt) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (txt != null) n.textContent = txt;
    return n;
  };

  const total = Math.max(1, Number(o.totalPages) || 1);
  const translatedPages = Array.isArray(o.translatedPages) ? o.translatedPages.slice() : [];
  const doneCount = translatedPages.length;
  const isPartial = doneCount < total;
  const ranges = typeof o.formatPageRanges === 'function' ? o.formatPageRanges(translatedPages) : '';

  const st = {
    format: 'docx',
    scope: (isPartial && doneCount > 0) ? 'translated' : 'all',
    mode: 'bilingual',
    htmlLayout: 'stacked',
    busy: false,
    error: '',
  };

  const overlay = el('div', 'docv-exp-ov');
  overlay.id = 'docv-export-overlay';
  const panel = el('div', 'docv-exp-panel');
  panel.id = 'docv-export-panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-labelledby', 'docv-exp-title');

  const grab = el('div', 'docv-exp-grab');
  grab.setAttribute('aria-hidden', 'true');

  // Header
  const hd = el('div', 'docv-exp-hd');
  const titleEl = el('h2', '', t('doc_export_title', '导出双语对照文档'));
  titleEl.id = 'docv-exp-title';
  const closeBtn = el('button', 'docv-exp-close', '\u00d7');
  closeBtn.id = 'docv-exp-close';
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', t('doc_export_close', '关闭'));
  hd.append(titleEl, closeBtn);

  // Body
  const body = el('div', 'docv-exp-body');

  // ── Section 1: Format cards ──────────────────────────────────────────────
  const fmtSec = el('div', 'docv-exp-sec');
  const fmtHd = el('div', 'docv-exp-sec-hd');
  fmtHd.append(
    el('span', '', t('doc_export_sec_format', '1. 选择导出格式')),
    el('span', 'docv-exp-sec-meta', t('doc_export_local_badge', '纯本机离线生成 · 0 字节上传')),
  );
  const fmtGrid = el('div', 'docv-exp-fmt-grid');

  function makeWire(isHtml) {
    const w = el('div', 'docv-exp-wire');
    w.setAttribute('aria-hidden', 'true');
    w.append(el('span', 'docv-exp-wline'), el('span', 'docv-exp-wline tr'));
    const tbl = el('div', 'docv-exp-wtbl');
    if (isHtml) {
      tbl.append(el('span', 'span2'), el('span', ''), el('span', ''), el('span', ''), el('span', ''));
    } else {
      tbl.append(el('span', ''), el('span', 'span2'), el('span', ''), el('span', ''), el('span', ''));
    }
    w.append(tbl);
    return w;
  }

  function makeFmtCard(id, titleText, extText, descText, isHtml) {
    const btn = el('button', 'docv-exp-fmt-card');
    btn.id = id;
    btn.type = 'button';
    const top = el('div', 'docv-exp-fmt-top');
    top.append(el('span', 'docv-exp-fmt-title', titleText), el('span', 'docv-exp-ext', extText));
    btn.append(top, makeWire(isHtml), el('span', 'docv-exp-fmt-desc', descText));
    return btn;
  }

  const fmtDocxBtn = makeFmtCard(
    'docv-exp-fmt-docx',
    t('doc_export_fmt_docx', 'Word 文档'),
    '.docx',
    t('doc_export_fmt_docx_desc', '可二次编辑；保留标题、列表与合并单元格表格。'),
    false,
  );
  const fmtHtmlBtn = makeFmtCard(
    'docv-exp-fmt-html',
    t('doc_export_fmt_html', '离线对照网页'),
    '.html',
    t('doc_export_fmt_html_desc', '单文件离线打开；自适应深浅色，可浏览器打印 PDF。'),
    true,
  );
  fmtGrid.append(fmtDocxBtn, fmtHtmlBtn);
  fmtSec.append(fmtHd, fmtGrid);
  body.append(fmtSec);

  // ── Section 2: Scope (Option 1 — Rule 4 preserved, NO translate-all) ─────
  const scopeSec = el('div', 'docv-exp-sec');
  const scopeHd = el('div', 'docv-exp-sec-hd');
  scopeHd.append(
    el('span', '', t('doc_export_sec_scope', '2. 导出范围')),
    el('span', 'docv-exp-sec-meta', fill(t('doc_export_pages_summary', '共 {total} 页 · 已译 {done} 页'), { total, done: doneCount })),
  );
  scopeSec.append(scopeHd);

  let scopeTrBtn = null;
  let scopeAllBtn = null;
  if (isPartial) {
    const bannerTxt = doneCount > 0
      ? fill(t('doc_export_partial_banner', '当前仅译 {done}/{total} 页（第 {ranges} 页）：未译的 {rest} 页不会静默丢弃，请选择导出范围：'), {
        done: doneCount, total, ranges, rest: total - doneCount,
      })
      : fill(t('doc_export_none_banner', '当前尚未翻译任何页面（0/{total} 页）：可导出全篇原文（标注「尚未翻译」），或先翻阅页面后再导出。'), { total });
    scopeSec.append(el('p', 'docv-exp-banner', bannerTxt));

    const radios = el('div', 'docv-exp-radios');
    radios.setAttribute('role', 'radiogroup');
    radios.setAttribute('aria-label', t('doc_export_sec_scope', '2. 导出范围'));

    function makeRadio(id, headText, descText, badgeText) {
      const btn = el('button', 'docv-exp-radio');
      btn.id = id;
      btn.type = 'button';
      btn.setAttribute('role', 'radio');
      const dot = el('span', 'docv-exp-dot');
      dot.setAttribute('aria-hidden', 'true');
      const txt = el('span', 'docv-exp-rtxt');
      const rhead = el('span', 'docv-exp-rhead', headText);
      if (badgeText) rhead.append(el('span', 'docv-exp-tag', badgeText));
      txt.append(rhead, el('span', 'docv-exp-rdesc', descText));
      btn.append(dot, txt);
      return btn;
    }

    const trHead = doneCount > 0
      ? fill(t('doc_export_scope_translated', '仅导出已译 {done} 页（第 {ranges} 页）'), { done: doneCount, ranges })
      : t('doc_export_scope_translated_zero', '仅导出已译页（暂无已译页）');
    scopeTrBtn = makeRadio(
      'docv-exp-scope-translated',
      trHead,
      t('doc_export_scope_translated_desc', '即时零费用生成，仅包含已翻译的页面。'),
      doneCount > 0 ? t('doc_export_recommended', '推荐') : '',
    );
    scopeAllBtn = makeRadio(
      'docv-exp-scope-all',
      fill(t('doc_export_scope_all', '导出全篇 {total} 页（未译页保留原文）'), { total }),
      t('doc_export_scope_all_desc', '未译页保留原文并标注[尚未翻译]，不额外调用引擎。'),
      '',
    );
    radios.append(scopeTrBtn, scopeAllBtn);
    scopeSec.append(radios);
  } else {
    scopeSec.append(el('p', 'docv-exp-banner ok', fill(t('doc_export_full_banner', '全篇 {total}/{total} 页均已译完，将导出完整文档。'), { total })));
  }
  body.append(scopeSec);

  // ── Section 3: Bilingual content mode ────────────────────────────────────
  const modeSec = el('div', 'docv-exp-sec');
  const modeHd = el('div', 'docv-exp-sec-hd');
  modeHd.append(el('span', '', t('doc_export_sec_content', '3. 译文呈现')));
  const modeSeg = el('div', 'docv-exp-seg');
  const modeBiBtn = el('button', 'docv-exp-seg-btn', t('doc_export_mode_bilingual', '原文 + 译文对照'));
  modeBiBtn.id = 'docv-exp-mode-bilingual';
  modeBiBtn.type = 'button';
  const modeTrBtn = el('button', 'docv-exp-seg-btn', t('doc_export_mode_tr_only', '仅导出译文'));
  modeTrBtn.id = 'docv-exp-mode-tr-only';
  modeTrBtn.type = 'button';
  modeSeg.append(modeBiBtn, modeTrBtn);
  const trOnlyNote = el('p', 'docv-exp-note', t('doc_export_mode_tr_only_note', '注：未译段落仍会保留原文并标注 [尚未翻译]，不会静默丢弃。'));
  trOnlyNote.id = 'docv-exp-tr-only-note';
  trOnlyNote.hidden = true;
  modeSec.append(modeHd, modeSeg, trOnlyNote);
  body.append(modeSec);

  // ── Section 4: HTML layout switcher (Variant C absorbed) ─────────────────
  const layoutSec = el('div', 'docv-exp-sec');
  layoutSec.id = 'docv-exp-layout-sec';
  const layoutHd = el('div', 'docv-exp-sec-hd');
  layoutHd.append(el('span', '', t('doc_export_sec_layout', '4. 网页排版样式')));
  const layoutSeg = el('div', 'docv-exp-seg');
  const layoutStackedBtn = el('button', 'docv-exp-seg-btn', t('doc_export_layout_stacked', '上下对照'));
  layoutStackedBtn.id = 'docv-exp-layout-stacked';
  layoutStackedBtn.type = 'button';
  const layoutSplitBtn = el('button', 'docv-exp-seg-btn', t('doc_export_layout_split', '双栏对照（宽表转上下）'));
  layoutSplitBtn.id = 'docv-exp-layout-split';
  layoutSplitBtn.type = 'button';
  layoutSeg.append(layoutStackedBtn, layoutSplitBtn);
  layoutSec.append(layoutHd, layoutSeg);
  body.append(layoutSec);

  // ── Boundary note ────────────────────────────────────────────────────────
  const boundaryEl = el('p', 'docv-exp-boundary', t('doc_export_boundary', '结构化双语对照导出：保留标题、列表与合并单元格表格；不进行原 PDF 逐像素套版。'));
  body.append(boundaryEl);

  // ── Progress & Error panels ──────────────────────────────────────────────
  const progressEl = el('div', 'docv-exp-progress', t('doc_export_running', '正在本机生成导出文件…'));
  progressEl.id = 'docv-exp-progress';
  progressEl.hidden = true;
  body.append(progressEl);

  const errorEl = el('div', 'docv-exp-error');
  errorEl.id = 'docv-exp-error';
  errorEl.hidden = true;
  const errorTxt = el('div', '');
  errorTxt.id = 'docv-exp-error-txt';
  const errorActs = el('div', 'docv-exp-error-acts');
  const retryBtn = el('button', 'docv-exp-err-btn docv-exp-err-retry', t('doc_export_retry', '重试'));
  retryBtn.id = 'docv-exp-retry';
  retryBtn.type = 'button';
  const tryHtmlBtn = el('button', 'docv-exp-err-btn docv-exp-err-alt', t('doc_export_try_html', '改导出 .html'));
  tryHtmlBtn.id = 'docv-exp-try-html';
  tryHtmlBtn.type = 'button';
  errorActs.append(retryBtn, tryHtmlBtn);
  errorEl.append(errorTxt, errorActs);
  body.append(errorEl);

  // ── Sticky Footer ────────────────────────────────────────────────────────
  const ft = el('div', 'docv-exp-ft');
  const ftRow = el('div', 'docv-exp-ft-row');
  const cancelBtn = el('button', 'docv-exp-secondary', t('doc_export_cancel', '取消'));
  cancelBtn.id = 'docv-exp-cancel';
  cancelBtn.type = 'button';
  const submitBtn = el('button', 'docv-exp-primary');
  submitBtn.id = 'docv-exp-submit';
  submitBtn.type = 'button';
  ftRow.append(cancelBtn, submitBtn);
  const footNote = el('p', 'docv-exp-foot-note', o.hostKind === 'app'
    ? t('doc_export_foot_app', '本机生成后唤起系统保存或分享表单，不经过任何服务器。')
    : t('doc_export_foot_ext', '本机生成后直接保存，不经过任何服务器。'));
  ft.append(ftRow, footNote);

  panel.append(grab, hd, body, ft);
  overlay.append(panel);
  doc.body.appendChild(overlay);

  let closed = false;
  let releaseInert = null;
  function syncScrollCue() {
    if (closed) return;
    try {
      const sh = Number(body.scrollHeight) || 0;
      const ch = Number(body.clientHeight) || 0;
      const stTop = Number(body.scrollTop) || 0;
      const more = sh > ch + 4 && (stTop + ch) < (sh - 4);
      if (more) panel.setAttribute('data-more-below', '1');
      else panel.removeAttribute('data-more-below');
    } catch (_) {}
  }
  const win = doc && doc.defaultView;
  function close() {
    if (closed) return;
    closed = true;
    try { if (win && win.removeEventListener) win.removeEventListener('resize', syncScrollCue); } catch (_) {}
    if (releaseInert) { releaseInert(); releaseInert = null; }
    if (overlay.remove) overlay.remove();
    if (typeof o.onClose === 'function') o.onClose();
  }
  function tryClose() {
    if (st.busy) return;
    close();
  }

  releaseInert = acquireModalInert(overlay, {
    document: doc,
    trapTab: true,
    trapEl: panel,
    onEscape: tryClose,
  });

  function ctaLabel() {
    const partialScope = isPartial && st.scope === 'translated' && doneCount > 0;
    if (st.format === 'html') {
      return partialScope
        ? fill(t('doc_export_cta_html_partial', '导出对照网页 (.html)（第 {ranges} 页）'), { ranges })
        : fill(t('doc_export_cta_html_all', '导出对照网页 (.html)（全篇 {total} 页）'), { total });
    }
    return partialScope
      ? fill(t('doc_export_cta_docx_partial', '导出 Word (.docx)（第 {ranges} 页）'), { ranges })
      : fill(t('doc_export_cta_docx_all', '导出 Word (.docx)（全篇 {total} 页）'), { total });
  }

  function syncUi() {
    fmtDocxBtn.setAttribute('aria-pressed', String(st.format === 'docx'));
    fmtHtmlBtn.setAttribute('aria-pressed', String(st.format === 'html'));
    if (scopeTrBtn && scopeAllBtn) {
      scopeTrBtn.disabled = st.busy || doneCount === 0;
      scopeAllBtn.disabled = st.busy;
      scopeTrBtn.setAttribute('aria-checked', String(st.scope === 'translated'));
      scopeAllBtn.setAttribute('aria-checked', String(st.scope === 'all'));
    }
    modeBiBtn.setAttribute('aria-pressed', String(st.mode === 'bilingual'));
    modeTrBtn.setAttribute('aria-pressed', String(st.mode === 'tr-only'));
    trOnlyNote.hidden = !(st.mode === 'tr-only' && isPartial && st.scope === 'all');

    layoutSec.hidden = st.format !== 'html';
    layoutStackedBtn.setAttribute('aria-pressed', String(st.htmlLayout === 'stacked'));
    layoutSplitBtn.setAttribute('aria-pressed', String(st.htmlLayout === 'split'));
    const layoutDisabled = st.busy || st.mode === 'tr-only';
    layoutStackedBtn.disabled = layoutDisabled;
    layoutSplitBtn.disabled = layoutDisabled;

    fmtDocxBtn.disabled = st.busy;
    fmtHtmlBtn.disabled = st.busy;
    modeBiBtn.disabled = st.busy;
    modeTrBtn.disabled = st.busy;
    closeBtn.disabled = st.busy;
    cancelBtn.disabled = st.busy;
    submitBtn.disabled = st.busy;
    retryBtn.disabled = st.busy;
    tryHtmlBtn.disabled = st.busy;

    progressEl.hidden = !st.busy;
    errorEl.hidden = !st.error || st.busy;
    if (st.error) {
      errorTxt.textContent = fill(t('doc_export_failed', '导出失败：{reason}'), { reason: st.error });
      tryHtmlBtn.hidden = st.format !== 'docx';
    }
    submitBtn.textContent = st.busy ? t('doc_export_running', '正在本机生成导出文件…') : ctaLabel();
    if (win && typeof win.requestAnimationFrame === 'function') win.requestAnimationFrame(syncScrollCue);
    else syncScrollCue();
  }

  async function runExport() {
    if (st.busy) return;
    st.busy = true;
    st.error = '';
    body.addEventListener('scroll', syncScrollCue);
  try { if (win && win.addEventListener) win.addEventListener('resize', syncScrollCue); } catch (_) {}

  syncUi();
    let res;
    try {
      res = await o.onExport({
        format: st.format,
        scope: isPartial ? st.scope : 'all',
        mode: st.mode,
        htmlLayout: st.htmlLayout,
      });
    } catch (e) {
      res = { ok: false, canceled: false, message: (e && e.message) || String(e || 'error') };
    }
    if (closed) return;
    st.busy = false;
    if (res && res.ok) {
      close();
      if (typeof o.onDone === 'function') o.onDone(res);
      return;
    }
    if (res && res.canceled) {
      st.error = '';
      body.addEventListener('scroll', syncScrollCue);
  try { if (win && win.addEventListener) win.addEventListener('resize', syncScrollCue); } catch (_) {}

  syncUi();
      return;
    }
    st.error = (res && (res.message || res.code)) || 'unknown';
    body.addEventListener('scroll', syncScrollCue);
  try { if (win && win.addEventListener) win.addEventListener('resize', syncScrollCue); } catch (_) {}

  syncUi();
  }

  fmtDocxBtn.addEventListener('click', () => { st.format = 'docx'; st.error = ''; syncUi(); });
  fmtHtmlBtn.addEventListener('click', () => { st.format = 'html'; st.error = ''; syncUi(); });
  if (scopeTrBtn) scopeTrBtn.addEventListener('click', () => { if (doneCount > 0) { st.scope = 'translated'; st.error = ''; syncUi(); } });
  if (scopeAllBtn) scopeAllBtn.addEventListener('click', () => { st.scope = 'all'; st.error = ''; syncUi(); });
  modeBiBtn.addEventListener('click', () => { st.mode = 'bilingual'; st.error = ''; syncUi(); });
  modeTrBtn.addEventListener('click', () => { st.mode = 'tr-only'; st.error = ''; syncUi(); });
  layoutStackedBtn.addEventListener('click', () => { st.htmlLayout = 'stacked'; st.error = ''; syncUi(); });
  layoutSplitBtn.addEventListener('click', () => { st.htmlLayout = 'split'; st.error = ''; syncUi(); });
  closeBtn.addEventListener('click', tryClose);
  cancelBtn.addEventListener('click', tryClose);
  submitBtn.addEventListener('click', () => { runExport(); });
  retryBtn.addEventListener('click', () => { runExport(); });
  tryHtmlBtn.addEventListener('click', () => { st.format = 'html'; st.error = ''; syncUi(); runExport(); });
  overlay.addEventListener('click', (e) => { if (e && e.target === overlay) tryClose(); });

  body.addEventListener('scroll', syncScrollCue);
  try { if (win && win.addEventListener) win.addEventListener('resize', syncScrollCue); } catch (_) {}

  syncUi();
  try { closeBtn.focus(); } catch (_) {}

  return { close, state: st };
}

const DocExportDrawer = { open };
export default DocExportDrawer;
