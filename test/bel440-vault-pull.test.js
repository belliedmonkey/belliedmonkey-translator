// test/bel440-vault-pull.test.js — BEL-440 (W2): App ↔ Safari Web Extension MTVault 桥接合约。
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq } = require('./harness');
const {
  patchSafariHandlerSwift,
  patchSafariManifestJson,
  patchPbxprojSafariManifest,
} = require('../scripts/sync-app-assets.js');

const ROOT = path.join(__dirname, '..');

async function loadVaultPull() {
  const modUrl = 'file://' + path.join(ROOT, 'src', 'lib', 'vault-pull.js') + '?t=' + Date.now();
  return (await import(modUrl)).default;
}

const PROVIDERS = [
  { id: 'google', needsKey: false, defaultModel: '' },
  { id: 'deepseek', needsKey: true, defaultModel: 'deepseek-chat' },
  { id: 'grant', needsKey: true, grantOnly: true, defaultModel: 'qwen3.8-flash' },
];

describe('BEL-440 W2: src/lib/vault-pull.js 四条不变量', () => {
  test('bmg_ 免费额度快照正确水合（provider=grant, apiKeyOwner=grant, engineChosen=true）', async () => {
    const V = await loadVaultPull();
    const writes = [];
    const res = await V.hydrate({
      providers: PROVIDERS,
      readSettings: async () => ({ provider: 'google', apiKey: '', engineChosen: false }),
      writeSettings: async (p) => { writes.push(p); return true; },
      sendNative: async () => ({
        ok: true,
        empty: false,
        nonSecret: { provider: 'grant', model: 'qwen3.8-flash', grantTail: 'aaaa1111', targetLang: 'en' },
        secret: { apiKey: 'bmg_aaaa1111' },
      }),
      now: () => 1700000000000,
    });
    eq(res.hydrated, true);
    eq(res.provider, 'grant');
    eq(writes.length, 1);
    eq(writes[0].provider, 'grant');
    eq(writes[0].apiKey, 'bmg_aaaa1111');
    eq(writes[0].apiKeyOwner, 'grant');
    eq(writes[0].engineChosen, true);
    eq(writes[0].grantTail, 'aaaa1111');
    eq(writes[0].targetLang, 'en');
    eq(writes[0].vaultSource, 'app');
  });

  test('BYOK 快照水合遵循 BEL-266（apiKeyOwner 留空，保留 baseUrl / model）', async () => {
    const V = await loadVaultPull();
    const patch = V.buildPatch(
      {
        ok: true,
        empty: false,
        nonSecret: { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/chat/completions', model: 'deepseek-chat' },
        secret: { apiKey: 'sk-user-byok-123' },
      },
      { provider: 'google', apiKey: '', engineChosen: false },
      { providers: PROVIDERS, now: () => 100 },
    );
    eq(patch.provider, 'deepseek');
    eq(patch.apiKey, 'sk-user-byok-123');
    eq(patch.apiKeyOwner, '');
    eq(patch.apiBaseUrl, 'https://api.deepseek.com/chat/completions');
    eq(patch.apiModel, 'deepseek-chat');
    eq(patch.engineChosen, true);
  });

  test('不变量 1：已有用户手动配置时自动水合绝不覆盖；force=true 时才覆盖', async () => {
    const V = await loadVaultPull();
    const snap = {
      ok: true,
      empty: false,
      nonSecret: { provider: 'grant', model: 'qwen3.8-flash' },
      secret: { apiKey: 'bmg_from_app_99998888' },
    };
    const curByok = { provider: 'deepseek', apiKey: 'sk-existing', engineChosen: true };
    eq(V.buildPatch(snap, curByok, { providers: PROVIDERS }), null, '已有 BYOK 时不该被自动覆盖');
    const curFree = { provider: 'google', apiKey: '', engineChosen: true };
    eq(V.buildPatch(snap, curFree, { providers: PROVIDERS }), null, '主动选过免费引擎时也不该被自动覆盖');
    const forced = V.buildPatch(snap, curByok, { providers: PROVIDERS, force: true });
    ok(forced && forced.provider === 'grant' && forced.apiKey === 'bmg_from_app_99998888', '手动同步 force=true 应覆盖');
  });

  test('过期或未知引擎 id 拒收，不静默回落', async () => {
    const V = await loadVaultPull();
    const patch = V.buildPatch(
      { ok: true, empty: false, nonSecret: { provider: 'ghost_engine' }, secret: { apiKey: 'sk-1' } },
      { provider: 'google', apiKey: '', engineChosen: false },
      { providers: PROVIDERS },
    );
    eq(patch, null);
  });

  test('冷启动首调失败时自动退避重试 1 次并成功', async () => {
    const V = await loadVaultPull();
    let calls = 0;
    const res = await V.pullNative({
      retryDelayMs: 5,
      sendNative: async () => {
        calls += 1;
        if (calls === 1) throw new Error('cold_start_timeout');
        return { ok: true, empty: false, nonSecret: { provider: 'grant' }, secret: { apiKey: 'bmg_bbbb2222' } };
      },
    });
    eq(calls, 2);
    eq(res.ok, true);
    eq(res.empty, false);
  });

  test('不变量 3：401/403 自愈 —— 原生返回 empty=true 时清空本地过期 bmg_ 令牌', async () => {
    const V = await loadVaultPull();
    const writes = [];
    const r = await V.reconcileGrantAuthError({
      readSettings: async () => ({ provider: 'grant', apiKey: 'bmg_cccc3333', engineChosen: true }),
      writeSettings: async (p) => { writes.push(p); return true; },
      sendNative: async () => ({ ok: true, empty: true }),
      now: () => 200,
    });
    eq(r.action, 'cleared');
    eq(writes.length, 1);
    eq(writes[0].apiKey, '');
    eq(writes[0].apiKeyOwner, '');
    eq(writes[0].grantTail, '');
    eq(writes[0].engineChosen, false);
  });
});

describe('BEL-440 W2: Safari 原生补丁与权限隔离门禁', () => {
  test('源码 extension/manifest.json 绝不含 nativeMessaging（仅 Safari 工程产物注入）', () => {
    const raw = fs.readFileSync(path.join(ROOT, 'extension', 'manifest.json'), 'utf8');
    const m = JSON.parse(raw);
    ok(!(m.permissions || []).includes('nativeMessaging'), 'Chrome/Firefox 源 manifest 不得带 nativeMessaging');
    const patched = patchSafariManifestJson(raw);
    ok(patched.note.includes('added'), patched.note);
    const pm = JSON.parse(patched.json);
    ok(pm.permissions.includes('nativeMessaging'), 'Safari manifest 产物必须含 nativeMessaging');
    const twice = patchSafariManifestJson(patched.json);
    eq(twice.json, patched.json, '幂等');
    const pbxSample = '\t\t043D7D3330D4C0150097B3E3 /* manifest.json */ = {isa = PBXFileReference; lastKnownFileType = text.json; name = manifest.json; path = ../../../dist/manifest.json; sourceTree = "<group>"; };';
    const pr1 = patchPbxprojSafariManifest(pbxSample);
    ok(pr1.pbx.includes('path = manifest.json;') && !pr1.pbx.includes('../../../dist/manifest.json'), 'pbxproj 应将 manifest.json 指向 Shared (Extension)/manifest.json');
    const pr2 = patchPbxprojSafariManifest(pr1.pbx);
    eq(pr2.pbx, pr1.pbx, 'pbxproj manifest 补丁必须幂等');
    ok(/^✗/.test(patchPbxprojSafariManifest('empty').note), '缺失 manifest 引用时必须响亮报错');
  });

  test('patchSafariHandlerSwift 注入单源 VaultNames + MTSafariVault 并幂等', () => {
    const tpl = [
      'import SafariServices',
      'import os.log',
      '',
      'class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {',
      '    func beginRequest(with context: NSExtensionContext) {',
      '        let item = context.inputItems.first as? NSExtensionItem',
      '        let message = item?.userInfo?[SFExtensionMessageKey]',
      '        os_log(.default, "Received message from browser.runtime.sendNativeMessage: %@", String(describing: message))',
      '    }',
      '}',
    ].join('\n');
    const r1 = patchSafariHandlerSwift(tpl);
    ok(!/^✗/.test(r1.note), r1.note);
    ok(r1.swift.includes('enum MTVaultNames'), '应嵌入单源 MTVaultNames');
    ok(r1.swift.includes('enum MTSafariVault'), '应嵌入 MTSafariVault');
    ok(r1.swift.includes('MTSafariVault.handle(message)'), '应拦截 vault-pull');
    const r2 = patchSafariHandlerSwift(r1.swift);
    eq(r2.swift, r1.swift, '再次运行必须幂等');
  });

  test('VaultNames.swift 在 macOS 启用 Data Protection Keychain 与 TeamIdentifierPrefix App Group', () => {
    const src = fs.readFileSync(path.join(ROOT, 'app', 'native', 'translate-ext', 'VaultNames.swift'), 'utf8');
    ok(src.includes('kSecUseDataProtectionKeychain'), 'macOS 共享 Keychain 必须启用 Data Protection Keychain');
    ok(src.includes('teamPrefix()'), 'macOS App Group 必须拼入 Team ID 前缀');
  });

  test('内容脚本严禁直接调用 sendNativeMessage', () => {
    const cm = fs.readFileSync(path.join(ROOT, 'extension', 'content', 'content-main.js'), 'utf8');
    ok(!cm.includes('sendNativeMessage'), 'content-main.js 不得直接调 sendNativeMessage');
    ok(cm.includes('dataset.mtReady'), 'content-main.js 需向自家官网 /setup.html 暴露 dataset.mtReady');
  });

  test('BEL-446 W5.1：VaultPull.hydrate() 按结局发 vault_pull{ok|empty|err}，已配置或无原生桥不发', async () => {
    const V = await loadVaultPull();
    const events = [];
    const track = (name, props) => events.push({ name, props });
    const providers = [{ id: 'grant', needsKey: true }, { id: 'deepseek', needsKey: true }];
    const emptySettings = () => Promise.resolve({ provider: 'deepseek', apiKey: '', engineChosen: false });
    const configuredSettings = () => Promise.resolve({ provider: 'deepseek', apiKey: 'sk-user', engineChosen: true });
    const noopWrite = () => Promise.resolve();

    // 1) 已配置 → 不发 vault_pull
    const r0 = await V.hydrate({ readSettings: configuredSettings, writeSettings: noopWrite, providers, sendNative: async () => ({ ok: true, empty: true }), track, retryDelayMs: 0 });
    eq(r0.reason, 'already_configured');
    eq(events.length, 0, 'already_configured 不得发 vault_pull');

    // 2) 原生桥不可用 → 不发 vault_pull
    const rUnavail = await V.hydrate({ readSettings: emptySettings, writeSettings: noopWrite, providers, track, retryDelayMs: 0 });
    eq(rUnavail.reason, 'native_unavailable');
    eq(events.length, 0, 'native_unavailable 不得发 vault_pull');

    // 3) empty → vault_pull{result:'empty'}
    const rEmpty = await V.hydrate({ readSettings: emptySettings, writeSettings: noopWrite, providers, sendNative: async () => ({ ok: true, empty: true }), track, retryDelayMs: 0 });
    eq(rEmpty.reason, 'empty');
    eq(events.length, 1);
    eq(events[0].name, 'vault_pull');
    eq(events[0].props.result, 'empty');

    // 4) native_err → vault_pull{result:'err'}
    const rErr = await V.hydrate({ readSettings: emptySettings, writeSettings: noopWrite, providers, sendNative: async () => ({ ok: false, code: 'bridge_down' }), track, retryDelayMs: 0 });
    eq(rErr.ok, false);
    eq(events.length, 2);
    eq(events[1].props.result, 'err');

    // 5) invalid_snapshot (!patch) → vault_pull{result:'err'}
    const rBad = await V.hydrate({
      readSettings: emptySettings,
      writeSettings: noopWrite,
      providers,
      sendNative: async () => ({ ok: true, empty: false, nonSecret: { provider: 'unknown_vendor' }, secret: { apiKey: '' } }),
      track,
      retryDelayMs: 0,
    });
    eq(rBad.reason, 'invalid_snapshot');
    eq(events.length, 3);
    eq(events[2].props.result, 'err');

    // 6) ok → vault_pull{result:'ok'}
    const written = [];
    const rOk = await V.hydrate({
      readSettings: emptySettings,
      writeSettings: async (p) => { written.push(p); },
      providers,
      sendNative: async () => ({
        ok: true,
        empty: false,
        nonSecret: { provider: 'grant', model: 'qwen3.8-flash', grantTail: '12345678' },
        secret: { apiKey: 'bmg_test_12345678' },
      }),
      track,
      retryDelayMs: 0,
    });
    eq(rOk.hydrated, true);
    eq(written.length, 1);
    eq(events.length, 4);
    eq(events[3].name, 'vault_pull');
    eq(events[3].props.result, 'ok');
  });
});
