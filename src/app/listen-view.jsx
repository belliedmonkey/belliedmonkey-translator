// src/app/listen-view.jsx — 对话 · 实时听译 / 实时字幕（PR6c，接替 app/listen.js 的 wire()）。
//
// 分工（与 settings-view 同一条契约）：listen-model.js 管全部状态与副作用，本文件纯渲染；
// 原 wire() 的事件挂载变成 JSX 的 onClick/onChange，静态文案直接进 JSX（useT 驱动），
// 命令式叶子照旧只留骨架（id 全保留，hidden 纪律：派生布尔传给始终挂载的元素）。
//
// 两个 store：
//   · viewVersion —— canvas.view(area) 都 bump 它，ListenView 整体重渲染。area 只是语义
//     标注（'mode'|'clock'|'state'|…），与原 paint/renderXxx 手动分区等价：渲染期全部
//     getter 现算，算出来的就是当下该画的样子。
//   · entryVersion —— canvas.entry() 只 bump 它。首页入口卡独立订阅：refreshEntry 在
//     boot 早期就会 bump，不能连坐整个 ListenView，更不能丢。
//
// canvas 是模块级接线的（不是 useEffect）：模型 wire() 在 bootShell 里跑，而 refreshEntry
// 的 probe 回调可能早于 React 提交完成 —— no-op 默认值会吃掉那几次 bump，入口卡就停在
// 初始 hidden。import 时接管，任何时点的调用都落进订阅集合。
//
// section 本体（#app-listen）的 hidden 由模型 open()/leave() shell 级直写（原 :712/:887
// 同一条路）：React 对「vdom 没变的属性」不写 DOM，两套写入互不打架。

import { flushSync } from 'react-dom';
import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import PageText from '../lib/i18n.js';
import listenModel from './listen-model.js';
import { acquireModalInert } from '../shared/modal-inert.js';

const $ = (id) => document.getElementById(id);

// ── canvas 接线（模块级，见头注释）────────────────────────────────────────────
// flushSync 是模型头注释点名的契约：原代码每个 canvas 调用点之后 DOM 就已经是新的
// （verify-listen 的同步读全靠它），React 默认的异步调度会把提交推迟到下一个宏任务
// —— 同步断言全部扑空。bump 的三个来源（模型动作、探针回调、onTick）都不在 React
// 渲染期内，flushSync 合法。
// BEL-364 P2-1 (SYS-5)：微任务合批 flushSync。同一 JS tick 内连续多次 canvas.view /
// canvas.entry 合并成 1 次同步提交；因微任务早于 await 续行、rAF 与下一次绘制执行，
// verify-listen 与交互读数仍拿到最新 DOM，同时避免 20Hz 电平 / 连续状态切换重复排布。
let viewVersion = 0;
let entryVersion = 0;
const viewSubs = new Set();
const entrySubs = new Set();
let viewPending = false;
let entryPending = false;
const scheduleMicro = typeof queueMicrotask === 'function'
  ? queueMicrotask
  : (fn) => Promise.resolve().then(fn);
function flushView() {
  viewPending = false;
  flushSync(() => { viewSubs.forEach((f) => f()); });
}
function flushEntry() {
  entryPending = false;
  flushSync(() => { entrySubs.forEach((f) => f()); });
}
listenModel.canvas.view = () => {
  viewVersion += 1;
  if (viewPending) return;
  viewPending = true;
  scheduleMicro(flushView);
};
listenModel.canvas.entry = () => {
  entryVersion += 1;
  if (entryPending) return;
  entryPending = true;
  scheduleMicro(flushEntry);
};
const subView = (f) => { viewSubs.add(f); return () => viewSubs.delete(f); };
const subEntry = (f) => { entrySubs.add(f); return () => entrySubs.delete(f); };

// ── pip 预览矩形的几何半边（原 :479-497 逐字；去重与发桥在模型 pipRectUpdate）──────
let pipTeardown = null;
function pipSendRect() {
  const el = $('app-subs-pip');
  if (!el) return;
  const r = el.getBoundingClientRect();
  // Duo P0 B11：可见性跟 visualViewport / LayoutContext 几何，不跟 orientation。
  const vh = (window.visualViewport && window.visualViewport.height) || window.innerHeight;
  const on = !el.hidden && r.width > 0 && r.bottom > 0 && r.top < vh;
  listenModel.pipRectUpdate(on
    ? { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }
    : null);
}
listenModel.canvas.pipRectOn = () => {
  if (pipTeardown) return;                        // 重入安全（原 :485）：✕ 暂停后点「继续」别叠第二份监听
  let timer = 0;
  const later = () => { if (timer) return; timer = setTimeout(() => { timer = 0; pipSendRect(); }, 120); };
  const el = $('app-subs-pip');
  const ro = (typeof ResizeObserver !== 'undefined' && el) ? new ResizeObserver(later) : null;
  if (ro) ro.observe(el);
  window.addEventListener('scroll', later, true);
  window.addEventListener('resize', later);
  // Duo P0 B11 / T7：折合与动态工具栏时 resize 可能不够；补 visualViewport + LayoutContextChanged。
  // 仍禁 orientation / idiom（AC-D5）。
  const vv = window.visualViewport;
  if (vv) {
    vv.addEventListener('resize', later);
    vv.addEventListener('scroll', later);
  }
  window.addEventListener('LayoutContextChanged', later);
  pipTeardown = () => {
    if (ro) ro.disconnect();
    window.removeEventListener('scroll', later, true);
    window.removeEventListener('resize', later);
    if (vv) {
      vv.removeEventListener('resize', later);
      vv.removeEventListener('scroll', later);
    }
    window.removeEventListener('LayoutContextChanged', later);
    clearTimeout(timer);
  };
  pipSendRect();                                  // 首发一次（lastRect 已由模型先清）
};
listenModel.canvas.pipRectOff = () => {
  if (pipTeardown) { pipTeardown(); pipTeardown = null; }
};

