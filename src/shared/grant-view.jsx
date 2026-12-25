// shared/grant-view.jsx — 免费额度与消费级体感容量卡的**唯一**渲染实现（BEL-357 / BEL-524）。
//
// 提供两套同源出口：
//   1. <GrantCard /> React 组件：App 设置页与扩展选项页同源渲染：
//      · 非托管模式（hostedOnly=false，Chrome Web 扩展 BYOK）：保留 Wave 0B 选项 1 精确口径
//        （$spent 已用 / $limit + 剩余 · 每账号一次性额度 + byo/community 双出口）；
//      · 托管消费模式（hostedOnly=true，iOS / MAS macOS App & 内嵌 Safari 扩展，BEL-524）：
//        去技术化体感容量卡（身份徽标 + 剩余进度条 + 长网页/双语视频/听译人类估算 + 零 $0.xx/Token/API 黑话），
//        支持 trial / pro_active / pro_cap_reached / trial_exhausted 四态与管理订阅/升级/超限加量入口。
//   2. render(box, opts) 命令式孤岛出口：供引导页 onboard.jsx 复用。
//
// 零裸 hex：全部颜色通过 Organic 共享 CSS 变量。

import {
  cardFor,
  officialCard,
  leftUsd,
  fresh,
  formatExperientialCapacity,
  resolveQuotaPoolState,
} from './grant.js';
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
  onManage,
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
  const effFlavor = flavor || (reg && reg.flavor ? reg.flavor() : 'global');
  const card = givenCard !== undefined
    ? givenCard
    : (cardFor(status, { t, balance, hostedOnly }) || officialCard({ t, flavor: effFlavor, keyUrl }));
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

  // BEL-524 托管消费模式（hostedOnly）：计算三池状态与人类体感容量估算。
  const pool = hostedOnly && typeof resolveQuotaPoolState === 'function'
    ? resolveQuotaPoolState(bal || (showProgress ? { limitUsd: limit, spentUsd: spent } : null))
    : null;
  const expCap = hostedOnly && pool && typeof formatExperientialCapacity === 'function'
    ? formatExperientialCapacity(pool.effectiveRemainingUsd, effFlavor)
    : null;

  const tierLabel = pool
    ? (pool.planTier === 'pro_yearly'
      ? t('quota_tier_pro_yearly', '畅享年卡')
      : (pool.planTier === 'pro_monthly'
        ? t('quota_tier_pro_monthly', '畅享月卡')
        : t('quota_tier_trial', '新人免费体验')))
    : '';
  const defaultTitle = t('grant_title', '免费额度');
  const rawTitle = card && card.title ? card.title : defaultTitle;
  const cardTitle = (hostedOnly && pool && pool.isPro && rawTitle === defaultTitle)
    ? t('grant_title_pro', '云端额度')
    : rawTitle;

  const formatDate = (raw) => {
    if (!raw) return '';
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return String(raw);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  };

  // 进度卡（active / low / exhausted）在展开面或用尽态给出 byo + community 双出口；
  // BEL-519 / BEL-524 托管模式（hostedOnly）彻底过滤 byo 出口。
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

  const renderHostedExperiential = () => {
    const capReached = pool && pool.poolState === 'pro_cap_reached';
    const trialDone = pool && pool.poolState === 'trial_exhausted';
    const remainingPct = pool ? pool.remainingPct : Math.max(0, 100 - Math.round(pct));
    const listenText = expCap && !expCap.empty
      ? (expCap.listenMinutes >= 60
        ? t('quota_exp_est_listen_hrs', '约 {n} 小时听译').replace('{n}', String(expCap.listenHours))
        : t('quota_exp_est_listen_min', '约 {n} 分钟听译').replace('{n}', String(expCap.listenMinutes)))
      : '';
    const renewText = pool && pool.isPro && pool.periodEnd
      ? t('quota_exp_renew_date', '下次配额刷新：{date}').replace('{date}', formatDate(pool.periodEnd))
      : '';

    return (
      <div className="quota-exp-wrap" data-pool-state={pool ? pool.poolState : 'trial'}>
        <div className="quota-exp-summary">
          <span className="quota-exp-pct">
            {t('quota_exp_remaining_pct', '当前剩余约 {pct}%').replace('{pct}', String(remainingPct))}
          </span>
          {renewText ? <span className="quota-exp-renew">{renewText}</span> : null}
        </div>
        <div className="settings-quota-bar">
          <div className="settings-quota-fill quota-exp-fill" style={{ width: remainingPct + '%' }} />
        </div>

        {expCap && !expCap.empty ? (
          <>
            <div className="quota-exp-grid">
              <span className="quota-exp-chip">
                {t('quota_exp_est_pages', '约 {n} 篇长网页').replace('{n}', String(expCap.webpages))}
              </span>
              <span className="quota-exp-chip">
                {t('quota_exp_est_video', '约 {n} 小时双语视频').replace('{n}', String(expCap.videoHours))}
              </span>
              <span className="quota-exp-chip">{listenText}</span>
            </div>
            <p className="quota-exp-footnote">
              {pool && pool.hasTopup
                ? t('quota_exp_est_footnote', '按常规长度估算 · 含永不过期加量余量')
                : t('quota_exp_est_footnote_plain', '按常规长度估算')}
            </p>
          </>
        ) : (
          <p className="settings-quota-body quota-exp-empty-msg">
            {capReached
              ? t('quota_exp_cap_reached', '本月高速云端额度已用满，下个账期自动恢复。可继续免费使用本机离线模式，或按需加量。')
              : (trialDone || isExhausted
                ? t('quota_exp_trial_exhausted', '新人体验已用完。升级畅享版即可随心使用；本机离线听译、朗读与复习始终免费。')
                : (card && card.body) || '')}
          </p>
        )}

        {stale ? (
          <div className="settings-quota-foot">
            <span className="settings-quota-stale">{t('grant_balance_stale', '上次已知余额 · 未刷新')}</span>
            <button type="button" className="settings-quota-link settings-quota-refresh"
              data-quota-link="refresh" disabled={!!busy}
              onClick={() => { if (onRefresh) onRefresh(); else if (onAction) onAction('refresh'); }}>
              {t('grant_refresh_balance', '刷新余额')}
            </button>
          </div>
        ) : null}

        {showTopup ? (
          <div className="settings-quota-topup-wrap">
            {pool && pool.poolState === 'pro_active' ? (
              <button
                type="button"
                className="secondary settings-quota-manage"
                data-quota-link="manage"
                disabled={!!busy}
                onClick={() => { if (onManage) onManage(); else if (onAction) onAction('manage'); }}
              >
                {t('iap_sub_manage_btn', '管理订阅')}
              </button>
            ) : (
              <button
                type="button"
                className="settings-quota-topup"
                data-quota-link="topup"
                disabled={!!busy}
                onClick={() => { if (onTopup) onTopup(capReached ? 'cap_reached' : 'paywall'); else if (onAction) onAction('topup'); }}
              >
                {capReached
                  ? t('quota_exp_boost_cta', '查看离线模式或加量')
                  : t('quota_exp_upgrade_cta', '升级畅享版')}
              </button>
            )}
          </div>
        ) : (!isAppHost ? (
          <p className="settings-quota-note">
            {t('quota_exp_ext_upgrade_hint', '需要更多用量？请打开大肚猴翻译 App，前往「设置 → 翻译与额度」升级畅享版，权益自动跨设备同步。')}
          </p>
        ) : null)}
      </div>
    );
  };

  const inner = card ? (
    <>
      {showProgress ? (
        hostedOnly ? renderHostedExperiential() : (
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
                  {t('grant_body_exhausted_short', '免费额度已用完。填入自己的 API Key 即可继续。')}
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
                  onClick={() => { if (onTopup) onTopup('paywall'); else if (onAction) onAction('topup'); }}
                >
                  {t('quota_exp_upgrade_cta', '升级畅享版')}
                </button>
              </div>
            ) : null}
          </>
        )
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
                onClick={() => { if (onTopup) onTopup('paywall'); else if (onAction) onAction('topup'); }}
              >
                {t('quota_exp_upgrade_cta', '升级畅享版')}
              </button>
            </div>
          ) : (hostedOnly && !isAppHost ? (
            <p className="settings-quota-note">{t('quota_exp_ext_upgrade_hint', '需要更多用量？请打开大肚猴翻译 App，前往「设置 → 翻译与额度」升级畅享版，权益自动跨设备同步。')}</p>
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
        <div className="settings-quota-head-left">
          <span className="settings-quota-title">{cardTitle}</span>
          {hostedOnly && showProgress && tierLabel ? (
            <span className={'quota-tier-pill' + (pool && pool.isPro ? ' quota-tier-pill--pro' : '')}>
              {tierLabel}
            </span>
          ) : null}
        </div>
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
