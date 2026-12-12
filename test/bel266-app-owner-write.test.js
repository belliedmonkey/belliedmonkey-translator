// test/bel266-app-owner-write.test.js — BEL-266：App 手动填 key / 换引擎写 owner。
//
// 缺口（票面）：BEL-257 把 legacy 用户的 owner 清空后，守卫对空 owner 不判；
// App 的「手动填 TTS key」与「换引擎」路径只写 ttsApiKey/ttsEngine，不重写
// ttsKeyOwner（sttKeyOwner 同问），于是这枚 key 的「A key 不发 B」门槛一直关着，
// 直到用户重存一次 key —— 而 App 里重存也不会写 owner。
//
// 这一组用真 `settings-model` 的落盘 helper + 内存 storage shim 读回持久值，
// 再用真 RequestShape.build 证明：保存同厂商 key 后，跨厂商发送重新被拦。
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq, loadSrc, loadModule } = require('./harness');
const WireFormat = require('../extension/content/wire-format.js');

const ROOT = path.join(__dirname, '..');
const Owner = loadSrc('src/shared/owner.js', 'Owner').Owner;
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const USER = 'sk-test_bel266_app_user';
const GRANT = 'bmg_test_bel266_app_1234567890';

function makeStorage(seed) {
  const store = Object.assign({}, seed || {});
  const writes = [];
  const pick = (keys) => {
    const out = {};
    const arr = Array.isArray(keys) ? keys : (typeof keys === 'string' ? [keys] : Object.keys(keys || {}));
    for (const k of arr) if (k in store) out[k] = store[k];
    return out;
  };
  const get = (keys, cb) => { const out = pick(keys); if (cb) cb(out); return Promise.resolve(out); };
  const set = (patch, cb) => {
    writes.push(Object.assign({}, patch));
    Object.assign(store, patch);
    if (cb) cb();
    return Promise.resolve();
  };
  const remove = (keys, cb) => {
    for (const k of (Array.isArray(keys) ? keys : [keys])) delete store[k];
    if (cb) cb();
    return Promise.resolve();
  };
  return { store, writes, get, set, remove };
}

// 真 settings-model.js（esbuild 打包，含 shared/owner.js 的 import），
// chrome.storage.local 用上面的 shim —— 读回的是存储值，不是调用日志。
function loadAppSettings(seed) {
  const storage = makeStorage(seed);
  const LearnGrant = loadSrc('src/shared/grant.js', 'grant', {
    window: { MT_GRANT: null },
    document: { createElement: () => ({ style: {}, appendChild() {}, setAttribute() {} }) },
    chrome: { i18n: { getMessage: () => '' } },
  }).grant;
  const ctx = loadSrc('src/app/settings-model.js', 'Settings', {
    window: { MT_GRANT: null, MT_PROVIDERS: [], MT_TTS_ENGINES: [], MT_STT_ENGINES: [] },
    chrome: {
      i18n: { getUILanguage: () => 'zh-CN', getMessage: () => '' },
      storage: { local: { get: storage.get, set: storage.set, remove: storage.remove }, onChanged: { addListener() {} } },
    },
    navigator: { language: 'zh-CN' },
    LearnGrant,
    LearnTTS: { config: {}, configure() {} },
    EngineState: { needsSetup: () => false, resolve: (p) => String(p || '') },
    MTTelemetry: { track() {}, once() {} },
    AppSetupDone: { show: async () => {} },
    console, URL,
  });
  return { Settings: ctx.Settings, store: storage.store, writes: storage.writes };
}

function buildError(RS, o, fmt) {
  try { RS.build(fmt || 'chat-compat', o); } catch (e) { return e; }
  return null;
}

const CHAT = {
  url: 'https://api.openai.com/v1/chat/completions', model: 'gpt-4o-mini',
  system: 's', user: 'u', needsKey: true,
};

