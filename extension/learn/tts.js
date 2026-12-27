// learn/tts.js — speech synthesis for the learning layer (记忆层).
// Engine registry: build/tts.config.js → content/tts.gen.js (window.MT_TTS_ENGINES).
// Interaction rules: docs/interaction-spec.md 「复习 / Review」→ 语音.
//
// Two engine formats, and the difference between them is load-bearing:
//
//   'browser'        the platform's own speechSynthesis. Free, offline, zero config —
//                    but **no longer the default** (2026-09-04, 用户裁定): 语音是这个
//                    产品的核心体验，而系统自带的效果撑不起它，没人应该在没做过选择的
//                    情况下听到它。保留为**显式可选**（AGENTS.md 原则 2：不付费不登录
//                    的人也要有完整产品 —— 免费这条路不许被砍，只是不再默认走）。
//                    It only *speaks* — the Web Speech API exposes
//                    no way to obtain the audio data — so nothing from this engine
//                    can be cached or, later, uploaded. That is a permanent property
//                    of the API, not a gap to fill in.
//   'speech-compat'  the /v1/audio/speech request shape, which is what self-hosted and
//                    hosted TTS servers alike implement. Returns bytes, so results are
//                    cached locally (synthesis costs the user money or CPU, and a
//                    card is replayed many times).
//
// EXTENSION PAGES ONLY — it touches the audio cache in IndexedDB (see learn/store.js
// for why that cannot live in a content script).

