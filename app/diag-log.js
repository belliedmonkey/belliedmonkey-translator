// app/diag-log.js — 诊断日志：真机哑、说不清的那类故障，从此有设备侧证据。
// （§0.6.1 证据缺口的补法，2026-10-06 用户拍板：手机端补打点；中国版零网络，选项 A ——
//   只落本机 + 设置里手动导出，自动上报（L2）另批。）
//
// 纪律（三道门禁钉着，test/diag-log.test.js）：
//   1. **零内容**：每类事件的字段白名单在 push 处强制 —— 白名单外的键一个都进不来。
//      事件里永远没有用户文本/译文/URL 凭证，只有 reason code、语言码、字节数、时长。
//   2. **schema 白名单**：事件种类是固定集合（九类，按 2026-09/10 的真机故障清单定，
//      2026-11-11 BEL-19 加 e1）；加一类 = 改设计文档（规则 4 的既有纪律），不是改代码。
//   3. **体量**：200 条环形、~25KB 上限，storage.local 单键持久化（防抖写）。
var DiagLog = (() => {
  const KEY = 'mtDiagLog';
  const MAX = 200;

  const SCHEMA = {
    // 模型下载：哪一级地址、成没成、sha 对没对（2026-10-06 泰国拉不动魔搭那类）
    dl: ['path', 'tier', 'phase', 'sha_ok', 'bytes', 'dur_ms', 'why'],
    // 引擎装载：vits/kokoro 起没起来、失败原因（#567 reason:"load" 此前真机完全不可见）
    tts_engine: ['lang', 'model_type', 'phase', 'fail_reason'],
    // 朗读链结局：ok/reason/engine/fallback/到出声耗时（#568 在途失败不可见）
    speak: ['lang', 'ok', 'reason', 'engine', 'fallback', 'start_ms'],
    // 探测结果：识别/朗读探针的结论（engines = 每门语言选了哪台识别器 st/dt，2026-10-06 加）
    probe: ['kind', 'ok', 'reason', 'langs', 'assets', 'engines'],
    // 识别定稿摘要（2026-10-06 加，转写质量的量化数据）：哪路、多长、置信度 —— 零内容。
    // 时序上「zh 定稿后紧跟着 th 定稿」= 泰语路对中文语音的垃圾硬解，比例由此可测。
    stt_final: ['locale', 'chars', 'conf'],
    // 登录里程碑：provider + 阶段 + 错误 code（无 token；504-Apple 那类）
    auth: ['provider', 'phase', 'code'],
    // 引擎 id 自愈：脏值被重写（ensureDeviceTts）
    engine_fix: ['from', 'to'],
    // 断句诊断（2026-10-10；2026-10-11 第七轮加内容字段）：降级/失败/句头闸的计数与**截短原文**。
    // **这是用户明确批准的有内容诊断**：只用于断句质量定位（remainder 对不上、句头闸裁决），
    // 每个字段各自截到 200 字；不进遥测、不在任何用户可见处显示（走 L2 诊断信箱）。
    seg: ['reason', 'calls', 'json_bad', 'text', 'rem', 'raw', 'why'],
    // BEL-19 E1（2026-11-11）：软放行 / SV 恢复 / 硬回退。只记封闭 reason、阶段、等待毫秒与计数，**零内容**。
    // SCHEMA 必须与 native-speech.js 的 push 同版落地，否则就是 `lid` 式静默丢。
    e1: ['reason', 'phase', 'after_ms', 'sv_finals', 'sa_finals'],
  };

  let buf = null;
  let writing = false;

  // ── 内容字段只在**本机**留（2026-10-11 第八轮，用户裁定）────────────────────────────
  // `seg` 是唯一带内容的诊断类（第七轮加的 text/rem/raw，每字段 ≤200 字，用于断句质量定位）。
  // 它只准落在本机 storage；**自动上报（L2 信箱）与手动导出**两条离机路都必须先把内容字段
  // 换成 `_len`（只留计数/原因/长度）—— 否则「只存本机」就是假的。见 test/diag-log.test.js。
  const CONTENT_FIELDS = { seg: ['text', 'rem', 'raw'] };
  function scrub(entry) {
    const ks = entry && CONTENT_FIELDS[entry.k];
    if (!ks) return entry;                         // 其余事件本来零内容
    const f = {};
    const src = entry.f || {};
    for (const k of Object.keys(src)) {
      if (ks.indexOf(k) >= 0) f[k + '_len'] = String(src[k] == null ? '' : src[k]).length;
      else f[k] = src[k];
    }
    return { t: entry.t, k: entry.k, f };
  }
  function scrubAll(list) { return (list || []).map(scrub); }

  function persist() {
    if (writing) return;
    writing = true;
    setTimeout(() => {
      writing = false;
      try { chrome.storage.local.set({ [KEY]: buf }, () => {}); } catch (_) {}
    }, 800);
  }

  function ensure() {
    if (buf) return;
    buf = [];
    try {
      chrome.storage.local.get([KEY], (v) => {
        if (Array.isArray(v && v[KEY])) buf = v[KEY].slice(-MAX);
      });
    } catch (_) {}
  }

  function sanitizeDlWhy(raw) {
    const s = String(raw == null ? '' : raw).trim().toLowerCase();
    if (/^http:[1-5]\d\d$/.test(s)) return s;
    if (/^[a-z0-9_-]{1,32}$/.test(s)) return s;
    return 'other';
  }

  function push(kind, fields) {
    ensure();
    if (!SCHEMA[kind]) return;                    // 白名单外的事件类型直接丢（schema 门）
    const f = {};
    const src = fields || {};
    for (const k of SCHEMA[kind]) if (src[k] !== undefined) f[k] = src[k];   // 字段白名单过滤
    if (kind === 'dl' && f.why !== undefined) f.why = sanitizeDlWhy(f.why);
    buf.push({ t: Date.now(), k: kind, f });
    if (buf.length > MAX) buf.splice(0, buf.length - MAX);
    persist();
    try { note(kind); } catch (_) {}              // L2：按节奏上报（见 doUpload）
  }

  function all() { ensure(); return buf.slice(); }

  function exportText() {
    ensure();
    const head = {
      what: 'mt-diag',                                    // 导入侧的识别标记
      flavor: (typeof window !== 'undefined' && window.MT_FLAVOR) || '',
      ua: (typeof navigator !== 'undefined' && navigator.userAgent) || '',
      exported_at: new Date().toISOString(),
      count: buf.length,
    };
    return JSON.stringify(head, null, 1) + '\n' + scrubAll(buf).map((e) => JSON.stringify(e)).join('\n');
  }

  function clear() { ensure(); buf = []; try { chrome.storage.local.set({ [KEY]: [] }, () => {}); } catch (_) {} }

  // ── L2 自动上报（2026-10-06 用户拍板提前启用：上传到自有后端，排障自己查）─────────
  // 形状：write-only 信箱（deploy/diag-events.sql）——anon 只有 INSERT；零内容由 push 处的
  // 字段白名单保证（这里只搬运，不再加工）。失败静默：上报永远不打扰用户、不挡任何功能。
  // 节奏：启动后 5s 一发 + 每 40 条一发 + 失败类事件（tts_engine/dl fail）即时一发；只上传
  // lastUploaded 之后的新条目（时间戳游标，重复无害——服务端按 install 取最新）。
  const UPKEY = 'mtDiagUploadedAt';
  const OPT_KEY = 'mtDiagUpload';
  const BATCH = 40;
  let uploading = false;
  let uploadOptCache = null;

  function isUploadEnabled() {
    if (uploadOptCache !== null) return Promise.resolve(uploadOptCache);
    return new Promise((res) => {
      try {
        chrome.storage.local.get([OPT_KEY], (v) => {
          uploadOptCache = !(v && v[OPT_KEY] === false);
          res(uploadOptCache);
        });
      } catch (_) {
        uploadOptCache = true;
        res(true);
      }
    });
  }

  function setUploadEnabled(on) {
    const val = !!on;
    uploadOptCache = val;
    return new Promise((res) => {
      try { chrome.storage.local.set({ [OPT_KEY]: val }, () => res(val)); }
      catch (_) { res(val); }
    });
  }

  function backend() {
    const b = (typeof window !== 'undefined' && window.MT_BACKEND) || null;
    return (b && b.url && b.anonKey) ? b : null;
  }

  async function doUpload() {
    if (uploading) return;
    if (!(await isUploadEnabled())) return;
    const b = backend();
    if (!b) return;
    ensure();
    const since = (await new Promise((res) => { try { chrome.storage.local.get([UPKEY], (v) => res((v && v[UPKEY]) || 0)); } catch (_) { res(0); } })) || 0;
    const fresh = buf.filter((e) => e.t > since);
    if (!fresh.length) return;
    uploading = true;
    try {
      const r = await fetch(b.url + '/rest/v1/bt_diag_events', {
        method: 'POST',
        headers: { apikey: b.anonKey, Authorization: 'Bearer ' + b.anonKey, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
        body: JSON.stringify([{
          install_id: installId(),
          flavor: (typeof window !== 'undefined' && window.MT_FLAVOR) || '',
          app_version: (typeof window !== 'undefined' && window.MT_APP_VERSION) || '',
          app_build: '',
          os: ((typeof navigator !== 'undefined' && navigator.userAgent) || '').slice(0, 200),
          events: { head: { what: 'mt-diag', count: fresh.length }, entries: scrubAll(fresh) },
        }]),
      });
      if (r.ok || r.status === 201) {
        const now = Date.now();
        try { chrome.storage.local.set({ [UPKEY]: now }, () => {}); } catch (_) {}
        lastUploadedAt = now;
      }
    } catch (_) {}
    uploading = false;
  }

  let lastUploadedAt = 0;
  let scheduled = false;
  function schedule(delay) {
    if (uploadOptCache === false) return;
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => { scheduled = false; doUpload(); }, delay || 1200);
  }

  function installId() {
    if (installId.v) return installId.v;
    let id = '';
    try { id = localStorage.getItem('mtDiagInstall') || ''; } catch (_) {}
    if (!id) {
      id = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID()
        : 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
      try { localStorage.setItem('mtDiagInstall', id); } catch (_) {}
    }
    installId.v = id;
    return id;
  }

  // 对外：事件落盘后调用（捕获点不用知道节奏）
  function note(kind) {
    if (uploadOptCache === false) return;
    if (kind === 'tts_engine' || kind === 'dl') { schedule(400); return; }   // 失败类：快发
    if (buf && buf.length % BATCH === 0) schedule();
  }

  return { push, all, exportText, clear, doUpload, isUploadEnabled, setUploadEnabled, SCHEMA, MAX, KEY, OPT_KEY, scrub, CONTENT_FIELDS };
})();

// 启动后 5s 一发（把上一场留下的、以及开机探测先发走）；此后由事件节奏驱动。
try { setTimeout(() => { DiagLog.doUpload(); }, 5000); } catch (_) {}
try { window.DiagLog = DiagLog; } catch (_) {}
if (typeof module !== 'undefined' && module.exports) module.exports = DiagLog;
