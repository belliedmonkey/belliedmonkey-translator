// test/bel429-430-docs-quick-fixes.test.js — TDD regression suite for BEL-429 (P0) & BEL-430 JS (P1).
// Covers:
//   1. PROD-D2-04 (P0): DocCore.blocksFromStruct MCID stack preservation on nested id=null /Span + /Artifact isolation
//   2. PROD-Q1-02 (P0): MTExt.translate long-text chunking (16 cases) + TranslationAPI finish_reason truncation guard
//   3. PROD-D2-01 (P1): HandoffCore.assembleLines two-column gutter split (preserving 3+ col & narrow tables)
//   4. PROD-D2-02 (P1): EngineState.visionOf(providerId, modelId) & China DashScope qwen vision support
//   5. PROD-D2-03 (P1): DocCore.paragraphsFromTextItems untagged two-column PDF gutter split (EN & ZH fragments)
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { describe, test, run, ok, eq, deepEq, rejects, loadModule } = require('./harness');
const { makeChrome, makeFetch } = require('./stubs');

const ROOT = path.join(__dirname, '..');
const WireFormat = require(path.join(ROOT, 'extension', 'content', 'wire-format.js'));
const HandoffCore = require(path.join(ROOT, 'app', 'quick-core.js'));
const ChinaGate = require(path.join(ROOT, 'build', 'china-gate.js'));
const OcrQuick = require(path.join(ROOT, 'eval', 'bench', 'runners', 'ocr-quick.js'));

function loadDocCore() {
  return loadModule(['content/learn-model.js', 'learn/doc-core.js'], { window: {} }).DocCore;
}

function loadTranslationApi(program, providers) {
  const window = {
    MT_PROVIDERS: providers || [
      { id: 'deepseek', type: 'chat-compat', needsKey: true, defaultEndpoint: 'https://api.deepseek.com/v1/chat/completions', defaultModel: 'deepseek-v4-flash', vision: false },
      { id: 'custom_chat', type: 'chat-compat', needsKey: true, defaultEndpoint: null, defaultModel: '' },
      { id: 'custom_msg', type: 'messages-compat', needsKey: true, defaultEndpoint: null, defaultModel: '' },
    ],
    MT_MODEL_PARAMS: [],
  };
  const chrome = makeChrome({});
  const fetch = makeFetch(program);
  const ctx = loadModule(['engine-state.js', 'request-shape.js', 'translation-api.js'], {
    window, chrome, fetch, AbortController, URLSearchParams, WireFormat,
  });
  return { API: ctx.TranslationAPI, fetch, chrome };
}

function bootExtEntry(seed, reply) {
  const calls = [];
  const ctx = {
    console,
    URL,
    __mtSeed: seed,
    __mtFetch: (req) => {
      calls.push(req);
      return Promise.resolve(reply(req, calls.length));
    },
    __mtTimer: (ms) => new Promise((r) => setTimeout(r, Math.min(Number(ms) || 0, 5))),
  };
  vm.createContext(ctx);
  // Load exact same module chain as build/ext-bundle.js directly from source (no stale dist-app needed)
  const mods = [
    'app/ext-shim.js',
    'extension/content/providers.gen.js',
    'extension/content/langs.gen.js',
    'extension/content/engine-state.js',
    'extension/learn/notes.js',
    'app/target-lang.js',
    'extension/content/wire-format.js',
    'extension/content/request-shape.js',
    'extension/content/translation-api.js',
    'app/ext-entry.js',
  ];
  for (const rel of mods) {
    const abs = path.join(ROOT, rel);
    vm.runInContext(fs.readFileSync(abs, 'utf8'), ctx, { filename: rel });
  }
  return { ctx, calls };
}

// ─── 1. PROD-D2-04 (P0) ─────────────────────────────────────────────────────