// ── 首页入口卡（登录前后两个首页同构，sfx = '' | '2'）──────────────────────────
// 初始态（refreshEntry 未返回）：按钮 hidden、need 行 hidden —— 与原静态 JSX 相同；
// entryState 到位后由 entryVersion 驱动揭开。节点恒挂载（hidden 纪律）。
function ListenEntryButtons({ sfx = '' }) {
  useSyncExternalStore(subEntry, () => entryVersion);
  const t = PageText.useT();
  const ev = listenModel.entryView(sfx);
  const listen = ev.listen;
  const subs = ev.subs;
  return (
    <>
      <button id={`app-listen-entry${sfx}`} type="button" className="mode"
        hidden={listen ? listen.hidden : true} disabled={listen ? listen.disabled : false}
        onClick={listenModel.open}>
        {/* Duo-06：门控灰态角标「暂不可用」（batch4）；disabled 时可见，跟随卡 opacity 0.45 */}
        {listen && listen.disabled ? (
          <span className="hero-gate-badge" id={`app-listen-entry-badge${sfx}`}>{t('home_gate_badge', '暂不可用')}</span>
        ) : null}
        <span className="mode-icon mode-icon-terra"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0" /><path d="M12 18v3" /><path d="M9 21h6" /></svg></span>
        {/* EN sub 是设计稿钉死的**固定英文**（BEL-168 COPY-LOCK：Conversation · Live
            interpretation），不是界面语言的译文 —— 所以它故意不进 t()；它原来塞在
            CTA 里，和中文一起做成全宽双语胶囊（Mac 上像手机首页被拉宽）。 */}
        <span className="mode-text">
          <span className="mode-title">{t('listen_entry', '对话 · 实时听译')}</span>
          <span className="mode-sub" id={`app-listen-entry-sub${sfx}`}>Conversation · Live interpretation</span>
          <span className="mode-desc" id={`app-listen-entry-hint${sfx}`}>{listen ? listen.hint : ''}</span>
        </span>
        <svg className="mode-chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
        {/* CTA 只留中文主标（COPY-LOCK：按钮仅「开始听译」/「开始实时字幕」）；
            EN 已移到标题下 .mode-sub。卡本身仍是 button，所以这里只能是 span。 */}
        <span className="cta">
          <span className="cn">{t('home_cta_listen', '开始听译')}</span>
        </span>
      </button>
      {/* 实时字幕（learning-design §9.8）：原生不回 audio-caps（老壳）时整行不存在；门没过时灰掉 + 一句原因。 */}
      <button id={`app-subs-entry${sfx}`} type="button" className="mode"
        hidden={subs ? subs.hidden : true} disabled={subs ? subs.disabled : false}
        onClick={() => listenModel.open('subtitle')}>
        {subs && subs.disabled ? (
          <span className="hero-gate-badge" id={`app-subs-entry-badge${sfx}`}>{t('home_gate_badge', '暂不可用')}</span>
        ) : null}
        <span className="mode-icon mode-icon-terra"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M7 13h4" /><path d="M13 13h4" /><path d="M8 21h8" /></svg></span>
        <span className="mode-text">
          <span className="mode-title">{t('subtitle_entry', '实时字幕')}</span>
          <span className="mode-sub" id={`app-subs-entry-sub${sfx}`}>Live bilingual subtitles</span>
          <span className="mode-desc" id={`app-subs-entry-hint${sfx}`}>{subs ? subs.hint : ''}</span>
        </span>
        <svg className="mode-chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
        <span className="cta">
          <span className="cn">{t('home_cta_subs', '开始实时字幕')}</span>
        </span>
      </button>
    </>
  );
}

// 设备隐私句（modes-privacy{sfx}）：refreshEntry 写 hidden=!ok（原 :171-173）。mode-list 外面那行。
function ListenEntryPrivacy({ sfx = '' }) {
  useSyncExternalStore(subEntry, () => entryVersion);
  const ev = listenModel.entryView(sfx);
  const listen = ev.listen;
  return (
    <p className="note" id={`modes-privacy${sfx}`} hidden={listen ? !listen.ok : false}>
      {listen ? listen.privacy : ''}
    </p>
  );
}

// 两条灰态原因行：对话（need-live）+ 字幕（subs-need）。go 按钮恒藏 —— 原因都不是「去设置」
// 能解决的（系统版本 / 语言），不给一个点了也没用的按钮（原 :1372/:203）。
function ListenEntryNeeds({ sfx = '' }) {
  useSyncExternalStore(subEntry, () => entryVersion);
  const ev = listenModel.entryView(sfx);
  const listen = ev.listen;
  const subs = ev.subs;
  return (
    <>
      <p className="note" id={`app-listen-need-live${sfx}`} hidden={listen ? !listen.needShown : true}>
        <span id={`app-listen-need-live-why${sfx}`}>{listen ? listen.why : ''}</span>
        <button id={`app-listen-need-live-go${sfx}`} type="button" className="link" hidden></button>
      </p>
      <p className="note" id={`app-subs-need${sfx}`} hidden={subs ? !subs.needShown : true}>
        <span id={`app-subs-need-why${sfx}`}>{subs ? subs.needWhy : ''}</span>
        <button id={`app-subs-need-go${sfx}`} type="button" className="link" hidden></button>
      </p>
    </>
  );
}

