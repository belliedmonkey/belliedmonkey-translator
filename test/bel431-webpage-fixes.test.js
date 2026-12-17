// test/bel431-webpage-fixes.test.js — BEL-431 TDD regression suite:
//   1. PROD-W2-01: Unmarked KaTeX (.katex-html / .katex-mathml / .katex [aria-hidden="true"])
//      and MathJax (.MathJax / .MathJax_Display / mjx-container) exclusion in DOMProcessor
//      without breaking domain-design §3 1A-1 non-math aria-hidden cards or inline code/math text.
//   2. PROD-W2-02: Native CJK/JA/KO technical prose with 1-3 isolated Latin brand/term tokens
//      skips cleanly in TranslationCore.isAlreadyTargetLanguage() while keeping 0% foreign
//      false-skip and preserving all existing bilingual/English-clause translation guards.
//   3. M5 qwen-mt-uni: Contract & perf-ledger guard verification (shipped qwen_mt stays
//      qwen-mt-flash, qwen-mt-uni stays unreachable/unrecommended, WireFormat domain design intact).
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, loadModule, run } = require('./harness');
const W2 = require('../eval/bench/runners/web-quality.js');
const CompWeb = require('../eval/bench/runners/comp-web.js');
const WireFormat = require('../extension/content/wire-format.js');
const PROVIDERS = require('../build/providers.config.js');
const PERF_LEDGER = require('../build/perf-ledger.config.js');
const { PICKS } = require('../build/recommend.config.js');

const ROOT = path.join(__dirname, '..');

// ── Minimal realistic DOM environment for DOMProcessor unit tests ────────────

