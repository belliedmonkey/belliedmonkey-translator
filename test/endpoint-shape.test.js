// test/endpoint-shape.test.js — 「地址写错了」必须在发请求之前说出来，而且四条路一致。
//
// 2026-09-21 回读线上 engine_test 的失败码：`http` 34 条、`no_path` 9 条、**`bad_url` 0 条**
// （issue #385）。两个码都在白名单里、都有产地，所以 0 不是「没人填错」——
// 是**产地被绕开了**：`assertEndpointShape` 是 bad_url / no_path 的唯一来源，而当时
//   · `EngineTest.notes()` 自己不调，靠 options.js 在外面猜一次「该查哪个框」；
//   · App 的两个自检按钮直接调底层，既不检查也不上报；
//   · 两个宿主的「试听」都不检查。
// 于是一个「只填了主机名」的地址被真发出去，回 404，记成 `http`。
//
// 这个文件钉三件事，第三件最要紧：
//   1. assertEndpointShape / shapeHint 的判据本身（纯函数）；
//   2. 四条传输都经过它；
//   3. **宿主不许绕过** —— 四处漏调当初全是静默的，没有任何东西在比对，只有门禁能防复发。
//      同族先例：test/engine-test-device.test.js「App 设置页不许再自留一份失败原因表」。

