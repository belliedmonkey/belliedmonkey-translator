// test/bel405-dark-mode-contrast.test.js — BEL-405: Dark-mode default webpage translation contrast.
//
// Covers root cause surfaced by BM-Comp C1.1 (BEL-401 c11-09):
//   content-webpage.js unconditionally wrote inline `color:#56633f` on every `.mt-translation`,
//   clobbering bilingual.css dark-mode rules and failing WCAG AA (2.90:1 < 4.5:1) on dark surfaces
//   (#121212) regardless of OS prefers-color-scheme.
'use strict';

const fs = require('fs');
const path = require('path');
const { loadModule, describe, test, ok, eq, run } = require('./harness');
const PALETTE_CFG = require('../build/palette.config.js');
const { ratio, AA_TEXT } = require('../scripts/lib/contrast.js');

const ROOT = path.join(__dirname, '..');

function makeNode(tag, { text = '', parent = null, styleMap = {}, host = null } = {}) {
  const attrs = new Map();
  const children = [];
  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    textContent: text,
    isConnected: true,
    parentElement: parent,
    parentNode: host ? { host } : parent,
    children,
    dataset: {},
    style: { cssText: '', display: '' },
    className: '',
    classList: {
      add() {},
      contains(c) { return String(node.className || '').split(/\s+/).includes(c); },
    },
    _cs: Object.assign({
      backgroundColor: 'rgba(0, 0, 0, 0)',
      color: 'rgb(28, 25, 23)',
      fontFamily: 'Georgia, serif',
      fontSize: '16px',
      fontWeight: '400',
      fontStyle: 'normal',
      lineHeight: '24px',
      letterSpacing: 'normal',
      textAlign: 'start',
      display: 'block',
      whiteSpace: 'normal',
      overflow: 'visible',
      overflowY: 'visible',
      height: 'auto',
      maxHeight: 'none',
      direction: 'ltr',
    }, styleMap),
    get nextElementSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx >= 0 ? (this.parentElement.children[idx + 1] || null) : null;
    },
    get previousElementSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx > 0 ? (this.parentElement.children[idx - 1] || null) : null;
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) { attrs.delete(k); },
    matches() { return false; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    appendChild(child) {
      if (child && typeof child === 'object') {
        child.parentElement = this;
        child.parentNode = this;
        this.children.push(child);
      }
      return child;
    },
    insertAdjacentElement(pos, el) {
      if (!this.parentElement) return el;
      const list = this.parentElement.children;
      const idx = list.indexOf(this);
      el.parentElement = this.parentElement;
      el.parentNode = this.parentElement;
      if (pos === 'afterend' && idx >= 0) list.splice(idx + 1, 0, el);
      else if (pos === 'beforebegin' && idx >= 0) list.splice(idx, 0, el);
      else list.push(el);
      return el;
    },
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
      this.isConnected = false;
    },
    getBoundingClientRect() {
      return { top: 20, bottom: 60, left: 20, right: 600, width: 580, height: 40 };
    },
    addEventListener() {},
    removeEventListener() {},
  };
  if (parent) parent.children.push(node);
  return node;
}

function extractInlineColor(cssText) {
  const m = /(?:^|;)\s*color\s*:\s*([^;]+)/i.exec(String(cssText || ''));
  return m ? m[1].trim() : '';
}

function renderNodesWithWebpageTranslator({ nodes, settings, translations, prefersDark = false }) {
  const body = makeNode('body', { styleMap: { backgroundColor: 'rgba(0, 0, 0, 0)' } });
  const document = {
    body,
    documentElement: makeNode('html', { styleMap: { backgroundColor: 'rgba(0, 0, 0, 0)' } }),
    createElement(tag) { return makeNode(tag); },
    createTextNode(t) { return { nodeType: 3, textContent: String(t) }; },
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    addEventListener() {},
    removeEventListener() {},
    getSelection: () => null,
  };
  const window = {
    MT_PALETTE: Object.assign({}, PALETTE_CFG.runtime),
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    matchMedia: (q) => ({ matches: prefersDark && /prefers-color-scheme:\s*dark/i.test(q) }),
  };
  const trMap = new Map();
  nodes.forEach((n, i) => trMap.set(n, translations[i] || `【译】${n.textContent}`));

  const ctx = loadModule('content-webpage.js', {
    DOMProcessor: {
      TRANSLATION_CLASS: 'mt-translation',
      TRANSLATABLE_ATTR: 'data-mt-tr',
      PROCESSED_ATTR: 'data-mt-processed',
      collectUnits: () => nodes,
      getTextContent: (n) => n.textContent,
    },
    TranslationCore: {
      DEFAULT_TARGET_LANG: 'zh-CN',
      MSG: { loading: 'loading', error: 'error' },
      t: (_k, fb) => fb,
      createEngine: () => {
        let unitList = [];
        return {
          get units() { return unitList; },
          setUnits(u) { unitList = u; },
          stateOf(u) { return { state: 'done', translation: trMap.get(u.node) || '' }; },
          pump() {},
          retry() {},
          reset() {},
        };
      },
    },
    TranslationAPI: { translate: async () => '' },
    document,
    window,
    getComputedStyle: (el) => (el && el._cs) || {},
    location: { hostname: 'example.com', href: 'https://example.com/', pathname: '/', search: '' },
    MutationObserver: class { observe() {} disconnect() {} },
    setInterval: () => 0,
    clearInterval() {},
    setTimeout: () => 0,
    clearTimeout() {},
  });

  ctx.WebpageTranslator.enable(Object.assign({
    enabled: true,
    targetLang: 'zh-CN',
    provider: 'google',
    fontSize: '1.0',
  }, settings));

  return nodes.map((n) => n.__mtTrans);
}