describe('PROD-D2-04 (P0) — DocCore.blocksFromStruct nested id=null /Span MCID stack', () => {
  const D = loadDocCore();

  test('nested id=null /Span ActualText (Chrome Skia CJK Kangxi radicals) retains 100% of paragraph & table cell text', () => {
    const tree = {
      role: 'Document',
      children: [
        { role: 'H1', children: [{ type: 'content', id: 'p2R_mc3' }] },
        { role: 'P', children: [{ type: 'content', id: 'p2R_mc4' }] },
        {
          role: 'Table',
          children: [
            {
              role: 'TR',
              children: [
                { role: 'TH', children: [{ type: 'content', id: 'mc_th0' }] },
                { role: 'TH', colSpan: 2, children: [{ type: 'content', id: 'mc_th1' }] },
              ],
            },
            {
              role: 'TR',
              children: [
                { role: 'TD', rowSpan: 2, children: [{ type: 'content', id: 'mc_td0' }] },
                { role: 'TD', children: [{ type: 'content', id: 'mc_td1' }] },
                { role: 'TD', children: [{ type: 'content', id: 'mc_td2' }] },
              ],
            },
            {
              role: 'TR',
              children: [
                { role: 'TD', children: [{ type: 'content', id: 'mc_td3' }] },
                { role: 'TD', children: [{ type: 'content', id: 'mc_td4' }] },
              ],
            },
          ],
        },
      ],
    };

    const run = (str, x, y) => ({ str, transform: [12, 0, 0, 12, x, y], width: str.length * 10 });
    const items = [
      // H1 with two nested id=null /Span wrappers (exact Chrome Skia stream shape)
      { type: 'beginMarkedContentProps', tag: 'NonStruct', id: 'p2R_mc3' },
      run('2026年度中', 50, 760),
      { type: 'beginMarkedContentProps', tag: 'Span', id: null },
      run('文', 110, 760),
      { type: 'endMarkedContent' },
      run('公开', 122, 760),
      { type: 'beginMarkedContentProps', tag: 'Span', id: null },
      run('文', 146, 760),
      { type: 'endMarkedContent' },
      run('档结构基准报告（CC0-1.0）', 158, 760),
      { type: 'endMarkedContent' },

      // Paragraph with 2-level deeply nested id=null Span + beginMarkedContent (no props)
      { type: 'beginMarkedContentProps', tag: 'NonStruct', id: 'p2R_mc4' },
      run('截', 50, 720),
      { type: 'beginMarkedContentProps', tag: 'Span', id: null },
      { type: 'beginMarkedContent', tag: 'Span' },
      run('至', 62, 720),
      { type: 'endMarkedContent' },
      { type: 'endMarkedContent' },
      run('2026年11', 74, 720),
      { type: 'beginMarkedContentProps', tag: 'Span', id: null },
      run('月', 120, 720),
      { type: 'endMarkedContent' },
      run('30日，累计安全供', 132, 720),
      { type: 'beginMarkedContentProps', tag: 'Span', id: null },
      run('水', 210, 720),
      { type: 'endMarkedContent' },
      run('1,482.6万吨。', 222, 720),
      { type: 'endMarkedContent' },

      // Table cells with nested id=null /Span
      { type: 'beginMarkedContentProps', tag: 'TH', id: 'mc_th0' },
      { type: 'beginMarkedContentProps', tag: 'Span', id: null },
      run('片', 50, 680),
      { type: 'endMarkedContent' },
      run('区', 62, 680),
      { type: 'endMarkedContent' },
      { type: 'beginMarkedContentProps', tag: 'TH', id: 'mc_th1' },
      run('2026年度运行指标', 160, 680),
      { type: 'endMarkedContent' },
      { type: 'beginMarkedContentProps', tag: 'TD', id: 'mc_td0' },
      run('华东', 50, 650),
      { type: 'beginMarkedContentProps', tag: 'Span', id: null },
      run('片', 74, 650),
      { type: 'endMarkedContent' },
      run('区', 86, 650),
      { type: 'endMarkedContent' },
      { type: 'beginMarkedContentProps', tag: 'TD', id: 'mc_td1' },
      run('安全供', 160, 650),
      { type: 'beginMarkedContentProps', tag: 'Span', id: null },
      run('水', 196, 650),
      { type: 'endMarkedContent' },
      run('量', 208, 650),
      { type: 'endMarkedContent' },
      { type: 'beginMarkedContentProps', tag: 'TD', id: 'mc_td2' },
      run('820.4万吨', 260, 650),
      { type: 'endMarkedContent' },
      { type: 'beginMarkedContentProps', tag: 'TD', id: 'mc_td3' },
      { type: 'beginMarkedContentProps', tag: 'Span', id: null },
      run('水', 160, 620),
      { type: 'endMarkedContent' },
      run('质合格率', 172, 620),
      { type: 'endMarkedContent' },
      { type: 'beginMarkedContentProps', tag: 'TD', id: 'mc_td4' },
      run('99.65%', 260, 620),
      { type: 'endMarkedContent' },
    ];

    const blocks = D.blocksFromStruct(tree, items, 1);
    eq(blocks.length, 3);
    eq(blocks[0].text, '2026年度中文公开文档结构基准报告（CC0-1.0）');
    eq(blocks[1].text, '截至2026年11月30日，累计安全供水1,482.6万吨。');
    eq(blocks[2].rows[0].cells[0].text, '片区');
    eq(blocks[2].rows[0].cells[1].colspan, 2);
    eq(blocks[2].rows[1].cells[0].text, '华东片区');
    eq(blocks[2].rows[1].cells[0].rowspan, 2);
    eq(blocks[2].rows[1].cells[1].text, '安全供水量');
    eq(blocks[2].rows[1].cells[2].text, '820.4万吨');
    eq(blocks[2].rows[2].cells[0].text, '水质合格率');
    eq(blocks[2].rows[2].cells[1].text, '99.65%');
  });

  test('negative control: top-level and nested /Artifact content is excluded without popping enclosing MCID', () => {
    const tree = {
      role: 'Document',
      children: [{ role: 'P', children: [{ type: 'content', id: 'p1' }] }],
    };
    const items = [
      { type: 'beginMarkedContentProps', tag: 'Artifact', id: null },
      { str: 'Running Header Page 1', transform: [9, 0, 0, 9, 50, 780] },
      { type: 'endMarkedContent' },
      { type: 'beginMarkedContentProps', tag: 'P', id: 'p1' },
      { str: 'Before artifact ', transform: [12, 0, 0, 12, 50, 700] },
      { type: 'beginMarkedContentProps', tag: 'Artifact', id: null },
      { str: '[DECORATION]', transform: [12, 0, 0, 12, 140, 700] },
      { type: 'endMarkedContent' },
      { str: 'after artifact.', transform: [12, 0, 0, 12, 200, 700] },
      { type: 'endMarkedContent' },
    ];
    const blocks = D.blocksFromStruct(tree, items, 1);
    eq(blocks.length, 1);
    eq(blocks[0].text, 'Before artifact after artifact.');
    ok(!blocks[0].text.includes('Running Header'));
    ok(!blocks[0].text.includes('DECORATION'));
  });
});