const fs = require('fs');
const path = require('path');
const { loadModule, describe, test, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const T = (k, d) => d;   // 用回落文案断言：key 缺了也不会让断言假绿，回落本身就是人话
const WireFormat = require('../extension/content/wire-format.js');
const E = loadModule('learn/engine-test.js', { window: {}, WireFormat }).EngineTest;

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
// **先去注释再比**，两个方向都要：正向断言会被注释里的同名字样弄成假绿，负向断言会被
// 自己解释历史的那句话绊倒（本仓两种都发生过，见 telemetry-registry.test.js 的同一段）。
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
// 从某个标记往后截一段，用来问「这个按钮的处理器里有没有经过 X」。
const blockAfter = (src, marker, chars) => {
  const i = src.indexOf(marker);
  return i < 0 ? '' : src.slice(i, i + (chars || 1200));
};
// 按钮 id 在文件里会出现好几次（i18n 里先给它写一遍文案），所以锚点必须是**注册监听**
// 那一行，不能是 id 本身 —— 第一次写这条断言就撞在这上面，截到了 `.textContent = …`。
const handlerOf = (src, id, chars) => blockAfter(src, "$('" + id + "').addEventListener", chars);
// 函数体要**截到它自己的收尾大括号**为止。第一版按固定字数截 900，窗口漏进了下一个
// 函数 —— 把 notes() 里的检查整句删掉，断言照样绿（2026-09-21 当场证伪出来的）。
// 一个证明不了缺失的门禁，和没有门禁是一回事。
const bodyOf = (src, name) => {
  const i = src.indexOf('async function ' + name + '(');
  if (i < 0) return '';
  const end = src.indexOf('\n  }', i);
  return end < 0 ? src.slice(i) : src.slice(i, end);
};
const throws = (fn) => { try { fn(); return null; } catch (e) { return e; } };

describe('assertEndpointShape — 离线就能判的两种错', () => {
  test('空地址不是错 —— 空 = 用注册表默认端点', () => {
    eq(throws(() => E.assertEndpointShape('')), null);
    eq(throws(() => E.assertEndpointShape(null)), null);
    eq(throws(() => E.assertEndpointShape('   ')), null);
  });

  test('只有主机名 ⇒ no_path（这正是被记成 http 404 的那一批）', () => {
    for (const u of ['https://api.example.com', 'https://api.example.com/', 'http://127.0.0.1:8880///']) {
      const e = throws(() => E.assertEndpointShape(u));
      ok(e && e.code === 'no_path', u + ' ⇒ ' + (e && e.code));
      eq(e.url, u);   // withUrl 要靠它把「请求地址」贴出来
    }
  });

  test('缺协议头 ⇒ bad_url —— 会被 fetch 当成相对路径，请求根本发不出去', () => {
    const e = throws(() => E.assertEndpointShape('api.openai.com/v1/chat/completions'));
    ok(e && e.code === 'bad_url', String(e && e.code));
  });

  test('完整地址不抛', () => {
    eq(throws(() => E.assertEndpointShape('https://api.deepseek.com/v1/chat/completions')), null);
    eq(throws(() => E.assertEndpointShape('https://myproxy.example/openai')), null);
  });
});

describe('shapeHint — 同一份判据提前到失焦', () => {
  test('没话说的时候返回空串（空地址、合法地址）', () => {
    eq(E.shapeHint('', T), '');
    eq(E.shapeHint('https://api.deepseek.com/v1/chat/completions', T), '');
  });

  test('说的是人话，不是码', () => {
    const h = E.shapeHint('https://api.example.com', T);
    ok(h && /路径/.test(h), h);
    ok(!/no_path/.test(h), '把内部码贴给用户看：' + h);
    const b = E.shapeHint('api.example.com/v1/chat/completions', T);
    ok(b && /http:\/\//.test(b), b);
  });

  test('与 assertEndpointShape 同源 —— 一个说有问题，另一个必须也抛', () => {
    for (const u of ['https://api.example.com', 'api.example.com/v1', 'ftp://x.example/v1',
      '', 'https://ok.example/v1/chat/completions']) {
      const hinted = !!E.shapeHint(u, T);
      const threw = !!throws(() => E.assertEndpointShape(u));
      eq(hinted, threw, u);
    }
  });
});

describe('四条传输都经过形状检查（源码，去注释）', () => {
  const src = strip(read('extension/learn/engine-test.js'));
  for (const fn of ['translation', 'notes', 'stt', 'tts']) {
    test(fn + '() 里有 assertEndpointShape', () => {
      const body = bodyOf(src, fn);
      ok(body, '找不到 ' + fn + '()');
      ok(body.includes('assertEndpointShape('), fn + '() 绕开了形状检查');
    });
  }
  test('notes() 在 resolveConfig 之后才检查 —— 解析组可以跟随翻译组', () => {
    const body = bodyOf(src, 'notes');
    ok(body.indexOf('resolveConfig') < body.indexOf('assertEndpointShape('),
      'notes() 在解析出 cfg 之前就检查，等于在外面猜一次');
  });
});

describe('宿主不许绕过 EngineTest', () => {
  test('App 的自检按钮走 EngineTest，不直接调底层', () => {
    const src = strip(read('src/app/settings-view.jsx'));
    ok(!src.includes('LearnNotes.test()'), 'src/app/settings-view.jsx 又直接调 LearnNotes.test()');
    ok(!src.includes('LearnSpeech.test()'), 'src/app/settings-view.jsx 又直接调 LearnSpeech.test()');
    ok(handlerOf(src, 'btn-test-notes').includes('EngineTest.translation('), 'btn-test-notes 没走 EngineTest.translation');
    ok(handlerOf(src, 'btn-test-stt').includes('EngineTest.stt('), 'btn-test-stt 没走 EngineTest');
  });

  test('扩展设置页的翻译自检走 EngineTest，不再自留一份', () => {
    // PR5 迁移后源码是 src/pages/options.jsx，监听不再是 $().addEventListener ——
    // 锚点换成 handler 的声明行（const btnTestProvider =），取函数体头部。
    const src = strip(read('src/pages/options.jsx'));
    ok(blockAfter(src, 'const btnTestProvider =', 1200).includes('EngineTest.translation('),
      'btn-test-provider 又自己拼了一份');
    // §10.10：长段卡逐句重译已统一迁进 shared/settings/CorpusDataSection.jsx；
    // options.jsx 零直接调用，CorpusDataSection.jsx 仅剩 healByRetranslate 一处合法用途。
    eq((src.match(/TranslationAPI\.translate\(/g) || []).length, 0);
    const corpusSrc = strip(read('src/shared/settings/CorpusDataSection.jsx'));
    eq((corpusSrc.match(/TranslationAPI\.translate\(/g) || []).length, 1);
    ok(blockAfter(corpusSrc, 'healByRetranslate', 500).includes('TranslationAPI.translate('),
      'CorpusDataSection 仅剩的那一处不是长段卡治愈 —— 有人又在别处直接发请求了');
  });

  test('两个宿主的「试听」都先判地址（它是播放不是探活，所以只补这一句）', () => {
    ok(blockAfter(strip(read('src/pages/options.jsx')), 'const btnTtsTest =', 1200).includes('EngineTest.shapeHint('),
      '扩展的试听没判地址');
    ok(handlerOf(strip(read('src/app/settings-view.jsx')), 'btn-tts-test').includes('EngineTest.shapeHint('),
      'App 的试听没判地址');
  });
});

describe('每个地址输入框都挂了失焦判定', () => {
  test('双端共用组件一处挂全（options + onboard + App settings-view）', () => {
    const src = strip(read('src/shared/engine-fields-view.jsx'));
    ok(src.includes('EngineTest.shapeHint('), 'engine-fields-view.jsx 没有失焦判定');
    ok(blockAfter(src, "addEventListener('blur'", 200).length > 0, '没有挂 blur');
  });

  test('App：四个槽统一经共享 renderEngineFields 挂载失焦判定（不再手写重复 wireShapeHint）', () => {
    const src = strip(read('src/app/settings-view.jsx'));
    ok(src.includes('renderEngineFields('), 'settings-view.jsx 未调用共享 renderEngineFields');
    for (const ref of ['ttsCoreRef', 'notesCoreRef', 'explainCoreRef', 'sttCoreRef']) {
      ok(src.includes(`ref: ${ref}`), `${ref} 未接入 renderEngineFields 失焦校验`);
    }
    ok(!src.includes('function wireShapeHint('), 'settings-view.jsx 不应再保留重复的 wireShapeHint');
  });
});

// #385（2026-09-22 用户裁定）：翻译 / 解析两槽没填 key 就具名说 no_key，**一个请求都不发**；
// 自定义地址不拦（本地 Ollama 这类本来就没有 key）。判据是「传输层被调用了几次」，不是文案。
describe('没填 key：官方平台直接说，自定义地址照旧试一次', () => {
  const REG = [
    { id: 'deepseek', needsKey: true, requiresEndpoint: false },
    { id: 'custom_chat', needsKey: true, requiresEndpoint: true },
    { id: 'google', needsKey: false },
  ];
  const mk = () => {
    const calls = [];
    const TranslationAPI = { translate: async (...a) => { calls.push(a); return '你好'; } };
    const LearnNotes = {
      resolveConfig: (s) => ({ provider: s.provider, apiKey: s.apiKey || '', baseUrl: s.baseUrl || '' }),
      configure() {}, test: async () => { calls.push('notes'); return { ms: 1 }; },
    };
    const ET = loadModule('learn/engine-test.js', { window: { MT_PROVIDERS: REG }, WireFormat, TranslationAPI, LearnNotes }).EngineTest;
    return { ET, calls };
  };
  const codeOf = async (p) => { try { await p; return 'ok'; } catch (e) { return e.code; } };

  test('官方平台没填 key ⇒ no_key，翻译与解析都 0 请求', async () => {
    const { ET, calls } = mk();
    eq(await codeOf(ET.translation({ provider: 'deepseek', apiKey: '' })), 'no_key');
    eq(await codeOf(ET.notes({ provider: 'deepseek', apiKey: '  ' })), 'no_key');
    eq(calls.length, 0, '没填 key 却把请求发出去了 —— 回 401 会被记成 http');
  });
  test('填了 key ⇒ 照常发', async () => {
    const { ET, calls } = mk();
    eq(await codeOf(ET.translation({ provider: 'deepseek', apiKey: 'sk-x' })), 'ok');
    eq(calls.length, 1);
  });
  test('自定义地址没 key ⇒ 照旧试一次（本地模型没有 key）', async () => {
    const { ET, calls } = mk();
    eq(await codeOf(ET.translation({ provider: 'custom_chat', apiKey: '', baseUrl: 'http://127.0.0.1:11434/v1/chat/completions' })), 'ok');
    eq(calls.length, 1, '自定义地址被当成没填 key 拦下了 —— 接本地 Ollama 的人会被说成配错');
  });
  test('不要 key 的引擎、认不出的引擎 ⇒ 不拦', async () => {
    const { ET, calls } = mk();
    eq(await codeOf(ET.translation({ provider: 'google', apiKey: '' })), 'ok');
    eq(await codeOf(ET.translation({ provider: 'nope', apiKey: '' })), 'ok');
    eq(calls.length, 2);
  });
});
