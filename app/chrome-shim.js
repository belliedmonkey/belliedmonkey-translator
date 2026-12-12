// app/chrome-shim.js — the ONLY host shim the app needs.
//
// The review surface is one implementation (learning-design §9): the app loads
// `review.js`, `i18n.js`, `page-settings.js` and `drain.js` **unmodified**, the same
// bytes the extension ships. Those four reach for `chrome.storage.local` and
// `chrome.i18n`, which do not exist outside an extension — so rather than forking
// them (four files that would then drift), the app supplies the two APIs they use.
//
// Deliberately NOT a general-purpose polyfill. It implements exactly what those files
// call and nothing else, because a shim that pretends to be more than it is invites
// code to depend on behaviour that was never really there.
//
// 2026-09-06 起多了一样：`storage.onChanged`。它是 App 侧**唯一的设置总线** —— 之前没有
// 它，review.js 在 bundle 加载时读一次设置之后就再没人能告诉它「变了」，App 只能靠每个
// 设置控件手写显式重绘，一键配置 / 朗读模式 / 自动播放三处漏了，症状是「配好语音 key
// 返回，播客入口与 ▶ 仍不出现，要重启 App」。消费者（review.js、driving.js）只订阅它。
//
// Must be FIRST in the bundle — the modules below it read `chrome` at load time.