// ─── 2. PROD-Q1-02 (P0) ─────────────────────────────────────────────────────

describe('PROD-Q1-02 (P0) — TranslationAPI truncation guard & MTExt.translate chunking', () => {
  test('TranslationAPI.translate rejects non-empty output when finish_reason=length / stop_reason=max_tokens / status=incomplete (non-retryable, not cached)', async () => {
    const truncatedPayloads = [
      { name: 'chat-compat length', provider: 'deepseek', url: '', body: { choices: [{ message: { content: 'Partial translated text...' }, finish_reason: 'length' }] } },
      { name: 'messages-compat max_tokens', provider: 'custom_msg', url: 'https://gw.example/v1/messages', body: { content: [{ type: 'text', text: 'Partial messages text...' }], stop_reason: 'max_tokens' } },
      { name: 'responses-compat incomplete', provider: 'custom_chat', url: 'https://gw.example/v1/responses', body: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output_text: 'Partial responses text...' } },
    ];
    for (const tc of truncatedPayloads) {
      const { API, fetch } = loadTranslationApi([{ status: 200, json: tc.body, headers: {} }]);
      const err = await rejects(() => API.translate('Long source text for truncation check.', 'zh-CN', tc.provider, 'sk-test', tc.url, 'm1'));
      eq(err.code, 'output_truncated', `${tc.name}: expected output_truncated, got ${err.code}`);
      eq(err.truncated, true, `${tc.name}: err.truncated must be true`);
      eq(err.retryable, false, `${tc.name}: truncated response must not burn retries`);
      eq(fetch.calls.length, 1, `${tc.name}: must send exactly 1 request, not retry`);
    }
  });

  test('regression control: empty output with finish_reason=length still throws reasoning_starved', async () => {
    const { API, fetch } = loadTranslationApi([{ status: 200, json: { choices: [{ message: { content: '' }, finish_reason: 'length' }] }, headers: {} }]);
    const err = await rejects(() => API.translate('Hello world.', 'zh-CN', 'deepseek', 'sk-test', ''));
    eq(err.code, 'reasoning_starved');
    eq(err.retryable, false);
    eq(fetch.calls.length, 1);
  });

  test('offline 16-case long-text suite (500..16,000 chars EN/ZH/JA/mixed): MTExt.translate chunks <=1200 chars, 0 truncation, preserves paragraphs & END markers', async () => {
    const ds = OcrQuick.loadDataset(ROOT);
    eq(ds.q1Quick.longTextCases.length, 16);

    for (const c of ds.q1Quick.longTextCases) {
      const dispatched = [];
      const { ctx } = bootExtEntry(
        { provider: 'deepseek', apiKey: 'sk-offline-test', apiModel: 'deepseek-v4-flash', targetLang: c.targetLang },
        (req) => {
          const body = JSON.parse(req.body);
          const userMsg = (body.messages.find((m) => m.role === 'user') || {}).content || '';
          dispatched.push({ chars: userMsg.length, maxTokens: body.max_tokens });
          return {
            status: 200,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ choices: [{ message: { content: userMsg }, finish_reason: 'stop' }] }),
          };
        },
      );
      const res = await ctx.MTExt.translate(c.text, { lang: c.targetLang });
      eq(res.ok, true, `${c.id}: expected ok:true, got ${JSON.stringify(res)}`);
      ok(res.text.includes(`END-${c.targetBucketChars}`), `${c.id}: missing tail marker END-${c.targetBucketChars}`);
      eq(res.text.replace(/\s+/g, ''), c.text.replace(/\s+/g, ''), `${c.id}: exact character preservation failed`);
      const maxChunk = dispatched.reduce((m, d) => Math.max(m, d.chars), 0);
      ok(maxChunk <= 1200, `${c.id}: chunk length ${maxChunk} exceeded 1200 budget`);
      if (c.actualChars > 1200) {
        ok(dispatched.length > 1, `${c.id} (${c.actualChars} chars): must dispatch multiple chunks, got ${dispatched.length}`);
      }
      // Verify paragraph breaks survive reassembly
      const origParas = c.text.split(/\n\s*\n/).filter((x) => x.trim()).length;
      const outParas = res.text.split(/\n\s*\n/).filter((x) => x.trim()).length;
      eq(outParas, origParas, `${c.id}: paragraph count drift (${outParas} vs ${origParas})`);
    }
  });

  test('MTExt.translate adaptively bisects a chunk that hits finish_reason=length and recovers with 0 truncation', async () => {
    const src = Array.from({ length: 12 }, (_, i) => `Sentence ${i + 1} explains deterministic chunk bisection clearly.`).join(' ');
    ok(src.length > 600 && src.length < 1000);
    const seenLengths = [];
    const { ctx } = bootExtEntry(
      { provider: 'deepseek', apiKey: 'sk-offline-test', targetLang: 'zh-CN' },
      (req) => {
        const body = JSON.parse(req.body);
        const u = (body.messages.find((m) => m.role === 'user') || {}).content || '';
        seenLengths.push(u.length);
        // Simulate tight server token cap: truncate anything > 350 chars
        if (u.length > 350) {
          return {
            status: 200,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ choices: [{ message: { content: u.slice(0, 100) }, finish_reason: 'length' }] }),
          };
        }
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ choices: [{ message: { content: u }, finish_reason: 'stop' }] }),
        };
      },
    );
    const res = await ctx.MTExt.translate(src, { lang: 'zh-CN' });
    eq(res.ok, true, `expected adaptive recovery, got ${JSON.stringify(res)}`);
    eq(res.text.replace(/\s+/g, ''), src.replace(/\s+/g, ''));
    ok(seenLengths.some((n) => n > 350) && seenLengths.some((n) => n <= 350), 'must bisect after length truncation');
  });

  test('MTExt.translate fails loudly (ok:false, code:output_truncated) when truncation cannot be split away', async () => {
    const { ctx } = bootExtEntry(
      { provider: 'deepseek', apiKey: 'sk-offline-test', targetLang: 'zh-CN' },
      () => ({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ choices: [{ message: { content: 'cut off' }, finish_reason: 'length' }] }),
      }),
    );
    const res = await ctx.MTExt.translate('Short sentence truncated by tiny limit.', { lang: 'zh-CN' });
    eq(res.ok, false, 'must NEVER silently return ok:true on unresolved finish_reason=length');
    eq(res.code, 'output_truncated');
  });

  test('short input sends 1 unmodified request (I-3 parity) and giant single paragraph without blank lines chunks cleanly', async () => {
    const shortCalls = [];
    const s = bootExtEntry({ provider: 'deepseek', apiKey: 'sk-test', targetLang: 'zh-CN' }, (req) => {
      shortCalls.push(JSON.parse(req.body));
      return { status: 200, headers: {}, body: JSON.stringify({ choices: [{ message: { content: '你好。' }, finish_reason: 'stop' }] }) };
    });
    const r1 = await s.ctx.MTExt.translate('Hello.', {});
    eq(r1.ok, true);
    eq(r1.text, '你好。');
    eq(shortCalls.length, 1);

    const giant = Array.from({ length: 60 }, (_, i) => `Unit ${i + 1} has no blank line separator anywhere in this essay.`).join(' ') + ' END-GIANT';
    ok(giant.length > 3000);
    const giantLens = [];
    const g = bootExtEntry({ provider: 'deepseek', apiKey: 'sk-test', targetLang: 'zh-CN' }, (req) => {
      const u = (JSON.parse(req.body).messages.find((m) => m.role === 'user') || {}).content || '';
      giantLens.push(u.length);
      return { status: 200, headers: {}, body: JSON.stringify({ choices: [{ message: { content: u }, finish_reason: 'stop' }] }) };
    });
    const r2 = await g.ctx.MTExt.translate(giant, { lang: 'zh-CN' });
    eq(r2.ok, true);
    ok(giantLens.length >= 3 && giantLens.every((n) => n <= 1200));
    ok(r2.text.includes('END-GIANT'));
    eq(r2.text.replace(/\s+/g, ''), giant.replace(/\s+/g, ''));
  });
});