describe('BEL-405 — Palette registry dark-surface default token', () => {
  test('build/palette.config.js exposes runtime.textColorDark (#aebf92) passing WCAG AA on dark surfaces', () => {
    eq(PALETTE_CFG.runtime.textColor, '#56633f');
    eq(PALETTE_CFG.runtime.textColorDark, '#aebf92');
    ok(ratio(PALETTE_CFG.runtime.textColor, '#ffffff') >= AA_TEXT, 'light default must pass WCAG AA on #ffffff');
    const dark12 = ratio(PALETTE_CFG.runtime.textColorDark, '#121212');
    ok(dark12 >= 9.0, `dark default on #121212 expected >= 9.0:1, got ${dark12.toFixed(2)}:1`);
    ok(ratio(PALETTE_CFG.runtime.textColorDark, '#0f172a') >= AA_TEXT, 'dark default must pass AA on darkBg #0f172a');
    ok(ratio(PALETTE_CFG.runtime.textColorDark, '#2a211c') >= AA_TEXT, 'dark default must pass AA on warmDarkBg #2a211c');
  });
});

describe('BEL-405 — WebpageTranslator adaptive dark-surface default contrast & custom-color precedence', () => {
  test('dark #121212 ancestor with unset textColor ("") picks #aebf92 (>= 9.0:1) while #ffffff card keeps #56633f (>= 4.5:1)', () => {
    const body = makeNode('body', { styleMap: { backgroundColor: 'rgb(18, 18, 18)', color: 'rgb(232, 230, 227)' } });
    const darkZone = makeNode('section', { parent: body, styleMap: { backgroundColor: 'rgb(18, 18, 18)', color: 'rgb(232, 230, 227)' } });
    const darkP = makeNode('p', { parent: darkZone, text: 'Dark theme paragraph.', styleMap: { color: 'rgb(232, 230, 227)' } });
    const lightZone = makeNode('section', { parent: body, styleMap: { backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(28, 25, 23)' } });
    const lightP = makeNode('p', { parent: lightZone, text: 'Light theme card inside dark page.', styleMap: { color: 'rgb(28, 25, 23)' } });

    const [darkTr, lightTr] = renderNodesWithWebpageTranslator({
      nodes: [darkP, lightP],
      settings: { textColor: '' },
      translations: ['深色主题段落。', '深色页面里的浅色卡片。'],
      prefersDark: false,
    });

    const darkColor = extractInlineColor(darkTr.style.cssText);
    const lightColor = extractInlineColor(lightTr.style.cssText);
    eq(darkColor, '#aebf92', `dark surface must switch to #aebf92, got ${darkColor}`);
    eq(lightColor, '#56633f', `light card must keep #56633f, got ${lightColor}`);
    ok(ratio(darkColor, '#121212') >= 9.0);
    ok(ratio(lightColor, '#ffffff') >= AA_TEXT);
  });

  test('stored default textColor ("#56633f" from background.js / content-main.js) also adapts to #aebf92 on dark #121212', () => {
    const darkSection = makeNode('section', { styleMap: { backgroundColor: 'rgb(18, 18, 18)' } });
    const darkP = makeNode('p', { parent: darkSection, text: 'Dark surface with stored default color.', styleMap: { color: 'rgb(240, 240, 240)' } });

    const [darkTr] = renderNodesWithWebpageTranslator({
      nodes: [darkP],
      settings: { textColor: '#56633f' },
      translations: ['使用存储默认色的深色表面。'],
      prefersDark: false,
    });

    eq(extractInlineColor(darkTr.style.cssText), '#aebf92');
  });

  test('semi-transparent dark card rgba(255,255,255,0.12) over #121212 resolves dark; rgba(0,0,0,0.15) over #ffffff resolves light', () => {
    const darkBody = makeNode('body', { styleMap: { backgroundColor: 'rgb(18, 18, 18)' } });
    const glassCard = makeNode('div', { parent: darkBody, styleMap: { backgroundColor: 'rgba(255, 255, 255, 0.12)' } });
    const darkP = makeNode('p', { parent: glassCard, text: 'Glass dark card text.' });

    const lightBody = makeNode('body', { styleMap: { backgroundColor: 'rgb(255, 255, 255)' } });
    const tintedCard = makeNode('div', { parent: lightBody, styleMap: { backgroundColor: 'rgba(0, 0, 0, 0.15)' } });
    const lightP = makeNode('p', { parent: tintedCard, text: 'Subtle gray card on white.' });

    const [darkTr, lightTr] = renderNodesWithWebpageTranslator({
      nodes: [darkP, lightP],
      settings: { textColor: '#56633f' },
      translations: ['半透明深色卡片。', '浅色底上的浅灰卡片。'],
    });

    eq(extractInlineColor(darkTr.style.cssText), '#aebf92');
    eq(extractInlineColor(lightTr.style.cssText), '#56633f');
  });

  test('all-transparent ancestors fall back to light text color (> 0.5 luminance) OR prefers-color-scheme: dark', () => {
    const root1 = makeNode('div');
    const lightTextP = makeNode('p', { parent: root1, text: 'Light ink on transparent dark canvas.', styleMap: { color: 'rgb(232, 230, 227)' } });

    const root2 = makeNode('div');
    const darkTextP = makeNode('p', { parent: root2, text: 'Dark ink on transparent canvas.', styleMap: { color: 'rgb(28, 25, 23)' } });

    const [trLightTextLightOs, trDarkTextLightOs] = renderNodesWithWebpageTranslator({
      nodes: [lightTextP, darkTextP],
      settings: { textColor: '' },
      translations: ['浅字无底色。', '深字浅系统。'],
      prefersDark: false,
    });
    eq(extractInlineColor(trLightTextLightOs.style.cssText), '#aebf92', 'light text (>0.5 lum) implies dark backdrop');
    eq(extractInlineColor(trDarkTextLightOs.style.cssText), '#56633f', 'dark text + light OS implies light backdrop');

    const root3 = makeNode('div');
    const darkOsP = makeNode('p', { parent: root3, text: 'Transparent ancestors under OS dark mode.', styleMap: { color: 'rgb(28, 25, 23)' } });
    const [trDarkOs] = renderNodesWithWebpageTranslator({
      nodes: [darkOsP],
      settings: { textColor: '' },
      translations: ['深色系统兜底。'],
      prefersDark: true,
    });
    eq(extractInlineColor(trDarkOs.style.cssText), '#aebf92', 'prefers-color-scheme: dark fallback');
  });

  test('explicit user custom textColor is honored unchanged even on dark #121212 surface', () => {
    const darkZone = makeNode('section', { styleMap: { backgroundColor: 'rgb(18, 18, 18)' } });
    const darkP = makeNode('p', { parent: darkZone, text: 'User chose explicit orange.' });

    const [tr] = renderNodesWithWebpageTranslator({
      nodes: [darkP],
      settings: { textColor: '#ff6600' },
      translations: ['用户自定义橙色。'],
      prefersDark: true,
    });
    eq(extractInlineColor(tr.style.cssText), '#ff6600', 'user custom color must take precedence');
  });

  test('interleaved multi-paragraph unit on dark #121212 uses #aebf92 on translation rows and preserves source color on original rows', () => {
    const darkZone = makeNode('section', { styleMap: { backgroundColor: 'rgb(18, 18, 18)', color: 'rgb(232, 230, 227)' } });
    const blob = makeNode('div', {
      parent: darkZone,
      text: 'Paragraph one.\n\nParagraph two.',
      styleMap: { color: 'rgb(232, 230, 227)', whiteSpace: 'pre-wrap' },
    });

    const [holder] = renderNodesWithWebpageTranslator({
      nodes: [blob],
      settings: { textColor: '#56633f' },
      translations: ['第一段。\n\n第二段。'],
      prefersDark: false,
    });

    eq(holder.dataset.interleave, '1');
    eq(holder.children.length, 4);
    eq(extractInlineColor(holder.children[0].style.cssText), 'rgb(232, 230, 227)');
    eq(extractInlineColor(holder.children[1].style.cssText), '#aebf92');
    eq(extractInlineColor(holder.children[2].style.cssText), 'rgb(232, 230, 227)');
    eq(extractInlineColor(holder.children[3].style.cssText), '#aebf92');
  });

  test('docs/interaction-spec.md documents adaptive dark-surface default color & custom-color precedence (UX-01)', () => {
    const spec = fs.readFileSync(path.join(ROOT, 'docs', 'interaction-spec.md'), 'utf8');
    ok(spec.includes('textColorDark'), 'interaction-spec.md should document textColorDark adaptive default');
  });
});

if (require.main === module) {
  run().then((pass) => process.exit(pass ? 0 : 1));
}
