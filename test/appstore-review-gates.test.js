// test/appstore-review-gates.test.js — App Store Review Guideline mechanical gates (pstack /correct).
//
// Prevents repeat rejections observed in 1.12.1 (Guideline 4), 1.24.0 iOS (Guideline 2.1(a) camera crash
// and Guideline 3.1.1 external API key purchase steering):
// 1. G1 (2.1(a) + Guideline 4): Any App UI `<input type="file">` accepting image MIME types or extensions
//    exposes iOS WKWebView's native "Take Photo" action, so `scripts/sync-app-assets.js` MUST declare
//    `NSCameraUsageDescription` (English default in `PLIST_KEYS`) AND localize every usage key across all
//    locales in `PLIST_L10N`.
// 2. G2 (3.1.1): App Store host sources (`src/app/`, `app/`) must not introduce external links steering users
//    to third-party commercial API key purchase/billing pages, and English UI copy must not describe external
//    API keys as unlocking paid features. Existing pre-PR-4 debt is ratcheted and expires on PR-4.
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const SYNC = require('../scripts/sync-app-assets.js');

const IMAGE_ACCEPT_RE = /(?:image\/|\.(?:png|jpe?g|webp|heic|heif|gif|bmp)\b)/i;
const FILE_INPUT_RE = /<input\b[^>]*\btype\s*=\s*["']file["'][^>]*>/gi;
const ACCEPT_ATTR_RE = /\baccept\s*=\s*["']([^"']+)["']/i;

const EXTERNAL_KEY_URL_RE = /(?:platform\.openai\.com\/api-keys|openrouter\.ai\/keys|console\.x\.ai|modelstudio\.console\.alibabacloud\.com|bailian\.console\.aliyun\.com|XAI_KEY_URL)/i;
const PAID_UNLOCK_COPY_RE = /\b(?:buy|purchase)\s+(?:an?\s+)?api\s+key\b|\bapi\s+keys?\s+to\s+unlock\s+paid\b|\bunlock\s+paid\s+functionalit/i;

// Zero legacy debt remaining after PR-4 removed all external third-party API key links from App host views.
const LEGACY_APP_KEY_LINK_ALLOWLIST = new Set();

function walkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(abs));
    else out.push(abs);
  }
  return out;
}

function stripComments(raw) {
  return raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function findImageFileInputs(files) {
  const hits = [];
  for (const { rel, text } of files) {
    const clean = stripComments(text);
    const matches = clean.match(FILE_INPUT_RE) || [];
    for (const tag of matches) {
      const m = tag.match(ACCEPT_ATTR_RE);
      if (m && IMAGE_ACCEPT_RE.test(m[1])) {
        hits.push({ rel, accept: m[1] });
      }
    }
  }
  return hits;
}

function auditCameraAndPermissionParity({ appFiles, plistKeys, plistL10nKeys, plistL10n, localeCount }) {
  const errors = [];
  const imageInputs = findImageFileInputs(appFiles);
  const keyMap = new Map(plistKeys.map((row) => [row.key, row]));

  if (imageInputs.length > 0) {
    const camRow = keyMap.get('NSCameraUsageDescription');
    if (!camRow) {
      errors.push(
        `App UI accepts images (${imageInputs.map((x) => x.rel).join(', ')}) which triggers iOS WKWebView "Take Photo", `
        + 'but NSCameraUsageDescription is missing from PLIST_KEYS in scripts/sync-app-assets.js.'
      );
    } else if (/[一-鿿]/.test(camRow.xml)) {
      errors.push('NSCameraUsageDescription default in scripts/sync-app-assets.js PLIST_KEYS must be English (Guideline 4).');
    }
    if (!plistL10nKeys.includes('NSCameraUsageDescription')) {
      errors.push('NSCameraUsageDescription must be included in PLIST_L10N_KEYS in scripts/sync-app-assets.js (13-locale parity).');
    }
  }

  for (const key of plistL10nKeys) {
    if (!keyMap.has(key)) {
      errors.push(`PLIST_L10N_KEYS declares ${key} but PLIST_KEYS in scripts/sync-app-assets.js does not emit it.`);
    }
  }

  const lprojs = Object.keys(plistL10n);
  if (lprojs.length !== localeCount) {
    errors.push(`PLIST_L10N has ${lprojs.length} locales, expected ${localeCount} to match extension/_locales.`);
  }
  for (const l of lprojs) {
    const rows = plistL10n[l];
    if (!Array.isArray(rows) || rows.length !== plistL10nKeys.length) {
      errors.push(`PLIST_L10N["${l}"] has ${rows ? rows.length : 0} entries, expected ${plistL10nKeys.length}.`);
      continue;
    }
    for (let i = 0; i < plistL10nKeys.length; i++) {
      if (typeof rows[i] !== 'string' || rows[i].trim().length < 10) {
        errors.push(`PLIST_L10N["${l}"][${i}] (${plistL10nKeys[i]}) is empty or too short.`);
      } else if (l !== 'en' && rows[i] === plistL10n.en[i]) {
        errors.push(`PLIST_L10N["${l}"][${i}] (${plistL10nKeys[i]}) is untranslated English (Guideline 4 risk).`);
      }
    }
  }
  return errors;
}

function auditAppExternalKeyLinks(appFiles, allowlist = LEGACY_APP_KEY_LINK_ALLOWLIST) {
  const violations = [];
  for (const { rel, text } of appFiles) {
    const clean = stripComments(text);
    const lines = clean.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(EXTERNAL_KEY_URL_RE);
      if (!m) continue;
      const sig = `${rel}:${m[0]}`;
      if (allowlist.has(sig)) continue;
      violations.push(
        `${rel}:${i + 1}: external API key URL reference (${m[0]}) violates App Store Guideline 3.1.1; `
        + 'remove external API key steering links from App Store host views.'
      );
    }
  }
  return violations;
}

