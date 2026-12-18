// test/bel442-vision-v1.test.js — BEL-442 W4b: global free-grant Vision V1 (doc-view + quick-model + registry).
'use strict';
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq, loadModule, loadSrc } = require('./harness');

const ROOT = path.join(__dirname, '..');

function makeMiniDom() {
  class El {
    constructor(tag, doc) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.parentNode = null;
      this.id = '';
      this.className = '';
      this.dataset = {};
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.type = '';
      this.value = '';
      this.href = '';
      this.attrs = {};
      this.listeners = {};
      this._text = '';
      this.classList = {
        add: (...cs) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cs) set.add(c);
          this.className = [...set].join(' ');
        },
        remove: (...cs) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cs) set.delete(c);
          this.className = [...set].join(' ');
        },
        contains: (c) => this.className.split(/\s+/).includes(c),
        toggle: (c, force) => {
          const has = this.className.split(/\s+/).includes(c);
          const next = force === undefined ? !has : !!force;
          if (next) this.classList.add(c); else this.classList.remove(c);
          return next;
        },
      };
    }
    get textContent() {
      return this._text + this.children.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      this.children = [];
      this._text = v == null ? '' : String(v);
    }
    setAttribute(k, v) {
      this.attrs[k] = String(v);
      if (k === 'id') this.id = String(v);
    }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    removeAttribute(k) { delete this.attrs[k]; }
    appendChild(child) {
      if (typeof child === 'string') {
        const t = new El('#text', this.ownerDocument);
        t._text = child;
        child = t;
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    append(...nodes) { for (const n of nodes) this.appendChild(n); }
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
    click() {
      const ev = { preventDefault() {}, stopPropagation() {}, target: this };
      for (const fn of (this.listeners.click || [])) fn(ev);
    }
    closest() { return null; }
    _walk(out) {
      out.push(this);
      for (const c of this.children) c._walk(out);
    }
    getElementById(id) {
      const all = []; this._walk(all);
      return all.find((n) => n.id === id) || null;
    }
    querySelectorAll(sel) {
      const all = []; this._walk(all);
      if (sel.startsWith('#')) return all.filter((n) => n.id === sel.slice(1));
      if (sel.startsWith('.')) {
        const cls = sel.slice(1).split('.');
        return all.filter((n) => cls.every((c) => n.classList.contains(c)));
      }
      return all.filter((n) => n.tagName === sel.toUpperCase());
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  const doc = {
    head: null,
    body: null,
    createElement(tag) { return new El(tag, doc); },
    getElementById(id) { return doc.body.getElementById(id); },
  };
  doc.head = new El('head', doc);
  doc.body = new El('body', doc);
  const container = new El('div', doc);
  doc.body.appendChild(container);
  return { doc, container };
}

function mountDocView(opts) {
  const { doc, container } = makeMiniDom();
  const ctx = loadModule(['content/translation-core.js', 'content/learn-model.js', 'learn/doc-core.js', 'learn/doc-reader.js'], {
    window: {},
    document: doc,
    TextDecoder,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  });
  const docViewCtx = loadSrc('src/shared/doc-view.js', 'DocView', {
    window: ctx.window,
    document: doc,
    TranslationCore: ctx.TranslationCore,
    LearnModel: ctx.LearnModel,
    DocCore: ctx.DocCore,
    DocReader: ctx.DocReader,
    TextDecoder,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  });
  const view = docViewCtx.DocView.mount(container, opts);
  return { doc, container, view };
}

describe('BEL-442 W4b — Registry & EngineState.visionOf flavor split', () => {
  const GRANT_MODELS = require(path.join(ROOT, 'build', 'grant-models.config.js'));
  const PROVIDERS = require(path.join(ROOT, 'build', 'providers.config.js'));

  test('build/grant-models.config.js pins qwen3.8-flash and providers.config.js splits grant.vision by flavor', () => {
    eq(GRANT_MODELS.chat, 'qwen3.8-flash');
    const grant = PROVIDERS.find((p) => p.id === 'grant');
    deepEq(grant.vision, { global: true, china: false });
  });

  test('EngineState.visionOf allows global grant (vision:true) and hard-blocks China grant (vision:false) even with OCR model name', () => {
    const esGlobal = loadModule('content/engine-state.js', {
      window: { MT_PROVIDERS: [{ id: 'grant', type: 'chat-compat', grantOnly: true, needsKey: true, vision: true }] },
    }).EngineState;
    eq(esGlobal.visionOf('grant'), true);
    eq(esGlobal.visionOf('grant', 'qwen3.8-flash'), true);

    const esChina = loadModule('content/engine-state.js', {
      window: { MT_PROVIDERS: [{ id: 'grant', type: 'chat-compat', grantOnly: true, needsKey: true, vision: false }] },
    }).EngineState;
    eq(esChina.visionOf('grant'), false);
    eq(esChina.visionOf('grant', 'qwen3.5-ocr'), false);
    eq(esChina.visionOf('grant', 'qwen3-vl-plus'), false);
  });
});

describe('BEL-442 W4b — DocView V1 first-time Gate-F confirm + remember choice', () => {
  test('global grant image upload opens V1 confirm card with 0 OCR calls before click; clicking without remember runs OCR once without persisting', async () => {
    const imgRec = { id: 'img1', title: 'scan.png', kind: 'image', image: 'data:image/jpeg;base64,QUFB', pages: 1 };
    const pageStore = new Map();
    const ocrCalls = [];
    const trCalls = [];
    const consentCalls = [];
    const openedSettings = [];

    const store = {
      list: async () => [imgRec],
      get: async () => imgRec,
      put: async () => {},
      touch: async () => {},
      evict: async () => {},
      getPage: async (id, n) => pageStore.get(id + ':' + n) || null,
      putPage: async (id, n, val) => { pageStore.set(id + ':' + n, val); },
    };
    const settingsState = { provider: 'grant', targetLang: 'zh-CN', docCapture: false, grantVisionConsent: false };
    const { doc, view } = mountDocView({
      store,
      t: (k, fb) => k + ':' + fb,
      readSettings: async () => Object.assign({}, settingsState),
      engineTriple: () => 'grant||qwen3.8-flash',
      grantActive: () => true,
      visionOf: () => true,
      setGrantVisionConsent: async (v) => { consentCalls.push(v); settingsState.grantVisionConsent = v; },
      ocr: async (dataUri) => { ocrCalls.push(dataUri); return 'Hello from scanned page.'; },
      translate: async (text) => { trCalls.push(text); return '扫描页译文'; },
      openSettings: (h) => openedSettings.push(h),
      langs: [],
    });

    await view.showList();
    const priv = doc.getElementById('docv-privacy');
    ok(priv && priv.textContent.startsWith('doc_privacy_grant_vision:'), 'global grant list shows doc_privacy_grant_vision');

    await view.openDoc('img1', 1);
    eq(ocrCalls.length, 0, 'opening image on first run must NOT send pixels before confirmation');
    ok(doc.getElementById('docv-vision-confirm'), 'V1 confirm card must render');
    ok(doc.getElementById('docv-vision-remember'), 'remember checkbox must render');

    // Secondary BYOK button opens #quick settings
    doc.getElementById('docv-vision-byok').click();
    deepEq(openedSettings, ['#quick']);

    // Click primary button WITHOUT checking remember
    doc.getElementById('docv-vision-go').click();
    await new Promise((r) => setTimeout(r, 60));

    eq(consentCalls.length, 0, 'unchecked remember must NOT persist grantVisionConsent');
    eq(ocrCalls.length, 1, 'confirmed click triggers exactly 1 OCR call');
    eq(ocrCalls[0], 'data:image/jpeg;base64,QUFB');
    eq(trCalls.length, 1);
    eq(trCalls[0], 'Hello from scanned page.');
    ok(!doc.getElementById('docv-vision-confirm'), 'confirm card replaced by translated page');
  });

  test('checking remember persists grantVisionConsent and subsequent image auto-runs OCR; prefetch never sends unconsented image', async () => {
    const imgA = { id: 'imgA', title: 'a.jpg', kind: 'image', image: 'data:image/jpeg;base64,QQ==', pages: 1 };
    const imgB = { id: 'imgB', title: 'b.jpg', kind: 'image', image: 'data:image/jpeg;base64,Qg==', pages: 1 };
    const pageStore = new Map();
    const ocrCalls = [];
    const consentCalls = [];
    const settingsState = { provider: 'grant', targetLang: 'zh-CN', docCapture: false, grantVisionConsent: false };

    const store = {
      list: async () => [imgA, imgB],
      get: async (id) => (id === 'imgA' ? imgA : imgB),
      put: async () => {},
      touch: async () => {},
      evict: async () => {},
      getPage: async (id, n) => pageStore.get(id + ':' + n) || null,
      putPage: async (id, n, val) => { pageStore.set(id + ':' + n, val); },
    };
    const { doc, view } = mountDocView({
      store,
      readSettings: async () => Object.assign({}, settingsState),
      engineTriple: () => 'grant||qwen3.8-flash',
      grantActive: () => true,
      visionOf: () => true,
      setGrantVisionConsent: async (v) => { consentCalls.push(v); settingsState.grantVisionConsent = v; },
      ocr: async (dataUri) => { ocrCalls.push(dataUri); return 'Recognized line'; },
      translate: async () => '译文',
      langs: [],
    });

    await view.openDoc('imgA', 1);
    doc.getElementById('docv-vision-remember').checked = true;
    doc.getElementById('docv-vision-go').click();
    await new Promise((r) => setTimeout(r, 60));

    deepEq(consentCalls, [true], 'checked remember persists grantVisionConsent: true');
    eq(ocrCalls.length, 1);

    // Second image auto-runs OCR without confirm card
    await view.openDoc('imgB', 1);
    await new Promise((r) => setTimeout(r, 60));
    ok(!doc.getElementById('docv-vision-confirm'), 'no confirm card once remembered');
    eq(ocrCalls.length, 2, 'second image auto-OCRed');
  });

  test('China grant (visionOf:false) still blocks scanned page & shows doc_privacy_grant; OCR 402 shows exhausted CTA', async () => {
    const imgRec = { id: 'cn1', title: 'cn.png', kind: 'image', image: 'data:image/jpeg;base64,Q04=', pages: 1 };
    const ocrCalls = [];
    const store = {
      list: async () => [imgRec],
      get: async () => imgRec,
      put: async () => {},
      touch: async () => {},
      getPage: async () => null,
      putPage: async () => {},
    };
    const cn = mountDocView({
      store,
      t: (k, fb) => k + ':' + fb,
      readSettings: async () => ({ provider: 'grant', targetLang: 'zh-CN', grantVisionConsent: true }),
      engineTriple: () => 'grant||qwen-plus',
      grantActive: () => true,
      visionOf: () => false,
      ocr: async () => { ocrCalls.push(1); return 'x'; },
      translate: async () => 'y',
      openSettings: () => {},
      langs: [],
    });
    await cn.view.showList();
    ok(cn.doc.getElementById('docv-privacy').textContent.startsWith('doc_privacy_grant:'), 'China grant keeps doc_privacy_grant');
    await cn.view.openDoc('cn1', 1);
    eq(ocrCalls.length, 0, 'China grant never calls OCR even if grantVisionConsent=true');
    ok(cn.doc.getElementById('docv-page-msg').textContent.includes('doc_grant_no_image:'));

    // Global grant 402 credit_exhausted shows doc_ocr_exhausted with settings link
    const ex = mountDocView({
      store,
      t: (k, fb) => k + ':' + fb,
      readSettings: async () => ({ provider: 'grant', targetLang: 'zh-CN', grantVisionConsent: true }),
      engineTriple: () => 'grant||qwen3.8-flash',
      grantActive: () => true,
      visionOf: () => true,
      ocr: async () => { const e = new Error('credit_exhausted'); e.status = 402; e.code = 'credit_exhausted'; throw e; },
      translate: async () => 'y',
      openSettings: () => {},
      langs: [],
    });
    await ex.view.openDoc('cn1', 1);
    ok(ex.doc.getElementById('docv-page-msg').textContent.includes('doc_ocr_exhausted:'), '402 maps to doc_ocr_exhausted');
  });

  test('src/app/quick-model.js unlocks cloud OCR retry for global grant (vision===true) with Gate-F copy and blocks China grant (vision===false)', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'app', 'quick-model.js'), 'utf8');
    ok(/const canCloud = configured && \(onGrant \? vision === true : vision !== false\);/.test(src),
      'quick-model must gate grant cloud OCR strictly on vision === true');
    ok(/quick_shot_cloud_grant/.test(src) && /quick_shot_cloud_grant_note/.test(src),
      'quick-model must display dedicated Gate-F label and note on grant');
    ok(/TranslationAPI\.ocr\([^\n]*\{\s*surface:\s*'quick'\s*\}/.test(src),
      'quick-model cloudOcr must pass surface: quick attribution');
  });
});