function createMiniDom() {
  class FakeElement {
    constructor(tag, opts = {}) {
      this.nodeType = 1;
      this.tagName = String(tag).toUpperCase();
      this._attrs = Object.create(null);
      this._classes = new Set();
      this.childNodes = [];
      this.parentElement = null;
      this.isContentEditable = !!opts.contentEditable;
      this._cs = Object.assign({
        display: FakeElement.defaultDisplay(this.tagName),
        visibility: 'visible',
        opacity: '1',
        overflowY: 'visible',
        fontSize: '16px',
        lineHeight: '24px',
        maxHeight: 'none',
        webkitLineClamp: 'none',
        whiteSpace: 'normal',
        textOverflow: 'clip',
      }, opts.style || {});
      this._rect = Object.assign({ width: 400, height: 28, top: 0, left: 0, right: 400, bottom: 28 }, opts.rect || {});
      if (opts.id) this.setAttribute('id', opts.id);
      if (opts.className) this.setAttribute('class', opts.className);
      if (opts.attrs) {
        for (const [k, v] of Object.entries(opts.attrs)) this.setAttribute(k, v);
      }
      const self = this;
      this.classList = {
        contains(c) { return self._classes.has(c); },
        add(c) { self._classes.add(c); },
        remove(c) { self._classes.delete(c); },
      };
      this.style = {};
    }

    static defaultDisplay(tagUpper) {
      const inline = new Set(['SPAN', 'A', 'CODE', 'KBD', 'SAMP', 'VAR', 'SUP', 'SUB', 'STRONG', 'EM', 'B', 'I', 'SMALL', 'MATH', 'MJX-CONTAINER']);
      return inline.has(tagUpper) ? 'inline' : 'block';
    }

    get children() {
      return this.childNodes.filter((n) => n.nodeType === 1);
    }

    get className() {
      return [...this._classes].join(' ');
    }

    set className(v) {
      this._classes = new Set(String(v || '').trim().split(/\s+/).filter(Boolean));
      this._attrs.class = this.className;
    }

    get textContent() {
      return this.childNodes.map((n) => n.textContent || '').join('');
    }

    setAttribute(k, v) {
      const key = String(k);
      const val = String(v);
      this._attrs[key] = val;
      if (key === 'class') {
        this._classes = new Set(val.trim().split(/\s+/).filter(Boolean));
      }
      if (key === 'id') this.id = val;
    }

    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null;
    }

    hasAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this._attrs, k);
    }

    removeAttribute(k) {
      delete this._attrs[k];
    }

    appendChild(child) {
      if (typeof child === 'string') {
        this.childNodes.push({ nodeType: 3, textContent: child, parentElement: this });
        return child;
      }
      child.parentElement = this;
      this.childNodes.push(child);
      return child;
    }

    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }

    matches(selectorList) {
      const parts = String(selectorList).split(',').map((s) => s.trim()).filter(Boolean);
      return parts.some((sel) => {
        if (sel.startsWith('.')) return this._classes.has(sel.slice(1));
        if (sel.startsWith('#')) return this.id === sel.slice(1);
        const attrMatch = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(sel);
        if (attrMatch) {
          if (attrMatch[2] === undefined) return this.hasAttribute(attrMatch[1]);
          return this.getAttribute(attrMatch[1]) === attrMatch[2];
        }
        return this.tagName.toLowerCase() === sel.toLowerCase();
      });
    }

    closest(selectorList) {
      let cur = this;
      while (cur) {
        if (cur.matches(selectorList)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    querySelectorAll(selectorList) {
      const out = [];
      const visit = (el) => {
        for (const c of el.children) {
          if (c.matches(selectorList)) out.push(c);
          visit(c);
        }
      };
      visit(this);
      return out;
    }

    getBoundingClientRect() {
      return this._rect;
    }
  }

  const body = new FakeElement('body');
  const doc = {
    body,
    documentElement: new FakeElement('html'),
    getElementById(id) {
      return body.querySelectorAll('#' + id)[0] || null;
    },
    querySelectorAll(sel) {
      return body.querySelectorAll(sel);
    },
    createTreeWalker(root, _whatToShow, filter) {
      const accepted = [];
      const walk = (el) => {
        for (const c of el.children) {
          const verdict = filter && filter.acceptNode ? filter.acceptNode(c) : 1;
          if (verdict === 2) continue; // FILTER_REJECT prunes subtree
          if (verdict === 1) accepted.push(c);
          walk(c);
        }
      };
      walk(root);
      let idx = -1;
      return {
        nextNode() {
          idx += 1;
          return idx < accepted.length ? accepted[idx] : null;
        },
      };
    },
  };
  doc.documentElement.appendChild(body);

  function h(tag, opts, ...children) {
    const el = new FakeElement(tag, opts);
    for (const c of children) {
      if (c != null) el.appendChild(c);
    }
    return el;
  }

  const Node = { TEXT_NODE: 3, ELEMENT_NODE: 1 };
  const NodeFilter = { SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 };
  const getComputedStyle = (el) => el._cs || {};

  const tcCtx = loadModule('translation-core.js', { window: {}, navigator: { language: 'en-US' } });
  const domCtx = loadModule('dom-processor.js', {
    document: doc,
    Element: FakeElement,
    Node,
    NodeFilter,
    getComputedStyle,
    TranslationCore: tcCtx.TranslationCore,
  });

  return { DOMProcessor: domCtx.DOMProcessor, body, doc, h };
}

function loadCore() {
  const ctx = loadModule('translation-core.js', {
    window: { MT_I18N_MESSAGES: {} },
    navigator: { language: 'zh-CN' },
  });
  return ctx.TranslationCore;
}

// ── 1. PROD-W2-01: Unmarked KaTeX & MathJax exclusion ────────────────────────

describe('BEL-431 / PROD-W2-01 — Unmarked KaTeX & MathJax prompt hygiene in DOMProcessor', () => {
  test('w2-01 #td-p4 unmarked .katex-html[aria-hidden="true"] & .katex-mathml do NOT leak into extracted prose', () => {
    const { DOMProcessor, body, h } = createMiniDom();
    const p = h(
      'p',
      { id: 'td-p4' },
      'When a technical guide embeds an unmarked KaTeX span ',
      h(
        'span',
        { id: 'td-katex-unmarked', className: 'katex' },
        h('span', { className: 'katex-mathml', rect: { width: 1, height: 1 } },
          h('math', {}, h('mi', {}, 'E'), h('mo', {}, '='), h('mi', {}, 'm'), h('msup', {}, h('mi', {}, 'c'), h('mn', {}, '2')))),
        h('span', { className: 'katex-html', attrs: { 'aria-hidden': 'true' } }, 'alpha + beta = 1'),
      ),
      ' inside running prose without translate=no, the visual formula must stay intact.'
    );
    body.appendChild(p);

    const units = DOMProcessor.collectUnits(body);
    eq(units.length, 1, 'prose paragraph surrounding inline KaTeX must still be collected');
    eq(units[0].id, 'td-p4');

    const extracted = DOMProcessor.getTextContent(p);
    ok(!extracted.includes('alpha + beta = 1'), `unmarked .katex-html leaked into prompt: ${extracted}`);
    ok(!extracted.includes('alpha'), `formula token leaked: ${extracted}`);
    ok(!extracted.includes('E=mc2'), `katex-mathml leaked: ${extracted}`);
    ok(extracted.includes('When a technical guide embeds an unmarked KaTeX span'), 'leading prose must be preserved');
    ok(extracted.includes('inside running prose without translate=no, the visual formula must stay intact.'), 'trailing prose must be preserved');
  });

  test('c11-02 #math-p2 unmarked inline KaTeX excludes "x + y = z" while preserving prose and plain <sup> exponents', () => {
    const { DOMProcessor, body, h } = createMiniDom();
    const p1 = h(
      'p',
      { id: 'math-p1' },
      'In power-law forgetting models, recall probability drops below 10',
      h('sup', {}, '-6'),
      ' only after extended intervals, whereas Einstein writes E = mc',
      h('sup', {}, '2'),
      ' with an explicit exponent.'
    );
    const p2 = h(
      'p',
      { id: 'math-p2' },
      'When a document embeds an unmarked KaTeX span such as ',
      h(
        'span',
        { id: 'katex-inline-unmarked', className: 'katex' },
        // Even if CSS didn't collapse .katex-mathml to 1x1px, it must still be excluded.
        h('span', { className: 'katex-mathml' }, 'x + y'),
        h('span', { className: 'katex-html', attrs: { 'aria-hidden': 'true' } }, 'x + y = z'),
      ),
      ' inside running prose, the visual formula nodes must stay intact in the source DOM.'
    );
    body.appendChild(p1);
    body.appendChild(p2);

    const units = DOMProcessor.collectUnits(body);
    eq(units.length, 2);

    const t1 = DOMProcessor.getTextContent(p1);
    ok(t1.includes('10-6') && t1.includes('E = mc2'), `plain superscripts must remain intact: ${t1}`);

    const t2 = DOMProcessor.getTextContent(p2);
    ok(!t2.includes('x + y = z'), `c11-02 unmarked .katex-html leaked: ${t2}`);
    ok(!t2.includes('x + y'), `c11-02 .katex-mathml leaked: ${t2}`);
    ok(t2.includes('When a document embeds an unmarked KaTeX span such as'), 'c11-02 leading prose preserved');
    ok(t2.includes('inside running prose, the visual formula nodes must stay intact in the source DOM.'), 'c11-02 trailing prose preserved');
  });

  test('excludes [aria-hidden="true"] inside .katex/.MathJax, .MathJax, .MathJax_Display, mjx-container, and standalone unmarked display math', () => {
    const { DOMProcessor, body, h } = createMiniDom();

    // 1. Bare [aria-hidden="true"] inside .katex without .katex-html class
    const pAriaKatex = h(
      'p',
      { id: 'p-aria-katex' },
      'The Pythagorean identity ',
      h('span', { className: 'katex' }, h('span', { attrs: { 'aria-hidden': 'true' } }, 'a^2 + b^2 = c^2')),
      ' holds in Euclidean geometry.'
    );

    // 2. MathJax v2 (.MathJax + .MJX_Assistive_MathML) inline
    const pMj2 = h(
      'p',
      { id: 'p-mj2' },
      'By Fourier duality, ',
      h('span', { className: 'MathJax', attrs: { 'aria-hidden': 'true' } }, 'hat_f(xi) = integral'),
      h('span', { className: 'MJX_Assistive_MathML' }, 'f-hat-assistive'),
      ' transforms time signals into frequency components.'
    );

    // 3. MathJax v3 (<mjx-container>) inline
    const pMj3 = h(
      'p',
      { id: 'p-mj3' },
      'In probability theory, ',
      h('mjx-container', { className: 'MathJax', attrs: { jax: 'CHTML' } },
        h('span', { attrs: { 'aria-hidden': 'true' } }, 'P(A|B) = P(B|A)P(A)/P(B)')),
      ' defines Bayes rule.'
    );

    // 4. Standalone unmarked display KaTeX & MathJax blocks (no translate="no") -> must NOT be collected at all
    const blockKatex = h(
      'div',
      { id: 'block-katex-unmarked' },
      h('span', { className: 'katex-display', style: { display: 'block' } },
        h('span', { className: 'katex' },
          h('span', { className: 'katex-html', attrs: { 'aria-hidden': 'true' } }, 'F(s) = integral_0^inf e^(-st) f(t) dt')))
    );
    const blockMj3 = h(
      'div',
      { id: 'block-mj3-unmarked' },
      h('mjx-container', { style: { display: 'block' } }, 'sum_{n=1}^{inf} 1/n^2 = pi^2/6')
    );

    body.appendChild(pAriaKatex);
    body.appendChild(pMj2);
    body.appendChild(pMj3);
    body.appendChild(blockKatex);
    body.appendChild(blockMj3);

    const units = DOMProcessor.collectUnits(body);
    const ids = units.map((u) => u.id);
    eq(ids.join(','), 'p-aria-katex,p-mj2,p-mj3', `standalone display math must not be collected, got: ${ids.join(',')}`);

    ok(!DOMProcessor.getTextContent(pAriaKatex).includes('a^2 + b^2'), 'aria-hidden inside .katex leaked');
    ok(DOMProcessor.getTextContent(pAriaKatex).includes('Euclidean geometry.'), 'prose around .katex preserved');

    ok(!DOMProcessor.getTextContent(pMj2).includes('hat_f') && !DOMProcessor.getTextContent(pMj2).includes('f-hat-assistive'), 'MathJax v2 leaked');
    ok(DOMProcessor.getTextContent(pMj2).includes('transforms time signals'), 'prose around MathJax v2 preserved');

    ok(!DOMProcessor.getTextContent(pMj3).includes('P(A|B)'), 'mjx-container leaked');
    ok(DOMProcessor.getTextContent(pMj3).includes('defines Bayes rule.'), 'prose around mjx-container preserved');
  });

  test('negative controls: non-math aria-hidden card (domain-design §3 1A-1), inline code/kbd, and raw $E=mc^2$ prose still translate', () => {
    const { DOMProcessor, body, h } = createMiniDom();

    // Apple Newsroom card shape: <a aria-label=...> -> <div aria-hidden="true"> -> <div.tile__headline>
    const card = h(
      'a',
      { id: 'newsroom-card', style: { display: 'grid' }, attrs: { 'aria-label': 'Headline' } },
      h('div', { className: 'tile__description', style: { display: 'flex' }, attrs: { 'aria-hidden': 'true' } },
        h('div', { id: 'newsroom-headline', style: { display: 'block' } }, 'Apple introduces a breakthrough display architecture for creators worldwide'))
    );
    const inlineCodeP = h(
      'p',
      { id: 'td-p1' },
      'Run ',
      h('code', { style: { display: 'inline' } }, 'node build.js --flavor china'),
      ' and press ',
      h('kbd', { style: { display: 'inline' } }, 'Cmd + Shift + T'),
      ' to verify $E=mc^2$ cleanly.'
    );
    body.appendChild(card);
    body.appendChild(inlineCodeP);

    const units = DOMProcessor.collectUnits(body);
    const ids = units.map((u) => u.id);
    ok(ids.includes('newsroom-headline'), 'non-math aria-hidden="true" card headline MUST still be collected (1A-1)');
    ok(ids.includes('td-p1'), 'inline code/kbd/raw-math paragraph MUST still be collected');
    const t = DOMProcessor.getTextContent(inlineCodeP);
    ok(t.includes('--flavor china') && t.includes('Cmd + Shift + T') && t.includes('$E=mc^2$'),
      `inline code/kbd/raw math text must be preserved: ${t}`);
  });
});

// ── 2. PROD-W2-02: Native tech-term skip refinement ──────────────────────────

describe('BEL-431 / PROD-W2-02 — UX-13/14 native tech-term refinement in TranslationCore', () => {
  test('W2 frozen 30-case UX-13/14 matrix hits 100% accuracy (0% foreign false-skip, 0% pure-native leak, 0% tech-mixed leak) + 100% L2 & Safari parity', () => {
    const ds = W2.loadDataset(W2.DATASET_PATH);
    const res = W2.evaluateUx1314Matrix(ds, ROOT);

    eq(res.totalLayer1Cases, 30);
    eq(res.foreignTotal, 14);
    eq(res.foreignFalseSkipped, 0, 'foreign false-skip must remain strictly 0/14');
    eq(res.foreignFalseSkipRatePct, 0);

    eq(res.pureNativeTotal, 12);
    eq(res.pureNativeLeaked, 0, 'pure-native leak must remain 0/12');
    eq(res.pureNativeLeakRatePct, 0);

    eq(res.techMixedNativeTotal, 4);
    eq(res.techMixedNativeLeaked, 0, 'tech-mixed native leak must drop from 4/4 (100%) to 0/4 (0%)');
    eq(res.techMixedNativeLeakRatePct, 0);

    eq(res.nativeLeakRatePct, 0);
    eq(res.overallAccuracyPct, 100, `expected 30/30 (100%), got ${res.overallAccuracyPct}%`);

    eq(res.layer2ThreeGateChecks.passRatePct, 100);
    eq(res.layer2ThreeGateChecks.passed, 6);
    eq(res.safariParity.passed, true);
    eq(res.safariParity.detectorNull, true);
  });

  test('C1.1 c11-06 mixed ZH + 22-letter English product name ("Chrome DevTools Protocol") skips cleanly while EN paragraphs translate', () => {
    const TC = loadCore();
    const ds = CompWeb.loadDataset();
    const sc = ds.scenarios.find((s) => s.id === 'c11-06-mixed-cjk-en');
    ok(sc, 'missing c11-06-mixed-cjk-en scenario');

    const extractById = (id) => {
      const m = new RegExp(`<p id="${id}">([^<]+)</p>`).exec(sc.html);
      ok(m, `missing #${id} in c11-06`);
      return m[1];
    };

    eq(TC.isAlreadyTargetLanguage(extractById('zh-p1'), 'zh-CN'), true, 'pure ZH must skip');
    eq(TC.isAlreadyTargetLanguage(extractById('zh-mixed-p2'), 'zh-CN'), true,
      'native ZH paragraph with Chrome DevTools Protocol must skip');
    eq(TC.isAlreadyTargetLanguage(extractById('en-p1'), 'zh-CN'), false, 'EN paragraph #en-p1 must translate');
    eq(TC.isAlreadyTargetLanguage(extractById('en-p2'), 'zh-CN'), false, 'EN paragraph #en-p2 must translate');
  });

  test('handles space-less CJK+Latin, Japanese Kanji+tech term, Korean & Traditional Chinese native tech sentences', () => {
    const TC = loadCore();
    eq(TC.isAlreadyTargetLanguage('今天我们在生产集群完成了Kubernetes控制面升级，整体尾延迟下降了三成以上。', 'zh-CN'), true,
      'space-less ZH + Kubernetes must skip');
    eq(TC.isAlreadyTargetLanguage('前端團隊已經把核心解析器遷移到 TypeScript 並接入 WebAssembly 加速模組，冷啟動時間縮短了一半。', 'zh-TW'), true,
      'zh-TW tech sentence must skip under zh-TW');
    eq(TC.isAlreadyTargetLanguage('「設定」を開いて Kubernetes の構成を確認すれば、オフライン環境でも安定した字幕生成が可能です。', 'ja'), true,
      'JA sentence with isolated Kanji + Kubernetes must skip under ja');
    eq(TC.isAlreadyTargetLanguage('「設定」を開いて Kubernetes の構成を確認すれば、オフライン環境でも安定した字幕生成が可能です。', 'zh-CN'), false,
      'JA sentence must still translate under zh-CN');
    eq(TC.isAlreadyTargetLanguage('오늘 프로덕션 클러스터에서 Kubernetes 제어 평면 업그레이드를 완료했으며 전체 지연 시간이 크게 줄었습니다.', 'ko'), true,
      'KO tech sentence must skip under ko');
    eq(TC.isAlreadyTargetLanguage('오늘 프로덕션 클러스터에서 Kubernetes 제어 평면 업그레이드를 완료했으며 전체 지연 시간이 크게 줄었습니다.', 'zh-CN'), false,
      'KO sentence must still translate under zh-CN');
  });

  test('negative controls: English clauses, bilingual quotes, fixture 27/28 mixed sentences, non-Latin foreign scripts & Latin targets MUST still translate', () => {
    const TC = loadCore();
    const A = TC.isAlreadyTargetLanguage;

    // Existing unit test & layout fixtures 27 / 28 lines
    eq(A('我们最近在读 Attention Is All You Need 这篇论文。', 'zh-CN'), false,
      'translation-core.test.js:49 5-word English paper title must still translate');
    eq(A('我们最近在读 Attention Is All You Need 这篇论文，里面的 self-attention 机制值得反复推敲。', 'zh-CN'), false,
      'layout fixture 27 #mixed must still translate');
    eq(A('我会创建一个 Obsidian 文档，告诉 Claude Code 挂一个心跳', 'zh-CN'), false,
      'layout fixture 28 line 2 (short native + 18 Latin letters) must still translate');

    // Long native Chinese prose embedding real English prose clauses (>=4 words or lowercase multi-word phrases)
    eq(A('这是一段很长的中文技术背景介绍，详细描述了发布流程和回滚策略，最后作者在文档中明确写道 please verify all endpoints before releasing to production.', 'zh-CN'), false,
      'long ZH paragraph with full English clause must translate');
    eq(A('在长达五十个汉字的技术回顾里，作者引用了这样一句简短的英文原文：never give up，以此鼓励整个团队继续推进架构重构。', 'zh-CN'), false,
      'long ZH paragraph with lowercase 3-word English prose phrase must translate');
    eq(A('在长达五十个汉字的技术回顾里，作者引用了这样一句英文：Hello my friend，以此向远方的合作伙伴表达诚挚的问候。', 'zh-CN'), false,
      'long ZH paragraph with sentence-case English greeting must translate');
    eq(A('请点击下方的 read more 链接阅读完整的发布说明与版本变更历史文档。', 'zh-CN'), false,
      'long ZH paragraph with lowercase 2-word English UI phrase must translate');

    // Short bilingual heading & English sentence with brief CJK quote
    eq(A('第1章 Introduction', 'zh-CN'), false, 'short bilingual heading must translate');
    eq(A('The Chinese engineering principle 普惠优先 states that local-first free translation paths must remain complete.', 'zh-CN'), false,
      'English sentence citing 4 Han chars must translate');
    eq(A('When a document cites 翻译 inside an English explanation, it must still translate cleanly.', 'zh-CN'), false,
      'English sentence citing 2 Han chars must translate');

    // Non-Latin foreign script inside Chinese (Cyrillic) must translate
    eq(A('今天我们在工单系统里收到一封客户发来的俄语反馈，里面明确写着 Привет мир 希望技术支持尽快回复确认。', 'zh-CN'), false,
      'embedded Cyrillic inside Chinese must NOT be treated as a Latin tech term');

    // Latin targets never skip in Layer 1
    eq(A('Today we upgraded our Kubernetes control plane in production.', 'en'), false, 'en target never skips in Layer 1');
    eq(A('Ceci est une phrase française avec Kubernetes.', 'fr'), false, 'fr target never skips in Layer 1');
  });
});

// ── 3. M5 qwen-mt-uni contract & governance guard ────────────────────────────

describe('BEL-431 / M5 — qwen-mt-uni rejection & WireFormat domain-design contract', () => {
  const DASH = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';

  test('shipped qwen_mt defaults to verified qwen-mt-flash (never qwen-mt-uni or retired qwen-mt-turbo) and PICKS excludes qwen-mt-uni', () => {
    const qmt = PROVIDERS.find((p) => p.id === 'qwen_mt');
    ok(qmt, 'qwen_mt entry must exist in build/providers.config.js');
    eq(qmt.defaultModel, 'qwen-mt-flash');
    ok(!PICKS.some((p) => p.model === 'qwen-mt-uni'), 'recommend.config.js must never recommend qwen-mt-uni');

    const uniLedger = PERF_LEDGER.find((r) => r.host === 'dashscope.aliyuncs.com' && r.model === 'qwen-mt-uni');
    ok(uniLedger, 'perf-ledger.config.js must record dashscope qwen-mt-uni');
    eq(uniLedger.verdict, 'unreachable', 'qwen-mt-uni must remain marked unreachable on compatible-mode');
    ok(String(uniLedger.why || '').includes('input.target_lang'), 'perf-ledger must preserve exact HTTP 400 server quote');
  });

  test('WireFormat preserves translate-compat for qwen-mt family, keeps chat models on chat-compat, and blocks qwen-mt-uni from chat segmentation', () => {
    for (const m of ['qwen-mt-flash', 'qwen-mt-plus', 'qwen-mt-lite', 'qwen-mt-turbo']) {
      eq(WireFormat.formatFor(DASH, 'chat-compat', m), 'translate-compat', `${m} must route to translate-compat`);
      eq(WireFormat.translationModelName(m), true, `${m} must be flagged as dedicated MT model`);
    }
    // qwen-mt-uni is a dedicated MT model (cannot serve chat/segmentation prompts in listen-model.js),
    // and is incompatible with compatible-mode chat/completions (HTTP 400) + echoes zh-TW 4/4 on native API.
    eq(WireFormat.translationModelName('qwen-mt-uni'), true,
      'qwen-mt-uni must stay flagged as dedicated MT so listen-model never sends chat segmentation prompts to it');
    eq(WireFormat.formatFor(DASH, 'chat-compat', 'qwen-plus'), 'chat-compat');
    eq(WireFormat.formatFor(DASH, 'chat-compat', 'qwen3.8-flash'), 'chat-compat');
    eq(WireFormat.translationModelName('qwen-plus'), false);
  });
});

if (require.main === module) {
  run().then((pass) => process.exit(pass ? 0 : 1));
}