// ── 历史列表行（原 renderHistory :1245-1341 的 JSX 版）─────────────────────────
// BEL-364 P2-1 (SYS-5)：React.memo(HistoryRows) + React.memo(HistoryRow)。
// listenModel.historyView() 每次渲染返回新快照；浅值比较让 meter(20Hz) / clock(1Hz) /
// now(partial) 高频刷新零开销跳过整棵历史树，单行译文到达时其余历史行也不重绘。
function historyRowEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.row === b.row
    && a.row.rid === b.row.rid
    && a.who === b.who
    && a.pinned === b.pinned
    && a.langLabel === b.langLabel
    && a.guessed === b.guessed
    && a.whoTitle === b.whoTitle
    && a.text === b.text
    && a.hasRaw === b.hasRaw
    && a.showRaw === b.showRaw
    && a.raw === b.raw
    && a.trErr === b.trErr
    && a.halted === b.halted
    && a.trFailed === b.trFailed
    && a.tr === b.tr
    && a.trTemp === b.trTemp
    && a.sameLang === b.sameLang
    && a.canSpeak === b.canSpeak
    && a.speaking === b.speaking
    && a.ttsFallback === b.ttsFallback
    && a.starred === b.starred
    && a.starable === b.starable;
}

function historyRowPropsEqual(prev, next) {
  const a = prev.hv;
  const b = next.hv;
  return a.sub === b.sub
    && a.whoMe === b.whoMe
    && a.whoThem === b.whoThem
    && a.rawLabel === b.rawLabel
    && a.trFailed === b.trFailed
    && a.pending === b.pending
    && a.reading === b.reading
    && a.readAloud === b.readAloud
    && a.showOther === b.showOther
    && a.swapToThem === b.swapToThem
    && a.swapToMe === b.swapToMe
    && a.starLabel === b.starLabel
    && historyRowEqual(prev.r, next.r);
}

const HistoryRow = memo(function HistoryRow({ r, hv }) {
  return (
    <div className={'listen-row' + (r.who === 'me' ? ' me' : '') + (r.sameLang ? ' same-lang' : '')}>
      {!hv.sub && (
        <span className={'listen-who' + (r.guessed ? ' guessed' : '')} title={r.guessed ? r.whoTitle : undefined}>
          {r.langLabel || (r.who === 'me' ? hv.whoMe : hv.whoThem)}
        </span>
      )}
      <div className="listen-body" role="button" onClick={hv.sub ? undefined : () => listenModel.openShow(r.row)}>
        <div className="listen-orig">{r.text}</div>
        {/* 本机路：修正后与识别原文不同时，行尾小字可点展开原文（不静默改字） */}
        {r.hasRaw && (
          <button type="button" className="listen-raw-toggle" aria-expanded={r.showRaw ? 'true' : 'false'}
            onClick={(e) => { e.stopPropagation(); listenModel.toggleShowRaw(r.row); }}>{hv.rawLabel}</button>
        )}
        {r.hasRaw && r.showRaw && <div className="listen-raw">{r.raw}</div>}
        {r.trErr ? (
          r.halted ? (
            <div className="listen-tr halt">{r.trFailed}</div>
          ) : (
            <button type="button" className="listen-tr-retry"
              onClick={(e) => { e.stopPropagation(); listenModel.retranslate(r.row, true); }}>{hv.trFailed}</button>
          )
        ) : (r.sameLang && !r.tr) ? null : (
          <div className={'listen-tr' + (r.tr ? (r.trTemp ? ' temp' : '') : ' pending')}>{r.tr || hv.pending}</div>
        )}
        {r.tr && !hv.sub && (
          // 两边的行都给「朗读」与「给对方看」（§9.8 字幕单向：都不给）
          <div className="listen-row-acts">
            {r.canSpeak && (
              <button type="button" className={'listen-act' + (r.speaking ? ' on' : '')}
                onClick={(e) => { e.stopPropagation(); listenModel.speakNow(r.row); }}>
                {r.speaking ? hv.reading : hv.readAloud}
              </button>
            )}
            <button type="button" className="listen-act"
              onClick={(e) => { e.stopPropagation(); listenModel.openShow(r.row); }}>{hv.showOther}</button>
            {r.ttsFallback ? <span className="listen-tts-fallback">{hv.ttsFallbackText(r.ttsFallback)}</span> : null}
          </div>
        )}
      </div>
      {!hv.sub && !r.pinned && (
        // ↔ 换语言。无障碍名说的是**结果**（换成哪门说的），不是符号本身。
        // 按住说的行 `pinned` ⇒ 不画：那句的语言是刚按下去那个人指定的，没有「判错」。
        <button type="button" className="listen-swap" aria-label={r.who === 'me' ? hv.swapToThem : hv.swapToMe}
          onClick={(e) => { e.stopPropagation(); listenModel.flipRow(r.row); }}>↔</button>
      )}
      {r.starable && (
        // 「这次不留记录」时星整个不出现：星的唯一语义是「绕过一切门确保进复习」
        <button type="button" className={'listen-star' + (r.starred ? ' on' : '')} aria-label={hv.starLabel}
          onClick={(e) => { e.stopPropagation(); listenModel.toggleStar(r.row); }}>{r.starred ? '★' : '☆'}</button>
      )}
    </div>
  );
}, historyRowPropsEqual);