describe('BEL-266 — ownerPatchForKey：按槽位写对应 owner', () => {
  test('四种厂商的 TTS/STT key 各自写自己的 owner', () => {
    for (const vendor of ['openai_speech', 'deepseek_tts', 'qwencloud_tts', 'claude_speech']) {
      eq(Owner.ownerPatchForKey('ttsApiKey', USER, vendor).ttsKeyOwner, vendor);
    }
    for (const vendor of ['openai_transcribe', 'deepseek_stt', 'qwencloud_asr', 'claude_transcribe']) {
      eq(Owner.ownerPatchForKey('sttApiKey', USER, vendor).sttKeyOwner, vendor);
    }
    eq(Owner.ownerPatchForKey('apiKey', USER, 'deepseek').apiKeyOwner, 'deepseek');
    eq(Owner.ownerPatchForKey('notesApiKey', USER, 'openai').notesKeyOwner, 'openai');
  });

  test('bmg_ 仍按槽位记 grant 家族（App 允许手填令牌）', () => {
    eq(Owner.ownerPatchForKey('apiKey', GRANT, 'deepseek').apiKeyOwner, 'grant');
    eq(Owner.ownerPatchForKey('notesApiKey', GRANT, 'deepseek').notesKeyOwner, 'grant');
    eq(Owner.ownerPatchForKey('ttsApiKey', GRANT, 'openai_speech').ttsKeyOwner, 'grant_speech');
    eq(Owner.ownerPatchForKey('sttApiKey', GRANT, 'openai_transcribe').sttKeyOwner, 'grant_stt');
  });

  test('空 key 清 owner；未知键不编造 owner', () => {
    deepEq(Owner.ownerPatchForKey('ttsApiKey', '', 'openai_speech'), { ttsKeyOwner: '' });
    deepEq(Owner.ownerPatchForKey('notAKey', USER, 'openai'), {});
  });
});

describe('BEL-266 — App 手动保存 TTS/STT key 写对应 owner（读回存储）', () => {
  test('每种厂商：保存 TTS/STT key 后 owner 都是该厂商', async () => {
    const ttsVendors = ['openai_speech', 'deepseek_tts', 'qwencloud_tts', 'claude_speech'];
    const sttVendors = ['openai_transcribe', 'deepseek_stt', 'qwencloud_asr', 'claude_transcribe'];
    for (const vendor of ttsVendors) {
      const h = loadAppSettings({});
      await h.Settings.saveModelKey({ ttsApiKey: USER }, 'ttsApiKey', USER, vendor);
      eq(h.store.ttsKeyOwner, vendor, `TTS 保存 ${vendor} 的 key 后 owner 不对`);
      eq(h.store.ttsApiKey, USER);
    }
    for (const vendor of sttVendors) {
      const h = loadAppSettings({});
      await h.Settings.saveModelKey({ sttApiKey: USER }, 'sttApiKey', USER, vendor);
      eq(h.store.sttKeyOwner, vendor, `STT 保存 ${vendor} 的 key 后 owner 不对`);
      eq(h.store.sttApiKey, USER);
    }
  });

  test('手动 TTS key：ttsApiKey 与 ttsKeyOwner 一笔落盘', async () => {
    const h = loadAppSettings({ ttsEngine: 'openai_speech', ttsApiKey: '', ttsKeyOwner: '' });
    const saved = await h.Settings.saveModelKey({ ttsApiKey: USER }, 'ttsApiKey', USER, 'openai_speech');
    eq(saved.ttsKeyOwner, 'openai_speech');
    eq(h.store.ttsApiKey, USER);
    eq(h.store.ttsKeyOwner, 'openai_speech', 'owner 必须真的在存储里');
    eq(h.writes.length, 1, 'key 与 owner 必须同一笔写');
  });

  test('手动 STT key：sttApiKey 与 sttKeyOwner 一笔落盘', async () => {
    const h = loadAppSettings({ sttEngine: 'qwencloud_asr', sttApiKey: '', sttKeyOwner: '' });
    const c = { sttEngine: 'qwencloud_asr', sttApiKey: USER, sttBaseUrl: '', sttModel: '' };
    const saved = await h.Settings.saveModelKey(c, 'sttApiKey', c.sttApiKey, c.sttEngine);
    eq(saved.sttKeyOwner, 'qwencloud_asr');
    eq(h.store.sttApiKey, USER);
    eq(h.store.sttKeyOwner, 'qwencloud_asr');
    eq(h.writes.length, 1);
  });

  test('App notes 组（chat 键）：apiKeyOwner 跟着 provider 走', async () => {
    const h = loadAppSettings({ provider: 'deepseek', apiKey: '', apiKeyOwner: 'openai' });
    const saved = await h.Settings.saveModelKey(
      { provider: 'deepseek', apiKey: USER, apiBaseUrl: '', apiModel: '' },
      'apiKey', USER, 'deepseek');
    eq(saved.apiKeyOwner, 'deepseek', '旧 owner 必须被写入时厂商覆盖');
    eq(h.store.apiKeyOwner, 'deepseek');
  });

  test('bmg_ 手填：owner 记 grant 家族，不是当前引擎', async () => {
    const h = loadAppSettings({});
    await h.Settings.saveModelKey({ ttsApiKey: GRANT }, 'ttsApiKey', GRANT, 'openai_speech');
    eq(h.store.ttsKeyOwner, 'grant_speech');
    await h.Settings.saveModelKey({ sttApiKey: GRANT }, 'sttApiKey', GRANT, 'openai_transcribe');
    eq(h.store.sttKeyOwner, 'grant_stt');
  });
});

