// src/shared/settings/SettingsShell.jsx — 双端唯一响应式设置外壳（BEL-357 / §10.10）。
//
// 依据已签署的 BEL-unified-settings-v2.pen（r2）：
//   · 唯一断点 720px：
//       <720px（iPhone / iPad 分屏 / Mac 缩窗 / Safari iOS 扩展）：
//         主屏（1 张共享额度卡 + BEL-231 五组卡片）→ 点击行下钻子页（无箭头「返回」+ 大标题）。
//       ≥720px（iPad 全屏触控 / Mac 指针 / 浏览器扩展桌面宽窗）：
//         左 220px 五顶侧栏（语言 / 朗读与复习 / 功能 / 账号与数据 / 关于，不展开二级树）
//         + 右侧单 pane（所有 .sec 始终挂载，仅以派生 hidden 切换，守 §10.4）。
//   · 平台物理能力差异以声明式 caps 注入，绝不按平台分叉第二套外壳。
//   · 零裸 hex：全部颜色走 Organic 共享 CSS token。

import { useEffect, useRef, useState } from 'react';
import { attachKeyboardClearance } from './keyboard-clearance.js';

export const WIDE_QUERY = '(min-width: 720px)';

// BEL-231 五顶顺序（与认关稿和既有 test/app-settings-720.test.js 逐项对齐）。
export const SETTINGS_PANES = [
  { sec: 'sec-language', icon: 'lang' },
  { sec: 'sec-langpacks', icon: 'sliders' },
  { sec: 'sec-features', icon: 'key' },
  { sec: 'sec-account', icon: 'user' },
  { sec: 'sec-about', icon: 'info' },
];

export const GROUP_PAGES = new Set([
  'sec-language', 'sec-features', 'sec-account', 'sec-about',
]);

export function paneLabel(sec, t) {
  if (sec === 'sec-language') return t('settings_group_language', '语言');
  if (sec === 'sec-langpacks') return t('settings_group_speech', '朗读与复习');
  if (sec === 'sec-features') return t('opt_sec_features', '功能');
  if (sec === 'sec-account') return t('opt_sec_account', '账号与数据');
  return t('options_about_section', '关于');
}

const NAV_ICON_PATH = {
  key: 'M21 2l-2 2m-7.6 7.6a5.5 5.5 0 1 1-7.8 7.8 5.5 5.5 0 0 1 7.8-7.8ZM15.5 7.5 19 4m-6.5 6.5 3 3',
  sliders: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
  lang: 'M5 8l6 6M4 14l6-6 2-3M2 5h12M7 2h1m14 20-5-10-5 10M14 18h6',
  user: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z',
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM12 16v-4M12 8h.01',
};

export function NavIcon({ kind }) {
  return (
    <svg className="settings-nav-ico" width="16" height="16" viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"
      strokeLinejoin="round" aria-hidden="true">
      <path d={NAV_ICON_PATH[kind] || NAV_ICON_PATH.info} />
    </svg>
  );
}

export function SettingsRow({ id, label, value, tone, onClick, chevron = true, hidden }) {
  const valCls = tone ? `settings-row-value settings-row-badge settings-row-badge--${tone}` : 'settings-row-value';
  return (
    <button id={id} type="button" className="settings-row" onClick={onClick} hidden={hidden}>
      <span className="settings-row-label">{label}</span>
      {value != null && value !== '' ? <span className={valCls}>{value}</span> : null}
      {chevron ? <span className="settings-row-chevron" aria-hidden="true">›</span> : null}
    </button>
  );
}

export function SettingsGroup({ title, children, id, hidden }) {
  return (
    <section className="settings-group" id={id} hidden={hidden}>
      {title ? <h3 className="settings-group-title">{title}</h3> : null}
      <div className="settings-group-card">{children}</div>
    </section>
  );
}

export function isWideNow() {
  try { return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(WIDE_QUERY).matches; }
  catch (_) { return false; }
}

// 响应式断点 hook：仅在 720px 唯一断点切换宽/窄；回调供宿主把组页送回主屏或从主屏落入第一组。
export function useWideBreakpoint(onMatchChange) {
  const [wide, setWide] = useState(isWideNow);
  useEffect(() => {
    let mq = null;
    try {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
      mq = window.matchMedia(WIDE_QUERY);
    } catch (_) { return undefined; }
    if (!mq) return undefined;
    const onChange = (e) => {
      setWide(e.matches);
      if (typeof onMatchChange === 'function') onMatchChange(e.matches);
    };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
    return () => {
      if (mq.removeEventListener) mq.removeEventListener('change', onChange);
      else if (mq.removeListener) mq.removeListener(onChange);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return wide;
}

export function SettingsToast({ id = 'settings-toast', message }) {
  return (
    <div id={id} className={message ? 'settings-toast show' : 'settings-toast'}
      role="status" aria-live="polite">
      {message || ''}
    </div>
  );
}

export default function SettingsShell({
  caps,
  page,
  wide,
  railForPage,
  onSelectPane,
  onBackHome,
  wideBackLabel,
  onWideBack,
  title,
  subpageTitle,
  t,
  pageBackEl,
  railBrandEl,
  railFooterEl,
  homeContent,
  children,
}) {
  const activeRail = typeof railForPage === 'function' ? railForPage(page) : page;
  const railRef = useRef(null);
  useEffect(() => {
    const root = railRef.current && railRef.current.parentElement;
    if (!root || typeof window === 'undefined') return undefined;
    return attachKeyboardClearance(root, window);
  }, []);
  return (
    <>
      {pageBackEl || null}
      <div id="settings-rail" ref={railRef} data-host={(caps && caps.host) || ''}>
        {railBrandEl || null}
        <nav id="settings-nav" aria-label={t('app_set_title', '设置')}>
          {SETTINGS_PANES.map((p) => (
            <button key={p.sec} type="button" className="settings-nav-item"
              data-sec={p.sec}
              aria-current={wide && activeRail === p.sec ? 'page' : undefined}
              onClick={() => onSelectPane(p.sec)}>
              <NavIcon kind={p.icon} />
              <span>{paneLabel(p.sec, t)}</span>
            </button>
          ))}
        </nav>
        {railFooterEl || null}
      </div>
      <h2 id="settings-title" hidden={!wide && page !== 'home'}>{title || t('app_set_title', '设置')}</h2>

      <div id="settings-subpage-head" hidden={wide || page === 'home'}>
        <button type="button" className="link" id="settings-subpage-back" onClick={onBackHome}><span className="back-chev" aria-hidden="true">‹</span>{t('settings_back', '返回')}</button>
        <h1 id="settings-subpage-title">{subpageTitle}</h1>
      </div>

      <div id="settings-wide-crumb" hidden={!wide || !wideBackLabel}>
        <button id="settings-wide-crumb-back" type="button"
          onClick={onWideBack}>{'‹ ' + (wideBackLabel || '')}</button>
        {subpageTitle ? (
          <>
            <span className="settings-wide-crumb-sep" aria-hidden="true">/</span>
            <span className="settings-wide-crumb-cur">{subpageTitle}</span>
          </>
        ) : null}
      </div>

      <div id="settings-home" hidden={page !== 'home'}>
        {homeContent}
      </div>

      {children}
    </>
  );
}
