// test/bel321-translation-max-tokens.test.js — BEL-321: translation max output tokens.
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
  return { API: ctx.TranslationAPI, RS: ctx.RequestShape, fetch };
}

const okJson = (json) => ({ status: 200, json });
const bodyOf = (call) => JSON.parse(call.opts.body);
const HI = 'hello there, please translate this slightly longer paragraph for us';

describe('BEL-321 — 翻译最大输出 Token（默认 2000，只改翻译路径）', () => {
  test('共享缺省常数是 2000，钳制是 16–32000，档位含 2048/4096/8192', () => {
    const { RS } = loadAPI([]);
    eq(RS.DEFAULT_MAX_OUT_TRANSLATION, 2000);
    deepEq(RS.CLAMP.reqMaxTokens, [16, 32000]);
    deepEq(RS.TRANSLATION_MAX_TOKEN_PRESETS, [2048, 4096, 8192]);
  });

  test('未设时翻译路径仍发 2000，不再另写一份魔数也可被设置覆盖', async () => {
    const { API, fetch } = loadAPI([okJson({ choices: [{ message: { content: '你好' } }] })]);
    await API.translate(HI, 'zh-CN', 'openrouter', 'K', '', 'deepseek/deepseek-v4.1-flash');
    eq(bodyOf(fetch.calls[0]).max_tokens, 2000);
  });

  test('用户设 8192 时翻译路径发出 8192（高于默认思考消耗）', async () => {
    const { API, fetch } = loadAPI(
      [okJson({ choices: [{ message: { content: '你好' } }] })],
      { store: { reqMaxTokens: 8192 } });
    await API.translate(HI, 'zh-CN', 'openrouter', 'K', '', 'z-ai/glm-5.3-flash');
    eq(bodyOf(fetch.calls[0]).max_tokens, 8192);
    // 推理降档仍然在：即使关不掉推理，抬上限也要能给译文留位置。
    deepEq(bodyOf(fetch.calls[0]).reasoning, { effort: 'low' });
  });

  test('档位 2048 / 4096 同样只作用在翻译路径', async () => {
    for (const n of [2048, 4096]) {
      const { API, fetch } = loadAPI(
        [okJson({ choices: [{ message: { content: '你好' } }] })],
        { store: { reqMaxTokens: n } });
      await API.translate(HI, 'zh-CN', 'openrouter', 'K', '', 'qwen/qwen3.7-flash');
      eq(bodyOf(fetch.calls[0]).max_tokens, n);
    }
  });

  test('听译校正 budget:512 不被翻译上限覆盖', async () => {
    const { API, fetch } = loadAPI(
      [okJson({ choices: [{ message: { content: 'ok' } }] })],
      { store: { reqMaxTokens: 8192 } });
    await API.listenPass(
      { system: 'Fix punctuation only.', user: 'hello' },
      'openrouter', 'K', '', 'deepseek/deepseek-v4.1-flash',
      { budget: 512 });
    eq(bodyOf(fetch.calls[0]).max_tokens, 512);
  });

  test('越界值在 prefs 层钳到 16 与 32000', async () => {
    const low = loadAPI(
      [okJson({ choices: [{ message: { content: '你好' } }] })],
      { store: { reqMaxTokens: 1 } });
    await low.API.translate(HI, 'zh-CN', 'openrouter', 'K', '', 'deepseek/deepseek-v4.1-flash');
    eq(bodyOf(low.fetch.calls[0]).max_tokens, 16);

    const high = loadAPI(
      [okJson({ choices: [{ message: { content: '你好' } }] })],
      { store: { reqMaxTokens: 99999 } });
    await high.API.translate(HI, 'zh-CN', 'openrouter', 'K', '', 'deepseek/deepseek-v4.1-flash');
    eq(bodyOf(high.fetch.calls[0]).max_tokens, 32000);
  });
});