describe('BEL-266 / BEL-352 — 换引擎不改 owner（保 BEL-257 跨厂隔离）；仅保存新 key 才更新 owner', () => {
  test('TTS 换引擎：不覆写 ttsKeyOwner，防止旧厂商 key 发往新厂商', async () => {
    const h = loadAppSettings({
      ttsEngine: 'openai_speech', ttsApiKey: USER, ttsKeyOwner: 'openai_speech',
    });
    await h.Settings.set({ ttsEngine: 'deepseek_tts', ttsVoice: '' });
    eq(h.store.ttsEngine, 'deepseek_tts');
    eq(h.store.ttsKeyOwner, 'openai_speech', '换引擎不许改写旧 key 的 owner');
    eq(h.store.ttsApiKey, USER, '换引擎不改 key 字节');
  });

  test('STT 换引擎：不覆写 sttKeyOwner；显式保存新 key 时更新 owner', async () => {
    const h = loadAppSettings({
      sttEngine: 'openai_transcribe', sttApiKey: USER, sttKeyOwner: 'openai_transcribe',
    });
    await h.Settings.set({ sttEngine: 'qwencloud_asr' });
    eq(h.store.sttEngine, 'qwencloud_asr');
    eq(h.store.sttKeyOwner, 'openai_transcribe', '只换下拉不改 owner');
    const saved = await h.Settings.saveModelKey({ sttEngine: 'qwencloud_asr', sttApiKey: USER },
      'sttApiKey', USER, 'qwencloud_asr');
    eq(saved.sttKeyOwner, 'qwencloud_asr');
    eq(h.store.sttKeyOwner, 'qwencloud_asr');
  });

  test('手动清空 key：owner 也清空，不留给上一个引擎', async () => {
    const h = loadAppSettings({ ttsEngine: 'openai_speech', ttsApiKey: USER, ttsKeyOwner: 'openai_speech' });
    await h.Settings.saveModelKey({ ttsEngine: 'deepseek_tts' }, 'ttsApiKey', '', 'deepseek_tts');
    eq(h.store.ttsKeyOwner, '', '空 key 没有归属可谈');
  });
});

