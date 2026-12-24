// learn/doc-view.js — 文档翻译的阅读器（domain-design §2.5；interaction-spec「文档翻译」）。
//
// 一个渲染器，两个宿主（扩展页 learn/docs.html、App 的 #app-docs），形状照 sources-view.js：
// **哑视图** —— 文件怎么选、翻译怎么发、卡怎么写、存储在哪，全由宿主经 deps 注入；这里只有
// 列表、翻页、每段原文 + 译文、★、错误行，以及那台**页级**引擎（createEngine + selectActive
// = 当前页）。id 全部 docv- 前缀（App 构建对 id 冲突是硬失败）。
//
// deps（mount 时注入）：
//   t(key, fb)                    i18n
//   pickFile() → Promise<File|null>
//   readSettings() → Promise<settings>   现读（provider/apiKey/…/targetLang/docCapture/docPrefetch）
//   translate(text, settings) → Promise<string>
//   ocr(dataUri, settings) → Promise<string>
//   visionOf(settings) → true|false|null
//   grantActive(settings) → bool         免费额度在用 ⇒ 图片上传即拦（用户裁定 2026-09-11）
//   pdfjs() → Promise<pdfjsLib>
//   store                          DocStore
//   write(draft, source) → Promise  宿主写语料（LearnStore.mergeBatch）
//   gates: { langAllowed, shouldCapture }
//   openSettings(hash)             「去设置 →」
//   track(name, props)             遥测（可缺省）
//   engineTriple(settings) → 'provider|base|model'
//   confirm(msg) → Promise<bool>
// ── PR7c 翻转（§9.4 单源）────────────────────────────────────────────────────
// 本体（哑视图 IIFE）原样未动。旧文件尾部的 window.DocView 挂载与 module.exports
// 兼容行退役：扩展页经 doc-view-host.js（同名覆盖产物）挂回 window.DocView，App 的
// docs-model 直接 import 本文件。ESM 天然严格模式，旧 'use strict' 指令随之去掉。
const DocView = (() => {
  // BEL-363 SYS-6：翻译引擎改为事件/回调驱动，仅在单段报错等待 RETRY_GAP_MS(800) 后排一次补拍。
  const RETRY_WAIT_MS = 820;
  // 宽表阅读页（BEL-347）：一行至少 4 个格子。一格现有下限是 12em，正文 15px 时
  // 180px；扩展 .page 是 border-box 的 680px，左右各 16px 内边距，内容宽 648px。
  // 3 格（540px）放得下，4 格（720px）放不下。colspan 不另算：下限写在格子上，
  // 一行 3 格即使跨度加起来更多，最小宽度仍是 3×12em。嵌套表单独看。
  const WIDE_TABLE_ROW_CELLS = 4;
  function wideTableReadingPage(nodes) {
    function wide(node) {
      if (!node || node.type !== 'table') return false;
      for (const row of node.rows || []) {
        if ((row.cells || []).length >= WIDE_TABLE_ROW_CELLS) return true;
        for (const cell of row.cells || []) {
          for (const child of cell.nested || []) if (wide(child)) return true;
        }
      }
      return false;
    }
    for (const node of nodes || []) if (wide(node)) return true;
    return false;
  }
  const STYLE = `
    .docv-wrap { display:flex; flex-direction:column; gap:12px; }
    .docv-top { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
    .docv-top .spacer { flex:1; }
    .docv-privacy { font-size:.85em; color:var(--text-secondary, inherit); margin:0; }
    .docv-msg { font-size:.9em; color:var(--text-secondary, inherit); margin:0; }
    .docv-msg.bad { color:var(--danger, #c0392b); }
    .docv-list { display:flex; flex-direction:column; gap:6px; }
    .docv-row { display:flex; gap:10px; align-items:center; padding:10px 12px; border:1px solid var(--border, #ddd); border-radius:10px; }
    .docv-row .title { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; cursor:pointer; }
    .docv-row .meta { font-size:.85em; color:var(--text-secondary, inherit); white-space:nowrap; }
    .docv-row button { width:auto; padding:4px 10px; font-size:.85em; }
    .docv-pager { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
    .docv-pager button { width:auto; padding:6px 12px; }
    .docv-pager .stat { font-size:.85em; color:var(--text-secondary, inherit); }
    .docv-page { display:flex; flex-direction:column; gap:10px; }
    .docv-unit { display:flex; gap:8px; align-items:flex-start; }
    .docv-unit.docv-quote { border-left:3px solid var(--border, #ddd); padding-left:10px; }
    .docv-code { margin:0; padding:8px 10px; border:1px solid var(--border, #ddd); border-radius:8px; max-width:100%; box-sizing:border-box; overflow-x:auto; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:.9em; white-space:pre; }
    .docv-formula { margin:0; padding:8px 10px; border:1px solid var(--border, #ddd); border-radius:8px; max-width:100%; box-sizing:border-box; overflow-x:auto; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:.9em; white-space:pre-wrap; background:var(--section-bg, #f9f4ed); }
    .docv-protected { display:flex; flex-direction:column; gap:6px; width:100%; max-width:100%; box-sizing:border-box; }
    .docv-protected-hd { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
    .docv-protected-tag { font-size:.78em; font-weight:600; color:var(--text-secondary, inherit); padding:2px 8px; border-radius:999px; border:1px solid var(--border, #ddd); }
    .docv-protected-tag.on { color:var(--sage-text, #3d472b); border-color:var(--sage, #728157); background:var(--sage-light, #e1eecc); }
    .docv-translate-anyway { min-height:44px; min-width:44px; padding:0 12px; width:auto; border-radius:999px; border:1px solid var(--border, #ddd); background:var(--section-bg, transparent); color:var(--text-primary, inherit); font-size:.82em; font-weight:600; cursor:pointer; }
    .docv-translate-anyway:disabled { opacity:.55; cursor:default; }
    .docv-protected-tr .tr { margin:4px 0 0; white-space:pre-wrap; color:var(--sage-text, #56633f); border-top:1px solid var(--border, #ddd); padding-top:4px; }
    .docv-protected[data-kind="code"] .docv-protected-tr .tr:not(.unchanged):not(.pending):not(.error) { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:.9em; }
    .docv-protected-tr .tr.pending { color:var(--text-secondary, inherit); font-style:italic; }
    .docv-protected-tr .tr.unchanged { color:var(--text-secondary, inherit); font-style:italic; font-size:.9em; }
    .docv-protected-tr .tr.error { color:var(--danger, #c0392b); cursor:pointer; text-decoration:underline; }
    .docv-hf-bar { display:flex; justify-content:flex-start; width:100%; }
    .docv-hf-pill { min-height:44px; padding:6px 14px; border-radius:999px; border:1px solid var(--border, #ddd); background:var(--section-bg, #f9f4ed); color:var(--text-secondary, inherit); font-size:.85em; font-weight:600; cursor:pointer; width:auto; }
    .docv-hf-pill:disabled { opacity:.55; cursor:default; }
    @media (max-width: 719px) {
      .docv-hf-pill { width:100%; text-align:center; }
    }
    .docv-unit .body { flex:1; min-width:0; }
    .docv-unit .orig { margin:0 0 4px; white-space:pre-wrap; }
    .docv-unit .orig.heading { font-weight:700; }
    .docv-unit.docv-unit-hf .orig { font-size:.88em; font-weight:400; color:var(--text-secondary, inherit); }
    .docv-unit.docv-unit-hf .tr { font-size:.88em; opacity:.82; }
    .docv-unit .tr { margin:0; white-space:pre-wrap; color:var(--sage-text, #56633f); border-top:1px solid var(--border, #ddd); padding-top:4px; }
    .docv-unit .tr.pending { color:var(--text-secondary, inherit); font-style:italic; }
    .docv-unit .tr.error { color:var(--danger, #c0392b); cursor:pointer; text-decoration:underline; }
    .docv-unit .star { width:auto; padding:2px 8px; font-size:1em; background:none; border:1px solid var(--border, #ddd); color:var(--text-secondary, inherit); }
    .docv-unit .star.on { color:var(--accent, #c67139); border-color:var(--accent, #c67139); }
    .docv-scroll { overflow-x:auto; max-width:100%; background:linear-gradient(to left, var(--card-bg, var(--bg, #ffffff)) 25%, transparent) right center / 18px 100% no-repeat local, radial-gradient(farthest-side at 100% 50%, rgba(0, 0, 0, .18), transparent) right center / 12px 100% no-repeat scroll; }
    .docv-table { width:max-content; min-width:100%; border-collapse:collapse; }
    .docv-table th, .docv-table td { border:1px solid var(--border, #ddd); padding:6px 8px; vertical-align:top; text-align:start; min-width:12em; }
    .docv-cell { display:flex; gap:8px; align-items:flex-start; }
    .docv-cell .body { flex:1; min-width:6em; }
    .docv-cell .orig { margin:0 0 4px; white-space:pre-wrap; overflow-wrap:break-word; word-break:normal; }
    .docv-cell .orig.heading { font-weight:700; }
    .docv-cell .tr { margin:0; white-space:pre-wrap; overflow-wrap:break-word; word-break:normal; color:var(--sage-text, #56633f); border-top:1px solid var(--border, #ddd); padding-top:4px; }
    .docv-cell .tr.pending { color:var(--text-secondary, inherit); font-style:italic; }
    .docv-cell .tr.error { color:var(--danger, #c0392b); cursor:pointer; text-decoration:underline; }
    .docv-cell .star { width:auto; padding:2px 8px; font-size:1em; background:none; border:1px solid var(--border, #ddd); color:var(--text-secondary, inherit); flex:0 0 auto; }
    .docv-cell .star.on { color:var(--accent, #c67139); border-color:var(--accent, #c67139); }
    .docv-ol { list-style:none; margin:0; padding:0; }
    .docv-li { display:flex; flex-wrap:wrap; gap:6px 8px; align-items:flex-start; margin:0 0 8px; }
    .docv-marker { flex:0 0 auto; min-width:1.5em; line-height:1.5; }
    .docv-li > .docv-unit { flex:1 1 8em; min-width:0; }
    .docv-li > .docv-ol { flex:1 0 100%; margin:6px 0 0; padding:0; }
    .docv-on { outline:2px solid var(--accent, #c67139); outline-offset:1px; }
    .docv-region { margin:12px 0 0; font-size:.8em; color:var(--text-secondary, inherit); }
    .docv-lang { display:flex; gap:6px; align-items:center; font-size:.85em; color:var(--text-secondary, inherit); }
    .docv-lang select { width:auto; }
    .docv-back { width:auto; padding:4px 10px; font-size:.9em; }
    .docv-vision-card { border:1px solid var(--border, #ddd); border-radius:12px; padding:14px 16px; display:flex; flex-direction:column; gap:10px; background:var(--surface, transparent); }
    .docv-vision-card h3 { margin:0; font-size:1em; line-height:1.4; }
    .docv-vision-card p { margin:0; font-size:.9em; color:var(--text-secondary, inherit); line-height:1.5; }
    .docv-vision-remember { display:flex; gap:8px; align-items:center; min-height:44px; font-size:.9em; cursor:pointer; }
    .docv-vision-remember input { width:auto; margin:0; min-width:18px; min-height:18px; }
    .docv-vision-actions { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
    .docv-vision-actions button { min-height:44px; padding:8px 14px; width:auto; }
    .docv-vision-actions .docv-vision-primary { background:var(--accent, #c67139); color:var(--on-accent, #ffffff); border-color:var(--accent, #c67139); font-weight:600; }
    @media (max-width: 719px) {
      .docv-vision-actions { flex-direction:column; align-items:stretch; }
      .docv-vision-actions button { width:100%; }
    }
    .docv-export-btn { min-height:44px; padding:0 13px; border-radius:999px; border:1.5px solid var(--accent, #ac6231); background:var(--section-bg, #f9f4ed); color:var(--accent-deep, #8c491a); font-weight:600; font-size:.88em; display:inline-flex; align-items:center; gap:6px; width:auto; white-space:nowrap; cursor:pointer; }
    .docv-export-pill { font-size:.78em; font-weight:700; padding:2px 7px; border-radius:999px; background:var(--accent-track, #ffe1d0); color:var(--accent-deep, #8c491a); font-variant-numeric:tabular-nums; }
    .docv-export-pill.ok { background:var(--sage-light, #e1eecc); color:var(--sage-text, #3d472b); }
    .docv-kbd { display:none; font-size:.75em; font-weight:600; padding:1px 6px; border-radius:6px; border:1px solid var(--border, #dcd3c4); background:var(--card-bg, #ffffff); color:var(--text-secondary, #6a6255); font-family:inherit; }
    .docv-toast { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:9px 13px; border-radius:12px; font-size:.88em; background:var(--section-bg, #f9f4ed); border:1.5px solid var(--sage, #728157); color:var(--sage-text, #3d472b); }
    .docv-toast button { width:auto; min-height:36px; padding:4px 12px; border-radius:999px; border:1px solid currentColor; background:transparent; color:inherit; font-size:.85em; font-weight:600; cursor:pointer; }
    @media (min-width: 720px) and (hover: hover) and (pointer: fine) {
      .docv-kbd { display:inline-flex; align-items:center; }
      .docv-export-btn:hover:not(:disabled) { background:var(--accent, #ac6231); color:#ffffff; }
      .docv-export-btn:hover:not(:disabled) .docv-export-pill { background:rgba(255,255,255,0.22); color:#ffffff; }
      .docv-translate-anyway:hover:not(:disabled),
      .docv-hf-pill:hover:not(:disabled) { border-color:var(--accent, #ac6231); color:var(--accent-deep, #8c491a); }
    }
  `;
  let styled = false;
  function injectStyle(doc) { if (styled || !doc) return; const s = doc.createElement('style'); s.textContent = STYLE; doc.head.appendChild(s); styled = true; }

  function mount(container, deps) {
    const doc = container.ownerDocument;
    injectStyle(doc);
    const t = deps.t || ((k, fb) => fb);
    const track = deps.track || (() => {});
    const el = (tag, cls, txt) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (txt != null) n.textContent = txt; return n; };
    const state = { view: 'list', doc: null, reader: null, cur: 1, units: [], pageBlocks: null, engine: null, tickTimer: null, retryTimer: null, epoch: 0, counters: null, settings: null, okSent: false, pageMsg: '', allowGrantVisionPage: 0, prefetching: false, showFilteredHeaderFooter: false, writtenKeys: new Set(), trByKey: {} };
    const unitKey = (u) => ((u && u.blockId) || '') + ':' + ((u && u.sub) || 0);
    let settingsCache = null;
    let pdfWarmed = false;
    let uploading = false;
    let activeDrawer = null;
    let toastTimer = null;
    async function settings() { settingsCache = await deps.readSettings(); return settingsCache; }
    function closeExportDrawer() {
      if (activeDrawer && typeof activeDrawer.close === 'function') {
        const d = activeDrawer;
        activeDrawer = null;
        d.close();
      }
    }
    function warmPdfJs() {
      if (pdfWarmed || typeof deps.pdfjs !== 'function') return;
      const run = () => {
        if (pdfWarmed) return;
        if (container && typeof container.closest === 'function' && container.closest('[hidden]')) return;
        pdfWarmed = true;
        try { Promise.resolve(deps.pdfjs()).catch(() => { pdfWarmed = false; }); } catch (_) { pdfWarmed = false; }
      };
      if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 2000 });
      else setTimeout(run, 300);
    }

    container.textContent = '';
    const wrap = el('div', 'docv-wrap'); wrap.id = 'docv-root';
    container.appendChild(wrap);

    // ── 列表 ────────────────────────────────────────────────────────────
    // B-25 / A-24: guard concurrent showList() calls (e.g. mount() + open())
    // with a monotonic generation so awaiting settings()/store.list() never
    // appends duplicate privacy disclaimers or empty-state paragraphs.
    let listGen = 0;
    async function showList(msg, bad) {
      const gen = ++listGen;
      closeExportDrawer();
      stopEngine();
      state.view = 'list'; state.doc = null;
      const s = await settings();
      if (gen !== listGen || state.view !== 'list') return;
      let docs = [];
      try { docs = await deps.store.list(); } catch (_) { docs = []; }
      if (gen !== listGen || state.view !== 'list') return;
      wrap.textContent = '';
      const top = el('div', 'docv-top');
      const up = el('button', 'docv-upload', t('doc_upload', '上传文档（PDF / Word / 图片）')); up.id = 'docv-upload'; up.type = 'button';
      top.append(up);
      wrap.append(top);
      const grantOn = deps.grantActive(s);
      const grantCanVision = grantOn && deps.visionOf(s) === true;
      const priv = el('p', 'docv-privacy', grantCanVision
        ? t('doc_privacy_grant_vision', '文档只保存在本机。翻译时按你点开的页经我们的中继发往模型提供方（不保存、不记录）；图片与扫描页仅在你确认后经中继发往视觉模型识别，同样不保存、不记录。')
        : grantOn
          ? t('doc_privacy_grant', '文档只保存在本机。翻译时按你点开的页发往我们的中继再到模型提供方（不保存、不记录）；免费额度不识别图片 —— 图片和扫描页要用你自己的 API key。')
          : t('doc_privacy', '文档只保存在本机，不同步（仅在你手动导出时保存为本机文件）。翻译时，文档的文字按你点开的页发往你配置的翻译端点 —— 不是整份，也不是打开就发；图片与扫描页以图片形式发往同一端点识别，只在你的引擎支持识别图片时。'));
      priv.id = 'docv-privacy';
      wrap.append(priv);
      const m = el('p', 'docv-msg' + (bad ? ' bad' : ''), msg || ''); m.id = 'docv-msg'; m.hidden = !msg; wrap.append(m);
      const list = el('div', 'docv-list'); list.id = 'docv-list';
      if (!docs.length) list.append(el('p', 'docv-msg', t('doc_list_empty', '还没有上传过文档。支持 PDF、Word（.docx）、纯文本、图片。')));
      for (const d of docs) {
        const row = el('div', 'docv-row'); row.dataset.docId = d.id;
        const title = el('span', 'title', d.title || d.id); title.addEventListener('click', () => openDoc(d.id, d.lastPage || 1));
        const meta = el('span', 'meta', t('doc_row_meta', '{pages} 页 · 读到第 {page} 页 · 已采 {n} 句').replace('{pages}', String(d.pages || 0)).replace('{page}', String(d.lastPage || 1)).replace('{n}', String((d.captured && d.captured.total) || 0)));
        const del = el('button', '', t('doc_delete', '删除')); del.type = 'button';
        del.addEventListener('click', async () => {
          if (!(await deps.confirm(t('doc_delete_confirm', '删除这份文档？它的卡也会一并删除（会同步到所有设备），不可恢复。')))) return;
          try { await deps.onDelete(d.id); } catch (_) {}
          showList();
        });
        row.append(title, meta, del); list.append(row);
      }
      wrap.append(list);
      up.addEventListener('click', () => upload(up));
      warmPdfJs();
    }

    // ── 上传 ────────────────────────────────────────────────────────────
    async function upload(upBtn) {
      if (uploading) return;
      uploading = true;
      const btn = upBtn || doc.getElementById('docv-upload');
      if (btn) { btn.disabled = true; btn.setAttribute('aria-busy', 'true'); }
      try {
        const file = await deps.pickFile();
        if (!file) return;
        // 选完文件在异步读盘/解析前立刻给出读取反馈，不让列表页卡着没反应。
        const m = doc.getElementById('docv-msg');
        if (m) { m.textContent = t('doc_opening', '正在读取…'); m.className = 'docv-msg'; m.hidden = false; }
        const s = await settings();
        const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
        const kind = DocCore.sniffKind(file.name, head);
        if (kind === 'unsupported') { showList(t('doc_unsupported_kind', '不支持这种格式（支持 PDF、.docx、纯文本、图片）。.doc 请在 Word 里另存为 .docx。'), true); return; }
        if (!file.size) { showList(t('doc_page_empty', '这一页没有可擷取的文字。'), true); return; }
        if (file.size > DocCore.CAPS.MAX_FILE_BYTES) { showList(t('doc_too_large', '文件太大（上限 30 MB）。'), true); return; }
        // 中国版免费额度（vision:false）在选文件那一刻即拦；国际版免费额度（vision:true）放行到页级 V1 确认卡（确认前零字节出本机）。
        if (kind === 'image' && deps.grantActive(s) && deps.visionOf(s) !== true) { track('doc_open', { kind: 'image', pages: 0 }); showList(t('doc_grant_no_image', '免费额度不能识别图片 —— 用自己的 API key。'), true); return; }
        if (kind === 'image' && deps.visionOf(s) === false) { showList(t('doc_no_vision', '当前引擎不支持识别图片 · 去设置换模型'), true); return; }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const id = DocCore.docId(bytes, file.name);
        let existing = null; try { existing = await deps.store.get(id); } catch (_) {}
        const rec = existing || { id, title: file.name, kind, pages: 0, size: bytes.length, addedAt: Date.now(), lastPage: 1, captured: { total: 0, byPage: {} }, lang: '' };
        rec.openedAt = Date.now();
        if (kind === 'image') rec.image = await deps.blobToDataUrl(file, 1600);
        else rec.bytes = bytes;
        try { await deps.store.put(rec); await deps.store.evict(DocCore.CAPS.MAX_DOCS); } catch (e) { showList(t('doc_store_failed', '保存文档失败：') + ((e && e.message) || ''), true); return; }
        openDoc(id, rec.lastPage || 1);
      } finally {
        uploading = false;
        if (btn) { btn.disabled = false; btn.removeAttribute('aria-busy'); }
      }
    }

    // ── 打开一份文档 ────────────────────────────────────────────────────
    async function openDoc(id, page) {
      closeExportDrawer();
      stopEngine();
      const rec = await deps.store.get(id);
      if (!rec) { showList(t('doc_missing', '这份文档已不在本机。'), true); return; }
      state.view = 'doc'; state.doc = rec; state.epoch++;
      const epoch = state.epoch;
      wrap.textContent = '';
      wrap.append(el('p', 'docv-msg', t('doc_opening', '正在读取…')));
      let reader;
      try {
        if (rec.kind === 'pdf') reader = await DocReader.openPdf(rec.bytes, await deps.pdfjs());
        else if (rec.kind === 'docx') reader = await DocReader.openDocx(rec.bytes);
        else if (rec.kind === 'txt') reader = DocReader.openText(rec.bytes, rec.title);
        else if (rec.kind === 'image') reader = { kind: 'image', pages: 1, textOf: async () => [], imageOf: async () => rec.image, close() {} };
        else throw new Error('unsupported');
      } catch (e) {
        if (epoch !== state.epoch) return;
        showList(t('doc_open_failed', '读不了这份文档：') + ((e && (e.code || e.message)) || ''), true); return;
      }
      if (epoch !== state.epoch) { try { reader.close(); } catch (_) {} return; }
      state.reader = reader;
      if (rec.pages !== reader.pages) { rec.pages = reader.pages; try { await deps.store.put(rec); } catch (_) {} }
      track('doc_open', { kind: rec.kind, pages: reader.pages });
      state.okSent = false;
      state.counters = { page: Object.assign({}, (rec.captured && rec.captured.byPage) || {}), total: (rec.captured && rec.captured.total) || 0 };
      renderShell();
      await gotoPage(Math.min(Math.max(1, page || 1), reader.pages));
    }

    let shell = null;
    function renderShell() {
      wrap.textContent = '';
      const top = el('div', 'docv-top');
      const back = el('button', 'docv-back', '← ' + t('doc_back', '文档列表')); back.id = 'docv-back'; back.type = 'button';
      back.addEventListener('click', () => showList());
      const title = el('strong', '', state.doc.title || ''); title.id = 'docv-title';
      const langBox = el('label', 'docv-lang'); langBox.append(el('span', '', t('doc_lang', '文档语言')));
      const sel = el('select'); sel.id = 'docv-lang';
      const auto = el('option', '', t('doc_lang_auto', '自动')); auto.value = ''; sel.append(auto);
      for (const l of (deps.langs || [])) { const o = el('option', '', l.labelKey ? t(l.labelKey, l.label) : l.label); o.value = l.code; sel.append(o); }
      sel.value = state.doc.lang || '';
      sel.addEventListener('change', async () => { state.doc.lang = sel.value; try { await deps.store.put(state.doc); } catch (_) {} });
      langBox.append(sel);
      const exportBtn = el('button', 'docv-export-btn');
      exportBtn.id = 'docv-export';
      exportBtn.type = 'button';
      exportBtn.setAttribute('aria-haspopup', 'dialog');
      const exportLbl = el('span', '', t('doc_export_btn', '导出'));
      const exportPill = el('span', 'docv-export-pill', '0/' + String((state.reader && state.reader.pages) || (state.doc && state.doc.pages) || 1));
      exportPill.id = 'docv-export-pill';
      const exportKbd = el('kbd', 'docv-kbd', '\u2318E');
      exportKbd.setAttribute('aria-hidden', 'true');
      exportBtn.append(exportLbl, exportPill, exportKbd);
      exportBtn.addEventListener('click', () => { openExportDrawer(); });
      top.append(back, title, el('span', 'spacer'), langBox, exportBtn);
      const pager = el('div', 'docv-pager'); pager.id = 'docv-pager';
      const prev = el('button', '', '‹ ' + t('doc_prev', '上一页')); prev.id = 'docv-prev'; prev.type = 'button';
      const next = el('button', '', t('doc_next', '下一页') + ' ›'); next.id = 'docv-next'; next.type = 'button';
      const pos = el('span', 'stat'); pos.id = 'docv-pos';
      const stat = el('span', 'stat'); stat.id = 'docv-stat';
      prev.addEventListener('click', () => gotoPage(state.cur - 1));
      next.addEventListener('click', () => gotoPage(state.cur + 1));
      pager.append(prev, pos, next, stat);
      const toast = el('div', 'docv-toast'); toast.id = 'docv-toast'; toast.hidden = true;
      const toastTxt = el('span', ''); toastTxt.id = 'docv-toast-txt';
      const toastClose = el('button', '', t('doc_export_dismiss', '知道了')); toastClose.type = 'button';
      toastClose.addEventListener('click', () => { toast.hidden = true; });
      toast.append(toastTxt, toastClose);
      const msg = el('p', 'docv-msg'); msg.id = 'docv-page-msg'; msg.hidden = true;
      const page = el('div', 'docv-page'); page.id = 'docv-page';
      wrap.append(top, pager, toast, msg, page);
      shell = { prev, next, pos, stat, msg, page, exportBtn, exportPill, toast, toastTxt };
    }

    // ── 本地双语导出（domain-design §2.5 规则 7，BEL-435）────────────────────
    function hasAnyTr(arr) {
      return Array.isArray(arr) && arr.some((x) => String(x || '').trim().length > 0);
    }
    async function loadCachedPagesMap() {
      const map = new Map();
      if (!state.doc) return map;
      const total = (state.reader && state.reader.pages) || state.doc.pages || 1;
      try {
        if (deps.store && typeof deps.store.listPages === 'function') {
          const all = await deps.store.listPages(state.doc.id);
          for (const rec of all || []) if (rec && rec.n) map.set(Number(rec.n), rec);
        } else if (deps.store && typeof deps.store.getPage === 'function') {
          for (let n = 1; n <= total; n++) {
            const rec = await deps.store.getPage(state.doc.id, n);
            if (rec) map.set(n, rec);
          }
        }
      } catch (_) {}
      // Merge freshest in-memory current page translations so <600ms debounce never drops latest units.
      // Align flat `tr` to default-visibility units by stable unitKey so expanded header/footer never shifts export rows.
      if (state.cur && state.pageBlocks) {
        const prev = map.get(state.cur) || {};
        const mergedMap = Object.assign({}, prev.trByKey || {}, state.trByKey || {});
        for (const u of state.units || []) {
          if (u && u.tr) mergedMap[unitKey(u)] = u.tr;
        }
        const exportUnits = DocCore.unitsFor(state.cur, state.pageBlocks, { showFilteredHeaderFooter: false });
        const keyAlignedTr = exportUnits.map((u) => mergedMap[unitKey(u)] || '');
        const mergedTr = hasAnyTr(keyAlignedTr) ? keyAlignedTr : (prev.tr || []);
        map.set(state.cur, Object.assign({}, prev, { n: state.cur, paras: state.pageBlocks, tr: mergedTr, trByKey: mergedMap }));
      }
      return map;
    }
    async function refreshExportBadge() {
      if (!shell || !shell.exportPill || !state.doc) return;
      const total = Math.max(1, (state.reader && state.reader.pages) || state.doc.pages || 1);
      const map = await loadCachedPagesMap();
      if (!shell || !shell.exportPill) return;
      let done = 0;
      for (let n = 1; n <= total; n++) {
        const rec = map.get(n);
        if (rec && hasAnyTr(rec.tr)) done += 1;
      }
      shell.exportPill.textContent = done + '/' + total;
      shell.exportPill.classList.toggle('ok', done >= total);
    }
    function showExportToast(filename) {
      if (!shell || !shell.toast || !shell.toastTxt) return;
      shell.toastTxt.textContent = t('doc_export_done', '已导出：{name}').replace('{name}', String(filename || ''));
      shell.toast.hidden = false;
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { if (shell && shell.toast) shell.toast.hidden = true; toastTimer = null; }, 6000);
    }
    function exportLabels() {
      return {
        metaLine: t('doc_export_meta_line', '大肚猴翻译 · 结构化双语对照导出（范围：{scope}）· 不含原 PDF 逐像素套版'),
        pageHeading: t('doc_page_n', '第 {n} 页'),
        pageUntranslated: t('doc_export_page_untranslated', '第 {n} 页（未翻译 · 保留原文）'),
        untranslatedTag: t('doc_export_untranslated_tag', '[尚未翻译]'),
        scanUnopened: t('doc_export_scan_unopened', '[尚未翻译 · 扫描页暂未识别]'),
        regionHeader: t('doc_region_header', '页眉'),
        regionFooter: t('doc_region_footer', '页脚'),
        scopeAll: t('doc_export_scope_label_all', '全篇 {total} 页'),
        scopePartial: t('doc_export_scope_label_partial', '第 {ranges} 页（共 {done}/{total} 页）'),
        boundary: t('doc_export_boundary', '结构化双语对照导出：保留标题、列表与合并单元格表格；不进行原 PDF 逐像素套版。'),
      };
    }
    async function saveExportBlob(payload) {
      const BlobCtor = typeof Blob !== 'undefined' ? Blob : null;
      const UrlObj = typeof URL !== 'undefined' ? URL : null;
      if (!BlobCtor || !UrlObj || typeof UrlObj.createObjectURL !== 'function') {
        return { ok: false, canceled: false, code: 'no_blob', message: 'Blob download unavailable' };
      }
      const blob = new BlobCtor([payload.bytes], { type: payload.mime });
      const href = UrlObj.createObjectURL(blob);
      const a = el('a');
      a.href = href;
      a.download = payload.filename;
      a.style.display = 'none';
      if (doc.body && doc.body.appendChild) doc.body.appendChild(a);
      try { a.click(); } finally {
        if (a.remove) a.remove();
        setTimeout(() => { try { UrlObj.revokeObjectURL(href); } catch (_) {} }, 1500);
      }
      return { ok: true, filename: payload.filename };
    }
    async function openExportDrawer() {
      if (state.view !== 'doc' || !state.doc || !state.reader || activeDrawer) return;
      const drawerMod = deps.exportDrawer
        || (typeof DocExportDrawer !== 'undefined' ? DocExportDrawer : null)
        || (typeof window !== 'undefined' ? window.DocExportDrawer : null);
      const exporter = deps.exporter
        || (typeof DocExport !== 'undefined' ? DocExport : null)
        || (typeof window !== 'undefined' ? window.DocExport : null);
      if (!drawerMod || !exporter) return;

      const total = Math.max(1, state.reader.pages || state.doc.pages || 1);
      const map = await loadCachedPagesMap();
      const translatedPages = [];
      for (let n = 1; n <= total; n++) {
        const rec = map.get(n);
        if (rec && hasAnyTr(rec.tr)) translatedPages.push(n);
      }
      if (state.view !== 'doc' || !state.doc) return;

      activeDrawer = drawerMod.open({
        doc,
        title: state.doc.title || '',
        totalPages: total,
        translatedPages,
        hostKind: deps.hostKind || 'ext',
        t,
        formatPageRanges: exporter.formatPageRanges,
        onClose: () => { activeDrawer = null; },
        onDone: (res) => { showExportToast((res && res.filename) || ''); },
        onExport: async (choice) => {
          const freshMap = await loadCachedPagesMap();
          const targetNums = choice.scope === 'translated'
            ? translatedPages.slice()
            : Array.from({ length: total }, (_, i) => i + 1);
          const pagesForExport = [];
          for (const n of targetNums) {
            const cached = freshMap.get(n);
            if (cached && Array.isArray(cached.paras)) {
              pagesForExport.push({
                n,
                blocks: cached.paras,
                tr: cached.tr || [],
                translated: hasAnyTr(cached.tr),
              });
            } else {
              // Pure-local parse only — NEVER calls translate() or ocr() (Rule 4)
              let blocks = [];
              try { blocks = await state.reader.textOf(n); } catch (_) { blocks = []; }
              const unopenedScan = !blocks.length && !!state.reader.imageOf;
              pagesForExport.push({ n, blocks, tr: [], translated: false, unopenedScan });
            }
          }
          const uiLang = (settingsCache && settingsCache.uiLang) || 'zh-CN';
          const buildOpts = {
            scope: choice.scope,
            mode: choice.mode,
            htmlLayout: choice.htmlLayout,
            totalPages: total,
            translatedPages,
            lang: uiLang,
            labels: exportLabels(),
          };
          const artifact = choice.format === 'html'
            ? exporter.buildHtml(state.doc, pagesForExport, buildOpts)
            : await exporter.buildDocx(state.doc, pagesForExport, buildOpts);
          const saveFn = typeof deps.saveExport === 'function' ? deps.saveExport : saveExportBlob;
          const saved = await saveFn({ filename: artifact.filename, mime: artifact.mime, bytes: artifact.bytes });
          if (saved && saved.ok) return Object.assign({ filename: artifact.filename }, saved);
          return saved || { ok: false, canceled: false, message: 'save failed' };
        },
      });
    }

    // ── 翻页：只有当前页（+ 可选下一页）进 selectActive ───────────────────
    async function gotoPage(n) {
      const reader = state.reader; if (!reader) return;
      n = Math.min(Math.max(1, n), reader.pages);
      state.cur = n; state.epoch++; state.showFilteredHeaderFooter = false; state.writtenKeys = new Set(); state.trByKey = {};
      const epoch = state.epoch;
      shell.pos.textContent = n + ' / ' + reader.pages;
      shell.prev.disabled = n <= 1; shell.next.disabled = n >= reader.pages;
      shell.page.textContent = '';
      shell.page.classList.remove('docv-wide-table');
      shell.msg.hidden = true; shell.msg.className = 'docv-msg';
      const s = await settings();
      let units;
      try { units = await unitsForPage(n, s, epoch); }
      catch (e) {
        // 解析这一页失败（例：Safari 上 pdf.js getTextContent 抛错）—— 必须说话，不能留一页空白
        if (epoch !== state.epoch) return;
        pageMessage(t('doc_open_failed', '读不了这份文档：') + ((e && (e.code || e.message)) || ''), true); return;
      }
      if (epoch !== state.epoch) return;
      state.doc.lastPage = n; try { await deps.store.touch(state.doc.id, { lastPage: n }); } catch (_) {}
      if (!units) return;   // 页级提示或 V1 识图确认卡已经显示
      startEngine(units, s);
      refreshExportBadge();
      // 预取下一页：只解析，不翻译（翻译由 selectActive 决定；默认关）；未授权识图时不静默发图
      if (s.docPrefetch && n < reader.pages) {
        state.prefetching = true;
        unitsForPage(n + 1, s, epoch).catch(() => {}).finally(() => { state.prefetching = false; });
      }
    }

    function persistGrantVisionConsent() {
      try {
        if (typeof deps.setGrantVisionConsent === 'function') return Promise.resolve(deps.setGrantVisionConsent(true)).catch(() => {});
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && typeof chrome.storage.local.set === 'function') {
          return new Promise((res) => chrome.storage.local.set({ grantVisionConsent: true }, () => res()));
        }
      } catch (_) {}
      return Promise.resolve();
    }

    function renderVisionConfirmCard(n) {
      shell.page.textContent = '';
      const card = el('div', 'docv-vision-card'); card.id = 'docv-vision-confirm';
      card.append(el('h3', '', t('doc_vision_confirm_title', '这一页没有可选文字层，需要先识图')));
      card.append(el('p', '', t('doc_vision_confirm_body', '将压缩后的单页画面经我们的中继发往视觉模型提取文字，再按免费额度翻译。图片不保存、不记录，仅消耗少量免费额度。')));
      const rememberWrap = el('label', 'docv-vision-remember');
      const chk = doc.createElement('input'); chk.type = 'checkbox'; chk.id = 'docv-vision-remember';
      rememberWrap.append(chk, el('span', '', t('doc_vision_remember', '记住我的选择：以后遇到扫描页或图片自动识图')));
      card.append(rememberWrap);
      const acts = el('div', 'docv-vision-actions');
      const goBtn = el('button', 'docv-vision-primary', t('doc_vision_go', '识图并翻译本页'));
      goBtn.id = 'docv-vision-go'; goBtn.type = 'button';
      goBtn.addEventListener('click', async () => {
        if (goBtn.disabled) return;
        goBtn.disabled = true; goBtn.setAttribute('aria-busy', 'true');
        if (chk.checked) await persistGrantVisionConsent();
        state.allowGrantVisionPage = n;
        gotoPage(n);
      });
      acts.append(goBtn);
      if (deps.openSettings && !deps.hostedOnly) {
        const byokBtn = el('button', 'secondary', t('doc_vision_use_byok', '改用自带 API Key'));
        byokBtn.id = 'docv-vision-byok'; byokBtn.type = 'button';
        byokBtn.addEventListener('click', () => deps.openSettings('#quick'));
        acts.append(byokBtn);
      }
      card.append(acts);
      shell.page.append(card);
    }

    // 一页的单元：优先本机缓存；PDF 无文字层 ⇒ 识图（受额度 / vision 门控）。
    // pdf/docx 上没有 ir 的旧缓存是拍扁的段落，丢掉重解析。txt 与识图结果保持原样。
    async function unitsForPage(n, s, epoch) {
      const isPrefetch = !!state.prefetching && n !== state.cur;
      const allowGrantVision = !isPrefetch && state.allowGrantVisionPage === n;
      if (allowGrantVision) state.allowGrantVisionPage = 0;
      const id = state.doc.id;
      const kind = state.doc.kind;
      const isMd = kind === 'txt' && typeof DocCore.isMarkdownName === 'function' && DocCore.isMarkdownName(state.doc.title);
      const expectIr = (isMd && DocCore.MD_IR) ? DocCore.MD_IR : DocCore.IR;
      let cached = null; try { cached = await deps.store.getPage(id, n); } catch (_) {}
      const fresh = !!(cached && cached.ir === expectIr && Array.isArray(cached.paras));
      const legacyOk = !!(cached && Array.isArray(cached.paras) && (cached.ocr || (kind === 'txt' && !isMd) || kind === 'image'));
      const trustTr = fresh || legacyOk;
      let blocks = trustTr ? cached.paras : null;
      let ocrUsed = !!(cached && cached.ocr);
      if (!trustTr) {
        blocks = await state.reader.textOf(n);
        if (epoch !== state.epoch) return null;
        // BEL-469（domain-design §2.5 Rule 10）：宿主 App 端侧版面引擎已安装时，对无文字层的图片/扫描页
        // 先走纯本机离线 Egret-Medium + Vision OCR + XY-Cut++（$0、像素不出设备、不触及免费额度禁图红线）；
        // 未安装或扩展页静默跳过并沿用既有路径。
        if (!blocks.length && state.reader.imageOf && typeof deps.analyzePageLayout === 'function') {
          if (!isPrefetch) pageMessage(t('doc_ocr_running', '正在识别这一页…'), false);
          try {
            const localUri = await state.reader.imageOf(n, 1600);
            if (epoch !== state.epoch) return null;
            const localRes = await deps.analyzePageLayout(localUri, []);
            if (epoch !== state.epoch) return null;
            if (localRes && localRes.ok && Array.isArray(localRes.blocks) && localRes.blocks.length) {
              blocks = DocCore.assignBlockIds(localRes.blocks);
              ocrUsed = true;
              if (!isPrefetch) shell.msg.hidden = true;
            }
          } catch (_) {}
        }
        if (!blocks.length && state.reader.imageOf) {
          const grantOn = deps.grantActive(s);
          const vis = deps.visionOf(s);
          if (grantOn && vis !== true) {
            if (!isPrefetch) pageMessage(t('doc_grant_no_image', '免费额度不能识别图片 —— 用自己的 API key。'), true, '#quick');
            return null;
          }
          if (vis === false) {
            if (!isPrefetch) pageMessage(t('doc_no_vision', '当前引擎不支持识别图片 · 去设置换模型'), true, '#engine');
            return null;
          }
          if (grantOn && vis === true && !s.grantVisionConsent && !allowGrantVision) {
            if (!isPrefetch) renderVisionConfirmCard(n);
            return null;
          }
          if (!isPrefetch) pageMessage(t('doc_ocr_running', '正在识别这一页…'), false);
          try {
            const dataUri = await state.reader.imageOf(n, 1600);
            const text = await deps.ocr(dataUri, s);
            if (epoch !== state.epoch) return null;
            blocks = String(text || '').split(/\n\s*\n/).map((x) => x.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean).map((x) => ({ text: x }));
            ocrUsed = true;
            if (!isPrefetch) shell.msg.hidden = true;
          } catch (e) {
            if (epoch !== state.epoch) return null;
            if (!isPrefetch) {
              if (e && (e.status === 402 || e.code === 'credit_exhausted')) {
                pageMessage(deps.hostedOnly
                  ? t('doc_ocr_exhausted_hosted', '托管额度已用完，请前往「设置 → 翻译与额度」通过 App Store 续充后继续识图与翻译。')
                  : t('doc_ocr_exhausted', '免费额度已用完，填入自己的 API Key 即可继续识图与翻译。'), true, '#quick');
              }
              else if (e && e.status === 429) pageMessage(t('doc_ocr_busy', '识图请求太频繁，请稍等片刻再翻回本页重试。'), true);
              else if (e && e.code === 'vision_unsupported') pageMessage(t('doc_no_vision', '当前引擎不支持识别图片 · 去设置换模型'), true, '#engine');
              else pageMessage(t('doc_ocr_failed', '识别失败：') + ((e && e.message) || ''), true);
            }
            return null;
          }
          if (!blocks.length) { if (!isPrefetch) pageMessage(t('doc_page_empty', '这一页没有可提取的文字。'), false); return []; }
        }
        try { await deps.store.putPage(id, n, { paras: blocks, ir: expectIr, ocr: ocrUsed }); } catch (_) {}
        cached = { paras: blocks, ir: expectIr, ocr: ocrUsed };
      }
      if (epoch !== state.epoch) return null;
      if (n === state.cur) {
        state.pageBlocks = blocks;
        state.writtenKeys = new Set(Array.isArray(cached && cached.writtenKeys) ? cached.writtenKeys : []);
        state.trByKey = (trustTr && cached && cached.trByKey && cached.triple === deps.engineTriple(s))
          ? Object.assign({}, cached.trByKey)
          : {};
      }
      const layoutOpts = { showFilteredHeaderFooter: !!state.showFilteredHeaderFooter };
      const units = DocCore.unitsFor(n, blocks, layoutOpts);
      const hasCachedTr = !!(cached && ((cached.trByKey && Object.keys(cached.trByKey).length) || (Array.isArray(cached.tr) && cached.tr.length)));
      if (trustTr && hasCachedTr && cached.triple === deps.engineTriple(s)) {
        if (cached.trByKey && typeof cached.trByKey === 'object') {
          units.forEach((u) => {
            const k = unitKey(u);
            if (cached.trByKey[k]) u.tr = cached.trByKey[k];
            if (n === state.cur && state.writtenKeys.has(k)) u._written = true;
          });
        } else if (Array.isArray(cached.tr) && cached.tr.length === units.length) {
          units.forEach((u, i) => {
            if (cached.tr[i]) u.tr = cached.tr[i];
            if (n === state.cur && state.writtenKeys.has(unitKey(u))) u._written = true;
          });
        }
      } else if (trustTr && hasCachedTr && cached.triple && cached.triple !== deps.engineTriple(s)) {
        pageMessage(t('doc_old_engine', '这一页的译文是用旧引擎译的 —— 已按现在的引擎重译。'), false);
      }
      if (n === state.cur && shell) updatePageStat(blocks, units);
      return units;
    }
    function updatePageStat(blocks, units) {
      if (!shell || !shell.stat) return;
      const st = DocCore.pageStats(units);
      const grid = DocCore.gridCounts(blocks);
      shell.stat.textContent = grid.tables
        ? t('doc_page_stat_grid', '本页 {units} 个单元 · {tables} 张表 · 约 {chars} 字').replace('{units}', String(st.units)).replace('{tables}', String(grid.tables)).replace('{chars}', String(st.chars))
        : t('doc_page_stat', '本页 {units} 段 · 约 {chars} 字').replace('{units}', String(st.units)).replace('{chars}', String(st.chars));
    }
    function pageMessage(text, bad, hash) {
      shell.msg.textContent = text; shell.msg.className = 'docv-msg' + (bad ? ' bad' : ''); shell.msg.hidden = false;
      if (hash && deps.openSettings) { const a = el('a', '', ' ' + t('doc_go_settings', '去设置 →')); a.href = '#'; a.addEventListener('click', (e) => { e.preventDefault(); deps.openSettings(hash); }); shell.msg.append(a); }
    }

    // ── 文档语言推断（2026-09-13）：用户没手选时，先按脚本猜（汉字/假名/谚文…同步、免费），拉丁字母再问一次
    // 翻译引擎；结果写回 doc.lang（下拉随之显示，用户仍可改），此后这份文档采集的每张卡都带语言，不再是 und。
    // 每份文档只问一次（langAsked 落盘），样本取第一段（一整段属于本页，不会把别的页发出去）。
    async function inferDocLang(units, s) {
      const doc = state.doc;
      if (!doc || doc.lang || doc.langAsked || !units || !units.length) return;
      const sample = String((units.find((u) => u && u.text && u.text.trim().length >= 20) || units[0]).text || '');
      let code = '';
      try { code = (typeof LearnRules !== 'undefined' && LearnRules.guessLang) ? LearnRules.guessLang(sample) : ''; } catch (_) {}
      if (!code && deps.detectLang) { try { code = await deps.detectLang(sample, s); } catch (_) { code = ''; } }
      if (state.doc !== doc) return;
      doc.langAsked = true;
      if (code) doc.lang = code;
      try { await deps.store.put(doc); } catch (_) {}
      const sel = document.getElementById('docv-lang');
      if (sel && code && [...sel.options].some((o) => o.value === code)) sel.value = code;
    }

    // ── 页级引擎（事件/回调驱动，零 setInterval 轮询）─────────────────────
    function stopEngine() {
      if (state.tickTimer) { clearTimeout(state.tickTimer); state.tickTimer = null; }
      if (state.retryTimer) { clearTimeout(state.retryTimer); state.retryTimer = null; }
      state.engine = null;
      state.units = [];
    }
    function scheduleTick(engine, s) {
      if (state.engine !== engine || state.tickTimer) return;
      state.tickTimer = setTimeout(() => { state.tickTimer = null; tick(engine, s); }, 0);
    }
    function scheduleRetryTick(engine, s) {
      if (state.engine !== engine || state.retryTimer) return;
      state.retryTimer = setTimeout(() => { state.retryTimer = null; tick(engine, s); }, RETRY_WAIT_MS);
    }
    function startEngine(units, s) {
      stopEngine();
      state.units = units;
      inferDocLang(units, s);
      const cur = state.cur;
      // translate_fail（telemetry-design §3.4 裁定 B）：这条路此前只有成功数没有失败数，成功率
      // 算不出来。**每页至多一条** —— 这个 engine 本来就是按页建的，一页里十段全 401 是一件事。
      // 没有文件名、页文本、地址：只有引擎 id、错误码、状态码、通路。
      let failSent = false;
      let engine = null;
      engine = TranslationCore.createEngine({
        translate: (text) => Promise.resolve(deps.translate(text, s)).then(
          (out) => { scheduleTick(engine, s); return out; },
          (err) => { scheduleTick(engine, s); scheduleRetryTick(engine, s); throw err; }
        ),
        targetLang: () => (settingsCache && settingsCache.targetLang) || s.targetLang || TranslationCore.DEFAULT_TARGET_LANG,
        selectActive: (us) => us.filter((u) => u.page === cur),
        window: { AHEAD_MS: 0, GRACE_MS: 0, MAX_PER_TICK: 4, RETRY_GAP_MS: 800 },
        // §3.11 A：以前这里写死 ms: 0 —— 一个假的读数混在同一列里。文档这条路没有
        // 「从开启到第一段译文」可言（翻的是当前这一页），所以干脆不发这个字段。
        onOk: () => {
          if (!state.okSent) { state.okSent = true; track('translate_ok', { provider: String(s.provider || ''), kind: 'doc', surface: 'doc' }); }
          scheduleTick(engine, s);
        },
        onFail: (e) => {
          if (!failSent) {
            failSent = true;
            const fail = {
              provider: String(s.provider || ''),
              kind: 'doc',
              code: (e && typeof e.code === 'string') ? e.code : 'network',
              ...(Number.isInteger(e && e.status) ? { status: e.status } : {}),
              route: (e && e.route === 'proxy') ? 'proxy' : ((e && e.route === 'direct') ? 'direct' : ''),
            };
            if (Number.isInteger(e && e.ms)) fail.ms = e.ms;
            track('translate_fail', fail);
          }
          scheduleTick(engine, s);
        },
      });
      engine.setUnits(units);
      state.engine = engine;
      renderPage(units, engine, s);
      tick(engine, s);
    }
    let rows = new Map();
    function renderStar(u, s) {
      const star = el('button', 'star', u.starred ? '★' : '☆'); star.type = 'button'; star.title = t('doc_star', '收进复习');
      if (u.starred) star.classList.add('on');
      star.addEventListener('click', (e) => {
        e.stopPropagation();
        u.starred = !u.starred; star.textContent = u.starred ? '★' : '☆'; star.classList.toggle('on', !!u.starred);
        if (u.starred) maybeWrite(u, s, true);
      });
      return star;
    }
    function renderTr(u) {
      const tr = el('p', 'tr pending', t('doc_translating', '⏳ 翻译中…'));
      tr.addEventListener('click', (e) => e.stopPropagation());
      rows.set(u, { tr, key: '' });
      return tr;
    }
    function renderUnit(u, heading, s, quote, region) {
      const row = el('div', 'docv-unit');
      if (quote) row.classList.add('docv-quote');
      if (region === 'header' || region === 'footer') row.classList.add('docv-unit-hf');
      const body = el('div', 'body');
      body.append(el('p', 'orig' + (heading ? ' heading' : ''), u.text), renderTr(u));
      row.append(body, renderStar(u, s));
      row.addEventListener('click', () => row.classList.toggle('docv-on'));
      return row;
    }
    function renderTable(node, s, nested) {
      const table = el('table', 'docv-table');
      const tb = el('tbody');
      for (const row of node.rows || []) {
        const tr = el('tr');
        for (const cell of row.cells || []) {
          const td = el(cell.header ? 'th' : 'td');
          if (cell.id) td.dataset.cell = cell.id;
          if (cell.colspan > 1) td.colSpan = cell.colspan;
          if (cell.rowspan > 1) td.rowSpan = cell.rowspan;
          const box = el('div', 'docv-cell');
          const body = el('div', 'body');
          body.append(el('p', 'orig' + (cell.header ? ' heading' : ''), cell.text || ''));
          if (cell.units && cell.units.length) {
            const parts = el('div', 'docv-parts');
            for (const u of cell.units) parts.append(renderTr(u));
            body.append(parts);
          }
          for (const child of cell.nested || []) body.append(renderTable(child, s, true));
          box.append(body);
          if (cell.units && cell.units.length === 1) box.append(renderStar(cell.units[0], s));
          else if (cell.units && cell.units.length > 1) {
            const stars = el('div', 'docv-stars');
            for (const u of cell.units) stars.append(renderStar(u, s));
            box.append(stars);
          }
          td.append(box);
          td.addEventListener('click', () => td.classList.toggle('docv-on'));
          tr.append(td);
        }
        tb.append(tr);
      }
      table.append(tb);
      if (nested) return table;
      const scroll = el('div', 'docv-scroll');
      scroll.append(table);
      return scroll;
    }
    function renderList(items, s) {
      if (!items || !items.length) return null;
      const list = el(items[0].fmt === 'bullet' ? 'ul' : 'ol', 'docv-ol');
      for (const item of items) {
        const li = el('li', 'docv-li');
        const ilvl = item.ilvl || 0;
        if (ilvl > 0) li.style.marginLeft = (Math.min(ilvl, 8) * 1.5) + 'em';
        li.append(el('span', 'docv-marker', item.marker || ''), renderUnit(item.unit, !!item.heading, s, !!item.quote));
        if (item.children && item.children.length) {
          const child = renderList(item.children, s);
          if (child) li.append(child);
        }
        list.append(li);
      }
      return list;
    }
    function renderProtected(node, s) {
      const wrapBox = el('div', 'docv-protected');
      wrapBox.dataset.kind = node.type;
      const hd = el('div', 'docv-protected-hd');
      const badgeLabel = node.forceTranslate
        ? (node.type === 'formula'
          ? t('doc_formula_badge_on', '公式 · 已按需翻译')
          : t('doc_code_badge_on', '代码 · 已按需翻译'))
        : (node.type === 'formula'
          ? t('doc_formula_badge', '公式 · 原样保留')
          : t('doc_code_badge', '代码 · 原样保留'));
      const badge = el('span', 'docv-protected-tag' + (node.forceTranslate ? ' on' : ''), badgeLabel);
      hd.append(badge);
      if (!node.forceTranslate && typeof node.blockIdx === 'number' && state.pageBlocks && state.pageBlocks[node.blockIdx]) {
        const btn = el('button', 'docv-translate-anyway', t('doc_translate_anyway', '仍要翻译'));
        btn.type = 'button';
        btn.addEventListener('click', () => {
          if (btn.disabled) return;
          btn.disabled = true;
          const blk = state.pageBlocks && state.pageBlocks[node.blockIdx];
          if (!blk) return;
          blk.forceTranslate = true;
          rebuildCurrentPageUnits(s);
        });
        hd.append(btn);
      }
      const pre = el('pre', node.type === 'formula' ? 'docv-formula' : 'docv-code', node.text || '');
      wrapBox.append(hd, pre);
      if (node.forceTranslate && node.unit) {
        const trWrap = el('div', 'docv-protected-tr');
        trWrap.append(renderTr(node.unit));
        wrapBox.append(trWrap);
      }
      return wrapBox;
    }
    function rebuildCurrentPageUnits(s) {
      if (!state.pageBlocks || !state.doc) return;
      const prevByKey = new Map();
      for (const u of state.units || []) {
        if (!u) continue;
        const k = unitKey(u);
        prevByKey.set(k, u);
        if (u.tr) state.trByKey[k] = u.tr;
      }
      const nextUnits = DocCore.unitsFor(state.cur, state.pageBlocks, { showFilteredHeaderFooter: !!state.showFilteredHeaderFooter });
      for (const u of nextUnits) {
        const ukey = unitKey(u);
        const prev = prevByKey.get(ukey);
        if (prev) {
          if (prev.tr) u.tr = prev.tr;
          if (prev._written) u._written = true;
          if (prev.starred) u.starred = true;
        } else if (state.trByKey && state.trByKey[ukey]) {
          u.tr = state.trByKey[ukey];
        }
        if (state.writtenKeys && state.writtenKeys.has(ukey)) u._written = true;
      }
      updatePageStat(state.pageBlocks, nextUnits);
      startEngine(nextUnits, s);
    }
    function renderPage(units, engine, s) {
      shell.page.textContent = ''; rows = new Map();
      const blocks = state.pageBlocks || [];
      const hfCount = typeof DocCore.countFilteredHeaderFooter === 'function' ? DocCore.countFilteredHeaderFooter(blocks) : 0;
      if (hfCount > 0) {
        const hfBar = el('div', 'docv-hf-bar');
        const label = state.showFilteredHeaderFooter
          ? t('doc_hf_hide_pill', '已显示 {n} 处页眉/页脚 · 隐藏').replace('{n}', String(hfCount))
          : t('doc_hf_skipped_pill', '已自动跳过 {n} 处页眉/页脚 · 显示').replace('{n}', String(hfCount));
        const pill = el('button', 'docv-hf-pill', label);
        pill.type = 'button';
        pill.id = 'docv-hf-toggle';
        pill.setAttribute('aria-expanded', state.showFilteredHeaderFooter ? 'true' : 'false');
        pill.addEventListener('click', () => {
          if (pill.disabled) return;
          pill.disabled = true;
          state.showFilteredHeaderFooter = !state.showFilteredHeaderFooter;
          rebuildCurrentPageUnits(s);
        });
        hfBar.append(pill);
        shell.page.append(hfBar);
      }
      const nodes = DocCore.viewNodes(blocks, units, { showFilteredHeaderFooter: !!state.showFilteredHeaderFooter });
      shell.page.classList.toggle('docv-wide-table', wideTableReadingPage(nodes));
      let seen = 'body';
      for (const node of nodes) {
        const region = node.region || 'body';
        if (region !== 'body' && region !== seen) {
          const label = region === 'header' ? t('doc_region_header', '页眉') : t('doc_region_footer', '页脚');
          shell.page.append(el('p', 'docv-region', label));
        }
        seen = region;
        if (node.type === 'table') shell.page.append(renderTable(node, s, false));
        else if (node.type === 'code' || node.type === 'formula') shell.page.append(renderProtected(node, s));
        else if (node.type === 'list') {
          const list = renderList(node.items, s);
          if (list) shell.page.append(list);
        } else shell.page.append(renderUnit(node.unit, !!node.heading, s, !!node.quote, region));
      }
    }
    function tick(engine, s) {
      if (state.engine !== engine) return;
      engine.pump();
      let changed = false;
      let hasPending = false;
      for (const u of state.units) {
        const r = rows.get(u); if (!r) continue;
        const st = engine.stateOf(u);
        if (st.state !== 'done' && st.state !== 'error') hasPending = true;
        const key = st.state + '|' + (st.translation ? 'T' : '');
        if (key === r.key) continue;
        r.key = key;
        if (st.translation) {
          state.trByKey[unitKey(u)] = st.translation;
          const sameProtected = !!(u.fromProtected && String(st.translation).trim() === String(u.text || '').trim());
          r.tr.textContent = sameProtected
            ? t('doc_protected_unchanged', '原文全为代码/符号，无需翻译')
            : st.translation;
          r.tr.className = sameProtected ? 'tr unchanged' : 'tr';
          r.tr.onclick = null;
          maybeWrite(u, s, false);
          changed = true;
        }
        else if (st.state === 'error') { r.tr.textContent = t('doc_translate_failed', '翻译失败 · 点此重试'); r.tr.className = 'tr error'; r.tr.onclick = () => { engine.retry(u); r.key = ''; tick(engine, s); }; }
        else { r.tr.textContent = t('doc_translating', '⏳ 翻译中…'); r.tr.className = 'tr pending'; }
      }
      if (!hasPending && state.retryTimer) { clearTimeout(state.retryTimer); state.retryTimer = null; }
      if (changed) { persistTr(s); refreshExportBadge(); }
    }
    let persistTimer = null;
    function persistTr(s) {
      if (persistTimer) return;
      persistTimer = setTimeout(async () => {
        persistTimer = null;
        if (!state.doc || !state.units.length) return;
        const docId = state.doc.id;
        const pageNum = state.cur;
        const curBlocks = state.pageBlocks;
        const trMap = Object.assign({}, state.trByKey || {});
        for (const u of state.units) {
          if (u && u.tr) trMap[unitKey(u)] = u.tr;
        }
        const curWritten = state.writtenKeys ? Array.from(state.writtenKeys) : [];
        try {
          const cached = await deps.store.getPage(docId, pageNum);
          const mergedByKey = Object.assign({}, (cached && cached.trByKey) || {}, trMap);
          const blocks = (cached && cached.paras) || curBlocks || [];
          const defaultUnits = Array.isArray(blocks) && blocks.length
            ? DocCore.unitsFor(pageNum, blocks, { showFilteredHeaderFooter: false })
            : state.units;
          const tr = defaultUnits.map((u) => mergedByKey[unitKey(u)] || '');
          const mergedWritten = Array.from(new Set([].concat(Array.isArray(cached && cached.writtenKeys) ? cached.writtenKeys : [], curWritten)));
          await deps.store.putPage(docId, pageNum, Object.assign({}, cached || {}, {
            paras: (cached && cached.paras) || null,
            tr,
            trByKey: mergedByKey,
            writtenKeys: mergedWritten,
            triple: deps.engineTriple(s),
          }));
        } catch (_) {}
      }, 600);
    }

    // ── 进语料（§9.7）：译文首次渲染即算「看过」；宿主写 ─────────────────
    async function maybeWrite(u, s, starred) {
      const ukey = (u.blockId || '') + ':' + u.sub;
      if (!u.tr || u._written || (!starred && state.writtenKeys && state.writtenKeys.has(ukey))) return;
      const markedKey = !starred && state.writtenKeys;
      if (markedKey) state.writtenKeys.add(ukey);
      const pairs = (typeof LearnModel !== 'undefined' && LearnModel.splitPair) ? LearnModel.splitPair(u.text, u.tr, state.doc.lang || 'und', s.targetLang || '') : [{ text: u.text, tr: u.tr }];
      const cfg = { lang: state.doc.lang || 'und', targetLang: s.targetLang || '', captureOn: s.docCapture !== false, langs: s.learnRules && s.learnRules.langs, registry: deps.langs || [] };
      let wrote = 0;
      for (const p of pairs) {
        const unit = Object.assign({}, u, { starred: !!(starred || u.starred) });
        if (!DocCore.shouldWrite(unit, p, state.doc, cfg, deps.gates, state.counters)) continue;
        const draft = DocCore.draftFor(unit, p, state.doc, cfg);
        try { await deps.write(draft, DocCore.sourceFor(state.doc)); wrote++; } catch (_) { continue; }
        state.counters.page[state.cur] = (state.counters.page[state.cur] || 0) + 1; state.counters.total++;
      }
      if (wrote) {
        u._written = true;
        if (state.writtenKeys) state.writtenKeys.add(ukey);
        state.doc.captured = { total: state.counters.total, byPage: state.counters.page };
        try { await deps.store.touch(state.doc.id, { captured: state.doc.captured }); } catch (_) {}
        persistTr(s);
      } else if (markedKey && !u._written) {
        state.writtenKeys.delete(ukey);
      }
    }

    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('keydown', (e) => {
        if (!e || state.view !== 'doc' || !state.doc || activeDrawer) return;
        if (container && container.isConnected === false) return;
        if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
        if (String(e.key || '').toLowerCase() !== 'e') return;
        const tgt = e.target;
        const tag = tgt && tgt.tagName ? String(tgt.tagName).toUpperCase() : '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (tgt && tgt.isContentEditable)) return;
        e.preventDefault();
        openExportDrawer();
      });
    }

    showList();
    return { showList, openDoc, upload, openExportDrawer, state };
  }

  return { mount, wideTableReadingPage };
})();

export default DocView;
