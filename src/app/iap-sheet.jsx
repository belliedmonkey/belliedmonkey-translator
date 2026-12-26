// src/app/iap-sheet.jsx — Variant C Consumer Subscription Paywall & Over-Cap Boost Sheet (BEL-524).
//
// Design locked by user decision (2026-12-24): Variant C («原位半屏抽屉 · 零打断转化»).
//   - Narrow (<720px): calm bottom sheet fitting cleanly on a single screen with >=44pt targets.
//   - Wide iPad (>=720px touch): centered dialog (max-width 540px), >=44pt targets, zero hover dependency.
//   - Wide Mac (>=720px pointer): centered dialog, Esc dismiss (blocked while busy), pointer hover polish.
//   - Primary paywall: Yearly (default highlighted, Save 50% / 41%) + Monthly segmented selector,
//     3 plain consumer benefit lines, single CTA, Apple 3.1.2 Restore/Manage/Privacy/Terms links.
//   - Fair-use monthly cap mode (`mode === 'cap_reached'`): calm reassurance confirming free on-device
//     mode continues + optional one-time Boost Pack ($4.99 / ¥30, never auto-renews) surfaced ONLY here.
//   - Strict AX invariant: acquireModalInert() ONLY — NEVER aria-modal.
//   - Strict UX-02/03/04: all controls disabled while busy, visible status text, named errors.
//   - Strict zero-jargon copy: zero $0.xx / Token / API / LLM / BYOK / Endpoint terms.

import { useEffect, useRef, useState } from 'react';
import acquireModalInert from '../shared/modal-inert.js';
import Registry from '../lib/registry.js';
import {
  subscriptionProductsFor,
  boostProductsFor,
  formatMonthlyEquiv,
} from './iap-client.js';

function legalHostFor(flavor) {
  return flavor === 'china' ? 'belliedmonkey.com' : 'belliedmonkey.cc';
}

