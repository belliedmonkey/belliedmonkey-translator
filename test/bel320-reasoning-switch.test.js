// test/bel320-reasoning-switch.test.js — BEL-320: translation reasoning switch
// for OpenRouter catalog models. No paid probes; fixtures only.
const { describe, test, ok, eq, deepEq } = require('./harness');
const { loadModule } = require('./harness');
const { makeChrome, makeFetch } = require('./stubs');
const WireFormat = require('../extension/content/wire-format.js');

function loadRegistry() {
  const window = {};
  loadModule('providers.gen.js', { window });
  return window;
}

function loadAPI(program, chromeOpts = {}) {
  const chrome = makeChrome(chromeOpts);
  const fetch = makeFetch(program);
  const window = loadRegistry();
  const ctx = loadModule(['engine-state.js', 'request-shape.js', 'translation-api.js'],
    { fetch, chrome, AbortController, URLSearchParams, window, WireFormat });
  return { API: ctx.TranslationAPI, RS: ctx.RequestShape, fetch, chrome, ctx };
}

const okJson = (json) => ({ status: 200, json });
const bodyOf = (call) => JSON.parse(call.opts.body);
const HI = 'hello there, please translate this sentence';

describe('BEL-320 — OpenRouter 翻译推理开关（默认关）', () => {
  test('可关模型（DeepSeek V4.1 Flash）默认发 reasoning.enabled:false', async () => {
    const { API, fetch } = loadAPI([okJson({ choices: [{ message: { content: '你好' } }] })]);
    await API.translate(HI, 'zh-CN', 'openrouter', 'K', '', 'deepseek/deepseek-v4.1-flash');
    const b = bodyOf(fetch.calls[0]);
    deepEq(b.reasoning, { enabled: false });
    ok(!('effort' in (b.reasoning || {})), '可关模型不要发 effort');
  });

  test('可关模型（Qwen 3.7 Flash）默认发 reasoning.enabled:false', async () => {
    const { API, fetch } = loadAPI([okJson({ choices: [{ message: { content: '你好' } }] })]);
    await API.translate(HI, 'zh-CN', 'openrouter', 'K', '', 'qwen/qwen3.7-flash');
    deepEq(bodyOf(fetch.calls[0]).reasoning, { enabled: false });
  });

  test('不可关模型（GLM 5.3 Flash）降到 effort:low，不发 enabled:false / none', async () => {
    const { API, fetch } = loadAPI([okJson({ choices: [{ message: { content: '你好' } }] })]);
    await API.translate(HI, 'zh-CN', 'openrouter', 'K', '', 'z-ai/glm-5.3-flash');
    const b = bodyOf(fetch.calls[0]);
    deepEq(b.reasoning, { effort: 'low' });
    ok(b.reasoning.enabled !== false, '不可关模型不许发 enabled:false');
    ok(b.reasoning.effort !== 'none', '不可关模型不许发 effort:none');
  });

  test('用户打开开关后，这三款都不发本开关的关闭/降档片段', async () => {
    for (const model of [
      'deepseek/deepseek-v4.1-flash',
      'qwen/qwen3.7-flash',
      'z-ai/glm-5.3-flash',
    ]) {
      const { API, fetch } = loadAPI(
        [okJson({ choices: [{ message: { content: '你好' } }] })],
        { store: { reqTranslationReasoning: 'on' } });
      await API.translate(HI, 'zh-CN', 'openrouter', 'K', '', model);
      ok(!('reasoning' in bodyOf(fetch.calls[0])), model + ' 打开后不应再发关闭/降档');
    }
  });

  test('听译校正 listenPass（budget 512）不走翻译开关，预算保持 512', async () => {
    const { API, fetch } = loadAPI([okJson({ choices: [{ message: { content: 'ok' } }] })]);
    await API.listenPass(
      { system: 'Fix punctuation only.', user: 'hello' },
      'openrouter', 'K', '', 'deepseek/deepseek-v4.1-flash',
      { budget: 512 });
    const b = bodyOf(fetch.calls[0]);
    eq(b.max_tokens, 512, '听译校正预算必须仍是 512');
    ok(!('reasoning' in b), 'listenPass 不是翻译路径，不关推理');
  });

  test('识图 ocr 不走翻译开关', async () => {
    const { API, fetch } = loadAPI([okJson({ choices: [{ message: { content: 'text' } }] })]);
    await API.ocr('data:image/png;base64,aa', 'openrouter', 'K', '', 'deepseek/deepseek-v4.1-flash');
    ok(!('reasoning' in bodyOf(fetch.calls[0])), 'ocr 不关推理');
  });

  test('非 OpenRouter 引擎不套用本目录开关（直连 DeepSeek 仍走能力表）', async () => {
    const { API, fetch } = loadAPI([okJson({ choices: [{ message: { content: '你好' } }] })]);
    await API.translate(HI, 'zh-CN', 'deepseek', 'K', '', 'deepseek-v4-flash');
    const b = bodyOf(fetch.calls[0]);
    ok(!b.reasoning || !('enabled' in b.reasoning), '直连 DeepSeek 不发 OpenRouter 的 enabled:false');
  });

  test('目录里没有的 OpenRouter 模型：没有条目就不要猜，不发 reasoning', async () => {
    const { API, fetch, RS } = loadAPI([okJson({ choices: [{ message: { content: '你好' } }] })]);
    RS.resetOpenRouterCatalog();
    await API.translate(HI, 'zh-CN', 'openrouter', 'K', '', 'acme/unknown-model-xyz');
    ok(!('reasoning' in bodyOf(fetch.calls[0])));
  });

  test('现网目录摄入后，未知 id 按 mandatory 分流；变体后缀 :tee 跟基名走快照', async () => {
    const a = loadAPI([okJson({ choices: [{ message: { content: '你好' } }] })]);
    a.RS.ingestOpenRouterCatalog({
      data: [{ id: 'acme/new-flash', reasoning: { mandatory: true, default_enabled: true, supported_efforts: ['max', 'high', 'low'] } }],
    });
    await a.API.translate(HI, 'zh-CN', 'openrouter', 'K', '', 'acme/new-flash');
    deepEq(bodyOf(a.fetch.calls[0]).reasoning, { effort: 'low' });

    const b = loadAPI([okJson({ choices: [{ message: { content: '你好' } }] })]);
    await b.API.translate(HI, 'zh-CN', 'openrouter', 'K', '', 'z-ai/glm-5.3-flash:tee');
    deepEq(bodyOf(b.fetch.calls[0]).reasoning, { effort: 'low' });
  });

  test('翻译默认输出预算仍是 2000，本票不改听译 512、也不改硬编码默认', async () => {
    const { API, fetch } = loadAPI([okJson({ choices: [{ message: { content: '你好' } }] })]);
    await API.translate(HI, 'zh-CN', 'openrouter', 'K', '', 'deepseek/deepseek-v4.1-flash');
    eq(bodyOf(fetch.calls[0]).max_tokens, 2000);
  });

  test('自定义参数仍最后合并：用户可再打开 reasoning（用户赢）', async () => {
    const { API, fetch } = loadAPI(
      [okJson({ choices: [{ message: { content: '你好' } }] })],
      { store: { reqCustomParams: { openrouter: '{"reasoning":{"effort":"high"}}' } } });
    await API.translate(HI, 'zh-CN', 'openrouter', 'K', '', 'deepseek/deepseek-v4.1-flash');
    deepEq(bodyOf(fetch.calls[0]).reasoning, { effort: 'high' });
  });

  test('fragment 助手：可关 / 不可关 / 无目录', () => {
    const { RS } = loadAPI([]);
    RS.resetOpenRouterCatalog();
    deepEq(RS.openRouterReasoningFragment('deepseek/deepseek-v4.1-flash'), { reasoning: { enabled: false } });
    deepEq(RS.openRouterReasoningFragment('qwen/qwen3.7-flash'), { reasoning: { enabled: false } });
    deepEq(RS.openRouterReasoningFragment('z-ai/glm-5.3-flash'), { reasoning: { effort: 'low' } });
    eq(RS.openRouterReasoningFragment('missing/model'), null);
  });

  test('translate 路径不会为了目录去打付费/额外 fetch（单测里 calls 只有生成请求）', async () => {
    const { API, fetch } = loadAPI([okJson({ choices: [{ message: { content: '你好' } }] })]);
    await API.translate(HI, 'zh-CN', 'openrouter', 'K', '', 'deepseek/deepseek-v4.1-flash');
    eq(fetch.calls.length, 1, '翻译热路径不得顺手 GET /models，以免单测与现网被额外请求打乱');
    ok(!/\/models$/.test(fetch.calls[0].url || ''), '不得请求目录');
  });
});
