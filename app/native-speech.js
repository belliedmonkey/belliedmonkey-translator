// app/native-speech.js — 设备内置转写 / 设备内置朗读的 JS 一半（learning-design §9.6.1）。
// 原生一半是 app/native/speech-bridge.swift（通道 mtSpeech）。只在宿主 App 里存在；
// 扩展页与 Chrome 门禁里没有桥，`available()` 为 false，一切本机路的入口都从它这儿灰掉。
//
// 与 native-audio.js 同一套纪律：能力由桥探测（`probe()`），绝不嗅 UA；协议两组字符串
// 导出给契约测试和 .swift 的 case 对表；回调各自 try/catch。
// 注释里不写厂商名与端点 —— 中国版合规门扫的是整段 JS 文本，注释也算。
var NativeSpeech = (() => {
  const CHANNEL = 'mtSpeech';

  const PROTOCOL = {
    toNative: ['stt-probe', 'stt-assets', 'hw-caps', 'asr-remove', 'stt-start', 'stt-stop', 'tts-probe', 'tts-assets', 'tts-speak', 'tts-stop', 'tts-open-system-voices', 'tts-remove', 'lid-probe', 'lid-assets', 'vad-probe', 'vad-assets', 'vad-reset', 'turn-probe', 'turn-assets', 'se-probe', 'se-assets', 'doclayout-probe', 'doclayout-assets', 'doclayout-analyze', 'punct-probe', 'punct-assets', 'punct-segment', 'speaker-probe', 'speaker-assets', 'speaker-config', 'speaker-enroll-start', 'speaker-enroll-cancel', 'speaker-clear-self', 'speaker-reset', 'network',
      'grok-stt-open', 'grok-stt-pcm', 'grok-stt-cut', 'grok-stt-close'],
    fromNative: ['stt-state', 'hw-caps', 'assets-progress', 'stt-partial', 'stt-final', 'tts-state', 'tts-start', 'tts-end', 'tts-failed', 'tts-system-voices-open', 'lid-state', 'lid-result', 'lid-live', 'lid-trace', 'lid-paused', 'vad-state', 'vad-reset-done', 'turn-state', 'se-state', 'doclayout-state', 'doclayout-result', 'punct-state', 'punct-result', 'speaker-state', 'speaker-enroll-result', 'network',
      'grok-stt-event'],
  };

  // 最近一次探测的结论（`probeResult()` 同步可读，给 liveCapable 这类纯判断用）。
  // 形状：{ ok, reason, assets, locales }；reason ∈ os | locale | no-bridge | pending
  let sttProbe = { ok: false, reason: 'no-bridge', assets: 'missing', locales: [] };
  // 每个 locale 集合最近一次的**确定结论**（key = locales.join('|')）。探针超时时交回同一集合的
  // 上一次结论，而不是把「没探到」写成「缺失」——那会把已就绪误判成未就绪（问题 2/4）。
  const sttProbeCache = new Map();
  let sttSupported = [];   // 原生报的本机识别器支持的 locale（BCP-47）；空 = 还没探过 / 老壳不报
  let ttsProbe = { ok: false, reason: 'no-bridge', langs: [], system: false, systemLangs: [], systemTiers: {}, ttsCapabilities: null, installedPacks: [] };
  const ttsStateListeners = [];
  let ttsOpenVoiceWaiters = [];
  // 一次 stt-start 之后的事件接收者；`sttOpen` 返回的句柄关掉时清空。
  let sttSession = null;
  // 朗读：一次一句（JS 侧的 speakQueue 已经串行），id 对得上才回调。
  let speakJob = null;
  let ttsProbed = false;      // 桥答过一次 tts-state（含 system 字段）
  let lastModels = [];        // 上次 tts-probe 的模型清单：systemVoice() 重探时沿用，别把 Piper 的状态探没了
  const progressListeners = [];
  // 等待中的探测 Promise —— 是一串不是一个：入口刷新与设置变更会并发探两次，只留最后一个
  // 会让第一个 await 永远不落定（2026-09-12 门禁里就是这么挂住的）。
  //
  // **第 4 轮（113 报告问题 1/2/4）**：`stt-probe` / `stt-assets` 都带请求 id（`req`），原生在
  // 终态 `stt-state` 里原样带回；这里按 id 精确唤醒本 round。以前只有一个全局 `sttProbe` +
  // 一条 waiter 数组，任何一条 `stt-state` 会把**所有**在等的 round 一起唤醒 —— 首页入口探针
  // 会拿到首启包屏探针（或反过来）的结论，于是「资产已就绪」被误判成缺失。旧壳不带 `req` 时
  // 仍走旧的「唤醒全部」，行为不变。
  let sttWaiters = [], ttsWaiters = [];
  // BEL-362 P0-5：ttsProbe 在途去重 + 短 TTL 缓存，消除设置页单次打开/切页触发 2–3 次重复 tts-probe。
  const TTS_PROBE_TTL_MS = 10000;
  const ttsProbeCache = new Map();     // key -> { at, val }
  const ttsProbeInflight = new Map();  // key -> Promise
  let ttsProbeEpoch = 0;
  function ttsProbeKey(models) {
    if (!Array.isArray(models) || !models.length) return '';
    return models.map((m) => String((m && (m.dir || m.lang)) || '')).sort().join('|');
  }
  function invalidateTtsProbe() {
    ttsProbeEpoch++;
    ttsProbeCache.clear();
    ttsProbeInflight.clear();
  }
  let sttReqSeq = 0;
  const sttProbeReqs = new Map();   // req → finish(snapshot)：stt-probe 的收尾
  const sttAssetReqs = new Map();   // req → finish(sttProbe)：stt-assets 的收尾
  // BEL-449 / BEL-451 / BEL-455：硬件分档 + 磁盘空间快照（替代旧 5 名额系统限额）。
  let hwCapsSnap = null;
  let hwCapsWaiters = [];
  function defaultFlavor() {
    try { return (typeof window !== 'undefined' && window.MT_FLAVOR === 'china') ? 'china' : 'global'; } catch (_) { return 'global'; }
  }
  function defaultAsrManifests(o) {
    const f = (o && o.flavor) || defaultFlavor();
    const out = {};
    try {
      if (o && o.senseVoiceModels) out.senseVoiceModels = o.senseVoiceModels;
      else if (typeof mtDeviceSenseVoiceFor === 'function') out.senseVoiceModels = [mtDeviceSenseVoiceFor(f)];
    } catch (_) {}
    try {
      if (o && o.whisperModels) out.whisperModels = o.whisperModels;
      else if (typeof mtDeviceWhisperFor === 'function') out.whisperModels = [mtDeviceWhisperFor(f)];
    } catch (_) {}
    try {
      if (o && o.parakeetModels) out.parakeetModels = o.parakeetModels;
      else if (typeof mtDeviceParakeetFor === 'function') out.parakeetModels = [mtDeviceParakeetFor(f)];
    } catch (_) {}
    try {
      if (o && o.qwen3Models) out.qwen3Models = o.qwen3Models;
      else if (typeof mtDeviceQwen3AsrFor === 'function') out.qwen3Models = [mtDeviceQwen3AsrFor(f)];
    } catch (_) {}
    return out;
  }
  const PROBE_TIMEOUT_MS = 20000;   // 一条探针不落定不许把 warmTail 钉死（问题 2 的 0% 卡死）
  // 语种识别（LID，§9.6.1.3）：模型 = 探/装一处；`lidLast` = 最近一条判词（listen-model 据此归属）。
  let lidProbe = { ok: false, reason: 'no-bridge' };
  let lidWaiters = [];
  let lidLast = null;         // { lang, ms, at, kind: 'final'|'live' }
  const lidListeners = [];
  // 语音活动检测（VAD，2026-10-07）：难音频上 LID 的判词会乱跳，先让 silero VAD 判「是不是人说话」，
  // 只有话音才累计进 LID。**装不上不影响听译**（原生退回能量门）。
  let vadProbe = { ok: false, reason: 'no-bridge' };
  let vadWaiters = [];
  const vadResetWaiters = new Map();   // BEL-327：删候选 → 回执（req → finish）
  let vadResetSeq = 0;
  // BEL-415B：端侧语义轮次检测（Smart Turn BM12，9.80 MB）；失败不阻塞听译。
  let turnProbe = { ok: false, reason: 'no-bridge' };
  let turnWaiters = [];
  // BEL-470：端侧双分支流式语音降噪（GTCRN-2x C=32 v2，607 KB）；失败静默透传 Branch A Raw。
  let denoiseProbe = { ok: false, reason: 'no-bridge' };
  let denoiseWaiters = [];
  // BEL-469：端侧文档与截图版面分析（Egret-Medium CoreML W8A16）；失败静默回退 1D 行序。
  let docLayoutProbe = { ok: false, reason: 'no-bridge' };
  let docLayoutWaiters = [];
  const docLayoutAnalyzeWaiters = new Map();
  let docLayoutReqSeq = 0;
  // BEL-472：端侧 12+1 语流式标点与边界切分器 v2（零字符改写）；不可用/逐出时静默回退 streamCutter。
  let punctProbe = { ok: false, reason: 'no-bridge' };
  let punctWaiters = [];
  const punctSegmentWaiters = new Map();
  let punctReqSeq = 0;
  // BEL-474：端侧说话人声纹分离与 opt-in 自声抑制（CAM++ v2 INT8，易失 RAM 聚类）。
  let speakerProbe = { ok: false, state: 'assets', reason: 'no-bridge', hasSelf: false };
  let speakerWaiters = [];
  const speakerStateListeners = [];
  const speakerEnrollListeners = [];
  let netKind = 'unknown';
  let netWaiters = [];
  const netListeners = [];
  let sttStopsPending = 0;   // 自己发出去、还没收到「ended」回执的 stt-stop 数（见 _fromNative 里的注释）
  const wake = (list, v) => { const ws = list.splice(0); for (const w of ws) { try { w(v); } catch (_) {} } };

  function post(msg) {
    try { window.webkit.messageHandlers[CHANNEL].postMessage(msg); return true; } catch (_) { return false; }
  }
  function available() {
    try { return !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers[CHANNEL]); } catch (_) { return false; }
  }

  function _fromNative(msg) {
    if (!msg || typeof msg !== 'object') return;
    const t = msg.type;
    // 步 2b：Grok STT 走同一条 mtSpeech 通道，事件按 req 交给会话收件人（GrokStt 自己分派）。
    // 这里只做转发，不缓存、不记日志 —— 事件体里没有 key。
    if (t === 'grok-stt-event') {
      try { if (typeof GrokStt !== 'undefined' && GrokStt && typeof GrokStt._fromNative === 'function') GrokStt._fromNative(msg); } catch (_) {}
      return;
    }
    if (t === 'hw-caps') {
      hwCapsSnap = Object.assign({}, msg);
      delete hwCapsSnap.type;
      const ws = hwCapsWaiters.splice(0);
      for (const w of ws) { try { w(hwCapsResult()); } catch (_) {} }
      return;
    }
    if (t === 'stt-state') {
      // BEL-19 E1：软放行 / SV 恢复 / 硬回退。只搬 reason/phase/after_ms/计数，零内容；
      // DIAGLOG 的 SCHEMA 必须同版有 e1（否则会像 lid 一样被 push 静默丢掉）。
      if (msg.e1_fallback_reason) {
        try {
          DiagLog.push('e1', {
            reason: String(msg.e1_fallback_reason || ''),
            phase: String(msg.e1_phase || ''),
            after_ms: Number(msg.e1_after_ms) || 0,
            sv_finals: Number(msg.e1_sv_finals) || 0,
            sa_finals: Number(msg.e1_sa_finals) || 0,
          });
        } catch (_) {}
      }
      // 「ended」是 stt-stop 的回执，原生总晚一拍才到（postMessage 与 evaluateJavaScript 各排一次队）。
      // closeSocket() 紧接 openSocket()（改语言重连 / 结束后立刻再开）时，回执落在**新**会话开好之后 ——
      // 2026-09-14 起 test:listen F 段偶发失败就是它把刚开的会话当成「结束」杀掉了。所以自己叫停的每一路
      // 记一笔待收回执，回执到了只销账，不碰当前会话；只有没人等的「ended」（原生自己停了）才算当前会话结束。
      if (msg.state === 'ended' && sttStopsPending > 0) { sttStopsPending--; return; }
      // 本机识别器支持的 locale 清单（2026-09-17）：对话的语言下拉只列它支持的，由设备当场报出、不写死
      if (Array.isArray(msg.supported)) sttSupported = msg.supported.map(String);
      // 硬件能力与磁盘占用快照（BEL-449 / BEL-455，随 stt-state 捎带刷新）
      if (msg.hwCaps && typeof msg.hwCaps === 'object') {
        hwCapsSnap = Object.assign({}, msg.hwCaps);
      }
      if (msg.state === 'unsupported') sttProbe = { ok: false, reason: msg.reason || 'os', assets: 'missing', locales: sttProbe.locales };
      else if (msg.state === 'ready' && msg.assets) sttProbe = { ok: true, reason: '', assets: msg.assets, locales: sttProbe.locales };
      // 诊断（§0.6.1）：单点记录（stt-state ready 只有一条）——engines = 每门语言选了哪台
      // 识别器（st/dt），转写质量「混对被拖回旧引擎」的量化数据。原 per-waiter 记法重复，已撤。
      if (msg.state === 'ready') {
        try { DiagLog.push('probe', { kind: 'stt', ok: sttProbe.ok, reason: sttProbe.reason || '', assets: sttProbe.assets || '', engines: Array.isArray(msg.engines) ? msg.engines.join('|') : '' }); } catch (_) {}
      }
      // 终态：带 req 只唤醒本 round（第 4 轮修跨轮串话）；不带 req（旧壳 / 测试）唤醒全部，行为不变。
      const req = msg.req ? String(msg.req) : '';
      const terminal = (msg.state === 'unsupported' || (msg.state === 'ready' && !!msg.assets));
      if (terminal) {
        const snap = Object.assign({}, sttProbe);
        if (req) {
          const pf = sttProbeReqs.get(req);
          if (pf) { if (pf.key) sttProbeCache.set(pf.key, snap); try { pf.finish(snap); } catch (_) {} }
          const af = sttAssetReqs.get(req); if (af) { try { af(snap); } catch (_) {} }
        } else {
          wake(sttWaiters, snap);
          for (const pf of Array.from(sttProbeReqs.values())) { if (pf.key) sttProbeCache.set(pf.key, snap); try { pf.finish(snap); } catch (_) {} }
          for (const f of Array.from(sttAssetReqs.values())) { try { f(snap); } catch (_) {} }
        }
      }
      if (sttSession) {
        if (msg.state === 'ready' && !msg.assets) sttSession.fire('ready', {});
        else if (msg.state === 'failed') sttSession.fire('error', { reason: msg.reason || 'failed' });
        else if (msg.state === 'ended') { const s = sttSession; sttSession = null; s.fire('close', {}); }
        else if (msg.state === 'unsupported') sttSession.fire('error', { reason: msg.reason || 'os' });
      }
      return;
    }
    if (t === 'assets-progress') {
      for (const fn of progressListeners) { try { fn(msg); } catch (_) {} }
      return;
    }
    if (t === 'lid-state') {
      lidProbe = { ok: msg.state === 'ready', reason: msg.state === 'ready' ? '' : String(msg.reason || msg.state || 'assets') };
      wake(lidWaiters, lidProbe);
      return;
    }
    if (t === 'network') {
      netKind = String(msg.kind || 'unknown');
      wake(netWaiters, netKind);
      for (const fn of netListeners) { try { fn(netKind); } catch (_) {} }
      return;
    }
    if (t === 'vad-state') {
      vadProbe = { ok: msg.state === 'ready', reason: msg.state === 'ready' ? '' : String(msg.reason || msg.state || 'assets') };
      wake(vadWaiters, vadProbe);
      return;
    }
    if (t === 'vad-reset-done') {
      // BEL-327：删候选完成才让调用方去 ensureVad；否则会与旧文件抢跑。
      const done = vadResetWaiters.get(String(msg.req || ''));
      if (done) { vadResetWaiters.delete(String(msg.req || '')); done(true); }
      vadProbe = { ok: false, reason: 'assets' };
      return;
    }
    if (t === 'turn-state') {
      turnProbe = { ok: msg.state === 'ready', reason: msg.state === 'ready' ? '' : String(msg.reason || msg.state || 'assets') };
      wake(turnWaiters, turnProbe);
      return;
    }
    if (t === 'se-state') {
      denoiseProbe = { ok: msg.state === 'ready', reason: msg.state === 'ready' ? '' : String(msg.reason || msg.state || 'assets') };
      wake(denoiseWaiters, denoiseProbe);
      return;
    }
    if (t === 'doclayout-state') {
      docLayoutProbe = { ok: msg.state === 'ready', reason: msg.state === 'ready' ? '' : String(msg.reason || msg.state || 'assets') };
      wake(docLayoutWaiters, docLayoutProbe);
      return;
    }
    if (t === 'doclayout-result') {
      const req = String(msg.req || '');
      const finish = docLayoutAnalyzeWaiters.get(req);
      if (finish) {
        docLayoutAnalyzeWaiters.delete(req);
        finish({
          ok: !!msg.ok,
          reason: String(msg.reason || ''),
          lines: Array.isArray(msg.lines) ? msg.lines : [],
          blocks: Array.isArray(msg.blocks) ? msg.blocks : [],
        });
      }
      return;
    }
    if (t === 'punct-state') {
      punctProbe = { ok: msg.state === 'ready', reason: msg.state === 'ready' ? '' : String(msg.reason || msg.state || 'assets') };
      wake(punctWaiters, punctProbe);
      return;
    }
    if (t === 'punct-result') {
      const req = String(msg.req || '');
      const finish = punctSegmentWaiters.get(req);
      if (finish) {
        punctSegmentWaiters.delete(req);
        finish({
          ok: !!msg.ok,
          reason: String(msg.reason || ''),
          segments: Array.isArray(msg.segments) ? msg.segments : [],
          tail: typeof msg.tail === 'string' ? msg.tail : '',
          holdTail: !!msg.holdTail,
          tailHoldProb: typeof msg.tailHoldProb === 'number' ? msg.tailHoldProb : 0,
          elapsedMs: typeof msg.elapsedMs === 'number' ? msg.elapsedMs : 0,
        });
      }
      return;
    }
    if (t === 'speaker-state') {
      speakerProbe = {
        ok: msg.state === 'ready',
        state: String(msg.state || 'assets'),
        reason: msg.state === 'ready' ? '' : String(msg.reason || msg.state || 'assets'),
        hasSelf: !!msg.hasSelf,
      };
      wake(speakerWaiters, speakerProbe);
      for (const fn of speakerStateListeners) { try { fn(speakerProbe); } catch (_) {} }
      return;
    }
    if (t === 'speaker-enroll-result') {
      const nextHasSelf = (typeof msg.hasSelf === 'boolean') ? msg.hasSelf : !!speakerProbe.hasSelf;
      const ev = {
        state: String(msg.state || ''),
        ok: !!msg.ok,
        hasSelf: nextHasSelf,
        reason: String(msg.reason || ''),
        progress: (typeof msg.progress === 'number') ? msg.progress : undefined,
        seconds: (typeof msg.seconds === 'number') ? msg.seconds : undefined,
        rms: (typeof msg.rms === 'number') ? msg.rms : undefined,
      };
      speakerProbe = Object.assign({}, speakerProbe, { hasSelf: nextHasSelf });
      for (const fn of speakerEnrollListeners) { try { fn(ev); } catch (_) {} }
      return;
    }
    if (t === 'lid-result' || t === 'lid-live') {
      lidLast = { lang: String(msg.lang || ''), ms: (typeof msg.ms === 'number') ? msg.ms : 0, at: Date.now(), kind: t === 'lid-live' ? 'live' : 'final' };
      // 诊断（§0.6.1）：判词只记语言与时长 —— 零内容。
      try { DiagLog.push('lid', { lang: lidLast.lang, ms: lidLast.ms, kind: lidLast.kind }); } catch (_) {}
      for (const fn of lidListeners) { try { fn(lidLast); } catch (_) {} }
      return;
    }
    if (t === 'url-probe') {
      const r = urlProbes.get(msg.id);
      if (r) { urlProbes.delete(msg.id); r(!!msg.ok); }
      return;
    }
    if (t === 'stt-partial' || t === 'stt-final') {
      if (t === 'stt-final') {
        // 诊断（§0.6.1，2026-10-06 转写质量量化）：哪路出了定稿、多长、置信度 —— 零内容
        try { DiagLog.push('stt_final', { locale: String(msg.locale || ''), chars: String(msg.text || '').length, conf: (typeof msg.conf === 'number') ? msg.conf : undefined }); } catch (_) {}
      }
      if (sttSession) sttSession.fire(t === 'stt-final' ? 'final' : 'partial', msg);
      return;
    }
    if (t === 'tts-system-voices-open') {
      wake(ttsOpenVoiceWaiters, { ok: !!msg.ok, reason: String(msg.reason || '') });
      return;
    }
    if (t === 'tts-state') {
      const prev = ttsProbe || {};
      const hasSystem = Object.prototype.hasOwnProperty.call(msg, 'system');
      const nextTiers = (msg.systemTiers && typeof msg.systemTiers === 'object')
        ? Object.assign({}, msg.systemTiers)
        : (prev.systemTiers || {});
      const nextCaps = (msg.ttsCapabilities && typeof msg.ttsCapabilities === 'object')
        ? Object.assign({}, msg.ttsCapabilities)
        : (prev.ttsCapabilities || null);
      const nextPacks = Array.isArray(msg.installedPacks)
        ? msg.installedPacks.slice()
        : (Array.isArray(prev.installedPacks) ? prev.installedPacks.slice() : []);
      ttsProbe = {
        ok: msg.state === 'ready',
        reason: msg.state === 'ready' ? '' : (msg.reason || msg.state),
        langs: Array.isArray(msg.langs) ? msg.langs : [],
        system: hasSystem ? !!msg.system : !!prev.system,
        systemLangs: Array.isArray(msg.systemLangs)
          ? msg.systemLangs.map((l) => String(l).toLowerCase())
          : (Array.isArray(prev.systemLangs) ? prev.systemLangs.slice() : []),
        systemTiers: nextTiers,
        ttsCapabilities: nextCaps,
        installedPacks: nextPacks,
      };
      ttsProbed = true;
      try { DiagLog.push('probe', { kind: 'tts', ok: ttsProbe.ok, reason: ttsProbe.reason, assets: ttsProbe.assets, langs: (ttsProbe.langs || []).length }); } catch (_) {}
      wake(ttsWaiters, ttsProbe);
      for (const fn of ttsStateListeners) { try { fn(ttsProbe); } catch (_) {} }
      return;
    }
    if (t === 'tts-start' || t === 'tts-end' || t === 'tts-failed') {
      const job = speakJob;
      if (!job || job.id !== msg.id) return;
      if (t === 'tts-start') job.started(true);
      else if (t === 'tts-end') { speakJob = null; job.started(true); job.done(); }
      else {
        speakJob = null;
        // 诊断（§0.6.1）：#567 那类 reason:"load" 此前只进 WebKit 控制台 —— 真机上一个字节都回不来
        try { DiagLog.push('tts_engine', { phase: 'failed', fail_reason: String(msg.reason || 'failed') }); } catch (_) {}
        job.started(false); job.fail(msg.reason || 'failed');
      }
    }
  }

  // §0.6.1 诊断录音（2026-10-06）：JS 武装/收尾原生采集（默认关；文本 sidecar 只随音频包走）。
  function diagAudio(on, session, url, sidecar) {
    const body = { type: 'diag-audio', on: on ? 1 : 0 };
    if (on) { body.session = session || ''; body.url = url || ''; } else { body.sidecar = sidecar || ''; }
    return post(body);
  }

  // ── 转写 ─────────────────────────────────────────────────────────────────
  /** 探本机转写：{ ok, reason, assets, locales }。桥不在 ⇒ 立即 no-bridge。
   *  每个请求带一个 req id，只认原生带回同一个 id 的终态（跨轮不串话）；旧壳不带 req 时按
   *  「谁先到算谁的」兼容。超时交回上一次已知可用的结论（没有就报 timeout），不挂死调用方。 */
  function probe(locales) {
    const ls = Array.isArray(locales) ? locales.slice() : [];
    if (!available()) { sttProbe = { ok: false, reason: 'no-bridge', assets: 'missing', locales: ls }; return Promise.resolve(sttProbe); }
    const key = ls.join('|');
    // **不要把 sttProbe 设成 pending**：它是「最近一次确定的结论」，`liveCapable()` 同步读它。
    // 在途探针把全局打成 pending 会把首页入口/两个说话键瞬时灰掉（甚至超时后一直 pending）——
    // 第 4 轮问题 1 的另一半。本 round 的结果由返回的 Promise 单独带出。
    return new Promise((resolve) => {
      const req = 'p' + (++sttReqSeq);
      let done = false;
      let timer = null;
      const finish = (v) => {
        if (done) return;
        done = true;
        if (timer) { clearTimeout(timer); timer = null; }
        sttProbeReqs.delete(req);
        resolve(v);
      };
      timer = setTimeout(() => {
        const prior = sttProbeCache.get(key);
        finish(prior ? Object.assign({}, prior, { stale: true }) : { ok: false, reason: 'timeout', assets: 'missing', locales: ls, stale: true });
      }, PROBE_TIMEOUT_MS);
      sttProbeReqs.set(req, { key, finish });
      const body = Object.assign({ type: 'stt-probe', locales: ls, req }, defaultAsrManifests());
      if (!post(body)) { sttProbe = { ok: false, reason: 'no-bridge', assets: 'missing', locales: ls }; finish(sttProbe); }
    });
  }
  function probeResult() { return sttProbe; }
  function hwCapsResult() { return hwCapsSnap ? Object.assign({}, hwCapsSnap) : null; }
  function hwCaps() {
    if (!available()) return Promise.resolve(null);
    return new Promise((resolve) => {
      const t = setTimeout(() => resolve(hwCapsResult()), 2000);
      hwCapsWaiters.push((v) => { clearTimeout(t); resolve(v || hwCapsResult()); });
      if (!post({ type: 'hw-caps' })) { clearTimeout(t); resolve(hwCapsResult()); }
    });
  }
  function removeAsrPack(pack) {
    const id = String(pack || '').trim();
    if (!available() || !id) return Promise.resolve(hwCapsResult());
    return new Promise((resolve) => {
      const t = setTimeout(() => resolve(hwCapsResult()), 5000);
      hwCapsWaiters.push((v) => { clearTimeout(t); resolve(v || hwCapsResult()); });
      if (!post({ type: 'asr-remove', pack: id })) { clearTimeout(t); resolve(hwCapsResult()); }
    });
  }
  // ── 地址可用性探测（learning-design §9.6.1.1）：原生发 Range 0-0 的 GET，5 s 超时；2xx 算可用。
  //    ModelSources 用它决定「缓存的地址还能不能用」；桥不在 / 没回应 ⇒ false（当作不可用，交给下一级）。
  const urlProbes = new Map(); let probeSeq = 0;
  function probeUrl(url) {
    if (!available()) return Promise.resolve(false);
    const id = 'p' + (++probeSeq);
    return new Promise((resolve) => {
      urlProbes.set(id, resolve);
      if (!post({ type: 'url-probe', id, url: String(url) })) { urlProbes.delete(id); resolve(false); return; }
      setTimeout(() => { if (urlProbes.delete(id)) resolve(false); }, 6000);
    });
  }
  /** 本机识别器支持的 locale 清单（探过之后才有；空数组 = 不知道，调用方别据此过滤）。 */
  function supportedLocales() { return sttSupported.slice(); }

  /**
   * 下载缺的资产。kind: 'stt'（系统识别器的语言包）| 'tts'（离线朗读模型）。
   * onProgress 收原生的 assets-progress 原样 { kind, locale, fraction, state, reason? }。
   * 结束：stt ⇒ 再探一次拿最终态；tts ⇒ tts-state。失败 reject({ reason })。
   */
  function ensureAssets(kind, spec, onProgress, timeoutMs) {
    if (!available()) return Promise.reject({ reason: 'no-bridge' });
    let settle = null;
    const req = (kind === 'stt') ? ('a' + (++sttReqSeq)) : '';
    const promise = new Promise((resolve, reject) => {
      let failed = false;
      let failReason = '';
      let settled = false;
      let timer = null;
      const waiters = () => (kind === 'stt' ? sttWaiters : ttsWaiters);
      const detach = () => {
        const i = progressListeners.indexOf(fn); if (i >= 0) progressListeners.splice(i, 1);
        const ws = waiters();
        const j = ws.indexOf(finish); if (j >= 0) ws.splice(j, 1);
        if (req && sttAssetReqs.get(req) === finish) sttAssetReqs.delete(req);
        if (timer) { clearTimeout(timer); timer = null; }
      };
      // 收尾只发生一次。超时把 waiter 摘掉，免得下一次 stt-state 把还在等的那一轮一起唤醒。
      settle = (err, r) => {
        if (settled) return;
        settled = true;
        detach();
        if (kind === 'tts') invalidateTtsProbe();
        if (err) reject(err); else resolve(r);
      };
      // 进度也要认 req：并发两轮时，A 的 failed 不能把 B 判死（第 4 轮）。
      const fn = (m) => {
        if (settled || m.kind !== kind) return;
        if (req && m.req && String(m.req) !== req) return;
        try { onProgress && onProgress(m); } catch (_) {}
        if (m.state === 'failed') { failed = true; failReason = String(m.reason || 'download'); }
      };
      const finish = (r) => {
        // 原生报了 failed 就把它的 reason 带出去（以前丢成 'download'，屏上只剩一句「没动静」✗）
        if (failed || !r.ok) settle({ reason: failed ? (failReason || 'download') : (r.reason || 'failed') });
        else settle(null, r);
      };
      progressListeners.push(fn);
      const ms = Number(timeoutMs);
      if (ms > 0) {
        timer = setTimeout(() => settle({ reason: 'timeout' }), ms);
      }
      if (kind === 'stt') {
        sttWaiters.push(finish);
        if (req) sttAssetReqs.set(req, finish);
        const isObj = spec && !Array.isArray(spec) && typeof spec === 'object';
        const locales = isObj ? (Array.isArray(spec.locales) ? spec.locales : []) : (Array.isArray(spec) ? spec : []);
        const body = Object.assign({ type: 'stt-assets', locales, req }, defaultAsrManifests(isObj ? spec : null));
        if (isObj && spec.pack) body.pack = String(spec.pack);
        post(body);
      }
      else { invalidateTtsProbe(); ttsWaiters.push(finish); post({ type: 'tts-assets', models: spec }); }
    });
    // 切到另一门时把这一轮的 waiter 摘掉并拒绝，下一轮才能单独等自己的 stt-state。
    promise.cancel = () => { if (settle) settle({ reason: 'cancelled' }); };
    return promise;
  }

  // ── 语种识别（LID，§9.6.1.3）───────────────────────────────────────────────
  // 听译里「谁在说哪门语言」由端上模型判（sherpa-onnx SLID）——不再用手写文字系/置信度规则。
  // 模型 = sherpa-onnx-whisper-tiny（一个 zip 两个 onnx），走与 TTS 同一条下载/校验通道。
  /** 探 LID 模型装没装。{ ok, reason }。桥不在 ⇒ 立即 no-bridge。 */
  function lidProbeRun(model) {
    if (!available()) { lidProbe = { ok: false, reason: 'no-bridge' }; return Promise.resolve(lidProbe); }
    return new Promise((resolve) => {
      lidWaiters.push(resolve);
      if (!post({ type: 'lid-probe', models: [model] })) { lidProbe = { ok: false, reason: 'no-bridge' }; wake(lidWaiters, lidProbe); }
    });
  }
  /** 下 LID 模型（缺才下）。onProgress 收 assets-progress 原样 { kind:'lid', fraction, state, reason? }。 */
  function ensureLid(model, onProgress) {
    if (!available()) return Promise.reject({ reason: 'no-bridge' });
    return new Promise((resolve, reject) => {
      let failed = false, failReason = '';
      const fn = (m) => {
        if (m.kind !== 'lid') return;
        try { onProgress && onProgress(m); } catch (_) {}
        if (m.state === 'failed') { failed = true; failReason = String(m.reason || 'download'); }
      };
      progressListeners.push(fn);
      const finish = (r) => {
        const i = progressListeners.indexOf(fn); if (i >= 0) progressListeners.splice(i, 1);
        if (failed || !r.ok) reject({ reason: failed ? (failReason || 'download') : (r.reason || 'failed') }); else resolve(r);
      };
      lidWaiters.push(finish);
      if (!post({ type: 'lid-assets', models: [model] })) { const i = progressListeners.indexOf(fn); if (i >= 0) progressListeners.splice(i, 1); reject({ reason: 'no-bridge' }); }
    });
  }
  /** 订阅每一条判词（final = 一句定稿时判的；live = 边说边判的）。返回退订函数。 */
  function onLid(fn) {
    lidListeners.push(fn);
    return () => { const i = lidListeners.indexOf(fn); if (i >= 0) lidListeners.splice(i, 1); };
  }
  /** 最近一条判词 { lang, ms, at, kind } | null。 */
  function lidLatest() { return lidLast; }
  /** 最近一次 LID 探测结论。 */
  function lidResult() { return lidProbe; }

  // ── 语音活动检测（VAD，2026-10-07）───────────────────────────────────────────
  /** 探 VAD 装没装。{ ok, reason }。 */
  function vadProbeRun(model) {
    if (!available()) { vadProbe = { ok: false, reason: 'no-bridge' }; return Promise.resolve(vadProbe); }
    return new Promise((resolve) => {
      vadWaiters.push(resolve);
      if (!post({ type: 'vad-probe', models: [model] })) { vadProbe = { ok: false, reason: 'no-bridge' }; wake(vadWaiters, vadProbe); }
    });
  }
  /** 下 VAD 模型（644KB，缺才下）。**失败不该拦住听译** —— 调用方 catch 后照常走。 */
  function ensureVad(model, onProgress) {
    if (!available()) return Promise.reject({ reason: 'no-bridge' });
    return new Promise((resolve, reject) => {
      let failed = false, failReason = '';
      const fn = (m) => {
        if (m.kind !== 'vad') return;
        try { onProgress && onProgress(m); } catch (_) {}
        if (m.state === 'failed') { failed = true; failReason = String(m.reason || 'download'); }
      };
      progressListeners.push(fn);
      const finish = (r) => {
        const i = progressListeners.indexOf(fn); if (i >= 0) progressListeners.splice(i, 1);
        if (failed || !r.ok) reject({ reason: failed ? (failReason || 'download') : (r.reason || 'failed') }); else resolve(r);
      };
      vadWaiters.push(finish);
      if (!post({ type: 'vad-assets', models: [model] })) { const i = progressListeners.indexOf(fn); if (i >= 0) progressListeners.splice(i, 1); reject({ reason: 'no-bridge' }); }
    });
  }
  /** 最近一次 VAD 探测结论。 */
  function vadResult() { return vadProbe; }
  /** BEL-327：手动重试的「删掉本地候选再下」。等原生删完再返回，最多等 2 s。 */
  function resetVad(model) {
    if (!available()) return Promise.resolve(false);
    return new Promise((resolve) => {
      const req = 'vr' + (++vadResetSeq);
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        vadResetWaiters.delete(req);
        resolve(!!ok);
      };
      const timer = setTimeout(() => finish(false), 2000);
      vadResetWaiters.set(req, finish);
      if (!post({ type: 'vad-reset', models: [model], req })) finish(false);
    });
  }

  // ── 端侧语义轮次检测（Smart Turn BM12，BEL-415B，2026-12-18）──────────────────
  function turnProbeRun(model) {
    if (!available()) { turnProbe = { ok: false, reason: 'no-bridge' }; return Promise.resolve(turnProbe); }
    return new Promise((resolve) => {
      turnWaiters.push(resolve);
      if (!post({ type: 'turn-probe', models: [model] })) { turnProbe = { ok: false, reason: 'no-bridge' }; wake(turnWaiters, turnProbe); }
    });
  }
  function ensureTurn(model, onProgress) {
    if (!available()) return Promise.reject({ reason: 'no-bridge' });
    return new Promise((resolve, reject) => {
      let failed = false, failReason = '';
      const fn = (m) => {
        if (m.kind !== 'turn') return;
        try { onProgress && onProgress(m); } catch (_) {}
        if (m.state === 'failed') { failed = true; failReason = String(m.reason || 'download'); }
      };
      progressListeners.push(fn);
      const finish = (r) => {
        const i = progressListeners.indexOf(fn); if (i >= 0) progressListeners.splice(i, 1);
        if (failed || !r.ok) reject({ reason: failed ? (failReason || 'download') : (r.reason || 'failed') }); else resolve(r);
      };
      turnWaiters.push(finish);
      if (!post({ type: 'turn-assets', models: [model] })) { const i = progressListeners.indexOf(fn); if (i >= 0) progressListeners.splice(i, 1); reject({ reason: 'no-bridge' }); }
    });
  }
  function turnResult() { return turnProbe; }

  // ── 端侧双分支流式降噪（GTCRN-2x C=32 v2，BEL-470）──────────────────────────
  function denoiseProbeRun(model) {
    if (!available()) { denoiseProbe = { ok: false, reason: 'no-bridge' }; return Promise.resolve(denoiseProbe); }
    return new Promise((resolve) => {
      denoiseWaiters.push(resolve);
      if (!post({ type: 'se-probe', models: [model] })) { denoiseProbe = { ok: false, reason: 'no-bridge' }; wake(denoiseWaiters, denoiseProbe); }
    });
  }
  function ensureDenoise(model, onProgress) {
    if (!available()) return Promise.reject({ reason: 'no-bridge' });
    return new Promise((resolve, reject) => {
      let failed = false, failReason = '';
      const fn = (m) => {
        if (m.kind !== 'denoise') return;
        try { onProgress && onProgress(m); } catch (_) {}
        if (m.state === 'failed') { failed = true; failReason = String(m.reason || 'download'); }
      };
      progressListeners.push(fn);
      const finish = (r) => {
        const i = progressListeners.indexOf(fn); if (i >= 0) progressListeners.splice(i, 1);
        if (failed || !r.ok) reject({ reason: failed ? (failReason || 'download') : (r.reason || 'failed') }); else resolve(r);
      };
      denoiseWaiters.push(finish);
      if (!post({ type: 'se-assets', models: [model] })) { const i = progressListeners.indexOf(fn); if (i >= 0) progressListeners.splice(i, 1); reject({ reason: 'no-bridge' }); }
    });
  }
  function denoiseResult() { return denoiseProbe; }

  // ── 端侧文档与截图版面分析（Egret-Medium CoreML + XY-Cut++，BEL-469）────────
  function docLayoutProbeRun(model) {
    if (!available()) { docLayoutProbe = { ok: false, reason: 'no-bridge' }; return Promise.resolve(docLayoutProbe); }
    return new Promise((resolve) => {
      docLayoutWaiters.push(resolve);
      if (!post({ type: 'doclayout-probe', models: [model] })) { docLayoutProbe = { ok: false, reason: 'no-bridge' }; wake(docLayoutWaiters, docLayoutProbe); }
    });
  }
  function ensureDocLayout(model, onProgress) {
    if (!available()) return Promise.reject({ reason: 'no-bridge' });
    return new Promise((resolve, reject) => {
      let failed = false, failReason = '';
      const fn = (m) => {
        if (m.kind !== 'doclayout') return;
        try { onProgress && onProgress(m); } catch (_) {}
        if (m.state === 'failed') { failed = true; failReason = String(m.reason || 'download'); }
      };
      progressListeners.push(fn);
      const finish = (r) => {
        const i = progressListeners.indexOf(fn); if (i >= 0) progressListeners.splice(i, 1);
        if (failed || !r.ok) reject({ reason: failed ? (failReason || 'download') : (r.reason || 'failed') }); else resolve(r);
      };
      docLayoutWaiters.push(finish);
      if (!post({ type: 'doclayout-assets', models: [model] })) { const i = progressListeners.indexOf(fn); if (i >= 0) progressListeners.splice(i, 1); reject({ reason: 'no-bridge' }); }
    });
  }
  function docLayoutResult() { return docLayoutProbe; }

  // ── 端侧说话人声纹分离与 opt-in 自声抑制（CAM++ v2，BEL-474）────────────────
  function speakerProbeRun(model) {
    if (!available()) { speakerProbe = { ok: false, reason: 'no-bridge', hasSelf: false }; return Promise.resolve(speakerProbe); }
    return new Promise((resolve) => {
      speakerWaiters.push(resolve);
      if (!post({ type: 'speaker-probe', models: [model] })) { speakerProbe = { ok: false, reason: 'no-bridge', hasSelf: false }; wake(speakerWaiters, speakerProbe); }
    });
  }
  function ensureSpeaker(model, onProgress) {
    if (!available()) return Promise.reject({ reason: 'no-bridge' });
    return new Promise((resolve, reject) => {
      let failed = false, failReason = '';
      const fn = (m) => {
        if (m.kind !== 'speaker') return;
        try { onProgress && onProgress(m); } catch (_) {}
        if (m.state === 'failed') { failed = true; failReason = String(m.reason || 'download'); }
      };
      progressListeners.push(fn);
      const finish = (r) => {
        const i = progressListeners.indexOf(fn); if (i >= 0) progressListeners.splice(i, 1);
        if (failed || !r.ok) reject({ reason: failed ? (failReason || 'download') : (r.reason || 'failed') }); else resolve(r);
      };
      speakerWaiters.push(finish);
      if (!post({ type: 'speaker-assets', models: [model] })) { const i = progressListeners.indexOf(fn); if (i >= 0) progressListeners.splice(i, 1); reject({ reason: 'no-bridge' }); }
    });
  }
  function speakerResult() { return speakerProbe; }
  function speakerConfigure(opts) {
    if (!available()) return false;
    return post({
      type: 'speaker-config',
      enabled: !!(opts && opts.enabled),
      selfSuppression: !!(opts && opts.selfSuppression),
    });
  }
  function speakerEnrollStart() { return available() ? post({ type: 'speaker-enroll-start' }) : false; }
  function speakerEnrollCancel() { return available() ? post({ type: 'speaker-enroll-cancel' }) : false; }
  function speakerClearSelf() { return available() ? post({ type: 'speaker-clear-self' }) : false; }
  function speakerReset() { return available() ? post({ type: 'speaker-reset' }) : false; }
  function onSpeakerState(fn) {
    if (typeof fn !== 'function') return () => {};
    speakerStateListeners.push(fn);
    return () => { const i = speakerStateListeners.indexOf(fn); if (i >= 0) speakerStateListeners.splice(i, 1); };
  }
  function onSpeakerEnroll(fn) {
    if (typeof fn !== 'function') return () => {};
    speakerEnrollListeners.push(fn);
    return () => { const i = speakerEnrollListeners.indexOf(fn); if (i >= 0) speakerEnrollListeners.splice(i, 1); };
  }
  function docLayoutAnalyze(dataUri, lines, timeoutMs) {
    if (!available() || !dataUri) return Promise.resolve({ ok: false, reason: 'no-bridge', lines: [], blocks: [] });
    return new Promise((resolve) => {
      const req = 'dl-' + (++docLayoutReqSeq);
      let settled = false;
      const finish = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        docLayoutAnalyzeWaiters.delete(req);
        resolve(res);
      };
      const timer = setTimeout(() => finish({ ok: false, reason: 'timeout', lines: [], blocks: [] }), Number(timeoutMs) > 0 ? Number(timeoutMs) : 45000);
      docLayoutAnalyzeWaiters.set(req, finish);
      const msg = { type: 'doclayout-analyze', req, dataUri: String(dataUri) };
      if (Array.isArray(lines) && lines.length) msg.lines = lines;
      if (!post(msg)) finish({ ok: false, reason: 'no-bridge', lines: [], blocks: [] });
    });
  }

  // ── 端侧 12+1 语流式标点与边界切分器 v2（BEL-472，零改写，缺包/逐出静默回落 streamCutter）──
  function punctDefaultEnabledForTier(tier) {
    return tier === 'high_spec' || tier === 'desktop_pro';
  }
  function punctProbeRun(model) {
    if (!available()) { punctProbe = { ok: false, reason: 'no-bridge' }; return Promise.resolve(punctProbe); }
    return new Promise((resolve) => {
      punctWaiters.push(resolve);
      if (!post({ type: 'punct-probe', models: [model] })) { punctProbe = { ok: false, reason: 'no-bridge' }; wake(punctWaiters, punctProbe); }
    });
  }
  function ensurePunct(model, onProgress) {
    if (!available()) return Promise.reject({ reason: 'no-bridge' });
    return new Promise((resolve, reject) => {
      let failed = false, failReason = '';
      const fn = (m) => {
        if (m.kind !== 'punct') return;
        try { onProgress && onProgress(m); } catch (_) {}
        if (m.state === 'failed') { failed = true; failReason = String(m.reason || 'download'); }
      };
      progressListeners.push(fn);
      const finish = (r) => {
        const i = progressListeners.indexOf(fn); if (i >= 0) progressListeners.splice(i, 1);
        if (failed || !r.ok) reject({ reason: failed ? (failReason || 'download') : (r.reason || 'failed') }); else resolve(r);
      };
      punctWaiters.push(finish);
      if (!post({ type: 'punct-assets', models: [model] })) { const i = progressListeners.indexOf(fn); if (i >= 0) progressListeners.splice(i, 1); reject({ reason: 'no-bridge' }); }
    });
  }
  function punctResult() { return punctProbe; }
  function punctSegment(text, opts) {
    const o = opts || {};
    if (!available() || !text) return Promise.resolve({ ok: false, reason: 'no-bridge', segments: [], tail: '', holdTail: false, tailHoldProb: 0, elapsedMs: 0 });
    return new Promise((resolve) => {
      const req = 'pt-' + (++punctReqSeq);
      let settled = false;
      const finish = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        punctSegmentWaiters.delete(req);
        resolve(res);
      };
      const ms = Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : 500;
      const timer = setTimeout(() => finish({ ok: false, reason: 'timeout', segments: [], tail: '', holdTail: false, tailHoldProb: 0, elapsedMs: ms }), ms);
      punctSegmentWaiters.set(req, finish);
      const msg = { type: 'punct-segment', req, text: String(text), lang: String(o.lang || 'en'), flush: !!o.flush };
      if (!post(msg)) finish({ ok: false, reason: 'no-bridge', segments: [], tail: '', holdTail: false, tailHoldProb: 0, elapsedMs: 0 });
    });
  }

  // 蜂窝 / Wi-Fi（改稿 F）。桥不在时退回 navigator.connection；探不到就报 unknown，不拦下载。
  function networkKind() {
    try {
      if (typeof window !== 'undefined' && window.__mtNetworkKind) return Promise.resolve(String(window.__mtNetworkKind));
    } catch (_) {}
    if (!available()) {
      try {
        const c = navigator.connection || navigator.mozConnection;
        if (c && /cell/i.test(String(c.type || ''))) return Promise.resolve('cellular');
        if (c && /wifi|ethernet/i.test(String(c.type || ''))) return Promise.resolve('wifi');
      } catch (_) {}
      return Promise.resolve(netKind || 'unknown');
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(netKind || 'unknown'), 800);
      netWaiters.push((k) => { clearTimeout(timer); resolve(k || 'unknown'); });
      if (!post({ type: 'network' })) { clearTimeout(timer); resolve(netKind || 'unknown'); }
    });
  }
  function onNetwork(fn) {
    netListeners.push(fn);
    return () => { const i = netListeners.indexOf(fn); if (i >= 0) netListeners.splice(i, 1); };
  }

  /**
   * 开一路本机转写。与 WsTranscribe.open 同一个返回形状：{ sendPcm(){}, close() }，
   * 事件 ready / partial / final / error / close 走 onEvent(kind, payload)。
   * 本机路不吃 JS 送的 PCM（音频留在原生），sendPcm 是空操作 —— 保留它只是为了让
   * listen.js 对两条路一视同仁。
   */
  function sttOpen(o) {
    const onEvent = (o && o.onEvent) || (() => {});
    const session = {
      closed: false,
      fire(kind, payload) { if (this.closed && kind !== 'close') return; try { onEvent(kind, payload); } catch (_) {} },
    };
    if (sttSession) { const s = sttSession; sttSession = null; s.closed = true; }   // 原生的 stt-start 静默停掉在跑的那一路（不回 ended，那是 stt-stop 的回执）
    sttSession = session;
    const body = Object.assign({ type: 'stt-start', locales: (o && o.locales) || [] }, defaultAsrManifests(o));
    if (o && o.vadMs) body.vadMs = o.vadMs;
    if (o && o.vadLevel) body.vadLevel = o.vadLevel;
    if (o && o.lane) body.lane = o.lane;
    if (o && o.preferredPack) body.preferredPack = String(o.preferredPack);
    // BEL-337：对话 / PTT 原生 emit 闸；字幕不传或传 off。
    if (o && o.emitPolicy) body.emitPolicy = o.emitPolicy;
    if (!post(body)) { sttSession = null; setTimeout(() => session.fire('error', { reason: 'no-bridge' }), 0); }
    return {
      sendPcm() {},
      // 立刻收口这一句（按住说松手 / 退出锁定）：不等 400ms 静音检测 —— 句子的结束由人决定。
      cut() { if (!session.closed && sttSession === session) post({ type: 'stt-cut' }); },
      close() {
        if (session.closed) return;
        session.closed = true;
        if (sttSession === session) { sttSession = null; if (post({ type: 'stt-stop' })) sttStopsPending++; }
      },
    };
  }

  // 语种判定暂停 / 恢复（按住说期间）。原生回一条 `lid-paused`（on:1/0），DiagLog 与测试可读。
  // BEL-370: 携带 lang 同步给原生 emitGate，避免非激活侧串台覆盖或击败当前 PTT 语种。
  function lidPause(on, lang) {
    if (!available()) return false;
    if (on && lang) return post({ type: 'lid-pause', lang: String(lang) });
    return post({ type: on ? 'lid-pause' : 'lid-resume' });
  }

  // ── 朗读 ─────────────────────────────────────────────────────────────────
  /** 探本机朗读：models 是清单（见 listen.js 的 DEVICE_TTS_MODELS）。结论 { ok, reason, langs }。 */
  function ttsProbeRun(models, opts) {
    if (!available()) { ttsProbe = { ok: false, reason: 'no-bridge', langs: [], system: false, systemLangs: [] }; return Promise.resolve(ttsProbe); }
    lastModels = models || lastModels;
    const key = ttsProbeKey(lastModels);
    const force = !!(opts && opts.force);
    if (!force) {
      const hit = ttsProbeCache.get(key);
      if (hit && (Date.now() - hit.at) < TTS_PROBE_TTL_MS) return Promise.resolve(hit.val);
      const pending = ttsProbeInflight.get(key);
      if (pending) return pending;
    }
    const myEpoch = ttsProbeEpoch;
    const p = new Promise((resolve) => {
      ttsWaiters.push((res) => {
        if (ttsProbeInflight.get(key) === p) ttsProbeInflight.delete(key);
        if (myEpoch === ttsProbeEpoch && res && res.reason !== 'no-bridge') {
          ttsProbeCache.set(key, { at: Date.now(), val: res });
        }
        resolve(res);
      });
      if (!post({ type: 'tts-probe', models: lastModels })) {
        ttsProbe = { ok: false, reason: 'no-bridge', langs: [], system: false, systemLangs: [] };
        wake(ttsWaiters, ttsProbe);
      }
    });
    ttsProbeInflight.set(key, p);
    return p;
  }
  function ttsLangs() { return ttsProbe.langs.slice(); }
  function ttsSystemTiers() {
    return (ttsProbe && ttsProbe.systemTiers && typeof ttsProbe.systemTiers === 'object')
      ? Object.assign({}, ttsProbe.systemTiers) : {};
  }
  function ttsCapabilities() {
    return (ttsProbe && ttsProbe.ttsCapabilities && typeof ttsProbe.ttsCapabilities === 'object')
      ? Object.assign({}, ttsProbe.ttsCapabilities) : null;
  }
  function ttsInstalledPacks() {
    return (ttsProbe && Array.isArray(ttsProbe.installedPacks)) ? ttsProbe.installedPacks.slice() : [];
  }
  function onTtsState(fn) {
    if (typeof fn !== 'function') return () => {};
    ttsStateListeners.push(fn);
    return () => { const i = ttsStateListeners.indexOf(fn); if (i >= 0) ttsStateListeners.splice(i, 1); };
  }
  /** BEL-471 v2：macOS 打开系统「朗读内容」设置；iOS/iPadOS 返 { ok:false, reason:'ios_manual_only' }。 */
  function openSystemVoices() {
    if (!available()) return Promise.resolve({ ok: false, reason: 'no-bridge' });
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (done) return; done = true; clearTimeout(t); resolve(v); };
      const t = setTimeout(() => finish({ ok: false, reason: 'timeout' }), 2000);
      ttsOpenVoiceWaiters.push(finish);
      if (!post({ type: 'tts-open-system-voices' })) finish({ ok: false, reason: 'no-bridge' });
    });
  }
  /** BEL-471 v2：删除单个离线朗读包并等待最新 tts-state（仅当前设备生效）。 */
  function removeTtsPack(pack) {
    const id = String(pack || '').trim();
    if (!available() || !id) return Promise.resolve(ttsProbe);
    invalidateTtsProbe();
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (done) return; done = true; clearTimeout(t); resolve(v || ttsProbe); };
      const t = setTimeout(() => finish(ttsProbe), 5000);
      ttsWaiters.push(finish);
      if (!post({ type: 'tts-remove', pack: id })) finish(ttsProbe);
    });
  }
  /**
   * 系统语音的原生后端能不能读这个语言（小写基础语言，如 'zh'）。没探过就先探一次（沿用上次的模型清单，
   * 不会把 Piper 的 langs 冲掉）；桥不答 ⇒ 1.5 s 后当不能，由调用方走 WebKit。老桥（没有 system 字段）恒 false。
   */
  function systemVoice(lang) {
    if (!available()) return Promise.resolve(false);
    const has = () => !!(ttsProbe.system && (!lang || ttsProbe.systemLangs.indexOf(String(lang).toLowerCase()) >= 0));
    if (ttsProbed) return Promise.resolve(has());
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 1500);
      ttsProbeRun(lastModels).then(() => { clearTimeout(timer); resolve(has()); });
    });
  }

  /**
   * 念一句。返回 { started: Promise<bool>, done: Promise<void> }：started 在首块出声（或失败）时落定，
   * done 在最后一块播完时落定；失败时 done reject({ reason })。lang 不在 ttsLangs() 里由调用方先回落。
   */
  function speak(o) {
    const id = (o && o.id) || ('tts-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
    let started, done, fail;
    const startedP = new Promise((r) => { started = r; });
    const doneP = new Promise((r, j) => { done = r; fail = j; });
    doneP.catch(() => {});
    if (speakJob) { const j = speakJob; speakJob = null; j.started(false); j.fail('superseded'); }
    speakJob = { id, started, done, fail };
    const payload = {
      type: 'tts-speak', id, text: String((o && o.text) || ''), lang: String((o && o.lang) || ''), rate: (o && o.rate) || 1,
      backend: String((o && o.backend) || ''), voice: String((o && o.voice) || ''),
    };
    if (o && o.pack) payload.pack = String(o.pack);
    if (!available() || !post(payload)) {
      speakJob = null; started(false); fail('no-bridge');
    }
    return { id, started: startedP, done: doneP };
  }
  function stop() {
    if (speakJob) { const j = speakJob; speakJob = null; j.started(false); j.fail('stopped'); }
    post({ type: 'tts-stop' });
  }

  return { CHANNEL, PROTOCOL, available, probe, probeResult, probeUrl, supportedLocales, hwCaps, hwCapsResult, removeAsrPack, ensureAssets, sttOpen, ttsProbe: ttsProbeRun, invalidateTtsProbe, ttsLangs, ttsSystemTiers, ttsCapabilities, ttsInstalledPacks, onTtsState, openSystemVoices, removeTtsPack, systemVoice, speak, stop, _fromNative, diagAudio,
    lidProbe: lidProbeRun, ensureLid, onLid, lidLatest, lidResult, lidPause, vadProbe: vadProbeRun, ensureVad, vadResult, resetVad,
    turnProbe: turnProbeRun, ensureTurn, turnResult,
    denoiseProbe: denoiseProbeRun, ensureDenoise, denoiseResult,
    docLayoutProbe: docLayoutProbeRun, ensureDocLayout, docLayoutResult, docLayoutAnalyze,
    punctProbe: punctProbeRun, ensurePunct, punctResult, punctSegment, punctDefaultEnabledForTier,
    speakerProbe: speakerProbeRun, ensureSpeaker, speakerResult, speakerConfigure, speakerEnrollStart, speakerEnrollCancel, speakerClearSelf, speakerReset, onSpeakerState, onSpeakerEnroll,
    networkKind, onNetwork };
})();
