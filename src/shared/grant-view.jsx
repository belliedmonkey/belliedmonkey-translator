// shared/grant-view.jsx — 免费额度卡的**唯一**渲染实现（BEL-357 / Wave 0B 选项 1）。
//
// 提供两套同源出口：
//   1. <GrantCard /> React 组件：App 设置页与扩展选项页同源渲染，废除 App 侧重复的
//      renderQuotaCard()；完整落实 Wave 0B BEL-355 选项 1 裁定：
//        · 正常态：$spent 已用 / $limit + 剩余 · 每账号一次性额度；
//        · stale 态：上次已知余额 · 未刷新 + 「刷新余额」（data-quota-link="refresh"）；
//        · 用尽态：诚实提示 + 「用自己的 key」「加入社群」双出口；
//        · 中国版：官方免费额度卡（officialCard，真 <a href> 外部链接）。
//   2. render(box, opts) 命令式孤岛出口：供引导页 onboard.jsx 复用，同步落实选项 1
//      口径与 stale 刷新余额入口。
//
// 零裸 hex：全部颜色通过 Organic 共享 CSS 变量。

import { cardFor, officialCard, leftUsd, fresh } from './grant.js';
import Registry from '../lib/registry.js';

export function GrantCard({
  t: tProp,
  status,
  card: givenCard,
  balance,
  busy = false,
  flavor,
  keyUrl,
  hostedOnly: hostedOnlyProp,
  withDetailLink = false,
  onDetail,
  onAction,
  onRefresh,
  showTopup = false,
  onTopup,
  id = 'settings-quota',
  cardId = 'grant-card',
  boxId,
  className,
  hidden,
}) {
  const t = tProp || ((k, fb) => fb);
  const reg = typeof Registry !== 'undefined' && Registry ? Registry : null;
  const hostedOnly = hostedOnlyProp !== undefined ? !!hostedOnlyProp : !!(reg && reg.hostedOnly && reg.hostedOnly());
  const isAppHost = !!(reg && reg.host && reg.host() === 'app');
  const card = givenCard !== undefined
    ? givenCard
    : (cardFor(status, { t, balance, hostedOnly }) || officialCard({ t, flavor, keyUrl }));
  const bal = balance || null;
  const rawLeft = leftUsd(bal);
  const left = rawLeft != null
    ? rawLeft
    : (card && card.progress && card.progress.left != null ? Number(card.progress.left) : null);
  const limit = Number((bal && bal.limitUsd) || (card && card.progress && card.progress.limit) || 0);
  const spent = Number((bal && bal.spentUsd != null ? bal.spentUsd : null) ?? (card && card.progress && card.progress.spent) ?? 0);
  const pct = limit > 0
    ? Math.max(0, Math.min(100, (spent / limit) * 100))
    : 0;
  const stale = !!(bal && (bal.stale === true || !fresh(bal)));
  const isExhausted = left === 0 || status === 'exhausted';
  const showProgress = !!(card && card.progress && left != null);
  const showLinks = !!(card && (!withDetailLink || isExhausted || !showProgress));

  // 进度卡（active / low / exhausted）在展开面或用尽态给出 byo + community 双出口；
  // BEL-519 国际版 App Store 托管模式（hostedOnly）彻底过滤 byo 出口。
  let links = [];
  if (showLinks) {
    if (showProgress) {
      links = hostedOnly
        ? [{ id: 'community', text: t('settings_quota_community', '加入社群') }]
        : [
            { id: 'byo', text: t('grant_byo', '用自己的 key') },
            { id: 'community', text: t('settings_quota_community', '加入社群') },
          ];
    } else if (Array.isArray(card.links)) {
      links = card.links
        .filter((l) => !(hostedOnly && l && l.id === 'byo'))
        .map((l) => (l.id === 'community'
          ? Object.assign({}, l, { text: t('settings_quota_community', '加入社群') })
          : l));
    }
  }

  const inner = card ? (
    <>
      {showProgress ? (
        <>
          <div className="settings-quota-amount">
            <span className="settings-quota-left">{'$' + Number(spent).toFixed(2)}</span>
            <span className="settings-quota-total">
              {t('settings_quota_used_of', '已用 / {limit}')
                .replace('{limit}', '$' + Number(limit).toFixed(2))}
            </span>
          </div>
          <div className="settings-quota-bar">
            <div className="settings-quota-fill" style={{ width: pct + '%' }} />
          </div>
          <div className="settings-quota-foot">
            {stale ? (
              <>
                <span className="settings-quota-stale">{t('grant_balance_stale', '上次已知余额 · 未刷新')}</span>
                <button type="button" className="settings-quota-link settings-quota-refresh"
                  data-quota-link="refresh" disabled={!!busy}
                  onClick={() => { if (onRefresh) onRefresh(); else if (onAction) onAction('refresh'); }}>
                  {t('grant_refresh_balance', '刷新余额')}
                </button>
              </>
            ) : isExhausted ? (
              <span>
                {hostedOnly
                  ? (isAppHost
                    ? t('grant_body_exhausted_hosted', '托管额度已用完。通过 App Store 购买一次性加油包即可继续使用，永不自动续费。')
                    : t('grant_body_exhausted_hosted_ext', '托管额度已用完。请打开大肚猴翻译 App，前往「设置 → 翻译与额度」通过 App Store 购买一次性加油包续充。'))
                  : t('grant_body_exhausted_short', '免费额度已用完。填入自己的 API Key 即可继续。')}
              </span>
            ) : (
              <span>
                {t('settings_quota_left_once', '剩余 {left} · 每账号一次性额度')
                  .replace('{left}', '$' + Number(left).toFixed(2))}
              </span>
            )}
          </div>
          {card.note ? <p className="settings-quota-note">{card.note}</p> : null}
          {showTopup ? (
            <div className="settings-quota-topup-wrap">
              <button
                type="button"
                className="settings-quota-topup"
                data-quota-link="topup"
                disabled={!!busy}
                onClick={() => { if (onTopup) onTopup(); else if (onAction) onAction('topup'); }}
              >
                {t('iap_open_sheet_cta', '通过 App Store 续充托管额度')}
              </button>
            </div>
          ) : (hostedOnly && !isAppHost ? (
            <p className="settings-quota-note">{t('ext_hosted_topup_hint', '需要更多额度？请打开大肚猴翻译 App，在「设置 → 翻译与额度」中通过 App Store 购买一次性加油包，额度自动跨设备同步。')}</p>
          ) : null)}
        </>
      ) : (
        <>
          <p className="settings-quota-body">{card.body}</p>
          {card.steps && card.steps.length ? (
            <ol className="gr-steps">
              {card.steps.map((st, idx) => <li key={idx}>{st}</li>)}
            </ol>
          ) : null}
          {card.note ? <p className="settings-quota-note">{card.note}</p> : null}
          {showTopup ? (
            <div className="settings-quota-topup-wrap">
              <button
                type="button"
                className="settings-quota-topup"
                data-quota-link="topup"
                disabled={!!busy}
                onClick={() => { if (onTopup) onTopup(); else if (onAction) onAction('topup'); }}
              >
                {t('iap_open_sheet_cta', '通过 App Store 续充托管额度')}
              </button>
            </div>
          ) : (hostedOnly && !isAppHost ? (
            <p className="settings-quota-note">{t('ext_hosted_topup_hint', '需要更多额度？请打开大肚猴翻译 App，在「设置 → 翻译与额度」中通过 App Store 购买一次性加油包，额度自动跨设备同步。')}</p>
          ) : null)}
        </>
      )}
      {showLinks && (card.action || links.length > 0) ? (
        <div className="settings-quota-links">
          {card.action ? (
            <button type="button" className="settings-quota-link settings-quota-action"
              data-quota-link={card.action.id} disabled={!!busy}
              onClick={() => onAction && onAction(card.action.id)}>
              {busy ? t('grant_claiming', '领取中…') : card.action.text}
            </button>
          ) : null}
          {links.map((l) => (l.href ? (
            <a key={l.id} className="settings-quota-link" data-quota-link={l.id}
              href={l.href} target="_blank" rel="noopener">
              {l.text}
            </a>
          ) : (
            <button key={l.id} type="button" className="settings-quota-link"
              data-quota-link={l.id}
              onClick={() => onAction && onAction(l.id)}>
              {l.text}
            </button>
          )))}
        </div>
      ) : null}
    </>
  ) : null;

  return (
    <section className={'settings-quota-card' + (className ? ' ' + className : '')}
      id={id} hidden={hidden || !card}>
      <div className="settings-quota-head">
        <span className="settings-quota-title">{card ? card.title : t('grant_title', '免费额度')}</span>
        {withDetailLink ? (
          <button type="button" className="settings-quota-link settings-quota-detail"
            onClick={onDetail}>
            {t('settings_quota_detail', '明细')} <span aria-hidden="true">›</span>
          </button>
        ) : null}
      </div>
      <section id={cardId} hidden={!card}>
        {boxId ? <div id={boxId}>{inner}</div> : inner}
      </section>
    </section>
  );
}

