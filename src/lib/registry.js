// lib/registry.js — the ONLY place in src/ that touches the window.MT_* globals.
//
// The generated registries (providers.gen.js, langs.gen.js, palette.gen.js,
// i18n-messages.js, MT_MODEL_PARAMS inside providers.gen.js) stay standalone
// <script> tags — domain-design §10.7: they are build output shared with every
// non-React consumer, and bundling them would fork the registry the one-registry
// rule exists to prevent. src/ code reaches them through the getters below, and
// test/src-boundaries.test.js fails the build if `MT_` appears anywhere else in
// src/. Getters read through at call time on purpose: script order puts the gen
// files first, but a getter that snapshots at load would turn that order
// guarantee into a load-time crash instead of a clean undefined.

// src/ is ESM at source level and ships bundled to IIFE (build/run-esbuild.js) —
// the source files are never loaded raw by a page, unlike the extension's IIFE
// scripts. test/harness.js loadSrc() bundles them the same way the build does.

const Registry = (() => {
  const g = () => (typeof window !== 'undefined' ? window : globalThis);

  // Raw read, for names not worth a named accessor. Returns undefined when the
  // registry is absent (china flavor, stripped page) — callers fall back.
  function get(name) { return g()[name]; }

  const providers = () => get('MT_PROVIDERS') || [];
  const palette = () => get('MT_PALETTE') || {};
  const langs = () => get('MT_LANGS') || [];
  const messages = () => get('MT_I18N_MESSAGES') || {};
  const modelParams = () => get('MT_MODEL_PARAMS') || {};
  const version = () => get('MT_VERSION') || '';
  // 免费额度规格（providers.gen.js 顺带发射，§8.10）；null = 本版没有额度（中国版）。
  const grant = () => get('MT_GRANT') || null;
  // 转写引擎注册表（stt.gen.js，中国版生成物无品牌词）；[] = 没加载，调用方收起那一节。
  const sttEngines = () => get('MT_STT_ENGINES') || [];
  // 语音引擎注册表（tts.gen.js）—— 与 sttEngines 同形同理由。
  const ttsEngines = () => get('MT_TTS_ENGINES') || [];
  // 同步后端开关（backend.config.js，var 挂 window）。null = 中国版没有后端 —— 心跳的
  // 守卫读它，而不是让 src/ 直接摸 MT_BACKEND（src-boundaries 门）。
  const backend = () => get('MT_BACKEND') || null;
  // 构建期 flavor 名。原样透传不兜底：onboard 把它喂给 renderGrant，与旧版传
  // window.MT_FLAVOR 的 undefined 语义逐字相同（grant.js 自己决定 undefined 走哪张卡）。
  const flavor = () => get('MT_FLAVOR');
  // BEL-519: 国际版 App Store 严格 3.1.1 托管模式（由 `node build.js --appstore` 编译期写入）。
  // true 时：仅官方免费额度 + Apple IAP 加油包 + 本机端侧 ASR/TTS；零第三方 API Key、零 Google 翻译。
  const hostedOnly = () => get('MT_HOSTED_ONLY') === true;
  // 遥测开关。两个 flavor 在 MT_TELEMETRY 有 URL 时都亮（BEL-135）；null 才藏。
  // !! 归一 —— src/ 的字符串字面量过不了 src-boundaries 的 MT_ 门，收口在这里。
  const telemetryEnabled = () => !!get('MT_TELEMETRY');
  // 完整遥测规格（事件/属性白名单）。telemetry-session.js 要给共用模块的事件补
  // launch_id，必须读 `spec.events` —— 但 src/ 的 MT_ 门禁只许本文件出现那个名字。
  const telemetrySpec = () => get('MT_TELEMETRY') || null;
  // 「会发送什么」链到隐私 #usage。中国版去 .com，国际版去 .cc。path 不变。
  const telemetryPrivacyUrl = () => (flavor() === 'china'
    ? 'https://belliedmonkey.com/privacy.html#usage'
    : 'https://belliedmonkey.cc/privacy.html#usage');
  // 一键配置的推荐平台序（providers.gen.js 顺带发射）：platforms() 按它把推荐平台排前。
  const recommendedHosts = () => get('MT_RECOMMENDED_HOSTS') || [];
  // 目标语言的默认值（langs.gen.js 发射）。tryUrl() 认不出 targetLang 时拿它兜底。
  const defaultTargetLang = () => get('MT_DEFAULT_TARGET_LANG') || '';
  const host = () => get('MT_HOST') || '';

  return { get, providers, palette, langs, messages, modelParams, version,
    grant, sttEngines, ttsEngines, backend, flavor, hostedOnly, telemetryEnabled, telemetrySpec,
    telemetryPrivacyUrl, recommendedHosts, defaultTargetLang, host };
})();

export default Registry;
