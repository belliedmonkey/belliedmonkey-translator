// learn/speech-input.js — 语音输入 (§9.4): record the user's own voice at their
// explicit tap, transcribe it via the USER'S OWN transcribe-compat endpoint, and
// DISCARD the recording. See docs/learning-design.md §9.4 and §10 Gate C.
//
// Privacy contract, enforced by construction: the blob exists only between stop()
// and the transcription response — it never touches IndexedDB, never enters the
// sync chunk, and goes only to the endpoint the user configured. The browser's own
// SpeechRecognition (recordings to vendor servers) is permanently rejected (§12)
// and is not used anywhere in this file.
//
// Capability semantics (§5.2/§5.4): no engine configured, or no microphone API on
// this host ⇒ `capable()` is false ⇒ the 说 exercise DOES NOT EXIST — never a
// disabled button with an apology.
//
// EXTENSION PAGES ONLY (and the app's WKWebView) — same hosts as tts.js.

var LearnSpeech = (() => {
  let cfg = { engineId: '', baseUrl: '', apiKey: '', keyOwner: '', model: '' };

  function configure(c) { cfg = Object.assign({}, cfg, c || {}); }

  function engineInfo() {
    const list = (typeof window !== 'undefined' && window.MT_STT_ENGINES) || [];
    return list.find((e) => e.id === cfg.engineId) || null;
  }

  // Engine-side readiness, with a named reason — same shape as LearnTTS.available.
  // The judgement itself lives in content/stt-state.js (one copy for 说题 / 字幕 / 弹窗).
  function engineReady() {
    return SttState.fileReady({ sttEngine: cfg.engineId, sttBaseUrl: cfg.baseUrl, sttApiKey: cfg.apiKey, sttModel: cfg.model });
  }

  function micPresent() {
    return !!(typeof navigator !== 'undefined' && navigator.mediaDevices
      && navigator.mediaDevices.getUserMedia
      && typeof MediaRecorder !== 'undefined');
  }

  function capable() { return engineReady().ok && micPresent(); }

  // Container preference: Safari records mp4/aac, Chrome webm/opus. The FILENAME
  // extension must match the container — a mismatch is where whisper-compatible
  // servers typically reject the upload.
  const MIMES = [
    { mime: 'audio/mp4', ext: 'm4a' },
    { mime: 'audio/webm;codecs=opus', ext: 'webm' },
    { mime: 'audio/webm', ext: 'webm' },
  ];
  function pickMime() {
    try {
      if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported) {
        for (const m of MIMES) if (MediaRecorder.isTypeSupported(m.mime)) return m;
      }
    } catch (_) {}
    return { mime: '', ext: 'webm' };
  }

  // Start recording. Returns { stop(): Promise<{blob, ext}>, cancel() }. The mic
  // tracks are ALWAYS stopped, on every path — a stuck recording indicator is a
  // trust bug, not a cosmetic one.
  async function startRecording() {
    if (!micPresent()) { const e = new Error('no microphone API'); e.code = 'no_mic'; throw e; }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      const e = new Error('microphone denied'); e.code = 'mic_denied'; throw e;
    }
    const release = () => {
      try { stream.getTracks().forEach((t) => { try { t.stop(); } catch (_) {} }); } catch (_) {}
    };
    const m = pickMime();
    let rec;
    try {
      rec = m.mime ? new MediaRecorder(stream, { mimeType: m.mime }) : new MediaRecorder(stream);
    } catch (err) {
      release();
      const e = new Error('recorder unsupported'); e.code = 'unsupported'; throw e;
    }
    const chunks = [];
    rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
    const stopped = new Promise((resolve) => { rec.onstop = () => resolve(); });
    rec.start();
    return {
      stop() {
        try { if (rec.state !== 'inactive') rec.stop(); } catch (_) {}
        return stopped.then(() => {
          release();
          const type = m.mime || (chunks[0] && chunks[0].type) || 'audio/webm';
          return { blob: new Blob(chunks, { type }), ext: m.ext };
        });
      },
      cancel() {
        try { if (rec.state !== 'inactive') rec.stop(); } catch (_) {}
        release();
      },
    };
  }

  // Multipart POST to the user's endpoint; the blob is not referenced after the
  // response settles. `language` is sent only when the card's language is known —
  // 'und' (every Safari capture) must not be asserted as a language.
  async function transcribe(blob, ext, lang) {
    const { resp, extract } = await postAudio(blob, ext, lang);
    return readTranscript(resp, extract);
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

  // BEL-571：识别已被上游停服的转写端点/模型（HTTP 410；已标 deprecated 引擎的 404 或
  // 400 模型不存在；或 400/404 响应明确声明 deprecated/retired/shut down/sunset/no longer
  // supported）。免费额度具名错误（gcode）始终优先；未标 deprecated 引擎的普通 404
  // 保持 'http'，避免把用户手输错模型名误报成服务端停服。
  const RETIRED_STT_RE = /\b(?:deprecated|retired|shut\s*down|sunset|discontinued|decommissioned|no longer (?:supported|available))\b/i;
  const MISSING_STT_MODEL_RE = /\b(?:model[_\s-]*not[_\s-]*found|model not exist|does not exist)\b/i;
  function isRetiredSttError(status, raw, entry, gcode) {
    if (gcode) return false;
    if (status === 410) return true;
    if (status === 404 && entry && entry.deprecated) return true;
    if ((status === 400 || status === 404) && raw) {
      const text = String(raw);
      if (RETIRED_STT_RE.test(text)) return true;
      if (entry && entry.deprecated && MISSING_STT_MODEL_RE.test(text)) return true;
    }
    return false;
  }

  // 传输本身。transcribe 与 test 共用它 —— 「测试」若自己另写一遍请求，
  // 测的就不是真正要跑的那条路了。
  async function postAudio(blob, ext, lang) {
    const ready = engineReady();
    if (!ready.ok) { const e = new Error(ready.reason); e.code = ready.reason; throw e; }
    const eng = engineInfo();
    // Used EXACTLY as stored — no path appended, no trailing slash trimmed. The trim
    // that used to live here has moved into wire-format.js's legacy branch, where it
    // belongs: it was never a correction, it was a reproduction of what the old code
    // did to this user's saved value, and reproducing it is how a device whose
    // one-time migration never ran keeps working.
    const url = WireFormat.resolveEndpoint(cfg.baseUrl, eng);
    // multipart 体同样由 RequestShape 一处构造。这条路本来就是「条件发送」的范例
    // （model / language 缺了就不发），改过来是为了让四条传输只有一个地方知道
    // 「不要手写 Content-Type，boundary 只有浏览器自己知道」。
    const l = String(lang || '').split('-')[0].toLowerCase();
    const fmt = WireFormat.formatFor(url, eng && eng.type);
    // 有的转写形状收的是 JSON 里的 data URI 或裸 base64，不是 multipart。要不要编由
    // RequestShape 回答 —— 这里只问「这条路要不要、要哪一种」，不认识具体有哪几种形状。
    // 只在需要时才编：base64 会把体积撑大三分之一，而多数路径根本用不上。
    const enc = RequestShape.audioEncoding
      ? RequestShape.audioEncoding(fmt)
      : (RequestShape.wantsAudioDataUri(fmt) ? 'dataUri' : 'blob');
    let audioDataUri = '';
    let audioBase64 = '';
    let audioMime = '';
    if (enc === 'dataUri' || enc === 'base64') {
      const dataUri = await blobToDataUri(blob);
      if (enc === 'dataUri') {
        audioDataUri = dataUri;
      } else {
        const parsed = parseDataUri(dataUri, blob, ext);
        audioBase64 = parsed.base64;
        audioMime = parsed.mime;
      }
    }
    const req = RequestShape.build(fmt, {
      url, apiKey: cfg.apiKey,
      // BEL-257：转写也要过同一个凭证守卫（multipart 形状同样不能带 bmg_ 去 vendor）。
      providerId: (eng && eng.id) || cfg.engineId || '',
      needsKey: !!(eng && eng.needsKey),
      keyOwner: cfg.keyOwner || RequestShape.ownerOf('stt'),
      model: cfg.model || eng.defaultModel,
      file: blob, filename: 'speech.' + (ext || 'webm'),
      audioDataUri, audioBase64, audioMime, audioFormat: ext || 'wav',
      language: (l && l !== 'und') ? l : '',
    });
    if (req.error) { const e = new Error(req.error); e.code = req.error; throw e; }
    const fd = req.body;
    let headers = req.headers;
    // A cross-origin POST to a SELF-HOSTED endpoint is the normal case here (the
    // review page's origin is never the transcription server's). If that server
    // omits `Access-Control-Allow-Origin`, WebKit rejects the response before any
    // status is visible to us — `fetch` throws a bare TypeError ("Load failed"),
    // which is indistinguishable from "host unreachable" unless we name it.
    // Measured 2026-08-13 on the iOS simulator: the server received and processed
    // the upload, and the page still saw only a TypeError. So: name it, and point
    // at the two causes a user can actually act on (reachability, CORS).
    // `url` rides on the error so the settings page can echo the address it actually
    // requested — with a user-supplied endpoint, "which URL did we call" is the fact
    // that separates a wrong address from an unreachable one, and no error text can
    // supply it.
    // BEL-224：只给自家中继补匿名 install_id（vendor URL 返回 {}，headers 原样不动）。
    // BEL-267：这条入口就是听译（ASR）的 listen 面，传真实值而不是猜；relayHeaders()
    // 只接受枚举内的 surface，其余整个省略。
    // 归因失败 / 遥测关掉都静默跳过 —— 不能因为少一个 header 让转写失败。
    if (typeof MTTelemetry !== 'undefined' && MTTelemetry && MTTelemetry.relayHeaders) {
      try {
        const extra = await MTTelemetry.relayHeaders(url, 'listen');
        if (extra && Object.keys(extra).length) headers = Object.assign({}, headers, extra);
      } catch (_) {}
    }
    let resp;
    try {
      resp = await fetch(url, { method: 'POST', headers, body: fd });
    } catch (err) {
      const e = new Error('cannot reach the transcription endpoint');
      e.code = 'network';
      e.url = url;
      throw e;
    }
    if (!resp.ok) {
      // 有的调用方（含测试里的假响应）给的不是完整 Response —— 没有 text() 就当没有正文，
      // 绝不让「读不到正文」变成一个抛出去的异常，那会把真正的错误码整个吃掉。
      const raw = typeof resp.text === 'function' ? await resp.text().catch(() => '') : '';
      const gcode = (typeof WireFormat !== 'undefined' && WireFormat.grantError)
        ? WireFormat.grantError(resp.status, raw) : '';
      const retired = isRetiredSttError(resp.status, raw, eng, gcode);
      const e = new Error('HTTP ' + resp.status);
      e.code = gcode || (retired ? 'stt_retired' : 'http'); e.status = resp.status; e.url = url;   // 免费额度（§8.10）优先，其次停服（BEL-571）
      if (gcode) { e.grant = true; e.retryable = false; }
      if (retired) { e.retryable = false; }
      const serverMsg = extractServerMessage(raw);
      if (serverMsg) e.serverMessage = serverMsg;
      throw e;
    }
    return { resp, extract: req.extract };
  }

  const MIME_BY_EXT = {
    wav: 'audio/wav',
    mp3: 'audio/mp3',
    m4a: 'audio/mp4',
    mp4: 'audio/mp4',
    webm: 'audio/webm',
    ogg: 'audio/ogg',
    flac: 'audio/flac',
  };

  function inferAudioMime(rawMime, ext) {
    const clean = String(rawMime || '').split(';')[0].trim().toLowerCase();
    if (clean && clean.indexOf('audio/') === 0) return clean;
    const e = String(ext || '').replace(/^\./, '').trim().toLowerCase();
    return MIME_BY_EXT[e] || 'audio/wav';
  }

  function parseDataUri(dataUri, blob, ext) {
    const s = String(dataUri || '');
    const idx = s.indexOf(',');
    const head = idx >= 0 ? s.slice(0, idx) : '';
    const base64 = idx >= 0 ? s.slice(idx + 1) : s;
    const m = /^data:([^;,]+)/i.exec(head);
    const mime = inferAudioMime((m && m[1]) || (blob && blob.type) || '', ext);
    return { base64, mime };
  }

  // Blob → `data:<mime>;base64,…`。录音本身的生命周期不变：它仍然只活在 stop()
  // 与响应落定之间，编出来的串同理。
  function blobToDataUri(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ''));
      r.onerror = () => reject(new Error('cannot read the recording'));
      r.readAsDataURL(blob);
    });
  }

  async function readTranscript(resp, extract) {
    // Whisper-compatible servers answer {text} as JSON; some answer text/plain.
    let text = '';
    const raw = await resp.text();
    try {
      const d = JSON.parse(raw);
      // 形状自带的取值函数优先 —— 它知道自己的回包长什么样。没有就按
      // Whisper 兼容那两种键找。
      text = extract ? extract(d) : ((d && (d.text != null ? d.text : d.transcript)) || '');
    } catch (_) {
      text = raw;
    }
    text = String(text == null ? '' : text).trim();
    if (!text) { const e = new Error('empty transcript'); e.code = 'empty_transcript'; throw e; }
    return text;
  }

  // 连通性自检（设置页的「测试」按钮）。走的是 postAudio —— 同一段传输、同一组
  // 失败码，所以它通过就代表说题的上传这一段真的能通。
  //
  // 不要求真的听出东西：**HTTP 200 就算通过**，哪怕转写为空。测试要回答的是
  // 「地址对不对、key 对不对、跨域放不放行」，把「有没有听清」混进来只会让一次
  // 成功的连通显示成失败。
  //
  // 用一段 0.6 秒的轻音而不是静音：静音文件被一些端点判为无效输入，那种拒绝
  // 会被误读成 key 有问题。
  async function test() {
    const t0 = Date.now();
    const { resp, extract } = await postAudio(toneWav(600), 'wav', '');
    let sample = '';
    try { sample = await readTranscript(resp, extract); } catch (e) { sample = ''; }   // 空转写照样算通
    return { ok: true, ms: Date.now() - t0, sample: String(sample).slice(0, 40) };
  }

  function toneWav(ms) {
    const rate = 16000;
    const n = Math.floor((rate * ms) / 1000);
    const buf = new ArrayBuffer(44 + n * 2);
    const view = new DataView(buf);
    const put = (off, str) => { for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i)); };
    put(0, 'RIFF'); view.setUint32(4, 36 + n * 2, true); put(8, 'WAVEfmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true);
    view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    put(36, 'data'); view.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) {
      view.setInt16(44 + i * 2, Math.round(3000 * Math.sin((i * 2 * Math.PI * 440) / rate)), true);
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  function engines() {
    return (typeof window !== 'undefined' && window.MT_STT_ENGINES) || [];
  }

  return { configure, engineReady, micPresent, capable, startRecording, transcribe, test, engines };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = LearnSpeech;
