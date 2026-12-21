// shared/engine-fields-view.jsx — engine-fields 的唯一视图实现（BEL-349 / §10.10）。
//
// 纯规则层在 src/shared/engine-fields.js（visibility / populate / SLOTS /
// engineSummaryStatus，两宿主直 import）；本文件为两宿主（扩展 options / onboard
// 与宿主 App settings-view）共享的唯一命令式孤岛（§10.5）：
//
//   · 保留全部 19 个既有 DOM id 与行级 hidden 纪律（§10.4）。
//   · 全部 3–4 个能力槽统一带密钥显隐眼睛按钮（chat 用 #toggle-eye，其余用 #<key>-eye）、
//     地址失焦内联形状校验（EngineTest.shapeHint）、grantOnly/device- 选中保活。
//   · 支持 storageKeys 覆写（App notes 槽渲染 notes-* DOM id、读写基础翻译键，避免
//     App 接触 notesProvider* 造成 resolveConfig 漂移）、sentinel 覆写与 deviceOk 透传。
//   · 支持可选自检按钮（onTest / onTestResult）与 syncValues() 无重建回填。
//   · 零 innerHTML / 零裸 hex。

import { SLOTS, fieldLabels, visibility, populate, modelOnEngineSwitch, keyMismatchHint, injectStyle } from './engine-fields.js';
import Registry from '../lib/registry.js';

function createEyeButton(doc, id, titleText, inputEl) {
  const NS = 'http://www.w3.org/2000/svg';
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = 'icon-btn ef-eye';
  btn.id = id;
  btn.title = titleText;
  btn.setAttribute('aria-label', titleText);
  btn.setAttribute('aria-pressed', 'false');
  btn.dataset.efEye = '1';
  if (typeof doc.createElementNS === 'function') {
    const svg = doc.createElementNS(NS, 'svg');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('aria-hidden', 'true');
    const path = doc.createElementNS(NS, 'path');
    path.setAttribute('d', 'M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z');
    const circle = doc.createElementNS(NS, 'circle');
    circle.setAttribute('cx', '12');
    circle.setAttribute('cy', '12');
    circle.setAttribute('r', '3');
    svg.appendChild(path);
    svg.appendChild(circle);
    btn.appendChild(svg);
  }
  btn.addEventListener('click', () => {
    const showing = inputEl.type === 'text';
    inputEl.type = showing ? 'password' : 'text';
    btn.setAttribute('aria-pressed', showing ? 'false' : 'true');
  });
  return btn;
}