export default function IapSheet({
  open,
  mode = 'paywall',
  flavor: flavorProp,
  busy = false,
  busyAction = '',
  prices,
  errorText = '',
  statusText = '',
  isSubscribed = false,
  t: tProp,
  onClose,
  onPurchase,
  onRestore,
  onManageSubscriptions,
  onOpenExternal,
  onContinueOffline,
  onSelectPlan,
}) {
  const t = tProp || ((_k, fb) => fb);
  const flavor = flavorProp || (typeof Registry !== 'undefined' && Registry && Registry.flavor ? Registry.flavor() : 'global');
  const subs = subscriptionProductsFor(flavor);
  const boosts = boostProductsFor(flavor);
  const defaultSub = subs.find((p) => p.recommended) || subs[0];
  const boostPack = boosts[0];

  const [selectedId, setSelectedId] = useState(defaultSub.id);
  const backdropRef = useRef(null);
  const panelRef = useRef(null);

  useEffect(() => {
    if (open) {
      setSelectedId(defaultSub.id);
    }
  }, [open, defaultSub.id]);

  useEffect(() => {
    if (!open || !backdropRef.current) return undefined;
    const release = acquireModalInert(backdropRef.current, {
      trapTab: true,
      trapEl: panelRef.current || backdropRef.current,
      onEscape: () => { if (!busy && onClose) onClose(); },
    });
    return () => { try { release(); } catch (_) {} };
  }, [open, busy, onClose]);

  if (!open) return null;

  const isCapMode = mode === 'cap_reached';
  const selected = subs.find((p) => p.id === selectedId) || defaultSub;
  const priceOf = (p) => (prices && prices[p.id]) || p.defaultPrice;
  const legalHost = legalHostFor(flavor);
  const privacyUrl = 'https://' + legalHost + '/privacy.html';
  const termsUrl = 'https://' + legalHost + '/terms.html';

  const periodPriceText = (p) => (p.period === 'yearly'
    ? t('iap_sub_period_year', '{price}/年').replace('{price}', priceOf(p))
    : t('iap_sub_period_month', '{price}/月').replace('{price}', priceOf(p)));

  const busyStatusLabel = busyAction === 'restore'
    ? t('iap_sub_status_restoring', '正在从 Apple 恢复你的订阅记录…')
    : (isCapMode
      ? t('iap_status_verifying', '正在通过 Apple 确认交易并入账（确认到账前不会完单，防止掉单）…')
      : t('iap_sub_status_verifying', '正在通过 Apple 确认订阅并同步权益（到账前不会完单，防止掉单）…'));

  const handleOpenLink = (url) => {
    if (onOpenExternal) { onOpenExternal(url); return; }
    try { window.open(url, '_blank', 'noopener'); } catch (_) {}
  };

  return (
    <div
      id="iap-sheet-backdrop"
      className="iap-sheet-backdrop"
      ref={backdropRef}
      onClick={(e) => {
        if (e.target === backdropRef.current && !busy && onClose) onClose();
      }}
    >
      <div
        id="iap-sheet"
        className={'iap-sheet-panel' + (isCapMode ? ' iap-sheet-panel--cap' : ' iap-sheet-panel--sub')}
        data-iap-mode={isCapMode ? 'cap_reached' : 'paywall'}
        data-iap-flavor={flavor}
        role="dialog"
        aria-labelledby="iap-sheet-title"
        ref={panelRef}
      >
        <div className="iap-sheet-grab" aria-hidden="true" />
        <div className="iap-sheet-head">
          <div className="iap-sheet-head-copy">
            <h3 id="iap-sheet-title">
              {isCapMode
                ? t('iap_cap_sheet_title', '本月高速云端额度已用满')
                : t('iap_sub_sheet_title', '升级大肚猴畅享版')}
            </h3>
            {!isCapMode ? (
              <p className="iap-sheet-subhead">
                {t('iap_sub_sheet_subtitle', '不中断当前使用，随心看外语视频、刷网页与听译')}
              </p>
            ) : null}
          </div>
          <button
            id="iap-sheet-close"
            type="button"
            className="secondary iap-sheet-close"
            disabled={!!busy}
            onClick={() => { if (!busy && onClose) onClose(); }}
          >
            {t('iap_sheet_close', '关闭')}
          </button>
        </div>

        {isCapMode ? (
          <>
            <div className="iap-cap-banner" role="note">
              <p className="iap-cap-banner-text">
                {t('iap_cap_reassure', '下个账期自动恢复。纯本机离线听译、系统与离线朗读、本地复习不受影响，始终免费可用。')}
              </p>
            </div>

            <button
              id="iap-sheet-continue-offline"
              type="button"
              className="iap-cap-offline-btn"
              disabled={!!busy}
              onClick={() => {
                if (busy) return;
                if (onContinueOffline) onContinueOffline();
                else if (onClose) onClose();
              }}
            >
              {t('iap_cap_continue_offline', '继续免费使用本机离线模式')}
            </button>

            <div className="iap-boost-section">
              <div className="iap-boost-label">
                {t('iap_boost_section_label', '需要立刻继续高速云翻译？')}
              </div>
              <div className="iap-boost-card" data-iap-product={boostPack.id}>
                <div className="iap-pack-top">
                  <span className="iap-pack-name">{t('iap_boost_title', '一次性加量包')}</span>
                  <span className="iap-pack-price">{priceOf(boostPack)}</span>
                </div>
                <div className="iap-pack-capacity">
                  {t('iap_boost_capacity', '约 200 篇长网页 · 约 32 小时视频字幕 · 约 6 小时听译')}
                </div>
                <div className="iap-pack-sub">
                  {t('iap_boost_once_note', '一次性购买 · 永不过期 · 绝不自动续费')}
                </div>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="iap-plan-seg" role="radiogroup" aria-labelledby="iap-sheet-title">
              {subs.map((p) => {
                const active = p.id === selected.id;
                const isYearly = p.period === 'yearly';
                const title = isYearly
                  ? t('iap_sub_yearly_title', '畅享年卡')
                  : t('iap_sub_monthly_title', '畅享月卡');
                const subNote = isYearly
                  ? t('iap_sub_yearly_equiv', '折合 {price}/月').replace(
                      '{price}',
                      formatMonthlyEquiv(priceOf(p), p.perMonthEquiv)
                    )
                  : t('iap_sub_monthly_note', '按月续订 · 随时取消');
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={'iap-plan-opt' + (active ? ' selected' : '')}
                    data-iap-product={p.id}
                    data-iap-period={p.period}
                    role="radio"
                    aria-checked={active ? 'true' : 'false'}
                    disabled={!!busy}
                    onClick={() => {
                      if (p.id !== selectedId) {
                        setSelectedId(p.id);
                        if (onSelectPlan) onSelectPlan(p.id, p.period);
                      }
                    }}
                  >
                    <div className="iap-plan-opt-top">
                      <span className="iap-plan-name">{title}</span>
                      {p.savingsPct > 0 ? (
                        <span className="iap-save-badge">
                          {t('iap_sub_save_pct', '省 {pct}%').replace('{pct}', String(p.savingsPct))}
                        </span>
                      ) : null}
                    </div>
                    <div className="iap-plan-price">{periodPriceText(p)}</div>
                    <div className="iap-plan-sub">{subNote}</div>
                  </button>
                );
              })}
            </div>

            <ul className="iap-benefits-list">
              <li>{t('iap_sub_benefit_1', '看外语视频双语字幕 · 刷海外网页一键对照')}</li>
              <li>{t('iap_sub_benefit_2', '出国实时听译 · 句子解析随时复习')}</li>
              <li>{t('iap_sub_benefit_3', 'iPhone、iPad 与 Mac 共享 · 本机离线永久免费')}</li>
            </ul>
          </>
        )}

        {busy ? (
          <p className="note iap-sheet-status" id="iap-sheet-status" role="status">
            {busyStatusLabel}
          </p>
        ) : null}

        {errorText && !busy ? (
          <p className="note iap-sheet-error" id="iap-sheet-error" role="alert">
            {errorText}
          </p>
        ) : null}

        {statusText && !busy && !errorText ? (
          <p className="note iap-sheet-status" id="iap-sheet-status" role="status">
            {statusText}
          </p>
        ) : null}

        <div className="iap-sheet-actions">
          <button
            id="iap-sheet-buy"
            type="button"
            className="iap-sheet-buy"
            disabled={!!busy}
            onClick={() => {
              if (busy || !onPurchase) return;
              onPurchase(isCapMode ? boostPack.id : selected.id);
            }}
          >
            {busy
              ? (isCapMode
                ? t('iap_buy_busy', '正在确认购买…')
                : t('iap_sub_buy_busy', '正在确认订阅…'))
              : (isCapMode
                ? t('iap_boost_buy_cta', '购买加量包 · {price}（不自动续费）').replace('{price}', priceOf(boostPack))
                : t('iap_sub_buy_cta', '立即订阅 · {price}').replace('{price}', periodPriceText(selected)))}
          </button>
        </div>

        <div className="iap-sheet-legal">
          <p className="iap-sheet-disclosure">
            {t('iap_sub_auto_renew_note', '通过 Apple 账户自动续费，可在到期前 24 小时随时在系统「订阅」中取消；取消后本地学习记录完整保留。')}
          </p>
          <div className="iap-sheet-links">
            <button
              id="iap-sheet-restore"
              type="button"
              className="iap-legal-link"
              disabled={!!busy}
              onClick={() => { if (!busy && onRestore) onRestore(); }}
            >
              {t('iap_sub_restore_btn', '恢复购买')}
            </button>
            {isSubscribed || onManageSubscriptions ? (
              <button
                id="iap-sheet-manage"
                type="button"
                className="iap-legal-link"
                disabled={!!busy}
                onClick={() => { if (!busy && onManageSubscriptions) onManageSubscriptions(); }}
              >
                {t('iap_sub_manage_btn', '管理订阅')}
              </button>
            ) : null}
            <button
              id="iap-sheet-privacy"
              type="button"
              className="iap-legal-link"
              disabled={!!busy}
              onClick={() => handleOpenLink(privacyUrl)}
            >
              {t('iap_sub_privacy_link', '隐私政策')}
            </button>
            <button
              id="iap-sheet-terms"
              type="button"
              className="iap-legal-link"
              disabled={!!busy}
              onClick={() => handleOpenLink(termsUrl)}
            >
              {t('iap_sub_terms_link', '使用条款')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
