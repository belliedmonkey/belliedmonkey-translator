// review.js — the review surface (记忆层).
// Interaction rules: docs/interaction-spec.md 「复习 / Review」.
//
// Reveal is ALWAYS user-initiated: nothing auto-advances and nothing is timed.
// Media cards replay the ORIGINAL audio, never synthesized speech — by opening the
// source at the timestamp, since YouTube refuses to embed from an extension origin
// (see renderMedia).

// ── PR7c 翻转（§9.4 单源）────────────────────────────────────────────────────
// 上面整段 IIFE 与尾部那行 MTTelemetry.init 原样包进 boot()：体内逐字未动、缩进保持
// 原列 —— 一批文本锚点门（review-habit / growth-386 / handoff / error-copy /
// store-schema-i18n）逐行 grep 这份源码，重排缩进会把整个 diff 变成全文重写。
// 两个宿主在各自的组合根调用：扩展由 review-host.js（同名覆盖 learn/review.js 产物）
// 在原 <script> 标签位调 boot()，时序与旧「加载即执行」一致；App 由 main.jsx 在
// #quick 分流的 else 分支调（quick 模式整段不执行 —— 原 MAIN_ONLY 机制的接棒，
// test:quick 数 indexedDB.open / MTTelemetry.init 的行为门不变）。
// 体内唯一例外：5 处裸 MT_BACKEND 守卫改读 Registry.backend()（src-boundaries 门禁，
// PR7b 的 grant.js 同一先例）—— getter 运行时读 window.MT_BACKEND、absent 归 null，
// 真值分支与 typeof 守卫逐字等价（:1124 的注释也提到 MT_BACKEND，门只扫代码不扫注释）。
import Registry from '../lib/registry.js';
import PageText from '../lib/i18n.js';
import SETTINGS_SCHEMA from '../store/schema.js';
import { createChunkView } from './chunk-review.js';
export function boot() {
(async () => {
  const $ = (id) => document.getElementById(id);
  // PR9：t 翻 PageText（本文件的 t 与 React 树同一 locale 源）。PageI18n 在本文件
  // 只剩一处职责：给扩展侧 review.html 的 44 处静态 data-i18n 标记与 document.title
  // 涂装（下面的双喂点）—— App 侧那些选择器空转，无害。
  const t = (k, fb) => PageText.t(k, fb);

  let deck = [];
  let idx = 0;
  let sched = {};       // scheduler config, merged over production DEFAULTS
  let doneThisRun = 0;
  // 「这一轮」的读数（telemetry-design §3.7 A，#386，2026-09-22 用户评审通过）。与 doneThisRun 分开：
  // 那个数在 App 里随长驻页面跨轮累加，评分弹窗还在用它，不动。这里只管遥测 ——
  // **露出过一张计划卡**就算开始一轮；清空（done）或离开（left）都算结束，结束即清零，每轮至多一条。
  const sess = { open: false, graded: 0 };

  // ── 习惯：来过的日子（#386，2026-09-24 用户裁定）──────────────────────────
  //
  // 「每天或每周有重新进来复习就好了 —— 养成习惯远比单词学很大量重要。」
  // 所以这里记的是**来过的日子**，不是刷了多少张。判据是**打开了复习面**，
  // 不是「评了一张」：目标就是回来，把门槛设在回来之后没有道理。
  //
  // 只在本机（`reviewDays`，最多留 60 天），**不同步、不进遥测、不进商店文案**。
  // 关掉匿名用量开关的人照样看得到这一行 —— 它是给他自己看的。
  //
  // ⚠️ **chrome.storage 的键不带 `mt:` 前缀**（同 `learnRules` / `tm:day`）。1.16.0 发出去的那版
  // 写的是 `mt:reviewDays`，在 App 宿主里被 `app/chrome-shim.js` 再加一次前缀，实际落成
  // `mt:mt:reviewDays` —— 2026-09-24 Mac 真机验证时从容器里读出来才看见。改回惯例的同时
  // **读的时候兜住老键**：直接换名字会把已经攒下的连续天数清零，而那正是这一层唯一的资产。
  const VISIT_KEY = 'reviewDays';
  const VISIT_KEY_LEGACY = 'mt:reviewDays';
  const VISIT_KEEP = 60;
  const dayKey = (d) => {
    const x = new Date(d);
    return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
  };
  let visitDays = [];
  async function markVisit(now) {
    const today = dayKey(now || Date.now());
    try {
      const r = await new Promise((res) => chrome.storage.local.get([VISIT_KEY, VISIT_KEY_LEGACY], (v) => res(v || {})));
      // 新键与老键**并起来**，不是「新键为空才看老键」：1.16.0 与更新之后的版本可能各写过几天，
      // 择一会丢掉另一半。并集之后只写新键，老键留着不动（清数据那条路本来就会一起清掉）。
      const days = (k) => (Array.isArray(r[k]) ? r[k].filter((x) => typeof x === 'string') : []);
      const prev = [...new Set([...days(VISIT_KEY), ...days(VISIT_KEY_LEGACY)])].sort();
      visitDays = (prev.includes(today) ? prev : prev.concat(today)).sort().slice(-VISIT_KEEP);
      // 迁移那一天老键里有、新键里没有，这时也要写一次 —— 判据是「新键是不是已经等于并集」。
      const same = days(VISIT_KEY).length === visitDays.length && days(VISIT_KEY).every((x, i) => x === visitDays[i]);
      if (!same) await new Promise((res) => chrome.storage.local.set({ [VISIT_KEY]: visitDays }, res));
    } catch (_) { visitDays = visitDays.includes(today) ? visitDays : visitDays.concat(today); }
    return visitDays;
  }
  // 连续天数：从今天往回数，断了就停。**断了不惩罚** —— 界面上不会有「连续中断」这种话。
  function streakOf(days, now) {
    const set = new Set(days || []);
    let n = 0;
    const d = new Date(now || Date.now());
    for (;;) {
      if (!set.has(dayKey(d))) break;
      n += 1;
      d.setDate(d.getDate() - 1);
    }
    return n;
  }
  // 最近 7 天：从 6 天前到今天，来过的填色。
  function lastSeven(days, now) {
    const set = new Set(days || []);
    const out = [];
    const d = new Date(now || Date.now());
    d.setDate(d.getDate() - 6);
    for (let i = 0; i < 7; i++) { out.push(set.has(dayKey(d))); d.setDate(d.getDate() + 1); }
    return out;
  }
  // BEL-517 方案 A：纯本机滚动 7 天学习统计（与 lastSeven 共用同一本地日历窗口：6 天前到今天）。
  // 只读本地 items / reviews 时间戳与 visitDays，不发网络、不进遥测、不读任何句子正文。
  function weeklyLocalStats(items, reviews, days, now) {
    const win = new Set();
    const d = new Date(now || Date.now());
    d.setDate(d.getDate() - 6);
    for (let i = 0; i < 7; i++) { win.add(dayKey(d)); d.setDate(d.getDate() + 1); }
    const activeDays = lastSeven(days, now).filter(Boolean).length;
    let captured = 0;
    if (Array.isArray(items)) {
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const ts = it && Number(it.createdAt || 0);
        if (ts > 0 && win.has(dayKey(ts))) captured++;
      }
    }
    let reviewed = 0;
    if (Array.isArray(reviews)) {
      for (let i = 0; i < reviews.length; i++) {
        const rv = reviews[i];
        const ts = rv && Number(rv.at || 0);
        if (ts > 0 && win.has(dayKey(ts))) reviewed++;
      }
    }
    return { activeDays, captured, reviewed };
  }
  let latestItems = [];
  let latestReviews = [];
  // 两个面板都要显示同一条（没有到期卡那一屏、一组做完那一屏），所以容器 id 可传。
  function paintHabit(now, prefix) {
    const p = prefix || 'habit';
    const box = $(p); if (!box) return;
    const n = streakOf(visitDays, now);
    if (!n) { box.hidden = true; return; }
    box.hidden = false;
    $(p + '-line').textContent = n > 1
      ? t('learn_habit_streak', '今天来过了 · 连续 {n} 天').replace('{n}', String(n))
      : t('learn_habit_today', '今天来过了');
    const cells = lastSeven(visitDays, now);
    const row = $(p + '-days');
    row.textContent = '';
    for (const on of cells) {
      const sp = document.createElement('span');
      if (on) sp.className = 'on';
      row.append(sp);
    }
    const wk = $(p + '-week');
    const wkMeta = $(p + '-week-meta');
    const wkCopy = $(p + '-week-copy');
    if (wk && wkMeta && wkCopy) {
      const st = weeklyLocalStats(latestItems, latestReviews, visitDays, now);
      if (st.captured > 0 || st.reviewed > 0) {
        wk.hidden = false;
        wkMeta.textContent = t('learn_habit_week', '近 7 天活跃 {days} 天 · 采集 {captured} 句 · 复习 {reviewed} 句 · 纯本机')
          .replace('{days}', String(st.activeDays))
          .replace('{captured}', String(st.captured))
          .replace('{reviewed}', String(st.reviewed));
        wkCopy.textContent = t('learn_habit_copy', '复制周小结');
        wkCopy.onclick = async () => {
          const summary = t('learn_habit_copy_text', '近 7 天学习小结：活跃 {days} 天，采集 {captured} 句，复习 {reviewed} 句（全部本机统计）。')
            .replace('{days}', String(st.activeDays))
            .replace('{captured}', String(st.captured))
            .replace('{reviewed}', String(st.reviewed));
          try {
            if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
              await navigator.clipboard.writeText(summary);
            } else {
              const ta = document.createElement('textarea');
              ta.value = summary; ta.setAttribute('readonly', '');
              ta.style.position = 'fixed'; ta.style.opacity = '0';
              document.body.appendChild(ta); ta.select();
              document.execCommand('copy'); ta.remove();
            }
            wkCopy.textContent = t('learn_habit_copied', '已复制 ✓');
            setTimeout(() => { wkCopy.textContent = t('learn_habit_copy', '复制周小结'); }, 1800);
          } catch (_) {}
        };
      } else {
        wk.hidden = true;
      }
    }
  }

  // ── 一组（#386 画布板 B，2026-09-24 用户裁定）────────────────────────────
  //
  // 终点从「今天全部清完」改成**一小组**。默认 5 张：小到必然完成得了，
  // 而「再来一组」是**可选**的，不是默认动作。练习模式不算组 —— 那条路没有「清完」。
  //
  // ⚠️ 不是设置项，也不动调度器：`dailyNew` / `deckSize` 一个字节没改，
  // 变的只是**一次给几张、什么时候说「做完了」**。
  const GROUP = 5;
  let inGroup = 0;

  function trackSession(props) {
    if (typeof MTTelemetry === 'undefined') return;
    try { MTTelemetry.track('review_session', props); } catch (_) {}
  }
  // 露出第一张卡：**立刻**记一条 opened（§3.10）。这是这一套里唯一不依赖「善终」的
  // 观测点 —— 发出去之后，用户后面怎么退出（包括直接杀掉 App）都不影响
  // 「他今天来过」已经落库。每轮只发一条。
  function sessOpened() {
    if (sess.open) return;
    sess.open = true;
    trackSession({ graded: 0, result: 'opened', left: 0 });
  }
  function sessEnd(result) {
    if (!sess.open) return;
    const graded = sess.graded;
    const left = result === 'left' ? deck.length : 0;
    sess.open = false; sess.graded = 0;
    trackSession({ graded, result, left });
  }
  // 打开了复习面，但今天没有到期卡（§3.10）。它**不是**一轮的结局 —— 那一轮根本没开始，
  // 所以不碰 sess，只按「每次打开至多一条」记一次。
  let nothingDueSent = false;
  function sessNothingDue() {
    if (nothingDueSent) return;
    nothingDueSent = true;
    trackSession({ graded: 0, result: 'nothing_due', left: 0 });
  }
  // 离开复习面：扩展是关页 / 跳走（pagehide），App 是返回首页或从复习页进设置（app.js 调 leave()）。
  // 练习模式不算 —— 那是另一条路，没有「清完」这件事。
  // 善终门槛是「学了一小会」，不是「清空」（2026-09-27 用户裁定：「完成 1 卡也要记，只要进入了
  // 学习学了一小会都算学了」）—— 评过 ≥1 张就走记 `done`，一张都没评才记 `left`
  // （telemetry-design §3 的 `review_session.result` 口径）。
  function leave() { if (!practicing) sessEnd(sess.graded > 0 ? 'done' : 'left'); }
  function stopReviewAudio() {
    // Stop active review TTS and clear MediaSession only when Review owns the viewport
    // (never interrupt #app-drive lock-screen audio on visibilitychange).
    const rv = typeof document !== 'undefined' ? document.getElementById('review-view') : null;
    if (!rv || !rv.hidden) {
      try { if (chunkView && chunkView.cleanup) chunkView.cleanup(); } catch (_) {}
      try { if (typeof LearnTTS !== 'undefined' && LearnTTS.stop) LearnTTS.stop(); } catch (_) {}
    }
  }
  window.addEventListener('pagehide', () => { leave(); stopReviewAudio(); });
  // App（长驻 WKWebView）里 pagehide 几乎不触发 —— 直接杀掉 App 时一条都发不出去，
  // 而那是 iOS / macOS 上最常见的退出方式（§3.10 零行的三层原因之一）。
  // visibilitychange 会给，切后台就当离开这一轮；回来再露卡会重新开一轮。
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') { leave(); stopReviewAudio(); } });
  let practicing = false;   // §5.3 — free practice: same card flow, asymmetric rule
  let donePractice = 0;
  let currentMode = 'read'; // §5.2 — which exercise form the card on screen is using
  let skillQueue = [];      // §5.4 — the skills this due date tests (1–2, rotation order)
  let extraMode = false;    // §5.4 — true while the appended second exercise is on screen
  let clozeState = null;    // write tier: { answers, inputs, checked, accept }
  let exState = null;       // §9.3 — current choice/pick exercise, or null (recall/cloze)
  let poolItems = [];       // §9.3 — corpus snapshot: local distractor/foil material
  let speakRec = null;      // §9.4 — live recording handle, or null
  let speakTimer = 0;       // §9.4 — elapsed-seconds repaint while recording
  let speakDenied = false;  // §9.4 — mic denied this session ⇒ the 说 form stops existing
  let ttsMode = 'off';  // 'off' | 'assist' | 'audio-first'
  let ttsAutoPlay = true;

  // Explicit keys, never get(null): the same bucket holds the unbounded `tr:`
  // cache and the `lq:` outbox, and reading the whole thing here would drag
  // both along. (docs/learning-design.md §7.) 读的键 = 订阅的键（WATCHED）。
  // PR9：READ_KEYS 手抄清单已删，键表 = schema 的 review 面 —— 双宿主同一份字节
  // 读同一张表（宽出的 ytTextColor 是字幕颜色，本页 onChanged 过滤时多认一个键，无害）。
  const READ_KEYS = SETTINGS_SCHEMA.keysFor('review');

  // Returns {ok, data}: a FAILED read is not an empty profile (page-settings 的契约，
  // §8.4.1）—— 启动时拿它当默认值是没办法，但热刷新时绝不能用「读失败」覆盖上一份。
  function loadSettings() {
    return PageSettings.read(READ_KEYS);
  }

  function srcLine(item, sources) {
    const s = sources.get(item.sourceId);
    // 文档来源（§9.7）：「📄 标题 · 第 n 页」，扩展里可点回到那一页；App 里由 AppDocs 接（D4），
    // 没有它就只显示文本 —— 一个点了没反应的链接比不给更糟。
    if (item.anchor && item.anchor.k === 'doc') {
      const label = '📄 ' + ((s && s.title) || item.anchor.title || t('doc_source_label', '文档')) + ' · ' + t('doc_page_n', '第 {n} 页').replace('{n}', String(item.anchor.page || 1));
      if (typeof AppDocs !== 'undefined' && AppDocs.open) { const a = document.createElement('a'); a.href = '#'; a.textContent = label; a.addEventListener('click', (e) => { e.preventDefault(); AppDocs.open(item.anchor.docId, item.anchor.page || 1); }); return a; }
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL && !AppLink.inApp()) {
        const a = document.createElement('a'); a.href = chrome.runtime.getURL('learn/docs.html') + '#doc=' + encodeURIComponent(item.anchor.docId) + '&page=' + (item.anchor.page || 1); a.target = '_blank'; a.rel = 'noopener'; a.textContent = label; return a;
      }
      return document.createTextNode(label);
    }
    // 对话来源（§9.6）：没有 host、没有可回放的音频 —— 只显示会话标题，不给链接。
    if (item.anchor && item.anchor.k === 'conv') {
      // 实时字幕（§9.8）沿用 k:'conv'，靠 mode 区分：没有「我说的」，来源标签是「实时字幕」。
      if (item.anchor.mode === 'subtitle') return document.createTextNode('📺 ' + ((s && s.title) || item.anchor.title || t('subtitle_source_label', '实时字幕')));
      const who = item.anchor.who === 'me' ? ' · ' + t('listen_me_badge', '我说的') : '';
      return document.createTextNode('🎙 ' + ((s && s.title) || item.anchor.title || t('listen_source_label', '对话')) + who);
    }
    // 交来的文字（§9.9）：系统翻译 / 划词 / 截图 / 输入。没有网页可回、没有页码、没有会话 —— 纯文字，不给链接。
    // 标题已经带了入口与月份（「系统翻译 · 2026-09」）；来源记录还没同步到时退回一个通用标签。
    if (item.anchor && item.anchor.k === 'handoff') {
      return document.createTextNode('↪ ' + ((s && s.title) || t('handoff_source_label', '交来的文字')));
    }
    const host = (() => { try { return new URL(s && s.url).hostname.replace(/^www\./, ''); } catch (_) { return ''; } })();
    const title = (s && s.title) || host || t('learn_unknown_source', '未知来源');
    const url = mediaUrl(item, s) || (s && s.url) || '';
    const label = host && host !== title ? host + ' · ' + title : title;
    if (!url) return document.createTextNode(label);
    const a = document.createElement('a');
    a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.textContent = label;
    return a;
  }

  // ─── 来源操作 (interaction-spec「来源治理」) ──────────────────────────
  // Law 2's fix-action surface: the place you NOTICE unwanted material is the
  // place you can act on it. A ⋯ button on the source line reveals two actions —
  // delete this site's cards (account-wide, §7.4) and stop capturing it (§8.9).

  function appendSrcActions(srcEl, item, sources) {
    const box = $('src-actions');
    if (!box || typeof LearnRules === 'undefined') return;
    box.hidden = true;
    box.textContent = '';
    const s = sources.get(item.sourceId);
    const host = (() => {
      try { return new URL(s && s.url).hostname.toLowerCase().replace(/^www\./, ''); }
      catch (_) { return ''; }
    })();
    if (!host) return;

    const more = document.createElement('button');
    more.className = 'src-more';
    more.textContent = '⋯';
    more.setAttribute('aria-label', t('learn_card_src_actions', '来源操作'));
    more.addEventListener('click', () => { box.hidden = !box.hidden; });
    srcEl.appendChild(more);

    const del = document.createElement('button');
    del.textContent = t('learn_src_delete', '删除已存') + ' · ' + host;
    del.addEventListener('click', async () => {
      // interaction-spec 全局原则: the whole handler is IDB reads + a bulk delete —
      // a second tap mid-flight would re-confirm and re-delete against a moving store.
      del.disabled = true;
      try {
        const [items, srcs] = await Promise.all([LearnStore.allItems(), LearnStore.allSources()]);
        const doomed = LearnRules.doomedFor(items, srcs, host);
        if (!doomed.itemIds.length) return;
        if (!(await LearnDialog.confirm(t('learn_delete_confirm', '删除 {host} 的 {n} 张卡？会同步到所有设备，不可恢复。')
          .replace('{host}', host).replace('{n}', String(doomed.itemIds.length)), { danger: true }))) return;
        await LearnStore.deleteItems(doomed.itemIds, Date.now());
        await LearnStore.deleteSourcesIfOrphan(doomed.sourceIds);
        // Account intent must reach the server promptly (§7.4); then rebuild —
        // the card on screen may no longer exist.
        if (typeof LearnSync !== 'undefined' && Registry.backend()?.enabled) {
          LearnSync.autoSync(Date.now(), { force: true }).catch(() => {});
        }
        await refreshCounts();
        await start();
      } finally { del.disabled = false; }
    });
    box.appendChild(del);

    const readRules = () => PageSettings.read(['learnRules']).then((r) => (r.data && r.data.learnRules) || null);
    const blk = document.createElement('button');
    readRules().then((rules) => {
      const blocked = LearnRules.isBlocked((s && s.url) || ('https://' + host + '/'), rules);
      blk.textContent = blocked ? t('learn_src_blocked', '已屏蔽') : (t('learn_src_block', '不再收录') + ' · ' + host);
      blk.disabled = blocked;
    });
    blk.textContent = t('learn_src_block', '不再收录') + ' · ' + host;
    blk.addEventListener('click', async () => {
      // interaction-spec 全局原则: disabled from the first await. On success it
      // STAYS disabled (已屏蔽 is a terminal state); restore only on failure.
      blk.disabled = true;
      try {
        const rules = await readRules();
        const base = rules || { v: 1, block: [], langs: null };
        if ((base.block || []).indexOf(host) < 0) {
          const next = LearnRules.withUpdate(base, { block: (base.block || []).concat([host]) });
          await new Promise((r) => chrome.storage.local.set({ learnRules: next }, r));
          if (typeof LearnSync !== 'undefined' && Registry.backend()?.enabled) {
            LearnSync.autoSync(Date.now(), { force: true }).catch(() => {});
          }
        }
        blk.textContent = t('learn_src_blocked', '已屏蔽');
      } catch (e) { blk.disabled = false; throw e; }
    });
    box.appendChild(blk);
  }

  function mediaUrl(item, source) {
    const a = item.anchor;
    if (!a || a.k !== 'media') return null;
    const base = (source && source.url) || '';
    if (!base) return null;
    const sec = Math.max(0, Math.floor((a.startMs || 0) / 1000));
    try {
      const u = new URL(base);
      u.searchParams.set('t', String(sec));
      return u.toString();
    } catch (_) { return base; }
  }

  // Media cards replay the ORIGINAL audio — never synthesized speech. But they do it
  // by OPENING the source at the timestamp, not by embedding it.
  //
  // Why not an inline player: YouTube's embedded player only accepts an http(s)
  // embedding origin. From `chrome-extension://` it refuses with "错误 153 · 视频播放器
  // 配置错误". Measured 2026-08-02 across four variants — youtube-nocookie.com and
  // youtube.com, each with the default referrer policy and with `no-referrer` — all
  // four failed identically. The `no-referrer` runs also rule out a sandboxed
  // extension page (opaque origin, no referrer), which is the same condition. There
  // is no workaround inside an extension page, so this is a permanent constraint,
  // not a bug to retry. Do not re-add the iframe.
  function renderMedia(item, sources) {
    const box = $('media');
    box.hidden = true;
    box.textContent = '';
    const a = item.anchor;
    if (!a || a.k !== 'media') return;
    const url = mediaUrl(item, sources.get(item.sourceId));
    if (!url) return;

    const btn = document.createElement('a');
    btn.className = 'replay';
    btn.href = url;
    btn.target = '_blank';
    btn.rel = 'noopener noreferrer';
    btn.textContent = t('learn_replay', '▶ 重听这个片段');
    box.appendChild(btn);

    const hint = document.createElement('p');
    hint.className = 'fallback';
    hint.textContent = t('learn_replay_hint', '在新标签页打开原视频并跳到该处（那里也会有双语字幕）');
    box.appendChild(hint);
    box.hidden = false;
  }

  // Why an engine cannot speak, in the user's words. An engine that silently does
  // nothing is the worst possible outcome here — the user cannot tell a missing
  // voice from a broken key from a typo'd URL.
  // 文案表在本文件之外（learn/tts.js）：同一次失败在复习页、设置页、宿主 App
  // 上必须说同一句话，三份手写表做不到 —— 已经做不到过。
  function reasonText(reason) { return LearnTTS.reason(reason, t); }

  // 语言未知的卡（Safari 采集、文档没选语言的那些）在被看到时补上语言（2026-09-13 用户裁定「就算真的未知，
  // 也应该靠 AI 推断」）：先按脚本猜（同步、免费），拉丁字母在后台问一次翻译引擎；猜到就写回这张卡并落盘，
  // 此后朗读、按语言的练习都不再把它当 und。一张卡只问一次（langAsked）；引擎没配 / 出错 ⇒ 保持 und，不报错。
  // BEL-363 SYS-6：绝不阻塞卡片渲染（避免 iOS Safari 上 und 卡片卡死在网络请求上）。
  const langAsking = new Map();
  function backfillLang(item) {
    if (!item || (item.lang && item.lang !== 'und') || item.langAsked) return;
    let code = '';
    try { code = (typeof LearnRules !== 'undefined' && LearnRules.guessLang) ? LearnRules.guessLang(item.text) : ''; } catch (_) {}
    if (code) {
      item.lang = code;
      item.langAsked = true;
      try { Promise.resolve(LearnStore.putItem(item)).catch(() => {}); } catch (_) {}
      return;
    }
    if (langAsking.has(item.id)) return;
    const run = (async () => {
      let detected = '';
      if (typeof TranslationAPI !== 'undefined' && TranslationAPI.detectLanguage && settings.provider) {
        try {
          detected = await TranslationAPI.detectLanguage(
            item.text, TranslationAPI.resolveProvider(settings.provider),
            settings.apiKey || '', settings.apiBaseUrl || '', settings.apiModel || ''
          );
        } catch (_) { detected = ''; }
      }
      item.langAsked = true;
      if (detected) item.lang = detected;
      try { await LearnStore.putItem(item); } catch (_) {}
      if (detected && deck[idx] === item) setupAudio(item, true);
    })();
    langAsking.set(item.id, run);
    run.finally(() => { langAsking.delete(item.id); });
  }


  function setNote(msg) { $('audio-note').textContent = msg || ''; }

  // Play epoch: each playCurrent invocation takes a ticket; only the LATEST
  // invocation may re-enable ▶ on a superseded resolve. Without it, a voices-
  // changed re-play for the same card supersedes the first call, whose resolve
  // would hand the button back while the newer speak is still in flight.
  let playEpoch = 0;

  async function playCurrent(auto) {
    const item = deck[idx];
    if (!item || ttsMode === 'off') return;
    const myEpoch = ++playEpoch;
    const btn = $('play');
    // Interaction-spec rule (语音节, 2026-08-09 二): while an IO-bound operation
    // is in flight, its control is DISABLED — loading (fetch/synthesis) and the
    // playback that follows both count. The button re-enables only when the
    // attempt settles: failure, interruption, or playback finishing.
    btn.disabled = true;
    setNote(t('tts_loading', '正在加载音频…'));
    const r = await LearnTTS.speak(item.text, item.lang);
    // This resolve may be seconds late (blocked speak resolves via timeout). If
    // the user has moved on, card entry resets the button's state anyway. But a
    // supersede while the SAME card stays on screen must give the button back —
    // the superseding speak was not started from this (disabled) button, so
    // nothing else will re-enable it.
    if (deck[idx] !== item) return;
    if (r.reason === 'superseded') {
      if (myEpoch === playEpoch) btn.disabled = false;
      return;
    }
    if (r.ok) {
      setNote(t('tts_playing', '播放中…'));
      btn.textContent = t('tts_replay', '▶ 再听一遍');
      await (r.done || Promise.resolve());
      if (deck[idx] !== item) return;
      btn.disabled = false;
      setNote('');
      return;
    }
    btn.disabled = false;
    // Every failure names itself — auto attempts included. A blocked autoplay's
    // message already tells the user what to do (tap the button), and a failed
    // network fetch must not dead-end as a silently cleared loading line.
    //
    // 屏幕上只放**说人话的那一句**，外加 HTTP 状态码（401/403/429 是用户能据以行动的）。
    // 原始异常名、MIME、字节数只进控制台。这里原本挂着一条标了「临时诊断」的串，把
    // `NotAllowedError play() failed because… | audio/mpeg 20480B fresh` 原样渲染给
    // 手机上的用户看，而且**已经随 1.6.4/1.6.5/1.6.6 出货**。调试残留不会自己过期，
    // 只会一版一版地跟着出去。
    if (r.detail) console.warn('[mt-tts]', r.reason, r.status || '', r.detail);
    setNote(reasonText(r.reason) + (r.status ? ' (HTTP ' + r.status + ')' : ''));
  }

  // Render the audio row for this card, and decide whether it can work at all
  // BEFORE offering a button that would always fail.
  // `quiet`: re-decide the button only, never start playback — the settings-change
  // path re-runs this for the card already on screen, and a settings edit is not a
  // request to hear the card again.
  async function setupAudio(item, quiet) {
    const box = $('audio');
    setNote('');
    $('play').textContent = t('tts_play', '▶ 听一遍');
    if (ttsMode === 'off') { box.hidden = true; return; }
    box.hidden = false;
    backfillLang(item);
    const av = await LearnTTS.available(item.lang, undefined, item.text);
    $('play').disabled = !av.ok;
    if (!av.ok) { setNote(reasonText(av.reason)); return; }
    if (quiet) return;
    if (ttsAutoPlay || ttsMode === 'audio-first' || currentMode === 'listen') playCurrent(true);
  }

  // Card stages. Audio-first staging (original hidden until revealed) applies when
  // the user chose the audio-first SETTING — or when the ladder put this card at the
  // LISTEN tier (§5.2), which is the same staging arrived at by strength instead of
  // by preference. In 'assist'/'off' reading, the original shows from the start.
  function applyStage(stage) {
    const audioFirst = currentMode === 'listen' || ttsMode === 'audio-first';
    $('orig').hidden = audioFirst && stage < 1;
    $('reveal-orig').hidden = !(audioFirst && stage < 1);
    $('reveal').hidden = stage !== 1;
    $('answer').hidden = stage < 2;
  }

  // §5.1 — memory strength, always visible. 「已掌握」 gets its user-visible
  // definition here: strength reaching KNOWN_S days.
  function renderStrength(item) {
    const s = item.sched && item.sched.s ? item.sched.s : 0;
    const cap = sched.KNOWN_S || LearnScheduler.DEFAULTS.KNOWN_S;
    $('strength-bar').style.width = Math.min(100, Math.round((s / cap) * 100)) + '%';
    const shown = s >= 10 ? Math.round(s) : Math.round(s * 10) / 10;
    $('strength-label').textContent = t('learn_strength', '记忆强度')
      + ' ' + shown + ' / ' + cap + ' ' + t('learn_days_unit', '天');
  }

  // §5.1 — every grade button carries its consequence. previewIntervals runs the
  // same applyReview the press would run, so the label cannot drift from the act.
  //
  // In PRACTICE the same honesty rule cuts the other way: grades 1–3 will not be
  // granted an interval (§5.3), so promising one would be the lie §5.1 exists to
  // prevent. Their labels go blank and the one-line rule above the grades explains;
  // grade 0 keeps 「重新学」 only when the card has a schedule to lapse.
  function renderGradePreviews(item) {
    // §5.3 practice and §5.4's second exercise share the same honesty problem:
    // grades 1–3 will not be granted an interval, so promising one would be the
    // lie §5.1 exists to prevent. Grade 0 keeps 「重新学」 — practiceOutcome does
    // lapse a scheduled card on a fail, on both paths.
    const noAdvance = practicing || extraMode;
    const iv = noAdvance ? null
      : LearnScheduler.previewIntervals(item.sched, Date.now(), sched);
    const hadSched = !!(item.sched && item.sched.s);
    document.querySelectorAll('.grade').forEach((b) => {
      const el = b.querySelector('.when');
      if (!el) return;
      const g = Number(b.dataset.grade);
      if (noAdvance) {
        el.textContent = g === 0 && hadSched ? t('learn_relearn', '重新学') : '';
      } else {
        el.textContent = g === 0 ? t('learn_relearn', '重新学') : fmtWhen(iv[g]);
      }
    });
    $('practice-note').hidden = !practicing;
    $('extra-note').hidden = !extraMode;
  }

  // §5.2/§5.4 skill badges. `caps` feeds the 全面掌握 gate: a skill whose form does
  // not exist for this card (no voice for its language / no mic+engine) is not a
  // missing skill. Lit = ever verified; lit but past the freshness window = 待重验
  // (stale), never dark again — a badge that un-lights reads as a demotion.
  function renderBadges(item, caps) {
    const now = Date.now();
    const sk = item.skills || {};
    const one = (id, key, possible) => {
      const el = $(id);
      el.classList.toggle('lit', !!sk[key]);
      el.classList.toggle('stale',
        !!sk[key] && !LearnScheduler.skillFresh(item, key, now, sched));
      el.hidden = !possible && !sk[key];
    };
    one('badge-read', 'read', true);
    one('badge-listen', 'listen', !!(caps && caps.listen));
    one('badge-speak', 'speak', !!(caps && caps.speak));
    one('badge-write', 'write', true);
    $('badge-full').hidden = !LearnScheduler.fullyMastered(item, caps, now, sched);
  }

  // ─── §9.3 exercise variants (MCQ / 盲听选词 / 理解题) ─────────────────────

  function resetExercise() {
    exState = null;
    $('ex-prompt').hidden = true;
    $('ex-options').hidden = true;
    $('ex-options').textContent = '';
    $('ex-options').classList.remove('chips');
    $('ex-check').hidden = true;
    $('ex-status').hidden = true;
    $('ex-status').textContent = '';
    // §9.4 — leaving a card mid-recording releases the mic; the blob is discarded
    // unheard. A recording indicator that outlives its card is a trust bug.
    if (speakRec) { try { speakRec.cancel(); } catch (_) {} speakRec = null; }
    if (speakTimer) { clearInterval(speakTimer); speakTimer = 0; }
    $('speak-box').hidden = true;
    $('speak-status').textContent = '';
    $('speak-transcript').hidden = true;
    $('speak-transcript').textContent = '';
    $('speak-score').hidden = true;
    $('speak-score').textContent = '';
  }

  // §9.4 — why the speak attempt failed, in the user's words (reason convention
  // shared with reasonText above).
  function sttReasonText(code) {
    switch (code) {
      case 'no_engine':
      case 'no_base': return t('stt_no_base', '还没配置转写端点');
      case 'device_no_file': return t('stt_device_no_file', '设备内置转写目前只用于对话');
      case 'no_key': return t('stt_no_key', '还没填转写 API Key');
      case 'network': return t('stt_network', '连不上转写端点——检查地址是否可达；自建服务还需允许跨域访问（CORS）');
      case 'no_mic': return t('stt_no_mic', '这个浏览器拿不到麦克风');
      case 'mic_denied': return t('stt_mic_denied', '麦克风权限被拒绝——本次会话改用其他题型');
      case 'stt_retired': return t('stt_retired', '该转写模型或端点已被服务商停服 —— 请在「设置 › 整段转写」中换用其他转写引擎或本地自建端点');
      case 'http': return t('stt_http', '转写服务返回了错误');
      case 'empty_transcript': return t('stt_empty', '没有识别到语音，再试一次');
      case 'unsupported': return t('stt_unsupported', '这个浏览器不支持录音');
      default: return t('stt_failed', '转写失败');
    }
  }

  // §9.4 说题卡: the original stays VISIBLE (this is reading aloud, not recall);
  // record → the user's own endpoint → speakScore constrains the grades.
  function renderSpeak(item) {
    exState = { kind: 'speak', decided: false };
    $('speak-box').hidden = false;
    $('ex-prompt').hidden = false;
    $('ex-prompt').textContent = t('learn_speak_prompt', '朗读这一句');
    $('speak-status').textContent = t('learn_speak_cost', '使用你配置的转写端点，每次录音一次调用');
    const btn = $('speak-record');
    btn.disabled = false;
    btn.textContent = t('learn_speak_record', '🎙 开始录音');
    $('orig').hidden = false;
    $('reveal').hidden = true;
    $('reveal-orig').hidden = true;
    $('answer').hidden = true;
    $('grades').hidden = true;
  }

  // §9.3 — one place turns an objective result into the allowed grade set,
  // mirroring the cloze 检查 rule.
  function applyGradeGate(allowed) {
    document.querySelectorAll('.grade').forEach((b) => {
      b.disabled = allowed.indexOf(Number(b.dataset.grade)) < 0;
    });
  }

  // §9.3 — which variant this render shows. Deterministic by (id, reps, skill) —
  // a reload re-asks the same question. Only 'comprehension' may charge (once per
  // card per PACK_VERSION, status line visible); every failure falls back to the
  // local variant of the same skill — a pack error never blocks a review.
  async function chooseVariant(item) {
    const reps = (item.sched && item.sched.reps) || 0;
    const canAI = typeof LearnExercisePack !== 'undefined' && LearnExercisePack.capable();
    const cachedPack = canAI ? await LearnExercisePack.cached(item.id) : null;
    let pack = cachedPack && cachedPack.data;
    const pick = LearnExercises.pickExercise(currentMode, item,
      { reps, poolSize: poolItems.length, hasAI: canAI });

    if (pick.needsPack && !pack) {
      $('ex-status').hidden = false;
      $('ex-status').textContent = t('learn_pack_loading',
        '正在用你配置的 API 生成本卡题目（一次调用，永久缓存）…');
      try {
        const r = await LearnExercisePack.get(item, explainLang);
        pack = r.data;
        if (deck[idx] === item) $('ex-status').hidden = true;
      } catch (e) {
        if (deck[idx] !== item) return null;
        // Named failure, then the LOCAL variant of the same skill renders below.
        $('ex-status').textContent = t('learn_pack_failed', '题目生成失败，已换用本地题型')
          + ' (' + ((e && e.code) || 'error') + ')';
      }
    }
    if (deck[idx] !== item) return null;

    if (pick.kind === 'mcq') {
      const q = LearnExercises.mcqFrom(item, poolItems,
        pack && pack.mcq && pack.mcq.distractors, reps);
      return q ? { kind: 'mcq', q } : { kind: 'recall' };
    }
    if (pick.kind === 'comprehension') {
      const qs = pack && pack.comprehension;
      if (qs && qs.length) return { kind: 'comprehension', q: qs[reps % qs.length] };
      return { kind: 'recall' };
    }
    if (pick.kind === 'listen-pick') {
      const q = LearnExercises.listenPickFrom(item, poolItems,
        pack && pack.listen && pack.listen.foils, reps);
      return q ? { kind: 'listen-pick', q } : { kind: 'listen-recall' };
    }
    return { kind: pick.kind };
  }

  // Single-tap choice exercises (译文选择题 / 理解题). The tap is both the answer
  // and the reveal; the objective result then constrains the grades — the cloze
  // rule, reused. Options are BUTTONS built with textContent: model output is
  // untrusted (§9.2), and so is corpus text on principle.
  function renderChoice(item, variant) {
    const isMcq = variant.kind === 'mcq';
    exState = { kind: variant.kind, decided: false };
    $('ex-prompt').hidden = false;
    $('ex-prompt').textContent = isMcq
      ? t('learn_mcq_prompt', '选出正确的译文')
      : variant.q.q;
    const box = $('ex-options');
    box.hidden = false;
    box.textContent = '';
    variant.q.options.forEach((opt, i) => {
      const b = document.createElement('button');
      b.className = 'ex-option';
      b.textContent = opt;
      b.addEventListener('click', () => {
        if (!exState || exState.decided) return;
        exState.decided = true;
        const okPick = i === variant.q.correct;
        Array.from(box.children).forEach((el, j) => {
          el.disabled = true;
          if (j === variant.q.correct) el.classList.add('ok');
        });
        if (!okPick) b.classList.add('bad');
        applyStage(2);
        $('orig').hidden = false;
        $('grades').hidden = false;
        applyGradeGate(LearnExercises.gradeGate(exState.kind, { correct: okPick }));
      });
      box.appendChild(b);
    });
    // The original stays visible (both variants test understanding OF it); the
    // translation stays hidden until the tap — the choice IS the reveal.
    $('orig').hidden = false;
    $('reveal').hidden = true;
    $('reveal-orig').hidden = true;
    $('answer').hidden = true;
    $('grades').hidden = true;
  }

  // 盲听选词: audio first, the original hidden; multi-select the words heard,
  // then 确认 locks the row, reveals, and gates the grades.
  function renderListenPick(item, variant) {
    exState = { kind: 'listen-pick', decided: false, sel: new Set(), q: variant.q };
    $('ex-prompt').hidden = false;
    $('ex-prompt').textContent = t('learn_listen_once', '先听一遍，再选出你听到的词');
    const box = $('ex-options');
    box.hidden = false;
    box.classList.add('chips');
    box.textContent = '';
    variant.q.options.forEach((opt, i) => {
      const b = document.createElement('button');
      b.className = 'ex-option chip';
      b.textContent = opt.w;
      b.addEventListener('click', () => {
        if (!exState || exState.decided) return;
        if (exState.sel.has(i)) { exState.sel.delete(i); b.classList.remove('sel'); }
        else { exState.sel.add(i); b.classList.add('sel'); }
      });
      box.appendChild(b);
    });
    $('ex-check').hidden = false;
    $('ex-check').disabled = false;
    $('orig').hidden = true;
    $('reveal-orig').hidden = true;
    $('reveal').hidden = true;
    $('answer').hidden = true;
    $('grades').hidden = true;
  }

  // §5.2 write tier: the cloze UI, from the pure builder. Inputs in document order;
  // sizes track their answers so the layout does not telegraph less than it must.
  // `accept` (§9.3, cached pack only — never generated for a cloze) widens the
  // checker with alternative forms; the answer of record stays the sentence's.
  // `kpOpts` (§5.4, cached notes only) makes the blanks rotate through the
  // card's knowledge points instead of the generic longest-word pick.
  function buildClozeUI(item, accept, kpOpts) {
    const c = LearnModel.clozeFor(item.text, kpOpts || undefined);
    const box = $('cloze');
    box.textContent = '';
    clozeState = { answers: [], inputs: [], checked: false, accept: accept || null };
    for (const p of c.parts) {
      if (p.t === 'text') { box.appendChild(document.createTextNode(p.v)); continue; }
      const inp = document.createElement('input');
      inp.className = 'cloze-blank';
      inp.size = Math.max(3, p.answer.length + 1);
      inp.autocapitalize = 'none'; inp.autocomplete = 'off'; inp.spellcheck = false;
      box.appendChild(inp);
      clozeState.answers.push(p.answer);
      clozeState.inputs.push(inp);
    }
    if (clozeState.inputs[0]) clozeState.inputs[0].focus();
  }

  // §9.2 — render the notes. Model output is UNTRUSTED: textContent only, never
  // innerHTML — a gloss is one prompt-injection away from being markup.
  function renderNotes(data) {
    const box = $('notes-box');
    box.textContent = '';
    const section = (title, rows, keyName) => {
      if (!rows || !rows.length) return;
      const h = document.createElement('p');
      h.className = 'notes-h';
      h.textContent = title;
      box.appendChild(h);
      for (const r of rows) {
        const line = document.createElement('p');
        line.className = 'notes-line';
        const b = document.createElement('b');
        b.textContent = r[keyName];
        line.appendChild(b);
        line.appendChild(document.createTextNode(' — ' + r.g));
        box.appendChild(line);
      }
    };
    section(t('learn_notes_words', '生词'), data.words, 'w');
    section(t('learn_notes_phrases', '短语搭配'), data.phrases, 'p');
    if (data.grammar) {
      const h = document.createElement('p');
      h.className = 'notes-h';
      h.textContent = t('learn_notes_grammar', '语法点');
      box.appendChild(h);
      const g = document.createElement('p');
      g.className = 'notes-line';
      g.textContent = data.grammar;
      box.appendChild(g);
    }
    box.hidden = false;
    $('notes-btn').hidden = true;
    $('notes-cost').hidden = true;
  }

  async function setupNotes(item) {
    const wrap = $('notes-wrap');
    wrap.hidden = !LearnNotes.capable();
    $('notes-box').hidden = true;
    $('notes-box').textContent = '';
    $('notes-btn').hidden = false;
    $('notes-btn').disabled = false;
    $('notes-cost').hidden = false;
    // The cost line doubles as the status line (loading / failure), so a new card
    // must reset it — or the last card's error haunts every card after it.
    $('notes-cost').textContent = t('learn_notes_cost', '使用你配置的 API，一次调用，永久缓存');
    if (wrap.hidden) return;
    // Cached notes render instantly — no spinner, no second charge
    // (interaction-spec 「解析」).
    const hit = await LearnNotes.cached(item.id);
    if (hit && hit.data && deck[idx] === item) renderNotes(hit.data);
  }

  async function show(sources) {
    currentSources = sources;
    const item = deck[idx];
    $('card').hidden = !item;
    $('empty').hidden = true;
    $('nothing-due').hidden = true;
    if (!item) return;

    LearnTTS.stop();
    $('orig').textContent = item.text;
    $('tr').textContent = item.tr;

    // The exercise form comes from the ladder + rotation (§5.2/§5.4). Availability
    // must be known BEFORE staging: a listen card whose language cannot be spoken
    // is a read card, not a broken one. `caps.speak` stays false until the speak
    // pipeline lands (§9.4).
    backfillLang(item);
    const av = ttsMode !== 'off' ? await LearnTTS.available(item.lang, undefined, item.text) : { ok: false };
    // §9.4 — speak exists only while an engine is configured AND the mic API is
    // present AND this session has not been denied the mic.
    const caps = {
      listen: av.ok,
      speak: !speakDenied && typeof LearnSpeech !== 'undefined' && LearnSpeech.capable(),
    };
    if (extraMode && skillQueue.length) {
      // Second exercise: same card, next queued skill — never recomputed, so the
      // queue the FIRST render promised is the queue the card delivers.
      currentMode = skillQueue[0];
    } else {
      extraMode = false;
      skillQueue = LearnScheduler.pickSkills(item, caps, Date.now(), sched);
      // §5.3 — practice reps stay single-exercise: the pool is user-sized and the
      // asymmetric rule already runs every rep; doubling them doubles nothing.
      if (practicing) skillQueue = skillQueue.slice(0, 1);
      currentMode = skillQueue[0];
    }

    renderStrength(item);
    renderBadges(item, caps);
    renderGradePreviews(item);

    const write = currentMode === 'write';
    clozeState = null;
    resetExercise();
    $('cloze').hidden = !write;
    $('write-prompt').hidden = !write;
    $('write-replaced').hidden = true;
    $('cloze-check').hidden = !write;
    $('cloze-check').disabled = false;
    $('shadow').hidden = currentMode !== 'listen';
    $('grades').hidden = write;   // write reveals the grades only after 检查
    document.querySelectorAll('.grade').forEach((b) => { b.disabled = false; });

    if (write) {
      // Translation up front, blanks to fill, no reveal step — 检查 is the reveal.
      // A CACHED pack's accept alternates widen the checker (§9.3); the local
      // exercise never triggers a generation. CACHED notes (never generated here
      // either) supply the knowledge-point targets: the blanks rotate through the
      // card's parsed 生词/短语 as reps grow (§5.4 — 这次挖这个词).
      const packHit = (typeof LearnExercisePack !== 'undefined' && LearnExercisePack.capable())
        ? await LearnExercisePack.cached(item.id) : null;
      const noteHit = await LearnNotes.cached(item.id);
      const kp = noteHit && noteHit.data
        ? [].concat(
            (noteHit.data.phrases || []).map((x) => x.p),   // phrases first: the
            (noteHit.data.words || []).map((x) => x.w))     // longer unit wins overlaps
        : null;
      buildClozeUI(item, packHit && packHit.data && packHit.data.accept,
        kp && kp.length
          ? { targets: kp, seed: (item.sched && item.sched.reps) || 0 }
          : null);
      $('orig').hidden = true;
      $('reveal').hidden = true;
      $('reveal-orig').hidden = true;
      $('answer').hidden = false;
    } else {
      // §9.3 — the variant rotation. A choice/pick variant replaces the recall
      // staging; the recall variants keep the staging exactly as before.
      const variant = await chooseVariant(item);
      if (!variant || deck[idx] !== item) return;
      if (variant.kind === 'mcq' || variant.kind === 'comprehension') {
        renderChoice(item, variant);
      } else if (variant.kind === 'listen-pick') {
        renderListenPick(item, variant);
      } else if (variant.kind === 'speak') {
        renderSpeak(item);
      } else {
        applyStage(currentMode === 'listen' || ttsMode === 'audio-first' ? 0 : 1);
      }
    }
    setupAudio(item);
    setupNotes(item);

    const src = $('src');
    src.textContent = '';
    src.appendChild(srcLine(item, sources));
    appendSrcActions(src, item, sources);

    renderMedia(item, sources);

    $('progress').textContent = practicing
      ? t('learn_practice_progress', '练习 {i} / {n}')
          .replace('{i}', String(idx + 1)).replace('{n}', String(deck.length))
      : t('learn_progress', '本轮进度') + ' ' + (idx + 1) + ' / ' + deck.length;
    maybeShowHowto();
  }

  async function grade(g, sources) {
    const item = deck[idx];
    if (!item) return;
    // interaction-spec 全局原则: the review-row write is IO — a double-tap on the
    // same grade would record the review twice and advance two cards. Disabled
    // here; the next card's render re-enables the whole row (show() does it).
    // The catch restores each button's PRIOR disabled state, not a blanket
    // enable: on a write-tier card 检查 left only the evidence-consistent grades
    // enabled, and a failure must not widen that gate.
    const gradeBtns = Array.from(document.querySelectorAll('.grade'));
    const wasDisabled = gradeBtns.map((b) => b.disabled);
    gradeBtns.forEach((b) => { b.disabled = true; });
    try {
      await gradeInner(g, sources, item);
    } catch (e) {
      gradeBtns.forEach((b, i) => { b.disabled = wasDisabled[i]; });
      throw e;
    }
  }

  async function gradeInner(g, sources, item) {
    LearnTTS.stop();
    const now = Date.now();
    // BEL-363 SYS-6：评分前记录本卡旧状态与旧 due，评分后增量维护计数（免每张卡全表重扫）。
    const prevState = LearnScheduler.stateFor(item);
    const prevDue = LearnScheduler.dueCount([item], now, sched);

    // §5.2/§5.4 — a pass at ≥「记得」 stamps this form's skill timestamp, on every
    // path and EVERY time (the freshness window reads the stamp, so refreshing it
    // is the point — the old light-once behavior would make 待重验 permanent):
    // practice proves nothing about long-term MEMORY (§5.3), but demonstrating a
    // skill is demonstrating a skill. `lastSeenAt` bumps with it so the stamp
    // reaches other devices — `touchedAt` reads timestamps, not badge bits.
    const stampSkill = () => {
      if (g < 2) return false;
      item.skills = Object.assign({}, item.skills);
      item.skills[currentMode] = now;
      item.lastSeenAt = now;
      return true;
    };

    if (practicing) {
      // §5.3 — the asymmetric rule lives in a PURE function; this is just plumbing.
      // A fail on a scheduled card lapses it; everything else writes no schedule,
      // and a candidate is never introduced from here (that is the daily deck's job,
      // which is also why newToday is untouched on this path).
      const next = LearnScheduler.practiceOutcome(item.sched, g, now, sched);
      let dirty = false;
      if (next) {
        item.sched = next;
        item.state = LearnScheduler.stateFor(item, sched);
        dirty = true;
      }
      if (stampSkill()) dirty = true;
      if (dirty) await LearnStore.putItem(item);
      await LearnStore.recordReview(item.id, g, now, { practice: 1, mode: currentMode });
      donePractice++;
      idx++;
      if (idx >= deck.length) { await endPractice(); return; }
      show(sources);
      if (!applyCountDelta(prevState, prevDue, item, now)) await refreshCounts();
      return;
    }

    // §5.4 — the appended second exercise. Asymmetric like practice (§5.3): a fail
    // is a real lapse, a pass refreshes the skill stamp and writes no schedule —
    // one due date advances one curve exactly once, which is the recorded boundary
    // against the rejected per-skill scheduling (§12).
    if (extraMode) {
      const next = LearnScheduler.practiceOutcome(item.sched, g, now, sched);
      let dirty = false;
      if (next) {
        item.sched = next;
        item.state = LearnScheduler.stateFor(item, sched);
        dirty = true;
      }
      if (stampSkill()) dirty = true;
      if (dirty) await LearnStore.putItem(item);
      await LearnStore.recordReview(item.id, g, now, { mode: currentMode, extra: 1 });
      extraMode = false;
      skillQueue = [];
      idx++;
      if (!$('pressure').hidden) refreshPressure();
      if (idx >= deck.length) { await start(); return; }
      show(sources);
      if (!applyCountDelta(prevState, prevDue, item, now)) await refreshCounts();
      return;
    }

    const wasNew = !item.sched || !item.sched.s;

    item.sched = LearnScheduler.applyReview(item.sched, g, now, sched);
    item.state = LearnScheduler.stateFor(item, sched);
    stampSkill();
    await LearnStore.putItem(item);
    await LearnStore.recordReview(item.id, g, now, { mode: currentMode });
    // The daily new-card budget is no longer written here: the review row just
    // recorded IS the ledger — introducedToday() derives today's spend from the
    // synced review log, so every device under one account agrees on the budget
    // (the old device-local `newToday` meta made each device promote its own
    // dailyNew, the last systematic cross-device count divergence).

    doneThisRun++;
    if (!practicing) { sess.graded++; inGroup++; latestReviews = latestReviews.concat([{ at: now }]); }
    const deltaApplied = applyCountDelta(prevState, prevDue, item, now);

    // §5.4 — a second stale skill re-renders the SAME card once more before the
    // deck moves on. Skipped after a fail: the card just lapsed and is coming back
    // soon anyway — piling a second test onto a lapse teaches only frustration.
    if (g > 0 && skillQueue.length > 1) {
      skillQueue = skillQueue.slice(1);
      extraMode = true;
      show(sources);
      if (!deltaApplied) await refreshCounts();
      return;
    }

    skillQueue = [];
    idx++;
    if (!$('pressure').hidden) refreshPressure();
    if (idx >= deck.length) { await start(); return; }
    // 够一组了：停在完成态。**只有还有卡时才停** —— 正好清空的那一次仍然走
    // #nothing-due（那一屏才是「今天的复习做完了」）。
    if (!practicing && inGroup >= GROUP) { await showGroupDone(sources); return; }
    show(sources);
    if (!deltaApplied) await refreshCounts();
  }

  // 一组做完了。这一屏要回答三件事，顺序不能反：**你来过**（习惯条）·
  // 还剩多少（陈述，不催促）· 要不要再来一组（可选）。
  async function showGroupDone(sources) {
    const due = countSnap ? countSnap.due : (await refreshCounts()).due;
    $('card').hidden = true;
    $('empty').hidden = true;
    $('nothing-due').hidden = true;
    $('group-done').hidden = false;
    $('group-done-title').textContent = t('learn_group_done', '今天这一组做完了');
    paintHabit(Date.now(), 'group-habit');
    const left = Math.max(0, Number(due) || 0);
    $('group-left').textContent = left
      ? t('learn_group_left', '今天还剩 {n} 张 —— 不急着一次做完。').replace('{n}', String(left))
      : t('learn_group_left_none', '剩下的明天再来。');
    $('group-more').textContent = t('learn_group_more', '再来一组');
    $('group-stop').textContent = t('learn_group_stop', '今天就到这儿');
    groupSources = sources;
    // 收获时刻（telemetry-design §3.12 ④）：做完一组（5 张）是这个面上最自然的停顿 ——
    // 从 Safari 那一行「回 App 复习」进来的人，走到这里就是那条路的终点。原来的触发点是
    // 「一轮刷完且 ≥3 张」，1.16.0 之前一次都没发生过。这里是做完一组之后弹出的这一屏，
    // 不是某个按钮的点击回调。只有 App 有系统评分；扩展复习页不加载 feedback.js，typeof 守卫。
    if (typeof MTFeedback !== 'undefined' && MTFeedback.noteValueMoment) {
      try { MTFeedback.noteValueMoment('review').catch(() => {}); } catch (_) {}
    }
  }
  let groupSources = null;

  // ─── §5.3 free practice ──────────────────────────────────────────────────

  async function startPractice() {
    const items = await LearnStore.allItems();
    poolItems = items;   // §9.3 — same variant material on the practice path
    const srcList = await LearnStore.allSources();
    const sources = new Map(srcList.map((s) => [s.id, s]));
    const pool = $('practice-pool').value;
    const limit = Number($('practice-batch').value) || 0;
    const practiceDeck = LearnScheduler.buildPracticeDeck(items, Date.now(), sched, { pool, limit });
    if (!practiceDeck.length) return;      // nothing matches the pool — leave the setup visible
    practicing = true;
    donePractice = 0;
    deck = practiceDeck;
    idx = 0;
    currentSources = sources;
    $('practice-setup').hidden = true;
    show(sources);
  }

  async function endPractice() {
    practicing = false;
    const n = donePractice;
    donePractice = 0;
    await start();
    $('progress').textContent = t('learn_practice_done', '练习完成 {n} 张。')
      .replace('{n}', String(n));
  }

  // Storage pressure. Law 2 forbids telling the PAGE anything; it requires telling
  // a user who turned capture on. This is that surface.
  async function refreshPressure() {
    const box = $('pressure');
    if (!box) return;
    try {
      const p = await LearnStore.pressure();
      if (!p) { box.hidden = true; return; }
      let msg = '';
      if (p.dropped > 0) {
        msg = t('learn_pressure_dropped', '有 {n} 条采集内容没能存下来（学习库满时会发生）。')
          .replace('{n}', String(p.dropped));
      } else if (p.evicted > 0) {
        msg = t('learn_pressure_evicted', '学习库已满，已自动淘汰 {n} 张旧卡为新内容腾地方。')
          .replace('{n}', String(p.evicted));
      } else if (p.atCap || p.nearCap) {
        msg = t('learn_pressure_near', '学习库快满了（{n} / {cap}）。')
          .replace('{n}', String(p.total)).replace('{cap}', String(p.cap));
      }
      box.hidden = !msg;
      if (!msg) return;
      $('pressure-msg').textContent = msg;
      // Only offer the targeted cleanup when it would actually reclaim something.
      $('pressure-fix').hidden = p.reclaimable === 0;
    } catch (_) { box.hidden = true; }
  }

  let countSnap = null;
  function paintCounts(snap) {
    if (!snap) return;
    const by = snap.by || {};
    // 总计在前（interaction-spec「多设备同步一致性」：每设备显示总条目数 + 各状态数，
    // 同一账号同步后逐字一致）。
    $('counts').textContent =
      t('learn_count_total', '总计') + ' ' + (snap.total || 0) + ' · ' +
      t('learn_count_due', '待复习') + ' ' + (snap.due || 0) + ' · ' +
      t('learn_count_learning', '学习中') + ' ' + (by.learning || 0) + ' · ' +
      t('learn_count_new', '候选') + ' ' + (by.candidate || 0) + ' · ' +
      t('learn_count_known', '已掌握') + ' ' + (by.known || 0);
  }
  function computeCounts(items, now) {
    const by = { candidate: 0, learning: 0, known: 0, muted: 0 };
    for (const it of items) {
      const st = LearnScheduler.stateFor(it);
      by[st] = (by[st] || 0) + 1;
    }
    const due = LearnScheduler.dueCount(items, now, sched);
    return { total: items.length, due, by };
  }
  function applyCountDelta(prevState, prevDue, item, now) {
    if (!countSnap) return false;
    const nextState = LearnScheduler.stateFor(item);
    const nextDue = LearnScheduler.dueCount([item], now, sched);
    if (prevState !== nextState) {
      if (countSnap.by[prevState] > 0) countSnap.by[prevState] -= 1;
      countSnap.by[nextState] = (countSnap.by[nextState] || 0) + 1;
    }
    countSnap.due = Math.max(0, countSnap.due - prevDue + nextDue);
    paintCounts(countSnap);
    return true;
  }
  async function refreshCounts(preloadedItems) {
    const items = Array.isArray(preloadedItems) ? preloadedItems : await LearnStore.allItems();
    const now = Date.now();
    countSnap = computeCounts(items, now);
    paintCounts(countSnap);
    return { items, due: countSnap.due, st: { total: countSnap.total, by: countSnap.by } };
  }

  // ─── 常驻同步状态行（interaction-spec「多设备同步一致性」，2026-08-09 用户裁定）──
  // 五态：同步中 / 同步完成·时间 / 离线 / 失败 / 未登录（仅本机数据）。公开构建
  // （MT_BACKEND 未编入或 enabled=false）整行隐藏——不存在的功能不许长死状态条。
  // 自动同步「可见但不打断」：IO 规则约束的是触发它的控件；自动路径没有触发控件，
  // 评分按钮永不因同步而禁用。
  function fmtClock(at) {
    try { return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
    catch (_) { return ''; }
  }
  // 「去 App 继续复习」。地址是自定义 scheme，按 flavor 走 —— 两个 flavor 两个
  // scheme，同名的话两版同时在场时由 iOS 随机挑一个去接（verification-spec §2.0
  // 为「跑的是哪一份没有确定答案」付过代价）。
  //
  // 带过去的只有一个不透明 userId：不是会话（那里面有 token），也不是邮箱。
  // 它只回答一个问题 —— 两边是不是同一个人。
  // 地址与「打不开怎么办」都在 AppLink 里，这里不再写第二份。
  function goAppUrl(userId) { return AppLink.deepLink(userId); }

  async function renderGoApp() {
    const gd = $('go-docs');
    if (gd) gd.hidden = AppLink.inApp();   // App 里的入口在首页（D4），不在这里
    const btn = $('go-app');
    if (!btn) return;
    // 人已经在 App 里了 —— 这个按钮是从浏览器往 App 送人的，在 App 里出现就是自指
    // （2026-09-06 报障：宿主 App 的复习页头长出了「在 App 里继续复习 →」）。
    // 宿主真值只有一个：AppLink.inApp()。
    if (AppLink.inApp()) { btn.hidden = true; return; }
    if (!Registry.backend()?.enabled) { btn.hidden = true; return; }
    const s = await LearnAuth.current().catch(() => null);
    // 未登录不给：没有 id 可带，而 App 那边此刻也拉不到任何东西 ——
    // 给一个按钮把人送去一个必然空着的界面，是把失败推迟到下一屏。
    if (!s || !s.userId) { btn.hidden = true; return; }
    btn.textContent = t('review_go_app', '在 App 里继续复习 →');
    // 地址挂到 dataset 上：它是这条链路上唯一能被读回的东西。藏在闭包里的话，
    // 「带没带 uid」「scheme 对不对」就只能靠读代码判断，而门禁读不到。
    btn.dataset.href = goAppUrl(s.userId);
    btn.hidden = false;
    // 打不开要说话：电脑上没装 App 时，自定义 scheme 一点反应都没有，浏览器
    // 既不跳转也不报错（2026-09-02 用户实测）。
    btn.onclick = () => AppLink.open(s.userId, (kind) => {
      let box = document.getElementById('app-open-fallback');
      if (!box) {
        box = document.createElement('p');
        box.id = 'app-open-fallback';
        box.className = 'muted';
        btn.parentNode.insertBefore(box, btn.nextSibling);
      }
      box.textContent = '';
      if (kind === 'store') {
        box.appendChild(document.createTextNode(
          t('app_open_failed', '这台设备上没能打开 App。') + ' '));
        const a = document.createElement('a');
        a.href = AppLink.storeUrl(); a.target = '_blank'; a.rel = 'noopener';
        a.textContent = t('app_open_store', '去 App Store 下载 →');
        box.appendChild(a);
      } else {
        box.textContent = t('app_not_on_platform',
          '这个 App 只有 iPhone、iPad 和 Mac 版。在这台设备上，就在浏览器里复习。');
      }
    });
  }

  function renderSyncStatus(ev) {
    const line = $('sync-line');
    if (!line) return;
    if (!Registry.backend()?.enabled) { line.hidden = true; return; }
    line.hidden = false;
    switch (ev.state) {
      case 'running':
        line.textContent = t('sync_status_running', '与服务器同步中…'); break;
      case 'done':
        line.textContent = t('sync_status_done_at', '同步完成 · {time}').replace('{time}', fmtClock(ev.at)); break;
      case 'offline':
        line.textContent = t('sync_status_offline', '当前网络离线，稍后自动重试。学习记录已保存在本机。'); break;
      case 'signed_out': {
        // **可点。** 这里是链路上一个真实的岔口：从官网交接块过来的人刚看到自己的卡，
        // 而「怎么让它们也出现在 App 里」的答案就是登录 —— 原来这行是纯文本，
        // 到此为止（2026-09-02 链路核查）。落点是登录框本身，不是设置页顶部。
        line.textContent = '';
        // App 里没有 options.html（垫片的 getURL 原样返回路径，链接是死的），登录在
        // App 自己的首页 —— 这里只说状态，不给一个点了没反应、文案还说「去 App」的链接。
        if (AppLink.inApp()) {
          line.textContent = t('sync_status_signed_out', '未登录，仅本机数据');
          break;
        }
        const a = document.createElement('a');
        // 开着免费额度时，这一行多说一件**此刻就能拿到**的东西（§8.10，画布 A6）。
        // 登录的理由从「以后也能在 App 里复习」变成「现在就有额度可领」——
        // 后者是当下的收益，而这一行本来就是全扩展里唯一一处主动提登录的地方。
        // 落点也随之从 #sync 变成 #grant：把人送到他刚读到的那句话对应的卡上。
        const grantOn = (typeof LearnGrant !== 'undefined') && LearnGrant.enabled();
        a.textContent = grantOn
          ? t('sync_status_signed_out_grant', '未登录，仅本机数据 —— 登录还能领一份免费额度 →')
          : t('sync_status_signed_out_cta', '未登录，仅本机数据 —— 登录后也能在 App 里复习 →');
        a.href = chrome.runtime.getURL('options/options.html') + (grantOn ? '#grant' : '#sync');
        a.target = '_blank';
        line.appendChild(a);
        break;
      }
      // A storage-read failure is NOT the signed-out state, and painting it as
      // one is the page-settings incident all over again (§8.4.1). Name it.
      case 'storage_error':
        line.textContent = t('sync_status_storage_error', '读不到登录状态（存储读取失败），稍后自动重试 —— 这不代表已退出登录。'); break;
      default:
        line.textContent = t('sync_status_error', '同步没能完成，稍后自动重试。'); break;
    }
  }

  function fmtWhen(ms) {
    const mins = Math.round(ms / 60000);
    if (mins < 60) return t('learn_in_minutes', '约 {n} 分钟后').replace('{n}', String(Math.max(1, mins)));
    const hours = Math.round(mins / 60);
    if (hours < 24) return t('learn_in_hours', '约 {n} 小时后').replace('{n}', String(hours));
    return t('learn_in_days', '约 {n} 天后').replace('{n}', String(Math.round(hours / 24)));
  }

  async function start() {
    // A rebuild is always a return to the SCHEDULED deck. pressure-fix (and anything
    // else that rebuilds) can fire mid-practice; leaving the flag up would apply the
    // practice rule to scheduled cards.
    practicing = false;
    extraMode = false;         // §5.4 — a rebuild abandons any pending second exercise
    skillQueue = [];
    $('practice-note').hidden = true;
    const now = Date.now();
    const [items, srcList, reviews] = await Promise.all([
      LearnStore.allItems(),
      LearnStore.allSources(),
      LearnStore.allReviews(),
      markVisit(now),
    ]);
    await refreshCounts(items);
    latestItems = items;
    latestReviews = reviews;
    poolItems = items;   // §9.3 — local distractor/foil material for the variants
    const sources = new Map(srcList.map((s) => [s.id, s]));

    // Account-level daily budget: derived from the SYNCED review log (first
    // non-practice review per card, UTC day), not device-local meta — one
    // account, one budget, every device (interaction-spec「多设备同步一致性」).
    const newToday = LearnScheduler.introducedToday(reviews, now);
    // 重建牌堆 = 新的一组（组计数只在「连着评」的那一段里有意义）。
    inGroup = 0;
    nothingDueSent = false;
    if ($('group-done')) $('group-done').hidden = true;
    scheduleIdle(() => { refreshPressure(); });

    deck = LearnScheduler.buildDeck(items, now, sched, newToday);
    idx = 0;

    // Practice is offered whenever there is a corpus and no scheduled deck on
    // screen — the deck-done page stops being a dead end (§5.3). The footer link
    // can reveal it at any other time.
    $('practice-setup').hidden = !(items.length && !deck.length);

    if (!items.length) {
      if ($('chunk-root')) $('chunk-root').hidden = true;
      $('card').hidden = true; $('nothing-due').hidden = true; $('empty').hidden = false;
      // 空态两支。采集开着时不许再说「去打开采集」—— 那句话对他是错的，
      // 而且会让他以为自己哪里做错了（2026-09-02 链路核查）。
      const capOn = !!(settings && settings.learnEnabled);
      const on = $('empty-on'); const off = $('empty-off'); const row = $('empty-settings-row');
      // 第三支优先：这台设备上有另一个账号的库时，上面两句都是错的 ——
      // 他的卡没有「还没攒到」，而是在另一个身份下（§8.4.1.2）。
      let other = false;
      try { other = await LearnAuth.otherAccountOnDevice(); } catch (_) {}
      const oth = $('empty-other');
      if (oth) oth.hidden = !other;
      if (on) on.hidden = other || !capOn;
      if (off) off.hidden = other || capOn;
      if (row) row.hidden = other || capOn;
      const appExt = $('empty-app-ext');
      if (appExt && other) appExt.hidden = true;
      $('progress').textContent = '';
      return;
    }

    // §9.11（BEL-477 D1 + BEL-478）：默认进入 Chunk（语块）模式；顶栏一键切回标准 SRS，
    // 既有 sched/skills 与所有 SRS 面板零损保留。
    paintModeToggle();
    if (learnMode === 'chunk' && $('chunk-root')) {
      $('empty').hidden = true;
      $('card').hidden = true;
      $('nothing-due').hidden = true;
      if ($('group-done')) $('group-done').hidden = true;
      $('practice-setup').hidden = true;
      if ($('howto')) $('howto').hidden = true;
      $('chunk-root').hidden = false;
      $('progress').textContent = '';
      let chunkTtsReady = false;
      if (typeof LearnTTS !== 'undefined' && LearnTTS.engine && LearnTTS.engine()) {
        const sample = items.find((x) => x && x.text && !(x.anchor && x.anchor.k === 'media'));
        const av = await LearnTTS.available(
          (sample && sample.lang) || 'en',
          200,
          (sample && sample.text) || 'hello'
        ).catch(() => ({ ok: false }));
        chunkTtsReady = !!(av && av.ok);
      }
      const micReady = !!(typeof LearnSpeech !== 'undefined' && LearnSpeech.micPresent && LearnSpeech.micPresent());
      const localAsrReady = !!(AppLink.inApp()
        && typeof NativeSpeech !== 'undefined'
        && NativeSpeech.available && NativeSpeech.available()
        && NativeSpeech.probeResult && NativeSpeech.probeResult().ok);
      ensureChunkView().update({
        items,
        sources,
        today: dayKey(now),
        ttsReady: chunkTtsReady,
        podcastReady: !!(AppLink.inApp() && typeof window !== 'undefined' && window.AppDriving && typeof window.AppDriving.start === 'function'),
        notesCapable: !!(typeof LearnNotes !== 'undefined' && LearnNotes.capable && LearnNotes.capable()),
        micReady,
        localAsrReady,
      });
      return;
    }
    if ($('chunk-root')) {
      $('chunk-root').hidden = true;
      try { if (chunkView && chunkView.cleanup) chunkView.cleanup(); } catch (_) {}
    }
    if (!deck.length) {
      $('card').hidden = true; $('empty').hidden = true; $('nothing-due').hidden = false;
      // 标题按「他刚做完」还是「今天本来就没有」分开 —— 同一句话对两种人只有一种是真的。
      const tEl = $('alldone-title');
      if (tEl) {
        tEl.textContent = doneThisRun
          ? t('learn_alldone_title', '今天的复习做完了')
          : t('learn_nothing_due_title', '今天没有要复习的');
      }
      paintHabit(now);    // 习惯条：先确认他来过（#386）
      // Say WHEN, rather than fabricating work by advancing cards early.
      const upcoming = items
        .filter((it) => it.sched && it.sched.dueAt)
        .map((it) => it.sched.dueAt - now)
        .filter((d) => d > 0)
        .sort((a, b) => a - b)[0];
      $('next-due').textContent = upcoming
        ? t('learn_next_due', '下一张卡片 {when}到期。').replace('{when}', fmtWhen(upcoming))
        : t('learn_alldone_body', '继续浏览和翻译，新的材料会自动进来。');
      // The cap has a dial (1–200, in settings); a wall nobody can see the dial
      // for reads as a defect (§5.1).
      $('cap-hint').textContent = t('learn_cap_hint', '每天新卡上限 {n} 张，可在设置里调整。')
        .replace('{n}', String(sched.dailyNew));
      $('progress').textContent = doneThisRun
        ? t('learn_done_run', '本次完成 {n} 张').replace('{n}', String(doneThisRun)) : '';
      // 清空 = done。原来只在这里发、而且要 doneThisRun 非零 —— 中途离开从来没有记录（#386：
      // 52 台存过语料、0 条）。现在离开也发（sessEnd('left')），两种结果互斥、每轮一条。
      // sess 开过 = 他刚把牌堆清空（done）；没开过 = 他一进来就没有到期卡（nothing_due）。
      const wasOpen = sess.open;
      if (sess.open) sessEnd('done'); else sessNothingDue();
      // 正好清空（或不满一组就做完了）不经 showGroupDone，收获时刻不能在这条最常见的完成
      // 路径上漏掉。门槛与 showGroupDone 对齐：本轮 ≥3 张才算收获；wasOpen 守卫保证一轮
      // 只计一次（sessEnd 已把 open 置 false，停在这一屏不会重复计）。host 守卫在
      // noteValueMoment 自己身上（host!=='app' 返回）。
      if (wasOpen && typeof MTFeedback !== 'undefined' && MTFeedback.noteValueMoment &&
          doneThisRun >= MTFeedback.RATING_MIN_DONE) {
        try { MTFeedback.noteValueMoment('review').catch(() => {}); } catch (_) {}
      }
      return;
    }

    sessOpened();           // 露出了一张计划卡：这一轮开始，并**当场**记一条 opened（§3.10）
    show(sources);
  }

  let currentSources = new Map();

  // §8.8 — the app enters this view without reloading the page (it is a long-lived
  // single page), so it needs a handle to rebuild the deck on entry. The extension
  // reloads per open and never calls this; exposing it there is harmless.
  // ─── Settings → runtime ──────────────────────────────────────────────────
  // Runs once at boot and again on every storage change (watchSettings). It used
  // to be inline in Boot and run ONCE: the app is a long-lived single page, so a
  // user who configured a speech key in settings and came back still had the boot
  // snapshot — ttsMode / the engine singletons / the deck cap — until the next
  // launch (2026-09-06 报障). Quick Setup, the primary first-run path, only wrote
  // storage and pushed nothing. The extension's review page reloads per open, so
  // there this only adds "options changed in another tab ⇒ live here".
  let settings = {};
  let learnMode = 'chunk';
  let chunkView = null;
  let explainLang = (typeof navigator !== 'undefined' && navigator.language) || 'zh-CN';

  function paintModeToggle() {
    const btnC = $('mode-chunk');
    const btnS = $('mode-srs');
    if (btnC) {
      btnC.classList.toggle('active', learnMode === 'chunk');
      btnC.setAttribute('aria-selected', learnMode === 'chunk' ? 'true' : 'false');
    }
    if (btnS) {
      btnS.classList.toggle('active', learnMode === 'srs');
      btnS.setAttribute('aria-selected', learnMode === 'srs' ? 'true' : 'false');
    }
  }

  function ensureChunkView() {
    if (chunkView) return chunkView;
    chunkView = createChunkView({
      root: $('chunk-root'),
      t,
      onUpdateChunk: async (id, patch) => {
        const updated = await LearnStore.updateItemChunk(id, patch, Date.now());
        if (updated) {
          poolItems = poolItems.map((x) => (x.id === updated.id ? updated : x));
        }
        return updated;
      },
      onPlayItem: async (item, playOpts) => {
        if (!item || typeof LearnTTS === 'undefined' || !LearnTTS.speak) return { ok: false };
        const lang = (item.lang && item.lang !== 'und') ? item.lang : LearnTTS.scriptLang(item.text || '');
        try { return await LearnTTS.speak(item.text || '', lang, playOpts || {}); } catch (_) { return { ok: false }; }
      },
      onPlayText: async (text, rawLang, playOpts) => {
        if (!text || typeof LearnTTS === 'undefined' || !LearnTTS.speak) return { ok: false };
        const lang = (rawLang && rawLang !== 'und') ? rawLang : LearnTTS.scriptLang(text);
        try { return await LearnTTS.speak(text, lang, playOpts || {}); } catch (_) { return { ok: false }; }
      },
      onStopAudio: () => {
        try { if (typeof LearnTTS !== 'undefined' && LearnTTS.stop) LearnTTS.stop(); } catch (_) {}
      },
      onGetCachedNote: (id) => (typeof LearnNotes !== 'undefined' && LearnNotes.cached ? LearnNotes.cached(id) : Promise.resolve(null)),
      onFetchNote: (item, noteOpts) => LearnNotes.get(item, explainLang, noteOpts),
      onReviewExamples: (item, examples) => LearnNotes.reviewExamples(item, examples, explainLang),
      onStartMic: () => LearnSpeech.startRecording(),
      onStartLocalAsr: (lang, onEvent) => {
        const locales = lang ? [lang] : [];
        return NativeSpeech.sttOpen({
          locales,
          onEvent: (kind, payload) => {
            if (kind === 'partial' && payload && payload.text) onEvent('partial', payload.text);
            else if (kind === 'final' && payload && payload.text) onEvent('final', payload.text);
            else if (kind === 'error') onEvent('error', '');
          },
        });
      },
      onStartPodcast: (opts) => {
        if (typeof window === 'undefined' || !window.AppDriving || typeof window.AppDriving.start !== 'function') return;
        const rv = $('review-view');
        const dr = $('app-drive');
        if (rv) rv.hidden = true;
        if (dr) dr.hidden = false;
        window.AppDriving.start(opts || {});
      },
      onOpenMedia: (item, src) => {
        const url = src && src.url;
        if (!url) return;
        try {
          const u = new URL(url);
          if (item && item.anchor && Number(item.anchor.startSec) > 0) {
            u.searchParams.set('t', String(Math.floor(item.anchor.startSec)));
          }
          window.open(u.toString(), '_blank', 'noopener');
        } catch (_) {}
      },
    });
    return chunkView;
  }

  async function setLearnMode(next) {
    const mode = next === 'srs' ? 'srs' : 'chunk';
    if (mode === learnMode) return;
    learnMode = mode;
    settings = Object.assign({}, settings, { learnMode: mode });
    paintModeToggle();
    try {
      await new Promise((res) => chrome.storage.local.set({ learnMode: mode }, res));
    } catch (_) {}
    await start();
  }

  if ($('mode-chunk')) $('mode-chunk').addEventListener('click', () => { setLearnMode('chunk'); });
  if ($('mode-srs')) $('mode-srs').addEventListener('click', () => { setLearnMode('srs'); });

  function applySettings(s) {
    settings = s || {};
    learnMode = settings.learnMode === 'srs' ? 'srs' : 'chunk';
    paintModeToggle();
    ttsMode = settings.ttsMode || 'off';
    ttsAutoPlay = settings.ttsAutoPlay !== false;
    // §9.2 — the notes gate follows the translator's engine unless a dedicated
    // notes engine is configured (notesProvider set ⇒ whole notes group wins;
    // resolveConfig owns that rule). No chat-capable engine (or no key) ⇒
    // capable() stays false ⇒ the entry point never renders.
    LearnNotes.configure(LearnNotes.resolveConfig(settings));
    explainLang = settings.uiLang && settings.uiLang !== 'auto'
      ? settings.uiLang : ((typeof navigator !== 'undefined' && navigator.language) || 'zh-CN');
    // §9.4 — the transcription engine group. Empty engine ⇒ capable() false ⇒ the
    // speak form does not exist. Guarded: content-script-less test hosts may load
    // review.js without the speech module.
    if (typeof LearnSpeech !== 'undefined') {
      LearnSpeech.configure({
        engineId: settings.sttEngine || '',
        baseUrl: settings.sttBaseUrl || '',
        apiKey: settings.sttApiKey || '',
        model: settings.sttModel || '',
      });
    }
    LearnTTS.configure({
      engineId: settings.ttsEngine || LearnTTS.DEFAULTS.engineId,
      baseUrl: settings.ttsBaseUrl || '',
      apiKey: settings.ttsApiKey || '',
      keyOwner: settings.ttsKeyOwner || '',
      model: settings.ttsModel || '',
      voice: settings.ttsVoice || '',
      rate: Number(settings.ttsRate) > 0 ? Number(settings.ttsRate) : 1,
      preferredPack: String(settings.ttsPreferredPack || ''),
      flagshipVoice: String(settings.ttsFlagshipVoice || 'Vivian'),
    });
    sched = Object.assign({}, LearnScheduler.DEFAULTS, {
      dailyNew: Number(settings.learnDailyNew) > 0
        ? Number(settings.learnDailyNew)
        : LearnScheduler.DEFAULTS.dailyNew,
    });
  }

  // Re-read + re-apply. A failed read keeps the previous snapshot (§8.4.1: a
  // storage failure is not "everything is default"). If the card on screen is
  // actually visible, re-decide its ▶ under the new config — same path as
  // onVoicesChanged — without starting playback. The app re-enters the view through
  // start() anyway, which rebuilds the deck under the new `sched`.
  async function reloadSettings() {
    const prevLang = settings.uiLang || 'auto';
    const prevMode = learnMode;
    const r = await loadSettings();
    if (!r || !r.ok) return;
    applySettings(r.data);
    if ((settings.uiLang || 'auto') !== prevLang) {
      // 双喂（PR9 翻转后）：PageText 管 React 树与本文件的 t；PageI18n 只剩扩展侧
      // 静态标记与 document.title —— applyI18n 读它自己的内部 locale，setUiLang 必须在前。
      // App 宿主内嵌于 #review-view，不覆写整壳 document.title（避免 iOS 控制中心误标「大肚猴翻译 · 复习」）。
      PageText.setUiLang(settings.uiLang);
      PageI18n.setUiLang(settings.uiLang);
      PageI18n.applyI18n(document.getElementById('review-view') ? null : 'learn_title_full');
    }
    if (learnMode !== prevMode && !(AppLink.inApp() && $('review-view') && $('review-view').hidden)) {
      await start();
      return;
    }
    if (learnMode === 'chunk' && $('chunk-root') && !$('chunk-root').hidden) {
      await start();
      return;
    }
    const it = deck[idx];
    const card = $('card');
    if (it && card && !card.hidden && card.offsetParent !== null) setupAudio(it, true);
  }

  // The settings bus. In the extension this is the real chrome.storage.onChanged;
  // in the app it is chrome-shim's emitter (added 2026-09-06 — before that the shim
  // had none, and every consumer here was a one-shot read). Filtered to the keys we
  // read: the same bucket takes a `tr:` cache write per translation. Debounced,
  // because one settings-page action writes several keys.
  let reloadTimer = 0;
  const WATCHED = new Set(READ_KEYS);
  function watchSettings() {
    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area && area !== 'local') return;
        if (!Object.keys(changes || {}).some((k) => WATCHED.has(k))) return;
        clearTimeout(reloadTimer);
        reloadTimer = setTimeout(() => {
          reloadSettings().catch((e) => console.error('[learn/review] settings reload failed', e));
        }, 150);
      });
    } catch (e) {
      // A host without onChanged is back to one read per load. Say so — silent is
      // how this class of bug stayed hidden.
      console.warn('[learn/review] no storage.onChanged in this host; settings apply at next load', e);
    }
  }

  // `_habit` 是**给测试的**（同 MTTelemetry._shape 的做法）：纯函数，没有副作用，
  // 界面不读它。连续天数这种「差一天就全错」的算术，单测比门禁便宜得多。
  // 「再来一组」：继续当前牌堆，组计数清零。「今天就到这儿」：这一轮到此为止 ——
  // 与关掉页面等价地记一条 left，界面停在一张「你来过了」的平静收尾上，不是空屏。
  $('group-more').addEventListener('click', async () => {
    inGroup = 0;
    $('group-done').hidden = true;
    if (idx >= deck.length) { await start(); return; }
    show(groupSources || currentSources);
    if (countSnap) paintCounts(countSnap); else await refreshCounts();
  });
  $('group-stop').addEventListener('click', async () => {
    inGroup = 0;
    // 做满一组（5 张）后主动收尾是**目标达成**，不是半途离开（2026-09-27 裁定：
    // 5 张一组记一条、完成 1 张也算 —— 门槛是「学了一小会」）。见 telemetry-design §3。
    sessEnd('done');
    $('group-done').hidden = true;
    $('card').hidden = true;
    $('nothing-due').hidden = false;
    $('alldone-title').textContent = t('learn_group_done', '今天这一组做完了');
    paintHabit(Date.now());
    $('next-due').textContent = t('learn_group_bye', '剩下的明天再说 —— 回来就好。');
    $('cap-hint').textContent = '';
  });

  window.LearnReview = { start, reloadSettings, leave, _habit: { dayKey, streakOf, lastSeven, weeklyLocalStats } };

  // ─── Boot ────────────────────────────────────────────────────────────────

  const boot = await loadSettings();
  applySettings(boot && boot.data);
  // 双喂（PR9 翻转后，同 reloadSettings）：PageText 管 React 树与本文件的 t，
  // PageI18n 涂扩展侧 44 处静态标记与 document.title。
  PageText.setUiLang(settings.uiLang);
  PageI18n.setUiLang(settings.uiLang);
  PageI18n.applyI18n(document.getElementById('review-view') ? null : 'learn_title_full');
  watchSettings();

  document.querySelectorAll('.grade').forEach((b) => {
    b.addEventListener('click', () => grade(Number(b.dataset.grade), currentSources));
  });
  // Reveal is user-initiated, always. Nothing auto-advances, nothing is timed.
  $('reveal').addEventListener('click', () => applyStage(2));
  $('reveal-orig').addEventListener('click', () => applyStage(1));
  $('play').addEventListener('click', () => playCurrent(false));
  // Platform voices load asynchronously and can land AFTER the first card was
  // rendered. Without this the card keeps the verdict it was given while the list
  // was still empty — a disabled button and "no built-in speech" on a machine that
  // has plenty. Re-decide for whatever card is on screen.
  LearnTTS.onVoicesChanged(() => { const it = deck[idx]; if (it) setupAudio(it); });
  const openOptions = (e) => {
    e.preventDefault();
    try { chrome.runtime.openOptionsPage(); }
    catch (_) { window.open(chrome.runtime.getURL('options/options.html'), '_blank'); }
  };
  $('open-settings').addEventListener('click', openOptions);
  $('empty-settings').addEventListener('click', openOptions);
  // 空态是用户产生「为什么一张卡都没有」疑问的地方 —— 引导入口在这里最有用。
  // 只在扩展里显示：App 侧 paintAppEmptyState() 会把这一行藏掉（那里打不开
  // chrome-extension:// 页面，而且 App 结构上不采集）。
  const obRow = $('empty-onboard-row');
  if (obRow) {
    obRow.hidden = false;
    $('empty-onboard').addEventListener('click', (e) => {
      e.preventDefault();
      try { window.open(chrome.runtime.getURL('onboard/onboard.html'), '_blank'); } catch (_) {}
    });
  }

  // §5.3 — free practice entries.
  $('practice-open').addEventListener('click', (e) => {
    e.preventDefault();
    $('practice-setup').hidden = false;
    $('practice-setup').scrollIntoView({ block: 'nearest' });
  });
  $('practice-start').addEventListener('click', async (e) => {
    // Full-corpus IDB read (全局原则) — and startPractice() may settle to "pool
    // is empty, setup stays visible", which without the disable flicker was
    // indistinguishable from the click having done nothing at all.
    const btn = e.currentTarget;
    btn.disabled = true;
    try { await startPractice(); } finally { btn.disabled = false; }
  });

  // §9.2 — generate on demand. One call, cached per prompt version (LearnNotes
  // regenerates only when a prompt fix invalidates the old output); failures
  // name themselves in the cost line's place rather than leaving a dead button.
  $('notes-btn').addEventListener('click', async () => {
    const item = deck[idx];
    if (!item) return;
    $('notes-btn').disabled = true;
    $('notes-cost').textContent = t('learn_notes_loading', '解析中…');
    try {
      const r = await LearnNotes.get(item, explainLang);
      if (deck[idx] === item) renderNotes(r.data);
    } catch (e) {
      // Same guard as the success branch: a failure landing after the user moved
      // on must not stamp the previous card's error onto the current card.
      if (deck[idx] !== item) return;
      // The failure line names its cause — "HTTP 401" and "bad_output" call for
      // opposite fixes (key vs retry), and a bare 解析失败 hides which one this is.
      const why = e && e.code === 'http' ? 'HTTP ' + e.status
        : e && e.code ? e.code
        : (e && e.name === 'TypeError' ? 'network' : 'error');
      console.error('[learn/notes] generation failed:', why, e);
      // empty_output gets its own sentence: "稍后再试" is a lie there — the fix
      // is switching to a chat model, and this line is where users will look.
      $('notes-cost').textContent = e && e.code === 'empty_output'
        ? t('learn_notes_failed_empty', '模型没有返回正文——思考（推理）型模型不适合句子解析，请在设置中改用对话模型。')
        : t('learn_notes_failed', '解析失败，稍后再试') + ' (' + why + ')';
      $('notes-btn').disabled = false;
    }
  });

  // §5.2 write tier — 检查 is both the check and the reveal. The objective result
  // then CONSTRAINS the grades: after writing it correctly, 不记得 contradicts the
  // evidence on screen; after failing, so do 有点难/记得/太简单. Wrong blanks are
  // replaced with the right answer — the correction is the teaching moment.
  $('cloze-check').addEventListener('click', () => {
    if (!clozeState || clozeState.checked) return;
    let allOk = true;
    clozeState.inputs.forEach((inp, i) => {
      // §9.3 — pack `accept` alternates widen the check; the sentence's own
      // answer stays the answer of record (and the correction shown).
      const alts = (clozeState.accept && clozeState.accept[clozeState.answers[i]]) || [];
      const okOne = LearnModel.clozeCheck(clozeState.answers[i], inp.value)
        || alts.some((a) => LearnModel.clozeCheck(a, inp.value));
      inp.classList.add(okOne ? 'ok' : 'bad');
      if (!okOne) { allOk = false; inp.value = clozeState.answers[i]; }
      inp.disabled = true;
    });
    clozeState.checked = true;
    $('cloze-check').disabled = true;
    $('write-replaced').hidden = allOk;   // say so when corrections were made
    $('orig').hidden = false;
    $('grades').hidden = false;
    document.querySelectorAll('.grade').forEach((b) => {
      const g = Number(b.dataset.grade);
      b.disabled = allOk ? g === 0 : g > 0;
    });
  });

  // §9.4 说题卡 — one button, three states: start → stop(+elapsed) → 识别中.
  // IO 在途，控件不可用: from stop to the transcription settling, the whole speak
  // control is disabled with a named status. A mic denial collapses the speak
  // capability for the session and re-renders the card on its next eligible
  // skill — never a dead card. The recording blob is discarded after transcribe.
  const speakFail = (item, code) => {
    $('speak-status').textContent = sttReasonText(code) + ' (' + code + ')';
    if (code === 'mic_denied' || code === 'no_mic') {
      speakDenied = true;
      extraMode = false;
      skillQueue = [];
      show(currentSources);
      return true;
    }
    return false;
  };
  $('speak-record').addEventListener('click', async () => {
    const item = deck[idx];
    if (!item || !exState || exState.kind !== 'speak') return;
    const btn = $('speak-record');

    if (!speakRec) {
      // Start. Any TTS playback stops first — one audio channel at a time.
      LearnTTS.stop();
      btn.disabled = true;
      let rec;
      try {
        rec = await LearnSpeech.startRecording();
      } catch (e) {
        if (deck[idx] !== item) return;
        if (!speakFail(item, (e && e.code) || 'error')) btn.disabled = false;
        return;
      }
      if (deck[idx] !== item) { try { rec.cancel(); } catch (_) {} return; }
      speakRec = rec;
      const t0 = Date.now();
      const paint = () => {
        btn.textContent = t('learn_speak_stop', '■ 停止')
          + ' ' + Math.round((Date.now() - t0) / 1000) + 's';
      };
      paint();
      speakTimer = setInterval(paint, 1000);
      $('speak-status').textContent = t('learn_speak_recording', '录音中——读出上面的句子');
      btn.disabled = false;
      return;
    }

    // Stop → transcribe → score. Whole control disabled until the attempt settles.
    const rec = speakRec;
    speakRec = null;
    clearInterval(speakTimer);
    speakTimer = 0;
    btn.disabled = true;
    $('speak-status').textContent = t('learn_speak_busy', '识别中…');
    try {
      const out = await rec.stop();
      const transcript = await LearnSpeech.transcribe(out.blob, out.ext, item.lang);
      if (deck[idx] !== item) return;
      const r = LearnExercises.speakScore(item.text, transcript);
      exState.decided = true;
      $('speak-transcript').hidden = false;
      $('speak-transcript').textContent = transcript;
      $('speak-score').hidden = false;
      $('speak-score').textContent = t('learn_speak_score', '与原句匹配 {n}%')
          .replace('{n}', String(Math.round(r.score * 100)))
        + (r.missed.length
          ? ' · ' + t('learn_speak_missed', '漏读：') + r.missed.slice(0, 5).join(' ')
          : '');
      applyStage(2);
      $('grades').hidden = false;
      applyGradeGate(LearnExercises.gradeGate('speak', r));
      // Re-recording is allowed once the attempt settles (a better read re-gates);
      // the cost line returns so the next call is never a surprise charge.
      btn.textContent = t('learn_speak_again', '🎙 再录一次');
      btn.disabled = false;
      $('speak-status').textContent = t('learn_speak_cost', '使用你配置的转写端点，每次录音一次调用');
    } catch (e) {
      if (deck[idx] !== item) return;
      if (!speakFail(item, (e && e.code) || 'error')) {
        btn.textContent = t('learn_speak_again', '🎙 再录一次');
        btn.disabled = false;
      }
    }
  });

  // §9.3 盲听选词 — 确认 locks the selection, reveals, and gates the grades on
  // the objective result (exact set match: every heard word picked, no foil).
  $('ex-check').addEventListener('click', () => {
    if (!exState || exState.kind !== 'listen-pick' || exState.decided) return;
    exState.decided = true;
    $('ex-check').disabled = true;
    const q = exState.q;
    let allOk = true;
    Array.from($('ex-options').children).forEach((el, i) => {
      el.disabled = true;
      const hit = !!q.options[i].hit;
      const chosen = exState.sel.has(i);
      if (hit) el.classList.add('ok');
      if (chosen !== hit) {
        allOk = false;
        if (chosen && !hit) el.classList.add('bad');
      }
    });
    $('orig').hidden = false;
    applyStage(2);
    $('grades').hidden = false;
    applyGradeGate(LearnExercises.gradeGate('listen-pick', { correct: allOk }));
  });

  // Drain the outbox first — this page is one of the few places that can, since the
  // corpus lives in the extension origin and the service worker cannot be trusted
  // on Safari iOS.
  $('pressure-fix').addEventListener('click', async (e) => {
    // interaction-spec 全局原则: bulk IDB delete + three refreshes — disabled
    // until the whole settle, else a second tap races the rebuild.
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const n = await LearnStore.clearKnown().catch(() => 0);
      await refreshPressure();
      await refreshCounts();
      if (!n) return;
      // The corpus changed underneath the deck, so rebuild rather than leaving a
      // card on screen that no longer exists.
      await start();
    } finally { btn.disabled = false; }
  });


  // One-time explainer (§5.1): shown above the first card ever seen, non-blocking,
  // dismissed forever. Not shown over the empty state — grading advice before there
  // is anything to grade would explain the wrong thing.
  let howtoChecked = false;
  function maybeShowHowto() {
    if (howtoChecked) return;
    howtoChecked = true;
    LearnStore.getMeta('howtoSeen', 0).then((seen) => {
      if (!seen && !$('card').hidden) $('howto').hidden = false;
    }).catch(() => {});
  }
  function scheduleIdle(fn) {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => { try { fn(); } catch (_) {} }, { timeout: 1500 });
    else setTimeout(() => { try { fn(); } catch (_) {} }, 0);
  }
  $('howto-ok').addEventListener('click', async (e) => {
    // Meta write is IO too (全局原则) — though the panel hides first, so this is
    // belt-and-braces against a double-fire of the write.
    e.currentTarget.disabled = true;
    $('howto').hidden = true;
    await LearnStore.setMeta('howtoSeen', 1);
  });

  // Bind the corpus before anything reads it: which database this surface uses
  // depends on who is signed in (§ account switch).
  //
  // Bounded on purpose. This is the FIRST await in the page's bootstrap, so an
  // unsettled storage read here does not degrade the page — it stops it dead, and
  // the review surface comes up blank with nothing said about why (§「等待必须有
  // 上限」). Worst case after the ceiling: this surface reads whichever corpus was
  // already selected, which is the pre-existing behaviour, not a new failure.
  // 天花板是第二道防线，不是解释。根因（绑定反过来要先开库）已经在 auth.js 里修掉，
  // 但这是整页引导序列的第一个 await：它一旦不落定，页面不是降级而是停死，且什么
  // 都不说。留一个上限，最坏结果退回「用已经选中的那个库」——那是改动前的行为。
  try {
    await Promise.race([
      LearnAuth.bindCorpus(),
      new Promise((r) => setTimeout(r, 1500)),
    ]);
  } catch (_) {}

  // §7.5 — restore BEFORE drain and before the entry-forced sync: a UUID-rotated
  // (or otherwise emptied) corpus comes back from the local backup for signed-out
  // users; the pull below heals signed-in ones. Guarded: the app bundle
  // deliberately ships without LearnBackup.
  if (typeof LearnBackup !== 'undefined') {
    try { await LearnBackup.restoreIfEmpty(); } catch (_) {}
  }
  // BEL-363 SYS-6：App 冷启时 #review-view 默认隐藏，跳过冗余的 start()/allItems()/pressure()
  // 扫描（真正进入复习页时 shell-model 会调 LearnReview.start()）；扩展复习页直出首卡，
  // 将 LearnBackup.maybeRun / refreshPressure / 初始同步状态行延后到空闲执行。
  const hiddenInApp = AppLink.inApp() && $('review-view') && $('review-view').hidden;
  if (!hiddenInApp) {
    await LearnDrain.run();
    await start();
    if (typeof LearnBackup !== 'undefined') {
      scheduleIdle(() => { try { LearnBackup.maybeRun(); } catch (_) {} });
    }
  } else {
    scheduleIdle(() => { LearnDrain.run().catch(() => {}); });
  }

  // §8.8 修订版 — opening this page is an ENTRY, and entry FORCES a sync
  // (interaction-spec「多设备同步一致性」: 每次进入即同步，绕过节流). Still
  // fire-and-forget AFTER the first deck is on screen: blocking start() on the
  // network would hold the whole page hostage to a slow sync the user never asked
  // for. If the pull actually brought something new AND no card is mid-review
  // (empty / deck-done states — exactly where fresh material matters most),
  // rebuild; a card on screen is never yanked.
  if (typeof LearnSync !== 'undefined') {
    LearnSync.onStatus(async (ev) => {
      renderSyncStatus(ev);
      if (ev.state === 'done') {
        if (!(AppLink.inApp() && $('review-view') && $('review-view').hidden)) {
          await refreshCounts();
          if (ev.pulled && (ev.pulled.cards || ev.pulled.reviews) && $('card').hidden) {
            await start();
          }
        }
        // A sync that just landed material is a good, already-quiet moment to
        // refresh the local backup (§7.5) — throttled inside maybeRun.
        if (typeof LearnBackup !== 'undefined') {
          try { LearnBackup.maybeRun(); } catch (_) {}
        }
      }
    });
    // 初始态：还没跑同步之前，用上一次成功时间铺底；无记录且已登录则等首跑覆盖。
    scheduleIdle(() => {
      (async () => {
        if (Registry.backend()?.enabled) {
          const lastOk = await LearnStore.getMeta(LearnSync.LAST_OK, 0).catch(() => 0);
          const session = await LearnAuth.current().catch(() => null);
          // Storage-read failure ≠ signed out (§8.4.1): the session may be fine
          // and merely unreadable this instant. Say that, never 「未登录」.
          if (!session && LearnAuth.lastLoadError()) renderSyncStatus({ state: 'storage_error', at: Date.now() });
          else if (!session) renderSyncStatus({ state: 'signed_out', at: Date.now() });
          else if (lastOk) renderSyncStatus({ state: 'done', at: lastOk });
          // 跨面交接的按钮。**排在链条之后**，不是插在 if/else 中间 ——
          // 插进去是语法错误，而它的表现不是报一行错，是整个 review.js 不解析、
          // 复习页一片空白（2026-09-02 我自己刚踩过一次）。
          renderGoApp();
        }
      })().catch(() => {});
    });
    if (!hiddenInApp) {
      LearnSync.autoSync(Date.now(), { force: true }).catch(() => {});
    }
    // 断网自愈：网络回来立刻补一次进入级同步，而不是等下一次打开页面。
    try {
      window.addEventListener('online', () => {
        LearnSync.autoSync(Date.now(), { force: true, online: true }).catch(() => {});
      });
    } catch (_) {}
  }
})();

// 用量事件：扩展页打开即 flush + 当日心跳（docs/telemetry-design.md §4）。
try { if (typeof MTTelemetry !== 'undefined') MTTelemetry.init({ flushNow: true }); } catch (_) {}
}
