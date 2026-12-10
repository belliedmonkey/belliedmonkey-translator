// test/bel322-custom-translation-prompt.test.js — BEL-322: custom translation prompt.
const { describe, test, ok, eq } = require('./harness');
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
  return { API: ctx.TranslationAPI, fetch };
}

const okJson = (json) => ({ status: 200, json });
const bodyOf = (call) => JSON.parse(call.opts.body);
const HI = 'hello there, please translate this sentence';
const systemOf = (body) => {
  const msgs = body.messages || [];
  const sys = msgs.find((m) => m.role === 'system' || m.role === 'developer');
  return sys && typeof sys.content === 'string' ? sys.content : (body.instructions || body.system || '');
};

describe('BEL-322 — 自定义翻译提示词（默认空，并入 system）', () => {
  test('默认空：system 只有内置规则，不含 Additional instructions', async () => {
    const { API, fetch } = loadAPI([okJson({ choices: [{ message: { content: '你好' } }] })]);
    await API.translate(HI, 'zh-CN', 'openrouter', 'K', '', 'deepseek/deepseek-v4.1-flash');
    const sys = systemOf(bodyOf(fetch.calls[0]));
    ok(sys.indexOf('professional translator') >= 0, '内置指令还在');
    ok(sys.indexOf('Additional instructions from the user') < 0, '默认不应并入自定义段');
  });

  test('填写后并入 system，不另开 JSON 请求字段', async () => {
    const { API, fetch } = loadAPI(
      [okJson({ choices: [{ message: { content: '你好' } }] })],
      { store: { reqTranslationPrompt: 'Keep the name “Ada” unchanged. Prefer a written reading style.' } });
    await API.translate(HI, 'zh-CN', 'openrouter', 'K', '', 'qwen/qwen3.7-flash');
    const body = bodyOf(fetch.calls[0]);
    const sys = systemOf(body);
    ok(sys.indexOf('Additional instructions from the user (names, proper nouns, and style):') >= 0);
    ok(sys.indexOf('Keep the name “Ada” unchanged. Prefer a written reading style.') >= 0);
    ok(!('translation_prompt' in body) && !('custom_prompt' in body), '不得另开请求体字段');
  });

  test('只含空白视为未设', async () => {
    const { API, fetch } = loadAPI(
      [okJson({ choices: [{ message: { content: '你好' } }] })],
      { store: { reqTranslationPrompt: '   \n  ' } });
    await API.translate(HI, 'zh-CN', 'openrouter', 'K', '', 'z-ai/glm-5.3-flash');
    ok(systemOf(bodyOf(fetch.calls[0])).indexOf('Additional instructions from the user') < 0);
  });

  test('听译校正 listenPass 不并入这条翻译提示词', async () => {
    const { API, fetch } = loadAPI(
      [okJson({ choices: [{ message: { content: 'ok' } }] })],
      { store: { reqTranslationPrompt: 'Keep the name “Ada” unchanged.' } });
    await API.listenPass(
      { system: 'Fix punctuation only.', user: 'hello' },
      'openrouter', 'K', '', 'deepseek/deepseek-v4.1-flash',
      { budget: 512 });
    const sys = systemOf(bodyOf(fetch.calls[0]));
    eq(sys, 'Fix punctuation only.');
    ok(sys.indexOf('Ada') < 0);
  });
});
