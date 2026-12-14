// test/doc-markdown.test.js — BEL-346 B-11 (domain-design §2.5 Rule 9):
// Markdown block syntax becomes reader chrome, never translation text or review copy.
const { describe, test, ok, eq, loadModule, loadSrc } = require('./harness');

function loadAll() {
  const ctx = loadModule(['content/learn-model.js', 'learn/doc-core.js', 'learn/doc-reader.js'], {
    window: {},
    TextDecoder,
  });
  return { DocCore: ctx.DocCore, DocReader: ctx.DocReader };
}
const { DocCore: D, DocReader: R } = loadAll();
const bytesOf = (s) => new TextEncoder().encode(s);

function makeMiniDom() {
  class FakeEl {
    constructor(tag, doc) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.parentNode = null;
      this.dataset = {};
      this.style = {};
      this.attributes = {};
      this.hidden = false;
      this.disabled = false;
      this.value = '';
      this.id = '';
      this._text = '';
      this._classes = new Set();
      this._listeners = {};
      this.classList = {
        add: (...cs) => cs.forEach((c) => { if (c) this._classes.add(c); }),
        remove: (...cs) => cs.forEach((c) => this._classes.delete(c)),
        contains: (c) => this._classes.has(c),
        toggle: (c, force) => {
          const on = force === undefined ? !this._classes.has(c) : !!force;
          if (on) this._classes.add(c); else this._classes.delete(c);
          return on;
        },
      };
    }
    get className() { return [...this._classes].join(' '); }
    set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get textContent() {
      if (this.children.length) return this.children.map((c) => c.textContent).join('');
      return this._text;
    }
    set textContent(v) { this.children = []; this._text = String(v == null ? '' : v); }
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        if (typeof n === 'string') { this._text += n; continue; }
        n.parentNode = this;
        this.children.push(n);
      }
    }
    appendChild(n) { this.append(n); return n; }
    addEventListener(ev, fn) { (this._listeners[ev] = this._listeners[ev] || []).push(fn); }
    setAttribute(k, v) { this.attributes[k] = String(v); }
    querySelectorAll(sel) {
      const out = [];
      const match = (el) => {
        if (sel.startsWith('.')) return sel.slice(1).split('.').every((c) => el.classList.contains(c));
        return el.tagName.toLowerCase() === sel.toLowerCase();
      };
      const walk = (el) => {
        for (const c of el.children) {
          if (match(c)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }
  const doc = {
    createElement(tag) { return new FakeEl(tag, doc); },
    getElementById(id) {
      const walk = (el) => {
        for (const c of el.children) {
          if (c.id === id) return c;
          const r = walk(c);
          if (r) return r;
        }
        return null;
      };
      return walk(doc.head) || walk(doc.body);
    },
  };
  doc.head = new FakeEl('head', doc);
  doc.body = new FakeEl('body', doc);
  return { doc, container: new FakeEl('div', doc) };
}

describe('BEL-346 B-11 — DocCore Markdown detection & telemetry invariant', () => {
  test('isMarkdownName detects .md/.markdown while sniffKind keeps returning txt', () => {
    eq(D.isMarkdownName('habits.md'), true);
    eq(D.isMarkdownName('GUIDE.MARKDOWN'), true);
    eq(D.isMarkdownName('plain.txt'), false);
    eq(D.isMarkdownName(''), false);
    eq(D.sniffKind('habits.md', bytesOf('# Building Reliable Language Habits')), 'txt');
    eq(D.MD_IR, 2);
  });
});

describe('BEL-346 B-11 — DocCore.blocksFromMarkdown structural IR', () => {
  test('ATX headings, closing hashes, #hashtag negative test, empty heading skipped', () => {
    const md = [
      '# Building Reliable Language Habits',
      '## Why Short Sessions Work ##',
      '###### Deep Heading',
      '##   ',
      '#hashtag stays plain text in a sentence.',
    ].join('\n\n');
    const blocks = D.blocksFromMarkdown(md);
    eq(blocks.length, 4);
    eq(blocks[0].kind, 'heading');
    eq(blocks[0].heading, true);
    eq(blocks[0].level, 1);
    eq(blocks[0].text, 'Building Reliable Language Habits');
    eq(blocks[1].kind, 'heading');
    eq(blocks[1].level, 2);
    eq(blocks[1].text, 'Why Short Sessions Work');
    eq(blocks[2].level, 6);
    eq(blocks[2].text, 'Deep Heading');
    eq(blocks[3].kind, 'paragraph');
    eq(blocks[3].heading, false);
    eq(blocks[3].text, '#hashtag stays plain text in a sentence.');
  });

  test('Setext headings vs thematic breaks', () => {
    const md = [
      'Title One',
      '===',
      '',
      'Section Two',
      '---',
      '',
      '---',
      '***',
      '___',
      '',
      'After breaks.',
    ].join('\n');
    const blocks = D.blocksFromMarkdown(md);
    eq(blocks.length, 3);
    eq(blocks[0].kind, 'heading'); eq(blocks[0].level, 1); eq(blocks[0].text, 'Title One');
    eq(blocks[1].kind, 'heading'); eq(blocks[1].level, 2); eq(blocks[1].text, 'Section Two');
    eq(blocks[2].kind, 'paragraph'); eq(blocks[2].text, 'After breaks.');
  });

  test('nested bullet & ordered lists become reader chrome, never unit text or unit.list', () => {
    const md = [
      '- First item',
      '  - Nested child',
      '    - Deep child',
      '* Second item',
      '',
      '1. Step one',
      '2) Step two',
    ].join('\n');
    const blocks = D.assignBlockIds(D.blocksFromMarkdown(md));
    eq(blocks.length, 6);
    eq(blocks[0].text, 'First item'); eq(blocks[0].list.ilvl, 0); eq(blocks[0].list.fmt, 'bullet'); eq(blocks[0].list.marker, '●');
    eq(blocks[1].text, 'Nested child'); eq(blocks[1].list.ilvl, 1); eq(blocks[1].list.marker, '○');
    eq(blocks[2].text, 'Deep child'); eq(blocks[2].list.ilvl, 2); eq(blocks[2].list.marker, '○');
    eq(blocks[3].text, 'Second item'); eq(blocks[3].list.ilvl, 0);
    eq(blocks[4].text, 'Step one'); eq(blocks[4].list.fmt, 'decimal'); eq(blocks[4].list.marker, '1.');
    eq(blocks[5].text, 'Step two'); eq(blocks[5].list.fmt, 'decimal'); eq(blocks[5].list.marker, '2.');

    const units = D.unitsFor(1, blocks);
    eq(units.length, 6);
    for (const u of units) {
      ok(!Object.prototype.hasOwnProperty.call(u, 'list'), 'unit must not carry .list');
      ok(!/^[-*+\d.)\s]/.test(u.text), 'raw list marker must not leak into unit text: ' + u.text);
    }
    const nodes = D.viewNodes(blocks, units);
    eq(nodes.length, 1);
    eq(nodes[0].type, 'list');
    eq(nodes[0].items[0].children.length, 1);
    eq(nodes[0].items[0].children[0].children.length, 1);
  });

  test('blockquotes strip > prefix and compose with headings & lists', () => {
    const md = [
      '> # Quoted Title',
      '> A wise line',
      '>> continued line.',
      '> - Quoted item',
    ].join('\n');
    const blocks = D.assignBlockIds(D.blocksFromMarkdown(md));
    eq(blocks.length, 3);
    eq(blocks[0].kind, 'heading'); eq(blocks[0].quote, true); eq(blocks[0].text, 'Quoted Title');
    eq(blocks[1].kind, 'paragraph'); eq(blocks[1].quote, true); eq(blocks[1].text, 'A wise line continued line.');
    eq(blocks[2].quote, true); eq(blocks[2].list.fmt, 'bullet'); eq(blocks[2].text, 'Quoted item');
    for (const b of blocks) ok(!b.text.includes('>'), 'no > in block text');
  });

  test('fenced code blocks strip fences, emit 0 units, and render as code nodes', () => {
    const md = [
      '# Example',
      '```js',
      '# not a heading',
      '- not a list',
      'const x = 1;',
      '```',
      '~~~bash',
      'echo hi',
      '~~~',
      'Normal sentence after code.',
    ].join('\n');
    const blocks = D.assignBlockIds(D.blocksFromMarkdown(md));
    eq(blocks.length, 4);
    eq(blocks[1].kind, 'code');
    eq(blocks[1].lang, 'js');
    ok(blocks[1].text.includes('# not a heading'), 'code preserved verbatim');
    eq(blocks[2].kind, 'code');
    eq(blocks[2].lang, 'bash');

    const units = D.unitsFor(1, blocks);
    eq(units.length, 2);
    eq(units[0].text, 'Example');
    eq(units[1].text, 'Normal sentence after code.');

    const nodes = D.viewNodes(blocks, units);
    eq(nodes.map((n) => n.type).join(','), 'unit,code,code,unit');
  });

  test('learning sink draftFor receives clean heading text with zero # prefix', () => {
    const blocks = D.assignBlockIds(D.blocksFromMarkdown('# Building Reliable Language Habits\n\n## Why Short Sessions Work'));
    const units = D.unitsFor(1, blocks);
    const draft = D.draftFor(units[0], { text: units[0].text, tr: '培养可靠的语言习惯' }, { id: 'abc', title: 'habits.md' }, { lang: 'en', targetLang: 'zh-CN' });
    eq(draft.text, 'Building Reliable Language Habits');
    eq(draft.anchor.quote, 'Building Reliable Language Habits');
    ok(!draft.text.includes('#'));
    ok(!draft.anchor.quote.includes('#'));
  });
});

describe('BEL-346 B-11 — DocReader.openText(bytes, name)', () => {
  test('.md parses structurally while .txt and 1-arg openText keep plain-text behavior', async () => {
    const raw = '# Heading\n\n- Bullet one\n- Bullet two';
    const mdDoc = R.openText(bytesOf(raw), 'sample.md');
    const mdBlocks = await mdDoc.textOf(1);
    eq(mdBlocks[0].kind, 'heading');
    eq(mdBlocks[0].text, 'Heading');
    eq(mdBlocks[1].list.fmt, 'bullet');
    eq(mdBlocks[1].text, 'Bullet one');
    eq(mdBlocks[2].text, 'Bullet two');

    const txtDoc = R.openText(bytesOf(raw), 'sample.txt');
    const txtBlocks = await txtDoc.textOf(1);
    eq(txtBlocks[0].text, '# Heading');

    const oneArg = R.openText(bytesOf(raw));
    const oneBlocks = await oneArg.textOf(1);
    eq(oneBlocks[0].text, '# Heading');
  });
});

describe('BEL-346 B-11 — DocView cache upgrade (MD_IR=2) & DOM rendering', () => {
  test('re-parses legacy ir=1 .md cache to ir=2, leaves .txt cache alone, renders clean DOM', async () => {
    const mdText = '# Building Reliable Language Habits\n\n> Consistency beats intensity.\n\n- Keep it short\n\n---\n\n```js\nconst a = 1;\n```';
    const mdRec = { id: 'md1', title: 'habits.md', kind: 'txt', bytes: bytesOf(mdText), pages: 1 };
    const txtRec = { id: 'tx1', title: 'plain.txt', kind: 'txt', bytes: bytesOf('# Raw'), pages: 1 };

    const pageStore = new Map([
      ['md1:1', { paras: [{ text: '# Building Reliable Language Habits' }], ir: 1, tr: ['# 旧缓存'], triple: 'deepseek||m' }],
      ['tx1:1', { paras: [{ text: '# Raw' }], ir: 1, tr: ['# 原样缓存'], triple: 'deepseek||m' }],
    ]);
    const translatedInputs = [];
    const savedDrafts = [];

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

    const store = {
      list: async () => [mdRec, txtRec],
      get: async (id) => (id === 'md1' ? mdRec : txtRec),
      put: async () => {},
      touch: async () => {},
      getPage: async (id, n) => pageStore.get(id + ':' + n) || null,
      putPage: async (id, n, val) => { pageStore.set(id + ':' + n, val); },
      del: async () => {},
    };
    const deps = {
      store,
      readSettings: async () => ({ targetLang: 'zh-CN', docCapture: true }),
      engineTriple: () => 'deepseek||m',
      translate: async (texts) => {
        const arr = Array.isArray(texts) ? texts : [texts];
        for (const x of arr) translatedInputs.push(x);
        return Array.isArray(texts) ? arr.map((x) => '译:' + x) : ('译:' + texts);
      },
      grantActive: () => false,
      visionOf: () => true,
      langs: [],
      write: async (draft) => { savedDrafts.push(draft); return true; },
    };

    const view = docViewCtx.DocView.mount(container, deps);
    await view.openDoc('md1');
    await new Promise((r) => setTimeout(r, 80));

    // Legacy ir=1 .md cache was invalidated & upgraded to MD_IR=2
    eq(pageStore.get('md1:1').ir, 2);
    // Translated inputs have ZERO '#', '>', '-', '---', or code
    eq(translatedInputs.length, 3);
    eq(translatedInputs[0], 'Building Reliable Language Habits');
    eq(translatedInputs[1], 'Consistency beats intensity.');
    eq(translatedInputs[2], 'Keep it short');
    for (const inp of translatedInputs) {
      ok(!inp.includes('#') && !inp.includes('```') && !inp.includes('const a'), 'clean input: ' + inp);
    }
    // DOM renders bold heading, quote border, list marker, and read-only <pre> code block
    eq(container.querySelectorAll('.orig.heading').length, 1);
    eq(container.querySelectorAll('.orig.heading')[0].textContent, 'Building Reliable Language Habits');
    eq(container.querySelectorAll('.docv-quote').length, 1);
    eq(container.querySelectorAll('.docv-marker').length, 1);
    eq(container.querySelectorAll('.docv-code').length, 1);
    eq(container.querySelectorAll('.docv-code')[0].textContent, 'const a = 1;');

    // Plain .txt cache with ir=1 must stay cached without calling translate()
    const beforeTxtCalls = translatedInputs.length;
    await view.openDoc('tx1');
    await new Promise((r) => setTimeout(r, 50));
    eq(translatedInputs.length, beforeTxtCalls, 'plain .txt cache preserved');
    eq(pageStore.get('tx1:1').ir, 1);
  });
});