export function render(container, opts) {
  if (!container) return null;
  const o = opts || {};
  const spec = SLOTS[o.slot];
  if (!spec) return null;
  const t = o.t || ((k, fb) => fb);
  const doc = container.ownerDocument || document;
  let curEntries = o.entries || Registry[spec.registry]() || [];
  let curDeviceOk = !!o.deviceOk;
  const keys = o.storageKeys || spec.keys;
  const ids = o.ids || spec.ids;
  const values = o.values || {};
  injectStyle(doc);

  const el = (tag, cls, txt) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (txt != null) n.textContent = txt;
    return n;
  };
  const emit = (patch) => { if (typeof o.onChange === 'function') o.onChange(patch); };

  const baseLabels = fieldLabels(o.slot, t);
  const L = o.labels ? Object.assign({}, baseLabels, o.labels) : baseLabels;
  const sentinelOf = () => (o.sentinel !== undefined
    ? o.sentinel
    : (spec.sentinelKey ? { value: '', text: L.sentinel } : null));

  const box = el('div', 'ef-slot');
  if (o.head !== false) box.append(el('div', 'ef-head', L.head));

  // 引擎行
  const engineRow = el('div', 'ef-row');
  const engineLabel = el('label', null, L.engine);
  engineLabel.setAttribute('for', ids.engine);
  const sel = doc.createElement('select');
  sel.id = ids.engine;
  populate(sel, curEntries, {
    t,
    selected: values[keys.engine] || '',
    sentinel: sentinelOf(),
    deviceOk: curDeviceOk,
  });
  let lastEngineId = sel.value;
  engineRow.append(engineLabel, sel);
  box.append(engineRow);

  const labRefs = { engine: engineLabel };
  let eyeBtn = null;
  // 其余三行：始终建出、只切 hidden（§10.4）。
  const rows = {};
  const rowSuffix = { key: 'key-field', baseUrl: 'base-field', model: 'model-field' };
  for (const f of ['key', 'baseUrl', 'model']) {
    const row = el('div', 'ef-row');
    if (o.rowPrefix) row.id = `${o.rowPrefix}-${rowSuffix[f]}`;
    const lab = el('label', null, L[f]);
    lab.setAttribute('for', ids[f]);
    labRefs[f] = lab;
    const inp = doc.createElement('input');
    inp.id = ids[f];
    inp.type = f === 'key' ? 'password' : (f === 'baseUrl' ? 'url' : 'text');
    inp.autocomplete = 'off';
    inp.autocapitalize = 'none';
    inp.spellcheck = false;
    inp.value = values[keys[f]] || '';
    inp.addEventListener('input', () => emit({ [keys[f]]: inp.value.trim() }));
    const wrap = el('div', 'input-row');
    wrap.append(inp);
    if (f === 'key' && o.eye !== false) {
      const eyeId = o.eyeId || (o.slot === 'chat' ? 'toggle-eye' : `${ids.key}-eye`);
      eyeBtn = createEyeButton(doc, eyeId, t('toggle_show_hide', '显示/隐藏'), inp);
      wrap.append(eyeBtn);
    }
    row.append(lab, wrap);
    box.append(row);
    rows[f] = { row, input: inp, inputRow: wrap };
  }

  // 地址失焦即判（#385）：判据与文案统一问 EngineTest.shapeHint。
  const shapeNote = el('p', 'ef-field-note');
  shapeNote.hidden = true;
  rows.baseUrl.row.append(shapeNote);
  let curT = t;
  function paintShape() {
    const hint = (typeof EngineTest !== 'undefined' && typeof EngineTest.shapeHint === 'function')
      ? EngineTest.shapeHint(rows.baseUrl.input.value, curT) : '';
    shapeNote.textContent = hint;
    shapeNote.hidden = !hint;
  }
  rows.baseUrl.input.addEventListener('blur', paintShape);
  rows.baseUrl.input.addEventListener('input', () => { if (!shapeNote.hidden) paintShape(); });

  // BEL-482：密钥归属/免费额度令牌跨引擎内联防呆提示（与 shapeNote 同款 .ef-field-note）。
  const keyNote = el('p', 'ef-field-note');
  keyNote.id = `${ids.key}-mismatch`;
  keyNote.hidden = true;
  rows.key.row.append(keyNote);
  let curKeyOwner = keys.owner ? String(values[keys.owner] || '').trim() : '';
  let syncedKey = String(values[keys.key] || '').trim();
  function paintKeyHint() {
    const cur = curEntries.find((e) => e.id === sel.value) || null;
    const val = String(rows.key.input.value || '').trim();
    // 用户正在输入框中替换成新 key 时，不拿旧 key 的 owner 误报；仍立即拦截新输入的 bmg_ 令牌。
    const effectiveOwner = val === syncedKey ? curKeyOwner : '';
    const hint = keyMismatchHint({
      engineId: sel.value,
      apiKey: val,
      keyOwner: effectiveOwner,
      isGrantOnly: !!(cur && cur.grantOnly),
    }, curT);
    keyNote.textContent = hint;
    keyNote.hidden = !hint;
  }
  rows.key.input.addEventListener('input', paintKeyHint);
  rows.key.input.addEventListener('change', paintKeyHint);

  let hiddenAll = false;
  function paint(paintOpts) {
    if (paintOpts && typeof paintOpts.hiddenAll === 'boolean') hiddenAll = paintOpts.hiddenAll;
    const cur = curEntries.find((e) => e.id === sel.value) || null;
    const v = visibility(cur);
    const isGrantOnly = !!(cur && cur.grantOnly);
    paintShape();
    paintKeyHint();
    rows.key.row.hidden = hiddenAll || !v.key || isGrantOnly;
    if (isGrantOnly) {
      rows.key.input.type = 'password';
      if (eyeBtn) eyeBtn.setAttribute('aria-pressed', 'false');
    }
    rows.baseUrl.row.hidden = hiddenAll || !v.baseUrl;
    rows.model.row.hidden = hiddenAll || !v.model;
    rows.baseUrl.input.placeholder = v.basePlaceholder;
    rows.model.input.placeholder = v.modelPlaceholder;
  }

  function setKeyOwner(nextOwner, nextKey) {
    curKeyOwner = String(nextOwner == null ? '' : nextOwner).trim();
    if (nextKey !== undefined) syncedKey = String(nextKey == null ? '' : nextKey).trim();
    else syncedKey = String(rows.key.input.value || '').trim();
    paintKeyHint();
  }

  // 无重建同步存储值（不丢失节点引用与宿主监听，且保留 grantOnly / device- 选中项）。
  function syncValues(nextValues, syncOpts) {
    const nv = nextValues || {};
    const so = syncOpts || {};
    const nextT = so.t || t;
    curT = nextT;
    if (so.entries) curEntries = so.entries;
    if (typeof so.deviceOk === 'boolean') curDeviceOk = so.deviceOk;
    if (so.t || so.labels) {
      const t = nextT;
      const nextL = Object.assign({}, fieldLabels(o.slot, t), so.labels || {});
      for (const f of ['engine', 'key', 'baseUrl', 'model']) {
        if (labRefs[f] && nextL[f] != null) labRefs[f].textContent = nextL[f];
      }
      if (eyeBtn) {
        const titleTxt = t('toggle_show_hide', '显示/隐藏');
        eyeBtn.title = titleTxt;
        eyeBtn.setAttribute('aria-label', titleTxt);
      }
    }
    populate(sel, curEntries, {
      t: nextT,
      selected: nv[keys.engine] !== undefined ? (nv[keys.engine] || '') : sel.value,
      sentinel: so.sentinel !== undefined ? so.sentinel : sentinelOf(),
      deviceOk: curDeviceOk,
    });
    lastEngineId = sel.value;
    if (keys.key in nv) {
      rows.key.input.value = nv[keys.key] || '';
      syncedKey = String(nv[keys.key] || '').trim();
    }
    if (keys.owner && keys.owner in nv) curKeyOwner = String(nv[keys.owner] || '').trim();
    if (keys.baseUrl in nv) rows.baseUrl.input.value = nv[keys.baseUrl] || '';
    if (keys.model in nv) rows.model.input.value = nv[keys.model] || '';
    paint(so);
  }

  sel.addEventListener('change', () => {
    const prevEngine = lastEngineId;
    const nextEngine = sel.value;
    lastEngineId = nextEngine;
    const switched = prevEngine !== nextEngine;
    const hadBase = switched && !!rows.baseUrl.input.value.trim();
    if (switched) rows.baseUrl.input.value = '';
    const mRes = modelOnEngineSwitch(prevEngine, nextEngine, rows.model.input.value);
    if (switched) rows.model.input.value = mRes.value;
    paint();
    const patch = { [keys.engine]: nextEngine };
    if (switched) {
      patch[keys.baseUrl] = '';
      patch[keys.model] = mRes.value;
      patch._switchedEngine = true;
    }
    if (hadBase) patch._clearedBase = true;
    if (mRes.cleared) patch._clearedModel = true;
    emit(patch);
  });

  // 可选自检按钮
  let testNote = null;
  if (typeof o.onTest === 'function') {
    const wrap = el('div', 'ef-test');
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'ef-test-btn';
    if (o.testBtnId) btn.id = o.testBtnId;
    btn.textContent = o.testBtnText || t('engine_test', '测试连接');
    testNote = el('p', 'ef-test-note');
    if (o.testNoteId) testNote.id = o.testNoteId;
    testNote.hidden = true;
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      btn.disabled = true;
      testNote.hidden = false;
      testNote.className = 'ef-test-note';
      testNote.textContent = t('engine_testing', '测试中…');
      try {
        const r = await o.onTest();
        testNote.className = 'ef-test-note ok';
        testNote.textContent = EngineTest.format(r, null, t);
        if (typeof o.onTestResult === 'function') o.onTestResult({ ok: true, result: r });
      } catch (e) {
        testNote.className = 'ef-test-note bad';
        testNote.textContent = EngineTest.format(null, e, t);
        if (typeof o.onTestResult === 'function') o.onTestResult({ ok: false, error: e });
      } finally {
        btn.disabled = false;
      }
    });
    wrap.append(btn, testNote);
    box.append(wrap);
  }

  paint();
  container.append(box);
  return {
    el: box,
    select: sel,
    paint,
    paintShape,
    paintKeyHint,
    setKeyOwner,
    syncValues,
    rows,
    ids,
    keys,
    testNote,
  };
}
