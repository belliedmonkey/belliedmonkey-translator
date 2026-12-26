// src/app/n26-session.js — App listen / subtitle result-area halt + USD meter.
//
// Contract: ARCH-SHORT-n26-app-parity (session halt; landings grant-card /
// notes-provider; Safari N/A) and ARCH-SHORT-n26-quota-meter-usd-t648
// (cut-arch-n26-quota-meter-usd-t648). Ported from mobiletranslator
// src/app/n26-session.js (main, PR#18). The listen host in this repo wires it.
//
// Halt codes match the extension engine: one failure stops the pump for
// credit_exhausted / grant_unavailable / model_not_allowed / auth; timeout
// halts only after TIMEOUT_STREAK_MAX unit failures; http / network / 429
// stay on the row. The meter reads grantBalance.spentUsd and limitUsd only
// and prints `$spent / $limit` (F-A02: `$0.00 / $0.20`, exhausted `$0.20 / $0.20`).

import { spentText, fresh, resolveQuotaPoolState } from '../shared/grant.js';
import Registry from '../lib/registry.js';

export const TIMEOUT_STREAK_MAX = 5;

export const HALT_IMMEDIATE = Object.freeze([
  'credit_exhausted', 'grant_unavailable', 'model_not_allowed', 'auth',
  // BEL-482：本地凭证/归属预检失败属于确定性配置冲突，重试不会好；立刻停泵并具名引导去引擎设置，
  // 避免实时字幕静默只出原文、用户不知原因。
  'key_owner_mismatch', 'grant_token_wrong_engine', 'grant_token_wrong_endpoint',
  'no_key_for_provider',
]);

const HALT_IMMEDIATE_SET = new Set(HALT_IMMEDIATE);

// Token problems that are not "you used the credit" land on the same card
// as grant_unavailable. A 429 / busy / rate_limit stays a row retry.
const GRANT_POOL = new Set(['grant_invalid', 'grant_revoked', 'grant_misconfigured']);

export function normalizeCode(err) {
  if (!err) return 'unknown';
  if (err.status === 429) return 'http';
  const raw = typeof err.code === 'string' ? err.code : '';
  if (/rate[_ -]?limit|too[_ -]?many[_ -]?requests|^busy$/i.test(raw)) return 'http';
  if (GRANT_POOL.has(raw)) return 'grant_unavailable';
  if (raw) return raw;
  if (err.name === 'AbortError') return 'timeout';
  if (err.name === 'TypeError' || /failed to fetch|network/i.test(String(err.message || ''))) return 'network';
  if (err.status) return 'http';
  return 'unknown';
}

export function createHalt() {
  let halted = false;
  let code = '';
  let streak = 0;

  function snapshot() {
    return { halted, code, streak };
  }

  return {
    get halted() { return halted; },
    get code() { return code; },
    get streak() { return streak; },
    blocksPump() { return halted; },
    noteSuccess() {
      if (!halted) streak = 0;
      return snapshot();
    },
    noteFailure(err) {
      if (halted) return snapshot();
      // A single stalled request is a row retry. It does not move the streak.
      if (err && err.stalled) return snapshot();
      const c = normalizeCode(err);
      if (c === 'timeout') {
        streak += 1;
        if (streak >= TIMEOUT_STREAK_MAX) {
          halted = true;
          code = 'timeout';
        }
        return snapshot();
      }
      streak = 0;
      if (HALT_IMMEDIATE_SET.has(c)) {
        halted = true;
        code = c;
      }
      return snapshot();
    },
    retry() {
      halted = false;
      code = '';
      streak = 0;
      return snapshot();
    },
  };
}

function isHostedOnly(opts) {
  if (opts && opts.hostedOnly !== undefined) return !!opts.hostedOnly;
  try { return !!(Registry && Registry.hostedOnly && Registry.hostedOnly()); }
  catch (_) { return false; }
}

// 有效剩余额度（含当期基础池 + 永不过期一次性加量池）。
export function effectiveRemainingUsd(bal) {
  if (!bal || typeof bal !== 'object') return 0;
  const pool = resolveQuotaPoolState(bal);
  return pool.effectiveRemainingUsd;
}

// 非 stale 且有效余量 > 0：用于判定充值/续订后是否已脱离用尽态（BEL-555）。
export function hasRemainingQuota(bal) {
  if (!bal || typeof bal !== 'object' || bal.stale === true) return false;
  return effectiveRemainingUsd(bal) > 0;
}

