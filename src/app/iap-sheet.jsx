// src/app/iap-sheet.jsx — Unified Variant B+C hosted-credit top-up sheet (BEL-499).
//
// Design locked by PR-2 prototype decision (2026-12-22):
//   - Single reusable sheet opened from Settings Quota card (and 402 / low-balance entry points).
//   - Two Consumable Apple IAP packs ($0.99 / $4.99) with concrete capacity phrasing and explicit
//     "one-time, never auto-renews" disclosure.
//   - Strictly uses acquireModalInert (never aria-modal) to keep WKWebView AX trees intact.
//   - Strict UX-02/03/04: all controls disable during StoreKit + server verify; errors are named.

import { useEffect, useRef, useState } from 'react';
import acquireModalInert from '../shared/modal-inert.js';
import Registry from '../lib/registry.js';
import { IAP_PRODUCTS } from './iap-client.js';

export default function IapSheet({
  open,
  busy,
  prices,
  errorText,
  t,
  onClose,
  onPurchase,
}) {
  const [selectedId, setSelectedId] = useState(IAP_PRODUCTS[0].id);
  const backdropRef = useRef(null);
  const panelRef = useRef(null);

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

  const selected = IAP_PRODUCTS.find((p) => p.id === selectedId) || IAP_PRODUCTS[0];
  const priceOf = (p) => (prices && prices[p.id]) || p.defaultPrice;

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
        className="iap-sheet-panel"
        role="dialog"
        aria-labelledby="iap-sheet-title"
        ref={panelRef}
      >
        <div className="iap-sheet-head">
          <h3 id="iap-sheet-title">{t('iap_sheet_title', '一次性托管额度加油包')}</h3>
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

        <p className="note iap-sheet-intro">
          {t('iap_sheet_intro', '通过 Apple App Store 一次性购买，买一次用一次、永不自动续费。已购额度绑定你的账号，在 iPhone、iPad 与 Mac 间共享。')}
        </p>

        <div className="iap-pack-grid" role="radiogroup" aria-labelledby="iap-sheet-title">
          {IAP_PRODUCTS.map((p) => {
            const active = p.id === selected.id;
            const isSmall = p.id === 'com.belliedmonkeytranslator.credit.99';
            const title = isSmall
              ? t('iap_pack_99_title', '轻享加油包')
              : t('iap_pack_499_title', '长效加油包');
            const capacity = isSmall
              ? t('iap_pack_99_capacity', '约 9,200 次翻译 或 ~2.5 小时云端转写')
              : t('iap_pack_499_capacity', '约 47,000 次翻译 或 ~14 小时云端转写');
            const sub = isSmall
              ? t('iap_pack_once_note', '一次性托管额度 · 永不自动续费')
              : t('iap_pack_499_note', '一次性托管额度 · 约 5 倍容量');
            return (
              <button
                key={p.id}
                type="button"
                className={'iap-pack-card' + (active ? ' selected' : '')}
                data-iap-product={p.id}
                role="radio"
                aria-checked={active ? 'true' : 'false'}
                disabled={!!busy}
                onClick={() => setSelectedId(p.id)}
              >
                <div className="iap-pack-top">
                  <span className="iap-pack-name">{title}</span>
                  <span className="iap-pack-price">{priceOf(p)}</span>
                </div>
                <div className="iap-pack-capacity">{capacity}</div>
                <div className="iap-pack-sub">{sub}</div>
              </button>
            );
          })}
        </div>

        {busy ? (
          <p className="note iap-sheet-status" id="iap-sheet-status" role="status">
            {t('iap_status_verifying', '正在通过 Apple 确认交易并入账（确认到账前不会完单，防止掉单）…')}
          </p>
        ) : null}

        {errorText && !busy ? (
          <p className="note iap-sheet-error" id="iap-sheet-error" role="alert">
            {errorText}
          </p>
        ) : null}

        <div className="iap-sheet-actions">
          <button
            id="iap-sheet-buy"
            type="button"
            className="iap-sheet-buy"
            disabled={!!busy}
            onClick={() => { if (!busy && onPurchase) onPurchase(selected.id); }}
          >
            {busy
              ? t('iap_buy_busy', '正在确认购买…')
              : t('iap_buy_cta', '一次性购买 {price}（不自动续费）').replace('{price}', priceOf(selected))}
          </button>
        </div>

        <p className="note iap-sheet-foot">
          {(typeof Registry !== 'undefined' && Registry && Registry.hostedOnly && Registry.hostedOnly())
            ? t('iap_sheet_foot_hosted', '本机离线语音识别与朗读始终免费，官方免费体验额度可先用后买。')
            : t('iap_sheet_foot', '本机离线语音识别与朗读、免费翻译端点及高级自定义端点始终免费完整。')}
        </p>
      </div>
    </div>
  );
}