function auditReviewCopy(messagesObj) {
  const violations = [];
  for (const [k, v] of Object.entries(messagesObj || {})) {
    const msg = String((v && v.message) || '');
    if (PAID_UNLOCK_COPY_RE.test(msg)) {
      violations.push(`extension/_locales/en/messages.json:${k}: copy "${msg}" triggers Guideline 3.1.1 paid-unlock framing.`);
    }
  }
  return violations;
}

describe('App Store Review mechanical gates (G1 2.1(a)/4 · G2 3.1.1)', () => {
  const appSourcePaths = [
    ...walkFiles(path.join(ROOT, 'src', 'app')),
    ...walkFiles(path.join(ROOT, 'app')),
  ].filter((p) => /\.(js|jsx|html)$/i.test(p)).sort();

  const appFiles = appSourcePaths.map((abs) => ({
    rel: path.relative(ROOT, abs),
    text: fs.readFileSync(abs, 'utf8'),
  }));
  const localeCount = fs.readdirSync(path.join(ROOT, 'extension', '_locales')).filter((d) => !d.startsWith('.')).length;

  test('G1: image-accepting App file inputs have English Info.plist + 13-locale NSCameraUsageDescription', () => {
    const inputs = findImageFileInputs(appFiles);
    ok(inputs.some((x) => x.rel === 'src/app/docs-view.jsx'), 'sanity: docs-view.jsx image input must be detected');
    const errs = auditCameraAndPermissionParity({
      appFiles,
      plistKeys: SYNC.PLIST_KEYS,
      plistL10nKeys: SYNC.PLIST_L10N_KEYS,
      plistL10n: SYNC.PLIST_L10N,
      localeCount,
    });
    eq(errs.join('\n'), '', errs.join('\n'));
  });

  test('G1 falsification: 1.24.0 real mistake (missing NSCameraUsageDescription) fails loudly', () => {
    const mutatedKeys = SYNC.PLIST_KEYS.filter((r) => r.key !== 'NSCameraUsageDescription');
    const mutatedL10nKeys = SYNC.PLIST_L10N_KEYS.filter((k) => k !== 'NSCameraUsageDescription');
    const mutatedL10n = Object.fromEntries(
      Object.entries(SYNC.PLIST_L10N).map(([l, rows]) => [l, rows.slice(0, mutatedL10nKeys.length)])
    );
    const errs = auditCameraAndPermissionParity({
      appFiles,
      plistKeys: mutatedKeys,
      plistL10nKeys: mutatedL10nKeys,
      plistL10n: mutatedL10n,
      localeCount,
    });
    ok(errs.some((e) => e.includes('NSCameraUsageDescription') && e.includes('scripts/sync-app-assets.js')),
      `expected actionable NSCameraUsageDescription error, got: ${errs.join(' | ')}`);
  });

  test('G2: App host sources introduce zero new third-party API key steering links', () => {
    const violations = auditAppExternalKeyLinks(appFiles);
    eq(violations.join('\n'), '', violations.join('\n'));
  });

  test('G2 falsification: adding a third-party API key link or paid-unlock copy fails loudly', () => {
    const linkErrs = auditAppExternalKeyLinks([
      { rel: 'src/app/new-card.jsx', text: 'const u = "https://platform.openai.com/api-keys"; openExternal(u);' },
    ], new Set());
    ok(linkErrs.length === 1 && linkErrs[0].includes('Guideline 3.1.1'), `expected 3.1.1 link violation, got: ${linkErrs}`);

    const copyErrs = auditReviewCopy({
      bad_key: { message: 'Buy an API key to unlock paid functionality.' },
    });
    ok(copyErrs.length === 1 && copyErrs[0].includes('Guideline 3.1.1'), `expected 3.1.1 copy violation, got: ${copyErrs}`);
  });

  test('G2: English locale carries zero direct 3.1.1 paid-unlock API key phrases', () => {
    const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', '_locales', 'en', 'messages.json'), 'utf8'));
    const violations = auditReviewCopy(en);
    eq(violations.join('\n'), '', violations.join('\n'));
  });

  test('G3 (BEL-519): App Store hosted-only native allowlists drop all third-party key consoles and MaaS hosts', () => {
    const hostedOpen = SYNC.openUrlHosts('global', { hostedOnly: true });
    eq(JSON.stringify(hostedOpen), JSON.stringify(['belliedmonkey.cc', 'belliedmonkey.com', 'apps.apple.com', 'github.com']));
    const directOpen = SYNC.openUrlHosts('global');
    ok(directOpen.includes('platform.openai.com'), 'direct/non-hosted global build must keep existing keyUrl hosts');

    const hostedHttp = SYNC.httpAllowlist('global', { hostedOnly: true });
    ok(!hostedHttp.some((r) => r.host === 'maas.qwencloudapi.com'),
      'hosted-only native HTTP allowlist must omit maas.qwencloudapi.com');
    const directHttp = SYNC.httpAllowlist('global');
    ok(directHttp.some((r) => r.host === 'maas.qwencloudapi.com'),
      'direct global build must keep maas.qwencloudapi.com');
  });

  test('G3 (BEL-519): App Store hosted-only build artifacts strip Google, all third-party API key engines, and Grok STT', () => {
    const distAppStore = path.join(ROOT, 'dist-appstore');
    const distAppAppStore = path.join(ROOT, 'dist-app-appstore');
    if (!fs.existsSync(path.join(distAppStore, 'content', 'providers.gen.js'))) {
      // Allow pure-logic runs without prior `--appstore` build by verifying build.js flag contract + runtime modules.
      const buildSrc = fs.readFileSync(path.join(ROOT, 'build.js'), 'utf8');
      ok(buildSrc.includes("argv.includes('--appstore')"), 'build.js must support --appstore flag');
      ok(buildSrc.includes('window.MT_HOSTED_ONLY'), 'build.js must emit window.MT_HOSTED_ONLY');
      return;
    }
    const vm = require('vm');
    const pCtx = { window: {} };
    vm.runInNewContext(fs.readFileSync(path.join(distAppStore, 'content', 'providers.gen.js'), 'utf8'), pCtx);
    eq(pCtx.window.MT_HOSTED_ONLY, true, 'dist-appstore MT_HOSTED_ONLY must be true');
    eq(JSON.stringify((pCtx.window.MT_PROVIDERS || []).map((p) => p.id)), JSON.stringify(['grant']));
    eq((pCtx.window.MT_RECOMMENDED_HOSTS || []).length, 0);
    eq((pCtx.window.MT_MODEL_PARAMS || []).length, 0);

    const tCtx = { window: {} };
    vm.runInNewContext(fs.readFileSync(path.join(distAppStore, 'content', 'tts.gen.js'), 'utf8'), tCtx);
    eq(JSON.stringify((tCtx.window.MT_TTS_ENGINES || []).map((e) => e.id)), JSON.stringify(['browser', 'device', 'grant_speech']));

    const sCtx = { window: {} };
    vm.runInNewContext(fs.readFileSync(path.join(distAppStore, 'content', 'stt.gen.js'), 'utf8'), sCtx);
    eq(JSON.stringify((sCtx.window.MT_STT_ENGINES || []).map((e) => e.id)), JSON.stringify(['grant_stt']));

    const bg = fs.readFileSync(path.join(distAppStore, 'background.js'), 'utf8');
    ok(/provider:\s*'grant'/.test(bg), 'dist-appstore/background.js default provider must be grant');

    const appScript = fs.readFileSync(path.join(distAppAppStore, 'Script.js'), 'utf8');
    ok(appScript.includes('window.MT_HOSTED_ONLY = true;'), 'dist-app-appstore/Script.js must declare MT_HOSTED_ONLY = true');
    ok(!/api\.x\.ai|grok-stt-start/i.test(appScript), 'dist-app-appstore/Script.js must peel Grok STT');

    const extCopy = JSON.parse(fs.readFileSync(path.join(distAppAppStore, 'ExtCopy.json'), 'utf8'));
    for (const [lang, rows] of Object.entries(extCopy)) {
      for (const k of ['grant_err_exhausted', 'grant_err_unavailable', 'grant_err_misconfigured']) {
        ok(!/api\s*key|自己的\s*key|自有.*key/i.test(rows[k] || ''),
          `dist-app-appstore/ExtCopy.json[${lang}].${k} must not steer users to third-party API keys: "${rows[k]}"`);
      }
    }
  });

  test('G3 (BEL-519): hosted-only runtime suppresses BYOK links/copy and auto-resolves legacy Google/DeepSeek to grant', () => {
    const { loadSrc, loadModule } = require('./harness');
    const hostedProviders = [{
      id: 'grant', type: 'chat-compat', grantOnly: true, needsKey: true,
      defaultEndpoint: 'https://example.invalid/functions/v1/bt-relay/chat/completions',
      defaultModel: 'qwen3.8-flash',
    }];
    const engEnv = loadModule('content/engine-state.js', {
      window: { MT_PROVIDERS: hostedProviders, MT_HOSTED_ONLY: true },
    });
    eq(engEnv.EngineState.resolve('google'), 'grant', 'legacy google must resolve to grant');
    eq(engEnv.EngineState.resolve('deepseek'), 'grant', 'legacy deepseek must resolve to grant');

    const notesEnv = loadModule('learn/notes.js', {
      window: { MT_PROVIDERS: hostedProviders, MT_HOSTED_ONLY: true },
    });
    const cfg = notesEnv.LearnNotes.resolveConfig({
      provider: 'grant', apiKey: 'bmg_test',
      notesProvider: 'deepseek', notesApiKey: 'sk-old',
    });
    eq(cfg.provider, 'grant', 'hosted-only LearnNotes must ignore legacy third-party notesProvider');

    const grantCtx = loadSrc('src/shared/grant.js', 'LearnGrant', {
      window: {
        MT_HOST: 'app',
        MT_HOSTED_ONLY: true,
        MT_GRANT: { enabled: true, limitUsd: 0.2, vendorLabel: 'Qwen' },
        MT_PROVIDERS: hostedProviders,
      },
    });
    const grantMod = grantCtx.LearnGrant;
    const t = (_k, fb) => fb;
    for (const st of ['active', 'low', 'exhausted', 'unavailable']) {
      const card = grantMod.cardFor(st, { t, hostedOnly: true, balance: { limitUsd: 0.2, spentUsd: st === 'exhausted' ? 0.2 : 0.05 } });
      ok(card, `cardFor(${st}) must return a card`);
      ok(!(card.links || []).some((l) => l.id === 'byo'), `cardFor(${st}) must omit byo link in hostedOnly`);
      ok(!/API Key|自己的\s*key/i.test(card.body || ''), `cardFor(${st}) body must not mention own API key: ${card.body}`);
    }
    const failPool = grantMod.grantFailureView({ code: 'unavailable', status: 503, poolEmpty: true }, t, { hostedOnly: true });
    ok(!/自己的\s*key|API Key/i.test(failPool.copy), `grantFailureView(poolEmpty) must not mention own key: ${failPool.copy}`);
  });

  test('G4 (BEL-523): Chrome Web Extension keeps full BYOK, Safari/App/DMG have zero BYOK backdoors, and agent/credentials.js has zero BYOK paths', () => {
    const vm = require('vm');

    // 1. Chrome Web Extension (dist/) preserves MT_HOSTED_ONLY === false + full BYOK providers
    const distProviders = path.join(ROOT, 'dist', 'content', 'providers.gen.js');
    if (fs.existsSync(distProviders)) {
      const cCtx = { window: {} };
      vm.runInNewContext(fs.readFileSync(distProviders, 'utf8'), cCtx);
      eq(cCtx.window.MT_HOSTED_ONLY, false, 'dist/ (Chrome Web Extension) MT_HOSTED_ONLY must stay false');
      const ids = (cCtx.window.MT_PROVIDERS || []).map((p) => p.id);
      for (const reqId of ['google', 'openai', 'deepseek', 'custom_chat', 'grant']) {
        ok(ids.includes(reqId), `dist/ (Chrome Web Extension) must keep BYOK provider ${reqId}`);
      }
      ok((cCtx.window.MT_RECOMMENDED_HOSTS || []).length > 0, 'dist/ must keep MT_RECOMMENDED_HOSTS');
      ok((cCtx.window.MT_MODEL_PARAMS || []).length > 0, 'dist/ must keep MT_MODEL_PARAMS');
    }

    // 2. Safari + Intl/China iOS/macOS App (including build-mac-dmg.js) have zero BYOK backdoors
    const safariSh = fs.readFileSync(path.join(ROOT, 'build-safari.sh'), 'utf8');
    const dmgJs = fs.readFileSync(path.join(ROOT, 'scripts', 'build-mac-dmg.js'), 'utf8');
    ok(!/MT_DIRECT_MACOS/.test(safariSh), 'build-safari.sh must not keep MT_DIRECT_MACOS BYOK backdoor');
    ok(!/MT_DIRECT_MACOS/.test(dmgJs), 'scripts/build-mac-dmg.js must not set MT_DIRECT_MACOS BYOK backdoor');
    ok(!/MT_CHINA_HOSTED_ONLY/.test(safariSh), 'build-safari.sh must unconditionally build China Safari/App hosted-only (no BYOK fallback)');
    ok(safariSh.includes('BUILD_CMD="node build.js --flavor china --hosted-only"'),
      'build-safari.sh china branch must build --flavor china --hosted-only');
    ok(safariSh.includes('DIST="$(pwd)/dist-china-appstore"'),
      'build-safari.sh china branch must point DIST at dist-china-appstore');
    eq(SYNC.appSrcDir('safari-project', true), 'dist-app-appstore', 'sync-app-assets must keep safari-project on dist-app-appstore even with --direct-macos');
    eq(SYNC.appSrcDir('safari-project', false), 'dist-app-appstore');
    eq(SYNC.appSrcDir('safari-project-china', false), 'dist-app-china-appstore',
      'sync-app-assets must point safari-project-china at hosted-only dist-app-china-appstore');

    // 3. China flavor compile-time hosted-only switch wired in build.js (while China Chrome ext keeps BYOK in dist-china/)
    const buildSrc = fs.readFileSync(path.join(ROOT, 'build.js'), 'utf8');
    ok(buildSrc.includes("argv.includes('--hosted-only')"), 'build.js must support --hosted-only for --flavor china');
    ok(buildSrc.includes('MT_CHINA_HOSTED_ONLY'), 'build.js must support MT_CHINA_HOSTED_ONLY env switch');
    ok(buildSrc.includes("'dist-china-appstore'"), 'build.js must emit China hosted-only ext into dist-china-appstore');
    ok(buildSrc.includes("'dist-app-china-appstore'"), 'build.js must emit China hosted-only app into dist-app-china-appstore');

    // 4. agent/credentials.js has 0 OPENAI_API_KEY / DEEPSEEK_API_KEY / byok paths
    const credPath = path.join(ROOT, 'agent', 'credentials.js');
    const credSrc = fs.readFileSync(credPath, 'utf8');
    ok(!/OPENAI_API_KEY|DEEPSEEK_API_KEY|OPENAI_ACCESS_TOKEN|CODEX_ACCESS_TOKEN|CODEX_API_KEY|DEEPSEEK_AUTH_TOKEN|\bbyok\b/i.test(credSrc),
      'agent/credentials.js must have zero OPENAI_API_KEY / DEEPSEEK_API_KEY / byok paths');
    const creds = require('../agent/credentials.js');
    eq(creds.resolveCredential({
      env: { OPENAI_API_KEY: 'sk-1', DEEPSEEK_API_KEY: 'sk-2', OPENAI_ACCESS_TOKEN: 'tok-3' },
      readiness: { byok: true, engine: true, grant: false },
    }).kind, 'none');
    eq(creds.resolveCredential({ readiness: { grant: true } }).kind, 'grant');
    eq(creds.runsWithoutAccount({ kind: 'grant' }), false);
  });

  test('G5 (BEL-523): China App + Safari hosted-only strips all BYOK & third-party key hosts while China Chrome extension keeps BYOK', () => {
    const vm = require('vm');
    const { loadSrc } = require('./harness');

    // 1. Native allowlists for China hosted-only drop all third-party key consoles (including Aliyun Bailian) and MaaS hosts
    const cnHostedOpen = SYNC.openUrlHosts('china', { hostedOnly: true });
    eq(JSON.stringify(cnHostedOpen), JSON.stringify(['belliedmonkey.cc', 'belliedmonkey.com', 'apps.apple.com', 'github.com']));
    const cnDirectOpen = SYNC.openUrlHosts('china');
    ok(cnDirectOpen.includes('bailian.console.aliyun.com'), 'non-hosted china registry still carries bailian keyUrl for Chrome ext');
    const cnHostedHttp = SYNC.httpAllowlist('china', { hostedOnly: true });
    ok(!cnHostedHttp.some((r) => r.host === 'maas.qwencloudapi.com'), 'china hosted-only HTTP allowlist must omit maas.qwencloudapi.com');

    // 2. Safari manifest pbxproj patcher recognizes dist-china-appstore/manifest.json
    const pbx = '/* manifest.json */ = {isa = PBXFileReference; lastKnownFileType = text.json; path = "../../../dist-china-appstore/manifest.json"; sourceTree = "<group>"; };';
    const patched = SYNC.patchPbxprojSafariManifest(pbx);
    ok(!/^✗/.test(patched.note), `patchPbxprojSafariManifest must accept dist-china-appstore: ${patched.note}`);
    ok(patched.pbx.includes('path = manifest.json;'), 'patchPbxprojSafariManifest must repoint to local manifest.json');

    // 3. officialCard (legacy Aliyun BYOK onboarding) is suppressed when hostedOnly === true
    const grantCtx = loadSrc('src/shared/grant.js', 'LearnGrant', {
      window: {
        MT_HOST: 'app',
        MT_FLAVOR: 'china',
        MT_HOSTED_ONLY: true,
        MT_GRANT: null,
        MT_PROVIDERS: [],
      },
    });
    eq(grantCtx.LearnGrant.officialCard({
      t: (_k, fb) => fb,
      flavor: 'china',
      keyUrl: 'https://bailian.console.aliyun.com/cn-beijing?tab=model#/api-key',
      hostedOnly: true,
    }), null, 'officialCard must return null in China hosted-only builds');

    // 4. China Chrome Web Extension (dist-china/, when present) preserves BYOK
    const distChinaProviders = path.join(ROOT, 'dist-china', 'content', 'providers.gen.js');
    if (fs.existsSync(distChinaProviders)) {
      const cCtx = { window: {} };
      vm.runInNewContext(fs.readFileSync(distChinaProviders, 'utf8'), cCtx);
      eq(cCtx.window.MT_HOSTED_ONLY, false, 'dist-china/ (China Chrome Web Extension) MT_HOSTED_ONLY must stay false');
      const ids = (cCtx.window.MT_PROVIDERS || []).map((p) => p.id);
      for (const reqId of ['deepseek', 'glm', 'qwen', 'custom_chat', 'grant']) {
        ok(ids.includes(reqId), `dist-china/ (China Chrome Web Extension) must keep domestic BYOK provider ${reqId}`);
      }
    }

    // 5. China App Store hosted-only artifacts (dist-china-appstore/ + dist-app-china-appstore/, when present)
    const distCnAppStore = path.join(ROOT, 'dist-china-appstore');
    const distAppCnAppStore = path.join(ROOT, 'dist-app-china-appstore');
    if (fs.existsSync(path.join(distCnAppStore, 'content', 'providers.gen.js'))) {
      const pCtx = { window: {} };
      vm.runInNewContext(fs.readFileSync(path.join(distCnAppStore, 'content', 'providers.gen.js'), 'utf8'), pCtx);
      eq(pCtx.window.MT_FLAVOR, 'china', 'dist-china-appstore MT_FLAVOR must be china');
      eq(pCtx.window.MT_HOSTED_ONLY, true, 'dist-china-appstore MT_HOSTED_ONLY must be true');
      eq(JSON.stringify((pCtx.window.MT_PROVIDERS || []).map((p) => p.id)), JSON.stringify(['grant']));
      eq((pCtx.window.MT_RECOMMENDED_HOSTS || []).length, 0);
      eq((pCtx.window.MT_MODEL_PARAMS || []).length, 0);
      ok(pCtx.window.MT_GRANT && /\/functions\/v1\/bt-iap-verify$/.test(pCtx.window.MT_GRANT.iapVerifyUrl || ''),
        'dist-china-appstore MT_GRANT.iapVerifyUrl must point at China backend bt-iap-verify');
      ok(!/supabase\.co/i.test(pCtx.window.MT_GRANT.iapVerifyUrl || ''),
        'dist-china-appstore MT_GRANT.iapVerifyUrl must never point at *.supabase.co');

      const tCtx = { window: {} };
      vm.runInNewContext(fs.readFileSync(path.join(distCnAppStore, 'content', 'tts.gen.js'), 'utf8'), tCtx);
      eq(JSON.stringify((tCtx.window.MT_TTS_ENGINES || []).map((e) => e.id)), JSON.stringify(['browser', 'device']));

      const sCtx = { window: {} };
      vm.runInNewContext(fs.readFileSync(path.join(distCnAppStore, 'content', 'stt.gen.js'), 'utf8'), sCtx);
      eq(JSON.stringify((sCtx.window.MT_STT_ENGINES || []).map((e) => e.id)), JSON.stringify([]));

      const bg = fs.readFileSync(path.join(distCnAppStore, 'background.js'), 'utf8');
      ok(/provider:\s*'grant'/.test(bg), 'dist-china-appstore/background.js default provider must be grant');

      const appScript = fs.readFileSync(path.join(distAppCnAppStore, 'Script.js'), 'utf8');
      ok(appScript.includes('window.MT_HOSTED_ONLY = true;'), 'dist-app-china-appstore/Script.js must declare MT_HOSTED_ONLY = true');
      ok(appScript.includes('window.MT_FLAVOR = "china";'), 'dist-app-china-appstore/Script.js must declare MT_FLAVOR = "china"');
      ok(!/bailian\.console\.aliyun\.com|modelstudio\.console\.alibabacloud\.com|api\.x\.ai|grok-stt-start/i.test(appScript),
        'dist-app-china-appstore/Script.js must carry zero BYOK console URLs or Grok STT');
      ok(!/[a-z0-9-]+\.supabase\.co/i.test(stripComments(appScript)),
        'dist-app-china-appstore/Script.js must carry zero *.supabase.co hosts');

      const extCopy = JSON.parse(fs.readFileSync(path.join(distAppCnAppStore, 'ExtCopy.json'), 'utf8'));
      for (const [lang, rows] of Object.entries(extCopy)) {
        for (const k of ['grant_err_exhausted', 'grant_err_unavailable', 'grant_err_misconfigured']) {
          ok(!/api\s*key|自己的\s*key|自有.*key/i.test(rows[k] || ''),
            `dist-app-china-appstore/ExtCopy.json[${lang}].${k} must not steer users to third-party API keys: "${rows[k]}"`);
        }
      }
    }
  });
});