// F-A02 signed meter: `$spent / $limit` —— 与设置页的额度卡共用 grant.js 的
// spentText()，两处不再各解释一遍字段。stale 的旧值由它统一追加「未刷新」。
// BEL-524 / BEL-555：hostedOnly（App Store 消费级托管构建）不露 $0.xx，改用体感剩余百分比。
export function meterText(grantBalance, opts) {
  const o = opts || {};
  if (isHostedOnly(o)) {
    if (!grantBalance || typeof grantBalance !== 'object') return '';
    const pool = resolveQuotaPoolState(grantBalance);
    if (!(pool.effectiveLimitUsd > 0)) return '';
    const t = o.t || ((k, d) => d);
    let text = t('quota_exp_remaining_pct', '当前剩余约 {pct}%').replace('{pct}', String(pool.remainingPct));
    const stale = grantBalance.stale === true || !fresh(grantBalance, o.now);
    if (stale) text += ' · ' + t('grant_balance_stale', '上次已知余额 · 未刷新');
    return text;
  }
  return spentText(grantBalance, opts);
}

export function meterLabel(grantBalance, opts) {
  const o = opts || {};
  const t = o.t || ((k, d) => d);
  if (!isHostedOnly(o)) return t('fail_quota_label', '免费额度');
  const pool = resolveQuotaPoolState(grantBalance);
  if (pool.planTier === 'pro_yearly') return t('quota_tier_pro_yearly', '畅享年卡');
  if (pool.planTier === 'pro_monthly') return t('quota_tier_pro_monthly', '畅享月卡');
  return t('quota_tier_trial', '新人免费体验');
}

function actionBtn(label, action, extra) {
  return Object.assign({ label: label, action: action, landing: null }, extra || {});
}