// ─── 3. PROD-D2-01 (P1) ─────────────────────────────────────────────────────

describe('PROD-D2-01 (P1) — HandoffCore.assembleLines two-column gutter split', () => {
  const B = (text, x, y, w, h) => ({ text, box: { x, y, w, h: h || 0.031 } });

  test('two-column academic scan with spanning title & slight tilt reads Title → Subtitle → Left Col → Right Col (100% order)', () => {
    // Modeled directly on Apple Vision .accurate coordinates from ocr-en2col-02 (tilted scan)
    const lines = [
      B('3. Empirical Evaluation of Bilingual DOM Readers', 0.073, 0.092, 0.557, 0.048),
      B('Journal of Web Accessibility & Typography, Issue 8 (2025)', 0.073, 0.142, 0.348, 0.026),
      // Shuffled order to prove we do NOT rely on Vision input ordering
      B('3.2 Zero-Mutation Interaction Preservation', 0.516, 0.194, 0.363, 0.033),
      B('3.1 Typography & Contrast Constraints', 0.075, 0.204, 0.324, 0.037),
      B('Web extensions frequently break click handlers or text', 0.517, 0.239, 0.359, 0.032),
      B('Injected translations must inherit the host paragraph font', 0.075, 0.249, 0.382, 0.031),
      B('selection when wrapping DOM nodes. By appending sibling', 0.516, 0.270, 0.392, 0.035),
      B('family and size while remaining visually distinct [3]. Across N', 0.075, 0.279, 0.405, 0.035),
      B('elements outside interactive anchors, link navigation stayed', 0.516, 0.301, 0.392, 0.040),
      B('= 128 dark-surface news articles (#121212 background),', 0.077, 0.314, 0.367, 0.028),
      B('100.0% intact in Chrome 134 and Safari 18.', 0.516, 0.337, 0.288, 0.031),
      B('unadjusted olive ink achieved only 2.90:1 contrast.', 0.075, 0.347, 0.334, 0.030),
      B('Switching to an adaptive luminance threshold (L < 0.25)', 0.077, 0.400, 0.371, 0.033),
      B('Fig. 2: First-viewport render completed in 435 ms on a 4,034-', 0.519, 0.391, 0.407, 0.030),
      B('raised contrast to 9.52:1 (p < 0.001), exceeding the WCAG 2.1', 0.077, 0.431, 0.405, 0.036),
      B('word Wikipedia essay while deferring off-screen paragraphs', 0.519, 0.423, 0.394, 0.031),
      B('AA floor of 4.5:1 across all 45 layout fixtures.', 0.079, 0.466, 0.292, 0.030),
      B('at 1.45x lower peak memory.', 0.519, 0.460, 0.192, 0.028),
    ];
    const out = HandoffCore.assembleLines(lines);
    const anchors = [
      '3. Empirical Evaluation',
      '3.1 Typography',
      'unadjusted olive ink',
      'AA floor of 4.5:1',
      '3.2 Zero-Mutation',
      '100.0% intact',
      'at 1.45x lower peak memory',
    ];
    const ord = OcrQuick.computeReadingOrderAccuracy(anchors, out);
    eq(ord.accuracyPct, 100, `expected 100% two-col reading order, got ${ord.accuracyPct}%\nOUT:\n${out}`);
    eq(ord.strictPass, true);
  });

  test('negative control: 4-column table stays row-by-row (never column-split)', () => {
    const tbl = [
      B('Q4 2026 Multi-Currency Settlement Summary', 0.042, 0.056, 0.496, 0.035),
      B('Region', 0.056, 0.160, 0.058, 0.024), B('Gross Revenue', 0.271, 0.160, 0.123, 0.024), B('Cloud Cost', 0.483, 0.160, 0.096, 0.024), B('Margin', 0.700, 0.160, 0.070, 0.024),
      B('North America', 0.052, 0.220, 0.112, 0.024), B('$12,345.67', 0.269, 0.220, 0.088, 0.024), B('$2,100.00', 0.483, 0.220, 0.085, 0.024), B('83.0%', 0.700, 0.220, 0.060, 0.024),
      B('Eurozone', 0.056, 0.280, 0.071, 0.024), B('€9,850.50', 0.269, 0.280, 0.077, 0.024), B('€1,420.00', 0.483, 0.280, 0.077, 0.024), B('85.6%', 0.700, 0.280, 0.060, 0.024),
      B('United Kingdom', 0.054, 0.340, 0.140, 0.024), B('£4,210.00', 0.269, 0.340, 0.077, 0.024), B('£610.00', 0.483, 0.340, 0.065, 0.024), B('85.5%', 0.700, 0.340, 0.060, 0.024),
    ];
    const out = HandoffCore.assembleLines(tbl);
    const ord = OcrQuick.computeReadingOrderAccuracy(['North America', '$12,345.67', 'Eurozone', '€9,850.50', 'United Kingdom', '£4,210.00'], out);
    eq(ord.accuracyPct, 100, `4-col table must stay row-by-row, got ${ord.accuracyPct}%\nOUT:\n${out}`);
  });

  test('negative control: narrow 2-column key-value table stays row-by-row', () => {
    const kv = [
      B('Latency P50', 0.08, 0.10, 0.12, 0.03), B('166 ms', 0.65, 0.10, 0.08, 0.03),
      B('Latency P90', 0.08, 0.16, 0.12, 0.03), B('232 ms', 0.65, 0.16, 0.08, 0.03),
      B('CJK CER', 0.08, 0.22, 0.10, 0.03), B('0.51%', 0.65, 0.22, 0.07, 0.03),
      B('Unit Cost', 0.08, 0.28, 0.11, 0.03), B('$0.0000', 0.65, 0.28, 0.09, 0.03),
    ];
    const out = HandoffCore.assembleLines(kv);
    const ord = OcrQuick.computeReadingOrderAccuracy(['Latency P50', '166 ms', 'Latency P90', '232 ms', 'CJK CER', '0.51%'], out);
    eq(ord.accuracyPct, 100, `narrow 2-col KV table must stay row-by-row\nOUT:\n${out}`);
  });
});