function historyViewEqual(prev, next) {
  const a = prev.hv;
  const b = next.hv;
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.sub !== b.sub
    || a.listeningText !== b.listeningText
    || a.emptyText !== b.emptyText
    || a.whoMe !== b.whoMe
    || a.whoThem !== b.whoThem
    || a.rawLabel !== b.rawLabel
    || a.trFailed !== b.trFailed
    || a.pending !== b.pending
    || a.reading !== b.reading
    || a.readAloud !== b.readAloud
    || a.showOther !== b.showOther
    || a.swapToThem !== b.swapToThem
    || a.swapToMe !== b.swapToMe
    || a.starLabel !== b.starLabel) return false;
  const ar = a.rows || [];
  const br = b.rows || [];
  if (ar.length !== br.length) return false;
  for (let i = 0; i < ar.length; i++) {
    if (!historyRowEqual(ar[i], br[i])) return false;
  }
  return true;
}

const HistoryRows = memo(function HistoryRows({ hv }) {
  return (
    <>
      {!hv.rows.length && hv.listeningText && <div className="listen-empty listen-listening" id="app-listen-listening">{hv.listeningText}</div>}
      {!hv.rows.length && <div className="listen-empty">{hv.emptyText}</div>}
      {hv.rows.map((r) => <HistoryRow key={r.row.rid} r={r} hv={hv} />)}
    </>
  );
}, historyViewEqual);

// 话筒图标（改稿 E）：单色内联 SVG，跟随文字色（currentColor）—— 不用 emoji，
// 免得每个平台长得不一样、也不吃主题色。
function MicIcon() {
  return (
    <svg className="listen-ptt-mic" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M12 3.5a2.8 2.8 0 0 1 2.8 2.8v5.4a2.8 2.8 0 0 1-5.6 0V6.3A2.8 2.8 0 0 1 12 3.5z" fill="currentColor" />
      <path d="M6 11.2a6 6 0 0 0 12 0" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
      <path d="M12 17.2v3.3" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  );
}