// One next sentence and one primary control. showAutoRetry is always false.
// Landings are App controls: grant-card and notes-provider. No Safari guide.
// China (region 'cn') does not offer the free-channel secondary.
export function failSurface(code, opts) {
  const o = opts || {};
  const t = o.t || ((k, d) => d);
  const global = o.region !== 'cn';
  const hostedOnly = isHostedOnly(o);
  const exhausted = code === 'credit_exhausted';
  const meter = exhausted && !hostedOnly ? meterText(o.grantBalance, { t: t, hostedOnly: false }) : '';
  const common = {
    code: code || 'unknown',
    halt: false,
    showAutoRetry: false,
    title: '',
    next: '',
    footnote: '',
    meter: meter,
    meterLabel: meterLabel(o.grantBalance, { t: t, hostedOnly: hostedOnly }),
    rowNote: '',
    primary: null,
    secondary: null,
  };
  if (code === 'credit_exhausted') {
    if (hostedOnly) {
      const pool = resolveQuotaPoolState(o.grantBalance);
      const capReached = pool.isPro;
      return Object.assign(common, {
        halt: true,
        title: capReached
          ? t('iap_cap_sheet_title', '本月高速云端额度已用满')
          : t('fail_credit_title', '免费额度用完'),
        next: capReached
          ? t('quota_exp_cap_reached', '本月高速云端额度已用满，下个账期自动恢复。可继续免费使用本机离线模式，或按需加量。')
          : t('quota_exp_trial_exhausted', '新人体验已用完。升级畅享版即可随心使用；本机离线听译、朗读与复习始终免费。'),
        rowNote: capReached
          ? t('iap_cap_sheet_title', '本月高速云端额度已用满')
          : t('fail_credit_title', '免费额度用完'),
        primary: actionBtn(
          capReached
            ? t('quota_exp_boost_cta', '查看离线模式或加量')
            : t('quota_exp_upgrade_cta', '升级畅享版'),
          'open',
          { landing: 'grant-card' }
        ),
        secondary: null,
      });
    }
    return Object.assign(common, {
      halt: true,
      title: t('fail_credit_title', '免费额度用完'),
      next: t('fail_credit_next', '打开免费额度卡，可查看额度、换账号，或改用自己的 Key。'),
      rowNote: t('fail_credit_title', '免费额度用完'),
      primary: actionBtn(t('fail_go_grant', '去看额度'), 'open', { landing: 'grant-card' }),
      secondary: actionBtn(t('fail_fill_key', '填自己的 Key'), 'open', { landing: 'notes-provider' }),
    });
  }
  if (code === 'grant_unavailable') {
    return Object.assign(common, {
      halt: true,
      title: t('fail_grant_title', '池子暂不可用'),
      next: t('fail_grant_next', '不是你用完了，稍后再试或去看额度。'),
      rowNote: t('fail_grant_title', '池子暂不可用'),
      primary: actionBtn(t('fail_go_grant', '去看额度'), 'open', { landing: 'grant-card' }),
    });
  }
  if (code === 'model_not_allowed') {
    return Object.assign(common, {
      halt: true,
      title: t('fail_model_title', '模型不在免费名单'),
      next: t('fail_model_next', '免费额度只能用指定模型，请改回。'),
      rowNote: t('fail_model_title', '模型不在免费名单'),
      primary: actionBtn(t('fail_go_model', '去改模型'), 'open', { landing: 'grant-card', clearModel: true }),
    });
  }
  if (code === 'auth') {
    if (hostedOnly) {
      return Object.assign(common, {
        halt: true,
        title: t('fail_grant_title', '池子暂不可用'),
        next: t('fail_grant_next', '不是你用完了，稍后再试或去看额度。'),
        rowNote: t('fail_grant_title', '池子暂不可用'),
        primary: actionBtn(t('fail_go_grant', '去看额度'), 'open', { landing: 'grant-card' }),
        secondary: null,
      });
    }
    return Object.assign(common, {
      halt: true,
      title: t('fail_auth_title', '密钥无效'),
      next: t('fail_auth_next', 'Key 被服务商拒绝，请检查或重填。'),
      rowNote: t('fail_auth_title', '密钥无效'),
      primary: actionBtn(t('fail_go_engine', '去填 Key'), 'open', { landing: 'notes-provider' }),
      secondary: global ? actionBtn(t('fail_use_free', '改用免费通道'), 'open', { landing: 'grant-card' }) : null,
    });
  }
  if (code === 'key_owner_mismatch') {
    if (hostedOnly) {
      return Object.assign(common, {
        halt: true,
        title: t('fail_grant_title', '池子暂不可用'),
        next: t('fail_grant_next', '不是你用完了，稍后再试或去看额度。'),
        rowNote: t('fail_grant_title', '池子暂不可用'),
        primary: actionBtn(t('fail_go_grant', '去看额度'), 'open', { landing: 'grant-card' }),
      });
    }
    return Object.assign(common, {
      halt: true,
      title: t('fail_key_owner_title', 'API Key 与当前引擎不匹配'),
      next: t('fail_key_owner_next', '当前 API Key 归属另一个引擎，请去引擎设置重新粘贴并保存。'),
      rowNote: t('fail_key_owner_title', 'API Key 与当前引擎不匹配'),
      primary: actionBtn(t('fail_go_engine', '去填 Key'), 'open', { landing: 'notes-provider' }),
    });
  }
  if (code === 'grant_token_wrong_engine' || code === 'grant_token_wrong_endpoint') {
    if (hostedOnly) {
      return Object.assign(common, {
        halt: true,
        title: t('fail_grant_title', '池子暂不可用'),
        next: t('fail_grant_next', '不是你用完了，稍后再试或去看额度。'),
        rowNote: t('fail_grant_title', '池子暂不可用'),
        primary: actionBtn(t('fail_go_grant', '去看额度'), 'open', { landing: 'grant-card' }),
      });
    }
    return Object.assign(common, {
      halt: true,
      title: t('fail_grant_token_title', '免费额度令牌不能用于此引擎'),
      next: code === 'grant_token_wrong_endpoint'
        ? t('fail_grant_endpoint_next', '免费额度令牌只能用于官方中继地址，请清空自定义接口地址或改用自己的 Key。')
        : t('fail_grant_token_next', '请去引擎设置填入该引擎自己的 API Key，或切回免费额度。'),
      rowNote: t('fail_grant_token_title', '免费额度令牌不能用于此引擎'),
      primary: actionBtn(t('fail_go_engine', '去填 Key'), 'open', { landing: 'notes-provider' }),
      secondary: actionBtn(t('fail_go_grant', '去看额度'), 'open', { landing: 'grant-card' }),
    });
  }
  if (code === 'no_key_for_provider') {
    if (hostedOnly) {
      return Object.assign(common, {
        halt: true,
        title: t('fail_grant_title', '池子暂不可用'),
        next: t('fail_grant_next', '不是你用完了，稍后再试或去看额度。'),
        rowNote: t('fail_grant_title', '池子暂不可用'),
        primary: actionBtn(t('fail_go_grant', '去看额度'), 'open', { landing: 'grant-card' }),
      });
    }
    return Object.assign(common, {
      halt: true,
      title: t('fail_no_key_title', '还没填 API Key'),
      next: t('fail_no_key_next', '当前引擎需要填写 API Key 才能翻译。'),
      rowNote: t('fail_no_key_title', '还没填 API Key'),
      primary: actionBtn(t('fail_go_engine', '去填 Key'), 'open', { landing: 'notes-provider' }),
    });
  }
  if (code === 'timeout') {
    const offerFree = global && !hostedOnly;
    return Object.assign(common, {
      halt: true,
      title: t('fail_timeout_title', '连不上，已暂停'),
      next: offerFree
        ? t('fail_timeout_next', '已暂停自动重试；网络好了再点重试，或改免费通道。')
        : t('fail_timeout_next_cn', '已暂停自动重试。网络好了再点重试。'),
      footnote: t('fail_timeout_footnote', '连续 5 次超时才暂停；单次超时不会停机'),
      rowNote: t('fail_timeout_title', '连不上，已暂停'),
      primary: actionBtn(t('fail_retry', '重试'), 'retry'),
      secondary: offerFree ? actionBtn(t('fail_switch_free', '改免费通道'), 'open', { landing: 'grant-card' }) : null,
    });
  }
  return Object.assign(common, {
    next: t('msg_translate_failed_retry', '⚠️ 翻译失败,点此重试'),
    primary: actionBtn(t('msg_translate_failed_retry', '⚠️ 翻译失败,点此重试'), 'retry-unit'),
  });
}