describe('BEL-266 — legacy 空 owner 保存同厂商 key 后，守卫恢复拦截跨厂商发送', () => {
  const window = {};
  loadModule(['providers.gen.js', 'tts.gen.js', 'stt.gen.js'], { window });
  const RS = loadModule('request-shape.js', { window, WireFormat }).RequestShape;

  test('空 owner 时守卫不判；保存后 owner 恢复，跨厂商重新抛 key_owner_mismatch', async () => {
    // 1.23.4 迁移后的形状：自有 key + owner=''（不判归属）。
    const h = loadAppSettings({ apiKey: USER, apiKeyOwner: '' });
    const legacy = RS.build('chat-compat', Object.assign({}, CHAT, {
      apiKey: USER, providerId: 'deepseek', keyOwner: h.store.apiKeyOwner,
    }));
    ok(legacy.headers.Authorization, '空 owner 的旧配置不许被拦死');

    // 用户保存同厂商 key：owner 写回 deepseek。
    await h.Settings.saveModelKey({ apiKey: USER }, 'apiKey', USER, 'deepseek');
    eq(h.store.apiKeyOwner, 'deepseek');

    // 同厂商：放行。
    const same = RS.build('chat-compat', Object.assign({}, CHAT, {
      apiKey: USER, providerId: 'deepseek', keyOwner: h.store.apiKeyOwner,
    }));
    eq(same.headers.Authorization, 'Bearer ' + USER);

    // 跨厂商：守卫恢复。
    const e = buildError(RS, Object.assign({}, CHAT, {
      apiKey: USER, providerId: 'openai', keyOwner: h.store.apiKeyOwner,
    }));
    ok(e, '保存同厂商 key 后，跨厂商必须重新被拦');
    eq(e.code, 'key_owner_mismatch');
    eq(e.preflight, true);
  });

  test('保存 A 的 key 后发 A 不抛、发 B 抛（TTS 槽同一语义）', async () => {
    const h = loadAppSettings({ ttsEngine: 'openai_speech', ttsApiKey: USER, ttsKeyOwner: '' });
    await h.Settings.saveModelKey({ ttsEngine: 'openai_speech' }, 'ttsApiKey', USER, 'openai_speech');
    eq(h.store.ttsKeyOwner, 'openai_speech');
    const same = RS.build('speech-compat', {
      url: 'https://api.openai.com/v1/audio/speech', model: 'gpt-4o-mini-tts',
      input: 'hi', voice: 'alloy', apiKey: USER, providerId: 'openai_speech',
      needsKey: true, keyOwner: h.store.ttsKeyOwner,
    });
    eq(same.headers.Authorization, 'Bearer ' + USER);
    const e = buildError(RS, {
      url: 'https://api.openai.com/v1/audio/speech', model: 'gpt-4o-mini-tts',
      input: 'hi', voice: 'alloy', apiKey: USER, providerId: 'qwencloud_tts',
      needsKey: true, keyOwner: h.store.ttsKeyOwner,
    }, 'speech-compat');
    eq(e && e.code, 'key_owner_mismatch');
  });
});

describe('BEL-266 — 纠正迁移：correctKeyOwners 是 #quick / backend-off 的共用入口', () => {
  test('清掉 BYOK key 上的 grant* owner；key 字节不动；只跑一次', async () => {
    const h = loadAppSettings({
      apiKey: USER, apiKeyOwner: 'grant',
      ttsApiKey: USER, ttsKeyOwner: 'grant_speech',
      sttApiKey: USER, sttKeyOwner: 'grant_stt',
      notesApiKey: USER, notesKeyOwner: 'grant',
    });
    eq(await h.Settings.correctKeyOwners(), true);
    deepEq({
      apiKeyOwner: h.store.apiKeyOwner, ttsKeyOwner: h.store.ttsKeyOwner,
      sttKeyOwner: h.store.sttKeyOwner, notesKeyOwner: h.store.notesKeyOwner,
    }, { apiKeyOwner: '', ttsKeyOwner: '', sttKeyOwner: '', notesKeyOwner: '' });
    eq(h.store.apiKey, USER, 'key 一个字节都不许动');
    eq(h.store.ownerFix257, true, '一次性标记必须落盘');
    const n = h.writes.length;
    eq(await h.Settings.correctKeyOwners(), false, '第二次是 no-op');
    eq(h.writes.length, n, 'no-op 不写盘');
  });

  test('bmg_ + grant 不动；真实厂商 owner 不动', async () => {
    const h = loadAppSettings({
      apiKey: GRANT, apiKeyOwner: 'grant',
      ttsApiKey: USER, ttsKeyOwner: 'openai_speech',
    });
    await h.Settings.correctKeyOwners();
    eq(h.store.apiKeyOwner, 'grant');
    eq(h.store.ttsKeyOwner, 'openai_speech');
  });

  test('ensureDefaults 仍然一笔写完纠正与默认值（旧断言不回归）', async () => {
    const h = loadAppSettings({ apiKey: USER, apiKeyOwner: 'grant' });
    await h.Settings.ensureDefaults();
    eq(h.writes.length, 1, '纠正与标记在 ensureDefaults 里仍是一笔');
    eq(h.store.apiKeyOwner, '');
    eq(h.store.ownerFix257, true);
  });
});