// 喇叭图标（改稿 E）：与话筒同一套做法 —— 单色内联 SVG，跟随文字色。
// 原来那个 🔊 emoji 在 WKWebView 里被渲染成一坨深色（用户 2026-10-09 截图），换掉。
function SpeakerIcon() {
  return (
    <svg className="listen-tg-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M4 9.5h3.2L12 5.6v12.8L7.2 14.5H4z" fill="currentColor" />
      <path d="M15.5 9a4 4 0 0 1 0 6M18 6.6a7.5 7.5 0 0 1 0 10.8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}


// 字幕舞台文案：译文大字在上、原文小字在下（交互 §4 / batch3）。优先半句，其次最近定稿。
// hv.rows 展示序新→旧（P0-B）：rows[0] = 最新定稿；主字幕「当前句」非列表翻序目标。
function subtitleStageLines(nv, hv) {
  if (nv.partialTr || nv.partial) {
    return { tr: nv.partialTr || '', orig: nv.partial || '' };
  }
  const rows = (hv && hv.rows) || [];
  if (rows.length) {
    const r = rows[0];
    return { tr: r.tr || '', orig: r.text || '' };
  }
  return { tr: '', orig: '' };
}

// ── 主视图（#app-listen section 整体）─────────────────────────────────────────
export function ListenView() {
  useSyncExternalStore(subView, () => viewVersion);
  const t = PageText.useT();

  const mv = listenModel.modeView();
  const pill = listenModel.pillView();
  const nv = listenModel.nowView();
  const qv = listenModel.quotaView();
  const ev = listenModel.ephemeralView();
  const tv = listenModel.toggleView();
  const fv = listenModel.formView();
  const hv = listenModel.historyView();
  const shv = listenModel.showView();
  const note = listenModel.noteView();
  const pv = listenModel.pttView();
  const meter = listenModel.meterView();
  const fail = listenModel.failView();
  const quotaSheetRef = useRef(null);
  const quotaSheetShown = !!(qv.shown && qv.sheetShown);
  useEffect(() => {
    if (!quotaSheetShown || !quotaSheetRef.current) return undefined;
    const el = quotaSheetRef.current;
    const release = acquireModalInert(el, {
      trapTab: true,
      onEscape: () => listenModel.quotaCloseSheet(),
    });
    const cancel = document.getElementById('app-listen-quota-cancel');
    if (cancel) { try { cancel.focus(); } catch (_) {} }
    return release;
  }, [quotaSheetShown]);
  // BEL-273 方案 B：行内权限提示（不是卡）。字幕页画在「开始」上方；对话页画在双键上方。
  const iv = listenModel.permInlineView();
  const stage = mv.sub ? subtitleStageLines(nv, hv) : null;
  // 字幕进行中/已暂停：有会话且未 ended ⇒ 露出「暂停/继续 + 停止」双钮（batch3 Duo-05）
  const subSessionOn = !!(mv.sub && !tv.ended && tv.endHidden === false);

  // P0-B：列表新→旧、贴顶跟滚；用户上滚不打断跟滚（产品闸：始终 scrollTop=0）。
  // 旧语义是贴底（atBottom → scrollHeight）；现货翻序后改贴顶，不再保留「离顶即停跟」闸。
  // BEL-362 P0-3：空列表（open() 首帧）不写 scrollTop，避免 #app-listen 刚解除 hidden 就触发同步全树强制回流。
  const rowCount = hv.rows.length;
  useLayoutEffect(() => {
    if (!rowCount) return;
    const el = $('app-listen-history');
    if (el) el.scrollTop = 0;
  });

  // 复制闪字（原 wire :1470-1481 的 dataset.flash 时序）：copyAll 落定才置文案，1500ms 清。
  // 闪字期间渲染不覆盖它 —— 按钮文案由 flash 优先（原 renderHistory :1339 的 dataset 判据）。
  const [flash, setFlash] = useState(null);
  const flashTimer = useRef(0);
  const onCopy = () => {
    listenModel.copyAll().then((ok) => {
      setFlash(ok ? t('listen_copied', '已复制') : t('listen_copy_failed', '复制失败'));
      clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => setFlash(null), 1500);
    });
  };

  const listenClass = (mv.sub ? 'mode-subtitle' : 'mode-listen')
    + (mv.captionDesk ? ' caption-desk' : '')
    + (mv.deskWide ? ' desk-wide' : '')
    + (mv.deskNarrow ? ' desk-narrow' : '');
  return (
    <section id="app-listen" className={listenClass} hidden>
      <div className="listen-head">
        <button id="app-listen-back" className="link" type="button" onClick={listenModel.leave}>{t('app_listen_back', '‹ 返回')}</button>
        <h2 id="app-listen-title">{mv.title}</h2>
        <span id="app-listen-pill" className={'listen-pill' + (pill && pill.live ? ' live' : '') + (pill && pill.quota ? ' quota' : '')} hidden={!(pill && pill.text)}>{pill ? pill.text : ''}</span>
      </div>
      {mv.captionDesk && mv.deskWide ? (
        <p className="subs-desk-cta note" id="app-subs-desk-cta">{mv.deskCtaText}</p>
      ) : null}
      {mv.captionDesk ? (
        <p className="subs-desk-lang note" id="app-subs-desk-lang">{mv.deskLangLine}</p>
      ) : null}
      {/* 顶部那行语言行已删（改稿 E）：语言对只由控制区那个胶囊表达，不再说两遍。 */}
      <p className="note listen-mac-note" id="app-listen-mac-note" hidden={!mv.macNoteShown}>
        {t('listen_mac_use', '线上会议、视频通话也能用：让对方的声音从扬声器放出来即可。')}
      </p>
      <div className={'drive-card listen-now' + (nv.flash ? ' flash' : '') + (mv.sub ? ' subs-stage-host' : '')} id="app-listen-now" hidden={tv.ended}>
        {/* 对话：上卡半句；字幕：深色舞台（译文上原文下）。partial 节点恒挂，hidden 纪律。 */}
        <div className="listen-now-head" hidden={mv.sub}>
          <span id="app-listen-now-label">{listenModel.nowLabel()}</span>
          <span id="app-listen-live" className="listen-live" hidden={!(pill && pill.live)}>{t('listen_live_badge', '● 实时')}</span>
        </div>
        <p id="app-listen-prep" className="note" hidden={!nv.prepShown || mv.sub}>{nv.prepText}</p>
        <progress id="app-listen-prep-bar" hidden={!nv.prepBar || mv.sub} value={nv.prepPct || 0} max="100" />
        <button id="app-listen-prep-retry" type="button" className="listen-prep-retry" hidden={!nv.prepRetry || mv.sub} disabled={!!nv.prepRetryDisabled} onClick={listenModel.retryPacks}>{nv.prepRetry}</button>
        <button id="app-listen-prep-reset" type="button" className="link listen-prep-reset" hidden={!nv.prepRetryReset || mv.sub} disabled={!!nv.prepRetryResetDisabled} onClick={listenModel.resetPackRetryAndRetry}>{nv.prepRetryReset}</button>
        <p id="app-listen-ready-sub" className="note" hidden={!nv.readySub || mv.sub}>{nv.readySub}</p>
        <p id="app-listen-partial" className="listen-partial" hidden={mv.sub || mv.partialsHidden}>{nv.partial}</p>
        <p id="app-listen-partial-tr" className="listen-partial-tr" hidden={mv.sub || mv.partialsHidden}>{nv.partialTr}</p>
        <p className="listen-meter" id="app-listen-meter" hidden={!meter.shown}>
          <span className="listen-meter-label" id="app-listen-meter-label">{meter.label}</span>
          <span className="listen-meter-value" id="app-listen-meter-value">{meter.text}</span>
        </p>
        <div className="listen-fail" id="app-listen-fail" hidden={!fail.shown}>
          <p className="listen-fail-title" id="app-listen-fail-title">{fail.title}</p>
          <p className="note" id="app-listen-fail-next">{fail.next}</p>
          <p className="listen-meter" id="app-listen-fail-meter" hidden={!fail.meter}>
            <span className="listen-meter-label">{fail.meterLabel}</span>
            <span className="listen-meter-value">{fail.meter}</span>
          </p>
          <p className="note" id="app-listen-fail-foot" hidden={!fail.footnote}>{fail.footnote}</p>
          <div className="listen-fail-acts">
            <button type="button" id="app-listen-fail-primary" hidden={!(fail.primary && fail.primary.label)}
              disabled={!!fail.primaryDisabled}
              onClick={() => listenModel.failAct('primary')}>{fail.primary ? fail.primary.label : ''}</button>
            <button type="button" className="secondary" id="app-listen-fail-secondary"
              hidden={!(fail.secondary && fail.secondary.label)}
              onClick={() => listenModel.failAct('secondary')}>{fail.secondary ? fail.secondary.label : ''}</button>
          </div>
        </div>
        {/* 字幕舞台 = #app-subs-pip：固定深色；原生 PiP 仍可叠同一矩形。空态用 note，有字藏 note。 */}
        <div
          id="app-subs-pip"
          className={(mv.sub ? 'subs-stage' : '') + (mv.pipGeom || mv.pipShown || !mv.sub ? ' listen-subs-pip' : '')}
          hidden={mv.sub ? false : !mv.pipShown}
        >
          {mv.sub ? (
            <>
              <p className="subs-tr" hidden={!stage.tr}>{stage.tr}</p>
              <p className="subs-orig" hidden={!stage.orig}>{stage.orig}</p>
              <p id="app-subs-pip-note" className="listen-subs-pip-note subs-stage-empty" hidden={!!(stage.tr || stage.orig)}>
                {listenModel.pipNoteText() || t('subtitle_stage_empty', '开始后，字幕会出现在这里')}
              </p>
            </>
          ) : (
            <p id="app-subs-pip-note" className="listen-subs-pip-note">{listenModel.pipNoteText()}</p>
          )}
        </div>
        <button id="app-subs-float" type="button" className="link" hidden={!listenModel.pipFloatShown()} onClick={listenModel.floatBtn}>{mv.pipFloatLabel}</button>
      </div>
      {/* 名额已满（第 5 轮 A7 / 改稿 H 第 5 张）：独立一类，跟下载失败、网络问题分开。
          出路永远是「让出一门并补回」；已就绪的一侧照常能说（A9）。 */}
      {qv.shown && (
        <div className="drive-card listen-quota" id="app-listen-quota">
          <p className="listen-quota-title" id="app-listen-quota-title">{qv.title}</p>
          <p className="note" id="app-listen-quota-sub">{qv.sub}</p>
          <button id="app-listen-quota-btn" type="button" onClick={listenModel.quotaOpenSheet} disabled={qv.restoring}>
            {qv.restoring ? t('firstrun_quota_working', '正在补回…') : qv.btn}
          </button>
          <p className="note" id="app-listen-quota-hint">{qv.hint}</p>
        </div>
      )}
      <div id="app-listen-history-wrap" className="drive-card listen-history-wrap">
        <div className="listen-now-head">
          <span id="app-listen-history-title">{hv.title}</span>
          <span className="listen-head-acts">
            <button id="app-listen-copy" type="button" className="link" hidden={!hv.copyShown} onClick={onCopy}>
              {flash != null ? flash : listenModel.copyText()}
            </button>
          </span>
        </div>
        <div id="app-listen-history" className="listen-history"><HistoryRows hv={hv} /></div>
      </div>
      {/* 排队时说清还剩几句 —— 不说就成了「怎么读的不是刚才那句」 */}
      <p className="note" id="app-listen-queue" hidden={!hv.queueShown}>{hv.queueText}</p>
      <p className={(note.err ? 'note err' : 'note') + (note.go ? ' go' : '')} id="app-listen-note"
        role={note.go ? 'link' : undefined} tabIndex={note.go ? 0 : undefined}
        onClick={note.go ? listenModel.noteTap : undefined}
        onKeyDown={note.go ? (e) => { if (e.key === 'Enter' || e.key === ' ') listenModel.noteTap(); } : undefined}>{note.text}</p>
      {/* 「正在听·暂停」大按钮**只留给实时字幕**（改稿 D，2026-10-09）：对话页的启停就是底部
          那两个「点一下」键（＝开麦 / 关麦）。 */}
      <div id="app-listen-actions" className={mv.sub && subSessionOn && !iv.shown ? 'subs-actions-row' : undefined} hidden={tv.ended || !mv.sub}>
        {/* BEL-273 方案 B：行内权限提示，画在「开始」上方（不是独立卡）。
            hint = 第一次点开始；denied = 一行 fail + 文本链「去设置」；
            waiting 由「开始」按钮自己的文案承载，这里不重复画。 */}
        <div id="app-listen-perm-inline" className="listen-perm-inline" hidden={!iv.shown || iv.kind === 'waiting'}>
          {iv.kind === 'denied' ? (
            <>
              <p className="listen-perm-fail" id="app-listen-perm-denied">{iv.hint}</p>
              <button type="button" className="link listen-perm-link" id="app-listen-perm-settings"
                onClick={listenModel.permOpenSettings}>{iv.link}</button>
            </>
          ) : (
            <p className="note" id="app-listen-perm-hint">{iv.hint}</p>
          )}
        </div>
        <button id="app-listen-toggle" type="button" disabled={tv.disabled} onClick={listenModel.toggle}>{tv.text}</button>
      </div>
      {/* 控制区（改稿 E）：**语言对做成一个胶囊**（两个 select 包在同一个圆角壳里，中间 ⇄
          既分隔也一眼看出「一对」），右侧两个图标开关靠右；窄屏自然折行。
          BEL-219：字幕的「视频语言」在胶囊**外**（角色标签，不是胶囊成员）；「译成」在胶囊内
          但**独立成 span**，不单独占一个 .listen-pair-seg —— 否则宽窗每个 seg 都按 CJK
          min-content 收缩，标签逐字竖折。听译的 langPairLabels 是 ['','']，两个 span 都不渲染，
          保持 [中文 ▾] ⇄ [English ▾]。 */}
      <div className="listen-ctl-row" id="app-listen-ctl">
        <div className="listen-lang-row">
          {mv.langPairLabels[0]
            ? <span className="listen-lang-label" id="app-listen-video-lang-label">{mv.langPairLabels[0]}</span>
            : null}
          <div className="listen-pair" id="app-listen-lang-wrap">
            <label className="listen-pair-seg">
              <select id="app-listen-my" value={mv.langValueA} onChange={(e) => listenModel.langChange('my', e.target.value)}>
                {mv.langOptionsA.map((o) => <option key={o.code} value={o.code} disabled={o.disabled}>{o.label}</option>)}
              </select>
            </label>
            <span className="listen-pair-arrow" aria-hidden="true">{mv.langDirArrow}</span>
            {mv.langPairLabels[1]
              ? <span className="listen-lang-label" id="app-listen-target-label">{mv.langPairLabels[1]}</span>
              : null}
            <label className="listen-pair-seg">
              <select id="app-listen-other" value={mv.langValueB} onChange={(e) => listenModel.langChange('other', e.target.value)}>
                {mv.langOptionsB.map((o) => <option key={o.code} value={o.code} disabled={o.disabled}>{o.label}</option>)}
              </select>
            </label>
          </div>
        </div>
        <div className="listen-toggles" id="app-listen-toggles">
          <label className="listen-tg" id="app-listen-autospeak-row" hidden={mv.autospeakRowHidden}>
            <input id="app-listen-autospeak" type="checkbox" checked={fv.autoSpeak} onChange={(e) => listenModel.setAutoSpeak(e.target.checked)} />
            <SpeakerIcon />
            <span id="app-listen-autospeak-label">{t('listen_autospeak_label', '自动朗读译文')}</span>
          </label>
          {/* 「这次不留记录」（裁定 6）：一场为单位，开始前决定、中途不可改，**不记进存储**。 */}
          <label className={'listen-tg' + (ev.live ? ' off' : '')} id="app-listen-ephemeral-row">
            <input id="app-listen-ephemeral" type="checkbox" checked={fv.ephemeral} disabled={ev.live} onChange={(e) => listenModel.setEphemeral(e.target.checked)} />
            <span className="listen-tg-ico" aria-hidden="true">○</span>
            <span id="app-listen-ephemeral-label">{t('listen_ephemeral_label', '这次不留记录')}</span>
          </label>
          {/* 实时字幕（§9.8）：「字幕进复习」开关（与设置页同一份设置）+ 一句按平台的提示。 */}
          <div id="app-subs-prep" hidden={mv.prepHidden}>
            <label className="listen-tg">
              <input id="app-subs-capture" type="checkbox" checked={fv.subsCapture} onChange={(e) => listenModel.setSubsCapture(e.target.checked)} />
              <span id="app-subs-capture-label">{t('subtitle_capture_label', '字幕进复习（来源「实时字幕」）')}</span>
            </label>
            <p className="note" id="app-subs-tip">{mv.subsTipText}</p>
          </div>
        </div>
      </div>
      {/* 「换引擎」（2026-10-04 用户裁定）：语言列表**始终列全**，被引擎挡住的那些灰显并带一句
          「当前引擎不支持」—— 出路**就地**给，不是一句「去设置里选」。只在真有被挡住的语言时出现。 */}
      <div className="listen-engine-hint" id="app-listen-engine-hint" hidden={!listenModel.anyLangUnsupported()}>
        <button type="button" id="app-listen-change-engine" className="linkish"
          onClick={() => listenModel.changeEngine()}>{t('listen_lang_change_engine', '换引擎')}</button>
      </div>
      {/* 灰掉时屏上一定有原因（表 1 的家规）：会话进行中且没勾上，说清为什么改不了。 */}
      <p className="note" id="app-listen-ephemeral-why" hidden={!ev.whyShown}>{ev.whyText}</p>

      {/* 两个录音键（改稿 D，2026-10-09）：**只有「点一下」**。左＝你这门「说中文」，右＝对方那门。
          点一下开始收音（起会话 / 开麦 / 挂灵动岛），再点同键停止；点另一个键 = 先定稿这边、
          换到那一侧。两键的小字都跟界面语言：未收音「点一下开始」，收音中「● 正在录 · 点一下结束」。 */}
      <div className="listen-ptt-wrap" id="app-listen-ptt" hidden={!pv.shown}>
        {/* 同一套行内权限提示，画在双键上方 —— 不新增第三颗填充按钮。
            waiting 文案走这里，双键只置灰、不改字。 */}
        <div id="app-listen-ptt-perm-inline" className="listen-perm-inline" hidden={!iv.shown}>
          {iv.kind === 'denied' ? (
            <>
              <p className="listen-perm-fail" id="app-listen-ptt-perm-denied">{iv.hint}</p>
              <button type="button" className="link listen-perm-link" id="app-listen-ptt-perm-settings"
                onClick={listenModel.permOpenSettings}>{iv.link}</button>
            </>
          ) : (
            <p className="note" id="app-listen-ptt-perm-hint">{iv.hint}</p>
          )}
        </div>
        <div className="listen-ptt" id="app-listen-ptt-bar">
          <button id="app-listen-ptt-mine" type="button" className={'listen-ptt-btn' + (pv.activeSide === pv.mineSide ? ' on' : '')}
            disabled={pv.mineDisabled != null ? pv.mineDisabled : pv.disabled} aria-pressed={pv.activeSide === pv.mineSide ? 'true' : 'false'}
            onContextMenu={(e) => e.preventDefault()}
            onClick={() => listenModel.pttToggle(pv.mineSide)}>
            <span className="listen-ptt-name" id="app-listen-ptt-mine-name"><MicIcon />{pv.mineLabel}</span>
            {pv.mineHint ? <span className="listen-ptt-hint" id="app-listen-ptt-mine-hint">{pv.mineHint}</span> : null}
          </button>
          <span className="listen-ptt-sep" aria-hidden="true" />
          <button id="app-listen-ptt-other" type="button" className={'listen-ptt-btn' + (pv.activeSide === pv.otherSide ? ' on' : '')}
            disabled={pv.otherDisabled != null ? pv.otherDisabled : pv.disabled} aria-pressed={pv.activeSide === pv.otherSide ? 'true' : 'false'}
            onContextMenu={(e) => e.preventDefault()}
            onClick={() => listenModel.pttToggle(pv.otherSide)}>
            <span className="listen-ptt-name" id="app-listen-ptt-other-name"><MicIcon />{pv.otherLabel}</span>
            {pv.otherHint ? <span className="listen-ptt-hint" id="app-listen-ptt-other-hint">{pv.otherHint}</span> : null}
          </button>
        </div>
        <p className="note" id="app-listen-ptt-why" hidden={!pv.whyText}>{pv.whyText}</p>
      </div>

      {/* 放大展示卡（给对方看）：点任一历史行打开，底下照常在听；点任意处关闭 —— 不是按钮才关。 */}
      <div id="app-listen-flip" className="listen-flip" hidden={!shv.shown}
        onClick={(e) => { if (e.target && e.target.closest && e.target.closest('button')) return; listenModel.closeShow(); }}>
        <p className="listen-flip-hint" id="app-listen-flip-hint">{t('listen_flip_hint', '给对方看 · 点任意处返回')}</p>
        <p className="listen-flip-text" id="app-listen-flip-text">{shv.shown ? shv.big : ''}</p>
        <p className="listen-flip-sub" id="app-listen-flip-sub">{shv.shown ? shv.sub : ''}</p>
        <p className="listen-flip-speaking" id="app-listen-flip-speaking" hidden={!(shv.shown && shv.speakingShown)}>{t('listen_flip_speaking', '朗读中')}</p>
        <div className="drive-grid">
          <button id="app-listen-flip-again" type="button" className="secondary" hidden={!(shv.shown && shv.againShown)} onClick={listenModel.speakShownRow}>{t('listen_read_aloud', '朗读')}</button>
          <button id="app-listen-flip-back" type="button" onClick={listenModel.closeShow}>{t('listen_close', '关闭')}</button>
        </div>
      </div>

      {/* 让出一门并补回 · 底部确认框（改稿 H 第 5b 张）：默认选「最久没用」，当前语言对不可选。 */}
      {qv.shown && qv.sheetShown && (
        <div className="quota-sheet-back" id="app-listen-quota-sheet" ref={quotaSheetRef}
          onClick={(e) => { if (e.target === e.currentTarget) listenModel.quotaCloseSheet(); }}>
          <div className="quota-sheet" role="dialog" aria-labelledby="app-listen-quota-sheet-title">
            <h3 id="app-listen-quota-sheet-title">{qv.sheetTitle}</h3>
            <p className="note" id="app-listen-quota-sheet-lede">{qv.sheetLede}</p>
            <p className="quota-sheet-pick">{t('firstrun_quota_sheet_pick', '选一门让出（默认：最久没用）')}</p>
            <div id="app-listen-quota-sheet-list">
              {qv.rows.map((r) => (
                <label key={r.code} className={'quota-pick' + (r.disabled ? ' disabled' : '')}>
                  <input type="radio" name="listen-quota-yield" checked={r.selected} disabled={r.disabled}
                    onChange={() => listenModel.quotaPick(r.code)} />
                  <span className="quota-pick-name">{r.name}</span>
                  <span className="quota-pick-when">{r.disabled ? t('firstrun_quota_in_use', '当前语言对 · 不能让出') : r.when}</span>
                </label>
              ))}
            </div>
            <div className="quota-sheet-acts">
              <button type="button" className="secondary" id="app-listen-quota-cancel" onClick={listenModel.quotaCloseSheet}>{qv.cancel}</button>
              <button type="button" id="app-listen-quota-go" onClick={listenModel.quotaYieldAndRestore} disabled={qv.restoring || !qv.pickName}>{qv.go}</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

export { ListenEntryButtons, ListenEntryPrivacy, ListenEntryNeeds };
