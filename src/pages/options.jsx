// pages/options.jsx — 扩展设置页（BEL-357 / §10.10 双端统一响应式外壳）。
//
// 与 App 设置页（src/app/settings-view.jsx）共享同一套单源组件（§9.4 metafile 对账门）：
//   · SettingsShell（720px 单断点：窄屏 1 卡 + 5 组下钻；宽屏 220px 5 顶侧栏 + 单 pane）
//   · GrantCard（Wave 0B 选项 1 免费额度口径 + 中国版官方额度卡）
//   · renderEngineFields（4 能力槽命令式孤岛，全槽显隐眼睛 + 失焦形状校验）
//   · AdvancedParams（BEL-358 / 选项 3D：6 项结构化参数，零原始 JSON 框）
//   · CorpusDataSection（BEL-359：50MB 云配额条 + .mtlearn 导入导出 + 3 阶段拆分 + 缓存/全清）
//   · 保留全部既有 DOM id 与 §10.4 hidden 纪律（全页常量挂载，切换只切 hidden）。

import { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import PageText from '../lib/i18n.js';
import Registry from '../lib/registry.js';
import { withUtm } from '../shared/utm.js';
import SETTINGS_SCHEMA from '../store/schema.js';
import SettingsStore from '../store/settings-store.js';
import { useSettings, useSettingsStatus, useUiLang } from '../store/hooks.js';
import {
  SAVE_KEYS, scaleValue, learnDailyNew as dailyNewClamp,
  apiHint as apiHintStr, syncError as syncErrorText,
  keyOwnerPatch, saveKeyField, setManyOrThrow,
} from './options-model.js';
import LearnDialog from '../shared/dialog.jsx';

// §10.10：双端共享设置组件单源收口（同一次编译进两宿主）。
import SettingsShell, {
  GROUP_PAGES, SettingsRow, SettingsGroup, useWideBreakpoint,
} from '../shared/settings/SettingsShell.jsx';
import AdvancedParams, { readAdvancedDraft } from '../shared/settings/AdvancedParams.jsx';
import CorpusDataSection from '../shared/settings/CorpusDataSection.jsx';
import EngineFields from '../shared/engine-fields.js';
import QuickSetup from '../shared/quick-setup.js';
import { render as renderQuickSetup } from '../shared/quick-setup-view.jsx';
import { render as renderEngineFields } from '../shared/engine-fields-view.jsx';
import * as LearnGrant from '../shared/grant.js';
import * as Quota from '../shared/quota.js';
import {
  detectAccountSwitch, clearGrantAfterSignOut, clearGrantAfterDelete,
} from '../shared/account-cleanup.js';
import GrantCard from '../shared/grant-view.jsx';
import * as SourcesView from '../shared/sources-view-view.jsx';
import DepLineView from '../shared/dep-line-view.jsx';
import '../shared/dialog-host.jsx';
import VaultPull from '../lib/vault-pull.js';

const READ_KEYS = SETTINGS_SCHEMA.keysFor('options');
const DETAIL_KEY = 'optDetailMode';

const PROVIDER_REDIRECT = (Registry.flavor() === 'china')
  ? 'https://belliedmonkey.com/auth/done.html'
  : 'https://belliedmonkey.cc/auth/done.html';

function readSnapshot(keys) {
  const out = {};
  for (const k of keys) out[k] = SettingsStore.get(k);
  return out;
}

// 界面语言 → 默认目标语言码（与 app/target-lang.js 同口径，供「跟随界面语言」解析）。
const UI_TO_TARGET = {
  zh_CN: 'zh-CN', zh_TW: 'zh-TW', en: 'en', ja: 'ja', ko: 'ko',
  fr: 'fr', de: 'de', es: 'es', ar: 'ar', pt_BR: 'pt', ru: 'ru', th: 'th', hi: 'hi',
};
const UI_LANG_ENDONYMS = {
  zh_CN: '简体中文', zh_TW: '繁體中文', en: 'English', ja: '日本語', ko: '한국어',
  fr: 'Français', de: 'Deutsch', es: 'Español', hi: 'हिन्दी', ar: 'العربية',
  pt_BR: 'Português', ru: 'Русский', th: 'ไทย',
};

const TARGET_ENDONYMS = {
  'zh-CN': '简体中文', 'zh-TW': '繁體中文', en: 'English', ja: '日本語', ko: '한국어',
  fr: 'Français', de: 'Deutsch', es: 'Español', hi: 'हिन्दी', ar: 'العربية', pt: 'Português',
  ru: 'Русский', it: 'Italiano', th: 'ไทย',
};
function resolveFollowTarget() {
  try {
    const eff = PageText.effectiveLocale();
    return UI_TO_TARGET[eff] || 'zh-CN';
  } catch (_) { return 'zh-CN'; }
}

// ─── 孤岛输入框 → 存储键（EngineFields 吐出的 id 就是这一套）────────────────
const INPUT_KEYS = {
  'api-key': 'apiKey', 'api-base-url': 'apiBaseUrl', 'api-model': 'apiModel',
  'notes-api-key': 'notesApiKey', 'notes-base-url': 'notesBaseUrl', 'notes-model': 'notesModel',
  'stt-api-key': 'sttApiKey', 'stt-base-url': 'sttBaseUrl', 'stt-model': 'sttModel',
  'tts-api-key': 'ttsApiKey', 'tts-base-url': 'ttsBaseUrl', 'tts-model': 'ttsModel',
};

const VENDOR_INPUT_FOR_KEY = {
  apiKey: 'provider', ttsApiKey: 'tts-engine', sttApiKey: 'stt-engine', notesApiKey: 'notes-provider',
};
function currentVendorFor(key) {
  const id = VENDOR_INPUT_FOR_KEY[key];
  const el = id && typeof document !== 'undefined' ? document.getElementById(id) : null;
  return el ? String(el.value || '') : '';
}
function keyOwnerFor(key, value, explicitVendor) {
  return keyOwnerPatch(key, value, explicitVendor);
}
function changeToastFor(id, t) {
  if (id === 'api-key') return t('toast_apikey_saved', 'API Key 已保存');
  if (id === 'api-base-url') return t('toast_apiurl_saved', 'API 地址已保存');
  if (id === 'api-model') return t('toast_model_saved', '模型已保存');
  if (id === 'tts-base-url' || id === 'tts-api-key' || id === 'tts-model') return t('toast_saved', '已保存');
  return '';
}

function withUrl(text, url, t) {
  return text + (url
    ? '\n' + t('engine_test_url', '请求地址：{url}').replace('{url}', String(url))
    : '');
}
function withRoute(text, route, t) {
  return text + (route
    ? '\n' + t('engine_test_route', '通路：{route}').replace('{route}',
      route === 'proxy' ? t('engine_test_route_proxy', '扩展后台（不受跨域限制，不发预检）')
        : t('engine_test_route_direct', '直连（从页面发出，会先发 OPTIONS 预检）'))
    : '');
}

function railForPage(page) {
  if (page === 'sec-engines') return 'sec-features';
  return page;
}

function subpageTitle(page, t) {
  if (page === 'sec-language') return t('settings_group_language', '语言');
  if (page === 'sec-langpacks') return t('settings_group_speech', '朗读与复习');
  if (page === 'sec-features') return t('opt_sec_features', '功能');
  if (page === 'sec-engines') return Registry.hostedOnly()
    ? t('opt_sec_engines_hosted', '翻译与额度')
    : t('opt_sec_engines', '引擎与密钥');
  if (page === 'sec-account') return t('opt_sec_account', '账号与数据');
  if (page === 'sec-about') return t('options_about_section', '关于');
  return t('options_title', '大肚猴翻译 · 设置');
}

// ─── 锚点表（#sync / #learn / #stt / #tts / #review / #grant / #engine*）──────
const ANCHORS = {
  '#sync': {
    page: 'sec-account',
    sec: 'sync-section',
    focus: () => {
      const out = document.getElementById('sync-out');
      if (!out || out.hidden) return null;
      const eb = document.getElementById('sync-email-block');
      if (eb && !eb.hidden) return document.getElementById('sync-email');
      const a = document.getElementById('btn-sync-apple');
      if (a && !a.hidden) return a;
      return document.getElementById('btn-sync-email');
    },
  },
  '#learn': {
    page: 'sec-features',
    sec: 'learn-card',
    focus: () => document.getElementById('learn-enabled'),
    flash: () => { const el = document.getElementById('learn-enabled'); return el && el.closest('.field'); },
  },
  '#stt': {
    page: 'sec-langpacks',
    sec: 'stt-card', before: 'detail',
    focus: () => document.getElementById('stt-engine'),
    flash: () => { const el = document.getElementById('stt-engine'); return el && el.closest('.field'); },
  },
  '#tts': {
    page: 'sec-langpacks',
    sec: 'tts-card', before: 'detail',
    focus: () => document.getElementById('tts-engine'),
    flash: () => { const el = document.getElementById('tts-engine'); return el && el.closest('.field'); },
  },
  '#review': {
    page: 'sec-langpacks',
    sec: 'review-card',
    focus: () => document.getElementById('tts-mode'),
    flash: () => { const el = document.getElementById('tts-mode'); return el && el.closest('.field'); },
  },
  '#grant': {
    page: 'sec-engines',
    sec: 'grant-card', before: 'quick',
    focus: () => { const b = document.getElementById('grant-box'); return b && b.querySelector('button, a'); },
  },
  '#engine': {
    page: 'sec-engines',
    sec: 'engine-card', before: 'detail', engineState: '',
    focus: () => document.getElementById('api-key'),
    flash: () => { const el = document.getElementById('api-key'); return el && el.closest('.field'); },
  },
  '#engine-base': {
    page: 'sec-engines',
    sec: 'engine-card', before: 'detail', engineState: 'base',
    focus: () => document.getElementById('api-base-url'),
  },
  '#engine-balance': {
    page: 'sec-engines',
    sec: 'engine-card', before: 'detail', engineState: 'balance',
    focus: () => document.getElementById('provider'),
  },
  '#engine-streak': {
    page: 'sec-engines',
    sec: 'engine-card', before: 'detail', engineState: 'streak',
    focus: () => document.getElementById('provider'),
  },
};

const BE = Registry.backend();
const AVAIL = (BE && BE.providers) || [];
const PHONE_OTP = !!(BE && (BE.phoneOtp === true
  || (BE.phoneOtp === 'cn' && Registry.flavor() === 'china')));

// ─── 组件 ────────────────────────────────────────────────────────────────────

function Options() {
  const t = PageText.useT();
  const status = useSettingsStatus();
  const s = useSettings(READ_KEYS);
  const uiLangNow = useUiLang();

  // ── 响应式壳状态（720px 唯一断点，共享 SettingsShell）──
  const [page, setPage] = useState(() => {
    try { return (typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 720px)').matches) ? 'sec-engines' : 'home'; }
    catch (_) { return 'sec-engines'; }
  });
  const wide = useWideBreakpoint((isWide) => {
    if (!isWide) {
      setPage((p) => (GROUP_PAGES.has(p) ? 'home' : p));
    } else {
      setPage((p) => (p === 'home' ? 'sec-engines' : p));
    }
  });
  const pageRef = useRef(page);
  useEffect(() => { pageRef.current = page; }, [page]);

  // ── 页面级状态 ──
  const [initTimedOut, setInitTimedOut] = useState(false);
  const [bootErr, setBootErr] = useState('');
  const [readFailed, setReadFailed] = useState(false);
  const [readFailWhy, setReadFailWhy] = useState('');
  const [detail, setDetailState] = useState(false);
  const [keyMode, setKeyMode] = useState(false);
  const [engineState, setEngineState] = useState('');
  const [quickAvail, setQuickAvail] = useState(true);
  const [toastMsg, setToastMsg] = useState('');
  const [busyTick, setBusyTick] = useState(0);
  const [lastTestFailed, setLastTestFailed] = useState(false);

  // ── 学习库 / 语音缓存 ──
  const [corpusTick, setCorpusTick] = useState(0);
  const [ttsCacheLine, setTtsCacheLine] = useState('');
  const [ttsCacheTick, setTtsCacheTick] = useState(0);

  // ── 语音 ──
  const [voiceOpts, setVoiceOpts] = useState([]);
  const [voicesTick, setVoicesTick] = useState(0);

  // ── 关于 ──
  const [telAvail, setTelAvail] = useState(false);
  const [telOn, setTelOn] = useState(false);
  const [fbMail, setFbMail] = useState('');
  const [fbDisc, setFbDisc] = useState('');
  const [fbRate, setFbRate] = useState('');
  const [unpacked, setUnpacked] = useState(false);
  const [version, setVersion] = useState('');

  // ── 同步 / 登录 ──
  const [sess, setSess] = useState(null);
  const [syncMsg, setSyncMsg] = useState('');
  const [whoLine, setWhoLine] = useState('');
  const [nextAppLine, setNextAppLine] = useState('');
  const [appUid, setAppUid] = useState('');
  const [appFallback, setAppFallback] = useState(null);
  const [prepOk, setPrepOk] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  const [codeStep, setCodeStep] = useState(false);
  const [emailVal, setEmailVal] = useState('');
  const [codeVal, setCodeVal] = useState('');

  // ── 免费额度（共享 <GrantCard />）──
  const [grantState, setGrantState] = useState(null);
  const [grantActive, setGrantActive] = useState(false);
  const [grantCardHidden, setGrantCardHidden] = useState(true);
  const [grantSumHidden, setGrantSumHidden] = useState(true);
  const [vaultBusy, setVaultBusy] = useState(false);
  const vaultAvail = useMemo(() => VaultPull.isAvailable(), []);
  const syncFromAppVault = async () => {
    if (vaultBusy) return;
    setVaultBusy(true);
    try {
      const res = await VaultPull.hydrate({
        force: true,
        writeSettings: async (patch) => {
          for (const k of Object.keys(patch)) await SettingsStore.set(k, patch[k]);
          return true;
        },
      });
      if (res && res.hydrated) {
        showToast(t('options_vault_sync_done', '已从大肚猴 App 同步引擎配置'));
        paintGrant({ force: true }).catch(() => {});
      } else {
        showToast(t('options_vault_sync_empty', '大肚猴 App 侧尚无可用引擎配置，请先打开 App 登录'));
      }
    } finally {
      setVaultBusy(false);
    }
  };

  // ── 来源治理 ──
  const [sourcesOpen, setSourcesOpen] = useState(false);

  // ── refs ──
  const bootSnapRef = useRef(null);
  const quickShowsRef = useRef(null);
  const engineSetSentRef = useRef('');
  const settingsOpenSentRef = useRef(false);
  const toastTimer = useRef(null);
  const inputTimer = useRef(null);
  const pendingPatch = useRef({});
  const chatClearedRef = useRef(false);
  const ttsClearedRef = useRef(false);
  const notesClearedRef = useRef(false);
  const sttClearedRef = useRef(false);
  const chatModelClearedRef = useRef(false);
  const ttsModelClearedRef = useRef(false);
  const notesModelClearedRef = useRef(false);
  const sttModelClearedRef = useRef(false);
  const grantBusyRef = useRef(false);
  const grantUnavailableRef = useRef(false);
  const busyIds = useRef(new Set());

  // 孤岛容器
  const engineCoreRef = useRef(null);
  const ttsCoreRef = useRef(null);
  const notesCoreRef = useRef(null);
  const sttCoreRef = useRef(null);
  const extrasRef = useRef(null);
  const apiHintElRef = useRef(null);
  const chatCoreRef = useRef(null);
  const ttsCoreHandleRef = useRef(null);
  const notesCoreHandleRef = useRef(null);
  const sttCoreHandleRef = useRef(null);
  const quickRef = useRef(null);
  const quickMountedRef = useRef(false);
  const learnLangsRef = useRef(null);
  const sourcesRef = useRef(null);
  const codeInputRef = useRef(null);
  const emailInputRef = useRef(null);
  const dailyNewRef = useRef(null);

  const sRef = useRef(s);
  sRef.current = s;
  const detailRef = useRef(detail);
  detailRef.current = detail;
  const quickAvailRef = useRef(quickAvail);
  quickAvailRef.current = quickAvail;
  const tRef = useRef(t);
  tRef.current = t;

  const ready = status !== 'loading' || initTimedOut;
  const T = (k, fb) => (ready ? t(k, fb) : '');

  // ── 基础动作 ────────────────────────────────────────────────────────────────
  const goPage = (id) => {
    try { if (typeof LearnTTS !== 'undefined' && LearnTTS.stop) LearnTTS.stop(); } catch (_) {}
    pageRef.current = id;
    setPage(id);
    try { if (typeof window !== 'undefined' && window.scrollTo) window.scrollTo(0, 0); } catch (_) {}
  };

  const showToast = (msg, duration) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToastMsg(msg || '');
    toastTimer.current = setTimeout(() => setToastMsg(''), duration || 2500);
  };

  const isBusy = (id) => busyIds.current.has(id);
  const withBusy = async (id, fn) => {
    if (busyIds.current.has(id)) return undefined;
    busyIds.current.add(id);
    setBusyTick((x) => x + 1);
    try { return await fn(); }
    finally { busyIds.current.delete(id); setBusyTick((x) => x + 1); }
  };

  const maybeTrackEngineSet = () => {
    if (typeof MTTelemetry === 'undefined' || typeof EngineState === 'undefined') return;
    try {
      const st = {
        provider: SettingsStore.get('provider'),
        apiKey: SettingsStore.get('apiKey'),
        engineChosen: !!SettingsStore.get('engineChosen'),
      };
      if (EngineState.needsSetup(st)) return;
      const id = EngineState.resolve(st.provider);
      if (!id || id === engineSetSentRef.current) return;
      engineSetSentRef.current = id;
      MTTelemetry.track('engine_set', { provider: String(id) });
    } catch (_) {}
  };

  const saveNow = async () => {
    clearTimeout(inputTimer.current);
    const patch = {};
    if (pendingPatch.current && Object.keys(pendingPatch.current).length) {
      Object.assign(patch, pendingPatch.current);
      pendingPatch.current = {};
    }
    Object.assign(patch, readAdvancedDraft());
    patch.learnDailyNew = dailyNewClamp(dailyNewRef.current ? dailyNewRef.current.value : '', LearnScheduler.DEFAULTS.dailyNew);
    const filtered = {};
    for (const k of SAVE_KEYS) if (k in patch) filtered[k] = patch[k];
    if (Object.keys(filtered).length) await setManyOrThrow(SettingsStore, filtered);
    maybeTrackEngineSet();
  };

  // ── 派生（全部从 store 快照来）──────────────────────────────────────────────
  const prov = EngineState.byId(s.provider) ? s.provider : EngineState.defaultId();
  const engineChosen = !!s.engineChosen;
  const effTextColor = s.textColor || Registry.palette().textColor || '';
  const effYtTextColor = s.ytTextColor || Registry.palette().ytTextColor || '';
  const apiHintText = apiHintStr(prov, t, (id) => EngineState.byId(id));
  const ttsEngineById = (id) => Registry.ttsEngines().find((e) => e.id === id) || null;
  const ttsEntry = ttsEngineById(s.ttsEngine);
  const ttsEngineHint = (ttsEntry && ttsEntry.hintKey) ? t(ttsEntry.hintKey, '') : '';
  const ttsEngineDeprecated = !!(ttsEntry && ttsEntry.deprecated);
  const sttEntry = Registry.sttEngines().find((x) => x.id === s.sttEngine) || null;
  const sttEngineHint = (sttEntry && sttEntry.hintKey && sttEntry.hintKey !== 'stt_hint') ? t(sttEntry.hintKey, '') : '';
  const sttEngineDeprecated = !!(sttEntry && sttEntry.deprecated);
  const notesVisible = !!s.notesProvider;

  const followCode = resolveFollowTarget();
  const followName = TARGET_ENDONYMS[followCode] || followCode;
  const followLabel = T('target_lang_follow', '跟随界面语言（{lang}）').replace('{lang}', followName);
  const hasExplicitTarget = ready && SettingsStore.has('targetLang');
  const targetLangValue = hasExplicitTarget ? (s.targetLang || '') : '';
  const effectiveTargetLang = targetLangValue || followCode;

  const needsSetup = EngineState.needsSetup({ provider: prov, apiKey: s.apiKey, engineChosen });
  let setupNote = '';
  if (bootErr) {
    setupNote = T('options_init_failed', '设置页没能加载完（{err}）。请重新打开这个页面；若仍然如此，请把这条信息反馈给我们。')
      .replace('{err}', bootErr);
  } else if (readFailed) {
    setupNote = T('settings_read_failed', '读不到已保存的设置，下面显示的是默认值——请不要在此保存，否则会覆盖掉你原来的配置。（{why}）')
      .replace('{why}', readFailWhy || '');
  } else if (needsSetup && !Registry.hostedOnly()) {
    setupNote = EngineState.needsKey({ provider: prov, apiKey: s.apiKey })
      ? T('setup_need_key', '这个引擎需要 API Key。填入下面的 Key 之后翻译才会工作。')
      : T('setup_not_configured', '还没配过翻译引擎。用上面的一键配置，或切到「分项」里选一个引擎并填上 Key。');
  }
  const setupNoteShown = !!setupNote;

  const hostedQuotaPool = Registry.hostedOnly()
    ? LearnGrant.resolveQuotaPoolState(grantState && grantState.balance)
    : null;
  const hostedTierLabel = hostedQuotaPool && hostedQuotaPool.isPro
    ? (hostedQuotaPool.planTier === 'pro_yearly'
      ? T('quota_tier_pro_yearly', '畅享年卡')
      : T('quota_tier_pro_monthly', '畅享月卡'))
    : '';
  const engineSummary = EngineFields.engineSummaryStatus(s, {
    t,
    lastTestFailed,
    grantActive,
    grantLeftUsd: LearnGrant.leftUsd(grantState && grantState.balance),
    grantPct: hostedQuotaPool && hostedQuotaPool.effectiveLimitUsd > 0
      ? hostedQuotaPool.remainingPct
      : null,
    grantLabel: hostedTierLabel,
    quickRep: ready ? QuickSetup.represents(s) : null,
    needsSetup,
  });

  // ── 语音缓存行 ──────────────────────────────────────────────────────────────
  const refreshTtsCache = async () => {
    try {
      const st = await LearnStore.audioStats();
      const e = ttsEngineById(SettingsStore.get('ttsEngine'));
      if (e && !e.returnsAudio) { setTtsCacheLine(t('tts_cache_na', '设备内置语音不产生缓存')); return; }
      setTtsCacheLine(st.count
        ? t('tts_cache', '语音缓存 {n} 条 · 约 {mb} MB（上限 {cap} MB）')
          .replace('{n}', String(st.count))
          .replace('{mb}', String(Math.max(1, Math.round(st.bytes / 1048576))))
          .replace('{cap}', String(Math.round(LearnStore.MAX_AUDIO_BYTES / 1048576)))
        : t('tts_cache_empty', '语音缓存为空'));
    } catch (_) { setTtsCacheLine(''); }
  };

  // ── 免费额度（共享 <GrantCard /> + Wave 0B 选项 1）─────────────────────────
  const lastQuotaRefreshRef = useRef(0);
  const paintGrant = async ({ force = false } = {}) => {
    const gs = LearnGrant.enabled() ? await LearnAuth.currentStable() : null;
    const rd = await PageSettings.read(READ_KEYS);
    const cur = (rd && rd.data) || {};
    let marks = {};
    try {
      marks = await new Promise((res) => chrome.storage.local.get(['grant', 'grantTail', 'grantBalance'], (v) => res(v || {})));
    } catch (_) {}
    const merged = Object.assign({}, cur, marks);
    const now = Date.now();
    const shouldFetch = force || !marks.grantBalance || (now - lastQuotaRefreshRef.current > 30000);
    if (shouldFetch) {
      lastQuotaRefreshRef.current = now;
      try {
        const q = await Quota.refresh({ settings: merged, force });
        if (q && q.balance) { marks.grantBalance = q.balance; merged.grantBalance = q.balance; }
      } catch (_) {}
    }
    const st = LearnGrant.status(merged, { signedIn: !!gs, unavailable: grantUnavailableRef.current });
    const cardOpts = {
      t: tRef.current,
      flavor: Registry.flavor(),
      keyUrl: (Registry.providers().find((x) => x.keyUrl) || {}).keyUrl || '',
      balance: marks.grantBalance || null,
    };
    const card = LearnGrant.cardFor(st, cardOpts) || LearnGrant.officialCard(cardOpts);
    const cardHidden = !card;
    setGrantState({ status: st, card: card || null, balance: marks.grantBalance || null });
    setGrantActive(!!(LearnGrant.enabled() && LearnGrant.activeIn && LearnGrant.activeIn(merged, 'chat')));
    setGrantCardHidden(cardHidden);
    setGrantSumHidden(cardHidden || !marks.grantTail);
  };

  const refreshQuota = async () => {
    if (grantBusyRef.current) return;
    grantBusyRef.current = true;
    try { await paintGrant({ force: true }); }
    finally { grantBusyRef.current = false; }
  };

  const applyQuickSetup = async (plan) => {
    setLastTestFailed(false);
    await saveNow();
    const w = plan.writes || {};
    const patch = {};
    for (const k of SAVE_KEYS) if (k in w) patch[k] = w[k];
    if (Object.keys(patch).length) await setManyOrThrow(SettingsStore, patch);
    const flow = {};
    for (const k of ['apiKeyOwner', 'ttsKeyOwner', 'sttKeyOwner', 'notesKeyOwner']) {
      if (plan.marks && k in plan.marks) flow[k] = plan.marks[k];
    }
    if (Object.keys(flow).length) await setManyOrThrow(SettingsStore, flow);
    setApplyEpoch((e) => e + 1);
    try { await paintGrant(); } catch (_) {}
    maybeTrackEngineSet();
  };

  const grantAction = async (id) => {
    if (id === 'byo') {
      flushSync(() => {
        pageRef.current = 'sec-engines';
        setPage('sec-engines');
        setKeyMode(true);
        if (quickAvailRef.current) setDetailState(false);
        else setDetailState(true);
      });
      const targetEl = document.getElementById(quickAvailRef.current ? 'quick-setup' : 'api-key');
      if (targetEl) {
        try { targetEl.scrollIntoView({ block: 'center' }); } catch (_) {}
        const inp = targetEl.tagName === 'INPUT' ? targetEl : targetEl.querySelector('input');
        if (inp) { try { inp.focus({ preventScroll: true }); } catch (_) { inp.focus(); } }
      }
      return;
    }
    if (id === 'community') { window.open(MTFeedback.discussUrl(), '_blank', 'noopener'); return; }
    if (id === 'refresh') { await refreshQuota(); return; }
    if (id === 'signin') {
      flushSync(() => { pageRef.current = 'sec-account'; setPage('sec-account'); });
      const sec = document.getElementById('sync-section');
      if (sec && !sec.hidden) {
        try { sec.scrollIntoView({ block: 'start' }); } catch (_) { sec.scrollIntoView(); }
        const a = document.getElementById('btn-sync-apple');
        const f = a && !a.hidden ? a : document.getElementById('btn-sync-email');
        if (f) { try { f.focus({ preventScroll: true }); } catch (_) { f.focus(); } }
      }
      return;
    }
    if (id !== 'claim' && id !== 'restore') return;

    if (id === 'restore') {
      const okGo = await LearnDialog.confirm(t('grant_restore_confirm', '改回免费额度会替换掉你现在填的 key。要继续吗？'));
      if (!okGo) return;
    }

    grantBusyRef.current = true;
    await paintGrant();
    try {
      // BEL-271：复用共享 claimWithRetry（可重试瞬时错误退避重试，池空/4xx 立即止损）。
      const claimed = await LearnGrant.claimWithRetry({ path: 'manual' });
      const rd = await PageSettings.read(READ_KEYS);
      if (!rd || !rd.ok) throw Object.assign(new Error(rd && rd.error || 'settings_unreadable'), { code: 'storage' });
      const cur = rd.data || {};
      const plan = LearnGrant.plan(claimed, cur, window, { overwrite: id === 'restore' || Registry.hostedOnly() });
      await applyQuickSetup(plan);
      try { chrome.storage.local.set(plan.marks); } catch (_) {}
      showToast(LearnGrant.toastKey(plan) === 'grant_claimed_toast'
        ? t('grant_claimed_toast', '免费额度已配好')
        : t('grant_claimed_kept_toast', '免费额度已领到。你自己的 key 保留着 —— 想换用额度，点「改回免费额度」。'));
    } catch (e) {
      const fail = LearnGrant.grantFailureView(e, t);
      if (fail.poolEmpty) grantUnavailableRef.current = true;
      showToast(fail.copy);
    } finally {
      grantBusyRef.current = false;
      await paintGrant();
    }
  };

  // 登录即自动领取（两闸 + overwrite:false + 一次会话只试一次）。
  const autoClaimRef = useRef(false);
  const lastUserIdRef = useRef('');
  const accountEpochRef = useRef(0);
  const autoClaimGrant = async () => {
    if (autoClaimRef.current) return;
    autoClaimRef.current = true;
    const myEpoch = accountEpochRef.current;
    try {
      if (!LearnGrant.enabled()) return;
      const rd = await PageSettings.read(READ_KEYS);
      if (!rd || !rd.ok || myEpoch !== accountEpochRef.current) return;
      const cur = rd.data || {};
      let marks = {};
      try {
        marks = await new Promise((res) => chrome.storage.local.get(['grantTail'], (v) => res(v || {})));
      } catch (_) {}
      const curWithTail = Object.assign({}, cur, marks);
      if (LearnGrant.active(curWithTail)) return;
      const claimed = await LearnGrant.claimWithRetry({ path: 'auto' });
      if (myEpoch !== accountEpochRef.current) return;
      const plan = LearnGrant.plan(claimed, curWithTail, window, { overwrite: false });
      await applyQuickSetup(plan);
      if (myEpoch !== accountEpochRef.current) return;
      try { chrome.storage.local.set(plan.marks); } catch (_) {}
      await paintGrant();
    } catch (_) {}
  };

  // ── 同步（可选）────────────────────────────────────────────────────────────
  const refreshSyncUI = async () => {
    const gs = await LearnAuth.currentStable();
    const nextUid = (gs && gs.userId) || '';
    if (detectAccountSwitch(lastUserIdRef.current, nextUid)) {
      accountEpochRef.current += 1;
      autoClaimRef.current = false;
      await clearGrantAfterDelete({
        storage: chrome.storage.local,
        LearnGrant,
        Quota,
        LearnSync: null,
      });
      setApplyEpoch((x) => x + 1);
    }
    if (nextUid) lastUserIdRef.current = nextUid;
    try { await paintGrant(); } catch (_) {}
    try { await LearnAuth.bindCorpus(gs); } catch (_) {}
    setSess(gs);
    setCorpusTick((x) => x + 1);
    if (!gs) {
      if (LearnAuth.lastLoadError()) {
        setSyncMsg(t('sync_status_storage_error', '读不到登录状态（存储读取失败），稍后自动重试 —— 这不代表已退出登录。'));
      }
      return;
    }
    setWhoLine(t('sync_signed_in', '已登录：{email}').replace('{email}', LearnAuth.displayName(gs)));
    setNextAppLine(t('sync_next_app',
      '接下来：在 iPhone / Mac 的 App 里用同一个邮箱（{email}）登录，这些卡才会出现在那边。')
      .replace('{email}', LearnAuth.displayName(gs)));
    setAppUid(gs.userId || '');
    autoClaimGrant().catch(() => {});
  };

  const runSync = async () => {
    await withBusy('btn-sync-now', async () => {
      setSyncMsg(t('sync_running', '同步中…'));
      try {
        const r = await LearnSync.sync(Date.now());
        if (r.pulled.needsUpgrade) {
          setSyncMsg(t('sync_err_upgrade', '云端有这个版本还读不了的内容（可能来自更新版本的扩展）。请升级扩展后再同步——那些内容没有丢，只是暂时读不了。'));
        } else {
          setSyncMsg(t('sync_done', '同步完成 · 收到 {in} 张 · 上传 {out} 张')
            .replace('{in}', String(r.pulled.cards)).replace('{out}', String((r.pushed && r.pushed.pushed) || 0)));
        }
        setCorpusTick((x) => x + 1);
        await refreshSyncUI();
      } catch (e) { setSyncMsg(syncErrorText(e, t)); }
    });
  };

  const tryPastedTicket = async (raw) => {
    const m = /^([A-Za-z0-9_.\-]+)\.([A-Za-z0-9_\-]+)$/.exec(String(raw || '').trim());
    if (!m) return false;
    setSyncMsg(t('sync_verifying', '验证中…'));
    try {
      await LearnAuth.completeProviderSignIn({ code: m[1], state: m[2] });
      await refreshSyncUI();
      setSyncMsg(t('sync_signed_in_now', '已登录。第一次同步可能要几秒。'));
      await runSync();
    } catch (e) { setSyncMsg(syncErrorText(e, t)); }
    return true;
  };

  const btnSyncCode = async () => {
    await withBusy('btn-sync-code', async () => {
      const who = String(emailVal || '').trim();
      if (!who) {
        setSyncMsg(t('sync_need_id_dyn', '先填{what}').replace('{what}', PHONE_OTP ? T('sync_email_or_phone', '邮箱或手机号') : T('sync_email', '邮箱')));
        return;
      }
      setSyncMsg(t('sync_sending', '发送中…'));
      try {
        const r = await LearnAuth.signIn(who);
        setCodeStep(true);
        if (codeInputRef.current) { try { codeInputRef.current.focus(); } catch (_) {} }
        setSyncMsg(r.via === 'phone'
          ? t('sync_code_sent_sms', '验证码已发到 {who} 的短信，填在下面。').replace('{who}', who)
          : t('sync_code_sent', '验证码已发到 {email}，填在下面。').replace('{email}', who));
      } catch (e) { setSyncMsg(syncErrorText(e, t)); }
    });
  };

  const btnSyncVerify = async () => {
    await withBusy('btn-sync-verify', async () => {
      if (await tryPastedTicket(codeVal)) { setCodeVal(''); return; }
      setSyncMsg(t('sync_verifying', '验证中…'));
      try {
        await LearnAuth.verify(String(emailVal || '').trim(), String(codeVal || '').trim());
        setCodeVal('');
        setCodeStep(false);
        await refreshSyncUI();
        setSyncMsg(t('sync_signed_in_now', '已登录。第一次同步可能要几秒。'));
        await runSync();
      } catch (e) {
        setSyncMsg(e && e.status === 403 || e && e.status === 401
          ? t('sync_bad_code', '验证码不对或已过期，重新发一个。')
          : syncErrorText(e, t));
      }
    });
  };

  const btnSyncOut = async () => {
    await withBusy('btn-sync-out', async () => {
      const cur = await new Promise((res) => chrome.storage.local.get(['apiKey', 'ttsApiKey', 'sttApiKey', 'grantTail'], (v) => res(v || {})));
      if (LearnGrant.active(cur)) {
        const go = await LearnDialog.confirm(t('grant_signout_confirm', '退出登录后免费额度会停用（余额保留，再登录就回来）。要退出吗？'), { ok: t('sync_signout', '退出登录') });
        if (!go) return;
      }
      accountEpochRef.current += 1;
      await LearnAuth.signOut();
      const plan = LearnGrant.clearOnSignOut(cur);
      await clearGrantAfterSignOut({
        storage: chrome.storage.local,
        LearnGrant,
        plan,
        Quota,
        LearnSync,
      });
      try { Quota.clear(); } catch (_) {}
      autoClaimRef.current = false;
      setApplyEpoch((x) => x + 1);
      await refreshSyncUI();
      setSyncMsg(t('sync_signed_out', '已退出登录。本机的学习库原样保留。'));
    });
  };

  const btnSyncDelete = async () => {
    await withBusy('btn-sync-delete', async () => {
      if (!(await LearnDialog.confirm(t('sync_delete_confirm', '删除云端数据与账号？服务器上的所有内容与这个账号都会被删除，无法恢复。本机的学习库会保留。'), { danger: true }))) return;
      setSyncMsg(t('sync_deleting', '删除中…'));
      try {
        const r = await LearnAuth.deleteAccount();
        accountEpochRef.current += 1;
        await clearGrantAfterDelete({
          storage: chrome.storage.local,
          LearnGrant,
          Quota,
          LearnSync,
        });
        autoClaimRef.current = false;
        lastUserIdRef.current = '';
        setApplyEpoch((x) => x + 1);
        await refreshSyncUI();
        setSyncMsg(r.account
          ? t('sync_deleted', '云端数据与账号都已删除。本机的学习库保留。')
          : t('sync_deleted_partial', '云端数据已删除，但账号没能删掉（{why}）。可以重试或联系我们。')
            .replace('{why}', String(r.reason || '')));
      } catch (e) { setSyncMsg(syncErrorText(e, t)); }
    });
  };

  // ── 来源治理 ────────────────────────────────────────────────────────────────
  const writeRules = async (mutate) => {
    const base = sRef.current.learnRules || null;
    const next = LearnRules.withUpdate(base, mutate(base || { v: 1, block: [], langs: null }));
    await SettingsStore.set('learnRules', next);
    sRef.current = Object.assign({}, sRef.current, { learnRules: next });
    renderGovernance();
    if (BE && BE.enabled) {
      LearnSync.autoSync(Date.now(), { force: true }).then((r) => {
        if (r) setCorpusTick((x) => x + 1);
      }).catch(() => {});
    }
  };

  const renderLangChipsUI = () => {
    const box = learnLangsRef.current;
    if (!box) return;
    const rules = sRef.current.learnRules || null;
    SourcesView.renderLangChips(box, {
      registry: Registry.langs(),
      langs: rules && rules.langs,
      t: tRef.current,
      onChange: (langs) => writeRules(() => ({ langs }))
        .then(() => showToast(t('toast_saved', '已保存'))),
    });
  };

  const renderSourcesManager = async () => {
    const box = sourcesRef.current;
    if (!box || !sourcesOpen) return;
    let items = []; let sources = [];
    try {
      [items, sources] = await Promise.all([LearnStore.allItems(), LearnStore.allSources()]);
    } catch (_) {}
    SourcesView.render(box, {
      items, sources, rules: sRef.current.learnRules || null, t: tRef.current,
      onDelete: async ({ host, itemIds, sourceIds }) => {
        if (!itemIds.length) { showToast(t('learn_delete_none', '这个来源已没有可删的卡')); return; }
        if (!(await LearnDialog.confirm(t('learn_delete_confirm', '删除 {host} 的 {n} 张卡？会同步到所有设备，不可恢复。')
          .replace('{host}', host).replace('{n}', String(itemIds.length)), { danger: true }))) return;
        try {
          for (const sid of (sourceIds || [])) {
            if (/^doc:/.test(sid) && typeof DocStore !== 'undefined') { try { await DocStore.remove(sid.slice(4)); } catch (_) {} }
          }
          const n = await LearnStore.deleteItems(itemIds, Date.now());
          await LearnStore.deleteSourcesIfOrphan(sourceIds);
          showToast(t('learn_delete_done', '已删除 {n} 张卡').replace('{n}', String(n)));
        } catch (_) { showToast(t('toast_learn_clear_failed', '清空失败')); }
        renderSourcesManager();
        setCorpusTick((x) => x + 1);
        if (BE && BE.enabled) LearnSync.autoSync(Date.now(), { force: true }).catch(() => {});
      },
      onBlock: (p) => writeRules((r) => ({
        block: (r.block || []).indexOf(p) >= 0 ? r.block : (r.block || []).concat([p]),
      })),
      onUnblock: (p) => writeRules((r) => ({ block: (r.block || []).filter((x) => x !== p) })),
      onAddRule: (p) => writeRules((r) => ({
        block: (r.block || []).indexOf(p) >= 0 ? r.block : (r.block || []).concat([p]),
      })),
      onInvalidRule: () => showToast(t('learn_block_invalid', '规则格式不对')),
    });
  };

  const renderGovernance = () => {
    renderLangChipsUI();
    renderSourcesManager();
  };

  // ── 孤岛：四个引擎槽 + 委托监听 ────────────────────────────────────────────
  const onIslInput = (e) => {
    const key = INPUT_KEYS[e.target.id];
    if (!key) return;
    if (key === 'apiKey' || key === 'apiBaseUrl' || key === 'apiModel') setLastTestFailed(false);
    const value = String(e.target.value || '').trim();
    const owner = keyOwnerFor(key, value, currentVendorFor(key));
    if (owner === null) {
      showToast(t('grant_manual_paste_blocked', '免费额度令牌由系统自动发放，不能手填到这里；请改用「一键」里的免费额度，或填入自己的 API Key。'), 3400);
      return;
    }
    pendingPatch.current = Object.assign({}, pendingPatch.current, { [key]: value }, owner);
    clearTimeout(inputTimer.current);
    inputTimer.current = setTimeout(() => {
      const p = pendingPatch.current;
      pendingPatch.current = {};
      if (Object.keys(p).length) SettingsStore.setMany(p);
    }, 500);
  };

  const flushPending = async () => {
    clearTimeout(inputTimer.current);
    const p = pendingPatch.current;
    pendingPatch.current = {};
    if (Object.keys(p).length) await SettingsStore.setMany(p);
  };

  const onProviderChange = async (el) => {
    setLastTestFailed(false);
    await flushPending();
    const cleared = chatClearedRef.current;
    chatClearedRef.current = false;
    const clearedModel = chatModelClearedRef.current;
    chatModelClearedRef.current = false;
    await SettingsStore.set('engineChosen', 1);
    const patch = { provider: el.value };
    if (cleared || clearedModel) patch.apiBaseUrl = '';
    if (clearedModel) patch.apiModel = '';
    await SettingsStore.setMany(patch);
    if (chatCoreRef.current) chatCoreRef.current.paint();
    maybeTrackEngineSet();
    showToast(cleared ? t('toast_endpoint_cleared', '换引擎了，接口地址已清空')
      : t('toast_provider_saved', '翻译引擎已保存'));
  };

  const onTtsEngineChange = async (el) => {
    await flushPending();
    const cleared = ttsClearedRef.current;
    ttsClearedRef.current = false;
    const clearedModel = ttsModelClearedRef.current;
    ttsModelClearedRef.current = false;
    const patch = { ttsEngine: el.value, ttsVoice: '' };
    if (cleared || clearedModel) patch.ttsBaseUrl = '';
    if (clearedModel) patch.ttsModel = '';
    // 选定朗读引擎时若语音关闭则默认开启「辅助朗读」，避免配完仍静默无声。
    if (el.value && (sRef.current.ttsMode || 'off') === 'off') patch.ttsMode = 'assist';
    await SettingsStore.setMany(patch);
    if (ttsCoreHandleRef.current) ttsCoreHandleRef.current.paint();
    showToast(cleared ? t('toast_endpoint_cleared', '换引擎了，接口地址已清空') : t('toast_saved', '已保存'));
  };

  const onGroupEngineChange = async (group, el) => {
    await flushPending();
    const clearedRef = group === 'notes' ? notesClearedRef : sttClearedRef;
    const cleared = clearedRef.current;
    clearedRef.current = false;
    const modelClearedRef = group === 'notes' ? notesModelClearedRef : sttModelClearedRef;
    const clearedModel = modelClearedRef.current;
    modelClearedRef.current = false;
    const engineKey = group === 'notes' ? 'notesProvider' : 'sttEngine';
    const baseKey = group === 'notes' ? 'notesBaseUrl' : 'sttBaseUrl';
    const modelKey = group === 'notes' ? 'notesModel' : 'sttModel';
    const patch = { [engineKey]: el.value };
    if (cleared || clearedModel) patch[baseKey] = '';
    if (clearedModel) patch[modelKey] = '';
    await SettingsStore.setMany(patch);
    if (group === 'notes' && notesCoreHandleRef.current) notesCoreHandleRef.current.paint();
    if (group === 'stt' && sttCoreHandleRef.current) sttCoreHandleRef.current.paint();
    showToast(cleared ? t('toast_endpoint_cleared', '换引擎了，接口地址已清空') : t('toast_saved', '已保存'));
  };

  const onIslChange = async (e) => {
    const el = e.target;
    const id = el.id;
    if (id === 'provider') { await onProviderChange(el); return; }
    if (id === 'tts-engine') { await onTtsEngineChange(el); return; }
    if (id === 'notes-provider') { await onGroupEngineChange('notes', el); return; }
    if (id === 'stt-engine') { await onGroupEngineChange('stt', el); return; }
    const key = INPUT_KEYS[id];
    if (!key) return;
    if (key === 'apiKey' || key === 'apiBaseUrl' || key === 'apiModel') setLastTestFailed(false);
    await flushPending();
    const value = String(el.value || '').trim();
    try {
      const owner = await saveKeyField(SettingsStore, key, value, currentVendorFor(key));
      if (owner === null) {
        el.value = SettingsStore.get(key) || '';
        showToast(t('grant_manual_paste_blocked', '免费额度令牌由系统自动发放，不能手填到这里；请改用「一键」里的免费额度，或填入自己的 API Key。'), 3400);
        return;
      }
      const hMap = { apiKey: chatCoreRef, ttsApiKey: ttsCoreHandleRef, notesApiKey: notesCoreHandleRef, sttApiKey: sttCoreHandleRef };
      const h = hMap[key] && hMap[key].current;
      if (h && h.setKeyOwner) h.setKeyOwner(owner, value);
    } catch (_) {
      showToast(t('toast_save_failed', '保存失败，请再试一次'));
      return;
    }
    const toast = changeToastFor(id, t);
    if (toast) showToast(toast);
  };

  const [applyEpoch, setApplyEpoch] = useState(0);
  useLayoutEffect(() => {
    if (!ready) return undefined;
    const containers = [
      [engineCoreRef, 'chat', null],
      [ttsCoreRef, 'tts', null],
      [notesCoreRef, 'notes', () => LearnNotes.chatEngines()],
      [sttCoreRef, 'stt', null],
    ];
    const values = readSnapshot(READ_KEYS);
    const disposers = [];
    for (const [ref, slot, entriesFn] of containers) {
      const box = ref.current;
      if (!box) continue;
      box.textContent = '';
      const handle = renderEngineFields(box, {
        slot, t, head: false, eye: true, values,
        entries: entriesFn ? entriesFn() : undefined,
        onChange: (patch) => {
          const flag = slot === 'chat' ? chatClearedRef : slot === 'tts' ? ttsClearedRef
            : slot === 'notes' ? notesClearedRef : sttClearedRef;
          const mFlag = slot === 'chat' ? chatModelClearedRef : slot === 'tts' ? ttsModelClearedRef
            : slot === 'notes' ? notesModelClearedRef : sttModelClearedRef;
          if (patch && patch._clearedBase) flag.current = true;
          if (patch && (patch._clearedModel || patch._switchedEngine)) mFlag.current = true;
        },
      });
      if (slot === 'chat') {
        chatCoreRef.current = handle;
        const src = extrasRef.current;
        if (src && handle.rows) {
          const hintPs = src.querySelectorAll('p.hint');
          const apiHintEl = hintPs[0] ? hintPs[0].cloneNode(true) : null;
          const baseHint = hintPs[1] ? hintPs[1].cloneNode(true) : null;
          const modelHint = hintPs[2] ? hintPs[2].cloneNode(true) : null;
          if (apiHintEl) {
            apiHintEl.textContent = apiHintStr(SettingsStore.get('provider'), t, (x) => EngineState.byId(x));
            apiHintElRef.current = apiHintEl;
            handle.rows.key.row.append(apiHintEl);
          }
          if (baseHint) handle.rows.baseUrl.row.append(baseHint);
          if (modelHint) handle.rows.model.row.append(modelHint);
          const noBaseHint = document.createElement('p');
          noBaseHint.id = 'no-base-hint';
          noBaseHint.className = 'hint no-base-hint';
          noBaseHint.textContent = t('no_base_field_hint', '还没填地址：这个引擎必须先有服务地址才会工作。地址要带协议和路径，例如 https://your-host/v1');
          noBaseHint.hidden = true;
          handle.rows.baseUrl.row.insertBefore(noBaseHint, handle.rows.baseUrl.inputRow.nextSibling);
        }
      }
      if (slot === 'tts') ttsCoreHandleRef.current = handle;
      if (slot === 'notes') notesCoreHandleRef.current = handle;
      if (slot === 'stt') sttCoreHandleRef.current = handle;
      box.addEventListener('input', onIslInput);
      box.addEventListener('change', onIslChange);
      disposers.push(() => {
        box.removeEventListener('input', onIslInput);
        box.removeEventListener('change', onIslChange);
      });
    }
    return () => { for (const d of disposers) d(); };
  }, [ready, uiLangNow, applyEpoch]); // eslint-disable-line react-hooks/exhaustive-deps

  // BEL-274：把 #engine-base / #engine-balance / #engine-streak 的界面状态落到卡里。
  useEffect(() => {
    const input = document.getElementById('api-base-url');
    const hint = document.getElementById('no-base-hint');
    const isBase = engineState === 'base';
    if (input) input.classList.toggle('no-base-missing', isBase);
    if (hint) hint.hidden = !isBase;

    let clearBase = null;
    if (input && isBase) {
      clearBase = () => {
        input.classList.remove('no-base-missing');
        if (hint) hint.hidden = true;
      };
      input.addEventListener('input', clearBase);
    }

    const old = document.getElementById('engine-notice');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    const kind = engineState;
    if (kind !== 'balance' && kind !== 'streak') {
      return () => { if (input && clearBase) input.removeEventListener('input', clearBase); };
    }
    const handle = chatCoreRef.current;
    if (!handle || !handle.rows || !handle.rows.key) {
      return () => { if (input && clearBase) input.removeEventListener('input', clearBase); };
    }
    const box = document.createElement('div');
    box.id = 'engine-notice';
    box.className = 'engine-notice';
    box.setAttribute('role', 'alert');
    const title = document.createElement('p');
    title.className = 'engine-notice-title';
    const body = document.createElement('p');
    body.className = 'engine-notice-body';
    const row = document.createElement('div');
    row.className = 'engine-notice-actions';
    const primary = document.createElement('button');
    primary.type = 'button';
    primary.className = 'notice-primary';
    const secondary = document.createElement('button');
    secondary.type = 'button';
    secondary.className = 'notice-secondary';
    if (kind === 'balance') {
      title.textContent = t('fail_balance_title', '这个引擎的账户没有余额');
      body.textContent = t('fail_balance_next', '服务商回了 402：这把 Key 的账户没钱了。充值后点下面的「测试连接」；也可以换一把有余额的 Key，或者换引擎。');
      primary.textContent = t('fail_switch_engine', '换引擎');
      secondary.textContent = t('fail_fill_key', '填自己的 Key');
    } else {
      title.textContent = t('fail_streak_title', '连续 3 次都失败');
      body.textContent = t('fail_streak_next', '同一个引擎连续 3 次没成功，最近一次是 HTTP 429（限流）。多数时候是配置或限额的问题，换引擎更快；想再试一次也可以。');
      primary.textContent = t('fail_switch_engine', '换引擎');
      secondary.textContent = t('fail_retry', '重试');
    }
    primary.addEventListener('click', () => {
      const sel = document.getElementById('provider');
      if (!sel) return;
      try { sel.focus(); } catch (_) {}
      try { if (typeof sel.showPicker === 'function') sel.showPicker(); } catch (_) {}
    });
    secondary.addEventListener('click', () => {
      if (kind === 'balance') {
        const key = document.getElementById('api-key');
        if (key) { try { key.focus(); } catch (_) {} }
      } else {
        const test = document.getElementById('btn-test-provider');
        if (test) test.click();
      }
    });
    row.appendChild(primary);
    row.appendChild(secondary);
    box.appendChild(title);
    box.appendChild(body);
    box.appendChild(row);
    handle.rows.key.row.parentNode.insertBefore(box, handle.rows.key.row);
    return () => { if (input && clearBase) input.removeEventListener('input', clearBase); };
  }, [engineState, ready, uiLangNow, applyEpoch]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (apiHintElRef.current) apiHintElRef.current.textContent = apiHintText;
  }, [apiHintText]);

  // ── 一键卡孤岛（QuickSetup）────────────────────────────────────────────────
  useLayoutEffect(() => {
    if (!ready || !quickRef.current) return;
    const quickLang = uiLangNow || 'auto';
    if (quickMountedRef.current === quickLang) return;
    quickMountedRef.current = quickLang;
    const s0 = readSnapshot(READ_KEYS);
    quickRef.current.textContent = '';
    renderQuickSetup(quickRef.current, {
      t,
      readSettings: () => {
        if (typeof PageSettings !== 'undefined') return PageSettings.read(READ_KEYS);
        return new Promise((resolve) => {
          let settled = false;
          const done = (v) => { if (!settled) { settled = true; resolve(v); } };
          const timer = setTimeout(() => done({ ok: false, data: {} }), 3000);
          try {
            chrome.storage.local.get(READ_KEYS, (res) => {
              clearTimeout(timer);
              done({ ok: !!res, data: res || {} });
            });
          } catch (_) { clearTimeout(timer); done({ ok: false, data: {} }); }
        });
      },
      replaceKeyTail: () => new Promise((res) => chrome.storage.local.get(['grantTail'], (v) => res((v && v.grantTail) || ''))),
      prefill: typeof QuickSetup.prefill === 'function' ? QuickSetup.prefill(s0) : (quickShowsRef.current ? { host: quickShowsRef.current.host, key: s0.apiKey } : null),
      targetLang: s0.targetLang || resolveFollowTarget(),
      surface: 'ext_settings',
      disabled: readFailed,
      onApply: applyQuickSetup,
      showTry: true,
    });
    quickRef.current.hidden = detail || !quickAvail;
    if (Registry.hostedOnly()) {
      setQuickAvail(false);
      setDetailState(false);
      return;
    }
    if (!quickRef.current.children.length) {
      setQuickAvail(false);
      setDetailState(true);
      try { chrome.storage.local.set({ [DETAIL_KEY]: true }); } catch (_) {}
    }
  }); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (quickRef.current) quickRef.current.hidden = detail || !quickAvail;
  }, [detail, quickAvail]);

  // ── 额度卡刷新 ─────────────────────────────────────────────────────────────
  useLayoutEffect(() => {
    if (!ready) return;
    paintGrant().catch(() => {});
  }, [ready, uiLangNow]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onVis = () => { if (!document.hidden) paintGrant().catch(() => {}); };
    document.addEventListener('visibilitychange', onVis);
    return () => { try { document.removeEventListener('visibilitychange', onVis); } catch (_) {} };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── 依赖行 ─────────────────────────────────────────────────────────────────
  const depSettings = ready ? readSnapshot(READ_KEYS) : null;
  const depQuick = !!depSettings && !detail && !!QuickSetup.represents(depSettings);
  const goDeps = (slot) => {
    const targetPage = (slot === 'tts' || slot === 'stt') ? 'sec-langpacks' : 'sec-engines';
    // 只导航到目标页，不覆写持久化的 optDetailMode（仅在跳解析槽时本地揭开分项）。
    flushSync(() => {
      pageRef.current = targetPage;
      setPage(targetPage);
      if (slot === 'notes') setDetailState(true);
    });
    const el = document.getElementById(
      slot === 'notes' ? 'notes-provider' : slot === 'stt' ? 'stt-engine' : slot === 'tts' ? 'tts-engine' : 'provider',
    );
    if (!el) return;
    try { el.scrollIntoView({ block: 'center' }); } catch (_) {}
    try { el.focus({ preventScroll: true }); } catch (_) {}
  };

  // ── boot ───────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (settingsOpenSentRef.current) return;
    settingsOpenSentRef.current = true;
    try {
      if (typeof MTTelemetry !== 'undefined') MTTelemetry.track('settings_open', { surface: 'ext_settings' });
    } catch (_) {}
  }, []);

  useEffect(() => {
    let alive = true;
    SettingsStore.init(READ_KEYS).then((r) => {
      if (!alive) return;
      if (!r.ok) {
        setReadFailed(true);
        setReadFailWhy(r.error || '');
      }
    }).catch(() => {});
    const id = setTimeout(() => setInitTimedOut(true), 3000);
    return () => { alive = false; clearTimeout(id); };
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      for (let i = 0; i < 100 && SettingsStore.isReady() === false && !initTimedOut; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise((r) => setTimeout(r, 50));
      }
      if (!alive) return;
      const s0 = readSnapshot(READ_KEYS);
      if (typeof EngineState !== 'undefined' && EngineState.hostedSanitizePatch) {
        const cleanPatch = EngineState.hostedSanitizePatch(s0, {
          ttsEngines: Registry.ttsEngines(),
          sttEngines: Registry.sttEngines(),
        });
        if (Object.keys(cleanPatch).length) {
          await SettingsStore.setMany(cleanPatch);
          Object.assign(s0, cleanPatch);
          try { if (typeof RequestShape !== 'undefined' && RequestShape.refresh) RequestShape.refresh(); } catch (_) {}
        }
      }
      bootSnapRef.current = s0;
      quickShowsRef.current = QuickSetup.represents(s0);
      const cur = SettingsStore.get('provider');
      const provNow = EngineState.byId(cur) ? cur : EngineState.defaultId();
      if (provNow !== cur) await SettingsStore.set('provider', provNow);
      const ownerPatch = LearnGrant.migrateOwners(s0);
      if (Object.keys(ownerPatch).length) await SettingsStore.setMany(ownerPatch);

      let d = false;
      try {
        const r2 = await new Promise((res) => chrome.storage.local.get([DETAIL_KEY], (v) => res(v || {})));
        d = r2[DETAIL_KEY] === true;
      } catch (_) {}
      if (!quickShowsRef.current && String(s0.apiKey || '').trim() && !LearnGrant.activeIn(s0, 'chat')) d = true;
      if (!s0 || readFailed) d = true;
      if (Registry.hostedOnly()) d = false;
      setDetailState(d);

      try { setVersion('v' + chrome.runtime.getManifest().version); } catch (_) { setVersion(''); }
      const tb = Registry.telemetryEnabled();
      setTelAvail(tb);
      if (tb && typeof MTTelemetry !== 'undefined') {
        MTTelemetry.enabled().then((on) => { if (alive) setTelOn(!!on); }).catch(() => {});
      }
      try { setFbMail(MTFeedback.mailtoUrl('settings')); } catch (_) { setFbMail(''); }
      try { setFbDisc(MTFeedback.discussUrl()); } catch (_) { setFbDisc(''); }
      try { const u = MTFeedback.rateUrl(); if (u) setFbRate(u); } catch (_) {}
      try {
        const isFirefox = typeof browser !== 'undefined' && browser.runtime && browser.runtime.getBrowserInfo;
        if (!isFirefox && chrome.runtime.id && chrome.runtime.id !== MTFeedback.CWS_ID) setUnpacked(true);
      } catch (_) {}

      try { await LearnBackup.restoreIfEmpty(); } catch (_) {}
      try { LearnBackup.maybeRun(); } catch (_) {}
      setCorpusTick((x) => x + 1);
      refreshTtsCache();

      if (BE && BE.enabled) {
        LearnAuth.prepareProviderSignIn().then(() => { if (alive) setPrepOk(true); }).catch(() => {});
        LearnAuth.completeProviderSignIn().then(async (session) => {
          if (!session || !alive) return;
          await refreshSyncUI();
          setSyncMsg(tRef.current('sync_signed_in_now', '已登录。第一次同步可能要几秒。'));
          await runSync();
        }).catch((e) => {
          if (!alive) return;
          setSyncMsg(syncErrorText(e, tRef.current));
          LearnAuth.prepareProviderSignIn().catch(() => {});
        });
        refreshSyncUI();
        LearnSync.autoSync().then((r) => {
          if (r) { setCorpusTick((x) => x + 1); return refreshSyncUI(); }
          return null;
        }).catch(() => {});
      }

      const runAnchorJump = (hash) => {
        const target = ANCHORS[hash];
        if (!target) return;
        const jump = () => {
          flushSync(() => {
            if (target.page) { pageRef.current = target.page; setPage(target.page); }
            if (target.before === 'detail') setDetailState(true);
            if (target.before === 'quick' && quickAvailRef.current) setDetailState(false);
            if (target.engineState !== undefined) setEngineState(target.engineState);
          });
          const sec = document.getElementById(target.sec);
          if (!sec || sec.hidden) return;
          try { sec.scrollIntoView({ block: 'start' }); } catch (_) { sec.scrollIntoView(); }
          let el = null;
          try { el = target.focus(); } catch (_) {}
          if (el) { try { el.focus({ preventScroll: true }); } catch (_) { el.focus(); } }
          let row = null;
          try { row = target.flash && target.flash(); } catch (_) {}
          if (row) {
            row.classList.add('anchor-flash');
            setTimeout(() => row.classList.remove('anchor-flash'), 2600);
          }
        };
        try { requestAnimationFrame(() => requestAnimationFrame(jump)); } catch (_) { jump(); }
      };
      runAnchorJump(location.hash);
      window.addEventListener('hashchange', () => runAnchorJump(location.hash));

      try { if (typeof MTTelemetry !== 'undefined') MTTelemetry.init({ flushNow: true }); } catch (_) {}
    })().catch((e) => {
      try { console.error('[options] init failed:', e); } catch (_) {}
      if (alive) setBootErr(String((e && e.message) || e));
    });
    return () => { alive = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { PageText.setUiLang(s.uiLang); }, [s.uiLang]);
  useEffect(() => {
    const dt = t('options_title', '大肚猴翻译 · 设置');
    if (dt) document.title = dt;
    try { document.documentElement.lang = PageText.effectiveLocale().replace('_', '-'); } catch (_) {}
  }, [uiLangNow]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let alive = true;
    (async () => {
      const opts = [{ value: '', label: t('tts_voice_auto', '自动（按卡片语言挑选）') }];
      const e = ttsEngineById(SettingsStore.get('ttsEngine'));
      if (e && e.type === 'browser') {
        const voices = await LearnTTS.loadVoices();
        for (const v of (voices || [])) opts.push({ value: v.voiceURI, label: `${v.name} — ${v.lang}` });
      } else if (e && e.voices) {
        for (const v of e.voices) opts.push({ value: v, label: v });
      }
      if (!alive) return;
      setVoiceOpts(opts);
      const cur = SettingsStore.get('ttsVoice') || '';
      if (cur && !opts.some((o) => o.value === cur)) await SettingsStore.set('ttsVoice', '');
    })();
    return () => { alive = false; };
  }, [s.ttsEngine, voicesTick, uiLangNow]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const stopTts = () => { try { if (typeof LearnTTS !== 'undefined' && LearnTTS.stop) LearnTTS.stop(); } catch (_) {} };
    window.addEventListener('pagehide', stopTts);
    const off = (typeof LearnTTS !== 'undefined' && LearnTTS.onVoicesChanged)
      ? LearnTTS.onVoicesChanged(() => setVoicesTick((x) => x + 1))
      : null;
    return () => {
      window.removeEventListener('pagehide', stopTts);
      stopTts();
      try { off && off(); } catch (_) {}
    };
  }, []);

  useEffect(() => {
    if (typeof LearnTTS === 'undefined') return;
    LearnTTS.configure({
      engineId: s.ttsEngine,
      baseUrl: String(s.ttsBaseUrl || '').trim(),
      apiKey: String(s.ttsApiKey || '').trim(),
      keyOwner: String(s.ttsKeyOwner || ''),
      model: String(s.ttsModel || '').trim(),
      voice: s.ttsVoice || '',
      rate: Number(s.ttsRate) > 0 ? Number(s.ttsRate) : 1,
    });
  }, [s.ttsEngine, s.ttsBaseUrl, s.ttsApiKey, s.ttsKeyOwner, s.ttsModel, s.ttsVoice, s.ttsRate]);

  useEffect(() => { refreshTtsCache(); }, [s.ttsEngine, ttsCacheTick]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!ready) return;
    renderGovernance();
  }, [s.learnRules, sourcesOpen, uiLangNow, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── 同步手势事件处理（const 箭头，window.open 必在任何 await 之前）───────────
  const btnSyncCards = () => {
    try { window.open(chrome.runtime.getURL('learn/review.html'), '_blank'); } catch (_) {}
  };

  const openAppViaLink = () => {
    const uid = appUid || '';
    AppLink.open(uid, (kind) => setAppFallback(kind === 'store' ? 'store' : 'other'));
  };

  const btnReonboard = () => {
    try { window.open(chrome.runtime.getURL('onboard/onboard.html'), '_blank'); } catch (_) {}
    try { chrome.storage.local.remove(['extObSeen'], () => {}); } catch (_) {}
  };

  const openProviderSignIn = (name) => {
    const url = LearnAuth.providerSignInUrl(name, PROVIDER_REDIRECT);
    if (!url) { setSyncMsg(syncErrorText({ code: 'pkce_missing' }, t)); return; }
    window.open(url, '_blank', 'noopener');
    setSyncMsg(t('sync_opening', '正在打开登录页…'));
  };

  const btnOpenReview = () => {
    try { window.open(chrome.runtime.getURL('learn/review.html'), '_blank'); } catch (_) {}
  };
  const btnOpenDocs = () => {
    try { window.open(chrome.runtime.getURL('learn/docs.html'), '_blank'); } catch (_) {}
  };

  const setDetailMode = (on) => {
    const next = Registry.hostedOnly() ? false : !!on;
    setDetailState(next);
    try { chrome.storage.local.set({ [DETAIL_KEY]: next }); } catch (_) {}
  };

  const requestDetailMode = async (on) => {
    if (Registry.hostedOnly() && on) return;
    if (!!on === !!detail) return;
    if (on) {
      const ok = await LearnDialog.confirm(
        t('opt_mode_switch_to_detail', '改用分项会作废当前一键配置'),
        { ok: t('opt_mode_switch_to_detail_ok', '改用分项'), cancel: t('opt_mode_switch_cancel', '取消') });
      if (ok) setDetailMode(true);
    } else {
      const ok = await LearnDialog.confirm(
        t('opt_mode_switch_to_quick', '改用一键会覆盖当前分项配置'),
        { ok: t('opt_mode_switch_to_quick_ok', '改用一键'), cancel: t('opt_mode_switch_cancel', '取消') });
      if (ok) setDetailMode(false);
    }
  };

  const advHintGo = () => {
    flushSync(() => setDetailMode(false));
    const card = document.getElementById('quick-setup-card');
    if (card) { try { card.scrollIntoView({ block: 'start' }); } catch (_) {} }
  };

  const grantSummaryGo = () => {
    flushSync(() => {
      pageRef.current = 'sec-engines';
      setPage('sec-engines');
      if (quickAvailRef.current) setDetailMode(false);
    });
    const card = document.getElementById('grant-card');
    if (card && !card.hidden) { try { card.scrollIntoView({ block: 'start' }); } catch (_) {} }
  };

  const dailyNewChange = (e) => {
    const v = dailyNewClamp(e.target.value, LearnScheduler.DEFAULTS.dailyNew);
    SettingsStore.set('learnDailyNew', v);
    e.target.value = String(v);
  };
  const dailyNewBlur = () => { showToast(t('toast_saved', '已保存')); };

  // ── 引擎自检 ×3 + 试听（统一 surface:'setup_fields'，TTS 先 saveNow 写独立 #test-tts-note）──
  const btnTestProvider = async () => {
    await withBusy('btn-test-provider', async () => {
      const noteSet = (v) => setTestProvNote(v);
      noteSet(t('engine_test_running', '测试中…'));
      try {
        await saveNow();
        const tp = SettingsStore.get('provider');
        const tb = String(SettingsStore.get('apiBaseUrl') || '').trim();
        const tm = String(SettingsStore.get('apiModel') || '').trim();
        if (typeof RequestShape !== 'undefined' && RequestShape.ensureOpenRouterCatalog) {
          await RequestShape.ensureOpenRouterCatalog(tb, tp, tm);
        }
        const r = await EngineTest.translation({
          targetLang: SettingsStore.get('targetLang') || resolveFollowTarget(),
          provider: tp,
          apiKey: String(SettingsStore.get('apiKey') || '').trim(),
          baseUrl: tb,
          model: tm,
          surface: 'setup_fields',
        });
        setLastTestFailed(false);
        setEngineState('');
        noteSet(withRoute(withUrl(
          t('engine_test_ok', '✓ 通了 · {ms}ms').replace('{ms}', String(r.ms))
            + (r.sample ? ' · ' + t('engine_test_sample', '返回：') + r.sample : ''),
          r.url, t), r.route, t));
      } catch (e) {
        setLastTestFailed(true);
        console.error('[engine-test]', (e && e.url) || '', e);
        noteSet(withRoute(withUrl('✗ ' + EngineTest.reason(e, t), e && e.url, t), e && e.route, t));
      }
    });
  };

  const btnTestNotes = async () => {
    await withBusy('btn-test-notes', async () => {
      setTestNotesNote(t('engine_test_running', '测试中…'));
      try {
        await saveNow();
        const r = await EngineTest.notes(readSnapshot(READ_KEYS), 'setup_fields');
        setTestNotesNote(withRoute(withUrl(
          t('engine_test_ok', '✓ 通了 · {ms}ms').replace('{ms}', String(r.ms))
            + (r.sample ? ' · ' + t('engine_test_sample', '返回：') + r.sample : ''),
          r.url, t), r.route, t));
      } catch (e) {
        console.error('[engine-test]', (e && e.url) || '', e);
        setTestNotesNote(withRoute(withUrl('✗ ' + EngineTest.reason(e, t), e && e.url, t), e && e.route, t));
      }
    });
  };

  const btnTestStt = async () => {
    await withBusy('btn-test-stt', async () => {
      setTestSttNote(t('engine_test_running', '测试中…'));
      try {
        await saveNow();
        const r = await EngineTest.stt({
          engineId: SettingsStore.get('sttEngine'),
          apiKey: String(SettingsStore.get('sttApiKey') || '').trim(),
          baseUrl: String(SettingsStore.get('sttBaseUrl') || '').trim(),
          model: String(SettingsStore.get('sttModel') || '').trim(),
          surface: 'setup_fields',
        });
        setTestSttNote(withRoute(withUrl(
          t('engine_test_ok', '✓ 通了 · {ms}ms').replace('{ms}', String(r.ms))
            + (r.sample ? ' · ' + t('engine_test_sample', '返回：') + r.sample : ''),
          r.url, t), r.route, t));
      } catch (e) {
        console.error('[engine-test]', (e && e.url) || '', e);
        setTestSttNote(withRoute(withUrl('✗ ' + EngineTest.reason(e, t), e && e.url, t), e && e.route, t));
      }
    });
  };

  // BEL-349：扩展 TTS 试听先 await saveNow() 落盘当前修改，并写入独立 #test-tts-note，不污染缓存行。
  const btnTtsTest = async () => {
    await withBusy('btn-tts-test', async () => {
      await saveNow();
      const sample = t('tts_test_sample', 'This is what your review cards will sound like.');
      const sampleLang = (LearnTTS.scriptLang && LearnTTS.scriptLang(sample)) || 'en';
      const hint = EngineTest.shapeHint(String(SettingsStore.get('ttsBaseUrl') || ''), t);
      if (hint) { setTestTtsNote('✗ ' + hint); return; }
      setTestTtsNote(t('tts_testing', '正在合成…'));
      const r = await LearnTTS.speak(sample, sampleLang);
      const playAt = Date.now();
      setTestTtsNote(r.ok ? t('tts_test_ok', '播放中') : ('✗ ' + LearnTTS.reason(r.reason, t)));
      if (r.ok) {
        setTimeout(() => setTtsCacheTick((x) => x + 1), 1500);
        let guardTimer = null;
        try {
          await Promise.race([
            (r.done || Promise.resolve()).catch(() => {}),
            new Promise((res) => { guardTimer = setTimeout(res, 15000); }),
          ]);
        } finally {
          if (guardTimer) clearTimeout(guardTimer);
        }
        const left = Math.max(0, 600 - (Date.now() - playAt));
        if (left === 0) setTestTtsNote('');
        else setTimeout(() => setTestTtsNote(''), left);
      }
    });
  };

  const btnClearTts = async () => {
    await withBusy('btn-clear-tts', async () => {
      try { await LearnStore.clearAudio(); showToast(t('toast_tts_cleared', '语音缓存已清空')); }
      catch (_) { showToast(t('toast_learn_clear_failed', '清空失败')); }
      refreshTtsCache();
    });
  };

  const learnEnabledChange = async (e) => {
    const on = e.target.checked;
    await withBusy('learn-enabled', async () => {
      await SettingsStore.set('learnEnabled', on);
      showToast(on ? t('toast_learn_on', '已开始采集学习材料') : t('toast_learn_off', '已停止采集（已收集的内容保留）'));
      setCorpusTick((x) => x + 1);
    });
  };

  const docCaptureChange = async (e) => {
    await withBusy('doc-capture', async () => { await SettingsStore.set('docCapture', e.target.checked); });
  };

  const btnManageSources = async () => {
    await withBusy('btn-manage-sources', async () => {
      setSourcesOpen(!sourcesOpen);
    });
  };

  // ── 测试钮 note 状态 ────────────────────────────────────────────────────────
  const [testProvNote, setTestProvNote] = useState('');
  const [testNotesNote, setTestNotesNote] = useState('');
  const [testSttNote, setTestSttNote] = useState('');
  const [testTtsNote, setTestTtsNote] = useState('');

  const emailBlockOpen = codeStep || emailOpen || !AVAIL.length;
  const emailLinkHidden = codeStep || emailBlockOpen;
  const providersHidden = codeStep || !AVAIL.length;
  const quickOnlyHidden = detail || !quickAvail;

  const ttsModeText = s.ttsMode === 'assist'
    ? T('tts_mode_assist', '显示原文，可点播放')
    : s.ttsMode === 'audio-first' ? T('tts_mode_audio_first', '先听后看（原文先隐藏）')
      : T('tts_mode_off', '关闭');
  const rateNum = Math.min(1.5, Math.max(0.5, Number(s.ttsRate) > 0 ? Math.round(Number(s.ttsRate) * 10) / 10 : 1));
  const dailyVal = Number(s.learnDailyNew) > 0 ? Number(s.learnDailyNew) : LearnScheduler.DEFAULTS.dailyNew;
  const bumpDaily = async (delta) => {
    const next = dailyNewClamp(dailyVal + delta, LearnScheduler.DEFAULTS.dailyNew);
    if (dailyNewRef.current) dailyNewRef.current.value = String(next);
    await SettingsStore.set('learnDailyNew', next);
    showToast(t('toast_saved', '已保存'));
  };
  const learnLangsArr = (s.learnRules && Array.isArray(s.learnRules.langs) && s.learnRules.langs.length)
    ? s.learnRules.langs : null;
  const learnLangSummary = learnLangsArr
    ? learnLangsArr.map((c) => {
      const m = (Registry.langs() || []).find((x) => x.code === c);
      return (m && m.native) || TARGET_ENDONYMS[c] || c;
    }).join(' · ')
    : T('learn_langs_all', '全部语言');
  const hostedOnly = Registry.hostedOnly();
  const grantHoldsQuickSlot = !grantCardHidden && !keyMode
    && (grantActive || hostedOnly || (Registry.flavor() === 'china' && !!(grantState && grantState.card)));
  const showGrantOnEngines = hostedOnly
    ? !grantCardHidden
    : (!quickOnlyHidden && !grantCardHidden && !keyMode
      && (grantHoldsQuickSlot || (grantState && ['exhausted', 'unclaimed', 'unavailable'].includes(grantState.status))));
  const showQuickCard = hostedOnly
    ? false
    : (!quickOnlyHidden && !grantHoldsQuickSlot && (!showGrantOnEngines || keyMode));
  const canReturnToGrant = !hostedOnly && keyMode && (grantActive || (Registry.flavor() === 'china' && !!(grantState && grantState.card)));
  const enginesRowLabel = hostedOnly ? T('opt_sec_engines_hosted', '翻译与额度') : T('engine_keys_row', '引擎与密钥');

  // 窄屏主屏：1 张共享额度卡 + BEL-231 五组入口（与 App 同源布局）。
  const homeContent = (
    <>
      {!grantCardHidden && page === 'home' ? (
        <GrantCard
          t={t}
          status={grantState && grantState.status}
          card={grantState && grantState.card}
          balance={grantState && grantState.balance}
          busy={grantBusyRef.current}
          flavor={Registry.flavor()}
          withDetailLink
          onDetail={() => goPage('sec-engines')}
          onRefresh={refreshQuota}
          onAction={grantAction}
          id="settings-quota-home"
          cardId="grant-card-home"
        />
      ) : null}

      <SettingsGroup id="settings-group-language" title={T('settings_group_language', '语言')}>
        <SettingsRow label={T('ui_lang_label', '界面语言')} value={!s.uiLang || s.uiLang === 'auto' ? T('ui_lang_auto', '跟随系统') : (UI_LANG_ENDONYMS[s.uiLang] || s.uiLang)} onClick={() => goPage('sec-language')} />
        <SettingsRow label={T('target_lang_label', '译成')} value={targetLangValue ? (TARGET_ENDONYMS[targetLangValue] || targetLangValue) : T('target_lang_follow', '跟随界面语言（{lang}）').replace('{lang}', followName)} onClick={() => goPage('sec-language')} />
        <SettingsRow label={T('learn_langs_label', '学习语言')} value={learnLangSummary} onClick={() => goPage('sec-language')} />
      </SettingsGroup>

      <SettingsGroup id="settings-group-speech" title={T('settings_group_speech', '朗读与复习')}>
        <SettingsRow label={T('tts_mode', '语音模式')} value={ttsModeText} onClick={() => goPage('sec-langpacks')} />
        <SettingsRow label={T('settings_row_tts_rate', '语速')} value={rateNum.toFixed(1) + '×'} onClick={() => goPage('sec-langpacks')} />
        <SettingsRow label={T('settings_row_daily', '每天新卡')} value={String(dailyVal) + ' ' + T('app_unit_cards', '张卡')} onClick={() => goPage('sec-langpacks')} />
      </SettingsGroup>

      <SettingsGroup id="settings-group-features" title={T('opt_sec_features', '功能')}>
        <SettingsRow id="engine_keys_row" label={enginesRowLabel}
          value={engineSummary.text} tone={engineSummary.tone}
          onClick={() => goPage('sec-engines')} />
        <SettingsRow label={T('options_style_section', '显示样式')} onClick={() => goPage('sec-features')} />
        <SettingsRow label={T('learn_section', '学习')} value={s.learnEnabled === true ? T('settings_value_on', '开') : T('settings_value_off', '关')} onClick={() => goPage('sec-features')} />
        <SettingsRow label={T('doc_title', '文档翻译')} onClick={() => goPage('sec-features')} />
      </SettingsGroup>

      <SettingsGroup id="settings-group-account" title={T('opt_sec_account', '账号与数据')}>
        <SettingsRow label={T('app_set_account', '账号')} value={sess ? T('settings_quota_signed_in', '已登录') : T('settings_quota_signed_out', '未登录')} onClick={() => goPage('sec-account')} />
        <SettingsRow label={T('data_section', '学习库')} onClick={() => goPage('sec-account')} />
        <SettingsRow label={T('options_cache_section', '缓存管理')} onClick={() => goPage('sec-account')} />
        <SettingsRow label={T('telemetry_toggle', '分享匿名用量数据')} value={telOn ? T('settings_value_on', '开') : T('settings_value_off', '关')} hidden={!telAvail} onClick={() => goPage('sec-account')} />
      </SettingsGroup>

      <SettingsGroup id="settings-group-about" title={T('options_about_section', '关于')}>
        <SettingsRow label={T('settings_row_version', '版本')} value={version} onClick={() => goPage('sec-about')} />
      </SettingsGroup>
    </>
  );

  return (
    <div className="page options-shell" id="options-settings">
      {ready && (
        <SettingsShell
          caps={{ host: 'extension' }}
          page={page}
          wide={wide}
          railForPage={railForPage}
          onSelectPane={(sec) => goPage(sec)}
          onBackHome={() => goPage('home')}
          wideBackLabel={page === 'sec-engines' ? T('opt_sec_features', '功能') : ''}
          onWideBack={() => goPage('sec-features')}
          title={T('options_title', '大肚猴翻译 · 设置')}
          subpageTitle={subpageTitle(page, t)}
          t={t}
          railBrandEl={(
            <header className="page-header">
              <h1>
                <img src="../icons/icon.svg" width="32" height="32" alt="" />
                <span>{T('options_title', '大肚猴翻译 · 设置')}</span>
              </h1>
            </header>
          )}
          homeContent={homeContent}
        >
          <main className="options-main">
            <div className={setupNoteShown ? 'setup-note warn' : 'setup-note'} id="setup-note" role="alert" hidden={!setupNoteShown}>{setupNote}</div>

            {/* ── 语言 ─────────────────────────────────────────────────────── */}
            <div className="sec settings-pane" id="sec-language" hidden={page !== 'sec-language'}>
              <div className="sec-head">
                <div className="sec-title"><h2>{T('settings_group_language', '语言')}</h2></div>
              </div>
              <section className="card" id="lang-card">
                <div className="field">
                  <label htmlFor="ui-lang">{T('ui_lang_label', '界面语言')}</label>
                  <select id="ui-lang" value={s.uiLang || 'auto'}
                    onChange={async (e) => { await SettingsStore.set('uiLang', e.target.value || 'auto'); showToast(t('toast_lang_saved', '语言已保存')); }}>
                    <option value="auto">{T('ui_lang_auto', '跟随系统')}</option>
                    <option value="zh_CN">简体中文</option>
                    <option value="zh_TW">繁體中文</option>
                    <option value="en">English</option>
                    <option value="ja">日本語</option>
                    <option value="ko">한국어</option>
                    <option value="fr">Français</option>
                    <option value="de">Deutsch</option>
                    <option value="es">Español</option>
                    <option value="hi">हिन्दी</option>
                    <option value="ar">العربية</option>
                    <option value="pt_BR">Português</option>
                    <option value="ru">Русский</option>
                    <option value="th">ไทย</option>
                  </select>
                </div>

                <div className="field">
                  <label htmlFor="target-lang">{T('target_lang_label', '译成')}</label>
                  <select id="target-lang" value={targetLangValue}
                    onChange={async (e) => {
                      const v = e.target.value;
                      if (v) await SettingsStore.set('targetLang', v);
                      else await SettingsStore.set('targetLang', '');
                      showToast(t('toast_lang_saved', '语言已保存'));
                    }}>
                    <option value="" id="target-lang-follow">{followLabel}</option>
                    <option value="zh-CN">简体中文</option>
                    <option value="zh-TW">繁體中文</option>
                    <option value="en">English</option>
                    <option value="ja">日本語</option>
                    <option value="ko">한국어</option>
                    <option value="fr">Français</option>
                    <option value="de">Deutsch</option>
                    <option value="es">Español</option>
                    <option value="ar">العربية</option>
                    <option value="pt">Português</option>
                    <option value="ru">Русский</option>
                    <option value="it">Italiano</option>
                    <option value="th">ไทย</option>
                  </select>
                </div>

                <div className="field">
                  <label>{T('learn_langs_label', '学习语言')}</label>
                  <div id="learn-langs" ref={learnLangsRef} />
                  <p className="hint">{T('learn_langs_hint', '只收录选中语言的句子。Safari 无法精确识别语言时按文字系统判断；长按收藏不受限制。')}</p>
                </div>
              </section>
            </div>

            {/* ── 朗读与复习 ─────────────────────────────────────────────────── */}
            <div className="sec settings-pane" id="sec-langpacks" hidden={page !== 'sec-langpacks'}>
              <div className="sec-head">
                <div className="sec-title"><h2>{T('settings_group_speech', '朗读与复习')}</h2></div>
              </div>

              <section className="card" id="review-card">
                <h2>{T('review_section', '复习')}</h2>
                <DepLineView id="dep-review" settings={depSettings} slots={['tts', 'notes']} quick={depQuick} onGo={goDeps} t={t} />
                <div className="field">
                  <label htmlFor="tts-mode">{T('tts_mode', '语音模式')}</label>
                  <select id="tts-mode" value={s.ttsMode || 'off'}
                    onChange={async (e) => { await SettingsStore.set('ttsMode', e.target.value); showToast(t('toast_saved', '已保存')); }}>
                    <option value="off">{T('tts_mode_off', '关闭')}</option>
                    <option value="assist">{T('tts_mode_assist', '显示原文，可点播放')}</option>
                    <option value="audio-first">{T('tts_mode_audio_first', '先听后看（原文先隐藏）')}</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="tts-rate">{T('settings_row_tts_rate', '语速')}</label>
                  <div className="settings-slider-wrap">
                    <input type="range" id="tts-rate" className="settings-rate-range" min="0.5" max="1.5" step="0.1"
                      value={rateNum}
                      onChange={async (e) => { await SettingsStore.set('ttsRate', Number(e.target.value)); showToast(t('toast_saved', '已保存')); }} />
                    <output id="tts-rate-out" className="settings-rate-out">{rateNum.toFixed(1) + '×'}</output>
                  </div>
                </div>
                <div className="field row">
                  <label htmlFor="tts-autoplay">{T('settings_row_auto_read', '自动朗读')}</label>
                  <label className="switch">
                    <input type="checkbox" id="tts-autoplay" checked={s.ttsAutoPlay !== false}
                      onChange={async (e) => { await SettingsStore.set('ttsAutoPlay', e.target.checked); showToast(t('toast_saved', '已保存')); }} />
                    <span className="slider" />
                  </label>
                </div>
                <div className="field row">
                  <label htmlFor="learn-daily-new">{T('settings_row_daily', '每天新卡')}</label>
                  <div className="settings-stepper">
                    <button type="button" id="daily-minus" aria-label="−" onClick={() => bumpDaily(-1)}>−</button>
                    <input type="number" id="learn-daily-new" ref={dailyNewRef} min="1" max="200" step="1"
                      defaultValue={String(dailyVal)}
                      onChange={dailyNewChange} onBlur={dailyNewBlur} />
                    <button type="button" id="daily-plus" aria-label="+" onClick={() => bumpDaily(1)}>+</button>
                  </div>
                </div>
                <button id="btn-open-review" type="button" onClick={btnOpenReview}>{T('learn_open_review', '打开复习页')}</button>
              </section>

              {/* BEL-371：一键与分项模式均常显音色与试听（与 App 对齐，不再隐藏） */}
              <section className="card" id="tts-card">
                <h2>{T('tts_section', '朗读')}</h2>
                <p className="hint">{T('tts_section_hint', '把复习卡当成听力材料。默认使用你设备自带的语音，不联网、不花钱；也可以指向你自己搭的语音服务。')}</p>
                <div id="tts-config">
                  <div id="tts-core" ref={ttsCoreRef} />
                  <p className={ttsEngineDeprecated ? 'hint tts-engine-hint--warn' : 'hint'} id="tts-engine-hint"
                    role={ttsEngineDeprecated ? 'alert' : undefined} hidden={!ttsEngineHint}>{ttsEngineHint}</p>
                  <div className="field">
                    <label htmlFor="tts-voice">{T('settings_row_tts_voice', '音色')}</label>
                    <select id="tts-voice" value={s.ttsVoice || ''} disabled={!voiceOpts.length}
                      onChange={async (e) => { await flushPending(); await SettingsStore.set('ttsVoice', e.target.value); showToast(t('toast_saved', '已保存')); }}>
                      {voiceOpts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                    <p className="hint">{T('tts_voice_hint', '按卡片的语言自动挑选。这里选的声音只在它会说那门语言时才会被采用。')}</p>
                  </div>
                  <button id="btn-tts-test" type="button" disabled={isBusy('btn-tts-test')} onClick={btnTtsTest}>{T('tts_test', '试听一句')}</button>
                  <p className="hint" id="test-tts-note">{testTtsNote}</p>
                </div>
              </section>

              <section className="card" id="stt-card" hidden={hostedOnly}>
                <h2>{T('stt_section', '整段转写')}</h2>
                <p className="hint">{T('stt_section_use', '说题 · 转写整段音视频')}</p>
                <div id="stt-core" ref={sttCoreRef} />
                <p className={sttEngineDeprecated ? 'hint tts-engine-hint--warn' : 'hint'} id="stt-engine-hint"
                  role={sttEngineDeprecated ? 'alert' : undefined} hidden={!sttEngineHint}>{sttEngineHint}</p>
                <div id="stt-config" hidden={!sttEntry}>
                  <div className="field">
                    <button id="btn-test-stt" type="button" disabled={isBusy('btn-test-stt')} onClick={btnTestStt}>{T('engine_test', '测试连接')}</button>
                    <p className="hint" id="test-stt-note">{testSttNote}</p>
                  </div>
                </div>
                <p className="hint">{T('stt_hint', '「说」题的录音会发到这里配置的端点转写，识别完立即丢弃、不存储不同步；不配置则不出「说」题。密钥只存本机。')}</p>
              </section>
            </div>

            {/* ── 功能 ─────────────────────────────────────────────────────── */}
            <div className="sec settings-pane" id="sec-features" hidden={page !== 'sec-features'}>
              <div className="sec-head">
                <div className="sec-title"><h2>{T('opt_sec_features', '功能')}</h2></div>
              </div>

              <SettingsGroup title="">
                <SettingsRow id="wide-engine-keys-row" label={enginesRowLabel}
                  value={engineSummary.text} tone={engineSummary.tone}
                  onClick={() => goPage('sec-engines')} />
              </SettingsGroup>

              <section className="card" id="learn-card">
                <h2>{T('learn_section', '学习')}</h2>
                <p className="hint">{T('learn_section_hint', '打开后，你**真正读过**的句子会连同页面地址、标题和停留时长一起存在**这台设备**上，按遗忘曲线重新推给你。快速滚过去的不算。除非你开启同步，否则不上传；一键可清空。')}</p>

                <div className="field row">
                  <label htmlFor="learn-enabled">{T('learn_enable', '采集学习材料')}</label>
                  <label className="switch">
                    <input type="checkbox" id="learn-enabled" checked={s.learnEnabled === true} disabled={isBusy('learn-enabled')} onChange={learnEnabledChange} />
                    <span className="slider" />
                  </label>
                </div>

                <button id="btn-manage-sources" type="button" disabled={isBusy('btn-manage-sources')} onClick={btnManageSources}>{T('learn_sources_manage', '来源管理')}</button>
                <div id="sources-manager" ref={sourcesRef} hidden={!sourcesOpen} />
              </section>

              <section className="card" id="docs-card">
                <h2>{T('doc_title', '文档翻译')}</h2>
                <DepLineView id="dep-docs" settings={depSettings} slots={['chat']} quick={depQuick} onGo={goDeps} t={t} />
                <div className="field row">
                  <label htmlFor="doc-capture">{T('doc_capture_label', '文档译文进复习（来源「文档」）')}</label>
                  <label className="switch">
                    <input type="checkbox" id="doc-capture" checked={s.docCapture !== false} disabled={isBusy('doc-capture')} onChange={docCaptureChange} />
                    <span className="slider" />
                  </label>
                </div>
                <p className="hint">{T('doc_privacy', '文档只保存在本机，不同步、不导出。翻译时，文档的文字按你点开的页发往你配置的翻译端点 —— 不是整份，也不是打开就发；图片与扫描页以图片形式发往同一端点识别，只在你的引擎支持识别图片时。')}</p>

                <div className="field row">
                  <label htmlFor="doc-prefetch">{T('doc_prefetch_label', '提前解析下一页（不翻译）')}</label>
                  <label className="switch">
                    <input type="checkbox" id="doc-prefetch" checked={!!s.docPrefetch}
                      onChange={async (e) => { await SettingsStore.set('docPrefetch', e.target.checked); showToast(t('toast_saved', '已保存')); }} />
                    <span className="slider" />
                  </label>
                </div>
                <button id="btn-open-docs" type="button" onClick={btnOpenDocs}>{T('doc_open_page', '翻译文档（PDF / Word / 图片）')}</button>
              </section>

              {/* 浏览器扩展专属能力门控卡（§10.10） */}
              <section className="card" id="style-card">
                <p className="card-kicker">{T('options_browser_ext_group', '浏览器扩展专属')}</p>
                <h2>{T('options_style_section', '显示样式')}</h2>

                <div className="field">
                  <label htmlFor="text-color">{T('options_webpage_color', '网页译文颜色')}</label>
                  <div className="color-row">
                    <input type="color" id="text-color" value={effTextColor}
                      onChange={async (e) => { await SettingsStore.set('textColor', e.target.value); }} />
                    <span id="color-preview" className="color-preview" style={{ color: effTextColor }}>{T('options_color_preview', '这是译文的样式预览')}</span>
                  </div>
                </div>

                <div className="field">
                  <label htmlFor="yt-text-color">{T('options_yt_color', 'YouTube 字幕颜色')}</label>
                  <div className="color-row">
                    <input type="color" id="yt-text-color" value={effYtTextColor}
                      onChange={async (e) => { await SettingsStore.set('ytTextColor', e.target.value); }} />
                    <span id="yt-color-preview" className="color-preview yt-color-preview" style={{ color: effYtTextColor }}>{T('options_yt_preview', '双语字幕预览')}</span>
                  </div>
                </div>

                <div className="field">
                  <label htmlFor="font-size">{T('options_font_size', '译文字号(相对原文)')}</label>
                  <select id="font-size" value={scaleValue(s.fontSize)}
                    onChange={async (e) => { await SettingsStore.set('fontSize', e.target.value); showToast(t('toast_fontsize_saved', '字号已保存')); }}>
                    <option value="0.8">{T('options_font_s', '较小 (0.8×)')}</option>
                    <option value="0.9">{T('options_font_m', '略小 (0.9×)')}</option>
                    <option value="1.0">{T('options_font_body', '与原文一致 (1.0×)')}</option>
                    <option value="1.1">{T('options_font_l', '略大 (1.1×)')}</option>
                    <option value="1.25">{T('options_font_xl', '较大 (1.25×)')}</option>
                  </select>
                </div>

                <div className="field row">
                  <label htmlFor="show-fab">{T('options_show_fab', '显示悬浮按钮')}</label>
                  <label className="switch">
                    <input type="checkbox" id="show-fab" checked={s.showFab !== false}
                      onChange={async (e) => { await SettingsStore.set('showFab', e.target.checked); }} />
                    <span className="slider" />
                  </label>
                </div>
              </section>
            </div>

            {/* ── 引擎与密钥（功能组下钻页，宽窗侧栏高亮「功能」）──────────── */}
            <div className="sec settings-pane" id="sec-engines" hidden={page !== 'sec-engines'}>
              <div className="sec-head sec-head--tabs">
                <div className="sec-title"><h2>{hostedOnly ? T('opt_sec_engines_hosted', '翻译与额度') : T('opt_sec_engines', '引擎与密钥')}</h2></div>
                <div className="mode-tabs" id="mode-tabs" role="tablist" hidden={hostedOnly || !quickAvail}>
                  <button id="mode-quick" type="button" role="tab" aria-selected={String(!detail)}
                    className={!detail ? '' : 'mode-tab-muted'}
                    onClick={() => requestDetailMode(false)}>
                    {!wide && !detail ? '✓ ' : ''}{T('opt_mode_quick', '一键')}
                    {!wide && detail ? <small className="mode-tab-hint"> {T('opt_mode_detail_hint_other', '选用将覆盖分项配置')}</small> : null}
                  </button>
                  <button id="mode-detail" type="button" role="tab" aria-selected={String(detail)}
                    className={detail ? '' : 'mode-tab-muted'}
                    onClick={() => requestDetailMode(true)}>
                    {!wide && detail ? '✓ ' : ''}{T('opt_mode_detail', '分项')}
                    {!wide && !detail ? <small className="mode-tab-hint"> {T('opt_mode_quick_hint_other', '选用将作废一键配置')}</small> : null}
                  </button>
                </div>
              </div>

              <GrantCard
                t={t}
                status={grantState && grantState.status}
                card={grantState && grantState.card}
                balance={grantState && grantState.balance}
                busy={grantBusyRef.current}
                flavor={Registry.flavor()}
                withDetailLink={false}
                onRefresh={refreshQuota}
                onAction={grantAction}
                id="settings-quota"
                cardId="grant-card"
                boxId="grant-box"
                className="card quick-only"
                hidden={!showGrantOnEngines}
              />

              <p className="hint" id="vault-sync-row" hidden={!vaultAvail}>
                <button type="button" className="link-btn" id="vault-sync-btn" disabled={vaultBusy} onClick={syncFromAppVault}>
                  {hostedOnly
                    ? T('ext_hosted_sync_btn', '从大肚猴 App 同步已登录账号与托管额度')
                    : T('options_vault_sync_btn', '从大肚猴 App 同步已登录引擎 / 免费额度')}
                </button>
              </p>

              <section className="card quick-only" id="quick-setup-card" hidden={hostedOnly || !showQuickCard}>
                <h2>{T('qs_title', '用一把 key 配好全部')}</h2>
                <p className="hint" hidden={!canReturnToGrant}>
                  <button type="button" className="link-btn" id="quick-switch-free" onClick={() => setKeyMode(false)}>
                    {T('app_set_back_free', '← 返回使用免费额度')}
                  </button>
                </p>
                <div id="quick-setup" ref={quickRef} />
              </section>

              <p className="hint adv-only" id="adv-hint" hidden={!detail}>
                <button type="button" className="link-btn" id="adv-hint-go" onClick={advHintGo}>{T('opt_adv_hint', '一键配置在「一键」里 →')}</button>
              </p>

              <section className="card adv-only" id="engine-card" hidden={hostedOnly || !detail}>
                <h2>{T('options_engine_section', '翻译引擎')}</h2>
                <div id="engine-core" ref={engineCoreRef} />
                <template id="engine-extras" ref={extrasRef}>
                  <p className="hint" id="api-hint" />
                  <p className="hint">{T('options_custom_api_hint', '留空则使用默认地址。适用于中转代理或自建服务。')}</p>
                  <p className="hint">{T('options_custom_model_hint', '留空则使用该引擎的默认模型。')}</p>
                </template>

                <div className="field">
                  <button id="btn-test-provider" type="button" disabled={isBusy('btn-test-provider')} onClick={btnTestProvider}>{T('engine_test', '测试连接')}</button>
                  <p className="hint" id="test-provider-note">{testProvNote}</p>
                </div>

                <div className="subblock" id="notes-block">
                  <p className="lbl">{T('notes_block_title', '解析这句（可选）')}</p>
                  <div id="notes-core" ref={notesCoreRef} />
                  <p className="hint">{T('notes_engine_hint', '「解析这句」用的对话引擎。默认跟随上面的翻译引擎；思考（推理）型模型不适合解析。')}</p>
                  <div id="notes-config" hidden={!notesVisible}>
                    <div className="field">
                      <button id="btn-test-notes" type="button" disabled={isBusy('btn-test-notes')} onClick={btnTestNotes}>{T('engine_test', '测试连接')}</button>
                      <p className="hint" id="test-notes-note">{testNotesNote}</p>
                    </div>
                  </div>
                </div>
              </section>

              {/* BEL-358（选项 3D）：6 项结构化高级参数（零原始 JSON 框）；免费额度 / 一键 / 分项皆可展开。 */}
              <section className="card" id="adv-params-card">
                <AdvancedParams
                  t={t}
                  values={s}
                  provider={prov}
                  apiBaseUrl={s.apiBaseUrl}
                  apiModel={s.apiModel}
                  onWrite={(patch) => SettingsStore.setMany(patch)}
                  onSaved={() => showToast(t('toast_saved', '已保存'))}
                />
              </section>
            </div>

            {/* ── 账号与数据 ─────────────────────────────────────────────────── */}
            <div className="sec settings-pane" id="sec-account" hidden={page !== 'sec-account'}>
              <div className="sec-head">
                <div className="sec-title"><h2>{T('opt_sec_account', '账号与数据')}</h2></div>
              </div>

              {BE && BE.enabled && (
                <section className="card" id="sync-section">
                  <h2>{T('sync_section', '登录 · 多设备同步')}</h2>

                  <div id="sync-out" hidden={!!sess}>
                    <p className="hint" id="sync-why">{T('sync_why', '登录同一个账号，浏览器里读到的句子就会同步到 App 和你的其它设备。')}</p>
                    <div id="sync-providers" hidden={providersHidden}>
                      <button id="btn-sync-apple" className="provider apple" type="button" disabled={!prepOk} hidden={!AVAIL.includes('apple')}
                        onClick={() => openProviderSignIn('apple')}>
                        <svg className="provider-mark" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" /></svg>
                        <span>{T('sync_with_apple', '用 Apple 登录')}</span>
                      </button>
                      <button id="btn-sync-google" className="provider google" type="button" disabled={!prepOk} hidden={!AVAIL.includes('google')}
                        onClick={() => openProviderSignIn('google')}>
                        <svg className="provider-mark" width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" /><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" /><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" /><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" /></svg>
                        <span>{T('sync_with_google', '用 Google 登录')}</span>
                      </button>
                    </div>
                    <button id="btn-sync-email" className="link-btn" type="button" hidden={emailLinkHidden}
                      onClick={() => { setEmailOpen(true); if (emailInputRef.current) { try { emailInputRef.current.focus(); } catch (_) {} } }}>
                      {T('sync_use_email', '或用邮箱登录')}
                    </button>

                    <div id="sync-email-block" hidden={!emailBlockOpen}>
                      <div className="field">
                        <label htmlFor="sync-email" id="sync-id-label">{PHONE_OTP ? T('sync_email_or_phone', '邮箱或手机号') : T('sync_email', '邮箱')}</label>
                        <input type="text" id="sync-email" ref={emailInputRef} autoComplete="username" inputMode="email"
                          placeholder={PHONE_OTP ? 'you@example.com / 13800138000' : 'you@example.com'}
                          value={emailVal} onChange={(e) => setEmailVal(e.target.value)} />
                      </div>
                      <button id="btn-sync-code" type="button" disabled={isBusy('btn-sync-code')} onClick={btnSyncCode}>{T('sync_send_code', '发送验证码')}</button>
                    </div>

                    <div id="sync-code-row" hidden={!codeStep}>
                      <div className="field">
                        <label htmlFor="sync-code" id="sync-code-label">{PHONE_OTP ? T('sync_code_any', '6 位验证码') : T('sync_code', '邮件里的 6 位验证码')}</label>
                        <input type="text" id="sync-code" ref={codeInputRef} inputMode="numeric" autoComplete="one-time-code" maxLength="8"
                          value={codeVal} onChange={(e) => setCodeVal(e.target.value)} />
                      </div>
                      <button id="btn-sync-verify" type="button" disabled={isBusy('btn-sync-verify')} onClick={btnSyncVerify}>{T('sync_verify', '登录')}</button>
                      <div className="link-row">
                        <button id="btn-sync-resend" className="link-btn" type="button" onClick={btnSyncCode}>{T('sync_resend', '重新发送')}</button>
                        <button id="btn-sync-change" className="link-btn" type="button"
                          onClick={() => { setCodeStep(false); setEmailOpen(true); if (emailInputRef.current) { try { emailInputRef.current.focus(); } catch (_) {} } }}>
                          {T('sync_change_email', '换一个邮箱')}
                        </button>
                      </div>
                    </div>

                    <p className="hint" id="sync-optional">{T('sync_section_hint', '可选。不登录也能完整使用 —— 同步只是让浏览器里读到的句子，也出现在 App 和你的其它设备上。登录之后，采集到的句子（含还没进复习的候选）都会同步过去。')}</p>
                  </div>

                  <div id="sync-in" hidden={!sess}>
                    <div id="sync-who" className="cache-status">{whoLine}</div>

                    <div id="sync-next" hidden={!sess}>
                      <p className="hint" id="sync-next-app">{nextAppLine}</p>
                      {appFallback && (
                        <p className="hint" id="app-open-fallback">
                          {appFallback === 'store'
                            ? (
                              <>
                                {T('app_open_failed', '这台设备上没能打开 App。')}
                                {' '}
                                <a href={typeof AppLink !== 'undefined' ? AppLink.storeUrl() : ''} target="_blank" rel="noopener">{T('app_open_store', '去 App Store 下载 →')}</a>
                              </>
                            )
                            : T('app_not_on_platform', '这个 App 只有 iPhone、iPad 和 Mac 版。在这台设备上，就在浏览器里复习。')}
                        </p>
                      )}
                      <div className="corpus-actions">
                        <button id="btn-sync-cards" type="button" onClick={btnSyncCards}>{T('sync_next_cards', '去看你的卡')}</button>
                        <button id="btn-sync-app" type="button" className="secondary" hidden={!appUid} data-uid={appUid || ''} data-href={appUid ? AppLink.deepLink(appUid) : ''} onClick={openAppViaLink}>{T('review_go_app', '在 App 里继续复习 →')}</button>
                      </div>
                    </div>
                    <div className="corpus-actions">
                      <button id="btn-sync-now" type="button" disabled={isBusy('btn-sync-now')} onClick={runSync}>{T('sync_now', '立即同步')}</button>
                      <button id="btn-sync-out" type="button" disabled={isBusy('btn-sync-out')} onClick={btnSyncOut}>{T('sync_signout', '退出登录')}</button>
                      <button className="btn-danger" id="btn-sync-delete" type="button" disabled={isBusy('btn-sync-delete')} onClick={btnSyncDelete}>{T('sync_delete', '删除云端数据与账号')}</button>
                    </div>
                  </div>

                  <div id="sync-status" className="cache-status">{syncMsg}</div>
                  <p className="cache-status" id="grant-summary" hidden={grantSumHidden}>
                    <button type="button" className="link-btn" id="grant-summary-go" onClick={grantSummaryGo}>{T('grant_summary_claimed', '免费额度已领取 · 管理 →')}</button>
                  </p>
                </section>
              )}

              {/* BEL-359：共享学习库与本机数据段（50MB 配额条 / 导入导出 / 压力 / 3 阶段拆分 / 缓存 / 全清） */}
              <CorpusDataSection
                host="extension"
                t={t}
                signedIn={!!sess}
                refreshTick={corpusTick}
                ids={{ syncUsage: 'sync-usage' }}
                showCloudQuota={!!(BE && BE.enabled)}
                showAudioCache
                ttsCacheLine={ttsCacheLine}
                onClearTts={btnClearTts}
                ttsClearBusy={isBusy('btn-clear-tts')}
                getSettingsSnapshot={() => Object.assign(readSnapshot(READ_KEYS), { targetLang: effectiveTargetLang })}
                onNotify={(msg, opts) => showToast(msg, opts && opts.duration)}
                onDataChanged={() => { setCorpusTick((x) => x + 1); refreshSyncUI(); }}
                onAfterWipe={() => { location.replace(chrome.runtime.getURL('onboard/onboard.html')); }}
              />
              {/* BEL-371：匿名用量双端统一归属「账号与数据」，且按 §10.4 常量挂载（只切 hidden） */}
              <section className="card" id="telemetry-card" hidden={!telAvail}>
                <h2>{T('telemetry_section', '隐私与用量')}</h2>
                <div id="telemetry-block" className="field row">
                  <label htmlFor="telemetry-on">{T('telemetry_toggle', '分享匿名用量数据')}</label>
                  <label className="switch">
                    <input type="checkbox" id="telemetry-on" checked={telOn}
                      onChange={(e) => { setTelOn(e.target.checked); try { MTTelemetry.setEnabled(e.target.checked); } catch (_) {} showToast(t('toast_saved', '已保存')); }} />
                    <span className="slider" />
                  </label>
                </div>
                <p className="note" id="telemetry-hint">
                  <span>{T('telemetry_hint', '只发送用了哪些功能、当前平台与翻译成功或失败 —— 不含原文、译文、地址、密钥或账号。关掉即删除这台设备发过的数据。')}</span>
                  {' '}
                  <a id="telemetry-what" target="_blank" rel="noopener" href={withUtm(Registry.telemetryPrivacyUrl(), 'options_privacy')}>{T('telemetry_what', '会发送什么')}</a>
                </p>
              </section>
            </div>

            {/* ── 关于 ─────────────────────────────────────────────────────── */}
            <div className="sec settings-pane" id="sec-about" hidden={page !== 'sec-about'}>
              <div className="sec-head">
                <div className="sec-title"><h2>{T('options_about_section', '关于')}</h2></div>
              </div>
              <section className="card about" id="about-card">
                <p><span>{T('about_line', '大肚猴翻译')}</span> · <span id="about-version">{version}</span></p>
                <p>{T('options_about_desc', '支持网页全文双语对照翻译 + YouTube 双语字幕。')}</p>
                <p>{T('options_about_safari', 'Safari iOS：在设置 → Safari → 扩展 中启用。')}</p>
                <p id="about-links">
                  <a id="feedback-mail" target="_blank" rel="noopener" href={fbMail || undefined}>{T('feedback_row', '发送反馈')}</a>
                  <span className="sep">·</span>
                  <a id="feedback-discuss" target="_blank" rel="noopener" href={fbDisc || undefined}>{T('feedback_discuss', 'GitHub 讨论区')}</a>
                  <span className="sep" id="feedback-rate-sep" hidden={!fbRate}>·</span>
                  <a id="feedback-rate" target="_blank" rel="noopener" href={fbRate || undefined} hidden={!fbRate}>{T('feedback_rate', '去商店评分')}</a>
                </p>
                <p className="note">{T('feedback_hint', '会打开你的邮件 App。主题里带着版本号和平台，除此之外什么都不发送。')}</p>
                <p id="unpacked-note" className="warn" hidden={!unpacked}>
                  {unpacked ? T('extob_unpacked_note', '你是用 ZIP 直接装的：这一份不会自动更新。新版本请到官网下载，或改从商店安装以获得自动更新。') : ''}
                </p>
                <button id="btn-reonboard" type="button" className="secondary" onClick={btnReonboard}>{T('extob_reonboard', '重看开始使用引导')}</button>
              </section>
            </div>
          </main>
        </SettingsShell>
      )}

      <div id="toast" className={toastMsg ? 'toast show' : 'toast'}>{toastMsg}</div>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<Options />);