// 命令式孤岛出口（供引导页 onboard.jsx 保留原调用约定与 box.hidden 回读语义）。
export function render(box, opts) {
  if (!box) return null;
  const o = opts || {};
  const t = o.t || ((k, d) => d);
  const doc = box.ownerDocument;
  const card = cardFor(o.status, o) || officialCard(o);
  box.textContent = '';
  if (!card) { box.hidden = true; return null; }
  box.hidden = false;
  injectGrantStyle(doc);

  const el = (tag, cls, txt) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (txt != null) n.textContent = txt;
    return n;
  };
  const wrap = el('div', 'gr-wrap');
  wrap.append(el('h3', 'gr-title', card.title));
  wrap.append(el('p', 'gr-body', card.body));

  if (card.progress) {
    const bar = el('div', 'gr-bar');
    const fill = el('div', 'gr-fill');
    const pct = card.progress.limit > 0
      ? Math.max(0, Math.min(100, (card.progress.spent / card.progress.limit) * 100)) : 0;
    fill.style.width = pct + '%';
    bar.append(fill);
    wrap.append(bar);
    wrap.append(el('p', 'gr-num', card.progress.text));
    const bal = o.balance || null;
    if (bal && (bal.stale === true || !fresh(bal)) && typeof o.onAction === 'function') {
      const refBtn = el('button', 'gr-refresh', t('grant_refresh_balance', '刷新余额'));
      refBtn.type = 'button';
      refBtn.disabled = !!o.busy;
      refBtn.addEventListener('click', () => o.onAction('refresh'));
      wrap.append(refBtn);
    }
  }

  if (card.action) {
    const b = el('button', 'gr-action' + (o.secondary ? ' secondary' : ''),
      o.busy ? t('grant_claiming', '领取中…') : card.action.text);
    b.type = 'button';
    b.disabled = !!o.busy;
    b.addEventListener('click', () => { if (o.onAction) o.onAction(card.action.id); });
    wrap.append(b);
  }

  if (card.steps && card.steps.length) {
    const ol = el('ol', 'gr-steps');
    for (const st of card.steps) ol.append(el('li', null, st));
    wrap.append(ol);
  }

  if (card.links.length) {
    const row = el('div', 'gr-links');
    for (const l of card.links) {
      const a = el('a', 'gr-link', l.text);
      if (l.href) { a.href = l.href; a.target = '_blank'; a.rel = 'noopener'; }
      else {
        a.href = '#';
        a.addEventListener('click', (e) => { e.preventDefault(); if (o.onAction) o.onAction(l.id); });
      }
      row.append(a);
    }
    wrap.append(row);
  }
  if (card.note) wrap.append(el('p', 'gr-note', card.note));
  box.append(wrap);
  return card;
}