// ─── 4. PROD-D2-02 (P1) ─────────────────────────────────────────────────────

describe('PROD-D2-02 (P1) — EngineState.visionOf model-level support & China DashScope qwen', () => {
  const PROVIDERS = require(path.join(ROOT, 'build', 'providers.config.js'));

  test('build/providers.config.js enables vision on China DashScope qwen while keeping deepseek & China grant false', () => {
    const pick = (v, flavor) => (v && typeof v === 'object' && !Array.isArray(v)) ? v[flavor] : v;
    const qwen = PROVIDERS.find((p) => p.id === 'qwen');
    const ds = PROVIDERS.find((p) => p.id === 'deepseek');
    const grant = PROVIDERS.find((p) => p.id === 'grant');
    ok(qwen && qwen.flavors.includes('china'), 'qwen must ship in China flavor');
    eq(pick(qwen.vision, 'china'), true, 'qwen (DashScope) must declare vision:true so China users are not blocked');
    eq(pick(ds.vision, 'china'), false, 'deepseek remains vision:false');
    eq(pick(grant.vision, 'china'), false, 'China grant (free credit) must remain vision:false');
    eq(pick(grant.vision, 'global'), true, 'Global grant enables vision (BEL-442 W4b)');
    const chinaVisionCount = PROVIDERS.filter((p) => p.flavors.includes('china') && pick(p.vision, 'china') === true).length;
    ok(chinaVisionCount >= 1, `expected >= 1 China built-in vision provider, got ${chinaVisionCount}`);
  });

  test('EngineState.visionOf(providerId, modelId) recognizes China vision/OCR models while keeping 1-arg compat & hard guards', () => {
    const pick = (v, flavor) => (v && typeof v === 'object' && !Array.isArray(v)) ? v[flavor] : v;
    const chinaRegistry = PROVIDERS
      .filter((p) => p.flavors.includes('china'))
      .map((p) => ({
        id: p.id, type: p.type, needsKey: !!p.needsKey, grantOnly: !!p.grantOnly,
        ...(p.vision === undefined ? {} : { vision: !!pick(p.vision, 'china') }),
      }));
    // Also include grant & google to test hard guards
    chinaRegistry.push({ id: 'grant', type: 'chat-compat', needsKey: true, grantOnly: true, vision: false });
    chinaRegistry.push({ id: 'google', type: 'google', needsKey: false, vision: false });

    const ES = loadModule('content/engine-state.js', { window: { MT_PROVIDERS: chinaRegistry } }).EngineState;

    // 1-arg backward compat
    eq(ES.visionOf('qwen'), true);
    eq(ES.visionOf('deepseek'), false);
    eq(ES.visionOf('glm'), false);
    eq(ES.visionOf('custom_chat'), null);
    eq(ES.visionOf('grant'), false);

    // 2-arg model-level vision recognition on China providers
    eq(ES.visionOf('qwen', 'qwen3.5-ocr'), true);
    eq(ES.visionOf('qwen', 'qwen3-vl-plus'), true);
    eq(ES.visionOf('qwen', 'qvq-max'), true);
    eq(ES.visionOf('glm', 'glm-4v-plus'), true);
    eq(ES.visionOf('glm', 'glm-4.5v'), true);
    eq(ES.visionOf('glm', 'glm-4-flash'), false);
    eq(ES.visionOf('kimi', 'moonshot-v1-8k-vision-preview'), true);
    eq(ES.visionOf('deepseek', 'deepseek-v4-flash'), false);
    eq(ES.visionOf('custom_chat', 'doubao-1.5-vision-pro'), true);

    // Hard policy & format guards
    eq(ES.visionOf('grant', 'qwen3.5-ocr'), false, 'free credit must NEVER allow vision even with OCR model name');
    eq(ES.visionOf('grant', 'qwen3-vl-plus'), false);
    eq(ES.visionOf('google', 'qwen3.5-ocr'), false, 'non-chat-compat google must NEVER allow vision');
    eq(ES.visionOf('custom_msg', 'qwen3-vl-plus'), null, 'messages-compat must NOT be upgraded to true by model name');
  });

  test('engine-state.js is 100% China compliance gate clean (0 forbidden brand hits)', () => {
    const src = fs.readFileSync(path.join(ROOT, 'extension', 'content', 'engine-state.js'), 'utf8');
    const hits = ChinaGate.scan([{ name: 'content/engine-state.js', text: src }]);
    eq(hits.length, 0, 'ChinaGate hits: ' + hits.join('\n'));
  });
});