(() => {
  if (typeof window.chrome !== 'undefined' && window.chrome.storage) return;

  // ─── storage.local, backed by localStorage ────────────────────────────────
  // Verified available on the app's file:// origin (verification-spec, Stage 2 spike).
  // The callback shape is the important part: `page-settings.js` inspects
  // `chrome.runtime.lastError` and `drain.js` passes key arrays, so a Promise-only
  // shim would silently do nothing in both.
  const PREFIX = 'mt:';
  // BEL-362 P0-4 (SYS-1)：按需 O(k) 读取 + 内存解析缓存，避免每次 storage.local.get(keys)
  // 全表扫 localStorage + 重复 JSON.parse；同时以 raw 字符串比对兜底同窗直写 localStorage，
  // 并在 set / remove / clear / 跨窗 storage 事件中精准更新或失效。
  const cache = new Map();
  const MISSING = Symbol('missing');
  const cloneVal = (v) => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(cloneVal);
    const out = {};
    for (const k of Object.keys(v)) {
      if (v[k] !== undefined) out[k] = cloneVal(v[k]);
    }
    return out;
  };
  const readOne = (k) => {
    const raw = localStorage.getItem(PREFIX + k);
    if (raw == null) {
      cache.delete(k);
      return MISSING;
    }
    const hit = cache.get(k);
    if (hit && hit.raw === raw) return cloneVal(hit.val);
    try {
      const val = JSON.parse(raw);
      cache.set(k, { raw, val });
      return cloneVal(val);
    } catch (_) {
      cache.delete(k);
      return MISSING;
    }
  };
  const readAll = () => {
    const out = {};
    for (let i = 0; i < localStorage.length; i++) {
      const fk = localStorage.key(i);
      if (fk && fk.indexOf(PREFIX) === 0) {
        const k = fk.slice(PREFIX.length);
        const v = readOne(k);
        if (v !== MISSING) out[k] = v;
      }
    }
    return out;
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', (e) => {
      if (!e || e.key == null) { cache.clear(); return; }
      if (typeof e.key === 'string' && e.key.indexOf(PREFIX) === 0) {
        cache.delete(e.key.slice(PREFIX.length));
      }
    });
  }

  // ─── App-side defaults that must exist BEFORE the first read ─────────────
  // **这里曾经同步播种 `ttsMode: 'assist'`，2026-09-04 去掉了。**
  //
  // 去掉的理由：语音不再默认可用（`LearnTTS.DEFAULTS.engineId` 已改为 ''），
  // 而 'assist' 的意思是「显示原文，可点播放」—— 在没有引擎的情况下那就是一个
  // **点了必然失败的播放键**，仓库里有前科。默认回到 'off'，与扩展一致。
  //
  // ⚠️ **但那段注释记的竞态仍然成立，别把它一起丢掉**：`review.js` 在 bundle
  // 加载时**只读一次**设置，而 `settingsModel.ensureDefaults`（src/app/settings-model.js）是异步的、会输掉这场
  // 竞速。所以将来若又需要给 App 一个**非默认**的初始值，它必须播种在**这里**
  // （同步、在 review.js 之前），而不是 ensureDefaults 里。

  // ─── storage.onChanged —— 与真 API 同形：set/remove 之后**异步**派发
  // {key: {oldValue, newValue}}, 'local'；值没变的键不发。异步是为了写入方不会在自己的
  // set() 里被重入。一个监听器抛错不能拖累其它监听器 —— 设置页保存时挂掉复习页不是选项。
  const listeners = new Set();
  const onChanged = {
    addListener(fn) { if (typeof fn === 'function') listeners.add(fn); },
    removeListener(fn) { listeners.delete(fn); },
    hasListener(fn) { return listeners.has(fn); },
  };
  const emit = (changes) => {
    if (!Object.keys(changes).length || !listeners.size) return;
    setTimeout(() => {
      for (const fn of [...listeners]) {
        try { fn(changes, 'local'); }
        catch (e) { try { console.error('[chrome-shim] onChanged listener threw', e); } catch (_) {} }
      }
    }, 0);
  };
  const parse = (raw) => { try { return JSON.parse(raw); } catch (_) { return undefined; } };

  const runtime = {
    // 平时为 undefined；QuotaExceededError 等写入失败在回调期短暂挂出，随后复位。
    lastError: undefined,
    getURL: (p) => p,
    // The review page's 「设置」 link. Stage 4 gives the app its own settings; until
    // then this must not throw and must not open a browser window pointing at an
    // extension URL that does not exist here.
    openOptionsPage: () => { throw new Error('app has no options page yet'); },
  };

  const storage = {
    onChanged,
    get(query, cb) {
      let out;
      if (query == null) {
        out = readAll();
      } else if (typeof query === 'string') {
        const v = readOne(query);
        out = ({ [query]: v === MISSING ? undefined : v });
      } else if (Array.isArray(query)) {
        out = {};
        for (const k of query) {
          const v = readOne(k);
          if (v !== MISSING) out[k] = v;
        }
      } else {
        out = {};
        for (const k of Object.keys(query)) {
          const v = readOne(k);
          out[k] = (v !== MISSING) ? v : query[k];
        }
      }
      // Asynchronous on purpose. The real API is, and callers written against a
      // synchronous fake break the moment they meet the real one.
      setTimeout(() => cb && cb(out), 0);
    },
    set(items, cb) {
      const changes = {};
      let writeErr = null;
      for (const [k, v] of Object.entries(items || {})) {
        const prev = localStorage.getItem(PREFIX + k);
        const prevHit = cache.get(k);
        let next;
        try { next = JSON.stringify(v); } catch (e) { if (!writeErr) writeErr = { message: String((e && e.message) || 'settings serialize failed') }; continue; }
        if (next === undefined) continue;
        try {
          localStorage.setItem(PREFIX + k, next);
        } catch (e) {
          if (!writeErr) writeErr = { message: String((e && (e.message || e.name)) || 'storage set failed') };
          continue;
        }
        const storedVal = cloneVal(v);
        cache.set(k, { raw: next, val: storedVal });
        if (prev === next) continue;
        const c = {};
        if (prev != null) c.oldValue = (prevHit && prevHit.raw === prev) ? cloneVal(prevHit.val) : parse(prev);
        c.newValue = v;
        changes[k] = c;
      }
      // 回调先于派发排队：调用方 await 完 set() 时监听器还没跑，与真 API 一致。
      // BEL-352 / BEL-290 / BEL-362：localStorage 写满或拒绝时经 chrome.runtime.lastError 透传，
      // 绝不静默吞错导致界面假称「已保存」。
      setTimeout(() => {
        if (cb) {
          runtime.lastError = writeErr || undefined;
          try { cb(); } finally { runtime.lastError = undefined; }
        }
      }, 0);
      emit(changes);
    },
    remove(keys, cb) {
      const changes = {};
      for (const k of [].concat(keys || [])) {
        const prev = localStorage.getItem(PREFIX + k);
        const prevHit = cache.get(k);
        cache.delete(k);
        localStorage.removeItem(PREFIX + k);
        if (prev == null) continue;
        changes[k] = { oldValue: (prevHit && prevHit.raw === prev) ? cloneVal(prevHit.val) : parse(prev) };
      }
      setTimeout(() => cb && cb(), 0);
      emit(changes);
    },
    clear(cb) {
      const changes = {};
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const fk = localStorage.key(i);
        if (fk && fk.indexOf(PREFIX) === 0) keys.push(fk.slice(PREFIX.length));
      }
      for (const k of keys) {
        const prev = localStorage.getItem(PREFIX + k);
        const prevHit = cache.get(k);
        localStorage.removeItem(PREFIX + k);
        if (prev != null) {
          changes[k] = { oldValue: (prevHit && prevHit.raw === prev) ? cloneVal(prevHit.val) : parse(prev) };
        }
      }
      cache.clear();
      setTimeout(() => cb && cb(), 0);
      emit(changes);
    },
  };

  window.chrome = Object.assign(window.chrome || {}, {
    storage: { local: storage, onChanged },
    runtime,
    i18n: {
      // `i18n.js` consults the bundled MT_I18N_MESSAGES table FIRST and only falls
      // through to chrome.i18n, so returning '' here is not a loss — it just makes the
      // bundled table authoritative, which on a single-locale app shell is correct.
      getMessage: () => '',
      getUILanguage: () => navigator.language || 'zh-CN',
    },
  });
})();