describe('BEL-266 — 三条启动路径都接上同一份纠正', () => {
  test('shell-model：correctKeyOwners 在 backend 开关之前', () => {
    const src = read('src/app/shell-model.js');
    const corr = src.indexOf('settingsModel.correctKeyOwners()');
    const gate = src.indexOf('!Registry.backend() || !Registry.backend().enabled');
    ok(corr > 0, 'shell-model 没有调用 correctKeyOwners');
    ok(gate > 0, '找不到 backend 开关');
    ok(corr < gate, 'owner 纠正在 backend 开关之后 —— backend-off 构建又不会跑');
  });

  test('main.jsx：#quick 分叉也调用同一入口（且不破坏 MAIN_ONLY 形状）', () => {
    const src = read('src/app/main.jsx');
    const corr = src.indexOf('settingsModel.correctKeyOwners()');
    ok(corr > 0, '#quick 没有接上 correctKeyOwners');
    // 注释里也出现过这个字符串，取真正的调用点（最后一处）。
    ok(corr < src.lastIndexOf('AppQuick.boot();'), '纠正必须在 quick boot 之前进入路径');
    ok(/if \(typeof AppQuick !== 'undefined' && AppQuick\.isQuickMode\(\)\) \{\s*\n\s*AppQuick\.boot\(\);/.test(src),
      'MAIN_ONLY 的 quick 分叉形状被改坏了');
  });

  test('settings-view：手动保存 TTS/STT/notes key 走 saveModelKey 写 owner，仅切引擎下拉不改 owner（BEL-352）', () => {
    const src = read('src/app/settings-view.jsx');
    ok(/saveModelKey\(c, 'ttsApiKey', c\.ttsApiKey, \$\('tts-engine'\)\.value\)/.test(src),
      '手动 TTS key 没有写 ttsKeyOwner');
    ok(/saveModelKey\(c, 'sttApiKey', c\.sttApiKey, c\.sttEngine\)/.test(src),
      '手动 STT key 没有写 sttKeyOwner');
    ok(/saveModelKey\(cfgNow, 'apiKey', cfgNow\.apiKey, cfgNow\.provider\)/.test(src),
      'App notes 组手动 key 没有写 apiKeyOwner');
    ok(/saveNotesCfg\(\{\s*updateOwner:\s*false\s*\}\)/.test(src),
      'notes-provider 切换必须保持 updateOwner:false');
    ok(/saveSttCfg\(\{\s*updateOwner:\s*false\s*\}\)/.test(src),
      'stt-engine 切换必须保持 updateOwner:false');
  });

  test('content-main：非 bmg_ 的 legacy key 一律留空 owner，不再拿引擎猜', () => {
    const src = read('extension/content/content-main.js');
    const start = src.indexOf('if (settings.apiKeyOwner === undefined)');
    const end = src.indexOf('const cfg = {', start);
    ok(start > 0 && end > start, '找不到内容脚本的 owner 迁移块');
    const block = src.slice(start, end);
    ok(!/resolveProvider/.test(block), '迁移仍从 provider 推 owner（BEL-257 的 bug）');
    ok(/bmg_\/i\.test\(k\) \? 'grant' : ''/.test(block), '非 bmg_ 必须落空串');
  });
});