// ─── 5. PROD-D2-03 (P1) ─────────────────────────────────────────────────────

describe('PROD-D2-03 (P1) — DocCore.paragraphsFromTextItems untagged two-column PDF split', () => {
  const D = loadDocCore();
  const it = (str, x, y, w, h) => ({ str, transform: [h || 10.5, 0, 0, h || 10.5, x, y], width: w, height: h || 10.5 });

  test('untagged 2-column EN page with running header & centered page number reads Left Col → Right Col (100%)', () => {
    const items = [
      it('BM-Docs D2b Two-Column Untagged Benchmark', 350.6, 775.9, 187.9, 8.5),
      it('Section 1.1 Left Column Start', 57.0, 748.9, 178.0, 12.0),
      it('LEFT_A: On-device speech recognition processes', 57.0, 725.7, 229.4, 10.5),
      it('16 kHz mono audio locally without cloud upload.', 57.0, 709.9, 226.0, 10.5),
      it('LEFT_B: Deterministic segmentation preserves', 57.0, 683.7, 221.1, 10.5),
      it('100.0% of numbers and currency symbols across', 57.0, 667.2, 226.1, 10.5),
      it('40 test clips.', 57.0, 650.7, 58.5, 10.5),
      it('Section 1.2 Right Column', 308.7, 748.9, 155.0, 12.0),
      it('Continuation', 308.7, 730.2, 82.0, 12.0),
      it('RIGHT_A: Downstream caption bars enforce a', 308.7, 707.7, 217.8, 10.5),
      it('2-line maximum height across narrow and wide', 308.7, 691.2, 221.2, 10.5),
      it('viewports.', 308.7, 674.7, 48.1, 10.5),
      it('RIGHT_B: Reading order must finish LEFT_A', 308.7, 648.4, 217.1, 10.5),
      it('and LEFT_B before entering RIGHT_A and', 308.7, 631.9, 203.6, 10.5),
      it('RIGHT_B.', 308.7, 616.2, 50.6, 10.5),
      it('1', 295.8, 567.4, 3.9, 9.0),
    ];
    const paras = D.paragraphsFromTextItems(items).map((p) => p.text);
    const full = paras.join('\n');
    const ord = OcrQuick.computeReadingOrderAccuracy(['LEFT_A:', 'LEFT_B:', 'RIGHT_A:', 'RIGHT_B:'], full);
    eq(ord.accuracyPct, 100, `expected 100% EN 2-col order, got ${ord.accuracyPct}%\nPARAS:\n${full}`);
    eq(ord.strictPass, true);
    ok(!paras.some((p) => /^\s*1\s*$/.test(p)), 'standalone page number 1 must be filtered');
  });

  test('untagged 2-column ZH page with multi-fragment Kangxi-radical runs reads Left Col → Right Col (100%)', () => {
    const items = [
      // Left col heading (fragmented with REAL Chrome Skia Kangxi/CJK radical codepoints!)
      it('第', 57.0, 778.2, 12.0, 12.0), it('\u2F06', 69.0, 778.2, 12.0, 12.0), it('节', 81.0, 778.2, 12.0, 12.0),
      it('左栏中', 96.0, 778.2, 36.0, 12.0), it('\u2F42', 132.0, 778.2, 12.0, 12.0), it('正', 144.0, 778.2, 12.0, 12.0), it('\u2F42', 156.0, 778.2, 12.0, 12.0),
      // Left col para 1
      it('左栏甲：', 57.0, 754.9, 42.0, 10.5), it('\u2F24', 99.0, 754.9, 10.5, 10.5), it('肚猴翻译坚持本地优先原则，未登录', 109.5, 754.9, 168.0, 10.5),
      it('且不付费的浏览器扩展', 57.0, 739.2, 105.0, 10.5), it('\u2F64', 162.0, 739.2, 10.5, 10.5), it('户同样拥有完整功能。', 172.5, 739.2, 105.0, 10.5),
      // Left col para 2 (uses real U+2F04 ⼄ & U+2EDA ⻚ radicals!)
      it('左栏', 57.0, 712.2, 21.0, 10.5), it('\u2F04', 78.0, 712.2, 10.5, 10.5), it('：跨', 88.5, 712.2, 21.0, 10.5), it('\u2EDA', 109.5, 712.2, 10.5, 10.5), it('\u2F42', 120.0, 712.2, 10.5, 10.5), it('档解析必须保留每一个段落与数', 130.5, 712.2, 147.0, 10.5),
      it('值，如2026年12月17日与99.42%合格率。', 57.0, 696.4, 210.0, 10.5),
      // Right col heading
      it('第', 308.7, 778.2, 12.0, 12.0), it('\u2F06', 320.7, 778.2, 12.0, 12.0), it('节', 332.7, 778.2, 12.0, 12.0),
      it('右栏中文续\u2F42', 347.7, 778.2, 72.0, 12.0),
      // Right col para 1
      it('右栏甲：双栏论文在无结构树时如果直接按纵坐', 308.7, 754.9, 220.0, 10.5),
      it('标合并，会把左栏与右栏句子横向拼成乱码。', 308.7, 739.2, 210.0, 10.5),
      // Right col para 2
      it('右栏', 308.7, 712.2, 21.0, 10.5), it('\u2F04', 329.7, 712.2, 10.5, 10.5), it('：正确阅读顺序应先读完左栏甲与左栏乙，', 340.2, 712.2, 189.0, 10.5),
      it('再进入右栏甲与右栏\u2F04。', 308.7, 696.4, 126.0, 10.5),
      // Standalone page number 2
      it('2', 295.8, 567.4, 5.0, 9.0),
    ];
    const paras = D.paragraphsFromTextItems(items).map((p) => p.text);
    const full = paras.join('\n');
    const ord = OcrQuick.computeReadingOrderAccuracy(['左栏甲：', '左栏乙：', '右栏甲：', '右栏乙：'], full);
    eq(ord.accuracyPct, 100, `expected 100% ZH 2-col order, got ${ord.accuracyPct}%\nPARAS:\n${full}`);
    eq(ord.strictPass, true);
    ok(full.includes('跨页文档解析'), 'Kangxi/CJK radicals U+2EDA/U+2F42 must normalize cleanly');
    ok(!paras.some((p) => /^\s*2\s*$/.test(p)), 'standalone page number 2 must be filtered');
  });

  test('negative control: 4-column untagged table stays row-by-row', () => {
    const items = [
      it('Region', 40, 700, 45, 10), it('Rev', 180, 700, 30, 10), it('Cost', 320, 700, 30, 10), it('Margin', 460, 700, 40, 10),
      it('US', 40, 680, 20, 10), it('$12,345', 180, 680, 45, 10), it('$2,100', 320, 680, 40, 10), it('83%', 460, 680, 25, 10),
      it('EU', 40, 660, 20, 10), it('€9,850', 180, 660, 45, 10), it('€1,420', 320, 660, 40, 10), it('85%', 460, 660, 25, 10),
      it('UK', 40, 640, 20, 10), it('£4,210', 180, 640, 45, 10), it('£610', 320, 640, 35, 10), it('85%', 460, 640, 25, 10),
    ];
    const full = D.paragraphsFromTextItems(items).map((p) => p.text).join('\n');
    const ord = OcrQuick.computeReadingOrderAccuracy(['US', '$12,345', 'EU', '€9,850', 'UK', '£4,210'], full);
    eq(ord.accuracyPct, 100, `4-col PDF table must stay row-by-row\nPARAS:\n${full}`);
  });

  test('unequal-height 2-column PDF keeps trailing left-column lines before right column and spanning footer last', () => {
    const items = [
      it('LEFT_1: First paragraph in the longer left column.', 50, 700, 220, 10),
      it('LEFT_2: Second line continuing the left column.', 50, 685, 215, 10),
      it('LEFT_3: Third line continuing the left column.', 50, 670, 215, 10),
      it('LEFT_4: Trailing left line below right column end.', 50, 620, 215, 10),
      it('LEFT_5: Final left line still before right column.', 50, 605, 215, 10),
      it('RIGHT_1: Right column starts at same top.', 310, 700, 215, 10),
      it('RIGHT_2: Second line in the shorter right column.', 310, 685, 215, 10),
      it('RIGHT_3: Right column ends higher than left.', 310, 670, 215, 10),
      it('FOOTER_SPAN: Full-width footer spanning across both left and right columns cleanly.', 50, 540, 470, 10),
    ];
    const full = D.paragraphsFromTextItems(items).map((p) => p.text).join('\n');
    const ord = OcrQuick.computeReadingOrderAccuracy(['LEFT_1:', 'LEFT_4:', 'LEFT_5:', 'RIGHT_1:', 'RIGHT_3:', 'FOOTER_SPAN:'], full);
    eq(ord.accuracyPct, 100, `unequal-height 2-col order failed: ${ord.accuracyPct}%\nPARAS:\n${full}`);
  });
});

if (require.main === module) {
  run().then((pass) => process.exit(pass ? 0 : 1));
}
