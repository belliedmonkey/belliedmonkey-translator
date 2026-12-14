// content-youtube.js — YouTube bilingual video subtitles.
//
// Thin backend over SubtitleAdapter.createSubtitleUI (see docs/domain-design.md §2.1).
// Supplies only the YouTube-specific parts: the source (the pot-bearing /api/timedtext
// transcript — captured opportunistically via the world:MAIN hook on Chrome, else
// re-fetched from a Resource-Timing-observed URL cross-platform), auto-enabling CC so
// YouTube mints that pot, ad-gating, the player-anchored overlay, and hiding YouTube's
// own caption rendering. All overlay/tick/menu/SRT live in subtitle-adapter.js.
// Fetch the COMPLETE transcript up front; NO word-by-word fallback.

var YouTubeTranslator = (() => {
  const CAPTION_SEGMENT = '.ytp-caption-segment';
  const CC_BUTTON = '.ytp-subtitles-button';
  const RIGHT_CONTROLS = '.ytp-right-controls';
  const PLAYER = '#movie_player, .html5-video-player';
  const IS_EMBED = window.top !== window.self;

  let ccTried = false;
  let subActiveSince = 0;
  let ttObservedUrl = '';
  let ttFetchedUrl = '';
  let ttEmptyUrl = '';
  // 请求纪律（2026-09-28，EF-1）：YouTube 会对反复的字幕请求封掉整条字幕管线（同会话连
  // 原生字幕一起 200/空体；用户口径约 >5 次即封，广告期间更容易触发）。所以：同一条签名
  // URL 空结果即终态，绝不重发；扩展自己每条视频最多发 3 次。
  let ttBudgetVid = '', ttBudget = 0;
  let ccForceToggled = false;
  let hookCues = null, hookVideoId = ''; // world:MAIN hook (Chrome) delivers cues async

  // ─── Video id helpers ─────────────────────────────────────────────────
  function currentVideoId() { try { return new URLSearchParams(location.search).get('v') || ''; } catch (_) { return ''; } }
  function videoIdFromUrl(u) { try { return new URL(u, location.href).searchParams.get('v') || ''; } catch (_) { return ''; } }

  // ─── Transcript capture ───────────────────────────────────────────────
  // OPPORTUNISTIC (Chrome): yt-hook.js (world:MAIN) posts YouTube's own /api/timedtext
  // BODY. Safari has no world:MAIN → the Resource Timing path below is the source.
  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const d = e.data;
    if (!d || d.__mtYtHook !== true || d.type !== 'timedtext') return;
    let cues; try { cues = parseJson3(d.body); } catch (_) { return; }
    if (!cues.length) return;
    hookCues = cues; hookVideoId = videoIdFromUrl(d.url) || currentVideoId();
  });

  // CROSS-PLATFORM: read YouTube's OWN pot-bearing /api/timedtext URL from the Resource
  // Timing API and re-fetch it. The buffer evicts, so a document_start observer records
  // URLs early (window.__mtTimedTextUrls); an in-file observer covers document_idle on.
  try {
    performance.setResourceTimingBufferSize(5000);
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (e.name && e.name.indexOf('/api/timedtext') !== -1) ttObservedUrl = e.name;
    }).observe({ type: 'resource', buffered: true });
  } catch (_) {}

  function normalizeTimedTextUrl(u) {
    try {
      const url = new URL(u, location.href);
      url.searchParams.set('fmt', 'json3');
      url.searchParams.delete('tlang'); // want the ORIGINAL track, not YouTube's translation
      return url.toString();
    } catch (_) { return u; }
  }
  function forceCcRefetch() {
    if (!document.querySelector(CAPTION_SEGMENT)) return false;
    const btn = document.querySelector(CC_BUTTON) || document.querySelector('.ytmClosedCaptioningButtonButton');
    if (!btn) return false;
    try { btn.click(); setTimeout(() => { try { btn.click(); } catch (_) {} }, 400); return true; } catch (_) { return false; }
  }
  function timedTextUrlForCurrentVideo() {
    const vid = currentVideoId();
    const matchesVid = (u) => { try { return !vid || new URL(u).searchParams.get('v') === vid; } catch (_) { return true; } };
    const early = window.__mtTimedTextUrls || [];
    for (let i = early.length - 1; i >= 0; i--) { if (matchesVid(early[i])) return early[i]; }
    if (ttObservedUrl && matchesVid(ttObservedUrl)) return ttObservedUrl;
    let entries; try { entries = performance.getEntriesByType('resource'); } catch (_) { entries = []; }
    let best = '';
    for (const e of entries) { if (!e.name || e.name.indexOf('/api/timedtext') === -1) continue; if (!matchesVid(e.name)) continue; best = e.name; }
    return best;
  }
  function parseJson3(body) {
    const data = JSON.parse(body);
    const events = data.events || [];
    const out = [];
    for (const ev of events) {
      if (!ev.segs) continue;
      const text = ev.segs.map((s) => s.utf8 || '').join('').replace(/[^\S\n]+/g, ' ').trim();
      if (!text) continue;
      const start = ev.tStartMs || 0;
      const end = ev.dDurationMs ? start + ev.dDurationMs : 0;
      out.push({ start, end, text });
    }
    out.sort((a, b) => a.start - b.start);
    for (let i = 0; i < out.length; i++) {
      if (!out[i].end || out[i].end <= out[i].start) out[i].end = i + 1 < out.length ? out[i + 1].start : out[i].start + 4000;
    }
    return out;
  }

  // Returns cues[] (ready) | null (retry) | 'unavailable' (EF-1 terminal empty / budget exhausted, 3-A).
  async function acquire() {
    const vid = currentVideoId();
    if (hookCues && hookVideoId === vid && hookCues.length) { const c = hookCues; hookCues = null; return c; } // Chrome hook
    const best = timedTextUrlForCurrentVideo();
    if (!best) {
      // Nothing seen yet — after a grace, force a fresh fetch (CC-on-at-load whose
      // request was evicted before we could observe it).
      if (!ccForceToggled && (Date.now() - subActiveSince) > 3000) { ccForceToggled = true; forceCcRefetch(); }
      return null;
    }
    const url = normalizeTimedTextUrl(best);
    if (url === ttFetchedUrl) {
      // Already fetched: if it was a latched 200/0-byte empty signature (EF-1, 3-A),
      // give at most one post-grace CC refetch chance and then settle to 'unavailable'
      // (~3-5 s) instead of spinning 7 more ticks (~20 s) on ⏳ 字幕加载中….
      if (url === ttEmptyUrl) {
        if ((Date.now() - subActiveSince) > 3000) {
          if (!ccForceToggled) {
            ccForceToggled = true;
            if (forceCcRefetch()) return null; // allow 1 tick for newly-minted pot URL
          }
          return 'unavailable';
        }
      }
      return null;
    }
    if (vid !== ttBudgetVid) { ttBudgetVid = vid; ttBudget = 0; }
    if (ttBudget >= 3) return 'unavailable'; // 这条视频的请求预算用完 —— 立刻落定不可用，不空转也不踩封禁线
    ttBudget += 1;
    ttFetchedUrl = url;
    const body = await fetch(url, { credentials: 'include' }).then((r) => (r.ok ? r.text() : Promise.reject(r.status)));
    let cues; try { cues = parseJson3(body); } catch (_) { cues = []; }
    if (!cues.length) {
      // 空体 = 被闸（pot/封禁）。绝不重发同一签名 URL；记为已锁存空签名，走上面的快速不可用收口。
      ttEmptyUrl = url;
      if (ttBudget >= 3) return 'unavailable';
      if ((Date.now() - subActiveSince) > 3000) {
        if (!ccForceToggled) {
          ccForceToggled = true;
          if (forceCcRefetch()) return null;
        }
        return 'unavailable';
      }
      return null;
    }
    ttEmptyUrl = '';
    return cues;
  }

  // Reveal player controls so the (mobile) CC button mounts (a non-pausing off-center tap).
  function surfacePlayerControls() {
    const p = document.querySelector(PLAYER);
    if (!p) return;
    const r = p.getBoundingClientRect();
    if (!r.width) return;
    const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height * 0.3);
    const target = document.elementFromPoint(x, y) || p;
    const base = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, view: window };
    try { p.dispatchEvent(new MouseEvent('mousemove', base)); } catch (_) {}
    try {
      const t = new Touch({ identifier: 1, target, clientX: x, clientY: y, pageX: x, pageY: y, radiusX: 1, radiusY: 1 });
      const te = (type, touches) => new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches, targetTouches: touches, changedTouches: [t] });
      target.dispatchEvent(te('touchstart', [t]));
      target.dispatchEvent(te('touchend', []));
    } catch (_) {
      try {
        target.dispatchEvent(new PointerEvent('pointerdown', Object.assign({ pointerType: 'touch', isPrimary: true }, base)));
        target.dispatchEvent(new PointerEvent('pointerup', Object.assign({ pointerType: 'touch', isPrimary: true }, base)));
        target.dispatchEvent(new MouseEvent('click', base));
      } catch (_) {}
    }
  }
  // Turn YouTube's own CC on so it fetches /api/timedtext (minting a pot). One-shot.
  function ensureCaptionsOn() {
    if (ccTried) return;
    if ((ui && ui.engine.items.length) || document.querySelector(CAPTION_SEGMENT)) { ccTried = true; return; }
    const cc = document.querySelector(CC_BUTTON);
    if (cc) { if (cc.getAttribute('aria-pressed') === 'false') cc.click(); ccTried = true; return; }
    let mcc = document.querySelector('.ytmClosedCaptioningButtonButton');
    if (!mcc) { surfacePlayerControls(); mcc = document.querySelector('.ytmClosedCaptioningButtonButton'); }
    if (mcc) { if (mcc.getAttribute('aria-pressed') !== 'true') mcc.click(); ccTried = true; }
  }

  function injectCaptionStyle() {
    if (document.getElementById('mt-yt-style')) return;
    const st = document.createElement('style');
    st.id = 'mt-yt-style';
    st.textContent = '.ytp-caption-window-container{opacity:0!important;pointer-events:none!important;}';
    (document.head || document.documentElement).appendChild(st);
  }
  function removeCaptionStyle() { document.getElementById('mt-yt-style')?.remove(); }

  // ─── Player container (§5.2, BEL-346 4-A): anchor BOTH overlay and split [译 | ▾]
  // inside the fullscreenable player container (#movie_player) so they ride into the
  // native fullscreen top-layer (DEV-22) and never collide with the page #mt-fab.
  // Note: Desktop YouTube fullscreens <html> (or <ytd-app>), whose height is the full
  // ~3000px scrolled document while #movie_player fills the exact 100vw×100vh viewport.
  // When #movie_player is already inside fsEl, STAY inside #movie_player so
  // `position:absolute; bottom:max(11%, 64px)` anchors to the video frame, never to
  // the offscreen bottom of <html>.
  const posFixed = new Set();
  function playerContainer() {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    const pl = document.querySelector(PLAYER);
    if (fsEl && pl && (fsEl === pl || (fsEl.contains && fsEl.contains(pl)))) return pl;
    if (fsEl && fsEl.tagName !== 'VIDEO' && fsEl.querySelector && fsEl.querySelector('video')) {
      return fsEl;
    }
    return pl;
  }
  function anchorInto(el, container) {
    if (el.parentElement !== container) container.appendChild(el);
    try {
      if (container !== document.documentElement && container !== document.body && getComputedStyle(container).position === 'static') {
        if (!container.hasAttribute('data-mt-pos-fix')) container.setAttribute('data-mt-pos-fix', container.style.position || '1');
        container.style.position = 'relative';
        posFixed.add(container);
      }
    } catch (_) {}
  }

  // ─── Overlay anchor: inside the player, absolute, above the control bar (A-16) ─
  function placeOverlay(ov) {
    const player = playerContainer();
    if (!player) return false;
    anchorInto(ov, player);
    const isDocRoot = player === document.documentElement || player === document.body;
    const pos = isDocRoot ? 'fixed' : 'absolute';
    const z = isDocRoot ? '2147482999' : '65';
    ov.style.cssText = `position:${pos};left:50%;bottom:max(11%, 64px);transform:translateX(-50%);` +
      `width:max-content;max-width:82%;z-index:${z};pointer-events:none;` +
      'display:flex;flex-direction:column;align-items:center;gap:3px;text-align:center;';
    return true;
  }
  // Split [译 | ▾] control embedded top-right INSIDE #movie_player (§5.2, 4-A Variant B).
  function anchorButton(btn) {
    const player = playerContainer();
    if (!player) return;
    anchorInto(btn, player);
    const isDocRoot = player === document.documentElement || player === document.body;
    btn.style.position = isDocRoot ? 'fixed' : 'absolute';
    btn.style.top = '12px';
    btn.style.right = '12px';
    btn.style.bottom = '';
    btn.style.left = '';
  }
  function reanchor() {
    const ov = document.getElementById('mt-yt-overlay'); if (ov) placeOverlay(ov);
    const btn = document.getElementById('mt-yt-btn'); if (btn) anchorButton(btn);
    // If the menu was open across a fullscreen transition, close so it re-opens in the right top-layer.
    document.getElementById('mt-yt-menu')?.remove();
  }
  const FS_EVENTS = ['fullscreenchange', 'webkitfullscreenchange'];
  let fsBound = false;
  function bindFs() { if (fsBound) return; fsBound = true; FS_EVENTS.forEach((e) => document.addEventListener(e, reanchor)); }
  function fontPx() { const v = document.querySelector('video'); const h = (v && v.clientHeight) || 400; return Math.max(16, Math.min(40, Math.round(h * 0.042))); }
  function textWidth() { const p = playerContainer(); return Math.max(200, Math.round((p ? p.clientWidth : 800) * 0.82) - 24); }
  let adWas = false; // 上一拍是否在放广告（#325）
  let startedWas = false; // 上一拍正片是否已经播起来过（#345）
  function adShowing() {
    const pl = document.querySelector(PLAYER);
    return (pl && (pl.classList.contains('ad-showing') || pl.classList.contains('ad-interrupting'))) ||
      !!document.querySelector('.ytp-ad-player-overlay, .ytp-ad-player-overlay-layout, .ad-showing, .ad-interrupting');
  }

  // 正片播起来过没有（#345）：还没播 ⇒ 不取字幕、不计次、叠层什么都不画。广告在播不算正片。
  const mainStarted = SubtitleAdapter.playbackLatch({
    getMedia: () => document.querySelector('.html5-main-video') || document.querySelector('video'),
    mediaKey: currentVideoId,
    exclude: adShowing,
  });

  const T = TranslationCore.t;
  const ui = SubtitleAdapter.createSubtitleUI({
    telemetrySite: 'youtube',
    ids: { overlay: 'mt-yt-overlay', orig: 'mt-yt-orig', trans: 'mt-yt-trans', btn: 'mt-yt-btn', menu: 'mt-yt-menu', meas: 'mt-yt-meas', history: 'mt-yt-history' },
    maxAttempts: 8,
    hasMedia: () => !!document.querySelector(PLAYER),
    mediaKey: currentVideoId,
    getCurrentTime: () => (document.querySelector('video')?.currentTime || 0) * 1000,
    // Notices show while acquiring even if paused (YouTube behavior) → isPlaying omitted (default true).
    acquire,
    placeOverlay,
    anchorButton,
    splitControl: true,
    fontPx,
    textWidth,
    // 片头广告期间不取字幕（#325）：正片的 /api/timedtext 要等广告结束 YouTube 才会去取，这之前的每一次尝试都是空转，
    // 8 次耗光就锁死在「字幕不可用」。广告结束的那一拍把一次性标记还原，让「3 s 宽限后强制重取」从正片开始算；
    // 广告期间也不去碰 CC 按钮 —— 那是广告自己的字幕开关。
    // 正片还没播起来时同理（#345）：YouTube 要等正片真的在走才去取 timedtext，暂停在 0 的那段时间不该计次。
    acquireGate: () => !adShowing() && mainStarted(),
    onTick: (active) => {
      const ad = adShowing();
      // 广告结束、或正片刚播起来的那一拍：把一次性标记还原，「3 s 宽限后强制重取」从正片开始算（#325 / #345）——
      // 否则宽限在暂停的那段时间里就过完了，强制重开 CC 的那一次机会也用在了 YouTube 还不会去取字幕的时候。
      const started = mainStarted();
      if ((adWas && !ad) || (!startedWas && started)) { ccTried = false; ccForceToggled = false; subActiveSince = Date.now(); }
      adWas = ad; startedWas = started;
      if (active && !ad) ensureCaptionsOn(); // per-tick until CC is on
    },
    onMediaKeyChange: () => { ccTried = false; ttFetchedUrl = ''; ttEmptyUrl = ''; ccForceToggled = false; subActiveSince = Date.now(); hookCues = null; },
    onActiveChange: (on) => {
      if (on) { injectCaptionStyle(); ccTried = false; ttFetchedUrl = ''; ttEmptyUrl = ''; ccForceToggled = false; subActiveSince = Date.now(); }
      else removeCaptionStyle();
    },
    // during an ad, currentTime is the ad timeline; before the main video starts there is nothing to say yet (#345)
    beforeRender: () => ((adShowing() || !mainStarted()) ? 'clear' : undefined),
    // §2.4 (3-A): YouTube 是 MSE/blob: ⇒ 扩展取不出音轨。offerFor 先判媒体可拉取性：
    // Apple 平台直指 App，非 Apple 返回 null；加载态不提前露出橙色 CTA（suppressEarlyOffer）。
    unavailableAction: AsrSource.offerFor(() => (document.querySelector('.html5-main-video') || document.querySelector('video')), () => ui, () => ui.settings),
    suppressEarlyOffer: () => !AsrSource.mediaUrl(document.querySelector('.html5-main-video') || document.querySelector('video')),
    offerAfterAttempts: 2,   // 仅对可拉取直链生效；blob: 由 suppressEarlyOffer 抑制早出 CTA
    syncNative: (active) => { if (!active) removeCaptionStyle(); }, // belt: restore if turned off
    showButton: () => IS_EMBED || (!!document.querySelector(PLAYER) && !TranslationCore.isMobileLayout()),
    srtName: () => document.title.replace(/ - YouTube$/, ''),
    translate: (text, s) => TranslationAPI.translate(
      text, s.targetLang || TranslationCore.DEFAULT_TARGET_LANG,
      TranslationAPI.resolveProvider(s.provider), s.apiKey || '', s.apiBaseUrl || '', s.apiModel || '',
      { surface: 'web_caption', kind: 'subtitle', telemetry: true, maxRetries: 1 }),
    labels: {
      btnTitle: T('yt_btn_title', '大肚猴翻译 · 视频字幕'),
      subOn: T('yt_sub_on', '开启视频字幕翻译'),
      subOff: T('yt_sub_off', '关闭视频字幕翻译'),
    },
  });

  function init(cfg) {
    // Don't run in a youtube sub-iframe that can't host a player (e.g. RotateCookiesPage).
    if (IS_EMBED && !/\/embed\//.test(location.pathname)) return;
    bindFs();
    ui.init(cfg);
  }
  // 主播放器的 <video> 优先（YouTube 有内联预览 <video>，querySelector('video') 可能拿错）。
  function mainVideo() { return document.querySelector('.html5-main-video') || document.querySelector(PLAYER + ' video') || MediaFinder.pick(MediaFinder.all()); }
  function startAsr(surface) { return AsrSource.startFrom(surface || 'popup', mainVideo(), ui, ui.settings); }
  return { init, enable: ui.enable, disable: ui.disable, updateSettings: ui.updateSettings, startAsr };
})();