let grantStyled = false;
const GRANT_STYLE = `
  .gr-wrap { display:flex; flex-direction:column; gap:8px; }
  .gr-title { margin:0; font-size:1em; }
  .gr-body { margin:0; font-size:.9em; color:var(--text-secondary, inherit); }
  .gr-note { margin:0; font-size:.85em; color:var(--text-secondary, inherit); }
  .gr-num { margin:0; font-size:.85em; color:var(--text-secondary, inherit); }
  .gr-bar { height:6px; border-radius:3px; background:var(--accent-track, var(--border)); overflow:hidden; }
  .gr-fill { height:100%; background:var(--accent); }
  .gr-links { display:flex; gap:12px; flex-wrap:wrap; }
  .gr-steps { margin:0; padding-left:1.2em; font-size:.9em; color:var(--text-secondary, inherit); }
  .gr-steps li { margin:2px 0; }
  .gr-link { font-size:.85em; color:var(--link, inherit); text-decoration:underline; cursor:pointer; }
  .gr-action, .gr-refresh { align-self:flex-start; }
`;
function injectGrantStyle(doc) {
  if (grantStyled || !doc || !doc.head) return;
  const el = doc.createElement('style'); el.textContent = GRANT_STYLE; doc.head.appendChild(el);
  grantStyled = true;
}

export default GrantCard;