var LearnTTS = (() => {
  const DEFAULTS = {
    // '' = **未配置**，与 sttEngine 同一套语义（不发明第二种空值）。
    // 语音要用户填了引擎/端点才有 —— 见文件头。
    engineId: '',
    baseUrl: '', apiKey: '', keyOwner: '', model: '', voice: '',
    // BEL-471 v2 Phase 2：设备本地偏好包（''=auto | 'qwen3-tts-06b' | 'kokoro-zh-en' | ...）与 Mac 旗舰 Qwen3 音色。
    preferredPack: '', flagshipVoice: 'Vivian',
    // 「这个地址是按新语义（原样使用）存的」的戳；缺席 ⇒ 走 wire-format 的 legacy 分支。
    rate: 1, pitch: 1,
    format: 'mp3',
    // How long to wait for the utterance's `start` before calling it blocked.
    // 1500ms proved too short on a real iPhone: a cold device voice can take
    // longer to fire `start`, and on timeout we cancel() — which turned a slow
    // start into permanent silence. A blocked autoplay just surfaces its message
    // a beat later; a real voice that needed 3s still plays.
    startTimeoutMs: 4000,
    // How long the synthesizer gets to settle after a cancel() interrupted live
    // (or queued) speech. iOS silently swallows a speak() issued right on the
    // heels of such a cancel — including a cancel from a PREVIOUS call (the
    // review page calls stop() on every card change), which is why the marker
    // lives in stop() and not in speak().
    settleMs: 250,
    // BEL-406: speech-dashscope upstream replicas intermittently return HTTP 400
    // InvalidParameter ("Invalid voice specified") on valid voices before synthesis
    // ($0 billed). Bounded immediate retries recover cleanly within the same budget.
    dashscopeVoiceRetries: 5,
    dashscopeRetryBaseMs: 120,
  };

  let cfg = Object.assign({}, DEFAULTS);
  let current = null;          // the live HTMLAudioElement, if any
  // Generation counter: bumped by every stop() (and thus every speak(), which
  // stops first). Async work re-checks it at each resume point — a speak() whose
  // epoch is stale belongs to a card the user has already left, and above all its
  // start-timeout must NOT fire cancel() into the CURRENT card's live playback.
  // (Observed shape: card A's blocked speak times out seconds later and silences
  // card B mid-sentence, after B already reported ok.)
  let epoch = 0;
  // When a cancel() actually interrupted live or queued speech — set by stop()
  // itself so an interrupt from a previous call (card change) still counts.
  let lastInterruptAt = 0;
  // Resolver for the in-flight playback's `done` promise (see speak()). stop()
  // fires it so a caller waiting for "playback finished" can never hang on a
  // playback that was interrupted instead of ending.
  let currentDone = null;
  let voicesCache = null;
  const voiceSubs = [];
  let voiceHookInstalled = false;

  function engines() {
    return (typeof window !== 'undefined' && window.MT_TTS_ENGINES) || [];
  }
  function engineById(id) { return engines().find((e) => e.id === id) || null; }
  // **没有回落。** 曾经这里是 `|| engineById('browser')`，那让「未配置」静默变成
  // 「用系统语音」—— 正是 2026-09-04 要根除的行为。未配置就返回 null，由 available()
  // 说出原因、由界面给出去配置的路。
  function engine() { return engineById(cfg.engineId) || null; }

  // ── 设备内置朗读的离线模型 —— 四处首播同一个下载入口（learning-design §9.1.1，2026-09-17）──
  // 「首次使用会下载一次离线模型」此前只在对话开始那一步为真（app/listen.js 自己探、自己下）。
  // 设置试听、复习 ▶、播客首播选了 device，模型缺失时 ttsLangs() 是空的，于是每种语言都
  // 「回落系统语音」—— 静默，用户永远感受不到下载。所以下载入口收到这里，speak() 自己先走它。
  function deviceBridge() { return typeof NativeSpeech !== 'undefined' && NativeSpeech.available(); }
  function deviceModels() {
    if (typeof mtDeviceTtsModelsFor !== 'function') return null;   // 清单只在 App 包里（app/device-models.config.js）
    return mtDeviceTtsModelsFor((typeof window !== 'undefined' && window.MT_FLAVOR) || 'global');
  }
  function deviceAllModels() {
    const f = (typeof window !== 'undefined' && window.MT_FLAVOR) || 'global';
    if (typeof mtDeviceTtsAllModelsFor === 'function') return mtDeviceTtsAllModelsFor(f);
    return deviceModels();
  }
  function deviceSize(models) {
    // 多语共享包（如 kokoro-zh-en）按 path 去重计体积，避免把同一个 zip 算两遍。
    const seen = new Set();
    let total = 0;
    for (const m of (models || [])) {
      for (const f of (m.files || [])) {
        const key = String(f.path || f.sha256 || '');
        if (key && seen.has(key)) continue;
        if (key) seen.add(key);
        total += Number(f.size) || 0;
      }
    }
    return total;
  }
  // deviceStatus() → { device, bridge, ready, langs, size, models, reason }
  //   langOpt（2026-10-05，#565 六轮）：只探这些语言的模型。不传时探全量包（含 6 欧语 Piper 与 Mac 旗舰 Qwen3），
  //   以便 installedPacks 完整回报所有已装包体积；原生按 optional 标志区分默认就绪与按需大包。
  async function deviceStatus(engineIdOpt, langOpt) {
    const e = engineIdOpt ? engineById(engineIdOpt) : engine();
    const device = !!(e && e.type === 'device-speech');
    const core = deviceModels();
    const all = deviceAllModels();
    const langList = langOpt
      ? (Array.isArray(langOpt) ? langOpt : [langOpt]).map((x) => String(x || '').split('-')[0].toLowerCase())
      : null;
    const models = langList
      ? (core || []).filter((m) => langList.includes(String(m.lang || '').split('-')[0].toLowerCase()))
      : core;
    const probeList = langList ? models : all;
    const out = { device, bridge: deviceBridge(), ready: false, langs: [], size: deviceSize(models), models, reason: '' };
    if (!device) { out.reason = 'not_device'; return out; }
    if (!out.bridge || !models) { out.reason = 'no-bridge'; return out; }
    if (langList && models.length === 0) {
      // 选的语言没有默认离线模型（fr/de/es/ja/ko 等）：若已装可选包（EU Piper / Mac Qwen3）则直用，否则退回系统语音。
      out.ready = true; out.reason = '';
      return out;
    }
    const r = await NativeSpeech.ttsProbe(probeList || models);
    out.ready = !!(r && r.ok);
    out.langs = (r && r.langs) || [];
    out.reason = out.ready ? '' : ((r && r.reason) || 'failed');
    return out;
  }
  // BEL-471 v2 Phase 2：按包目录名定向下载单个端侧离线语音包（Kokoro K4b / Paradee / 6 欧语 Piper / Mac 旗舰 Qwen3）。
  // 绝不顺带拉取其他可选包；经 ModelSources 走双域中继与 `?src=other` 备源兜底。
  async function downloadDevicePack(packDir, onProgress) {
    const dir = String(packDir || '').trim();
    if (!deviceBridge() || !dir) return { ok: false, downloaded: false, reason: 'unsupported' };
    const all = deviceAllModels() || [];
    const target = all.filter((m) => m && m.dir === dir);
    if (!target.length) return { ok: false, downloaded: false, reason: 'unsupported' };
    const flavor = (typeof window !== 'undefined' && window.MT_FLAVOR) || 'global';
    if (typeof ModelSources !== 'undefined' && ModelSources && typeof ModelSources.run === 'function') {
      const r = await ModelSources.run(target, flavor,
        (spec) => NativeSpeech.ensureAssets('tts', spec, onProgress),
        (source) => { try { onProgress && onProgress({ kind: 'tts', state: 'switching', source }); } catch (_) {} });
      if (!r.ok) return { ok: false, downloaded: false, reason: 'assets', why: r.why || 'download', attempts: r.attempts };
      return { ok: true, downloaded: true, source: r.source, attempts: r.attempts };
    }
    try {
      await NativeSpeech.ensureAssets('tts', target, onProgress);
      return { ok: true, downloaded: true };
    } catch (err) {
      return { ok: false, downloaded: false, reason: 'assets', why: (err && err.reason) || 'download' };
    }
  }
  // ensureDeviceReady(onProgress, engineIdOpt, langOpt) → { ok, downloaded, reason?, why? }
  //   onProgress 收原生 assets-progress 原样 { kind:'tts', locale, fraction, state }；调用方画在自己的状态行上，不弹框。
  //   不是 device 引擎 ⇒ ok（跳过）。缺模型 ⇒ 下载；失败 ⇒ reason 'assets' + why。
  //   langOpt（2026-10-05，#565 回归修复）：**只确保这门语言的模型**。原来检查全部 —— 加了泰语后
  //   105 MB 从 GitHub 拉不下来，把中文也堵死了（真机：build 88 中/泰全都不朗读）。
  //   不传 ⇒ 检查全部（包屏 / 设置试听那两处用）。
  async function ensureDeviceReady(onProgress, engineIdOpt, langOpt) {
    const st = await deviceStatus(engineIdOpt, langOpt);
    if (!st.device) return { ok: true, downloaded: false, skipped: true };
    if (!st.bridge || !st.models) return { ok: false, downloaded: false, reason: 'unsupported' };
    if (st.ready) return { ok: true, downloaded: false };
    if (st.reason !== 'assets') return { ok: false, downloaded: false, reason: 'unsupported', why: st.reason };
    // 地址从哪来（§9.6.1.1）：App 里有 ModelSources ⇒ 后端表决定默认 / 备用，探测与换地址重试都在它里面；
    // 扩展侧没有它（模型只有 App 用）⇒ 清单里的单地址。sha256 两条路都来自清单。
    if (typeof ModelSources !== 'undefined' && ModelSources && typeof ModelSources.run === 'function') {
      const flavor = (typeof window !== 'undefined' && window.MT_FLAVOR) || 'global';
      const r = await ModelSources.run(st.models, flavor,
        (spec) => NativeSpeech.ensureAssets('tts', spec, onProgress),
        (source) => { try { onProgress && onProgress({ kind: 'tts', state: 'switching', source }); } catch (_) {} });
      if (!r.ok) return { ok: false, downloaded: false, reason: 'assets', why: r.why || 'download', attempts: r.attempts };
      return { ok: true, downloaded: true, source: r.source, attempts: r.attempts };
    }
    try {
      await NativeSpeech.ensureAssets('tts', st.models, onProgress);
      return { ok: true, downloaded: true };
    } catch (err) {
      return { ok: false, downloaded: false, reason: 'assets', why: (err && err.reason) || 'download' };
    }
  }

  function configure(next) {
    cfg = Object.assign({}, DEFAULTS, next || {});
    return cfg;
  }

  // ─── Voices (browser engine) ─────────────────────────────────────────────
  // getVoices() is empty until the platform has loaded them, and only announces it
  // via `voiceschanged`. Reading it once at startup returns [] on every Safari and
  // on a cold Chrome profile — the classic way this feature "works on my machine".
  function loadVoices(timeoutMs) {
    if (voicesCache && voicesCache.length) return Promise.resolve(voicesCache);
    if (typeof speechSynthesis === 'undefined') return Promise.resolve([]);
    const now = speechSynthesis.getVoices() || [];
    if (now.length) { voicesCache = now; return Promise.resolve(now); }
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        voicesCache = speechSynthesis.getVoices() || [];
        resolve(voicesCache);
      };
      try { speechSynthesis.addEventListener('voiceschanged', finish, { once: true }); } catch (_) {}
      setTimeout(finish, timeoutMs || 1500);
    });
  }

  // Voices arriving late is not just a "wait for them" problem — it is a
  // "re-decide" problem. Anything that asked BEFORE they landed was told the engine
  // is unsupported, and without this it would never be told otherwise: the review
  // page would sit there with a disabled ▶ and "this browser has no built-in
  // speech", on a machine with 199 voices. (Observed exactly that.)
  function onVoicesChanged(cb) {
    if (typeof cb === 'function') voiceSubs.push(cb);
    installVoiceHook();
    return () => {
      const i = voiceSubs.indexOf(cb);
      if (i >= 0) voiceSubs.splice(i, 1);
    };
  }

  function installVoiceHook() {
    if (voiceHookInstalled || typeof speechSynthesis === 'undefined') return;
    voiceHookInstalled = true;
    try {
      speechSynthesis.addEventListener('voiceschanged', () => {
        voicesCache = speechSynthesis.getVoices() || [];
        for (const cb of voiceSubs.slice()) { try { cb(voicesCache); } catch (_) {} }
      });
    } catch (_) { voiceHookInstalled = false; }
  }

  function baseLang(tag) { return String(tag || '').replace('_', '-').split('-')[0].toLowerCase(); }

  // 'und' is a real population, not an edge case: the browser-native detector is
  // absent on EVERY Safari (domain-design §5.3), so every card captured there has
  // lang 'und'. For those, the ONLY sane voice is one the user explicitly chose —
  // and the failure message must say that, not claim the system lacks a language
  // nobody named ("no voice for this language" for an unknown language sent a user
  // hunting iOS settings for an English voice their phone obviously has).
  function undLang(tag) { const b = baseLang(tag); return !b || b === 'und'; }

  // Language-aware, not a single global voice: a Japanese card read by an English
  // voice is worse than no audio. Preference order —
  //   1. the user's chosen voice, IF it speaks this card's language
  //   2. any system voice for this language (a default-flagged one first)
  //   3. nothing — and the caller must SAY so rather than fail silently
  // 语言未知时，用**文本的主导脚本**猜一个。
  //
  // 为什么非猜不可：Safari 上没有 chrome.i18n.detectLanguage（domain-design §5.3），
  // 所以在 Safari 里采集的每一张卡的 lang 都是 'und' —— 也就是 iOS 上的**全部**素材。
  // 而原来的规则是「und 且没显式选过音色 ⇒ 返回 null」，于是播客模式在 iOS 上
  // 一张都播不了：4 张卡、4 张跳过、一轮瞬间结束（2026-09-02 真机实测）。
  //
  // 脚本比盲选默认音色准得多：日文假名、汉字、谚文、西里尔、阿拉伯…… 各自只对应
  // 一门主要语言。拉丁字母是唯一真正含糊的一支，那里退回 en —— 我们的用户读的外文
  // 绝大多数是英文，而「英文文本用英文音色念」即使猜错也仍然读得出来。
  // 「日文卡用英文音色念比不念更糟」那条判断仍然成立：它针对的是**已知**的语言，
  // 这里处理的是未知。
  const SCRIPT_VOICE = { Kana: 'ja', Han: 'zh', Hangul: 'ko', Cyrillic: 'ru',
    Arabic: 'ar', Devanagari: 'hi', Thai: 'th', Greek: 'el', Hebrew: 'he', Latin: 'en' };
  function scriptLang(text) {
    if (typeof LearnRules === 'undefined' || !LearnRules.dominantScript) return '';
    try { return SCRIPT_VOICE[LearnRules.dominantScript(text)] || ''; } catch (_) { return ''; }
  }

  function pickVoice(voices, lang, preferredURI, text) {
    let want = baseLang(lang);
    if ((!want || want === 'und') && text) {
      // 显式选过的音色仍然最优先 —— 它是用户的决定，不是我们的推断。
      const pref0 = voices.find((v) => v.voiceURI === preferredURI);
      if (pref0) return pref0;
      want = scriptLang(text);
    }
    if (!want || want === 'und') {
      const pref0 = voices.find((v) => v.voiceURI === preferredURI);
      return pref0 || null;
    }
    const matches = voices.filter((v) => baseLang(v.lang) === want);
    if (!matches.length) return null;
    const preferred = matches.find((v) => v.voiceURI === preferredURI);
    if (preferred) return preferred;
    // 音质档位：Premium > Enhanced > 其它（iOS/macOS 系统语音的命名规律：名字或 voiceURI 带
    // 「Premium」「Enhanced」；不带的是 compact 那档机器音）。2026-09-12 之前这里不挑音质，
    // 系统语音拿到的永远是 compact —— 任何「系统语音难听」的结论测的都是它，不是 iOS 能给的。
    // 同时压低 macOS 搞怪特效语音（Albert / Bad News / Bahh / Bells / Trinoids / Eloquence 等）：
    // 在非英文系统上 `en` 组没有 `default: true`，按字母排第一的往往是 Albert。
    // `default` 标志仍在正常语音同档里优先，常规自然系统音色作次级决胜。
    let best = null, bestRank = -Infinity;
    for (const v of matches) {
      const r = voiceQuality(v) * 8
        + (isNoveltyVoice(v) ? -32 : 0)
        + (v.default ? 4 : 0)
        + (isNaturalVoice(v) ? 2 : 0);
      if (r > bestRank) { best = v; bestRank = r; }
    }
    return best || matches[0];
  }
  const NOVELTY_VOICE_RE = /\b(albert|bad news|bahh|bells|boing|bubbles|cellos|eddy|flo|good news|grandma|grandpa|jester|junior|kathy|organ|ralph|reed|rocko|sandy|shelley|superstar|trinoids|whisper|wobble|zarvox)\b|com\.apple\.eloquence\./i;
  const NATURAL_VOICE_RE = /\b(samantha|daniel|alex|ava|allison|karen|moira|tessa|tingting|ting-ting|meijia|sinji|kyoko|yuna|google us english|google uk english)\b|com\.apple\.voice\./i;
  function isNoveltyVoice(v) {
    const s = String((v && v.name) || '') + ' ' + String((v && v.voiceURI) || '');
    return NOVELTY_VOICE_RE.test(s);
  }
  function isNaturalVoice(v) {
    const s = String((v && v.name) || '') + ' ' + String((v && v.voiceURI) || '');
    return NATURAL_VOICE_RE.test(s);
  }
  function voiceQuality(v) {
    const s = String((v && v.name) || '') + ' ' + String((v && v.voiceURI) || '');
    if (/premium/i.test(s)) return 2;
    if (/enhanced/i.test(s)) return 1;
    return 0;
  }

  // BEL-370 (B-12): language-matched native voices for qwen3-tts-flash engines (grant_speech & qwencloud_tts).
  // Hosted bt-relay accepts every name here verbatim in QC_FLASH_VOICES; prevents English from falling back to Mandarin 'Cherry'.
  const QWEN3_FLASH_LANG_VOICE = {
    en: 'Jennifer',
    zh: 'Cherry',
    yue: 'Cherry',
    ja: 'Ono Anna',
    ko: 'Sohee',
    fr: 'Emilien',
    de: 'Lenn',
    es: 'Sonrisa',
    it: 'Dolce',
    ru: 'Alek',
    pt: 'Andre',
  };
  function resolveVoice(e, lang, text) {
    const list = e && Array.isArray(e.voices) && e.voices.length ? e.voices : null;
    if (cfg.voice) {
      // Ignore stale legacy voice names (e.g. persisted 'aura-2-thalia-en' after grant_speech moved to qwen3-tts-flash)
      if (!list || list.indexOf(cfg.voice) >= 0) return cfg.voice;
    }
    const model = (cfg.model || (e && e.defaultModel) || '').toLowerCase();
    const isQwenFlash = model === 'qwen3-tts-flash' || !!(list && list.indexOf('Jennifer') >= 0 && list.indexOf('Cherry') >= 0);
    if (isQwenFlash && list) {
      let want = baseLang(lang);
      if ((!want || want === 'und') && text) want = scriptLang(text);
      const picked = want ? QWEN3_FLASH_LANG_VOICE[want] : '';
      if (picked && list.indexOf(picked) >= 0) return picked;
    }
    return (list && list[0]) || 'alloy';
  }

  // ─── Cache key ───────────────────────────────────────────────────────────
  // Identical across devices by construction, and identical to the key a future
  // opt-in upload would use — which is what makes a local → server → synthesize
  // fallback fall out for free instead of needing a migration.
  function cacheKey(text, lang) {
    const e = engine();
    const voice = e && e.returnsAudio ? resolveVoice(e, lang, text) : (cfg.voice || '');
    return LearnModel.hash16([
      e ? e.id : '', cfg.model || '', voice, baseLang(lang),
      LearnModel.normText(text),
    ].join('\u0000'));
  }

  // 声明的 Content-Type **不可信**，实测：deepgram/aura-2 回
  // `audio/pcm;rate=24000;channels=1`，而 body 的头四个字节是 `RIFF` —— 那是一个
  // 完整的 WAV 容器。照声明存进 IndexedDB，播放时会拼出 `data:audio/pcm;base64,…`，
  // 浏览器不认这个类型，于是**一声不响地不出声**：请求成功、缓存写入成功、播放
  // 静默失败，一路上没有任何地方会报错。
  //
  // 所以嗅探优先：认出容器就用容器的类型，认不出才回落到声明值。
  // 反过来不做（不用声明值覆盖嗅探结果）—— 我们能看见的字节比服务器说的话可靠。
  function sniffAudioType(bytes, declared) {
    const b = new Uint8Array(bytes);
    const tag = (n) => String.fromCharCode.apply(null, Array.prototype.slice.call(b, 0, n));
    if (b.length >= 4) {
      const four = tag(4);
      if (four === 'RIFF') return 'audio/wav';
      if (four === 'OggS') return 'audio/ogg';
      if (four === 'fLaC') return 'audio/flac';
      if (four.slice(0, 3) === 'ID3') return 'audio/mpeg';
      if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return 'audio/mpeg';   // 裸 MP3 帧头
    }
    return String(declared || '').split(';')[0] || 'audio/mpeg';
  }

  const DASH_VOICE_400_RE = /invalid voice specified/i;
  function isDashscopeTransientVoice400(fmt, status, raw, gcode) {
    if (fmt !== 'speech-dashscope' || status !== 400 || gcode) return false;
    const text = String(raw || '');
    if (!DASH_VOICE_400_RE.test(text)) return false;
    try {
      const d = JSON.parse(text);
      if (d && d.code && d.code !== 'InvalidParameter') return false;
    } catch (_) { /* SSE or plain text error carrying the same message */ }
    return true;
  }

  // BEL-571：从上游 JSON 错误正文里抽出可读说明（供 EngineTest.serverLine 原样展示）。
  // 不回传 HTML 错误页，长度封顶 240 字。
  function extractServerMessage(raw) {
    const s = String(raw || '').trim();
    if (!s || s[0] !== '{') return '';
    try {
      const j = JSON.parse(s);
      const msg = (j && j.error && typeof j.error.message === 'string' && j.error.message)
        || (j && typeof j.message === 'string' && j.message)
        || (j && typeof j.detail === 'string' && j.detail)
        || '';
      return msg ? msg.trim().slice(0, 240) : '';
    } catch (_) {
      return '';
    }
  }

  // BEL-571：识别已被上游停服的语音端点/模型（HTTP 410；已标 deprecated 引擎的 404 或
  // 400 模型不存在；或 400/404 响应明确声明 deprecated/retired/shut down/sunset/no longer
  // supported）。免费额度具名错误（gcode）始终优先；未标 deprecated 引擎的普通 404
  // 保持 'http'，避免把用户手输错模型名误报成服务端停服。
  const RETIRED_SPEECH_RE = /\b(?:deprecated|retired|shut\s*down|sunset|discontinued|decommissioned|no longer (?:supported|available))\b/i;
  const MISSING_MODEL_RE = /\b(?:model[_\s-]*not[_\s-]*found|model not exist|does not exist)\b/i;
  function isRetiredSpeechError(status, raw, entry, gcode) {
    if (gcode) return false;
    if (status === 410) return true;
    if (status === 404 && entry && entry.deprecated) return true;
    if ((status === 400 || status === 404) && raw) {
      const text = String(raw);
      if (RETIRED_SPEECH_RE.test(text)) return true;
      if (entry && entry.deprecated && MISSING_MODEL_RE.test(text)) return true;
    }
    return false;
  }

  // ─── speech-compat transport ─────────────────────────────────────────────
  async function fetchAudio(text, lang) {
    const e = engine();
    // Used EXACTLY as stored — no path appended, no trailing slash trimmed. The trim
    // that used to live here is now part of the legacy branch in wire-format.js, which
    // is where it belongs: it was never a correction, it was a reproduction of what the
    // old code did to that user's saved value.
    const url = WireFormat.resolveEndpoint(cfg.baseUrl, e);
    if (!url) { const err = new Error('missing endpoint URL'); err.code = 'no_base'; throw err; }
    // 请求体由 RequestShape 一处构造（content/request-shape.js），与翻译/解析/转写同源。
    // 语音这条路的形状由地址后缀 /audio/speech 判定，与注册表 type 无关 —— 同一个自建
    // 服务可以同时提供多种形状，用哪种只有用户的地址说了算。
    const fmt = WireFormat.formatFor(url, e && e.type);
    const voice = resolveVoice(e, lang, text);
    const req = RequestShape.build(fmt, {
      url, apiKey: cfg.apiKey,
      // BEL-257：TTS 与翻译走同一个 build 守卫 —— 只修 translation-api 会留下
      // 「朗读把 bmg_ 发给 vendor」这条旁路。
      providerId: (e && e.id) || cfg.engineId || '',
      needsKey: !!(e && e.needsKey),
      keyOwner: cfg.keyOwner || RequestShape.ownerOf('tts'),
      model: cfg.model || e.defaultModel,
      input: text,
      voice,
      format: cfg.format,
    });
    const baseInit = { method: 'POST', headers: req.headers, body: JSON.stringify(req.body) };
    // BEL-224：只给自家中继补匿名 install_id（vendor URL 返回 {}，init 原样不动）。
    // BEL-267：surface 只取配置里**真实存在**的值（cfg.surface）；当前没有调用方传，
    // 所以朗读这一路默认省略该头 —— 传了也必须由 relayHeaders() 按枚举收窄。
    // 归因失败 / 遥测关掉都静默跳过 —— 不能因为少一个 header 让朗读失败。
    if (typeof MTTelemetry !== 'undefined' && MTTelemetry && MTTelemetry.relayHeaders) {
      try {
        const extra = await MTTelemetry.relayHeaders(url, (cfg && cfg.surface) || '');
        if (extra && Object.keys(extra).length) baseInit.headers = Object.assign({}, baseInit.headers, extra);
      } catch (_) {}
    }
    // A self-hosted speech endpoint that omits `Access-Control-Allow-Origin` makes
    // WebKit kill the fetch before any status is visible — a bare TypeError ("Load
    // failed") that reads exactly like "host unreachable" (measured 2026-08-13,
    // learning-design §9.4). Named here for the same reason speech-input.js names it,
    // and carrying the URL so the settings page can echo what it actually requested.
    // BOUNDED, like the other three transports (translation-api.js:191 does the same
    // with the same budget). This one was unbounded until 2026-08-23, and a real iPhone
    // showed what that costs: two clips of a 20-card 出发前预载 never settled, the
    // counter froze at 18/20 forever, and 停止 went grey WITHOUT stopping — the workers
    // were parked inside a fetch that could never return, so they never reached the
    // next `shouldStop()`. A hung request has no reporter; it just looks like the
    // feature is slow. §9.5's 「⏸ 停止 在任何时候都可用」 cannot hold on top of an
    // unbounded await, so the bound belongs HERE rather than in the caller.
    const budget = (typeof RequestShape !== 'undefined' && RequestShape.timeoutMs)
      ? RequestShape.timeoutMs() : 20000;
    const deadline = Date.now() + budget;
    const knownVoice = !e || !Array.isArray(e.voices) || !e.voices.length || e.voices.indexOf(voice) >= 0;
    const maxRetries = (fmt === 'speech-dashscope' && knownVoice)
      ? Math.max(0, Number(cfg.dashscopeVoiceRetries != null ? cfg.dashscopeVoiceRetries : DEFAULTS.dashscopeVoiceRetries) || 0)
      : 0;
    const retryBaseMs = Math.max(0, Number(cfg.dashscopeRetryBaseMs != null ? cfg.dashscopeRetryBaseMs : DEFAULTS.dashscopeRetryBaseMs) || 0);

    let resp;
    for (let attempt = 0; ; attempt++) {
      const remaining = Math.min(budget, Math.max(1, deadline - Date.now()));
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), remaining) : null;
      const init = ctrl ? Object.assign({}, baseInit, { signal: ctrl.signal }) : baseInit;
      try {
        resp = await fetch(url, init);
      } catch (netErr) {
        const aborted = !!(ctrl && ctrl.signal && ctrl.signal.aborted);
        const err = new Error(aborted
          ? ('speech request exceeded ' + budget + 'ms')
          : String((netErr && netErr.message) || netErr));
        // Distinct from `network`: "it never answered" and "it refused the connection"
        // are different faults, and the preload tally prints the raw code.
        err.code = aborted ? 'timeout' : 'network';
        err.url = url;
        throw err;
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (resp.ok) break;
      // 有的调用方（含测试里的假响应）给的不是完整 Response —— 没有 text() 就当没有正文，
      // 绝不让「读不到正文」变成一个抛出去的异常，那会把真正的错误码整个吃掉。
      const raw = typeof resp.text === 'function' ? await resp.text().catch(() => '') : '';
      const gcode = (typeof WireFormat !== 'undefined' && WireFormat.grantError)
        ? WireFormat.grantError(resp.status, raw) : '';
      if (attempt < maxRetries && isDashscopeTransientVoice400(fmt, resp.status, raw, gcode)) {
        const delay = retryBaseMs > 0
          ? Math.round(retryBaseMs * (attempt + 1) + Math.random() * Math.min(40, retryBaseMs))
          : 0;
        if (Date.now() + delay < deadline) {
          if (delay > 0) await new Promise((r) => setTimeout(r, delay));
          continue;
        }
      }
      const retired = isRetiredSpeechError(resp.status, raw, e, gcode);
      const err = new Error('speech ' + resp.status);
      err.status = resp.status;
      // 免费额度中继的具名错误优先（§8.10）。朗读比翻译更容易先烧完额度，
      // 所以这条路径上「用完了」是常态而不是边角。其次识别已停服端点/模型（BEL-571）。
      err.code = gcode || (retired ? 'speech_retired' : 'http');
      if (gcode) { err.grant = true; err.retryable = false; }
      if (retired) { err.retryable = false; }
      const serverMsg = extractServerMessage(raw);
      if (serverMsg) err.serverMessage = serverMsg;
      err.url = url;
      throw err;
    }
    // Bytes + declared type, never a Blob: Blobs round-tripped through WebKit's
    // IndexedDB are file-backed handles that dangle after an app update moves
    // the container (see LearnStore.putAudio). ArrayBuffers carry their bytes.
    // 有的形状把音频拆在一条 SSE 流里（带音频输出的对话模型）。整段读完再拆 ——
    // 上层要的是完整字节（缓存、离线预载），边收边播只会把两件事搅在一起。
    if (req.parseAudioStream) {
      const got = req.parseAudioStream(await resp.text());
      return { buf: got.buf, type: got.type };
    }

    // 有的形状回的是一个音频 URL 而不是字节（DashScope）。多取一次 —— 这一步放在
    // 这里而不是调用方，是为了让「拿到 { buf, type }」对上层始终是同一件事：缓存、
    // 预载、data: URL 播放那一整条路一个字都不用改。
    if (req.audioUrlFrom) {
      let mediaUrl = '';
      try { mediaUrl = req.audioUrlFrom(JSON.parse(await resp.text())); } catch (_) { mediaUrl = ''; }
      if (!mediaUrl) {
        const err = new Error('speech response carried no audio URL');
        err.code = 'empty_audio'; err.url = url;
        throw err;
      }
      // 同样有截止时间：一个取不回来的音频与一个挂住的请求，对预载是同一种伤害。
      const c2 = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const t2 = c2 ? setTimeout(() => c2.abort(), budget) : null;
      let media;
      try {
        media = await fetch(mediaUrl, c2 ? { signal: c2.signal } : undefined);
      } catch (netErr) {
        const err = new Error('cannot fetch the generated audio');
        err.code = (c2 && c2.signal && c2.signal.aborted) ? 'timeout' : 'network';
        err.url = mediaUrl;
        throw err;
      } finally { if (t2) clearTimeout(t2); }
      if (!media.ok) {
        const err = new Error('audio ' + media.status);
        err.status = media.status; err.code = 'http'; err.url = mediaUrl;
        throw err;
      }
      const mct = (media.headers && media.headers.get && media.headers.get('content-type')) || '';
      const mbuf = await media.arrayBuffer();
      return { buf: mbuf, type: sniffAudioType(mbuf, mct) };
    }
    const ct = (resp.headers && resp.headers.get && resp.headers.get('content-type')) || '';
    const abuf = await resp.arrayBuffer();
    return { buf: abuf, type: sniffAudioType(abuf, ct) };
  }

  // Returns { buf, type, cached } — `cached` exists so a test can assert the SECOND
  // play issues no request at all, which is the whole point of the cache and is
  // invisible in the audio itself.
  //
  // In-flight de-duplication by cache key, and it is NOT an optimisation. §9.5 warms a
  // card's segments in parallel at card open while the player walks the same segments
  // a moment later; without this the two paths each miss the (still empty) cache and
  // the user pays twice for one clip, which makes the warm-up worse than useless.
  // Same discipline as notes.js's `inflight` map, keyed by cache key rather than card
  // id because audio is keyed by engine+voice+text, not by card.
  const inflight = new Map();

  function getAudio(text, lang) {
    const key = cacheKey(text, lang);
    const live = inflight.get(key);
    if (live) return live;
    const p = (async () => {
      const hit = await LearnStore.getAudio(key);
      // Only byte-inline records count. A legacy record holds a Blob HANDLE that
      // may be a corpse (dangling after any app update) — refetch and replace it
      // rather than serve bytes nobody can read.
      if (hit && hit.buf && hit.buf.byteLength) {
        return { buf: hit.buf, type: hit.type || 'audio/mpeg', cached: true, key };
      }
      const got = await fetchAudio(text, lang);
      try { await LearnStore.putAudio(key, got, { lang, engineId: engine().id }); } catch (_) {}
      return { buf: got.buf, type: got.type, cached: false, key };
    })();
    inflight.set(key, p);
    // Settle either way before dropping the entry, so a failure is retried next time
    // instead of being remembered as a permanent one.
    p.then(() => inflight.delete(key), () => inflight.delete(key));
    return p;
  }

  // Is an endpoint engine configured well enough to be asked for bytes? One helper so
  // `available()` (renders the ▶ control) and `prefetch()` (fills the cache) can never
  // disagree about what "configured" means.
  function readiness(e) {
    if (e.requiresEndpoint && !cfg.baseUrl) return { ok: false, reason: 'no_base' };
    if (e.needsKey && !cfg.apiKey) return { ok: false, reason: 'no_key' };
    return { ok: true };
  }

  // 连通性自检：合成一次，**不播放、不入缓存**。
  //
  // 「配好了吗」与「这台设备放得出声吗」是两个问题。设置页那个「试听一句」回答后者
  // （走 speak()，会撞上自动播放策略、编解码、系统音量），把两者混在一起测，一次被
  // 浏览器拦下的自动播放会显示成「你的 key 不对」。
  //
  // 走 fetchAudio 而不是 getAudio 是刻意的：绕开 LearnStore / LearnModel，于是这个
  // 函数在**只加载了 wire-format + request-shape 的页面**上也能跑 —— 扩展的引导页
  // 正是那种页面，而让引导页测得比设置页少，就是我们自己造的一个沉默失败。
  //
  // 不入缓存也是刻意的：这句测试文本和任何一张卡的正文都不同，缓存它只占空间。
  async function test() {
    const e = engine();
    if (!e) { const err = new Error('no engine'); err.code = 'no_engine'; throw err; }
    // browser 引擎没有字节可取（Web Speech 不暴露音频数据）。一键配置永远选不到它
    // （needsKey:false ⇒ 不成组），但别给未来的调用方留一个会抛的分支。
    if (!e.returnsAudio) return { ok: true, ms: 0, browser: true };
    const gate = readiness(e);
    if (!gate.ok) { const err = new Error(gate.reason); err.code = gate.reason; throw err; }
    const t0 = Date.now();
    const got = await fetchAudio('This is a connectivity check.', 'en');
    const bytes = got && got.buf ? got.buf.byteLength : 0;
    if (!bytes) { const err = new Error('empty_audio'); err.code = 'empty_audio'; throw err; }
    return { ok: true, ms: Date.now() - t0, bytes };
  }

  // Synthesize into the cache WITHOUT playing (§9.5: 开卡并行预热 / 出发前预载).
  //
  // Deliberately not "speak but muted": speak() bumps the epoch and would cancel the
  // utterance actually playing. This only fills the cache, so it is safe to fire while
  // audio is running, and safe to fire many at once.
  //
  // A `browser` engine has no bytes to cache — the Web Speech API exposes no audio
  // data (§9.1), which is a property of the API, not a gap. Saying so by name matters:
  // the preload surface has to tell the user it produces no audio cache rather than
  // show a progress bar that can never move. No request is issued in that case.
  async function prefetch(text, lang) {
    const clean = LearnModel.normText(text);
    if (!clean) return { ok: false, reason: 'empty' };
    const e = engine();
    if (!e) return { ok: false, reason: 'unsupported' };
    if (!e.returnsAudio) return { ok: false, reason: 'not_cacheable' };
    const gate = readiness(e);
    if (!gate.ok) return gate;
    try {
      const got = await getAudio(clean, lang);
      return { ok: true, engine: e.id, cached: got.cached, bytes: got.buf ? got.buf.byteLength : 0 };
    } catch (err) {
      return { ok: false, reason: (err && err.code) || 'http', status: err && err.status };
    }
  }

  // Chunked to keep the argument list finite; a speech clip is ~100-500KB, so the
  // base64 copy is noise.
  function bufToBase64(buf) {
    const bytes = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
  }

  // ─── Public: speak / stop ────────────────────────────────────────────────

  let webAudioCtx = null;
  let currentNode = null;
  let currentEndTimer = null;

  // BEL-380：测出 AudioBuffer 实际有声尾部，剔除云端 TTS 合成文件末尾长达 0.5–1.5s 的尾随静音，
  // 并在 iOS WKWebView 延迟派发 AudioBufferSourceNode.onended 时配合 AudioContext.currentTime 精准收尾。
  // 全缓冲静音（例如单测合成夹具）保留原长，不把 100% 静音夹具裁成 0。
  function audibleDurationOf(audioBuffer, threshold = 0.003, tailSec = 0.12) {
    if (!audioBuffer) return 0;
    const raw = Number(audioBuffer.duration) || 0;
    const sr = Number(audioBuffer.sampleRate) || 0;
    const len = Number(audioBuffer.length) || 0;
    const chs = Number(audioBuffer.numberOfChannels) || 0;
    if (!sr || !len || !chs || typeof audioBuffer.getChannelData !== 'function') return raw;
    let lastAudible = -1;
    for (let c = 0; c < chs; c++) {
      let data;
      try { data = audioBuffer.getChannelData(c); } catch (_) { continue; }
      if (!data || !data.length) continue;
      for (let i = data.length - 1; i > lastAudible; i--) {
        if (Math.abs(data[i]) > threshold) {
          lastAudible = i;
          break;
        }
      }
    }
    if (lastAudible < 0) return raw;
    const trimmed = (lastAudible + 1) / sr + tailSec;
    return raw > 0 ? Math.min(raw, trimmed) : trimmed;
  }

  function driveActiveNow() {
    try {
      const d = typeof document !== 'undefined' && document.getElementById('app-drive');
      return !!(d && !d.hidden);
    } catch (_) { return false; }
  }

  function clearMediaSession() {
    try {
      if (typeof navigator !== 'undefined' && navigator.mediaSession) {
        navigator.mediaSession.playbackState = 'none';
        navigator.mediaSession.metadata = null;
      }
    } catch (_) {}
  }
  function releaseAudio(a) {
    if (!a) return;
    try { a.pause(); } catch (_) {}
    try { if (typeof a.removeAttribute === 'function') a.removeAttribute('src'); else a.src = ''; } catch (_) {}
    try { if (typeof a.load === 'function') a.load(); } catch (_) {}
    clearMediaSession();
  }

  // BEL-346 (B-21): Mute native mic capture while JS/cloud/grant TTS is playing
  // so speaker output never feeds back into live ASR (native MTDeviceSpeech /
  // MTSystemSpeech already toggle MTAudioBridge.shared.muteInput directly).
  function hasNativeMicMute() {
    return typeof NativeAudio !== 'undefined' && !!NativeAudio && typeof NativeAudio.micMute === 'function';
  }
  function nativeMicMute(on) {
    try {
      if (hasNativeMicMute()) {
        NativeAudio.micMute(!!on);
      }
    } catch (_) {}
  }

  function stop() {
    epoch++;
    nativeMicMute(false);
    try { if (typeof NativeSpeech !== 'undefined' && NativeSpeech.available()) NativeSpeech.stop(); } catch (_) {}
    try {
      if (typeof speechSynthesis !== 'undefined') {
        if (speechSynthesis.speaking || speechSynthesis.pending) lastInterruptAt = Date.now();
        speechSynthesis.cancel();
      }
    } catch (_) {}
    if (currentEndTimer) {
      clearTimeout(currentEndTimer);
      currentEndTimer = null;
    }
    if (currentNode) {
      const n = currentNode;
      currentNode = null;
      try { n.onended = null; n.stop(0); } catch (_) {}
      try { n.disconnect(); } catch (_) {}
    }
    if (current) {
      const a = current;
      current = null;
      releaseAudio(a);
    } else {
      clearMediaSession();
    }
    if (currentDone) { const r = currentDone; currentDone = null; r(); }
  }

  // Resolves { ok: true, done } when playback STARTED, or { ok: false, reason }
  // when it could not — never a silent no-op. `reason` is a code the caller turns
  // into a localized line: 'no_voice' | 'unsupported' | 'no_base' | 'http' |
  // 'blocked'. `done` resolves when the playback FINISHES (ended, errored, or
  // interrupted by stop()) — the caller keeps its control disabled until then
  // (interaction-spec: IO 在途，控件不可用).
  // Resolves { ok: false, reason: 'superseded' } when another speak()/stop()
  // took over while this one was in flight — the caller should show NOTHING for
  // it (the newer call owns the UI).
  // speak(text, lang[, opts]) — opts.onProgress：设备内置朗读首次要下载模型时的进度回调（§9.1.1）
  async function speakImpl(text, lang, opts) {
    stop();   // records the interrupt (if any) and bumps the epoch
    const myEpoch = epoch;
    const stale = () => epoch !== myEpoch;
    const clean = LearnModel.normText(text);
    if (!clean) return { ok: false, reason: 'empty' };
    // 与 available() 同一条口径：「没配过」有出路，「这平台做不到」没有。
    // 试听按钮读的是 speak() 的 reason，所以这里少分一次，界面就少说一句人话。
    if (!cfg.engineId) return { ok: false, reason: 'not_configured' };
    const e = engine();
    if (!e) return { ok: false, reason: 'unsupported' };

    const rate = (opts && Number(opts.rate) > 0) ? Number(opts.rate) : (Number(cfg.rate) > 0 ? Number(cfg.rate) : 1);

    // 设备内置朗读（§9.6.1 / BEL-471 v2）：音频在原生合成与播放，PCM 不回 JS。
    // 若已装任意覆盖该语种的离线包（Mac 旗舰 Qwen3 / Kokoro K4b / Paradee / 6 欧语 Piper）则直播，不触发多余下载；
    // 否则按核心清单确保该语种离线模型或优雅回落系统语音（带 fallback:'lang'）。
    if (e.type === 'device-speech') {
      if (typeof NativeSpeech === 'undefined' || !NativeSpeech.available()) return { ok: false, reason: 'unsupported' };
      const base = baseLang(lang) || scriptLang(clean) || '';
      if (NativeSpeech.ttsLangs().indexOf(base) < 0) {
        // 先做一次全量探测，确认已装可选包（如 Mac Qwen3 或 EU Piper）已登记到原生侧。
        const allM = deviceAllModels();
        if (allM && allM.length) {
          try { await NativeSpeech.ttsProbe(allM); } catch (_) {}
          if (stale()) return { ok: false, reason: 'superseded' };
        }
      }
      if (NativeSpeech.ttsLangs().indexOf(base) < 0) {
        const pref = String(cfg.preferredPack || '').trim();
        const rd = (pref === 'kokoro-zh-en' && (base === 'zh' || base === 'en'))
          ? await downloadDevicePack('kokoro-zh-en', opts && opts.onProgress)
          : await ensureDeviceReady(opts && opts.onProgress, undefined, base);
        if (stale()) return { ok: false, reason: 'superseded' };
        if (!rd.ok) return { ok: false, reason: rd.reason || 'assets', why: rd.why };
      }
      if (NativeSpeech.ttsLangs().indexOf(base) < 0) {
        const r = await speakBrowser(clean, lang, myEpoch, rate);
        if (r && r.ok) r.fallback = 'lang';
        return r;
      }
      const speakOpts = { text: clean, lang: base, rate };
      if (cfg.preferredPack) speakOpts.pack = String(cfg.preferredPack);
      if (cfg.flagshipVoice) speakOpts.voice = String(cfg.flagshipVoice);
      return speakNative(speakOpts, e.id, myEpoch);
    }
    if (e.type === 'browser') return speakBrowser(clean, lang, myEpoch, rate);
    return speakBytes(clean, lang, e, myEpoch, rate);
  }

  // 经原生桥念一句（Piper 或系统语音的原生后端，协议相同）：started 落定即出声，done 在播完时落定。
  async function speakNative(o, engineId, myEpoch) {
    const stale = () => epoch !== myEpoch;
    const job = NativeSpeech.speak(o);
    const started = await job.started;
    if (stale()) return { ok: false, reason: 'superseded' };
    if (!started) return { ok: false, reason: 'blocked' };
    let doneResolve;
    const done = new Promise((resolve) => { doneResolve = resolve; });
    currentDone = doneResolve;
    job.done.then(() => doneResolve(), () => doneResolve());
    return { ok: true, engine: engineId, done };
  }

  // 诊断包装（§0.6.1，2026-10-06）：一切朗读结局（含在途失败 #568 那类）进环形日志。
  // 零内容：只有语言码/结局/原因/引擎 —— 文本一个字节不进。
  async function speak(text, lang, opts) {
    const r = await speakImpl(text, lang, opts);
    try {
      DiagLog.push('speak', {
        lang: baseLang(lang) || String(lang || ''),
        ok: !!(r && r.ok), reason: (r && r.reason) || '',
        engine: (r && r.engine) || '', fallback: (r && r.fallback) || '',
      });
    } catch (_) {}
    return r;
  }

  // 系统语音（Web Speech）那一支；device 引擎在模型不含该语言时也回落到这里。
  async function speakBrowser(clean, lang, myEpoch, rateOpt) {
    const stale = () => epoch !== myEpoch;
    const effRate = Number(rateOpt) > 0 ? Number(rateOpt) : (cfg.rate || 1);
    // App 里优先走原生 AVSpeechSynthesizer（2026-09-13 真机实证：WKWebView 的 speechSynthesis 只暴露
    // compact 档，用户装的增强/优质声只有原生拿得到；原生也走 App 的音频会话，锁屏能出声）。
    // 桥不在 / 老桥 / 这个语言原生没声 ⇒ 照旧走 WebKit；原生开口失败也落回 WebKit，不让一句静掉。
    if (typeof NativeSpeech !== 'undefined' && NativeSpeech.available()) {
      const base = baseLang(lang) || scriptLang(clean) || '';
      const native = await NativeSpeech.systemVoice(base);
      if (stale()) return { ok: false, reason: 'superseded' };
      if (native) {
        const r = await speakNative({ text: clean, lang: base, rate: effRate, voice: cfg.voice || '', backend: 'system' }, 'browser', myEpoch);
        if (r.ok || r.reason === 'superseded') { if (r.ok) r.native = true; return r; }
      }
    }
    {
      if (typeof speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance === 'undefined') {
        return { ok: false, reason: 'unsupported' };
      }
      const voices = await loadVoices();
      if (stale()) return { ok: false, reason: 'superseded' };
      // 一个语音都没有（Linux 没装 speech-dispatcher、精简的 Chromium）是「这个浏览器不提供内置语音」，
      // 不是「没有这门语言的语音」—— 后者会让人去换语言，而换什么都没用。canSpeak() 早就这么分，speak() 补齐（2026-09-18）。
      if (!voices.length) return { ok: false, reason: 'unsupported' };
      const v = pickVoice(voices, lang, cfg.voice, clean);
      if (!v) return { ok: false, reason: undLang(lang) ? 'no_voice_und' : 'no_voice' };
      // iOS silently drops a speak() issued right after a cancel() that
      // interrupted real speech — whether OUR stop() above did the interrupting
      // or a previous call's stop() did (card change). Give it a settle beat.
      const settleMs = cfg.settleMs != null ? cfg.settleMs : DEFAULTS.settleMs;
      const sinceInterrupt = Date.now() - lastInterruptAt;
      if (sinceInterrupt < settleMs) {
        await new Promise((r) => setTimeout(r, settleMs - sinceInterrupt));
        if (stale()) return { ok: false, reason: 'superseded' };
      }
      // A gesture-less speak() attempt (the autoplay on card entry) can leave
      // iOS's synthesizer wedged `paused` — everything queued after that waits
      // forever and `start` never fires, which is exactly a ▶ tap that stays
      // silent. resume() inside this (gesture-driven) call unsticks it, and is
      // a no-op on every other platform.
      try { speechSynthesis.resume(); } catch (_) {}
      const u = new SpeechSynthesisUtterance(clean);
      u.voice = v;
      u.lang = v.lang;
      u.rate = effRate;
      u.pitch = cfg.pitch || 1;
      // Wait for `start`, do NOT just check that speak() didn't throw.
      //
      // iOS silently IGNORES speak() when there was no user gesture: no exception,
      // no error event, no sound. Reporting success off a non-throwing call meant
      // claiming "playing…" while nothing came out — the single worst outcome for a
      // feature whose entire signal is audio the user may not be able to verify.
      // `start` is the only evidence that audio actually began.
      const started = await new Promise((resolve) => {
        let settled = false;
        const done = (v2) => { if (!settled) { settled = true; resolve(v2); } };
        try {
          u.addEventListener('start', () => { nativeMicMute(true); done(true); }, { once: true });
          u.addEventListener('error', () => { nativeMicMute(false); done(false); }, { once: true });
        } catch (_) { /* older impls: fall through to the timeout */ }
        try { speechSynthesis.speak(u); } catch (_) { done(false); }
        setTimeout(() => done(false), cfg.startTimeoutMs || DEFAULTS.startTimeoutMs);
      });
      if (!started) {
        // Only cancel if this call still owns the synthesizer. A stale timeout
        // firing cancel() would silence the NEXT card's live speech (observed:
        // "playing…" over silence — the worst outcome this module documents).
        if (stale()) return { ok: false, reason: 'superseded' };
        nativeMicMute(false);
        try { speechSynthesis.cancel(); } catch (_) {}
        return { ok: false, reason: 'blocked' };
      }
      const done = new Promise((resolve) => {
        const fin = () => { nativeMicMute(false); resolve(); };
        currentDone = fin;
        try {
          u.addEventListener('end', fin, { once: true });
          u.addEventListener('error', fin, { once: true });
        } catch (_) { fin(); }
      });
      return { ok: true, engine: 'browser', voice: v.voiceURI, done };
    }
  }

  // 返回音频字节的引擎（云端 / 自建）：整段下载完再播。
  async function speakBytes(clean, lang, e, myEpoch, rateOpt) {
    const stale = () => epoch !== myEpoch;
    const effRate = Math.max(0.25, Number(rateOpt) > 0 ? Number(rateOpt) : (Number(cfg.rate) || 1));
    let got;
    try {
      got = await getAudio(clean, lang);
    } catch (err) {
      return { ok: false, reason: err.code || 'http', status: err.status };
    }
    if (stale()) return { ok: false, reason: 'superseded' };
    // BEL-346 (B-22): Outside Drive Mode (#app-drive), play short interactive TTS clips
    // via Web Audio API when available so iOS WKWebView never hijacks Control Center /
    // Lock Screen with a stale Now Playing scrub widget (↺10 ▶ ↻10). Drive Mode keeps
    // <audio> so lock-screen playback & MediaSession controls continue working unchanged.
    const AudioCtx = !driveActiveNow()
      ? (typeof AudioContext !== 'undefined' ? AudioContext : (typeof webkitAudioContext !== 'undefined' ? webkitAudioContext : null))
      : null;
    if (AudioCtx && got.buf && got.buf.byteLength) {
      try {
        const wasCold = !webAudioCtx || webAudioCtx.state !== 'running';
        if (!webAudioCtx || webAudioCtx.state === 'closed') webAudioCtx = new AudioCtx();
        if (webAudioCtx.state === 'suspended') {
          await Promise.race([webAudioCtx.resume(), new Promise((r) => setTimeout(r, 400))]);
        }
        if (stale()) return { ok: false, reason: 'superseded' };
        if (webAudioCtx.state === 'running') {
          const decoded = await webAudioCtx.decodeAudioData(got.buf.slice(0));
          if (stale()) return { ok: false, reason: 'superseded' };
          // iOS CoreAudio hardware route wakes ~400-500ms after first output render on a cold
          // AudioContext; prime with silence and offset playback start so opening words never clip.
          // On warm AudioContext with NativeAudio.micMute, keep a 140ms lead-in so the async
          // WKScriptMessage('mic-mute', true) always reaches Swift and zeroes the 4096-sample tap
          // BEFORE speaker sample #0 plays (fixes B-21 Turn 2 self-echo on macOS).
          let startDelay = 0;
          if (wasCold) {
            startDelay = 0.55;
            try {
              const warm = webAudioCtx.createBufferSource();
              warm.buffer = webAudioCtx.createBuffer(1, Math.max(1, Math.round(webAudioCtx.sampleRate * startDelay)), webAudioCtx.sampleRate);
              warm.connect(webAudioCtx.destination);
              warm.start(0);
            } catch (_) {}
          } else if (hasNativeMicMute()) {
            startDelay = 0.14;
          }
          const rawDur = Number(decoded && decoded.duration) || 0;
          const playDur = audibleDurationOf(decoded);
          const rate = effRate;
          const startClock = Number(webAudioCtx.currentTime) || 0;
          const startAt = startDelay ? startClock + startDelay : startClock;
          const src = webAudioCtx.createBufferSource();
          src.buffer = decoded;
          src.playbackRate.value = rate;
          src.connect(webAudioCtx.destination);
          currentNode = src;
          let doneResolve;
          const done = new Promise((resolve) => { doneResolve = resolve; });
          currentDone = doneResolve;
          let finished = false;
          let endTimer = null;
          const finishOnce = () => {
            if (finished) return;
            finished = true;
            if (endTimer) {
              clearTimeout(endTimer);
              if (currentEndTimer === endTimer) currentEndTimer = null;
              endTimer = null;
            }
            if (currentNode === src) { currentNode = null; nativeMicMute(false); }
            try { src.onended = null; src.stop(0); } catch (_) {}
            try { src.disconnect(); } catch (_) {}
            if (currentDone === doneResolve) currentDone = null;
            doneResolve();
          };
          src.onended = finishOnce;
          nativeMicMute(true);
          if (playDur > 0 && rawDur > 0 && playDur < rawDur - 0.05) {
            src.start(startDelay ? startAt : 0, 0, playDur);
          } else {
            src.start(startDelay ? startAt : 0);
          }
          // BEL-380：以 AudioContext.currentTime（硬件音频时钟）守卫播放完成，避免 WKWebView
          // 延迟 1.5–2.5s 才派发 onended 导致「播放中」与禁用态久拖不消。
          if (playDur > 0 && Number.isFinite(startClock)) {
            const endAt = startAt + playDur / rate;
            let prevClock = startClock;
            let stalledChecks = 0;
            const armGuard = () => {
              if (finished || currentNode !== src) return;
              const nowClock = Number(webAudioCtx && webAudioCtx.currentTime);
              if (!Number.isFinite(nowClock)) return;
              const remSec = endAt - nowClock;
              if (remSec <= 0.02) {
                finishOnce();
                return;
              }
              if (nowClock <= prevClock) {
                stalledChecks += 1;
                if (stalledChecks >= 2) return; // 静态 mock / 暂停上下文交给 src.onended
              } else {
                prevClock = nowClock;
                stalledChecks = 0;
              }
              const waitMs = Math.max(30, Math.ceil((remSec + 0.06) * 1000));
              endTimer = setTimeout(armGuard, waitMs);
              currentEndTimer = endTimer;
            };
            const initialMs = Math.max(40, Math.ceil((startDelay + playDur / rate + 0.06) * 1000));
            endTimer = setTimeout(armGuard, initialMs);
            currentEndTimer = endTimer;
          }
          return { ok: true, engine: e.id, cached: got.cached, done };
        }
      } catch (_) {
        nativeMicMute(false);
        // Fall through seamlessly to <audio> if WebAudio decode/unlock fails.
      }
    }
    // data: URL from the raw bytes — never URL.createObjectURL: blob-URL media
    // is refused by the app's WKWebView (NotSupportedError), and a Blob restored
    // from IndexedDB may be a dangling file handle anyway. Inline base64 decodes
    // in every host we ship to.
    const url = 'data:' + (got.type || 'audio/mpeg') + ';base64,' + bufToBase64(got.buf);
    const audio = new Audio(url);
    audio.playbackRate = effRate;
    current = audio;
    let doneResolve;
    const done = new Promise((resolve) => { doneResolve = resolve; });
    audio.addEventListener('ended', () => {
      if (current === audio) { current = null; nativeMicMute(false); releaseAudio(audio); }
      doneResolve();
    }, { once: true });
    audio.addEventListener('error', () => {
      if (current === audio) { current = null; nativeMicMute(false); releaseAudio(audio); }
      doneResolve();
    }, { once: true });
    try {
      nativeMicMute(true);
      if (hasNativeMicMute()) {
        await new Promise((r) => setTimeout(r, 120));
        if (stale()) {
          if (current === audio) { current = null; nativeMicMute(false); releaseAudio(audio); }
          return { ok: false, reason: 'superseded' };
        }
      }
      await audio.play();
    } catch (err) {
      if (current === audio) { current = null; nativeMicMute(false); releaseAudio(audio); }
      // Autoplay policy, almost always. The caller keeps a visible ▶ button, so a
      // blocked autoplay is recoverable rather than a dead end.
      //
      // `detail` 是**给控制台的**，不是给界面的。它一度被 review.js 原样渲染到手机上
      // （见那边的注释）。留着它有价值 —— 「blocked」这个码本身分不出是自动播放策略
      // 还是解码失败 —— 但消费者必须自己决定放哪儿，这里只负责把事实说全。
      return { ok: false, reason: 'blocked', cached: got.cached,
        detail: String(err && err.name) + ' ' + String(err && err.message).slice(0, 100)
          + ' | ' + (got.type || '?') + ' ' + (got.buf ? got.buf.byteLength : 0) + 'B'
          + (got.cached ? ' cached' : ' fresh') };
    }
    currentDone = doneResolve;
    return { ok: true, engine: e.id, cached: got.cached, done };
  }

  // Is speech usable at all right now, without trying to play anything? Used to
  // decide whether to render the ▶ control — an engine that cannot possibly work
  // should not present a button that always fails.
  // text 可选：给了它，语言未知时就能按脚本挑音色（见 pickVoice）。
  // 不给的话行为与从前逐字相同 —— 调用方问的是「这个已知语言能不能读」。
  async function available(lang, waitMs, text) {
    // 「没配过」与「这个平台做不到」是两件事：前者的出路是去设置页，后者没有出路。
    // 合成一个 reason 会让界面只能说一句帮不上忙的话。
    if (!cfg.engineId) return { ok: false, reason: 'not_configured' };
    const e = engine();
    if (!e) return { ok: false, reason: 'unsupported' };
    if (e.type === 'device-speech') {
      if (typeof NativeSpeech === 'undefined' || !NativeSpeech.available()) return { ok: false, reason: 'unsupported' };
      // 模型有这个语言 ⇒ 能读；没有 ⇒ 看系统语音能不能兜（回落时行上具名）
      if (NativeSpeech.ttsLangs().indexOf(baseLang(lang) || scriptLang(text || '') || '') >= 0) return { ok: true };
      if (typeof speechSynthesis === 'undefined') return { ok: false, reason: 'no_voice' };
      const voices = await loadVoices(waitMs);
      return pickVoice(voices, lang, cfg.voice, text) ? { ok: true, fallback: 'lang' } : { ok: false, reason: undLang(lang) ? 'no_voice_und' : 'no_voice' };
    }
    if (e.type === 'browser') {
      if (typeof NativeSpeech !== 'undefined' && NativeSpeech.available()
          && await NativeSpeech.systemVoice(baseLang(lang) || scriptLang(text || '') || '')) return { ok: true };
      if (typeof speechSynthesis === 'undefined') return { ok: false, reason: 'unsupported' };
      const voices = await loadVoices(waitMs);
      if (!voices.length) return { ok: false, reason: 'unsupported' };
      if (!pickVoice(voices, lang, cfg.voice, text)) {
        return { ok: false, reason: undLang(lang) ? 'no_voice_und' : 'no_voice' };
      }
      return { ok: true };
    }
    return readiness(e);
  }

  // ─── reason → 人话 ────────────────────────────────────────────────────────
  // 这张表此前有**三份**：review.js（完整）、options.js（缺 not_configured）、
  // 而 App 的试听按钮**一份都没有**，直接把 `not_configured` 这种机器码印在屏幕上。
  // 同一次失败在三个面上说三种话，其中一种还不是话。
  //
  // 放在这里而不是某个 UI 文件里：reason 是这个模块产的，谁产它谁说它是什么意思
  // （`EngineTest.reason` 已经是这个形状）。`t` 由调用方传入 —— 这个文件在扩展页、
  // 宿主 App 两个宿主里跑，i18n 的取法不一样，而文案的**内容**必须一样。
  // `reason(code, t)` 是既有 ABI。BEL-230 起它也接 `reason(status, code, t)`：
  // 传输层同时知道 HTTP 状态与具名额度码，而调用方常常只拿到 reason 字符串 ——
  // 两种形状都收，避免为了一句话改 20 个调用点。
  function reason(codeOrStatus, codeOrT, maybeT) {
    let status = 0;
    let code = codeOrStatus;
    let t = codeOrT;
    if (typeof codeOrStatus === 'number') {
      status = codeOrStatus;
      code = typeof codeOrT === 'string' ? codeOrT : '';
      t = typeof maybeT === 'function' ? maybeT : ((k, d) => d);
    } else {
      t = typeof codeOrT === 'function' ? codeOrT : ((k, d) => d);
    }
    code = code == null ? '' : String(code);
    // 没有具名码时，5xx 仍然说「语音服务返回了错误」，不冒充额度问题。
    if (!code && status >= 500) code = 'http';
    if (/^http:[1-5]\d\d$/.test(code)) code = 'http';
    switch (code) {
      // ── 额度码（BEL-230）──────────────────────────────────────────────
      // 此前这五个码全落到 default 的「这句暂时读不出来」，用户只知道 HTTP 402，
      // 不知道是自己的免费额度用完了、池子空了，还是令牌失效。文案复用
      // grant_err_*（与设置页/听译同一批键），不另写第二份。
      case 'credit_exhausted': return t('grant_err_exhausted', '免费额度已经用完了。你可以填一把自己的 key 继续用（一把通吃翻译、朗读、转写），或者到社群里问问。');
      case 'grant_unavailable': return t('grant_err_unavailable', '不是你用完了 —— 是我们这边的免费额度池空了，正在补。先用自己的 key，或者稍后再来。');
      case 'grant_revoked': return t('grant_err_revoked', '这份免费额度已经停用了（退出登录或删除账号会停用它）。重新登录同一个账号就会回来，余额不变。');
      case 'grant_invalid': return t('grant_err_invalid', '这份免费额度认不出来了。到设置里重新领一次。');
      case 'model_not_allowed': return t('grant_err_model', '免费额度只能用它指定的那个模型。你在「分项」里改过模型 —— 改回去，或者填一把自己的 key。');
      case 'no_voice': return t('tts_no_voice', '系统里没有这门语言的语音');
      case 'no_voice_und': return t('tts_no_voice_und', '这张卡的语言未知 —— 在设置里选一个朗读语音后即可朗读');
      // 「没配过」与「这平台做不到」分开说 —— 前者有出路，后者没有。
      case 'not_configured': return t('tts_not_configured', '还没配语音引擎 —— 到「设置 › 朗读」里选一个');
      case 'unsupported': return t('tts_unsupported', '这个浏览器不提供内置语音');
      case 'assets': return t('tts_assets', '离线模型还没下载好 —— 到「设置 › 朗读」里下载，或换系统语音');
      case 'no_base': return t('tts_no_base', '还没填语音端点地址');
      case 'no_key': return t('tts_no_key', '还没填语音 API Key');
      case 'blocked': return t('tts_blocked', '浏览器拦下了自动播放，点一下播放');
      case 'speech_retired': return t('tts_retired', '该语音模型或端点已被服务商停服 —— 请在「设置 › 朗读」中换用设备内置语音或其他语音引擎');
      case 'http': return t('tts_http', '语音服务返回了错误');
      // 这三条是 1.6.5 加的失败码，此前一直落到下面那句「暂时读不出来」。
      // 补上不是锦上添花：删掉屏幕上的原始异常之后，不具名它们等于把这些失败
      // 变得比清理前更没信息 —— 那是把清理做成回归。
      case 'timeout': return t('tts_timeout', '语音服务超时了 —— 检查网络，或换一个语音端点');
      case 'network': return t('tts_network', '连不上语音服务 —— 检查网络和端点地址');
      // 离线包下载的三个协议码（2026-10-04）。**界面永远不该看到系统原文** ——
      // 真机上那句「Error Domain=NSURLErrorDomain Code=-1005…」就是这么漏出去的；
      // 原生改成只送码，这里负责把它拼成人话。`offline` 只在原生把重试**用完**之后才到得了这里
      // （它自己会带 resume data 续传、按退避重试约 100 分钟）。
      case 'offline': return t('tts_network', '连不上语音服务 —— 检查网络和端点地址');
      case 'sha': return t('tts_assets', '离线模型还没下载好 —— 到「设置 › 朗读」里下载，或换系统语音');
      case 'load': return t('tts_assets', '离线模型还没下载好 —— 到「设置 › 朗读」里下载，或换系统语音');
      case 'empty': return t('tts_empty', '这张卡没有可朗读的文字');
      default: return t('tts_failed', '这句暂时读不出来');
    }
  }

  return {
    DEFAULTS, sniffAudioType, audibleDurationOf,
    configure, engines, engineById, engine,
    loadVoices, onVoicesChanged, pickVoice, resolveVoice, voiceQuality, scriptLang, baseLang, undLang, cacheKey,
    getAudio, prefetch, speak, stop, available, test, reason,
    deviceStatus, ensureDeviceReady, downloadDevicePack, deviceAllModels,
    get config() { return cfg; },
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = LearnTTS;
