// src/app/settings-view.jsx — App 设置页的视图层（PR6b）。前身 app/settings.js。
//
// 分工：与 DOM 无关的决策逻辑在 settings-model.js（KEYS、价格/账单文案、规则写入、
// 领额度共用段、宿主通路 bind/notifySettingsShown/requestDetail）；这一半管涂写与接线。
//
// 渲染契约（继承 PR5/PR6a 的两条既定规则）：
//   · 静态标签是 JSX（useT 驱动，界面语言一换整树重渲染）；命令式写的叶子（计数、
//     依赖行、来源治理、额度卡、一键卡、动态下拉）保持空 JSX，由 addEventListener
//     时代的同一批函数涂写 —— React 对「vdom 值没变的属性」不写 DOM，所以常量
//     hidden（telemetry-block、app-settings 本身…）与命令式揭开共存，命令式孤岛
//     （renderQuickSetup 塞进 #quick-setup 的子树）不会被重渲染清掉。
//   · 派生 hidden 用布尔公式挂在始终挂载的元素上；「快速 | 详细」两档的 DOM 终态
//     必须与旧 applyDetailMode 一致（见 setDetailFn 与 applyFields/paintTtsPack 里
//     那条两套机制写同一个 hidden 的时序注释）。
//   · 零受控输入：全部输入框保持非受控，写入仍是 change/blur 时 set()，行为逐字。
//
// 旧 set() 尾上的 depsOnWrite() 正则重画退役：写入走 raw chrome.storage（理由在
// settings-model.js 头注释），依赖行的重画由下面订阅 SettingsStore 总线承担 ——
// 写进存储、总线送回快照、useLayoutEffect 重画依赖行。本页不再维护第二份快照。

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import PageText from '../lib/i18n.js';
import settingsLocaleText from './settings-locale.js';
import Registry from '../lib/registry.js';
import { withUtm } from '../shared/utm.js';
import SettingsStore from '../store/settings-store.js';
import { useSettingsStatus, useSettingsError } from '../store/hooks.js';
import settingsModel from './settings-model.js';
import listenModel from './listen-model.js';
import * as PackPending from './pack-pending.js';
import { packRetryShared } from './pack-retry-policy.js';
import * as MacUpdate from './mac-update.js';
import { deviceBridgeHost, DISCONNECT, PAIR_HINT, PAIR_LABEL } from './device-bridge-host.js';
import LearnDialog from '../shared/dialog.jsx';
import DepLineView from '../shared/dep-line-view.jsx';
import { acquireModalInert } from '../shared/modal-inert.js';

// §10.10：双端共享设置组件单源收口（SettingsShell / GrantCard / renderEngineFields /
// AdvancedParams / CorpusDataSection），同一次编译进两宿主（§9.4 metafile 对账门）。
import SettingsShell, {
  SETTINGS_PANES, GROUP_PAGES, paneLabel, NavIcon, SettingsRow, SettingsGroup,
  SettingsToast, useWideBreakpoint,
} from '../shared/settings/SettingsShell.jsx';
import AdvancedParams, { readAdvancedDraft } from '../shared/settings/AdvancedParams.jsx';
import CorpusDataSection from '../shared/settings/CorpusDataSection.jsx';
import EngineFields from '../shared/engine-fields.js';
import { render as renderEngineFields } from '../shared/engine-fields-view.jsx';
import QuickSetup from '../shared/quick-setup.js';
import { render as renderQuickSetup } from '../shared/quick-setup-view.jsx';
import * as LearnGrant from '../shared/grant.js';
import * as Quota from '../shared/quota.js';
import GrantCard from '../shared/grant-view.jsx';
import * as SourcesView from '../shared/sources-view-view.jsx';
import IapClient from './iap-client.js';
import IapSheet from './iap-sheet.jsx';
import * as TelemetrySession from './telemetry-session.js';

const $ = (id) => document.getElementById(id);

// 浅组宽屏直接平铺（语言 / 账号与数据 / 关于），窄屏逐项下钻；
// 仅「功能」组在宽屏下钻至子页并挂顶部面包屑（‹ 功能 / 子页）。
const LANG_SUBS = new Set(['sec-ui-lang', 'sec-target-lang', 'sec-learn-lang']);
const ACCOUNT_SUBS = new Set(['sec-account-profile', 'sec-corpus', 'sec-telemetry', 'sec-diag']);
const ABOUT_SUBS = new Set(['sec-version', 'sec-feedback']);
const FEATURE_SUBS = new Set([
  'sec-engines', 'sec-listen', 'sec-subtitles', 'sec-quick',
  'sec-docs', 'sec-drive', 'sec-sources', 'sec-systrans', 'sec-webext', 'sec-extbanner',
]);

// page id → 侧栏高亮组。窄窗的详情页在宽窗下仍由它所属的组点亮。
const RAIL_FOR_PAGE = {
  'sec-language': 'sec-language',
  'sec-ui-lang': 'sec-language',
  'sec-target-lang': 'sec-language',
  'sec-learn-lang': 'sec-language',
  'sec-langpacks': 'sec-langpacks',
  'sec-features': 'sec-features',
  'sec-engines': 'sec-features',
  'sec-listen': 'sec-features',
  'sec-subtitles': 'sec-features',
  'sec-quick': 'sec-features',
  'sec-docs': 'sec-features',
  'sec-drive': 'sec-features',
  'sec-sources': 'sec-features',
  'sec-systrans': 'sec-features',
  'sec-webext': 'sec-features',
  'sec-extbanner': 'sec-features',
  'sec-account': 'sec-account',
  'sec-account-profile': 'sec-account',
  'sec-corpus': 'sec-account',
  'sec-telemetry': 'sec-account',
  'sec-diag': 'sec-account',
  'sec-feedback': 'sec-about',
  'sec-about': 'sec-about',
  'sec-version': 'sec-about',
};
function railForPage(page) { return RAIL_FOR_PAGE[page] || ''; }

// 子页大标题（窄窗共享顶栏 + 宽窗 .sec-head 共用一份）。
function subpageTitle(page, t) {
  switch (page) {
    case 'sec-language': return t('settings_group_language', '语言');
    case 'sec-ui-lang': return t('ui_lang_label', '界面语言');
    case 'sec-target-lang': return t('target_lang_label', '译成');
    case 'sec-learn-lang': return t('learn_langs_label', '学习语言');
    case 'sec-langpacks': return t('settings_group_speech', '朗读与复习');
    case 'sec-features': return t('opt_sec_features', '功能');
    case 'sec-engines': return Registry.hostedOnly()
      ? t('opt_sec_engines_hosted', '翻译与额度')
      : t('opt_sec_engines', '引擎与密钥');
    case 'sec-listen': return t('listen_settings_title', '对话 · 实时听译');
    case 'sec-subtitles': return t('subtitle_title', '实时字幕');
    case 'sec-quick': return t('quick_title', '快速翻译');
    case 'sec-docs': return t('doc_title', '文档翻译');
    case 'sec-drive': return t('drive_entry', '播客模式');
    case 'sec-sources': return t('learn_sources_manage', '来源管理');
    case 'sec-systrans': return t('systrans_title', '系统翻译');
    case 'sec-webext': return t('settings_row_webext', '浏览器扩展');
    case 'sec-extbanner': return t('extb_title', 'Safari 扩展');
    case 'sec-account': return t('opt_sec_account', '账号与数据');
    case 'sec-account-profile': return t('app_set_account', '账号');
    case 'sec-corpus': return t('app_set_corpus', '学习库');
    case 'sec-telemetry': return t('telemetry_section', '匿名用量数据');
    case 'sec-diag': return t('diag_section', '诊断日志');
    case 'sec-feedback': return t('feedback_section', '反馈');
    case 'sec-about': return t('options_about_section', '关于');
    case 'sec-version': return t('settings_row_version', '版本');
    default: return t('app_set_title', '设置');
  }
}

// 语言注册表的自名（label 是 endonym，t() 的 key 供翻译；两者都不是新文案）。
function langLabel(code, t) {
  const base = String(code || '').split(/[-_]/)[0];
  const e = (Registry.langs() || []).find((x) => x.code === base);
  return e ? t(e.labelKey, e.label) : String(code || '');
}

export default function SettingsView() {
  const t = PageText.useT();
  const storeStatus = useSettingsStatus();
  const storeError = useSettingsError();

  // React state 只管派生 hidden / 文案；其余命令式状态进 ref（E1 的闭包读它们）。
  const [, setGen] = useState(0);
  const [busGen, setBusGen] = useState(0);
  const [corpusTick, setCorpusTick] = useState(0);
  const [detail, setDetailState] = useState(false);
  const [quickAvail, setQuickAvail] = useState(() => !Registry.hostedOnly());
  const [grantVisible, setGrantVisible] = useState(false);
  const [lastTestFailed, setLastTestFailed] = useState(false);
  // BEL-233 r3：**chat 槽**是否正在用免费额度。判据从 LearnGrant.active（任一路）
  // 收窄到 activeIn(cur,'chat') —— 三张卡互斥的是「翻译这一路走哪条通道」，朗读 /
  // 转写还留着额度时不等于翻译也在用额度。
  const [grantActive, setGrantActive] = useState(false);
  // 额度卡上的「用自己的 key」是一次**界面意图**：此刻存储里 chat 槽还在用额度，
  // 但用户明确要填自己的 key，所以先出一键卡；填完 key 后存储自己会落到 key 态。
  // 只由这一次点击置位，切回免费额度 / 重新打开设置页时清掉。
  const [keyMode, setKeyMode] = useState(false);
  const [followLabel, setFollowLabel] = useState('');
  // 唯一断点 720px；宽窗默认落「引擎与密钥」，放大过断点时浅组子页归并回对应平铺组。
  const [page, setPage] = useState(() => {
    try { return (typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 720px)').matches) ? 'sec-engines' : 'home'; } catch (_) { return 'home'; }
  });
  const wide = useWideBreakpoint((isWide) => {
    if (!isWide) {
      setPage((p) => (GROUP_PAGES.has(p) ? 'home' : p));
    } else {
      setPage((p) => {
        if (p === 'home') return 'sec-engines';
        if (LANG_SUBS.has(p)) return 'sec-language';
        if (ACCOUNT_SUBS.has(p)) return 'sec-account';
        if (ABOUT_SUBS.has(p)) return 'sec-about';
        return p;
      });
    }
  });
  // 主屏/子页里那几行要显示的值（都是已有状态，不新造数据源）。
  const [uiLangText, setUiLangText] = useState('');
  const [targetLangText, setTargetLangText] = useState('');
  const [learnLangs, setLearnLangs] = useState(null);
  const [corpusTotal, setCorpusTotal] = useState(0);
  const [sourceCount, setSourceCount] = useState(0);
  const [signedIn, setSignedIn] = useState(false);
  const [telemetryOn, setTelemetryOn] = useState(false);
  const [telemetryAvailable, setTelemetryAvailable] = useState(false);
  // 共享浮动提示条与语音缓存读数（与扩展统一）。
  const [toastMsg, setToastMsg] = useState('');
  const [ttsCacheLine, setTtsCacheLine] = useState('');
  const [ttsClearBusy, setTtsClearBusy] = useState(false);
  // 快速翻译 / 系统翻译 / Safari 扩展恢复卡是条件节（原生或 shell 决定揭不揭）。
  // 行只在那一节真的可用时出现 —— iOS 不给点进去是空卡的「快速翻译」入口。
  const [auxRows, setAuxRows] = useState({ quick: false, systrans: false, extbanner: false });
  // 共享 GrantCard 的状态快照（由 paintGrant 写入）。
  const [grantState, setGrantState] = useState(null);
  // BEL-451 / BEL-452 / BEL-453 / BEL-455：C+B 混合离线语音模型面板状态（零 5 名额限额）。
  const [asrCaps, setAsrCaps] = useState(null);
  const [asrPreferred, setAsrPreferred] = useState('');
  const [asrBusyPack, setAsrBusyPack] = useState('');
  const [asrPackPct, setAsrPackPct] = useState(0);
  const [asrPackErr, setAsrPackErr] = useState('');
  // BEL-474（B+）：端侧低音量说话人声纹分离与本机自声抑制（CAM++ v2 · §2.4 Rule 16，默认关闭）。
  const [speakerSep, setSpeakerSep] = useState(false);
  const [selfSuppress, setSelfSuppress] = useState(false);
  const [speakerState, setSpeakerState] = useState('absent'); // absent | downloading | ready | failed | evicted
  const [speakerPct, setSpeakerPct] = useState(0);
  const [speakerErr, setSpeakerErr] = useState('');
  const [speakerHasSelf, setSpeakerHasSelf] = useState(false);
  const [enrollSheetOpen, setEnrollSheetOpen] = useState(false);
  const [enrollStatus, setEnrollStatus] = useState('idle'); // idle | recording | denied | failed
  const [enrollSec, setEnrollSec] = useState(0);
  const [enrollPct, setEnrollPct] = useState(0);
  const [enrollRms, setEnrollRms] = useState(0);
  const [confirmClearSelf, setConfirmClearSelf] = useState(false);
  const speakerBusyRef = useRef(false);
  const enrollSheetRef = useRef(null);
  const speakerSepRef = useRef(false);
  const selfSuppressRef = useRef(false);
  useEffect(() => { speakerSepRef.current = speakerSep; }, [speakerSep]);
  useEffect(() => { selfSuppressRef.current = selfSuppress; }, [selfSuppress]);

  function getSpeakerManifest() {
    try {
      const flavor = (Registry.flavor && Registry.flavor()) || 'global';
      return (typeof mtDeviceSpeakerFor === 'function') ? mtDeviceSpeakerFor(flavor) : null;
    } catch (_) { return null; }
  }

  function applySpeakerBridgeSnap(st) {
    if (!st || typeof st !== 'object') return;
    setSpeakerHasSelf(!!st.hasSelf);
    if (speakerBusyRef.current) return;
    if (st.state === 'evicted' || st.reason === 'memory') {
      setSpeakerState('evicted');
      setSpeakerErr('');
    } else if (st.ok) {
      setSpeakerState('ready');
      setSpeakerErr('');
    } else if (st.state === 'failed') {
      setSpeakerState('failed');
      setSpeakerErr(String(st.reason || 'failed'));
    } else {
      setSpeakerState('absent');
      setSpeakerErr('');
    }
  }

  async function probeSpeakerModel(wantEnabled, wantSelfSup) {
    if (typeof NativeSpeech === 'undefined' || !NativeSpeech || !NativeSpeech.available || !NativeSpeech.available()) return null;
    const sm = getSpeakerManifest();
    if (!sm || typeof NativeSpeech.speakerProbe !== 'function') return null;
    try {
      const pr = await NativeSpeech.speakerProbe(sm);
      applySpeakerBridgeSnap(pr);
      const en = (wantEnabled !== undefined) ? !!wantEnabled : speakerSepRef.current;
      const sup = (wantSelfSup !== undefined) ? !!wantSelfSup : selfSuppressRef.current;
      if (typeof NativeSpeech.speakerConfigure === 'function') {
        NativeSpeech.speakerConfigure({
          enabled: !!(en && pr && pr.ok),
          selfSuppression: !!(en && pr && pr.ok && sup && pr.hasSelf),
        });
      }
      return pr;
    } catch (_) { return null; }
  }

  async function downloadSpeakerModel(autoEnable) {
    const sm = getSpeakerManifest();
    if (!sm || typeof NativeSpeech === 'undefined' || !NativeSpeech || typeof NativeSpeech.ensureSpeaker !== 'function') {
      setSpeakerState('failed');
      setSpeakerErr('no-bridge');
      return false;
    }
    if (speakerBusyRef.current) return false;
    speakerBusyRef.current = true;
    setSpeakerState('downloading');
    setSpeakerPct(0);
    setSpeakerErr('');
    const flavor = (Registry.flavor && Registry.flavor()) || 'global';
    const onProg = (m) => {
      if (m && typeof m.fraction === 'number') {
        setSpeakerPct(Math.max(0, Math.min(100, Math.round(m.fraction * 100))));
      }
    };
    try {
      if (typeof ModelSources !== 'undefined' && ModelSources && typeof ModelSources.run === 'function') {
        await ModelSources.run([sm], flavor, (spec) => NativeSpeech.ensureSpeaker(spec[0], onProg));
      } else {
        await NativeSpeech.ensureSpeaker(sm, onProg);
      }
      speakerBusyRef.current = false;
      const pr = await probeSpeakerModel(autoEnable !== false, selfSuppressRef.current);
      if (pr && pr.ok) {
        setSpeakerPct(100);
        setSpeakerState('ready');
        showToast(t('speaker_ready_toast', '端侧说话人模型已就绪'));
        return true;
      }
      setSpeakerState('failed');
      setSpeakerErr(String((pr && pr.reason) || 'load'));
      return false;
    } catch (e) {
      speakerBusyRef.current = false;
      setSpeakerState('failed');
      setSpeakerErr(String((e && e.reason) || 'download'));
      return false;
    }
  }

  async function toggleSpeakerSep(checked) {
    const on = !!checked;
    setSpeakerSep(on);
    setConfirmClearSelf(false);
    if (!on) {
      setSelfSuppress(false);
      await settingsModel.set({ listenSpeakerSep: false, listenSelfSuppress: false });
      try { if (typeof NativeSpeech !== 'undefined' && NativeSpeech.speakerConfigure) NativeSpeech.speakerConfigure({ enabled: false, selfSuppression: false }); } catch (_) {}
      showToast(t('toast_saved', '已保存'));
      return;
    }
    await settingsModel.set({ listenSpeakerSep: true });
    if (speakerState === 'ready') {
      try {
        if (typeof NativeSpeech !== 'undefined' && NativeSpeech.speakerConfigure) {
          NativeSpeech.speakerConfigure({ enabled: true, selfSuppression: !!(selfSuppressRef.current && speakerHasSelf) });
        }
      } catch (_) {}
      showToast(t('toast_saved', '已保存'));
      return;
    }
    const pr = await probeSpeakerModel(true, selfSuppressRef.current);
    if (pr && pr.ok) {
      showToast(t('toast_saved', '已保存'));
      return;
    }
    await downloadSpeakerModel(true);
  }

  async function toggleSelfSuppress(checked) {
    const on = !!(checked && speakerHasSelf);
    setSelfSuppress(on);
    await settingsModel.set({ listenSelfSuppress: on });
    try {
      if (typeof NativeSpeech !== 'undefined' && NativeSpeech.speakerConfigure) {
        NativeSpeech.speakerConfigure({ enabled: !!(speakerSepRef.current && speakerState === 'ready'), selfSuppression: on });
      }
    } catch (_) {}
    showToast(t('toast_saved', '已保存'));
  }

  function openEnrollSheet() {
    setConfirmClearSelf(false);
    setEnrollStatus('idle');
    setEnrollSec(0);
    setEnrollPct(0);
    setEnrollRms(0);
    setEnrollSheetOpen(true);
  }

  function startSpeakerEnroll() {
    setEnrollStatus('recording');
    setEnrollSec(0);
    setEnrollPct(0);
    setEnrollRms(0);
    const ok = (typeof NativeSpeech !== 'undefined' && NativeSpeech && typeof NativeSpeech.speakerEnrollStart === 'function')
      ? NativeSpeech.speakerEnrollStart()
      : false;
    if (!ok) setEnrollStatus('failed');
  }

  function closeEnrollSheet() {
    if (enrollStatus === 'recording') {
      try { if (typeof NativeSpeech !== 'undefined' && NativeSpeech && NativeSpeech.speakerEnrollCancel) NativeSpeech.speakerEnrollCancel(); } catch (_) {}
    }
    setEnrollStatus('idle');
    setEnrollSec(0);
    setEnrollPct(0);
    setEnrollRms(0);
    setEnrollSheetOpen(false);
  }

  async function clearSelfVoiceprintConfirmed() {
    try { if (typeof NativeSpeech !== 'undefined' && NativeSpeech && NativeSpeech.speakerClearSelf) NativeSpeech.speakerClearSelf(); } catch (_) {}
    setSpeakerHasSelf(false);
    setSelfSuppress(false);
    setConfirmClearSelf(false);
    await settingsModel.set({ listenSelfSuppress: false });
    try {
      if (typeof NativeSpeech !== 'undefined' && NativeSpeech && NativeSpeech.speakerConfigure) {
        NativeSpeech.speakerConfigure({ enabled: !!(speakerSepRef.current && speakerState === 'ready'), selfSuppression: false });
      }
    } catch (_) {}
    showToast(t('speaker_cleared_toast', '已覆零并删除本机自声声纹'));
  }

  useEffect(() => {
    if (typeof NativeSpeech === 'undefined' || !NativeSpeech || !NativeSpeech.available || !NativeSpeech.available()) return;
    const unsubs = [];
    if (typeof NativeSpeech.onSpeakerState === 'function') {
      unsubs.push(NativeSpeech.onSpeakerState((st) => { applySpeakerBridgeSnap(st); }));
    }
    if (typeof NativeSpeech.onSpeakerEnroll === 'function') {
      unsubs.push(NativeSpeech.onSpeakerEnroll((ev) => {
        if (!ev) return;
        if (typeof ev.hasSelf === 'boolean') setSpeakerHasSelf(ev.hasSelf);
        if (ev.state === 'recording') {
          setEnrollStatus('recording');
          if (typeof ev.seconds === 'number') setEnrollSec(Math.min(3.0, Math.max(0, ev.seconds)));
          if (typeof ev.progress === 'number') setEnrollPct(Math.max(0, Math.min(100, Math.round(ev.progress * 100))));
          if (typeof ev.rms === 'number') setEnrollRms(ev.rms);
        } else if (ev.state === 'enrolled' && ev.ok) {
          setEnrollStatus('idle');
          setEnrollSec(3.0);
          setEnrollPct(100);
          setEnrollSheetOpen(false);
          setSpeakerHasSelf(true);
          setSelfSuppress(true);
          settingsModel.set({ listenSelfSuppress: true }).catch(() => {});
          try {
            if (NativeSpeech.speakerConfigure) {
              NativeSpeech.speakerConfigure({ enabled: true, selfSuppression: true });
            }
          } catch (_) {}
          showToast(t('speaker_enrolled_toast', '本机自声参考声纹已保存（已排除云备份）'));
        } else if (ev.state === 'denied') {
          setEnrollStatus('denied');
        } else if (ev.state === 'failed') {
          setEnrollStatus('failed');
        } else if (ev.state === 'cancelled') {
          setEnrollStatus('idle');
        } else if (ev.state === 'cleared') {
          setSpeakerHasSelf(false);
          setSelfSuppress(false);
        }
      }));
    }
    return () => { for (const u of unsubs) { try { u(); } catch (_) {} } };
  }, []);

  useEffect(() => {
    if (!enrollSheetOpen || !enrollSheetRef.current) return;
    return acquireModalInert(enrollSheetRef.current);
  }, [enrollSheetOpen]);
  // BEL-471 v2：端侧 TTS 分层升级卡状态（仅当前设备生效，不跨设备同步）。
  const [ttsEngineId, setTtsEngineId] = useState('');
  const [ttsPreferredPack, setTtsPreferredPack] = useState('');
  const [ttsFlagshipVoice, setTtsFlagshipVoice] = useState('Vivian');
  const [ttsSysTiers, setTtsSysTiers] = useState({});
  const [ttsCaps, setTtsCaps] = useState(null);
  const [ttsInstalledPacks, setTtsInstalledPacks] = useState([]);
  const [ttsCardBusyPack, setTtsCardBusyPack] = useState('');
  const [ttsCardBusyKind, setTtsCardBusyKind] = useState('');
  const [ttsCardPct, setTtsCardPct] = useState(0);
  const [ttsCardErr, setTtsCardErr] = useState('');
  const [ttsPreviewPack, setTtsPreviewPack] = useState('');
  const [ttsPreviewPhase, setTtsPreviewPhase] = useState('');
  const ttsPreviewSeqRef = useRef(0);
  const [ttsOpenHint, setTtsOpenHint] = useState('');
  useEffect(() => {
    if (typeof NativeSpeech === 'undefined' || !NativeSpeech.available()) return;
    const syncTtsSnap = (snap) => {
      if (!snap) return;
      if (snap.systemTiers && typeof snap.systemTiers === 'object') setTtsSysTiers(Object.assign({}, snap.systemTiers));
      if (snap.ttsCapabilities && typeof snap.ttsCapabilities === 'object') setTtsCaps(Object.assign({}, snap.ttsCapabilities));
      if (Array.isArray(snap.installedPacks)) setTtsInstalledPacks(snap.installedPacks.slice());
    };
    try {
      syncTtsSnap({
        systemTiers: typeof NativeSpeech.ttsSystemTiers === 'function' ? NativeSpeech.ttsSystemTiers() : {},
        ttsCapabilities: typeof NativeSpeech.ttsCapabilities === 'function' ? NativeSpeech.ttsCapabilities() : null,
        installedPacks: typeof NativeSpeech.ttsInstalledPacks === 'function' ? NativeSpeech.ttsInstalledPacks() : [],
      });
    } catch (_) {}
    if (typeof NativeSpeech.onTtsState === 'function') {
      return NativeSpeech.onTtsState((snap) => {
        syncTtsSnap(snap);
        // 切回前台收到原生刷新的系统档位后，自动收起「已打开系统设置」引导句。
        setTtsOpenHint('');
      });
    }
  }, []);
  // BEL-424：国际版 Mac 直装 DMG 轻量版本检查状态（与首页横幅共享同一状态源）。
  const [macUpdate, setMacUpdate] = useState(() => MacUpdate.getUpdateState());
  const [macUpdateAuto, setMacUpdateAuto] = useState(() => MacUpdate.isAutoCheckEnabled());
  const [iapOpen, setIapOpen] = useState(false);
  const [iapMode, setIapMode] = useState('paywall');
  const [iapBusy, setIapBusy] = useState(false);
  const [iapBusyAction, setIapBusyAction] = useState('');
  const [iapPrices, setIapPrices] = useState({});
  const [iapError, setIapError] = useState('');
  const [iapStatus, setIapStatus] = useState('');
  const iapCtrlRef = useRef(null);
  const iapPricesRef = useRef({});
  const iapOpenSeqRef = useRef(0);
  const iapSessionRef = useRef(null);
  const iapActivePurchaseRef = useRef(false);
  useEffect(() => { iapPricesRef.current = iapPrices; }, [iapPrices]);
  useEffect(() => MacUpdate.subscribeUpdateState(setMacUpdate), []);
  const [packRetryCapped, setPackRetryCapped] = useState(() => packRetryShared().hasCappedPack(Date.now()));
  useEffect(() => packRetryShared().subscribe(() => {
    setPackRetryCapped(packRetryShared().hasCappedPack(Date.now()));
  }), []);
  function resetPackRetryFromSettings() {
    packRetryShared().resetManualCap(undefined, Date.now());
    setPackRetryCapped(false);
    const manage = $('set-pack-manage');
    if (manage) manage.click();
  }

  const uiLangNow = useRef('auto');
  const toastTimer = useRef(null);
  const pageRef = useRef(page);
  const wideRef = useRef(wide);
  useEffect(() => { pageRef.current = page; }, [page]);
  useEffect(() => { wideRef.current = wide; }, [wide]);
  // 四个引擎槽命令式孤岛（§10.5：renderEngineFields 同源挂载，DOM id 与监听不重建）。
  const ttsCoreRef = useRef(null);
  const notesCoreRef = useRef(null);
  const explainCoreRef = useRef(null);
  const sttCoreRef = useRef(null);
  const ttsCoreHandleRef = useRef(null);
  const notesCoreHandleRef = useRef(null);
  const explainCoreHandleRef = useRef(null);
  const sttCoreHandleRef = useRef(null);
  const ttsClearedRef = useRef(false);
  const notesClearedRef = useRef(false);
  const explainClearedRef = useRef(false);
  const sttClearedRef = useRef(false);
  const ttsModelClearedRef = useRef(false);
  const notesModelClearedRef = useRef(false);
  const explainModelClearedRef = useRef(false);
  const sttModelClearedRef = useRef(false);
  const tRef = useRef(t);
  tRef.current = t;

  function showToast(msg, durationOrOpts) {
    const duration = typeof durationOrOpts === 'object' && durationOrOpts !== null
      ? durationOrOpts.duration
      : durationOrOpts;
    setToastMsg(String(msg || ''));
    clearTimeout(toastTimer.current);
    if (msg) {
      toastTimer.current = setTimeout(() => setToastMsg(''), duration || 2200);
    }
  }
  // 出发前预载（§9.5）：两态按钮。`pending` 持有算好的账单，点第二下才开跑；
  // `running` 时按钮是「停止」。这不是 UI 花样，是 §9.2 修订后那条例外的构成要件之一。
  const preloadState = useRef('idle');     // idle | pending | running
  const preloadPlanned = useRef(null);
  const preloadStop = useRef(false);
  const ttsPackBusy = useRef(false);
  const detailWriteRef = useRef(Promise.resolve());
  const listenPackBusy = useRef(false);
  const grantBusy = useRef(false);
  const grantUnavailable = useRef(false);
  // BEL-362 P0-5：paintGrant SWR 30s TTL + 在途去重，以及 detail 切换跳过冗余存储读。
  const GRANT_TTL_MS = 30000;
  const grantLastRefreshAt = useRef(0);
  const grantRefreshInflight = useRef(null);
  const grantPaintSeq = useRef(0);
  const lastBusGenRef = useRef(-1);
  const [depsSettings, setDepsSettings] = useState(null);   // 依赖行的设置快照（旧 depsRef）
  const detailRef = useRef(false);

  // ─── 对话模式语言下拉（§9.6）──────────────────────────────────────────────
  // 用 `AppListen.langOptions` —— 与听译页、首启包屏**同一份**选项：注册表全量、本机识别器
  // 不支持的标 `disabled` + 「当前引擎不支持」后缀（用户 2026-10-04 裁定「所有选语言的地方都要
  // 有泰语……不能只在部分入口有」⇒ 不是从列表里拿掉）。这里原来自己按 sttSupportedBases
  // `continue` 掉不支持的语言，是唯一漏网的一处（2026-10-06 由 test:listen 的 S1 门禁抓出：
  // 设置页 9 门、会话页 12 门，两处不一致）。
  function fillLangs(sel) {
    if (!sel) return;
    const keep = sel.value;
    sel.textContent = '';
    const opts = (typeof AppListen !== 'undefined' && AppListen.langOptions)
      ? AppListen.langOptions(keep)
      : (Registry.langs() || []);
    for (const o of opts) {
      const el = document.createElement('option');
      el.value = o.code;
      el.textContent = o.labelKey ? t(o.labelKey, o.label) : o.label;
      el.disabled = !!o.disabled;
      sel.appendChild(el);
    }
    if (keep) sel.value = keep;
  }

  // 「译成」的跟随选项文案。「跟随界面语言（简体中文）」里的括号要随界面语言当场重算，
  // 所以界面语言一变也要重算（旧的 paintStatic 会走到这里）。
  function updateFollowLabel() {
    if (!$('target-lang')) return;
    const follow = AppTargetLang.resolve({ uiLang: uiLangNow.current }, (typeof navigator !== 'undefined' && navigator.language) || '');
    const opt = [...$('target-lang').options].find((o) => o.value === follow);
    setFollowLabel(t('target_lang_follow', '跟随界面语言（{lang}）').replace('{lang}', opt ? opt.textContent : follow));
  }

  // 四组引擎槽统一走共享 renderEngineFields 孤岛挂载，并在 useLayoutEffect 同步就位
  // （早于 wire 的 useEffect 与 bootShell）；后续换语种/重载仅 syncValues 不重建节点。
  function slotMeta(curT) {
    const t = curT || tRef.current;
    return [
      {
        ref: ttsCoreRef, handleRef: ttsCoreHandleRef, slot: 'tts', rowPrefix: 'tts',
        clearedRef: ttsClearedRef, modelClearedRef: ttsModelClearedRef,
        entries: () => Registry.ttsEngines() || [],
        deviceOk: () => typeof NativeSpeech !== 'undefined' && NativeSpeech.available(),
        sentinel: () => ({ value: '', text: t('tts_engine_none', '未配置（不朗读）') }),
        labels: () => ({
          engine: t('app_set_notes_provider', '引擎'),
          key: t('tts_api_key', '语音 API Key'),
          baseUrl: t('tts_base_url', '语音端点地址'),
          model: t('tts_model', '引擎模型名'),
        }),
      },
      {
        ref: notesCoreRef, handleRef: notesCoreHandleRef, slot: 'notes', rowPrefix: 'notes',
        clearedRef: notesClearedRef, modelClearedRef: notesModelClearedRef,
        storageKeys: EngineFields.SLOTS.chat.keys,
        // 保留 grantOnly 条目交给 EngineFields.populate 的保活逻辑，避免额度在用时进分项档被重置。
        entries: () => (Registry.providers() || []).filter((p) => p.type === 'chat-compat'),
        deviceOk: () => false,
        sentinel: () => ({ value: '', text: t('app_set_notes_none', '不使用') }),
        labels: () => ({
          engine: t('app_set_notes_provider', '引擎'),
          key: t('app_set_notes_key', 'API Key'),
          baseUrl: t('app_set_notes_base', '自定义接口地址'),
          model: t('app_set_notes_model', '引擎模型名'),
        }),
      },
      {
        ref: explainCoreRef, handleRef: explainCoreHandleRef, slot: 'notes', rowPrefix: 'explain',
        clearedRef: explainClearedRef, modelClearedRef: explainModelClearedRef,
        storageKeys: EngineFields.SLOTS.notes.keys,
        ids: { engine: 'explain-provider', key: 'explain-api-key', baseUrl: 'explain-base-url', model: 'explain-model' },
        entries: () => (typeof LearnNotes !== 'undefined' && LearnNotes.chatEngines ? LearnNotes.chatEngines() : []),
        deviceOk: () => false,
        sentinel: () => ({ value: '', text: t('notes_follow', '跟随翻译引擎（默认）') }),
        labels: () => ({
          engine: t('notes_engine', '解析引擎'),
          key: t('notes_api_key', '解析 API Key'),
          baseUrl: t('notes_base_url', '解析 API 地址'),
          model: t('notes_model', '解析模型'),
        }),
      },
      {
        ref: sttCoreRef, handleRef: sttCoreHandleRef, slot: 'stt', rowPrefix: 'stt',
        clearedRef: sttClearedRef, modelClearedRef: sttModelClearedRef,
        entries: () => Registry.sttEngines() || [],
        deviceOk: () => false,
        sentinel: () => ({ value: '', text: t('stt_engine_none', '未配置（不出「说」题）') }),
        labels: () => ({
          engine: t('app_set_notes_provider', '引擎'),
          key: t('stt_api_key', '转写 API Key'),
          baseUrl: t('stt_base_url', '转写端点地址'),
          model: t('stt_model', '引擎模型名'),
        }),
      },
    ];
  }

  useLayoutEffect(() => {
    const containers = slotMeta(tRef.current);
    for (const cfg of containers) {
      const box = cfg.ref.current;
      if (!box) continue;
      box.textContent = '';
      cfg.handleRef.current = renderEngineFields(box, {
        slot: cfg.slot,
        t: tRef.current,
        head: false,
        eye: true,
        rowPrefix: cfg.rowPrefix,
        storageKeys: cfg.storageKeys,
        ids: cfg.ids,
        entries: cfg.entries(),
        deviceOk: cfg.deviceOk(),
        sentinel: cfg.sentinel(),
        labels: cfg.labels(),
        onChange: (patch) => {
          if (patch && patch._clearedBase) cfg.clearedRef.current = true;
          if (patch && (patch._clearedModel || patch._switchedEngine)) cfg.modelClearedRef.current = true;
        },
      });
    }
  }, []);

  // 引擎三下拉 + 跟随文案。界面语言一换或桥就绪后同步更新孤岛选项与标签，不重建 DOM。
  function populateStatic(values) {
    const tr = tRef.current;
    const v = values || {};
    for (const cfg of slotMeta(tr)) {
      const h = cfg.handleRef.current;
      if (!h) continue;
      const off = !detailRef.current && pageRef.current !== 'sec-langpacks';
      h.syncValues(v, {
        t: tr,
        entries: cfg.entries(),
        deviceOk: cfg.deviceOk(),
        sentinel: cfg.sentinel(),
        labels: cfg.labels(),
        hiddenAll: off,
      });
    }
    updateFollowLabel();
  }

  // ─── 出发前预载（§9.5）────────────────────────────────────────────────────
  function resetPreload() {
    preloadState.current = 'idle';
    preloadPlanned.current = null;
    preloadStop.current = false;
    $('btn-drive-preload').disabled = false;
    $('btn-drive-preload').textContent = t('drive_preload', '预载离线资源');
    $('drive-preload-note').textContent = '';
  }

  async function refreshAudioCache() {
    const el = $('drive-audio-cache');
    try {
      const e = settingsModel.engineById($('tts-engine').value);
      if (!e) {
        if (el) el.textContent = '';
        if ($('btn-drive-clear-audio')) $('btn-drive-clear-audio').hidden = true;
        setTtsCacheLine('');
        return;
      }
      if (!e.returnsAudio) {
        const na = t('tts_cache_na', '设备内置语音不产生缓存');
        if (el) el.textContent = na;
        if ($('btn-drive-clear-audio')) $('btn-drive-clear-audio').hidden = true;
        setTtsCacheLine(na);
        return;
      }
      if ($('btn-drive-clear-audio')) $('btn-drive-clear-audio').hidden = false;
      const st = await LearnStore.audioStats();
      const line = st.count
        ? t('tts_cache', '语音缓存 {n} 条 · 约 {mb} MB（上限 {cap} MB）')
            .replace('{n}', String(st.count))
            .replace('{mb}', String(Math.max(1, Math.round(st.bytes / 1048576))))
            .replace('{cap}', String(Math.round(LearnStore.MAX_AUDIO_BYTES / 1048576)))
        : t('tts_cache_empty', '语音缓存为空');
      if (el) el.textContent = line;
      setTtsCacheLine(line);
    } catch (_) {
      if (el) el.textContent = '';
      setTtsCacheLine('');
    }
  }

  async function clearAudioCache() {
    if (ttsClearBusy) return;
    setTtsClearBusy(true);
    try { await LearnStore.clearAudio(); } catch (_) {}
    setTtsClearBusy(false);
    resetPreload();
    await refreshAudioCache();
    const msg = t('toast_cache_cleared', '缓存已清除');
    showToast(msg);
  }

  // 显隐、示例地址与失焦形状校验一律由共享 renderEngineFields 孤岛负责（§10.10）。
  function paintSlotHandle(handleRef) {
    const h = handleRef && handleRef.current;
    if (!h) return;
    const off = !detailRef.current && pageRef.current !== 'sec-langpacks';
    h.paint({ hiddenAll: off });
  }

  function updateTtsEngineHint(engineId) {
    const el = $('tts-engine-hint');
    if (!el) return;
    const e = settingsModel.engineById(engineId);
    const text = (e && e.hintKey) ? t(e.hintKey, '') : '';
    const warn = !!(e && e.deprecated);
    el.textContent = text;
    el.classList.toggle('tts-engine-hint--warn', warn);
    if (warn) el.setAttribute('role', 'alert');
    else el.removeAttribute('role');
    el.hidden = (!detailRef.current && pageRef.current !== 'sec-langpacks') || !text;
  }

  function updateTtsPackVisibility(engineId) {
    const row = $('tts-offline-row');
    if (!row) return;
    const e = settingsModel.engineById(engineId);
    const dev = !!(e && e.type === 'device-speech');
    row.hidden = (!detailRef.current && pageRef.current !== 'sec-langpacks') || !dev;
  }

  function paintTtsFieldLayout(engineId) {
    paintSlotHandle(ttsCoreHandleRef);
    updateTtsEngineHint(engineId);
    updateTtsPackVisibility(engineId);
  }

  function paintTtsFields(engineId) {
    paintTtsFieldLayout(engineId);
    paintTtsPack(engineId);
  }

  // r2 语速 slider 的已填宽度（0.5–1.5 → 0–100%）。只写一个 CSS 变量，不改值。
  function paintRatePct() {
    const el = $('tts-rate');
    if (!el) return;
    const v = Number(el.value);
    const pct = Math.max(0, Math.min(100, ((v - 0.5) / 1) * 100));
    el.style.background = 'linear-gradient(to right, var(--accent) 0 ' + pct.toFixed(2)
      + '%, var(--accent-track) ' + pct.toFixed(2) + '% 100%)';
  }

  // ── 离线模型行（learning-design §9.1.1，2026-09-17）────────────────────────
  // 只在选了「设备内置朗读」时出现。状态来自 LearnTTS.deviceStatus()（探原生桥），下载走
  // LearnTTS.ensureDeviceReady —— 与复习 ▶、播客首播、对话开始是**同一个**入口。
  const fmtMB = (n) => Math.round((Number(n) || 0) / 1048576) + ' MB';
  function paintTtsTestLabel(st) {
    $('btn-tts-test').textContent = st && st.device && st.bridge && !st.ready
      ? t('tts_test_dl', '下载并试听（{size}）').replace('{size}', fmtMB(st.size))
      : t('tts_test', '试听一句');
  }
  function paintLangpacksTtsLine(st) {
    const el = $('langpacks-tts-state'); if (!el) return;
    // BEL-269：跳过包屏后，设备朗读行不能再写「已就绪」（默认标记就是这句）。
    // 文件其实没下，先给同一句「语言包未就绪」；包下好后 paintTtsPack 会覆回正常态。
    if (PackPending.packsPendingSync() && !(st && st.ready)) {
      el.textContent = t('packs_pending_tts', '离线朗读（设备 TTS）不可用：语言包未就绪');
      return;
    }
    if (!st || !st.bridge) {
      el.textContent = t('langpacks_tts_na', '离线朗读 · 仅 App 可用');
      return;
    }
    if (st.ready) {
      el.textContent = t('langpacks_tts_ready', '离线朗读 · 已就绪');
      return;
    }
    if (st.reason === 'assets') {
      el.textContent = t('langpacks_tts_missing', '离线朗读 · 未下载 · {size}').replace('{size}', fmtMB(st.size));
      return;
    }
    el.textContent = t('langpacks_tts_na', '离线朗读 · 仅 App 可用');
  }
  function syncTtsUpgradeCardFromBridge() {
    if (typeof NativeSpeech === 'undefined' || !NativeSpeech.available()) return;
    try {
      if (typeof NativeSpeech.ttsSystemTiers === 'function') setTtsSysTiers(NativeSpeech.ttsSystemTiers());
      if (typeof NativeSpeech.ttsCapabilities === 'function') setTtsCaps(NativeSpeech.ttsCapabilities());
      if (typeof NativeSpeech.ttsInstalledPacks === 'function') setTtsInstalledPacks(NativeSpeech.ttsInstalledPacks());
    } catch (_) {}
  }

  async function paintTtsPack(engineId) {
    const row = $('tts-offline-row'); if (!row) return;
    const e = settingsModel.engineById(engineId);
    const dev = !!(e && e.type === 'device-speech');
    row.hidden = (!detailRef.current && pageRef.current !== 'sec-langpacks') || !dev;
    if (!dev) {
      paintTtsTestLabel(null);
      try {
        const st0 = await LearnTTS.deviceStatus('device');
        paintLangpacksTtsLine(st0);
        syncTtsUpgradeCardFromBridge();
      } catch (_) { paintLangpacksTtsLine(null); }
      return;
    }
    if (ttsPackBusy.current) return;   // 下载中由 downloadTtsPack 自己画进度
    const st = await LearnTTS.deviceStatus(engineId);   // 下拉刚换、还没保存时 LearnTTS 的 cfg 还是旧的 ⇒ 指定引擎
    syncTtsUpgradeCardFromBridge();
    if ($('tts-engine').value !== engineId || ttsPackBusy.current) return;
    paintLangpacksTtsLine(st);
    const state = $('tts-offline-state'), dl = $('tts-offline-dl'), prog = $('tts-offline-progress');
    prog.hidden = true;
    const langs = (st.models || []).map((m) => m.lang).join(' · ');
    if (!st.bridge) {
      state.textContent = t('tts_pack_no_bridge', '设备内置朗读只在 App 里可用');
      dl.hidden = true;
    } else if (st.ready) {
      state.textContent = t('tts_pack_installed', '离线朗读已就绪 · {langs}').replace('{langs}', (st.langs.length ? st.langs : (st.models || []).map((m) => m.lang)).join(' · '));
      dl.hidden = true;
    } else if (st.reason === 'assets') {
      state.textContent = t('tts_pack_missing', '离线朗读未下载 · {langs} · {size}').replace('{langs}', langs).replace('{size}', fmtMB(st.size))
        + '\n' + t('tts_pack_note', '首次朗读也会自动下载；只下文件，不上传任何内容。');
      dl.hidden = false; dl.textContent = t('tts_pack_dl', '下载');
    } else {
      state.textContent = '✗ ' + LearnTTS.reason('unsupported', t);
      dl.hidden = true;
    }
    paintTtsTestLabel(st);
  }

  async function downloadTtsPack() {
    if (ttsPackBusy.current) return;
    ttsPackBusy.current = true;
    const state = $('tts-offline-state'), dl = $('tts-offline-dl'), prog = $('tts-offline-progress');
    dl.disabled = true; prog.hidden = false; prog.value = 0;
    try {
      const r = await LearnTTS.ensureDeviceReady((m) => {
        // §9.6.1.1：换地址重试时进度归零、说一句；三处都失败才是下面的「下载失败」
        if (m.state === 'switching') { prog.value = 0; state.textContent = t('tts_pack_fallback', '地址不可用，换一个重试…'); return; }
        const pct = Math.round((Number(m.fraction) || 0) * 100);
        prog.value = pct;
        state.textContent = t('tts_pack_downloading', '正在下载离线朗读 · {lang} · {pct}%').replace('{lang}', m.locale || '').replace('{pct}', String(pct));
      }, $('tts-engine').value);
      ttsPackBusy.current = false;
      if (!r.ok) {
        prog.hidden = true;
        state.textContent = t('tts_pack_failed', '离线朗读下载失败：{why} —— 多半是网络问题，稍后重试').replace('{why}', LearnTTS.reason(r.why || r.reason || '', t));
        dl.hidden = false; dl.textContent = t('tts_pack_retry', '重试');
        return;
      }
      await paintTtsPack($('tts-engine').value);
    } finally { ttsPackBusy.current = false; dl.disabled = false; }
  }

  // 当前语言对（§9.6.1.5）：**语言是自动识别的**，设置页不再有下拉 —— 这两个值来自存储，
  // 也就是最近一次自动识别/手动指定到的对。只用来给「识别语言包」行说包在不在。
  const curLangsRef = useRef({ my: '', other: '' });

  // ── 识别语言包行（对话 · 实时字幕；§9.1.1 镜像 §9.6 的 downloading 态）──────
  // 语言包由自托管离线模型提供，换语言时会自动按需下载 —— 这一行只是
  // 让「在不在」在开始听之前就看得见，并给一个手动的「下载」。
  function listenLocales() {
    const L = ListenCore.toLocale;
    const c = curLangsRef.current || {};
    const a = L(c.my), b = L(c.other);
    const out = [];
    if (a) out.push(a);
    if (b && b !== a) out.push(b);
    return out;
  }
  // 语言本名（改稿 H / C2）：设置页不许再画 zh-CN 这类 locale 码。注册表里有就写本名。
  function endonymOf(code) {
    const base = ListenCore.baseCode(code);
    try {
      const e = (Registry.langs() || []).find((l) => ListenCore.baseCode(l.code) === base);
      if (e && e.label) return e.label;
    } catch (_) {}
    return base || String(code || '');
  }
  async function paintListenPack() {
    const row = $('listen-pack-row');
    // N24 M-03：旧「识别语言包」行退出主路径；态写到「语言包与朗读」块
    if (row) row.hidden = true;
    const bridge = typeof NativeSpeech !== 'undefined' && NativeSpeech.available();
    const lpState = $('langpacks-state');
    const lpBlock = $('g-langpacks');
    if (lpBlock) lpBlock.hidden = false;
    if (!bridge) {
      if (lpState) lpState.textContent = t('langpacks_need_os', '语言包 · 需要较新系统');
      return;
    }
    if (listenPackBusy.current) return;
    const locales = listenLocales();
    const r = await NativeSpeech.probe(locales);
    if (listenPackBusy.current) return;
    const state = $('listen-pack-state'), dl = $('listen-pack-dl'), prog = $('listen-pack-progress');
    if (prog) prog.hidden = true;
    // 旧系统态整块换成一句（interaction-spec「设置页信息架构」②）：本机识别器不可用时，
    // 这块里的开关与语言下拉都没有意义，只留标题 + 这一句；依赖行也收起，免得同一句写两遍。
    $('g-listen').classList.toggle('na', !r.ok);
    if (!r.ok) {
      const msg = r.reason === 'locale' ? t('listen_need_locale', '本机识别器不支持这门语言 —— 换一种语言试试') : t('listen_need_os', '对话 · 实时字幕需要 iOS 16.4 / macOS 13.3');
      if (state) state.textContent = msg;
      if (lpState) lpState.textContent = msg;
      if (dl) dl.hidden = true; return;
    }
    try {
      if (typeof NativeSpeech.hwCaps === 'function') {
        const caps = await NativeSpeech.hwCaps();
        if (caps) setAsrCaps(caps);
      } else if (typeof NativeSpeech.hwCapsResult === 'function') {
        const caps = NativeSpeech.hwCapsResult();
        if (caps) setAsrCaps(caps);
      }
    } catch (_) {}
    const ready = locales.map((x) => ListenCore.baseCode(x)).filter(Boolean);
    const names = ready.map(endonymOf);
    const list = names.join('、');
    if (r.assets === 'installed') {
      const readyMsg = t('langpacks_ready', '已就绪 · {langs}').replace('{langs}', list || names.join(' · '));
      if (lpState) lpState.textContent = readyMsg;
      if (state) state.textContent = readyMsg;
      if (dl) dl.hidden = true;
    } else {
      const miss = t('langpacks_missing', '未下载 · {langs}').replace('{langs}', list || names.join(' · '));
      if (lpState) lpState.textContent = miss;
      if (state) state.textContent = miss;
      if (dl) { dl.hidden = false; dl.textContent = t('listen_pack_dl', '下载'); }
    }
  }

  function formatSizeMB(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return '';
    if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GB';
    return Math.max(1, Math.round(n / 1048576)) + ' MB';
  }

  async function downloadAsrPack(packId) {
    if (asrBusyPack || typeof NativeSpeech === 'undefined' || !NativeSpeech.available()) return;
    setAsrBusyPack(packId);
    setAsrPackPct(0);
    setAsrPackErr('');
    try {
      await NativeSpeech.ensureAssets('stt', { pack: packId, locales: listenLocales() }, (m) => {
        setAsrPackPct(Math.round((Number(m && m.fraction) || 0) * 100));
      });
      if (typeof NativeSpeech.hwCaps === 'function') {
        const caps = await NativeSpeech.hwCaps();
        if (caps) setAsrCaps(caps);
      }
      await paintListenPack();
    } catch (e) {
      setAsrPackErr(String((e && e.reason) || 'download'));
    } finally {
      setAsrBusyPack('');
      setAsrPackPct(0);
    }
  }

  async function deleteAsrPack(packId) {
    if (asrBusyPack || typeof NativeSpeech === 'undefined' || !NativeSpeech.removeAsrPack) return;
    setAsrBusyPack(packId);
    setAsrPackErr('');
    try {
      const caps = await NativeSpeech.removeAsrPack(packId);
      if (caps) setAsrCaps(caps);
      if (asrPreferred === packId) {
        setAsrPreferred('');
        await settingsModel.set({ asrPreferredPack: '' });
      }
      await paintListenPack();
    } finally {
      setAsrBusyPack('');
    }
  }

  // BEL-471 v2：分层声音升级卡的快捷切换 / 苹果系统设置直达 / 离线包按需下删（仅当前设备生效）。
  async function switchTtsEngineQuick(nextId, preferredPackOpt) {
    const sel = $('tts-engine');
    if (sel) sel.value = nextId;
    const nextPack = preferredPackOpt !== undefined
      ? String(preferredPackOpt || '')
      : (nextId === 'device' ? ttsPreferredPack : '');
    const patch = { ttsEngine: nextId, ttsVoice: '', ttsPreferredPack: nextPack };
    if (nextId && $('tts-mode') && $('tts-mode').value === 'off') {
      $('tts-mode').value = 'assist';
      patch.ttsMode = 'assist';
    }
    await settingsModel.set(patch);
    setTtsEngineId(nextId);
    setTtsPreferredPack(nextPack);
    try {
      if (typeof NativeSpeech !== 'undefined' && NativeSpeech.invalidateTtsProbe) {
        NativeSpeech.invalidateTtsProbe();
      }
    } catch (_) {}
    paintTtsFields(nextId);
    await paintVoices('');
    const curOwner = await settingsModel.get(['ttsKeyOwner', 'ttsFlagshipVoice']);
    const fv = String((curOwner && curOwner.ttsFlagshipVoice) || ttsFlagshipVoice || 'Vivian');
    settingsModel.liveTtsConfigure({
      engineId: nextId,
      apiKey: $('tts-api-key') ? $('tts-api-key').value.trim() : '',
      keyOwner: (curOwner && curOwner.ttsKeyOwner) || '',
      baseUrl: $('tts-base-url') ? $('tts-base-url').value.trim() : '',
      model: $('tts-model') ? $('tts-model').value.trim() : '',
      voice: $('tts-voice') ? $('tts-voice').value : '',
      preferredPack: nextPack,
      flagshipVoice: fv,
    });
    resetPreload();
    await refreshAudioCache();
    showToast(t('toast_saved', '已保存'));
  }

  async function selectFlagshipVoice(nextVoice) {
    const v = String(nextVoice || 'Vivian').trim() || 'Vivian';
    setTtsFlagshipVoice(v);
    await settingsModel.set({ ttsFlagshipVoice: v });
    LearnTTS.configure(Object.assign({}, LearnTTS.config, { flagshipVoice: v }));
    showToast(t('toast_saved', '已保存'));
  }

  async function openAppleSystemVoices() {
    if (typeof NativeSpeech === 'undefined' || !NativeSpeech.openSystemVoices) return;
    const res = await NativeSpeech.openSystemVoices();
    if (res && res.ok) {
      const msg = t('tts_apple_opened_hint', '已打开系统设置 › 辅助功能 › 朗读内容（阅读与朗读）。下载后切回本应用将自动刷新。');
      setTtsOpenHint(msg);
    } else if (!res || res.reason !== 'ios_manual_only') {
      const msg = t('tts_apple_open_failed', '未能自动打开系统设置，请手动前往「系统设置 › 辅助功能 › 朗读内容（阅读与朗读）› 系统声音」。');
      setTtsOpenHint(msg);
    }
  }

  async function downloadNeuralTtsPack(packDir, langs) {
    if (ttsCardBusyPack || typeof NativeSpeech === 'undefined' || !NativeSpeech.available()) return;
    setTtsCardBusyPack(packDir);
    setTtsCardBusyKind('download');
    setTtsCardPct(0);
    setTtsCardErr('');
    try {
      const onProg = (m) => {
        if (m && m.state === 'switching') { setTtsCardPct(0); return; }
        setTtsCardPct(Math.round((Number(m && m.fraction) || 0) * 100));
      };
      const r = typeof LearnTTS.downloadDevicePack === 'function'
        ? await LearnTTS.downloadDevicePack(packDir, onProg)
        : await LearnTTS.ensureDeviceReady(onProg, 'device', langs);
      if (!r || !r.ok) {
        setTtsCardErr(LearnTTS.reason((r && (r.why || r.reason)) || 'download', t));
        return;
      }
      if (typeof NativeSpeech.invalidateTtsProbe === 'function') NativeSpeech.invalidateTtsProbe();
      await paintTtsPack($('tts-engine') ? $('tts-engine').value : 'browser');
      syncTtsUpgradeCardFromBridge();
      showToast(t('firstrun_packs_done', '已就绪'));
    } catch (e) {
      setTtsCardErr(LearnTTS.reason((e && e.reason) || 'download', t));
    } finally {
      setTtsCardBusyPack('');
      setTtsCardBusyKind('');
      setTtsCardPct(0);
    }
  }

  async function deleteNeuralTtsPack(packDir, packTitle) {
    if (ttsCardBusyPack || typeof NativeSpeech === 'undefined' || !NativeSpeech.removeTtsPack) return;
    const baseMsg = t('tts_pack_delete_confirm', '将从当前设备删除该离线语音包并释放存储空间（不影响其他设备）。要继续吗？');
    const okConfirm = await LearnDialog.confirm(
      packTitle ? (packTitle + '：' + baseMsg) : baseMsg,
      { danger: true },
    );
    if (!okConfirm) return;
    setTtsCardBusyPack(packDir);
    setTtsCardBusyKind('delete');
    setTtsCardErr('');
    try {
      const snap = await NativeSpeech.removeTtsPack(packDir);
      syncTtsUpgradeCardFromBridge();
      const remaining = (snap && Array.isArray(snap.installedPacks))
        ? snap.installedPacks.some((p) => p && p.installed)
        : false;
      if (ttsPreferredPack === packDir) {
        setTtsPreferredPack('');
        await settingsModel.set({ ttsPreferredPack: '' });
        LearnTTS.configure(Object.assign({}, LearnTTS.config, { preferredPack: '' }));
      }
      if (($('tts-engine') && $('tts-engine').value === 'device') && !remaining) {
        await switchTtsEngineQuick('browser', '');
      } else {
        await paintTtsPack($('tts-engine') ? $('tts-engine').value : 'browser');
      }
      showToast(t('tts_pack_deleted_toast', '已删除离线语音包并释放空间'));
    } finally {
      setTtsCardBusyPack('');
      setTtsCardBusyKind('');
    }
  }

  async function previewNeuralTtsPack(packDir, langs) {
    if (ttsCardBusyPack || ttsPreviewPack || typeof LearnTTS === 'undefined' || !LearnTTS.speak) return;
    const seq = ++ttsPreviewSeqRef.current;
    const isFlagship = packDir === 'qwen3-tts-06b';
    const voice = String(ttsFlagshipVoice || 'Vivian');
    const locMap = {
      zh: 'zh_CN', en: 'en', ja: 'ja', ko: 'ko', th: 'th',
      de: 'de', fr: 'fr', es: 'es', pt: 'pt_BR', ru: 'ru',
    };
    const msgTable = Registry.messages();
    const sampleFor = (code) => {
      const loc = locMap[code];
      const hit = loc && msgTable[loc] && msgTable[loc].tts_test_sample;
      if (hit) return String(hit);
      if (code === 'it') return 'Buongiorno, felice di sentirti oggi.';
      return t('tts_test_sample', 'This is what your review cards will sound like.');
    };
    let sampleLang = (Array.isArray(langs) && langs[0]) || 'zh';
    if (isFlagship) {
      if (voice === 'Ryan' || voice === 'Aiden') sampleLang = 'en';
      else if (voice === 'Ono_Anna') sampleLang = 'ja';
      else if (voice === 'Sohee') sampleLang = 'ko';
      else sampleLang = 'zh';
    }
    const sampleText = sampleFor(sampleLang);
    const prevCfg = Object.assign({}, LearnTTS.config);
    setTtsPreviewPack(packDir);
    setTtsPreviewPhase('synth');
    setTtsCardErr('');
    try {
      LearnTTS.configure(Object.assign({}, prevCfg, {
        engineId: 'device',
        preferredPack: packDir,
        flagshipVoice: voice,
      }));
      const r = await LearnTTS.speak(sampleText, sampleLang);
      if (ttsPreviewSeqRef.current !== seq) return;
      if (!r || !r.ok) {
        setTtsCardErr(LearnTTS.reason((r && r.reason) || 'blocked', t));
        return;
      }
      setTtsPreviewPhase('play');
      let guard = null;
      try {
        await Promise.race([
          (r.done || Promise.resolve()).catch(() => {}),
          new Promise((res) => { guard = setTimeout(res, 20000); }),
        ]);
      } finally {
        if (guard) clearTimeout(guard);
      }
    } finally {
      if (LearnTTS.config && LearnTTS.config.engineId === 'device'
          && LearnTTS.config.preferredPack === packDir
          && prevCfg.engineId !== 'device') {
        LearnTTS.configure(prevCfg);
      } else if (prevCfg.engineId === 'device' && prevCfg.preferredPack !== packDir) {
        LearnTTS.configure(Object.assign({}, LearnTTS.config, { preferredPack: prevCfg.preferredPack }));
      }
      if (ttsPreviewSeqRef.current === seq) {
        setTtsPreviewPack('');
        setTtsPreviewPhase('');
      }
    }
  }

  async function downloadListenPack() {
    if (listenPackBusy.current) return;
    listenPackBusy.current = true;
    const state = $('listen-pack-state'), dl = $('listen-pack-dl'), prog = $('listen-pack-progress');
    dl.disabled = true; prog.hidden = false; prog.value = 0;
    try {
      await NativeSpeech.ensureAssets('stt', listenLocales(), (m) => {
        const pct = Math.round((Number(m.fraction) || 0) * 100);
        prog.value = pct;
        state.textContent = t('listen_pack_downloading', '正在下载识别语言包 · {lang} · {pct}%').replace('{lang}', m.locale || '').replace('{pct}', String(pct));
      });
      listenPackBusy.current = false;
      await paintListenPack();
    } catch (e) {
      listenPackBusy.current = false;
      prog.hidden = true;
      state.textContent = t('listen_pack_failed', '识别语言包下载失败：{why} —— 多半是网络问题，稍后重试').replace('{why}', (e && e.reason) || '');
      dl.hidden = false; dl.textContent = t('tts_pack_retry', '重试');
    } finally { listenPackBusy.current = false; dl.disabled = false; }
  }

  // Voice list is engine-aware, same three cases as the extension options page:
  // browser ⇒ the system's voices (async — the classic getVoices trap
  // LearnTTS.loadVoices exists for); a registry voice list ⇒ those; neither
  // (self-hosted, free-form voices) ⇒ just the automatic option. The '' option
  // means "match by the card's language" — which for an 'und' card (every card
  // captured on Safari, where no detector exists) means NO voice, so the note
  // below tells the user this picker is how those cards get a voice at all.
  async function paintVoices(selected) {
    const sel = $('tts-voice');
    const e = settingsModel.engineById($('tts-engine').value);
    sel.textContent = '';
    const auto = document.createElement('option');
    auto.value = '';
    auto.textContent = t('app_set_tts_voice_auto', '自动（按卡片语言）');
    sel.append(auto);
    if (e && e.type === 'browser') {
      for (const v of await LearnTTS.loadVoices(1500)) {
        const o = document.createElement('option');
        o.value = v.voiceURI;
        o.textContent = v.name + ' (' + v.lang + ')';
        sel.append(o);
      }
    } else if (e && e.voices) {
      for (const v of e.voices) {
        const o = document.createElement('option');
        o.value = v; o.textContent = v;
        sel.append(o);
      }
    }
    sel.value = [...sel.options].some((o) => o.value === selected) ? selected : '';
  }

  // ─── 来源治理 (§4.1/§7.4/§8.9) ─────────────────────────────────────────
  // 规则写入在 settings-model.writeRules（写完按后端开关强制同步一次）；
  // 这里只管把 SourcesView 摆出来，动作回调写完重画自己。
  async function paintGovernance(pre) {
    const cur = (pre && pre.cur) ? pre.cur : await settingsModel.get(['learnRules']);
    const rules = cur.learnRules || null;
    const langsBox = $('app-langs');
    const srcBox = $('app-sources');
    if (!langsBox || !srcBox) return;

    SourcesView.renderLangChips(langsBox, {
      registry: Registry.langs() || [],
      langs: rules && rules.langs,
      t,
      onChange: async (langs) => {
        await settingsModel.writeRules(() => ({ langs }));
        paintGovernance();
      },
    });
    setLearnLangs((rules && Array.isArray(rules.langs)) ? rules.langs.slice() : null);

    const [items, sources] = (pre && pre.items && pre.sources)
      ? [pre.items, pre.sources]
      : await Promise.all([LearnStore.allItems(), LearnStore.allSources()]);
    setSourceCount(sources.length);
    SourcesView.render(srcBox, {
      items, sources, rules, t,
      onDelete: async ({ host, itemIds, sourceIds }) => {
        if (!itemIds.length) { showToast(t('learn_delete_none', '这个来源已没有可删的卡')); return; }
        if (!(await LearnDialog.confirm(t('learn_delete_confirm', '删除 {host} 的 {n} 张卡？会同步到所有设备，不可恢复。')
          .replace('{host}', host).replace('{n}', String(itemIds.length)), { danger: true }))) return;
        try {
          // BEL-352：与扩展 options.jsx 一致 —— 删文档来源时连 DocStore 文档本体一起删，不吞错。
          for (const sid of (sourceIds || [])) {
            if (/^doc:/.test(sid) && typeof DocStore !== 'undefined') { try { await DocStore.remove(sid.slice(4)); } catch (_) {} }
          }
          const n = await LearnStore.deleteItems(itemIds, Date.now());
          await LearnStore.deleteSourcesIfOrphan(sourceIds);
          showToast(t('learn_delete_done', '已删除 {n} 张卡').replace('{n}', String(n)));
        } catch (_) {
          showToast(t('toast_learn_clear_failed', '清空失败'), 3200);
        }
        if (Registry.backend() && Registry.backend().enabled) {
          LearnSync.autoSync(Date.now(), { force: true }).catch(() => {});
        }
        paintGovernance();
      },
      onBlock: async (p) => {
        await settingsModel.writeRules((r) => ({
          block: (r.block || []).indexOf(p) >= 0 ? r.block : (r.block || []).concat([p]),
        }));
        paintGovernance();
      },
      onUnblock: async (p) => {
        await settingsModel.writeRules((r) => ({ block: (r.block || []).filter((x) => x !== p) }));
        paintGovernance();
      },
      onAddRule: async (p) => {
        await settingsModel.writeRules((r) => ({
          block: (r.block || []).indexOf(p) >= 0 ? r.block : (r.block || []).concat([p]),
        }));
        paintGovernance();
      },
      onInvalidRule: () => showToast(t('learn_block_invalid', '规则格式不对'), 3200),
    });
  }

  // §9.4 / §10.10 — 同一条规则，同一个 renderEngineFields 孤岛组件。
  function updateSttEngineHint(engineId) {
    const el = $('stt-engine-hint');
    if (!el) return;
    const id = engineId !== undefined ? engineId : ($('stt-engine') ? $('stt-engine').value : '');
    const e = settingsModel.sttEngineById(id);
    const text = (e && e.hintKey && e.hintKey !== 'stt_hint') ? t(e.hintKey, '') : '';
    const warn = !!(e && e.deprecated);
    el.textContent = text;
    el.classList.toggle('tts-engine-hint--warn', warn);
    if (warn) el.setAttribute('role', 'alert');
    else el.removeAttribute('role');
    el.hidden = (!detailRef.current && pageRef.current !== 'sec-langpacks') || !text;
  }
  function paintSttFields(engineId) {
    paintSlotHandle(sttCoreHandleRef);
    updateSttEngineHint(engineId);
  }
  function paintNotesFields() { paintSlotHandle(notesCoreHandleRef); }
  function paintExplainFields() { paintSlotHandle(explainCoreHandleRef); }

  // ── 「快速 | 详细」两档 ────────────────────────────────────────────────────
  //
  // 与扩展设置页同一套类名契约，不发明第二套。三条照抄的实现约束：
  //   · **只切 hidden，永不 remove()** —— 这一页按字面量读控件、零 null 保护。
  //   · 模式**单独存**一个 key，不进键表 —— 它是 UI 状态不是配置，混进去等于让
  //     整体式的读写去管一个跟配置无关的东西。
  //   · 这个 flavor 没有可一键的平台时不留空壳（quickAvail）——「只藏不给路
  //     是退化，不是简化」。
  // 让四档引擎的显隐重新说一次话。只读 DOM 当前选中的引擎，不碰存储也不发设备 TTS 探针。
  function repaintEngineFields() {
    try { paintTtsFieldLayout($('tts-engine').value); } catch (_) {}
    try { paintSttFields($('stt-engine').value); } catch (_) {}
    try { paintNotesFields($('notes-provider').value); } catch (_) {}
    try { paintExplainFields(); } catch (_) {}
  }

  // 增强取词那一行的三种说明：pending（问过系统了，允许后要重开才生效）/ denied（重开后仍没有权限，开关已弹回）/ 无。
  async function paintEnhanced() {
    if (!$('quick-enhanced-row') || typeof AppQuickHost === 'undefined') return;
    $('quick-enhanced-row').hidden = !AppQuickHost.supportsEnhanced();
    if ($('quick-enhanced-row').hidden) return;
    const s = await settingsModel.get(['quickEnhanced', 'quickEnhancedNote']);
    const live = s.quickEnhanced === true && AppQuickHost.hasPostEvent();
    $('quick-enhanced').checked = live;
    const note = live ? '' : (s.quickEnhancedNote || '');
    // {app}：系统那张列表里显示的是**包名**，不是界面上的「大肚猴翻译」，两个 flavor 还不一样（真机 2026-09-19：中文用户
    // 照着「允许大肚猴翻译」去找，列表里只有一行英文名）。名字由原生报（quick-caps.appName），文案里不写死。
    const appName = String(((AppQuickHost.caps() || {}).appName) || 'BelliedMonkey Translator');
    const text = note === 'pending' ? t('quick_enh_pending', '请在系统弹出的窗口里点「打开系统设置」，在列表里找到「{app}」并打开它的开关。打开之后要重新打开 App 才生效。').replace('{app}', appName)
      : note === 'denied' ? t('quick_enh_denied', '系统没有给权限，增强取词没有打开。先按 ⌘C 再按快捷键照常能用。') : '';
    $('quick-enhanced-state').textContent = text;
    $('quick-enhanced-state').hidden = !text;
    $('quick-enhanced-actions').hidden = !text;
    $('quick-enhanced-relaunch').hidden = note !== 'pending';
  }

  // ⚠️ **两套机制在写同一个 `hidden`，必须有明确的先后。**
  //
  // `.adv-only` 管的是「这一档要不要露」，`applyFields` 管的是「这个引擎需不需要
  // 这个框」。三个引擎字段行**同时属于两者**。2026-09-04 在 iPhone 模拟器上实测到
  // 后果：详细档下语音引擎明明是「未配置（不朗读）」，Key 与端点地址却照样显示 ——
  // 因为档位切换跑在 paintTtsFields 之后，把逐引擎的判断整个冲掉了。
  //
  // 所以放开 .adv-only 之后**必须再让逐引擎的判断说一次话**。顺序反过来会同样错。
  // 这是设备矩阵抓到的 —— 三道自动化门禁都看不见它（它们只在详细档下逐个切引擎，
  // 而那时档位切换早已跑完，两者恰好一致）。
  // React 之后的分工：外层 sgroup 的 hidden 是派生布尔（JSX 里 !detail）；内层的
  // 逐引擎行由这里写（档位布尔并进 applyFields / paintTtsPack，见那边注释）。
  // 无论开还是关都要 repaint：关掉详细档时，逐引擎行必须被写回 hidden，
  // 不能留着上一档的旧值。
  async function setDetailFn(on, persist) {
    detailRef.current = !!on;
    setDetailState(!!on);
    repaintEngineFields();
    // 快速档只说「由一键配置提供」，详细档逐个列 —— 档位一换要重画：setDetailState
    // 已经触发重渲染，DepLineView 的 quick 派生自 detail，不需要第二笔。
    if (persist !== false) {
      // 挂到 ref 上：paintNow 尾部的 setupQuickCard 要先等在途的这次写入落地再读盘，
      // 否则读到旧值会把用户刚点的档位静默盖回去（verify-listen S3 偶发红的就是它：
      // gear 后立即点 mode-detail，paintNow 还在异步途中，尾部读到快速档）。
      detailWriteRef.current = settingsModel.writeStoredDetail(!!on);
      await detailWriteRef.current;
    }
  }

  // ── 功能块首行的「依赖」行（interaction-spec「设置页信息架构」②）──────────
  // 判据与标签都来自既有的地方（src/shared/dep-line.js 只是把它们摆到功能块首行）；
  // 实时转写不是引擎，它的结论来自 NativeSpeech.probe。「去配置 →」切到详细档并落到那个槽的下拉上；
  // 翻译在 App 里没有逐项控件，落到快速档的一键卡。
  //
  // PR7a 起这一行是 DepLineView 组件（JSX 里挂在四个功能块首），不再命令式重画：
  // 快照是 depsSettings state（paintNow 与总线 effect 各自送新），档位/引擎一换
  // setDetailState 或 store 订阅触发重渲染，组件自己重算 quick / live。
  function goDeps(slot) {
    const id = slot === 'notes' ? 'notes-provider' : slot === 'stt' ? 'stt-engine' : slot === 'tts' ? 'tts-engine' : 'quick-setup-card';
    const targetSec = (slot === 'tts' || slot === 'stt') ? 'sec-langpacks' : 'sec-engines';
    // 只做视图切档（persist:false），不覆写持久化的 optDetailMode。
    flushSync(() => {
      pageRef.current = targetSec;
      setPage(targetSec);
      if (slot === 'chat') setKeyMode(true);
    });
    setDetailFn(slot !== 'chat', false);
    const el = $(id); if (!el) return;
    try { el.scrollIntoView({ block: 'center' }); } catch (_) {}
    if (slot !== 'chat') { try { el.focus({ preventScroll: true }); } catch (_) {} }
  }
  // 四个功能块共用的组件入参（JSX 里 <DepLineView {...depProps} slots={…} />）。
  const depProps = {
    settings: depsSettings,
    quick: !!depsSettings && !detail && !!QuickSetup.represents(depsSettings),
    live: (typeof NativeSpeech !== 'undefined' && NativeSpeech.available()) ? NativeSpeech.probeResult() : { ok: false, reason: 'os' },
    onGo: goDeps,
    t,
  };

  // 组件只返回 patch，写盘归本页 —— 与扩展设置页同一条分工。写完重画：一键配好的
  // 三组必须在「详细」里立刻看得见，否则用户下一次改任何一个字段都会用旧 DOM 覆盖回去。
  async function applyQuickSetup(plan, session, say) {
    // BEL-266：writes 与 plan.marks 里的 owner 键由 model 一笔落盘；写失败会抛，
    // 交给 quick-setup-view 的 catch（槽标红、按钮恢复），不在这里吞成成功。
    setLastTestFailed(false);
    await settingsModel.applyQuickSetup(plan);
    await settingsModel.markEngineChosen(plan);
    await paintNow();
    try { await paintGrant(session, { force: true }); } catch (_) {}   // 同扩展设置页：一键卡写完后重画额度卡（F07）
    await settingsModel.trackEngineSet();
    // 回执**不在这里显示**。这一刻自检还没跑（onApply 在自检之前调用），此时说任何
    // 结论都是猜的 —— 2026-09-20 真机实测：标题「可以用了」与一个 ✗ 并排挂了几十秒。
    // 回执改由 onResults 触发（见 renderQuickSetup 的 onResults）。
  }

  // ── 免费额度（§8.10 / BEL-357）──────────────────────────────────────────
  //
  // 与扩展设置页共享同一份 LearnGrant.cardFor / officialCard 与 <GrantCard />。
  // BEL-362 P0-5：SWR — 先按已缓存余额立刻渲染，再按 30s TTL + 在途去重静默刷新。
  async function paintGrant(session, opts) {
    const o = opts || {};
    const seq = ++grantPaintSeq.current;
    let baseCur = (o.cur && typeof o.cur === 'object') ? Object.assign({}, o.cur) : {};
    if (!o.cur) {
      try { baseCur = await settingsModel.get(settingsModel.KEYS.concat(['grant', 'grantTail', 'grantBalance'])); } catch (_) {}
    }
    const commitGrant = (cur) => {
      const status = LearnGrant.status(cur, { signedIn: !!session, unavailable: grantUnavailable.current });
      const cardOpts = {
        t: tRef.current,
        flavor: Registry.flavor(),
        keyUrl: ((Registry.providers() || []).find((x) => x.keyUrl) || {}).keyUrl || '',
        balance: cur.grantBalance || null,
      };
      const card = LearnGrant.cardFor(status, cardOpts) || LearnGrant.officialCard(cardOpts);
      const hasGrant = !!card;
      flushSync(() => {
        setGrantVisible(hasGrant);
        setGrantState({ status, card: card || null, balance: cur.grantBalance || null, signedIn: !!session });
        // BEL-233 r3：判据收窄到 chat 槽：翻译走额度才算「额度态」。
        try {
          setGrantActive(!!(typeof LearnGrant !== 'undefined' && LearnGrant.enabled && LearnGrant.enabled()
            && LearnGrant.activeIn && LearnGrant.activeIn(cur, 'chat')));
        } catch (_) { setGrantActive(false); }
      });
    };

    const prevJson = JSON.stringify(baseCur.grantBalance || null);
    commitGrant(baseCur);
    if (o.skipRefresh) return;

    const now = Date.now();
    const force = !!o.force;
    if (!force && grantLastRefreshAt.current && (now - grantLastRefreshAt.current) < GRANT_TTL_MS) return;
    if (!grantRefreshInflight.current) {
      grantRefreshInflight.current = Promise.resolve()
        .then(() => Quota.refresh({ settings: baseCur, force: true }))
        .catch(() => null)
        .finally(() => {
          grantLastRefreshAt.current = Date.now();
          grantRefreshInflight.current = null;
        });
    }
    const applyBg = grantRefreshInflight.current.then((q) => {
      if (seq !== grantPaintSeq.current) return;
      if (!q || !q.balance) return;
      const nextJson = JSON.stringify(q.balance);
      if (nextJson === prevJson) return;
      commitGrant(Object.assign({}, baseCur, { grantBalance: q.balance }));
    }).catch(() => {});
    if (force) await applyBg;
  }

  // 回前台时也刷一次：设置页可能停在前台很久，或者从其它 App 切回来。
  // BEL-362 P0-5：设置页处于隐藏态时不做无用刷额度。
  useEffect(() => {
    const onVis = () => {
      if (document.hidden) return;
      const panel = $('app-settings');
      if (!panel || panel.hidden) return;
      try { paintGrant(settingsModel.currentSession()).catch(() => {}); } catch (_) {}
    };
    document.addEventListener('visibilitychange', onVis);
    return () => { try { document.removeEventListener('visibilitychange', onVis); } catch (_) {} };
  }, []);

  // 一键 | 分项：两颗 segmented（主屏额度卡里那颗、引擎子页标题旁那颗）共用这一份
  // 状态机。返回 true 表示「已经落到目标档」，取消 / 原地不动返回 false —— 只有
  // 额度卡上「用自己的 key」的界面意图需要知道它到底切没切。
  async function switchMode(toQuick) {
    const wantQuick = !!toQuick;
    if (wantQuick ? !detailRef.current : detailRef.current) { setPage('sec-engines'); return false; }
    const ok = await LearnDialog.confirm(
      wantQuick ? t('opt_mode_switch_to_quick', '改用一键会覆盖当前分项配置')
        : t('opt_mode_switch_to_detail', '改用分项会作废当前一键配置'),
      wantQuick
        ? { ok: t('opt_mode_switch_to_quick_ok', '改用一键'), cancel: t('opt_mode_switch_cancel', '取消') }
        : { ok: t('opt_mode_switch_to_detail_ok', '改用分项'), cancel: t('opt_mode_switch_cancel', '取消') });
    if (!ok) return false;
    await setDetailFn(!wantQuick);
    setPage('sec-engines');
    return true;
  }

  // 一键配置卡底的「改用免费额度」：走与额度卡 restore 完全相同的一条路
  // （learnGrant.claim → claimAndApply({overwrite:true}) → 重画）。成功时 chat 槽
  // 换成额度令牌，freeCard 重新成立，一键卡自然消失；失败由 grantAction 的 catch
  // 交给 hooks.say，不静默。
  async function switchToFree(session) {
    await grantAction('restore', session);
    try {
      const cur = await settingsModel.get(['apiKey', 'grantTail']);
      if (LearnGrant.activeIn(cur, 'chat')) setKeyMode(false);
    } catch (_) {}
  }

  async function grantAction(id, session) {
    const hooks = settingsModel.hooks();
    if (id === 'signin') { if (hooks.onSignIn) hooks.onSignIn(); return; }
    if (id === 'byo') {
      // BEL-233（1.23.4，App only）：额度卡的「用自己的 key」是「此刻要填自己的 key」的
      // 视图意图，一个字节配置都不写 —— 不弹「改用一键会覆盖当前分项配置」的确认
      // （那句话在此刻不成立），也不进分项 OpenAI。无外跳：keyUrl 只在一键配置页里用；
      // options.jsx（扩展）按令不动。
      if (!quickAvail) {
        // 没有任何可一键的平台：留在分项档，把用户送到「翻译 API Key」输入框。
        // 不置 keyMode（调用方看到 false 会撤回，额度卡留下），不自动清 apiKey。
        setPage('sec-engines');
        requestAnimationFrame(() => {
          try {
            const input = $('notes-api-key');
            if (!input) return;
            input.scrollIntoView({ block: 'start' });
            input.focus();
            input.select();
          } catch (_) {}
        });
        return false;
      }
      // 无条件落一键档：存储里的 optDetailMode=true 由 keyMode effect 的 forceQuick
      // 一起忽略，两处都改，只改一处会被翻回分项。
      await setDetailFn(false);
      setPage('sec-engines');
      requestAnimationFrame(() => {
        try { $('quick-setup-card').scrollIntoView({ block: 'start' }); } catch (_) {}
      });
      return true;
    }
    if (id === 'community') {
      if (hooks.openExternal && typeof MTFeedback !== 'undefined') hooks.openExternal(MTFeedback.discussUrl());
      return;
    }
    if (id !== 'claim' && id !== 'restore') return;
    // 页内确认框，不用 window.confirm —— App 的宿主没实现确认回调，它恒为 false。
    // （import 进来的实现不会缺席，旧 typeof 守卫的静默跳过路径随之退役。）
    if (id === 'restore') {
      const ok = await LearnDialog.confirm(t('grant_restore_confirm',
        '改回免费额度会替换掉你现在填的 key。要继续吗？'));
      if (!ok) return;
    }
    grantBusy.current = true; await paintGrant(session, { skipRefresh: true });
    try {
      await settingsModel.claimAndApply({ overwrite: id === 'restore', say: hooks.say, path: 'manual' });
    } catch (e) {
      // BEL-271：只有服务端明确说池子空了才置「池子空了」。网络 / 超时 / 5xx
      // 是可重试的「连不上」，不是池子空了 —— 旧代码只看 grant_unavailable，
      // 把这三类一起显示成了「池子空了」。
      const fail = settingsModel.grantFailureView(e);
      if (fail.poolEmpty) grantUnavailable.current = true;
      if (hooks.say) hooks.say(fail.copy);
    } finally {
      grantBusy.current = false;
      await paintGrant(session, { force: true });
      await paintNow();
    }
  }

  async function setupQuickCard(session, say, opts) {
    if (typeof Registry !== 'undefined' && Registry && Registry.hostedOnly && Registry.hostedOnly()) {
      setQuickAvail(false);
      detailRef.current = false;
      setDetailState(false);
      return;
    }
    const forceQuick = !!(opts && opts.forceQuick);
    if (!$('quick-setup')) return;
    // **已经挂上的卡不重画。** paintNow 在每次写盘之后都会跑一遍（一键配好 → 写盘 → 重画
    // 详细档的三组字段），而 renderQuickSetup 是清空重建 —— 于是用户刚粘进去的 key、
    // 正在跑的「测试中…」三行，在按下按钮的那一瞬间一起消失，看起来像密码被吃掉了
    // （2026-09-06 用户报，1.7.14 起带入，1.7.16 已上架）。读设置本来就是现读的
    // （readSettings），卡不需要靠重建来保持新鲜。
    const inferDetailIfCustom = (snap) => {
      if (!snap || typeof QuickSetup === 'undefined' || !QuickSetup.represents) return false;
      const key = String(snap.apiKey || '').trim();
      if (!key) return false;
      if (typeof LearnGrant !== 'undefined' && LearnGrant.activeIn && LearnGrant.activeIn(snap, 'chat')) return false;
      return !QuickSetup.represents(snap);
    };
    if ($('quick-setup').children.length) {
      let on = false;
      try { await detailWriteRef.current; } catch (_) {}   // 先等在途的档位写入，别拿旧值盖掉用户刚点的档
      try { on = await settingsModel.readStoredDetail(); } catch (_) {}
      if (!forceQuick && !on) {
        let curNow = (opts && opts.cur) || null;
        if (!curNow) { try { curNow = await settingsModel.get(settingsModel.KEYS); } catch (_) { curNow = null; } }
        if (inferDetailIfCustom(curNow)) on = true;
      }
      // 只切档、不落盘（persist:false）：这里读出来的就是盘上的值，写回是多余的一笔。
      // forceQuick（byo 的 keyMode effect）例外：存储里的 optDetailMode=true 必须被忽略。
      await setDetailFn(forceQuick ? false : on, false);
      return;
    }
    // 回显：已经配过的 key 要在卡上看得见（QuickSetup.prefill：翻译那一路优先，退到朗读/转写）。
    // 2026-09-07 用户报「详细里有、快速里空」—— App 这里原来根本没传 prefill。
    let cur0 = (opts && opts.cur) || null;
    if (!cur0) {
      try { cur0 = await settingsModel.get(settingsModel.KEYS); } catch (_) { cur0 = {}; }
    }
    let pre = null;
    try { pre = QuickSetup.prefill(cur0 || {}); } catch (_) { pre = null; }
    const resolvedTarget = (typeof AppTargetLang !== 'undefined' && AppTargetLang.resolve)
      ? AppTargetLang.resolve(cur0 || {}, (typeof navigator !== 'undefined' && navigator.language) || '')
      : ((cur0 && cur0.targetLang) || 'zh-CN');
    // BEL-352：readSettings 必须走 PageSettings.read 返回 { ok, data }，不能返回裸 settingsModel.get()。
    const readQuick = () => (typeof PageSettings !== 'undefined' && PageSettings.read
      ? PageSettings.read(settingsModel.KEYS)
      : settingsModel.get(settingsModel.KEYS).then((data) => ({ ok: true, data: data || {} })));
    renderQuickSetup($('quick-setup'), {
      t,
      prefill: pre,
      readSettings: readQuick,
      replaceKeyTail: () => new Promise((res) => chrome.storage.local.get(['grantTail'], (v) => res((v && v.grantTail) || ''))),
      targetLang: resolvedTarget,
      disabled: typeof settingsModel.storeStatus === 'function' && settingsModel.storeStatus() === 'error',
      hideKeyLinks: typeof IapClient !== 'undefined' && IapClient.isAppStoreIapChannel({ flavor: typeof Registry !== 'undefined' ? Registry.flavor() : undefined }),
      // BEL-290：setup_apply_* 的归属面 —— 这是 App 设置页。
      surface: 'app_feature',
      onApply: (plan) => applyQuickSetup(plan, session, say),
      // 自检跑完之后才给回执，并且**用卡自己的结果**，不再测第二遍。
      onResults: (plan, results) => {
        try { if (typeof AppSetupDone !== 'undefined') AppSetupDone.show(plan && plan.tests, { results }); } catch (_) {}
      },
      // App 配完就没有下一步了，也没有网页可翻 —— 「现在翻一页看看」属于浏览器那一侧。
      showTry: false,
    });
    if (!$('quick-setup').children.length) {
      // 没有可一键的平台。不留空壳，也不给一个其中一边可证为空的二选一。
      // 旧 applyDetailMode(true) 的等价写法 —— 只切 UI，不落盘。
      setQuickAvail(false);
      detailRef.current = true;
      setDetailState(true);
      repaintEngineFields();
      return;
    }
    let on = false;
    try { await detailWriteRef.current; } catch (_) {}   // 同上：先等在途的档位写入
    try { on = await settingsModel.readStoredDetail(); } catch (_) {}
    if (!forceQuick && !on && inferDetailIfCustom(cur0)) on = true;
    // forceQuick：byo 已经把视图意图切到一键，绝不能把存储里的分项档再贴回来。
    await setDetailFn(forceQuick ? false : on, false);
  }

  // BEL-233 r3：额度卡上的「用自己的 key」把 keyMode 打开后，一键卡是**新挂载**的
  // （额度态下它整块不在 DOM）。#quick-setup 是命令式孤岛，不会自己长出来 —— 这里
  // 补一次 render，否则用户被滚到一张空卡上。正常打开设置时由 paintNow 的
  // setupQuickCard 负责，两条路不重复（keyMode 只在这次点击时变 true）。
  useEffect(() => {
    if (!keyMode) return;
    const h = settingsModel.hooks();
    // forceQuick：byo 刚把意图切到一键，这次重画必须忽略存储里的 optDetailMode=true。
    setupQuickCard(settingsModel.currentSession(), h.say, { forceQuick: true }).catch(() => {});
  }, [keyMode]);

  async function guardManualGrantPaste(storageKey, inputId, nextVal) {
    const cur = await settingsModel.get([storageKey]);
    const prev = (cur && cur[storageKey]) || '';
    if (!settingsModel.isManualGrantPaste(nextVal, prev)) return true;
    const inp = $(inputId);
    if (inp) inp.value = prev;
    const msg = t('grant_manual_paste_blocked', '免费额度令牌由系统自动发放，不能手填到这里；请改用「一键」里的免费额度，或填入自己的 API Key。');
    // 只走浮动 #settings-toast（3.2s 自动收起），不写宿主底栏 #status（避免切页后底沿残留红字）。
    showToast(msg, 3200);
    return false;
  }

  async function syncLiveNotes() {
    if (typeof LearnNotes === 'undefined' || !LearnNotes.configure) return;
    const cur = await settingsModel.get([
      'provider', 'apiKey', 'apiKeyOwner', 'apiBaseUrl', 'apiModel',
      'notesProvider', 'notesApiKey', 'notesKeyOwner', 'notesBaseUrl', 'notesModel',
    ]);
    LearnNotes.configure(LearnNotes.resolveConfig(cur));
  }

  // §9.2 in the app: write the SAME keys review.js reads, and reconfigure
  // LearnNotes immediately — review.js only reads settings once at bundle load,
  // so without this the 解析 entry would stay closed until the next launch and
  // a freshly pasted key would look like a broken feature. The gate itself is
  // re-asked per card (`capable()`), so the next card picks this up live.
  async function saveNotesCfg(opts) {
    const updateOwner = !(opts && opts.updateOwner === false);
    const cfgNow = {
      provider: $('notes-provider').value,
      apiKey: $('notes-api-key').value.trim(),
      apiBaseUrl: $('notes-base-url').value.trim(),
      apiModel: $('notes-model').value.trim(),
    };
    if (updateOwner && !(await guardManualGrantPaste('apiKey', 'notes-api-key', cfgNow.apiKey))) {
      return false;
    }
    if (updateOwner) {
      // BEL-266 / BEL-352：只在 key 输入框显式变更时写 apiKeyOwner（与 key 同笔落盘）；
      // 仅切换下拉或改地址/模型时不动 apiKeyOwner，保留 BEL-257 跨厂商防串用守卫。
      const saved = await settingsModel.saveModelKey(cfgNow, 'apiKey', cfgNow.apiKey, cfgNow.provider);
      if (notesCoreHandleRef.current && notesCoreHandleRef.current.setKeyOwner) {
        notesCoreHandleRef.current.setKeyOwner(saved.apiKeyOwner || '', cfgNow.apiKey);
      }
    } else {
      await settingsModel.set(cfgNow);
    }
    await syncLiveNotes();
    return true;
  }

  async function saveExplainCfg(opts) {
    const updateOwner = !(opts && opts.updateOwner === false);
    const prov = $('explain-provider');
    const keyEl = $('explain-api-key');
    const baseEl = $('explain-base-url');
    const modelEl = $('explain-model');
    if (!prov || !keyEl || !baseEl || !modelEl) return false;
    const cfgNow = {
      notesProvider: prov.value,
      notesApiKey: keyEl.value.trim(),
      notesBaseUrl: baseEl.value.trim(),
      notesModel: modelEl.value.trim(),
    };
    if (updateOwner && !(await guardManualGrantPaste('notesApiKey', 'explain-api-key', cfgNow.notesApiKey))) {
      return false;
    }
    if (updateOwner) {
      const saved = await settingsModel.saveModelKey(cfgNow, 'notesApiKey', cfgNow.notesApiKey, cfgNow.notesProvider);
      if (explainCoreHandleRef.current && explainCoreHandleRef.current.setKeyOwner) {
        explainCoreHandleRef.current.setKeyOwner(saved.notesKeyOwner || '', cfgNow.notesApiKey);
      }
    } else {
      await settingsModel.set(cfgNow);
    }
    await syncLiveNotes();
    return true;
  }
  // 换引擎时清空非空的接口地址，并说出来（interaction-spec 「接口地址字段」）。
  // 地址不能跨端点携带 —— 与下面 tts-engine 重置 voice 是同一条理由。对有默认端点的
  // 条目，清空恰好回到一个能工作的配置。返回是否真的清了，好让调用方给出提示：
  // 静默丢掉用户敲过的东西，正是这条规则要避免的那种失败。
  function clearEndpointOnEngineSwitch(inputId) {
    const el = $(inputId);
    if (!el || !el.value.trim()) return false;
    el.value = '';
    return true;
  }

  // §9.4 in the app: write the SAME keys review.js reads and reconfigure
  // LearnSpeech immediately — capable() is re-asked per card, so the next card
  // picks a freshly configured engine up live (same reasoning as the notes key).
  async function saveSttCfg(opts) {
    const updateOwner = !(opts && opts.updateOwner === false);
    const c = {
      sttEngine: $('stt-engine').value,
      sttApiKey: $('stt-api-key').value.trim(),
      sttBaseUrl: $('stt-base-url').value.trim(),
      sttModel: $('stt-model').value.trim(),
    };
    if (updateOwner && !(await guardManualGrantPaste('sttApiKey', 'stt-api-key', c.sttApiKey))) {
      return false;
    }
    let keyOwner = '';
    if (updateOwner) {
      // BEL-266 / BEL-352：仅在显式保存 STT key 时更新 sttKeyOwner；只切引擎/地址/模型不改 owner。
      const saved = await settingsModel.saveModelKey(c, 'sttApiKey', c.sttApiKey, c.sttEngine);
      keyOwner = saved.sttKeyOwner || '';
      if (sttCoreHandleRef.current && sttCoreHandleRef.current.setKeyOwner) {
        sttCoreHandleRef.current.setKeyOwner(keyOwner, c.sttApiKey);
      }
    } else {
      await settingsModel.set(c);
      const curOwner = await settingsModel.get(['sttKeyOwner']);
      keyOwner = (curOwner && curOwner.sttKeyOwner) || '';
    }
    if (typeof LearnSpeech !== 'undefined') {
      LearnSpeech.configure({
        engineId: c.sttEngine, apiKey: c.sttApiKey,
        keyOwner,
        baseUrl: c.sttBaseUrl, model: c.sttModel,
      });
    }
    return true;
  }

  // ── 引擎自检 ×3（与扩展 options 同一套语义：走功能真正用的传输、
  // 在途禁用、失败具名）。App 端的 key 是设备本地凭证（§7.2），
  // 能当场自检尤其重要——这里配错了，用户在复习页只会看到功能「不出现」。
  // 失败原因只有一份表：learn/engine-test.js 的 EngineTest.reason / format（四个页面共用）。
  // 2026-09-17 之前这里自留了一份旧表，缺 device_no_file 等新码，于是 App 把原始代码
  // 「✗ device_no_file」直接显示给用户 —— 正是 engine-test.js 文件头说的那种「同一个错误
  // 在两个页面说两种话」。删掉它，不再维护第二份。
  // 请求地址那一行（错误最常见的是地址填错，404 与 CORS 拒绝不带地址时读起来一样）
  // 也由 EngineTest.format 一并给出 —— 同一份，不在这里再拼一次。
  const runTest = (btnId, noteId, fn, onFail) => async () => {
    const btn = $(btnId), note = $(noteId);
    btn.disabled = true;
    note.textContent = t('engine_test_running', '测试中…');
    try {
      const r = await fn();
      note.textContent = EngineTest.format(r, null, t);
    } catch (e) {
      console.error('[engine-test]', (e && e.url) || '', e);
      note.textContent = EngineTest.format(null, e, t);
      if (typeof onFail === 'function') onFail(e);
    } finally { btn.disabled = false; }
  };

  // BEL-151：设备桥的四态互斥（ACCEPT-U1）。connected → 「断开此设备」+
  // 断开说明；pending → disabled「正在连接…」且**没有**断开；reconnect / unpaired
  // → 既有配对主按钮 + 既有说明。状态行文案来自 agent/copy.js 的锁。
  // 空的未连接状态不占位（hidden）。
  function paintPairStatus() {
    const btn = $('pair-device-btn');
    const hint = $('pair-device-hint');
    const el = $('pair-device-status');
    if (!btn || !hint || !el) return;
    let s = null;
    try { s = deviceBridgeHost.status(); } catch (_) { s = null; }
    const state = s && s.state ? s.state : 'unpaired';
    const connected = state === 'paired' && s && s.paired === true;
    const pending = state === 'pending';
    btn.textContent = connected ? DISCONNECT.label : (pending ? DISCONNECT.pending : PAIR_LABEL);
    btn.disabled = pending;
    btn.classList.add('secondary');
    btn.classList.toggle('danger', connected);
    btn.dataset.state = connected ? 'connected' : (pending ? 'pending' : (state === 'reconnect' ? 'reconnect' : 'unpaired'));
    btn.setAttribute('aria-busy', pending ? 'true' : 'false');
    hint.textContent = connected ? DISCONNECT.hint : PAIR_HINT;
    // `data-hb` is a non-visual read-back for the smoke: it proves the loop the
    // user cannot see actually stopped after an explicit disconnect.
    let hb = false;
    try { hb = deviceBridgeHost.isHeartbeatRunning(); } catch (_) { hb = false; }
    el.dataset.hb = hb ? '1' : '0';
    el.dataset.state = btn.dataset.state;
    const text = s && s.text ? s.text : '';
    el.textContent = text;
    el.hidden = !text;
  }


  // 1.21.2 泰语 Grok BYOK：intl 显示；china 隐藏。Key 只走 AppSecureStore，不写 chrome.storage。
  // App Store Guideline 3.1.1：不提供跳往第三方申请/购买 API Key 的外链。
  const THAI_GROK_KEY_ACCOUNT = 'thaiGrokSttApiKey';
  let thaiGrokKeyPresent = false;
  let thaiGrokKeyDraft = '';   // 本页未保存的粘贴（不清空前留在 input；不落盘明文到 storage）

  function isChinaFlavor() {
    try { return Registry.flavor() === 'china'; } catch (_) { return false; }
  }

  function refreshThaiGrokNokey() {
    const on = !!( $('thai-grok-enable') && $('thai-grok-enable').checked );
    const has = thaiGrokKeyPresent || !!(thaiGrokKeyDraft && thaiGrokKeyDraft.trim());
    const show = on && !has;
    if ($('thai-grok-nokey')) $('thai-grok-nokey').hidden = !show;
    if ($('thai-grok-nokey-scope')) $('thai-grok-nokey-scope').hidden = !show;
    if ($('thai-grok-key-row')) {
      try { $('thai-grok-key-row').style.opacity = on ? '' : '0.5'; } catch (_) {}
    }
  }

  async function paintThaiGrok(cur) {
    const block = $('thai-grok-block');
    if (!block) return;
    if (isChinaFlavor() || Registry.hostedOnly()) { block.hidden = true; return; }
    block.hidden = false;
    if ($('thai-grok-enable')) $('thai-grok-enable').checked = cur.thaiGrokStt === true;
    thaiGrokKeyPresent = false;
    thaiGrokKeyDraft = '';
    try {
      if (typeof AppSecureStore !== 'undefined' && AppSecureStore.get) {
        const r = await AppSecureStore.get(THAI_GROK_KEY_ACCOUNT);
        thaiGrokKeyPresent = !!(r && r.present);
      }
    } catch (_) { thaiGrokKeyPresent = false; }
    const input = $('thai-grok-key');
    if (input) {
      // 已配置：用掩码占位，不把真值填进 DOM（防截图/辅助功能泄露）。
      input.value = '';
      input.placeholder = thaiGrokKeyPresent
        ? t('thai_grok_key_masked', 'xai-••••••••')
        : t('thai_grok_key_placeholder', '粘贴 xAI API Key');
    }
    refreshThaiGrokNokey();
  }

  async function saveThaiGrokKeyFromInput() {
    const input = $('thai-grok-key');
    const raw = input ? String(input.value || '').trim() : '';
    if (!raw) return;
    thaiGrokKeyDraft = raw;
    try {
      if (typeof AppSecureStore !== 'undefined' && AppSecureStore.set) {
        const r = await AppSecureStore.set(THAI_GROK_KEY_ACCOUNT, raw);
        thaiGrokKeyPresent = !!(r && r.present);
      } else {
        // 无桥（浏览器单测壳）：不允许 storage 明文当唯一真源 —— 只留草稿提示。
        thaiGrokKeyPresent = false;
      }
    } catch (_) {}
    // 清掉旧 Debug 手灌，避免 Release 路径误读 storage。
    try { chrome.storage.local.remove(['thaiGrokSttApiKey']); } catch (_) {}
    if (input) {
      input.value = '';
      input.placeholder = thaiGrokKeyPresent
        ? t('thai_grok_key_masked', 'xai-••••••••')
        : t('thai_grok_key_placeholder', '粘贴 xAI API Key');
    }
    thaiGrokKeyDraft = '';
    refreshThaiGrokNokey();
  }

  async function clearThaiGrokKey() {
    thaiGrokKeyDraft = '';
    thaiGrokKeyPresent = false;
    try {
      if (typeof AppSecureStore !== 'undefined' && AppSecureStore.clear) {
        await AppSecureStore.clear(THAI_GROK_KEY_ACCOUNT);
      }
    } catch (_) {}
    try { chrome.storage.local.remove(['thaiGrokSttApiKey']); } catch (_) {}
    const input = $('thai-grok-key');
    if (input) {
      input.value = '';
      input.placeholder = t('thai_grok_key_placeholder', '粘贴 xAI API Key');
    }
    refreshThaiGrokNokey();
  }


  // 整页重画（旧 paint(session, say)）。session 现读 settingsModel.currentSession()
  // （设置页开着时登录态变了要用新的，见 model 那边注释）；say 动态取宿主钩子。
  async function paintNow() {
    const session = settingsModel.currentSession();
    const hooks = settingsModel.hooks();
    const say = hooks.say || (() => {});
    // BEL-362 P0-5：在首个 await 之前同步标记 uiLangNow.current，防止 #ui-lang 切换后
    // React 提交触发 useLayoutEffect([visibleUiLang]) 并发再跑一遍重复的 paintNow()。
    const visibleUiLang = PageText.getUiLang() || 'auto';
    uiLangNow.current = visibleUiLang;
    // 并行拉取全部独立数据源（一次 storage 读覆盖主表 + 额度 + 治理规则，并与 IDB 读并发）。
    const [cur, stats, reviews, items, sources] = await Promise.all([
      settingsModel.get(settingsModel.KEYS.concat(['grant', 'grantTail', 'grantBalance', 'learnRules'])),
      LearnStore.stats().catch(() => ({ total: 0, by: {} })),
      LearnStore.allReviews().catch(() => []),
      LearnStore.allItems().catch(() => []),
      LearnStore.allSources().catch(() => []),
    ]);
    // PageText is the in-memory language that the visible UI was just repainted
    // with. Storage can still be one event behind while the SettingsView React
    // tree has already switched; using PageText here avoids reverting the select
    // and the derived row labels to the previous locale.
    const latestUiLang = PageText.getUiLang() || 'auto';
    $('ui-lang').value = latestUiLang;
    uiLangNow.current = latestUiLang;
    $('target-lang').value = cur.targetLang || '';
    updateFollowLabel();
    // 主屏行的值直接取下拉当前显示的文字（界面语言 / 译成都是 t() 或 endonym 出来的，
    // 不在这里再写一份中文表）。
    try {
      const uiChoice = (($('ui-lang').selectedOptions[0] || {}).textContent || '');
      const targetChoice = (($('target-lang').selectedOptions[0] || {}).textContent || '');
      const followCode = (typeof AppTargetLang !== 'undefined' && AppTargetLang.resolve)
        ? AppTargetLang.resolve({ uiLang: visibleUiLang }, (typeof navigator !== 'undefined' && navigator.language) || '') : '';
      const followOpt = followCode && [...$('target-lang').options].find((o) => o.value === followCode);
      const followLangLabel = (followOpt && followOpt.textContent) || followCode || uiChoice;
      const localeText = settingsLocaleText(t, {
        uiLangText: uiChoice,
        targetLang: cur.targetLang,
        targetLangText: targetChoice,
        followLangLabel,
      });
      setUiLangText(localeText.uiLangText);
      // 「跟随界面语言（简体中文）」太长，行值只留短句；具体跟到哪门语言由子页说明。
      setTargetLangText(localeText.targetLangText);
      setFollowLabel(localeText.followLabel);
    } catch (_) {}
    setSignedIn(!!session);
    $('daily').value = cur.learnDailyNew != null ? cur.learnDailyNew : 15;
    $('tts-mode').value = cur.ttsMode || 'off';
    // 三组引擎孤岛同步存储值（不重建节点，保留 grantOnly / device- 选中保活与眼睛按钮）。
    populateStatic(cur);
    setTtsEngineId(String($('tts-engine').value));
    setTtsPreferredPack(String(cur.ttsPreferredPack || ''));
    setTtsFlagshipVoice(String(cur.ttsFlagshipVoice || 'Vivian'));
    paintTtsFields($('tts-engine').value);
    paintSttFields($('stt-engine') ? $('stt-engine').value : '');
    $('tts-auto').checked = !!cur.ttsAutoPlay;
    $('tts-rate').value = cur.ttsRate != null ? cur.ttsRate : 1;
    $('tts-rate-out').textContent = Number($('tts-rate').value).toFixed(1) + '×';
    paintRatePct();
    try {
      if (typeof RequestShape !== 'undefined' && RequestShape.prefetchOpenRouterCatalog) {
        const tr = (typeof LearnNotes !== 'undefined' && LearnNotes.resolveConfig)
          ? LearnNotes.resolveConfig(cur)
          : { provider: cur.provider || '', baseUrl: cur.apiBaseUrl || '', model: cur.apiModel || '' };
        if (!RequestShape.isOpenRouterRequest || RequestShape.isOpenRouterRequest(tr.baseUrl, tr.provider)) {
          RequestShape.prefetchOpenRouterCatalog(null, { model: String(tr.model || '').trim() });
        }
      }
    } catch (_) {}
    // `!== false`：默认开，且不需要往存储里播种默认值（见 src/app/driving-model.js 同款读法）。
    $('drive-play-notes').checked = cur.drivePlayNotes !== false;
    $('listen-capture').checked = cur.listenCapture !== false;
    if ($('subtitle-capture')) $('subtitle-capture').checked = cur.subtitleCapture !== false;
    // 「我的语言」没选过就跟着界面语言走 —— 只在读取时回落，不往存储播种默认值，
    // 这样用户改界面语言时它会跟着变，直到他自己选过一次。
    // 语言下拉在每次进设置页时重填：本机识别器支持的语种清单是探过桥才有的
    curLangsRef.current = {
      my: settingsModel.myLangOf(cur),
      other: ListenCore.baseCode(cur.listenOtherLang) || 'en',
    };
    paintListenPack();
    setDepsSettings(Object.assign({}, cur));
    $('listen-autospeak').checked = cur.listenAutoSpeak !== false;
    setAsrPreferred(String(cur.asrPreferredPack || ''));
    const spkOn = cur.listenSpeakerSep === true;
    const supOn = cur.listenSelfSuppress === true;
    setSpeakerSep(spkOn);
    setSelfSuppress(supOn);
    setConfirmClearSelf(false);
    probeSpeakerModel(spkOn, supOn);
    $('doc-capture').checked = cur.docCapture !== false;
    if ($('quick-enabled')) $('quick-enabled').checked = cur.quickEnabled !== false;
    $('doc-prefetch').checked = !!cur.docPrefetch;
    $('drive-preload-days').value = String(Number(cur.drivePreloadDays) > 0 ? Math.floor(Number(cur.drivePreloadDays)) : 0);
    resetPreload();
    refreshAudioCache();
    $('account-who').textContent = LearnAuth.displayName(session);
    paintPairStatus();

    if ($('explain-block')) $('explain-block').open = !!cur.notesProvider;
    setCorpusTotal(stats.total);
    setCorpusTick((x) => x + 1);

    await Promise.all([
      paintVoices(cur.ttsVoice || ''),
      paintThaiGrok(cur),
      paintGovernance({ cur, items, sources }),
      paintGrant(session, { cur }).then(() => setupQuickCard(session, say, { cur })),
    ]);
  }

  // ── 接线（旧 wire() 的全部 addEventListener，一次性）──────────────────────
  useEffect(() => {
    // 先把三张引擎下拉、语言下拉与「跟随」文案填上 —— paintNow 之前下拉必须已有
    // 选项，语言下拉的语种清单也要在探桥结果到来之前先按注册表铺一遍。
    populateStatic();

    // N24v2：一键/分项互斥 —— 点另一档先确认（覆盖，不是展开/收起）。
    // BEL-231：主屏额度卡与引擎子页各有一颗 segmented；同一份 detail 状态、同一套
    // 确认框。id 不同只是 DOM 唯一，不是第二套逻辑。主屏那颗是 React onClick
    // （它会随额度卡一起条件渲染），引擎子页这颗常驻，仍在这里接一次。
    const wireModeTabs = (quickId, detailId) => {
      const q = $(quickId), d = $(detailId);
      if (!q || !d) return;
      q.addEventListener('click', () => switchMode(true));
      d.addEventListener('click', () => switchMode(false));
    };
    wireModeTabs('mode-quick', 'mode-detail');
    $('app-adv-hint-go').addEventListener('click', () => { setDetailFn(false); try { $('quick-setup-card').scrollIntoView({ block: 'start' }); } catch (_) {} });

    // Persist on change, not behind a Save button. There is no multi-field state to
    // keep consistent here, and a Save button is one more thing to forget to press.
    $('daily').addEventListener('change', async () => {
      const n = Math.max(1, Math.min(200, parseInt($('daily').value, 10) || 15));
      $('daily').value = n;
      await settingsModel.set({ learnDailyNew: n });
      showToast(t('toast_saved', '已保存'));
    });
    // r2 的「每天新卡」是 stepper，不是一个裸 number 输入。两个键只改同一个值、
    // 派发同一个 change —— 落的还是 learnDailyNew，没有第二套状态。
    const bumpDaily = (delta) => {
      const n = Math.max(1, Math.min(200, (parseInt($('daily').value, 10) || 15) + delta));
      $('daily').value = n;
      $('daily').dispatchEvent(new Event('change'));
    };
    $('daily-minus').addEventListener('click', () => bumpDaily(-1));
    $('daily-plus').addEventListener('click', () => bumpDaily(1));
    // 界面语言：**改完立刻生效，不等下次启动**（interaction-spec「Switching applies live」）。
    // 三件事要一起做，漏一件都是「改了没反应」：
    //   1. PageText.setUiLang —— 之后每一次 t() 才走新 locale；静态标签由 useT 的
    //      重渲染换（旧版这里是手涂 paintStatic 的活）
    //   2. 重填下拉与「跟随」文案 —— 选项文字是 t() 出来的，不会自己变
    //   3. AppDriving.refreshEntry —— 播客模式入口按 uiLang 有没有语音做门控（§9.5），
    //      换了语言而不重算，入口会停在上一个语言的结论上
    $('ui-lang').addEventListener('change', async () => {
      const v = $('ui-lang').value || 'auto';
      await settingsModel.set({ uiLang: v });
      try { PageText.setUiLang(v); } catch (_) {}
      populateStatic();
      // The two locale effects use uiLangNow as their guard. Setting it here
      // before paintNow() would make both guards think the sheet was already
      // painted and skip the only call that refreshes the summary state and
      // the grant card. Let paintNow() own that marker after the actual paint.
      await paintNow();
      try { document.documentElement.lang = PageText.effectiveLocale().replace('_', '-'); } catch (_) {}
      try { AppDriving.refreshEntry(); } catch (_) {}
      showToast(t('toast_lang_saved', '语言已保存'));
    });
    // 空值 = 跟随界面语言：**删键**而不是存空串，存储里只有用户明说过的选择。
    $('target-lang').addEventListener('change', async () => {
      const v = $('target-lang').value;
      if (v) await settingsModel.set({ targetLang: v }); else await new Promise((r) => chrome.storage.local.remove(['targetLang'], r));
      showToast(t('toast_lang_saved', '语言已保存'));
    });
    $('tts-mode').addEventListener('change', async () => {
      await settingsModel.set({ ttsMode: $('tts-mode').value });
      showToast(t('toast_saved', '已保存'));
    });
    // Every speech knob reconfigures LearnTTS LIVE, not just at next launch —
    // same reasoning as the notes key (review.js reads settings once at bundle
    // load, and "pick an engine, tap ▶, silence" would read as broken).
    $('tts-engine').addEventListener('change', async () => {
      // interaction-spec 全局原则: paintVoices can stall up to 1.5s on voice
      // discovery — the select locks so a second change can't interleave.
      const sel = $('tts-engine');
      sel.disabled = true;
      try {
        const id = sel.value;
        // BEL-352：换语音引擎清空旧自定义端点（与 notes/stt 和扩展一致），且绝不改写 ttsKeyOwner
        // （保留 BEL-257 跨厂商防串用守卫）。BEL-380：换引擎同步清空残留 ttsModel。
        const cleared = clearEndpointOnEngineSwitch('tts-base-url') || ttsClearedRef.current;
        ttsClearedRef.current = false;
        const clearedModel = ttsModelClearedRef.current;
        ttsModelClearedRef.current = false;
        const ttsKey = $('tts-api-key').value.trim();
        const patch = { ttsEngine: id, ttsVoice: '' };
        if (cleared || clearedModel) patch.ttsBaseUrl = '';
        if (clearedModel) patch.ttsModel = '';
        await settingsModel.set(patch);
        setTtsEngineId(id);
        showToast(cleared ? t('toast_endpoint_cleared', '换引擎了，接口地址已清空') : t('toast_saved', '已保存'));
        const curOwner = await settingsModel.get(['ttsKeyOwner']);
        const ttsKeyOwner = (curOwner && curOwner.ttsKeyOwner) || '';
        // 选了引擎而朗读模式还是「关」= 配好了却永远不出声的语音。一键配置早就是这条
        // 规则（quick-setup.js：ttsMode off → assist）；手动路径不做，配完 key ▶ 照样不出现。
        if (id && $('tts-mode').value === 'off') {
          $('tts-mode').value = 'assist';
          await settingsModel.set({ ttsMode: 'assist' });
        }
        // 显式切语音引擎时清掉短 TTL 缓存，确保拿到最新模型状态（verify-listen S3/S4c）。
        try {
          if (typeof NativeSpeech !== 'undefined' && NativeSpeech.invalidateTtsProbe) {
            NativeSpeech.invalidateTtsProbe();
          }
        } catch (_) {}
        paintTtsFields(id);
        await paintVoices('');
        settingsModel.liveTtsConfigure({
          engineId: $('tts-engine').value,
          apiKey: ttsKey,
          keyOwner: ttsKeyOwner,
          baseUrl: $('tts-base-url').value.trim(),
          model: $('tts-model').value.trim(),
          voice: $('tts-voice').value,
        });
        // 换引擎会换掉整个音频缓存键（cacheKey 含 engineId/model/voice），所以已经
        // 算好的账单和缓存读数都过期了。
        resetPreload();
        await refreshAudioCache();
      } finally { sel.disabled = false; }
    });
    for (const id of ['tts-api-key', 'tts-base-url', 'tts-model']) {
      $(id).addEventListener('change', async () => {
        const c = {
          ttsApiKey: $('tts-api-key').value.trim(),
          ttsBaseUrl: $('tts-base-url').value.trim(),
          ttsModel: $('tts-model').value.trim(),
        };
        let keyOwner = '';
        if (id === 'tts-api-key') {
          if (!(await guardManualGrantPaste('ttsApiKey', 'tts-api-key', c.ttsApiKey))) return;
          // BEL-266 / BEL-352：只在手动编辑 TTS key 时写 ttsKeyOwner；改地址/模型不覆写 owner。
          const saved = await settingsModel.saveModelKey(c, 'ttsApiKey', c.ttsApiKey, $('tts-engine').value);
          keyOwner = saved.ttsKeyOwner || '';
          if (ttsCoreHandleRef.current && ttsCoreHandleRef.current.setKeyOwner) {
            ttsCoreHandleRef.current.setKeyOwner(keyOwner, c.ttsApiKey);
          }
        } else {
          await settingsModel.set(c);
          const curOwner = await settingsModel.get(['ttsKeyOwner']);
          keyOwner = (curOwner && curOwner.ttsKeyOwner) || '';
        }
        settingsModel.liveTtsConfigure({
          engineId: $('tts-engine').value,
          apiKey: c.ttsApiKey,
          keyOwner: keyOwner,
          baseUrl: c.ttsBaseUrl,
          model: c.ttsModel,
          voice: $('tts-voice').value,
        });
        showToast(t('toast_saved', '已保存'));
      });
    }
    $('tts-voice').addEventListener('change', async () => {
      await settingsModel.set({ ttsVoice: $('tts-voice').value });
      const curOwner = await settingsModel.get(['ttsKeyOwner']);
      settingsModel.liveTtsConfigure({
        engineId: $('tts-engine').value,
        apiKey: $('tts-api-key').value.trim(),
        keyOwner: (curOwner && curOwner.ttsKeyOwner) || '',
        baseUrl: $('tts-base-url').value.trim(),
        model: $('tts-model').value.trim(),
        voice: $('tts-voice').value,
      });
      showToast(t('toast_saved', '已保存'));
    });
    $('tts-auto').addEventListener('change', async () => {
      await settingsModel.set({ ttsAutoPlay: $('tts-auto').checked });
      showToast(t('toast_saved', '已保存'));
    });
    $('tts-rate').addEventListener('input', () => {
      $('tts-rate-out').textContent = Number($('tts-rate').value).toFixed(1) + '×';
      paintRatePct();
    });
    $('tts-rate').addEventListener('change', async () => {
      const r = Number($('tts-rate').value);
      await settingsModel.set({ ttsRate: r });
      LearnTTS.configure(Object.assign({}, LearnTTS.config, { rate: r }));
      showToast(t('toast_saved', '已保存'));
    });
    // Voices can land AFTER the settings page painted (loadVoices' timeout path);
    // re-populate so the picker never sits empty on a machine full of voices.
    // Only meaningful for the browser engine — registry voice lists are static.
    LearnTTS.onVoicesChanged(() => {
      const e = settingsModel.engineById($('tts-engine').value);
      if (e && e.type === 'browser') settingsModel.get(['ttsVoice']).then((c) => paintVoices(c.ttsVoice || ''));
    });

    $('notes-provider').addEventListener('change', async () => {
      setLastTestFailed(false);
      const cleared = clearEndpointOnEngineSwitch('notes-base-url') || notesClearedRef.current;
      notesClearedRef.current = false;
      notesModelClearedRef.current = false;
      paintNotesFields($('notes-provider').value);
      await saveNotesCfg({ updateOwner: false });
      const msg = cleared ? t('toast_endpoint_cleared', '换引擎了，接口地址已清空') : t('toast_provider_saved', '翻译引擎已保存');
      showToast(msg);
    });
    for (const id of ['notes-api-key', 'notes-base-url', 'notes-model']) {
      $(id).addEventListener('change', async () => {
        setLastTestFailed(false);
        const okSave = await saveNotesCfg({ updateOwner: id === 'notes-api-key' });
        if (okSave) showToast(t('toast_saved', '已保存'));
      });
    }
    if ($('explain-provider')) {
      $('explain-provider').addEventListener('change', async () => {
        const cleared = clearEndpointOnEngineSwitch('explain-base-url') || explainClearedRef.current;
        explainClearedRef.current = false;
        explainModelClearedRef.current = false;
        paintExplainFields();
        await saveExplainCfg({ updateOwner: false });
        const msg = cleared ? t('toast_endpoint_cleared', '换引擎了，接口地址已清空') : t('toast_saved', '已保存');
        showToast(msg);
      });
      for (const id of ['explain-api-key', 'explain-base-url', 'explain-model']) {
        if ($(id)) {
          $(id).addEventListener('change', async () => {
            const okSave = await saveExplainCfg({ updateOwner: id === 'explain-api-key' });
            if (okSave) showToast(t('toast_saved', '已保存'));
          });
        }
      }
    }

    $('listen-capture').addEventListener('change', () => { settingsModel.set({ listenCapture: $('listen-capture').checked }); });
    if ($('subtitle-capture')) $('subtitle-capture').addEventListener('change', () => { settingsModel.set({ subtitleCapture: $('subtitle-capture').checked }); });
    $('listen-autospeak').addEventListener('change', () => { settingsModel.set({ listenAutoSpeak: $('listen-autospeak').checked }); });
    if ($('thai-grok-enable')) {
      $('thai-grok-enable').addEventListener('change', async () => {
        await settingsModel.set({ thaiGrokStt: $('thai-grok-enable').checked === true });
        refreshThaiGrokNokey();
      });
    }
    if ($('thai-grok-key')) {
      $('thai-grok-key').addEventListener('change', () => { saveThaiGrokKeyFromInput(); });
      $('thai-grok-key').addEventListener('input', () => {
        thaiGrokKeyDraft = String($('thai-grok-key').value || '');
        refreshThaiGrokNokey();
      });
    }
    if ($('thai-grok-key-clear')) {
      $('thai-grok-key-clear').addEventListener('click', () => { clearThaiGrokKey(); });
    }
    $('doc-capture').addEventListener('change', () => { settingsModel.set({ docCapture: $('doc-capture').checked }); });
    // 快速翻译：这一块只在原生回了 quick-caps 时显示（macOS）；AppQuickHost 订阅设置总线，开关一变菜单栏就跟着变。
    if ($('quick-enabled')) {
      $('quick-enabled').addEventListener('change', () => { settingsModel.set({ quickEnabled: $('quick-enabled').checked }); });
      if (typeof AppQuickHost !== 'undefined') AppQuickHost.onCaps((c) => { $('g-quick').hidden = !(c && c.resident); paintEnhanced(); });
      // 增强取词：开关显示为「开」当且仅当 用户想开 **且** 系统权限真的在。其余情形旁边那一行说明为什么。
      $('quick-enhanced').addEventListener('change', async () => {
        const want = $('quick-enhanced').checked;
        $('quick-enhanced').checked = await AppQuickHost.setEnhanced(want);
        paintEnhanced();
      });
      $('quick-enhanced-relaunch').addEventListener('click', () => AppQuickHost.relaunch());
      $('quick-enhanced-privacy').addEventListener('click', () => AppQuickHost.openPrivacy());
      try { chrome.storage.onChanged.addListener((ch) => { if (ch && (ch.quickEnhanced || ch.quickEnhancedNote)) paintEnhanced(); }); } catch (_) {}
      // M-7 的那几行（快捷键录制、存入复习库、登录时启动、屏幕录制状态、服务菜单直达）在 app/quick-settings.js。
      if (typeof AppQuickSettings !== 'undefined') AppQuickSettings.wire();
      if (typeof AppSysSettings !== 'undefined') AppSysSettings.wire();
    }
    $('doc-prefetch').addEventListener('change', () => { settingsModel.set({ docPrefetch: $('doc-prefetch').checked }); });
    $('listen-pack-dl').addEventListener('click', downloadListenPack);
    $('tts-offline-dl').addEventListener('click', downloadTtsPack);
    $('drive-play-notes').addEventListener('change', () => {
      settingsModel.set({ drivePlayNotes: $('drive-play-notes').checked });
      resetPreload();     // 开关变了，账单就过期了 —— 不能让它继续代表旧的计划
    });
    $('drive-preload-days').addEventListener('change', () => {
      settingsModel.set({ drivePreloadDays: Number($('drive-preload-days').value) || 0 });
      resetPreload();
    });

    // 第一下算账、第二下开跑、跑起来之后是停止键（§9.5 / §9.2 修订后的四个构成要件）。
    $('btn-drive-preload').addEventListener('click', async () => {
      const btn = $('btn-drive-preload');
      const note = $('drive-preload-note');

      if (preloadState.current === 'running') { preloadStop.current = true; btn.disabled = true; return; }

      if (preloadState.current === 'idle') {
        btn.disabled = true;
        note.textContent = t('drive_preload_pricing', '正在核对本机已有的内容…');
        let p;
        try {
          p = await AppDriving.preloadPlan(Number($('drive-preload-days').value) || 0);
        } catch (_) { p = null; }
        btn.disabled = false;
        if (!p || !p.ok) {
          note.textContent = t('settings_read_failed_short', '读不到已保存的设置，请稍后再试');
          return;
        }
        note.textContent = settingsModel.priceText(p);
        if (!p.cards.length) return;
        // 全都已经在本机了就不必再点第二下 —— 一个「确认花 0 次调用」的按钮是噪音。
        if (!p.audioMissing && !p.notesMissing && !p.trMissing) {
          note.textContent = settingsModel.priceText(p) + '\n' + t('drive_preload_ready', '这些内容已经全在本机，路上不需要联网。');
          return;
        }
        preloadPlanned.current = p;
        preloadState.current = 'pending';
        btn.textContent = t('drive_preload_confirm', '确认预载（约 {n} 次付费调用）')
          .replace('{n}', String(p.notesMissing + p.trMissing + (p.audioCacheable ? p.audioMissing : 0)));
        return;
      }

      // pending → running
      const p0 = preloadPlanned.current;
      if (!p0) { resetPreload(); return; }
      preloadState.current = 'running';
      preloadStop.current = false;
      btn.textContent = t('drive_preload_stop', '停止');
      // 状态是在 await 之前就翻的，所以同一下点击派发两次事件时，第二次落在 running
      // 分支上会把刚开跑的这一轮立刻停掉。上面的 markup 注释记着那个坑；这里再挡一道，
      // 因为「点两下」在真机上还有别的来路（双击、辅助功能的重复激活）。
      preloadPlanned.current = null;
      const planned = p0;
      const r = await AppDriving.preloadRun(planned, {
        shouldStop: () => preloadStop.current,
        onProgress: ({ done, total }) => {
          note.textContent = t('drive_preload_progress', '预载中 {done}/{total}…')
            .replace('{done}', String(done)).replace('{total}', String(total));
        },
      });
      resetPreload();
      note.textContent = settingsModel.tallyText(r);
      await refreshAudioCache();
    });

    $('btn-drive-clear-audio').addEventListener('click', () => clearAudioCache());
    $('stt-engine').addEventListener('change', async () => {
      const cleared = clearEndpointOnEngineSwitch('stt-base-url') || sttClearedRef.current;
      sttClearedRef.current = false;
      sttModelClearedRef.current = false;
      paintSttFields($('stt-engine').value);
      await saveSttCfg({ updateOwner: false });
      const msg = cleared ? t('toast_endpoint_cleared', '换引擎了，接口地址已清空') : t('toast_saved', '已保存');
      showToast(msg);
    });
    for (const id of ['stt-api-key', 'stt-base-url', 'stt-model']) {
      $(id).addEventListener('change', async () => {
        const okSave = await saveSttCfg({ updateOwner: id === 'stt-api-key' });
        if (okSave) showToast(t('toast_saved', '已保存'));
      });
    }

    $('btn-test-notes').addEventListener('click', runTest('btn-test-notes', 'test-notes-note', async () => {
      const draft = readAdvancedDraft(document);
      if (draft && Object.keys(draft).length) await settingsModel.set(draft);
      await saveNotesCfg({ updateOwner: false });
      const targetLang = (typeof AppTargetLang !== 'undefined' && AppTargetLang.resolve)
        ? AppTargetLang.resolve({ targetLang: $('target-lang').value, uiLang: uiLangNow.current }, (typeof navigator !== 'undefined' && navigator.language) || '')
        : ($('target-lang').value || 'zh-CN');
      const testProv = $('notes-provider').value;
      const testBase = $('notes-base-url').value.trim();
      const testModel = $('notes-model').value.trim();
      if (typeof RequestShape !== 'undefined' && RequestShape.ensureOpenRouterCatalog) {
        await RequestShape.ensureOpenRouterCatalog(testBase, testProv, testModel);
      }
      const r = await EngineTest.translation({
        provider: testProv,
        apiKey: $('notes-api-key').value.trim(),
        baseUrl: testBase,
        model: testModel,
        targetLang,
        surface: 'setup_fields',
      });
      setLastTestFailed(false);
      return r;
    }, () => setLastTestFailed(true)));
    if ($('btn-test-explain')) {
      $('btn-test-explain').addEventListener('click', runTest('btn-test-explain', 'test-explain-note', async () => {
        await saveExplainCfg({ updateOwner: false });
        const snap = await settingsModel.get([
          'provider', 'apiKey', 'apiKeyOwner', 'apiBaseUrl', 'apiModel',
          'notesProvider', 'notesApiKey', 'notesKeyOwner', 'notesBaseUrl', 'notesModel',
        ]);
        return EngineTest.notes(snap, 'setup_fields');
      }));
    }
    $('btn-test-stt').addEventListener('click', runTest('btn-test-stt', 'test-stt-note', async () => {
      await saveSttCfg({ updateOwner: false });
      return EngineTest.stt({
        engineId: $('stt-engine').value,
        apiKey: $('stt-api-key').value.trim(),
        baseUrl: $('stt-base-url').value.trim(),
        model: $('stt-model').value.trim(),
        surface: 'setup_fields',
      });
    }));
    // 语音是「听得见才算通」，所以试听而不是探活——与扩展 options 的试听同义。
    let ttsTestSeq = 0;
    $('btn-tts-test').addEventListener('click', async () => {
      const btn = $('btn-tts-test'), note = $('test-tts-note');
      const seq = ++ttsTestSeq;
      btn.disabled = true;
      // 试听是**播放**不是探活，所以不走 EngineTest 的四条传输；但地址写错离线就能判，
      // 补这一句，语义不变（2026-09-21，#385 —— 与扩展 options 的试听同一处改动）。
      const hint = EngineTest.shapeHint($('tts-base-url').value, t);
      if (hint) { note.textContent = '✗ ' + hint; btn.disabled = false; return; }
      note.textContent = t('tts_testing', '正在合成…');
      try {
        const c = {
          ttsApiKey: $('tts-api-key').value.trim(),
          ttsBaseUrl: $('tts-base-url').value.trim(),
          ttsModel: $('tts-model').value.trim(),
        };
        const before = await settingsModel.get(['ttsApiKey', 'ttsKeyOwner']);
        let keyOwner = (before && before.ttsKeyOwner) || '';
        if (c.ttsApiKey !== ((before && before.ttsApiKey) || '')) {
          if (!(await guardManualGrantPaste('ttsApiKey', 'tts-api-key', c.ttsApiKey))) {
            note.textContent = '';
            return;
          }
          const saved = await settingsModel.saveModelKey(c, 'ttsApiKey', c.ttsApiKey, $('tts-engine').value);
          keyOwner = saved.ttsKeyOwner || '';
        } else {
          await settingsModel.set(c);
        }
        settingsModel.liveTtsConfigure({
          engineId: $('tts-engine').value,
          apiKey: c.ttsApiKey,
          keyOwner: keyOwner,
          baseUrl: c.ttsBaseUrl,
          model: c.ttsModel,
          voice: $('tts-voice').value,
        });
        // 设备内置朗读首次要下载模型：进度画在结果行上（四处首播同一个入口，§9.1.1），完了重画离线模型行
        const sample = t('tts_test_sample', 'This is what your review cards will sound like.');
        const sampleLang = (LearnTTS.scriptLang && LearnTTS.scriptLang(sample)) || 'en';
        const r = await LearnTTS.speak(sample, sampleLang, {
          onProgress: (m) => { note.textContent = t('tts_pack_downloading', '正在下载离线朗读 · {lang} · {pct}%').replace('{lang}', m.locale || '').replace('{pct}', String(Math.round((Number(m.fraction) || 0) * 100))); },
        });
        const playAt = Date.now();
        note.textContent = r.ok ? (r.fallback === 'lang' ? t('tts_test_ok_fallback', '播放中 · 离线朗读不含这门语言，用系统语音') : t('tts_test_ok', '播放中')) : ('✗ ' + LearnTTS.reason(r.reason, t));
        paintTtsPack($('tts-engine').value);
        if (r.ok) {
          refreshAudioCache();
          let guardTimer = null;
          try {
            await Promise.race([
              (r.done || Promise.resolve()).catch(() => {}),
              new Promise((res) => { guardTimer = setTimeout(res, 15000); }),
            ]);
          } finally {
            if (guardTimer) clearTimeout(guardTimer);
          }
          if (r.fallback !== 'lang') {
            const left = Math.max(0, 600 - (Date.now() - playAt));
            if (left === 0) { if (ttsTestSeq === seq) note.textContent = ''; }
            else setTimeout(() => { if (ttsTestSeq === seq) note.textContent = ''; }, left);
          }
        }
      } finally { btn.disabled = false; }
    });

    // 反馈 / 讨论 / 评分。MTFeedback.open 在宿主 App 里走原生桥（window.open 在 WKWebView 里
    // 是哑的），且**同步**发生在点击里 —— 别在它前面 await。
    $('feedback-mail').addEventListener('click', () => { MTFeedback.open(MTFeedback.mailtoUrl('app')); });
    if ($('feedback-discuss')) {
      $('feedback-discuss').addEventListener('click', () => { MTFeedback.open(MTFeedback.discussUrl()); });
    }
    // 诊断日志（§0.6.1）：复制 = 导出全文进剪贴板（按钮点击是手势，WKWebView 允许写剪贴板）
    $('diag-copy').addEventListener('click', async () => {
      const txt = (typeof DiagLog !== 'undefined' && DiagLog.exportText) ? DiagLog.exportText() : '';
      let okFlag = false;
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(txt);
          okFlag = true;
        }
      } catch (_) {
        try { const ta = document.createElement('textarea'); ta.value = txt; document.body.appendChild(ta); ta.select(); okFlag = document.execCommand('copy'); ta.remove(); } catch (_) {}
      }
      const done = $('diag-copied'); if (done) { done.hidden = !okFlag; setTimeout(() => { done.hidden = true; }, 1600); }
    });
    $('diag-clear').addEventListener('click', () => { try { DiagLog.clear(); } catch (_) {} });
    const diagUploadToggle = $('diag-upload-on');
    if (diagUploadToggle) {
      const readUp = (typeof DiagLog !== 'undefined' && DiagLog.isUploadEnabled)
        ? DiagLog.isUploadEnabled()
        : new Promise((res) => { try { chrome.storage.local.get(['mtDiagUpload'], (v) => res(!(v && v.mtDiagUpload === false))); } catch (_) { res(true); } });
      readUp.then((on) => { diagUploadToggle.checked = !!on; }).catch(() => {});
      diagUploadToggle.addEventListener('change', () => {
        const on = diagUploadToggle.checked;
        if (typeof DiagLog !== 'undefined' && DiagLog.setUploadEnabled) DiagLog.setUploadEnabled(on);
        else { try { chrome.storage.local.set({ mtDiagUpload: on }, () => {}); } catch (_) {} }
      });
    }
    const diagAudioToggle = $('diag-audio-on');
    if (diagAudioToggle) {
      try { chrome.storage.local.get(['mtDiagAudio'], (v) => { diagAudioToggle.checked = !!(v && v.mtDiagAudio); }); } catch (_) {}
      diagAudioToggle.addEventListener('change', () => {
        try { chrome.storage.local.set({ mtDiagAudio: diagAudioToggle.checked }, () => {}); } catch (_) {}
      });
    }
    $('feedback-rate').addEventListener('click', () => { MTFeedback.open(MTFeedback.rateUrl()); });
    // 匿名用量事件的开关：独立键（tm:on），不进任何 saveAll。
    // 有 MT_TELEMETRY 就亮出整块（中国版与国际版同一句、同一个开关）。
    try {
      if (Registry.telemetryEnabled() && typeof MTTelemetry !== 'undefined') {
        $('telemetry-block').hidden = false;
        setTelemetryAvailable(true);
        MTTelemetry.enabled().then((on) => { $('telemetry-on').checked = !!on; setTelemetryOn(!!on); });
        $('telemetry-on').addEventListener('change', () => {
          setTelemetryOn($('telemetry-on').checked);
          MTTelemetry.setEnabled($('telemetry-on').checked);
        });
        const what = $('telemetry-what');
        if (what) what.addEventListener('click', () => {
          const hooks = settingsModel.hooks();
          if (hooks.openExternal) hooks.openExternal(withUtm(Registry.telemetryPrivacyUrl(), 'settings_privacy'));
        });
      }
    } catch (_) {}

    // BEL-151 设备桥（Mac P0）。入口只在 Mac 揭开（JSX 的 hidden），这里仍判空 ——
    // iPhone 上按钮在 DOM 里但点不到，加监听无害。同一个按钮按状态互斥：
    // connected → 独立断开确认 sheet（≠ 配对卡 / open_setup Confirm）；
    // pending → 不响应；其余 → 既有配对确认卡。
    const pairBtn = $('pair-device-btn');
    let pairBusy = false;
    if (pairBtn) {
      pairBtn.addEventListener('click', async () => {
        if (pairBusy) return;
        let snap = null;
        try { snap = deviceBridgeHost.status(); } catch (_) { snap = null; }
        if (snap && snap.state === 'pending') return;
        pairBusy = true;
        try {
          if (snap && snap.state === 'paired' && snap.paired) {
            // ACCEPT-U4: its own destructive sheet, not the pair_device card and
            // not the open_setup 「允许这一次」 Confirm. Cancel is a no-op.
            const ok = await LearnDialog.confirm(
              DISCONNECT.confirmTitle + '\n' + DISCONNECT.confirmBody,
              { ok: DISCONNECT.confirmOk, cancel: DISCONNECT.confirmCancel, danger: true });
            if (!ok) return;
            pairBtn.disabled = true;
            await deviceBridgeHost.disconnect();
            return;
          }
          pairBtn.disabled = true;
          const hooks = settingsModel.hooks();
          await deviceBridgeHost.pair({ onSignIn: () => { if (hooks.onSignIn) hooks.onSignIn(); } });
        } catch (_) {
          // 卡片自己收口；宿主级异常不许被说成「已配对」/「已断开」。
        } finally {
          pairBusy = false;
          paintPairStatus();
        }
      });
    }
    deviceBridgeHost.onStatus(() => paintPairStatus());
    paintPairStatus();

    $('settings-signout').addEventListener('click', async () => {
      const btn = $('settings-signout');
      btn.disabled = true;
      try { await settingsModel.hooks().onSignOut(); } finally { btn.disabled = false; }
    });

    $('delete-account').addEventListener('click', async () => {
      // Destructive and irreversible, so it asks — and the question names what goes,
      // rather than a generic 「确定吗」 that the user answers without reading.
      if (!(await LearnDialog.confirm(t('app_set_confirm_delete', '确定要删除账号吗？服务器上的所有内容会被永久移除，无法恢复。'), { danger: true }))) return;
      $('delete-account').disabled = true;
      showToast(t('app_set_deleting', '正在删除…'));
      try {
        const r = await LearnAuth.deleteAccount();
        if (r && r.account === false) {
          showToast(t('sync_deleted_partial', '云端数据已删除，但账号没能删掉（{why}）。可以重试或联系我们。')
            .replace('{why}', String(r.reason || '')), 4200);
          return;
        }
        const h = settingsModel.hooks();
        if (h.say) h.say(t('app_set_deleted', '账号已删除。'));
        // BEL-354：删号成功后直接执行登出与令牌/同步游标清理，不再弹出第二次退出确认框。
        await settingsModel.hooks().onSignOut({ skipConfirm: true, deleted: true });
      } catch (e) {
        showToast(String((e && e.message) || e), 4200);
      } finally {
        $('delete-account').disabled = false;
      }
    });
  }, []);

  // ─── BEL-198 / BEL-231：≥720 侧栏单 pane ─────────────────────────────────
  // 侧栏只用 CSS 显隐（`#settings-nav` 永远没有 hidden 属性，见 app/style.css）；
  // 各页则只切 hidden、**永不 remove()** —— 这一页按字面量 id 读控件。
  // 切 pane 只 setPage：hidden 由 React 从 page 派生（宽窗一次只揭一节），不再命令式
  // 写 DOM —— 命令式那半在 React 之后会被下一次重渲染盖回去，正是旧注释说的两条机制。
  function showPane(secId) {
    pageRef.current = secId;
    setPage(secId);
    if (secId === 'sec-langpacks') { try { repaintEngineFields(); } catch (_) {} }
  }

  // shell 的 openSettings(anchorId) 会在落点元素上加 .anchor-flash（在 paint 之后）。
  // 落点可能在未点开的子页（例如 tts-engine / set-pack-manage / sec-account）：
  // 窄窗切到对应子页（.sec-sub 优先），宽窗落到外层 .sec（浅组已平铺），再滚一次。
  useEffect(() => {
    const box = $('app-settings');
    if (!box || typeof MutationObserver === 'undefined') return undefined;
    const mo = new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.attributeName !== 'class') continue;
        const el = m.target;
        if (!el || el.nodeType !== 1 || !el.classList.contains('anchor-flash')) continue;
        const home = el.closest('#settings-home');
        const sub = el.closest('#app-settings .sec-sub');
        const sec = el.closest('#app-settings .sec');
        if (!home && !sec) continue;
        if (home) {
          pageRef.current = 'home';
          setPage('home');
        } else {
          const targetPage = (!wideRef.current && sub) ? sub.id : sec.id;
          if (pageRef.current !== targetPage) {
            pageRef.current = targetPage;
            if (!wideRef.current && sub) setPage(sub.id);
            else setPage(sec.id);
            if (targetPage === 'sec-langpacks') { try { repaintEngineFields(); } catch (_) {} }
          }
        }
        if (el.id === 'quick-setup-card' || el.closest('#quick-setup-card')) setKeyMode(true);
        requestAnimationFrame(() => {
          try { el.scrollIntoView({ block: 'center' }); } catch (_) {}
        });
        break;
      }
    });
    mo.observe(box, { subtree: true, attributes: true, attributeFilter: ['class'] });
    return () => mo.disconnect();
  }, []);

  // 快速翻译 / 系统翻译 / Safari 扩展恢复卡由原生或 shell 决定揭不揭（它们直接写 hidden）。
  // 功能组对应的行跟着那一笔走：不可用时不给一个点进去是空卡的入口（iOS 不再出现空白快速翻译）。
  useEffect(() => {
    const read = () => setAuxRows({
      quick: !!($('g-quick') && !$('g-quick').hidden),
      systrans: !!($('g-systrans') && !$('g-systrans').hidden),
      extbanner: !!($('g-extbanner') && !$('g-extbanner').hidden),
    });
    read();
    if (typeof MutationObserver === 'undefined') return undefined;
    const mo = new MutationObserver(read);
    for (const id of ['g-quick', 'g-systrans', 'g-extbanner']) {
      const el = $(id);
      if (el) mo.observe(el, { attributes: true, attributeFilter: ['hidden'] });
    }
    return () => mo.disconnect();
  }, []);

  // shell 打开设置页 → 整页重画（旧 paint() 的时序位）。旧 paint 是 async、shell 的
  // 「paint 之后再滚」要等它跑完；换通知制后时序由 notifySettingsShown 的返回值保住。
  // setGen 只是给重渲染一个由头（静态标签的 t 在下一次渲染里换新 locale）。
  // 窄窗每次打开都回主屏；宽窗保留上次的组，首次打开默认落「引擎与密钥」。
  useEffect(() => settingsModel.onSettingsShown(() => {
    setPage((p) => {
      const next = wideRef.current ? (p === 'home' ? 'sec-engines' : p) : 'home';
      pageRef.current = next;
      return next;
    });
    // 每次重新打开设置页都从存储判据出发：上次点过「用自己的 key」但没填 key 的
    // 界面意图不该跨一次打开活着（存储里 chat 槽还在用额度）。
    setKeyMode(false);
    setGen((g) => g + 1);
    return paintNow();
  }), []);

  // shell 要切「快速 / 详细」档（旧 setDetail 的时序位）；opts.keyMode 时同步切到引擎页并挂起一键卡；
  // opts.pageOnly 时仅同步切页（如宽屏 openSettings('grant-card') 先挂出 sec-engines 内的 <GrantCard />），不动 detail 档位。
  useEffect(() => settingsModel.onDetailRequest((on, opts) => {
    if (opts && opts.pageOnly) {
      flushSync(() => {
        pageRef.current = opts.pageOnly;
        setPage(opts.pageOnly);
      });
      return Promise.resolve();
    }
    if (opts && opts.keyMode) {
      flushSync(() => {
        pageRef.current = 'sec-engines';
        setPage('sec-engines');
        setKeyMode(true);
      });
    }
    return setDetailFn(on);
  }), []);

  // 依赖行：任何一次设置写入（raw chrome.storage → shim onChanged → store 总线）
  // 都会送来新快照 —— 旧 depsOnWrite 正则退役后的替代通路。
  useEffect(() => SettingsStore.subscribe(() => setBusGen((g) => g + 1)), []);

  // busGen 变化（或档位变化）→ 现读设置、重画依赖行。
  // uiLang 变了还要补一次 populateStatic：哨兵文案与语言名都是 t() 出来的，界面
  // 语言一换必须整批重填；引擎下拉的本机条目又只在「桥在」时进列表（populateStatic
  // 传 deviceOk: NativeSpeech.available()），桥晚到也要靠这次重填才出现。旧架构这
  // 一半由 shell 的 onChanged 监听代跑（uiLang 键守卫 → AppSettings.paintStatic），
  // PR6b 把 populate 收进本组件后那半条断了 —— verify-listen 的假桥在页面起来后
  // 才装、又靠带 uiLang 的 storage.set 触发重填，S3 就红在「device 进不了下拉」。
  // 与旧守卫逐字对齐：只有 uiLang 变化才重填，其他写入不动下拉。populate 不传
  // selected，重填会把下拉落回哨兵、等下一次 paintNow 恢复 —— 旧
  // AppSettings.paintStatic 同款行为，不是本 PR 新引入。
  useLayoutEffect(() => {
    // 仅 detail 档位切换而存储总线未变时，不重复读存储与重刷 depsSettings。
    if (lastBusGenRef.current === busGen && depsSettings) return undefined;
    lastBusGenRef.current = busGen;
    let alive = true;
    settingsModel.get(settingsModel.KEYS).then((cur) => {
      if (!alive) return;
      setDepsSettings(Object.assign({}, cur));
      const stored = cur.uiLang || 'auto';
      if (stored !== uiLangNow.current) {
        uiLangNow.current = stored;
        // populateStatic() only refills the <select> labels. The main-screen
        // summary values (界面语言 / 译成), the quota-card title and every
        // renderGrant-derived string are React state / command-side outputs;
        // without a full paint they keep the previous locale. Re-run paintNow
        // after the selects have been refilled so every derived string is t()
        // again. This is the same path as a normal settings paint, not a
        // hard-coded replacement of the three visible strings.
        populateStatic();
        // BEL-353：界面语言变化时清空 #quick-setup，让随后的 paintNow → setupQuickCard 按新语种重画。
        if ($('quick-setup') && $('quick-setup').replaceChildren) $('quick-setup').replaceChildren();
        paintNow().catch(() => {});
      }
    });
    return () => { alive = false; };
  }, [detail, busGen]);

  // uiLang can change without a SettingsStore bus event (the shell's storage
  // listener calls PageText.setUiLang and React re-renders the static labels).
  // Observe the actual PageText locale too: otherwise the JSX goes English /
  // Chinese while the state-derived Settings rows and quota-card title keep the
  // old language. paintNow() reads PageText for the visible select value, so
  // this path is safe even if the storage event has not settled yet.
  const visibleUiLang = PageText.getUiLang();
  useLayoutEffect(() => {
    if (visibleUiLang === uiLangNow.current) return;
    uiLangNow.current = visibleUiLang;
    populateStatic();
    // BEL-353：PageText.setUiLang 先触发这一支；同步清空 #quick-setup 让 paintNow 按新语种重画。
    if ($('quick-setup') && $('quick-setup').replaceChildren) $('quick-setup').replaceChildren();
    paintNow().catch(() => {});
  }, [visibleUiLang]);

  // ─── BEL-231：主屏五组 + 子页导航 ─────────────────────────────────────────
  // 一行一入口；行只负责 setPage。所有子页始终挂载（按字面量读控件、零 null 保护），
  // 切页只切 hidden。窄窗返回主屏，宽窗由侧栏切组（#settings-back 仍是「完成」）。
  function goPage(id) {
    try { if (typeof LearnTTS !== 'undefined' && LearnTTS.stop) LearnTTS.stop(); } catch (_) {}
    pageRef.current = id;
    setPage(id);
    try {
      const ae = document.activeElement;
      if (ae && ae.classList && ae.classList.contains('settings-nav-item') && ae.dataset && ae.dataset.sec !== railForPage(id)) {
        ae.blur();
      }
    } catch (_) {}
    if (id === 'sec-langpacks') { try { repaintEngineFields(); } catch (_) {} }
  }
  function openEngine() {
    // BEL-349：进引擎页只做导航，绝不静默覆写 optDetailMode（避免破坏用户的一键/免费额度模式）。
    pageRef.current = 'sec-engines';
    setPage('sec-engines');
  }

  function groupTitle(kind, t) {
    if (kind === 'language') return t('settings_group_language', '语言');
    if (kind === 'speech') return t('settings_group_speech', '朗读与复习');
    if (kind === 'features') return t('opt_sec_features', '功能');
    if (kind === 'account') return t('opt_sec_account', '账号与数据');
    return t('options_about_section', '关于');
  }

  function renderGroupRows(kind, wideRows) {
    const s = depsSettings || {};
    const prefix = wideRows ? 'wide-row-' : 'settings-row-';
    const rows = [];
    const add = (key, label, value, target, id, onClick) => {
      rows.push(
        <SettingsRow key={key} id={id || (prefix + key)} label={label} value={value}
          onClick={onClick || (() => goPage(target))} />
      );
    };
    const onOff = (v) => (v === false ? t('settings_value_off', '关') : t('settings_value_on', '开'));

    if (kind === 'language') {
      add('ui-lang', t('ui_lang_label', '界面语言'), uiLangText, 'sec-ui-lang');
      add('target-lang', t('target_lang_label', '译成'), targetLangText, 'sec-target-lang');
      add('learn-lang', t('learn_langs_label', '学习语言'),
        learnLangs && learnLangs.length
          ? learnLangs.map((c) => langLabel(c, t)).join(' · ')
          : t('settings_value_all_langs', '全部语言'),
        'sec-learn-lang');
    } else if (kind === 'speech') {
      const mode = s.ttsMode || 'off';
      const modeText = mode === 'assist'
        ? t('tts_mode_assist', '显示原文，可点播放')
        : mode === 'audio-first' ? t('tts_mode_audio_first', '先听后看（原文先隐藏）')
          : t('tts_mode_off', '关闭');
      add('tts-mode', t('tts_mode', '语音模式'), modeText, 'sec-langpacks');
      add('tts-rate', t('settings_row_tts_rate', '语速'),
        Number(s.ttsRate != null ? s.ttsRate : 1).toFixed(1) + '×', 'sec-langpacks');
      add('daily', t('settings_row_daily', '每天新卡'),
        String(s.learnDailyNew != null ? s.learnDailyNew : 15) + ' ' + t('app_unit_cards', '张卡'),
        'sec-langpacks');
    } else if (kind === 'features') {
      // BEL-349：引擎与密钥行 5 态准确摘要（测试失败 > 免费额度 > 一键已配 > 分项已配 > 未配置）。
      let quickRep = null;
      let needsSetup = !String(s.apiKey || '').trim();
      try { quickRep = QuickSetup.represents(s); } catch (_) {}
      try {
        if (typeof EngineState !== 'undefined' && EngineState.needsSetup) {
          needsSetup = EngineState.needsSetup(s);
        }
      } catch (_) {}
      const quotaTierLabel = (appStoreIap || Registry.hostedOnly()) && quotaPool.isPro
        ? (quotaPool.planTier === 'pro_yearly'
          ? t('quota_tier_pro_yearly', '畅享年卡')
          : t('quota_tier_pro_monthly', '畅享月卡'))
        : '';
      const engineSummary = EngineFields.engineSummaryStatus(s, {
        t,
        lastTestFailed,
        grantActive,
        grantLeftUsd: quotaLeft,
        grantPct: (appStoreIap || Registry.hostedOnly()) && quotaPool.effectiveLimitUsd > 0
          ? quotaPool.remainingPct
          : null,
        grantLabel: quotaTierLabel,
        quickRep,
        needsSetup,
      });
      const engineRowLabel = Registry.hostedOnly()
        ? t('opt_sec_engines_hosted', '翻译与额度')
        : t('engine_keys_row', '引擎与密钥');
      if (wideRows) {
        rows.push(<SettingsRow key="engine" id="wide-engine-keys-row"
          label={engineRowLabel} value={engineSummary.text}
          tone={engineSummary.tone} onClick={openEngine} />);
      } else {
        rows.push(<SettingsRow key="engine" id="engine_keys_row"
          label={engineRowLabel} value={engineSummary.text}
          tone={engineSummary.tone} onClick={openEngine} />);
      }
      add('listen', t('listen_settings_title', '对话 · 实时听译'),
        onOff(s.listenCapture), 'sec-listen');
      add('subtitles', t('subtitle_title', '实时字幕'),
        onOff(s.subtitleCapture), 'sec-subtitles');
      if (auxRows.quick) add('quick', t('quick_title', '快速翻译'), onOff(s.quickEnabled), 'sec-quick');
      add('docs', t('doc_title', '文档翻译'), '', 'sec-docs');
      add('drive', t('drive_entry', '播客模式'), '', 'sec-drive');
      add('sources', t('learn_sources_manage', '来源管理'),
        String(sourceCount) + ' ' + t('app_unit_sources', '来源'), 'sec-sources');
      // 旧「系统翻译 / 扩展引导」仍归功能组（BEL-231 的映射），但只在对应节真的可用时
      // 长出一行；否则点进去是一张空卡。
      if (auxRows.systrans) add('systrans', t('systrans_title', '系统翻译'), '', 'sec-systrans');
      add('webext', t('settings_row_webext', '浏览器扩展'), '', 'sec-webext');
      if (auxRows.extbanner) add('extbanner', t('extb_title', 'Safari 扩展'), '', 'sec-extbanner');
    } else if (kind === 'account') {
      add('account', t('app_set_account', '账号'),
        signedIn ? t('settings_quota_signed_in', '已登录') : t('settings_quota_signed_out', '未登录'),
        'sec-account-profile');
      add('corpus', t('app_set_corpus', '学习库'),
        String(corpusTotal) + ' ' + t('app_unit_cards', '张卡'), 'sec-corpus');
      if (telemetryAvailable) {
        add('telemetry', t('telemetry_section', '匿名用量数据'),
          telemetryOn ? t('settings_value_on', '开') : t('settings_value_off', '关'), 'sec-telemetry');
      }
      add('diag', t('diag_section', '诊断日志'), '', 'sec-diag');
    } else {
      const ver = Registry.version() || '';
      add('version', t('settings_row_version', '版本'), ver ? ('v' + ver) : '', 'sec-version');
      add('feedback', t('feedback_section', '反馈'), '', 'sec-feedback');
    }
    return rows;
  }

  function renderGroup(kind, wideRows) {
    return (
      <SettingsGroup key={kind} id={wideRows ? undefined : 'settings-group-' + kind}
        title={wideRows ? '' : groupTitle(kind, t)}>
        {renderGroupRows(kind, wideRows)}
      </SettingsGroup>
    );
  }

  const quotaCard = grantState && grantState.card;
  const quotaBal = (grantState && grantState.balance) || null;
  const quotaLeft = LearnGrant.leftUsd(quotaBal);
  const quotaPool = LearnGrant.resolveQuotaPoolState(quotaBal);

  async function refreshQuota() {
    if (grantBusy.current) return;
    grantBusy.current = true;
    try { await paintGrant(settingsModel.currentSession(), { force: true }); }
    finally { grantBusy.current = false; }
  }

  const appStoreIap = IapClient.isAppStoreIapChannel({ flavor: Registry.flavor() });

  useEffect(() => {
    if (!appStoreIap) return undefined;
    const ctrl = IapClient.createIapController({
      flavor: Registry.flavor(),
      onProducts: (list) => {
        const next = {};
        for (const p of (list || [])) {
          if (p && p.id && p.displayPrice) next[p.id] = p.displayPrice;
        }
        setIapPrices((prev) => Object.assign({}, prev, next));
      },
      onCredited: async (res, ev) => {
        if (res && (Number(res.limitUsd) > 0 || Number(res.topupRemainingUsd) > 0)) {
          try {
            const cur = await settingsModel.get(['grantBalance']);
            const prev = (cur && cur.grantBalance && typeof cur.grantBalance === 'object') ? cur.grantBalance : {};
            const nextBal = Object.assign({}, prev, {
              limitUsd: Number(res.limitUsd) > 0 ? Number(res.limitUsd) : Number(prev.limitUsd || 0),
              spentUsd: res.spentUsd != null ? Number(res.spentUsd || 0) : Number(prev.spentUsd || 0),
              at: Date.now(),
            });
            delete nextBal.stale;
            delete nextBal.staleReason;
            delete nextBal.staleAt;
            if (res.planTier) nextBal.planTier = String(res.planTier);
            if (res.subscriptionStatus) nextBal.subscriptionStatus = String(res.subscriptionStatus);
            if (res.periodEnd) nextBal.periodEnd = String(res.periodEnd);
            if (res.topupRemainingUsd != null) nextBal.topupRemainingUsd = Number(res.topupRemainingUsd);
            await settingsModel.set({ grantBalance: nextBal });
          } catch (_) {}
        }
        try { await paintGrant(settingsModel.currentSession(), { force: true }); } catch (_) {}
        try { await paintNow(); } catch (_) {}
        if (ev && ev.isRestore) return;
        const pid = (res && res.productId) || (ev && ev.productId) || '';
        if (!iapActivePurchaseRef.current) {
          try {
            TelemetrySession.purchaseOk({
              productId: pid,
              surface: 'unfinished_sync',
              idempotent: !!(res && res.idempotent),
              ms: (res && res.verifyMs != null) ? res.verifyMs : undefined,
            });
          } catch (_) {}
        }
        const msg = IapClient.isBoostProductId(pid)
          ? tRef.current('iap_boost_activated_toast', '一次性加量包已到账（永不过期）')
          : tRef.current('iap_sub_activated_toast', '大肚猴畅享版已生效');
        showToast(msg);
      },
      onUnfinishedFailed: (res, ev) => {
        if (iapActivePurchaseRef.current || (ev && ev.isRestore)) return;
        try {
          TelemetrySession.purchaseFail({
            productId: (ev && ev.productId) || '',
            surface: 'unfinished_sync',
            res,
            ms: (res && res.verifyMs != null) ? res.verifyMs : undefined,
          });
        } catch (_) {}
      },
    });
    iapCtrlRef.current = ctrl;
    ctrl.install();
    if (settingsModel.currentSession()) ctrl.syncUnfinished();
    return () => {
      ctrl.uninstall();
      if (iapCtrlRef.current === ctrl) iapCtrlRef.current = null;
    };
  }, [appStoreIap]);

  function emitPaywallViewIfNeeded(session, productsLoaded) {
    if (!session || session.viewEmitted) return;
    session.viewEmitted = true;
    const loaded = TelemetrySession.classifyProductsLoaded(productsLoaded);
    const send = (isFirst) => {
      try {
        TelemetrySession.paywallView({
          source: session.source,
          mode: session.mode,
          planState: session.planState,
          firstSeen: isFirst,
          productsLoaded: loaded,
        });
      } catch (_) {}
    };
    if (typeof session.firstSeen === 'boolean') {
      send(session.firstSeen);
    } else if (session.firstSeenPromise) {
      session.firstSeenPromise.then(send, () => send(false));
    } else {
      send(false);
    }
  }

  function dismissIapSheet(action, closeSheet) {
    const session = iapSessionRef.current;
    if (closeSheet) setIapOpen(false);
    if (!session || session.succeeded || session.dismissEmitted) return;
    session.dismissEmitted = true;
    if (closeSheet) session.open = false;
    const emitDismiss = () => {
      try {
        TelemetrySession.paywallDismiss({
          mode: session.mode,
          action,
          selectedSkuKind: session.selectedSkuKind,
          toggledPlan: session.toggledPlan,
        });
      } catch (_) {}
    };
    if (!session.viewEmitted) {
      session.viewEmitted = true;
      const loaded = Object.keys(iapPricesRef.current || {}).length > 0 ? 'ok' : 'empty';
      const emitBoth = (isFirst) => {
        try {
          TelemetrySession.paywallView({
            source: session.source,
            mode: session.mode,
            planState: session.planState,
            firstSeen: isFirst,
            productsLoaded: loaded,
          });
        } catch (_) {}
        emitDismiss();
      };
      if (typeof session.firstSeen === 'boolean') emitBoth(session.firstSeen);
      else if (session.firstSeenPromise) session.firstSeenPromise.then(emitBoth, () => emitBoth(false));
      else emitBoth(false);
      return;
    }
    emitDismiss();
  }

  function openIapSheet(modeOverride, sourceOverride) {
    if (!appStoreIap) return;
    const nextMode = modeOverride === 'cap_reached' || modeOverride === 'paywall'
      ? modeOverride
      : (quotaPool.poolState === 'pro_cap_reached' ? 'cap_reached' : 'paywall');
    const source = (sourceOverride === 'settings_home' || sourceOverride === 'settings_quota'
      || sourceOverride === 'safari_handoff' || sourceOverride === 'feature_halt')
      ? sourceOverride
      : (pageRef.current === 'home' ? 'settings_home' : 'settings_quota');
    const planState = TelemetrySession.resolvePaywallPlanState(grantState, quotaPool);
    const seq = ++iapOpenSeqRef.current;
    const session = {
      seq,
      open: true,
      mode: nextMode,
      source,
      planState,
      firstSeen: null,
      firstSeenPromise: null,
      viewEmitted: false,
      dismissEmitted: false,
      succeeded: false,
      selectedSkuKind: nextMode === 'cap_reached' ? 'pack_large' : 'sub_yearly',
      toggledPlan: false,
    };
    session.firstSeenPromise = TelemetrySession.consumePaywallFirstSeen()
      .then((v) => { session.firstSeen = !!v; return !!v; })
      .catch(() => { session.firstSeen = false; return false; });
    iapSessionRef.current = session;
    setIapMode(nextMode);
    setIapError('');
    setIapStatus('');
    setIapOpen(true);

    const ctrl = iapCtrlRef.current;
    const prodPromise = ctrl
      ? ctrl.loadProducts().catch(() => ({ ok: false, status: 'error', count: 0, error: 'load_failed' }))
      : Promise.resolve({ ok: false, status: 'error', count: 0, error: 'bridge_unavailable' });
    Promise.all([session.firstSeenPromise, prodPromise]).then(([, prodRes]) => {
      if (iapOpenSeqRef.current !== seq || iapSessionRef.current !== session) return;
      emitPaywallViewIfNeeded(session, prodRes);
    }, () => {
      if (iapOpenSeqRef.current !== seq || iapSessionRef.current !== session) return;
      emitPaywallViewIfNeeded(session, 'error');
    });
  }

  function mapIapError(res) {
    if (res && res.pending) {
      return t('iap_err_pending', '交易等待 Apple 审批中，批准后将自动入账。');
    }
    if (res && res.code === 'session') {
      return t('iap_err_signin', '请先登录账号再购买，以便将额度绑定到你的账号。');
    }
    if (res && res.code === 'tx_owner_mismatch') {
      return t('iap_err_owner', '这笔 Apple 交易已绑定到另一个账号，请切换回原账号。');
    }
    return t('iap_err_verify', '未能完成入账验证。如已扣款，交易不会丢失，网络恢复后会自动重发验单，也可稍后重试。');
  }

  async function handleIapPurchase(productId) {
    if (iapBusy || !iapCtrlRef.current) return;
    const sheetSession = iapSessionRef.current;
    const surface = (sheetSession && sheetSession.mode) || iapMode || 'paywall';
    if (sheetSession && !sheetSession.viewEmitted) {
      emitPaywallViewIfNeeded(sheetSession, Object.keys(iapPricesRef.current || {}).length > 0 ? 'ok' : 'empty');
    }
    const session = settingsModel.currentSession();
    if (!session) {
      try {
        TelemetrySession.purchaseStart({ productId, surface });
        TelemetrySession.purchaseFail({ productId, surface, res: { ok: false, code: 'session' }, ms: 0 });
      } catch (_) {}
      setIapError(t('iap_err_signin', '请先登录账号再购买，以便将额度绑定到你的账号。'));
      return;
    }
    setIapBusy(true);
    setIapBusyAction('purchase');
    setIapError('');
    setIapStatus('');
    const startedAt = Date.now();
    try { TelemetrySession.purchaseStart({ productId, surface }); } catch (_) {}
    iapActivePurchaseRef.current = true;
    try {
      const uid = (session.user && session.user.id) || session.userId || '';
      const res = await iapCtrlRef.current.purchase(productId, uid);
      const ms = Math.max(0, Date.now() - startedAt);
      if (res && res.ok) {
        if (sheetSession) {
          sheetSession.succeeded = true;
          sheetSession.open = false;
        }
        try {
          TelemetrySession.purchaseOk({
            productId: res.productId || productId,
            surface,
            idempotent: !!res.idempotent,
            ms,
          });
        } catch (_) {}
        setIapOpen(false);
      } else {
        try {
          TelemetrySession.purchaseFail({ productId, surface, res, ms });
        } catch (_) {}
        if (res && res.cancelled) {
          setIapError('');
        } else {
          setIapError(mapIapError(res));
        }
      }
    } finally {
      iapActivePurchaseRef.current = false;
      setIapBusy(false);
      setIapBusyAction('');
    }
  }

  async function handleIapRestore() {
    if (iapBusy || !iapCtrlRef.current) return;
    const sheetSession = iapSessionRef.current;
    const session = settingsModel.currentSession();
    if (!session) {
      try { TelemetrySession.restorePurchase({ result: 'fail', reason: 'unauthenticated', ms: 0 }); } catch (_) {}
      setIapError(t('iap_err_signin', '请先登录账号再购买，以便将额度绑定到你的账号。'));
      return;
    }
    setIapBusy(true);
    setIapBusyAction('restore');
    setIapError('');
    setIapStatus('');
    const startedAt = Date.now();
    try {
      const res = await iapCtrlRef.current.restoreSubscriptions();
      const ms = Math.max(0, Date.now() - startedAt);
      if (res && res.ok && res.restored > 0) {
        if (sheetSession) {
          sheetSession.succeeded = true;
          sheetSession.open = false;
        }
        try { TelemetrySession.restorePurchase({ result: 'restored', ms }); } catch (_) {}
        setIapOpen(false);
        showToast(t('iap_sub_restored_toast', '已恢复你的畅享版订阅'));
      } else if (res && res.ok && res.empty) {
        try { TelemetrySession.restorePurchase({ result: 'empty', ms }); } catch (_) {}
        setIapStatus(t('iap_sub_restore_empty', '未找到当前 Apple 账户下生效中的订阅记录。'));
      } else {
        try { TelemetrySession.restorePurchase({ result: 'fail', res, ms }); } catch (_) {}
        setIapError(mapIapError(res));
      }
    } finally {
      setIapBusy(false);
      setIapBusyAction('');
    }
  }

  async function handleIapManage() {
    if (iapBusy) return;
    if (iapCtrlRef.current) {
      const res = await iapCtrlRef.current.manageSubscriptions();
      if (res && res.ok) return;
    }
    const h = settingsModel.hooks();
    if (h.openExternal) h.openExternal(IapClient.MANAGE_SUBSCRIPTIONS_URL);
  }

  async function handleGrantCardAction(id) {
    if (id === 'topup') { openIapSheet(); return; }
    if (id === 'manage') { await handleIapManage(); return; }
    if (id === 'refresh') { await refreshQuota(); return; }
    if (id === 'byo') {
      if (Registry.hostedOnly()) { openIapSheet(); return; }
      // BEL-233 r3：先置界面意图，让一键卡在 rAF 滚动之前就挂上；取消时撤回。
      setKeyMode(true);
      const moved = await grantAction('byo', settingsModel.currentSession());
      if (!moved) setKeyMode(false);
      return;
    }
    await grantAction(id, settingsModel.currentSession());
  }

  const readFailMsg = storeStatus === 'error'
    ? t('settings_read_failed', '读不到已保存的设置，下面显示的是默认值——请不要在此保存，否则会覆盖掉你原来的配置。（{why}）')
      .replace('{why}', storeError || '')
    : '';

  const hostedOnly = Registry.hostedOnly();
  const showGrantCard = grantVisible && !keyMode && (
    grantActive
    || hostedOnly
    || (grantState && (grantState.status === 'unclaimed' || grantState.status === 'unavailable' || grantState.status === 'signed_out'))
    || (Registry.flavor() === 'china' && !!quotaCard)
  );
  const wideBackLabel = wide && FEATURE_SUBS.has(page) ? t('opt_sec_features', '功能') : '';
  const appVer = Registry.version() || '';
  const directMacDist = MacUpdate.isDirectMacUpdateSupported({ flavor: Registry.flavor() });
  const macUpdateStatusText = MacUpdate.formatUpdateStatus(macUpdate, t);

  function handleMacUpdateCheck() {
    MacUpdate.runManualCheck({
      directDist: directMacDist,
      flavor: Registry.flavor(),
      currentVersion: appVer,
    });
  }
  function handleMacUpdateAutoChange(e) {
    const on = !!(e && e.target && e.target.checked);
    setMacUpdateAuto(on);
    MacUpdate.setAutoCheckEnabled(undefined, on);
  }
  function handleMacUpdateDownload() {
    const url = (macUpdate.manifest && macUpdate.manifest.downloadUrl) || MacUpdate.MAC_DOWNLOAD_URL;
    const h = settingsModel.hooks();
    if (h.openExternal) h.openExternal(url);
  }
  function handleMacUpdateNotes() {
    const url = (macUpdate.manifest && macUpdate.manifest.notesUrl) || MacUpdate.MAC_RELEASES_URL;
    const h = settingsModel.hooks();
    if (h.openExternal) h.openExternal(url);
  }

  return (
    <section id="app-settings" hidden>
      <div id="grant-box" hidden></div>
      <div className={readFailMsg ? 'setup-note warn' : 'setup-note'} id="setup-note" role="alert"
        hidden={!readFailMsg}>{readFailMsg}</div>
      <SettingsShell
        caps={{ host: 'app' }}
        page={page}
        wide={wide}
        railForPage={railForPage}
        onSelectPane={showPane}
        onBackHome={() => goPage('home')}
        wideBackLabel={wideBackLabel}
        onWideBack={() => goPage('sec-features')}
        title={t('app_set_title', '设置')}
        subpageTitle={subpageTitle(page, t)}
        t={t}
        pageBackEl={(
          <button id="settings-page-back" type="button" className="link">{t('app_review_back', '← 返回')}</button>
        )}
        railFooterEl={(
          <button id="settings-back" type="button" className="link"
            hidden={!wide && page !== 'home'}>{t('app_set_done', '完成')}</button>
        )}
        homeContent={(
          <>
            {/* BEL-233 r3 / BEL-357 / BEL-371：key 态下额度卡不渲染（不是 hidden）；双端共享 <GrantCard />。 */}
            {showGrantCard && page === 'home' ? (
              <GrantCard
                t={t}
                status={grantState && grantState.status}
                card={quotaCard}
                balance={quotaBal}
                busy={grantBusy.current}
                flavor={Registry.flavor()}
                hostedOnly={hostedOnly}
                withDetailLink
                onDetail={openEngine}
                onRefresh={refreshQuota}
                onAction={handleGrantCardAction}
                showTopup={appStoreIap}
                onTopup={(m) => openIapSheet(m, 'settings_home')}
                onManage={handleIapManage}
                hidden={!grantVisible}
              />
            ) : null}

            {renderGroup('language')}
            {renderGroup('speech')}
            {renderGroup('features')}
            {renderGroup('account')}
            {renderGroup('about')}
          </>
        )}
      >

      {/* ── 语言：方案 A 宽屏直接平铺三张卡，窄屏仍按子页独立进入（§10.4 全量常驻） ─── */}
      <div className="sec settings-pane" id="sec-language"
        hidden={wide ? railForPage(page) !== 'sec-language' : !LANG_SUBS.has(page)}>
        <div className="sec-head"><div className="sec-title"><h3>{t('settings_group_language', '语言')}</h3></div></div>

        <div className="sec-sub" id="sec-ui-lang" hidden={!wide && page !== 'sec-ui-lang'}>
          <div className="sgroup" id="g-ui-lang">
            <label className="field">
              <span id="ui-lang-label">{t('ui_lang_label', '界面语言')}</span>
              <select id="ui-lang">
                <option value="auto" id="ui-lang-auto">{t('ui_lang_auto', '跟随系统')}</option>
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
            </label>
          </div>
        </div>

        <div className="sec-sub" id="sec-target-lang" hidden={!wide && page !== 'sec-target-lang'}>
          <div className="sgroup" id="g-target-lang">
            <label className="field">
              <span id="target-lang-label">{t('target_lang_label', '译成')}</span>
              <select id="target-lang">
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
              <small id="target-lang-hint">{t('target_lang_hint', '文档翻译、系统翻译与快速翻译用它。对话 · 实时字幕有自己的语言设置。')}</small>
            </label>
          </div>
        </div>

        <div className="sec-sub" id="sec-learn-lang" hidden={!wide && page !== 'sec-learn-lang'}>
          <div className="sgroup" id="g-learn-langs">
            <h3 id="learn-langs-title" hidden={!wide}>{t('learn_langs_label', '学习语言')}</h3>
            <div id="app-langs"></div>
            <p className="note" id="app-langs-note">{t('learn_langs_hint', '只收录选中语言的句子。Safari 无法精确识别语言时按文字系统判断；长按收藏不受限制。')}</p>
          </div>
        </div>
      </div>

      {/* ── 朗读与复习：r2 完整子页 + 搬进来的语音/转写/语言包 ───────────── */}
      <div className="sec settings-pane" id="sec-langpacks" hidden={page !== 'sec-langpacks'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('settings_group_speech', '朗读与复习')}</h3></div></div>

        <div className="settings-card-group">
          <h3 className="settings-group-title">{t('tts_section', '朗读')}</h3>
          <div className="sgroup settings-card" id="g-speech-read">
            <div className="settings-field-row">
              <label htmlFor="tts-mode" id="tts-mode-label">{t('tts_mode', '语音模式')}</label>
              <select id="tts-mode">
                <option value="off" id="tts-mode-off">{t('tts_mode_off', '关闭')}</option>
                <option value="assist" id="tts-mode-assist">{t('tts_mode_assist', '显示原文，可点播放')}</option>
                <option value="audio-first" id="tts-mode-audio-first">{t('tts_mode_audio_first', '先听后看（原文先隐藏）')}</option>
              </select>
            </div>
            <div className="settings-field-row">
              <label htmlFor="tts-voice" id="tts-voice-label">{t('settings_row_tts_voice', '音色')}</label>
              <select id="tts-voice"></select>
            </div>
            <div className="settings-slider-row" id="app-tts-section">
              <div className="settings-field-row">
                <label htmlFor="tts-rate" id="tts-rate-label">{t('settings_row_tts_rate', '语速')}</label>
                <output id="tts-rate-out"></output>
              </div>
              <input id="tts-rate" type="range" min="0.5" max="1.5" step="0.1" />
            </div>
          </div>
          <p className="note" id="speech-hint">{t('settings_speech_hint', '语速只影响朗读，不影响字幕与译文。')}</p>
        </div>

        {/* BEL-471 v2：Variant A 分层声音升级卡（仅当前设备生效 · 苹果系统语音升级 + 开源离线神经语音按平台分治） */}
        {typeof NativeSpeech !== 'undefined' && NativeSpeech.available() ? (() => {
          const caps = ttsCaps || asrCaps || {};
          const plat = String(caps.platform || '');
          const isMac = plat === 'macos';
          const isMobile = plat === 'ios' || plat === 'ipados';
          const supportsMacFlagship = !!caps.supportsMacFlagshipTts;
          const flagshipBundleReady = caps.flagshipBundleReady !== false;
          const lowRamGuard = !!caps.recommendSystemTts;
          const isAppleActive = ttsEngineId === 'browser';
          const isDeviceActive = ttsEngineId === 'device';
          const isFlagshipActive = isDeviceActive && ttsPreferredPack === 'qwen3-tts-06b';
          const isKokoroFallbackActive = isDeviceActive && ttsPreferredPack === 'kokoro-zh-en';
          const isLightDeviceActive = isDeviceActive && !isFlagshipActive;
          const packMap = {};
          for (const p of (ttsInstalledPacks || [])) {
            if (p && p.dir) packMap[p.dir] = p;
          }
          const allManifestModels = (typeof mtDeviceTtsAllModelsFor === 'function')
            ? mtDeviceTtsAllModelsFor(Registry.flavor())
            : ((typeof mtDeviceTtsModelsFor === 'function') ? mtDeviceTtsModelsFor(Registry.flavor()) : []);
          const manifestSize = (dir) => {
            const seen = new Set();
            let total = 0;
            for (const x of allManifestModels) {
              if (!x || x.dir !== dir) continue;
              for (const f of (x.files || [])) {
                const k = String(f.path || f.sha256 || '');
                if (k && seen.has(k)) continue;
                if (k) seen.add(k);
                total += Number(f.size) || 0;
              }
            }
            return total;
          };
          const flagshipManifest = (typeof mtMacFlagshipTtsFor === 'function')
            ? mtMacFlagshipTtsFor(Registry.flavor()) : null;
          const flagshipDir = (flagshipManifest && flagshipManifest.dir) || 'qwen3-tts-06b';
          const flagshipVoices = (flagshipManifest && Array.isArray(flagshipManifest.voices))
            ? flagshipManifest.voices
            : ['Vivian', 'Serena', 'Uncle_Fu', 'Ryan', 'Aiden', 'Ono_Anna', 'Sohee', 'Eric', 'Dylan'];
          const flagshipEstBytes = manifestSize(flagshipDir) || 1970840115;
          const flagshipInfo = packMap[flagshipDir];
          const flagshipInstalled = !!(flagshipInfo && flagshipInfo.installed);
          const flagshipDiskBytes = (flagshipInfo && Number(flagshipInfo.bytes)) || 0;
          const flagshipBusy = ttsCardBusyPack === flagshipDir;
          const candLangs = ['zh', 'en'];
          if (curLangsRef.current && curLangsRef.current.my && candLangs.indexOf(curLangsRef.current.my) < 0) candLangs.push(curLangsRef.current.my);
          if (curLangsRef.current && curLangsRef.current.other && candLangs.indexOf(curLangsRef.current.other) < 0) candLangs.push(curLangsRef.current.other);
          for (const extra of ['ja', 'th']) {
            if (candLangs.length < 4 && ttsSysTiers && ttsSysTiers[extra] && candLangs.indexOf(extra) < 0) candLangs.push(extra);
          }
          const tierLangs = candLangs.slice(0, 4).filter((c) => !Object.keys(ttsSysTiers || {}).length || !!ttsSysTiers[c]);
          const tierLabel = (tier) => {
            if (tier === 'premium') return t('tts_tier_premium', '优质档');
            if (tier === 'enhanced') return t('tts_tier_enhanced', '增强档');
            return t('tts_tier_compact', '标准档 · 可升级');
          };
          const neuralPacks = [
            {
              dir: 'pokka-mini-web',
              langs: ['zh', 'en', 'ja', 'ko', 'es', 'fr', 'de', 'it', 'pt', 'ru', 'ar'],
              title: t('tts_pack_pokka_title', 'Pokka Mini · 11 语离线语音包'),
              desc: t('tts_pack_pokka_desc', 'Apache-2.0 纯 CPU 流式多语离线神经语音，覆盖中/英/日/韩及多门欧语/阿语，支持锁屏续播。'),
              estBytes: manifestSize('pokka-mini-web') || 143609762,
              preferredOnUse: '',
            },
            {
              dir: 'paradee-thai',
              langs: ['th'],
              title: t('tts_pack_paradee_title', 'Paradee · 泰语离线包'),
              desc: t('tts_pack_paradee_desc', 'Apache-2.0 轻量泰语离线模型，零延迟高自然度泰语朗读。'),
              estBytes: manifestSize('paradee-thai') || 7868020,
              preferredOnUse: '',
            },
            {
              dir: 'kokoro-zh-en',
              langs: ['zh', 'en'],
              title: t('tts_pack_kokoro_title', 'Kokoro · 中英双语离线包'),
              desc: t('tts_pack_kokoro_desc', 'Apache-2.0 轻量离线模型，断网可用；已集成系统词边界切分修复多音字。'),
              estBytes: manifestSize('kokoro-zh-en') || 65464127,
              preferredOnUse: 'kokoro-zh-en',
            },
          ];
          const pokkaInstalled = !!(packMap['pokka-mini-web'] && packMap['pokka-mini-web'].installed);
          const renderPackCard = (p) => {
            const info = packMap[p.dir];
            const installed = !!(info && info.installed);
            const diskBytes = (info && Number(info.bytes)) || 0;
            const busy = ttsCardBusyPack === p.dir;
            const downloading = busy && ttsCardBusyKind === 'download';
            const deleting = busy && ttsCardBusyKind === 'delete';
            const previewing = ttsPreviewPack === p.dir;
            const activeCard = installed && isLightDeviceActive && (
              p.dir === 'kokoro-zh-en'
                ? (isKokoroFallbackActive || !pokkaInstalled)
                : p.dir === 'pokka-mini-web'
                  ? !isKokoroFallbackActive
                  : true
            );
            const targetPreferred = p.preferredOnUse !== undefined ? p.preferredOnUse : '';
            return (
              <div key={p.dir} className={'asr-pack-card tts-pack-card' + (installed ? ' installed' : '') + (activeCard ? ' is-active-pack' : '')} id={'tts-pack-' + p.dir}>
                <div className="asr-pack-head">
                  <strong className="asr-pack-name">{p.title}</strong>
                  <span className="asr-pack-badge">
                    {deleting
                      ? t('tts_pack_deleting', '删除中…')
                      : busy
                        ? (ttsCardPct + '%')
                        : installed
                          ? (t('firstrun_packs_done', '已就绪') + (diskBytes > 0 ? (' · ' + t('tts_pack_size_disk', '占 {size}').replace('{size}', formatSizeMB(diskBytes))) : ''))
                          : (t('firstrun_quota_tag_absent', '未下载') + ' · ' + t('tts_pack_size_dl', '下载约 {size}').replace('{size}', formatSizeMB(p.estBytes)))}
                  </span>
                </div>
                <p className="note asr-pack-desc">{p.desc}</p>
                {downloading ? (
                  <div className="tts-pack-prog" role="progressbar" aria-valuenow={ttsCardPct} aria-valuemin={0} aria-valuemax={100}>
                    <div className={'tts-pack-prog-fill' + (ttsCardPct <= 0 ? ' is-indet' : '')} style={ttsCardPct > 0 ? { width: `${Math.min(100, ttsCardPct)}%` } : undefined} />
                  </div>
                ) : null}
                {activeCard ? (
                  <div className="tts-pack-status-row">
                    <span className="tts-pack-active-tag">{t('tts_pack_active_by_lang', '已启用 · 按语种自动')}</span>
                  </div>
                ) : null}
                <div className="asr-pack-acts tts-pack-acts">
                  {installed ? (
                    <>
                      {!activeCard ? (
                        <button type="button" className="secondary asr-pack-btn" id={'tts-pack-use-' + p.dir}
                          disabled={!!ttsCardBusyPack || !!ttsPreviewPack} onClick={() => switchTtsEngineQuick('device', targetPreferred)}>
                          {t('tts_pack_use_btn', '设为当前语音')}
                        </button>
                      ) : null}
                      <button type="button" className={'secondary asr-pack-btn tts-pack-preview-btn' + (previewing ? (' is-active-action' + (ttsPreviewPhase === 'play' ? ' is-playing' : '')) : '')} id={'tts-pack-preview-' + p.dir}
                        disabled={!!ttsCardBusyPack || !!ttsPreviewPack} onClick={() => previewNeuralTtsPack(p.dir, p.langs)}>
                        {previewing ? (
                          ttsPreviewPhase === 'play'
                            ? (<><span className="tts-play-dot" aria-hidden="true" />{t('tts_test_ok', '播放中')}</>)
                            : (<><span className="tts-spin" aria-hidden="true" />{t('tts_testing', '正在合成…')}</>)
                        ) : t('tts_pack_preview_btn', '试听')}
                      </button>
                      <button type="button" className="secondary asr-pack-btn tts-pack-rm-btn" id={'tts-pack-rm-' + p.dir}
                        disabled={!!ttsCardBusyPack || !!ttsPreviewPack} onClick={() => deleteNeuralTtsPack(p.dir, p.title)}>
                        {deleting ? t('tts_pack_deleting', '删除中…') : t('asr_pack_delete', '删除释放空间')}
                      </button>
                    </>
                  ) : (
                    <button type="button" className={'secondary asr-pack-btn' + (busy ? ' is-active-action' : '')} id={'tts-pack-dl-' + p.dir}
                      disabled={!!ttsCardBusyPack || !!ttsPreviewPack} onClick={() => downloadNeuralTtsPack(p.dir, p.langs)}>
                      {busy ? (<><span className="tts-spin" aria-hidden="true" />{t('asr_pack_downloading', '下载中…')}</>) : t('tts_pack_dl', '下载')}
                    </button>
                  )}
                </div>
              </div>
            );
          };
          const devTag = plat
            ? ((isMac ? 'Mac' : plat === 'ipados' ? 'iPad' : 'iPhone') + (caps.ramGB ? (' · ' + caps.ramGB + ' GB') : ''))
            : '';
          return (
            <div className="settings-card-group" id="tts-upgrade-group">
              <div className="tts-upgrade-heading">
                <h3 className="settings-group-title">{t('tts_upgrade_title', '声音与离线语音包')}</h3>
                <span className="tts-device-local-pill" id="tts-device-local-pill">
                  {t('tts_device_local_badge', '仅当前设备生效 · 不跨设备同步')}
                </span>
              </div>
              <div className="sgroup settings-card tts-upgrade-card" id="tts-upgrade-card">
                <div className="tts-layer-block" id="tts-layer-apple">
                  <div className="tts-layer-head">
                    <div className="tts-layer-title-wrap">
                      <strong className="tts-layer-title">{t('tts_apple_layer_title', '苹果系统语音')}</strong>
                      <span className={'tts-layer-badge' + (isAppleActive ? ' is-active' : '')} id="tts-apple-status-badge">
                        {isAppleActive ? t('tts_apple_active_badge', '当前使用中') : t('tts_apple_default_badge', '默认 · 零下载')}
                      </span>
                    </div>
                    {!isAppleActive ? (
                      <button type="button" className="secondary tts-layer-switch-btn" id="tts-use-apple-btn"
                        onClick={() => switchTtsEngineQuick('browser', '')}>
                        {t('tts_use_apple_btn', '切回苹果系统语音')}
                      </button>
                    ) : null}
                  </div>
                  <p className="note tts-layer-desc">{t('tts_apple_layer_desc', '零体积、无 5 语名额限制。安装系统增强或优质人声后，清晰度与自然度大幅提升。')}</p>
                  <div className="tts-tier-list" id="tts-apple-tiers">
                    {tierLangs.map((code) => {
                      const info = (ttsSysTiers && ttsSysTiers[code]) || null;
                      const tier = (info && info.tier) || 'compact';
                      const voiceName = (info && info.voice) || '';
                      return (
                        <div key={code} className={'tts-tier-chip is-' + tier} data-lang={code} data-tier={tier}>
                          <span className="tts-tier-lang">{endonymOf(code)}</span>
                          {voiceName ? <span className="tts-tier-voice">{voiceName}</span> : null}
                          <span className="tts-tier-badge">{tierLabel(tier)}</span>
                        </div>
                      );
                    })}
                  </div>
                  {isMac ? (
                    <div className="tts-apple-act-row">
                      <button type="button" className="tts-apple-upgrade-btn" id="tts-apple-upgrade-btn"
                        onClick={openAppleSystemVoices}>
                        {t('tts_apple_open_mac', '前往系统设置升级音质 ↗')}
                      </button>
                      {ttsOpenHint ? <p className="note tts-open-hint" id="tts-open-hint" role="status" aria-live="polite">{ttsOpenHint}</p> : null}
                    </div>
                  ) : isMobile ? (
                    <div className="tts-ios-guide" id="tts-apple-ios-guide">
                      <p className="note">{t('tts_apple_ios_step1', '1. 打开「设置」›「辅助功能」›「朗读内容」›「声音」')}</p>
                      <p className="note">{t('tts_apple_ios_step2', '2. 选择对应语言，下载「增强」或「优质」人声后切回本应用即自动生效')}</p>
                    </div>
                  ) : null}
                </div>

                <div className="tts-layer-sep" role="separator" />

                <div className="tts-layer-block" id="tts-layer-neural">
                  <div className="tts-layer-head">
                    <strong className="tts-layer-title">{t('tts_neural_layer_title', '开源离线神经语音（可选）')}</strong>
                    {devTag ? <span className="asr-tier-pill" id="tts-dev-pill">{devTag}</span> : null}
                  </div>
                  {lowRamGuard ? (
                    <p className="note tts-low-ram-tip" id="tts-low-ram-tip" role="status">
                      {t('tts_low_ram_guard', '当前设备内存较低，建议优先使用苹果系统语音，为实时转写保留充足内存。')}
                    </p>
                  ) : null}
                  {ttsCardErr ? (
                    <p className="note err" id="tts-card-err" role="alert">
                      {t('tts_pack_failed', '离线朗读下载失败：{why} —— 多半是网络问题，稍后重试').replace('{why}', ttsCardErr)}
                    </p>
                  ) : null}

                  {isMac ? (
                    <div className={'tts-flagship-card' + (supportsMacFlagship ? (flagshipInstalled ? ' installed' : '') : ' locked') + (flagshipInstalled && isFlagshipActive ? ' is-active-pack' : '')} id="tts-pack-qwen3-flagship">
                      <div className="asr-pack-head">
                        <strong className="asr-pack-name">{t('tts_flagship_title', 'Qwen3-TTS 0.6B · Mac 旗舰音质')}</strong>
                        <span className={'asr-pack-badge' + (supportsMacFlagship && flagshipInstalled ? ' is-ready' : '')} id="tts-flagship-badge">
                          {!supportsMacFlagship
                            ? t('asr_pack_locked', '硬件未达档')
                            : !flagshipBundleReady
                              ? t('tts_flagship_bundle_missing', '当前构建未包含旗舰推理插件')
                              : (flagshipBusy && ttsCardBusyKind === 'delete')
                                ? t('tts_pack_deleting', '删除中…')
                                : flagshipBusy
                                  ? (ttsCardPct + '%')
                                  : flagshipInstalled
                                    ? (t('firstrun_packs_done', '已就绪') + (flagshipDiskBytes > 0 ? (' · ' + t('tts_pack_size_disk', '占 {size}').replace('{size}', formatSizeMB(flagshipDiskBytes))) : ''))
                                    : (t('firstrun_quota_tag_absent', '未下载') + ' · ' + t('tts_pack_size_dl', '下载约 {size}').replace('{size}', formatSizeMB(flagshipEstBytes)))}
                        </span>
                      </div>
                      <p className="note asr-pack-desc">
                        {supportsMacFlagship
                          ? t('tts_flagship_desc_ready', 'Apache-2.0 10 语原生神经语音（约 1.8 GB），支持情感表达与 9 种音色，仅在 Apple Silicon ≥16 GB Mac 本地运行。')
                          : t('tts_flagship_desc_locked', '需 Apple Silicon Mac、16 GB 以上内存及 macOS 14+。当前设备建议使用上方苹果系统优质人声或下方轻量离线包。')}
                      </p>
                      {flagshipBusy && ttsCardBusyKind === 'download' ? (
                        <div className="tts-pack-prog" role="progressbar" aria-valuenow={ttsCardPct} aria-valuemin={0} aria-valuemax={100}>
                          <div className={'tts-pack-prog-fill' + (ttsCardPct <= 0 ? ' is-indet' : '')} style={ttsCardPct > 0 ? { width: `${Math.min(100, ttsCardPct)}%` } : undefined} />
                        </div>
                      ) : null}
                      {supportsMacFlagship && flagshipBundleReady ? (
                        <>
                          {flagshipInstalled ? (
                            <div className="tts-flagship-voice-row">
                              <label htmlFor="tts-flagship-voice" className="tts-flagship-voice-label">
                                {t('tts_flagship_voice_label', '旗舰音色')}
                              </label>
                              <select id="tts-flagship-voice" className="tts-flagship-voice-select"
                                value={ttsFlagshipVoice} disabled={!!ttsCardBusyPack || !!ttsPreviewPack}
                                onChange={(ev) => selectFlagshipVoice(ev.target.value)}>
                                {flagshipVoices.map((v) => (
                                  <option key={v} value={v}>{v.replace(/_/g, ' ')}</option>
                                ))}
                              </select>
                            </div>
                          ) : null}
                          {flagshipInstalled && isFlagshipActive ? (
                            <div className="tts-pack-status-row">
                              <span className="tts-pack-active-tag" id="tts-flagship-active-tag">
                                {t('tts_apple_active_badge', '当前使用中')}
                              </span>
                            </div>
                          ) : null}
                          <div className="asr-pack-acts tts-pack-acts">
                            {flagshipInstalled ? (
                              <>
                                {!isFlagshipActive ? (
                                  <button type="button" className="secondary asr-pack-btn" id="tts-pack-use-qwen3-tts-06b"
                                    disabled={!!ttsCardBusyPack || !!ttsPreviewPack} onClick={() => switchTtsEngineQuick('device', flagshipDir)}>
                                    {t('tts_pack_use_btn', '设为当前语音')}
                                  </button>
                                ) : null}
                                <button type="button" className={'secondary asr-pack-btn tts-pack-preview-btn' + (ttsPreviewPack === flagshipDir ? (' is-active-action' + (ttsPreviewPhase === 'play' ? ' is-playing' : '')) : '')} id="tts-pack-preview-qwen3-tts-06b"
                                  disabled={!!ttsCardBusyPack || !!ttsPreviewPack} onClick={() => previewNeuralTtsPack(flagshipDir, ['qwen3'])}>
                                  {ttsPreviewPack === flagshipDir ? (
                                    ttsPreviewPhase === 'play'
                                      ? (<><span className="tts-play-dot" aria-hidden="true" />{t('tts_test_ok', '播放中')}</>)
                                      : (<><span className="tts-spin" aria-hidden="true" />{t('tts_testing', '正在合成…')}</>)
                                  ) : t('tts_pack_preview_btn', '试听')}
                                </button>
                                <button type="button" className="secondary asr-pack-btn tts-pack-rm-btn" id="tts-pack-rm-qwen3-tts-06b"
                                  disabled={!!ttsCardBusyPack || !!ttsPreviewPack} onClick={() => deleteNeuralTtsPack(flagshipDir, t('tts_flagship_title', 'Qwen3-TTS 0.6B · Mac 旗舰音质'))}>
                                  {(flagshipBusy && ttsCardBusyKind === 'delete') ? t('tts_pack_deleting', '删除中…') : t('asr_pack_delete', '删除释放空间')}
                                </button>
                              </>
                            ) : (
                              <button type="button" className={'secondary asr-pack-btn' + (flagshipBusy ? ' is-active-action' : '')} id="tts-pack-dl-qwen3-tts-06b"
                                disabled={!!ttsCardBusyPack || !!ttsPreviewPack} onClick={() => downloadNeuralTtsPack(flagshipDir, ['qwen3'])}>
                                {flagshipBusy ? (<><span className="tts-spin" aria-hidden="true" />{t('asr_pack_downloading', '下载中…')}</>) : t('tts_pack_dl', '下载')}
                              </button>
                            )}
                          </div>
                        </>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="tts-pack-grid" id="tts-pack-grid">
                    {neuralPacks.map(renderPackCard)}
                  </div>
                </div>
              </div>
            </div>
          );
        })() : null}

        <div className="settings-card-group">
          <h3 className="settings-group-title">{t('review_section', '复习')}</h3>
          <div className="sgroup settings-card" id="g-speech-review">
            <div className="settings-field-row">
              <label htmlFor="daily" id="daily-label">{t('settings_row_daily', '每天新卡')}</label>
              <div className="settings-stepper">
                <button id="daily-minus" type="button" aria-label={t('settings_stepper_minus', '减少')}>−</button>
                <input id="daily" type="number" min="1" max="200" step="1" inputMode="numeric" />
                <button id="daily-plus" type="button" aria-label={t('settings_stepper_plus', '增加')}>+</button>
              </div>
            </div>
            <label className="settings-field-row settings-switch-row">
              <span id="tts-auto-label">{t('settings_row_auto_read', '自动朗读')}</span>
              <input id="tts-auto" type="checkbox" className="settings-switch" />
            </label>
          </div>
        </div>

        <div className="sgroup" id="g-tts">
          <h3 id="tts-title">{t('tts_engine', '语音引擎')}</h3>
          <DepLineView id="dep-review" {...depProps} slots={['tts', 'notes']} />
          <div id="tts-core" ref={ttsCoreRef} />
          <p className="note" id="tts-engine-hint" hidden></p>
          {/* 离线模型行（learning-design §9.1.1，2026-09-17）：只在选了「设备内置朗读」时出现。 */}
          <div className="field" id="tts-offline-row" hidden>
            <span id="tts-offline-label">{t('tts_pack_label', '离线朗读')}</span>
            <p className="note" id="tts-offline-state" role="status" aria-live="polite"></p>
            <progress id="tts-offline-progress" max="100" value="0" hidden></progress>
            <button id="tts-offline-dl" type="button" className="secondary"></button>
          </div>
          <label className="field">
            <button id="btn-tts-test" type="button"></button>
          </label>
          <p className="note" id="test-tts-note"></p>
          <p className="note" id="tts-note">{hostedOnly
            ? t('app_set_tts_note_hosted', '语言未知的卡片将使用上面选定的朗读语音；默认使用苹果系统语音或本机离线神经语音，完全免费且音频不出设备。')
            : t('app_set_tts_note', '语言未知的卡（例如在 Safari 里采集的 —— 那里没有语言检测）只用上面选定的朗读语音；不选则这类卡无法朗读。语音 API Key 与句子解析的密钥一样：只存这台设备、不随账号同步，本机明文保存。')}</p>
        </div>
        <div className="sgroup" id="g-stt" hidden={hostedOnly}>
          <h3 id="stt-title">{t('stt_engine', '转写引擎')}</h3>
          <div id="stt-core" ref={sttCoreRef} />
          <p className="note" id="stt-engine-hint" hidden></p>
          <label className="field">
            <button id="btn-test-stt" type="button">{t('engine_test', '测试连接')}</button>
          </label>
          <p className="note" id="test-stt-note"></p>
          <p className="note" id="stt-note">{t('stt_hint', '「说」题的录音会发到这里配置的端点转写，识别完立即丢弃、不存储不同步；不配置则不出「说」题。密钥只存本机。')}</p>
        </div>
        <div className="sgroup" id="g-langpacks">
          <h3 id="langpacks-title">{t('langpacks_title', '语言包与朗读')}</h3>
          <div className="langpacks-row" id="langpacks-status-row">
            <p className="note" id="langpacks-state" role="status" aria-live="polite"></p>
            <button id="set-pack-manage" type="button" className="secondary">{t('langpacks_manage', '管理')}</button>
          </div>
          <p className="note" id="langpacks-tts-state" role="status" aria-live="polite">{t('langpacks_tts_ready', '离线朗读 · 已就绪')}</p>
          <button
            id="langpacks-retry-reset"
            type="button"
            className="link langpacks-retry-reset"
            hidden={!packRetryCapped}
            onClick={resetPackRetryFromSettings}
          >
            {t('firstrun_packs_retry_reset_network', '我已切换网络，重新尝试')}
          </button>
        </div>
      </div>

      {/* ── 功能：组页（宽窗侧栏用） + 各功能子页 ───────────────────────── */}
      <div className="sec settings-pane" id="sec-features" hidden={page !== 'sec-features'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('opt_sec_features', '功能')}</h3></div></div>
        {renderGroup('features', true)}
      </div>

      <div className="sec settings-pane" id="sec-engines" hidden={page !== 'sec-engines'}>
        <div className="sec-head sec-head--tabs">
          <div className="sec-title"><h3>{hostedOnly ? t('opt_sec_engines_hosted', '翻译与额度') : t('opt_sec_engines', '引擎与密钥')}</h3></div>
          {/* 引擎子页自己的 segmented：宽窗与标题同行（与扩展一致），窄窗仅留 tab。 */}
          <div className="mode-tabs" id="mode-tabs" role="tablist" hidden={hostedOnly || !quickAvail}>
            <button id="mode-quick" type="button" role="tab" aria-selected={!detail}
              className={!detail ? '' : 'mode-tab-muted'}>
              {!wide && !detail ? '✓ ' : ''}{t('opt_mode_quick', '一键')}
              {!wide && detail ? <small className="mode-tab-hint"> {t('opt_mode_detail_hint_other', '选用将覆盖分项配置')}</small> : null}
            </button>
            <button id="mode-detail" type="button" role="tab" aria-selected={detail}
              className={detail ? '' : 'mode-tab-muted'}>
              {!wide && detail ? '✓ ' : ''}{t('opt_mode_detail', '分项')}
              {!wide && !detail ? <small className="mode-tab-hint"> {t('opt_mode_quick_hint_other', '选用将作废一键配置')}</small> : null}
            </button>
          </div>
        </div>
        {/* BEL-233 r3 / BEL-371：额度卡与一键配置卡在这个位置二选一，按 chat 槽的存储判据
            条件渲染 —— 不是 hidden。key 态下额度卡整块不挂，额度态下一键卡整块不挂。
            分项档（detail=true）只收起一键卡；额度卡与下面的分项组照旧都在。 */}
        {showGrantCard && page === 'sec-engines' ? (
          <GrantCard
            t={t}
            status={grantState && grantState.status}
            card={quotaCard}
            balance={quotaBal}
            busy={grantBusy.current}
            flavor={Registry.flavor()}
            hostedOnly={hostedOnly}
            withDetailLink={false}
            onRefresh={refreshQuota}
            onAction={handleGrantCardAction}
            showTopup={appStoreIap}
            onTopup={(m) => openIapSheet(m, 'settings_quota')}
            onManage={handleIapManage}
            hidden={!grantVisible}
          />
        ) : null}
        {!grantActive || keyMode ? (
          <section className="quick-only" id="quick-setup-card" hidden={detail || !quickAvail}>
            <h3 id="quick-setup-title">{t('qs_title', '用一把 key 配好全部')}</h3>
            <div id="quick-setup"></div>
            {/* 卡底切回免费额度：复用额度卡 restore 的同一条 claimAndApply
                ({overwrite:true})。成功 → chat 槽换成额度令牌 → 重画后 freeCard
                成立，一键卡随之消失；失败 → grantAction 的 catch 交给 hooks.say。
                中国版没有免费额度通道，这个入口不出现。 */}
            {LearnGrant.enabled() ? (
              <button type="button" id="quick-switch-free" className="quick-switch-free"
                onClick={() => switchToFree(settingsModel.currentSession())}>
                {t('grant_switch_free', '改用免费额度')}
              </button>
            ) : null}
          </section>
        ) : null}

        {/* 「从哪来」的那一行（画布第 7 页 SetupFrom）。系统翻译的弹层 / Mac 快译面板把人
             推过来配引擎时，先说清楚他为什么在这儿；配好之后同一行就地变成「你可以回去了」。 */}
        <p className="note" id="setup-from" hidden></p>

        {/* 「配好了」的回执（画布第 7 页 SetupDone）。四个落点一种回执：先摆出自检行，
             再逐行落成 ✓/✗，最后一句话 + 一个随「从哪来」变的下一步。
             **没通过就不说「可以用了」** —— 见 app/setup-done.js 的文件头。 */}
        <section id="setup-done" hidden>
          <h3 id="setup-done-title"></h3>
          <div id="setup-done-rows"></div>
          <p id="setup-done-note"></p>
          <div className="row" id="setup-done-act" hidden></div>
        </section>

        {/* 永不同屏，但路必须有：详细档顶上一行指回快速档 */}
        <p className="note adv-only" id="app-adv-hint" hidden={hostedOnly || !detail}><button type="button" className="link" id="app-adv-hint-go">{t('opt_adv_hint', '一键配置在「一键」里 →')}</button></p>

        <div className="sgroup adv-only" id="g-notes" hidden={hostedOnly || !detail}>
          <h3 id="notes-title">{t('app_set_notes_title', '翻译与句子解析')}</h3>
          <div id="notes-core" ref={notesCoreRef} />
          <label className="field adv-only" hidden={!detail}>
            <button id="btn-test-notes" type="button">{t('engine_test', '测试连接')}</button>
          </label>
          <p className="note" id="test-notes-note"></p>
          <p className="note" id="notes-note">{t('app_set_notes_note', '这个引擎负责 App 里的每一处翻译：系统翻译、快速翻译、文档翻译、对话与实时字幕的译文，以及句子解析（生词 / 短语 / 语法）。调用你自己的 API；密钥只存在这台设备上，不随账号同步；与浏览器扩展里配置的密钥互不相通，安全性也相同 —— 都是本机明文保存。')}</p>

          {/* BEL-371 A3：第 4 槽「解析这句（可选）」折叠区 —— 默认跟随翻译引擎，按需单独配置。 */}
          <details className="subblock" id="explain-block">
            <summary id="explain-title">{t('notes_block_title', '解析这句（可选）')}</summary>
            <p className="note" id="explain-hint">{t('notes_engine_hint', '「解析这句」用的对话引擎。默认跟随上面的翻译引擎；思考（推理）型模型不适合解析。')}</p>
            <div id="explain-core" ref={explainCoreRef} />
            <label className="field">
              <button id="btn-test-explain" type="button">{t('engine_test', '测试连接')}</button>
            </label>
            <p className="note" id="test-explain-note"></p>
          </details>
        </div>

        {/* N24 M-04 / BEL-358（选项 3D）：6 项结构化高级参数由共享 AdvancedParams 收口（零原始 JSON 框）；不受 !detail 门控，免费额度模式同样可微调。 */}
        <div className="sgroup" id="g-adv-params">
          <AdvancedParams
            id="notes-adv-params"
            t={t}
            values={depsSettings}
            provider={(depsSettings && depsSettings.provider) || ''}
            apiBaseUrl={(depsSettings && depsSettings.apiBaseUrl) || ''}
            apiModel={(depsSettings && depsSettings.apiModel) || ''}
            onWrite={(patch) => settingsModel.set(patch)}
            onSaved={() => showToast(t('toast_saved', '已保存'))}
          />
        </div>
      </div>

      <div className="sec settings-pane" id="sec-listen" hidden={page !== 'sec-listen'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('listen_settings_title', '对话 · 实时听译')}</h3></div></div>
        <div className="sgroup" id="g-listen">
          <h3 id="listen-title" hidden>{t('listen_settings_title', '对话 · 实时听译')}</h3>
          <DepLineView id="dep-listen" {...depProps} slots={['live', 'chat', 'tts']} />
          <label className="check">
            <input id="listen-capture" type="checkbox" />
            <span id="listen-capture-label">{t('listen_capture_label', '对话进复习（来源「对话」）')}</span>
          </label>
          <p className="note" id="listen-capture-note">{t('listen_capture_note', '「对话 · 实时听译」默认在本机离线识别，只在你点底部录音键开始收音后启动，音频不经我们的服务器；不保存任何录音，只保留文字（且只在这个开关开着时保留）。')}</p>
          {/* 两段披露从听译页搬到这里（改稿 D，2026-10-09 用户定：听译页精简，说明放设置）。
              文字一字不改 —— 免费额度那条路仍有单独披露（AGENTS.md 规则 4 / learning-design §2.1）。 */}
          <p className="note" id="set-listen-privacy">{t('listen_device_privacy', '本机转写：边说边出字；整句定稿后连同前几句上下文一起发去翻译：自己配了 key 时直接发给你配的服务商，用免费额度时经我们的服务器转发，不保存文字。选「设备内置朗读」时，语音在你的设备上合成，首次使用会下载一次离线模型。')}</p>
          {/* 语言对**不再常驻**（§9.6.1.5，2026-10-07 用户拍）：端上 LID 认得出，用户不用先选。
               这里只留一句说明 —— 手动指定在听译页的语言控件里（兜底）。 */}
          <p className="note" id="listen-lang-note">{t('listen_lang_note',
            '在你选的两门语言之间自动识别。听译页里可以随时改这两门语言。')}</p>
          {/* 识别语言包（§9.1.1，镜像 §9.6 的 downloading 态）：本机识别器的语言包由系统按需下载；
               换了语言先在这里说清在不在，而不是等到点「开始听」才发现要等。 */}
          <div className="field" id="listen-pack-row" hidden>
            <p className="note" id="listen-pack-state" role="status" aria-live="polite"></p>
            <progress id="listen-pack-progress" max="100" value="0" hidden></progress>
            <button id="listen-pack-dl" type="button" className="secondary"></button>
          </div>
          <label className="check">
            <input id="listen-autospeak" type="checkbox" />
            <span id="listen-autospeak-label">{t('listen_autospeak_label', '自动朗读译文')}</span>
          </label>
          <p className="note" id="listen-autospeak-note">{t('listen_autospeak_note',
            '整句翻译完之后自动读出来。对方说的读给你听，你说的读给对方听。')}</p>
          {/* BEL-474（B+ · domain-design §2.4 Rule 16）：端侧低音量说话人声纹分离与 opt-in 本机自声抑制（默认关闭）。 */}
          {(listenModel.isMacHost() || listenModel.isIOSHost()) && (() => {
            const spkManifest = getSpeakerManifest();
            const spkHosted = !!(spkManifest && spkManifest.hostedReady);
            const badgeText = speakerState === 'downloading'
              ? t('speaker_badge_downloading', '下载中 {pct}%').replace('{pct}', String(speakerPct))
              : speakerState === 'failed'
                ? t('speaker_badge_failed', '下载失败')
                : speakerState === 'evicted'
                  ? t('speaker_badge_evicted', '内存紧缺已暂停')
                  : !speakerSep
                    ? t('speaker_badge_off', '默认关闭')
                    : speakerHasSelf
                      ? t('speaker_badge_ready_self', '已就绪 · 已录自声')
                      : t('speaker_badge_ready', '已就绪 · 7.0 MB');
            const badgeCls = speakerState === 'downloading' || speakerState === 'evicted'
              ? ' terra'
              : speakerState === 'failed'
                ? ' danger'
                : speakerSep && speakerState === 'ready'
                  ? ' sage'
                  : '';
            return (
              <div className="speaker-sv-card" id="speaker-sv-card">
                <div className="speaker-sv-head">
                  <div className="speaker-sv-title-wrap">
                    <strong className="speaker-sv-title">{t('speaker_section_title', '端侧说话人分离（可选）')}</strong>
                    <p className="note speaker-sv-sub">{t('speaker_section_sub', '会话结束清空内存声纹，不进复习库')}</p>
                  </div>
                  <span className={'speaker-pill' + badgeCls} id="speaker-sv-badge">{badgeText}</span>
                </div>
                <div className="speaker-priv-tags" aria-label={t('speaker_privacy_group', '隐私保障')}>
                  <span className="speaker-priv-tag">{t('speaker_priv_ram', '在线声纹仅占内存·停即覆零')}</span>
                  <span className="speaker-priv-tag">{t('speaker_priv_nocloud', '不进云备份')}</span>
                  <span className="speaker-priv-tag">{t('speaker_priv_wipe', '一键覆零删除')}</span>
                </div>
                <label className="check speaker-check-row">
                  <input id="listen-speaker-sep" type="checkbox" checked={speakerSep}
                    disabled={speakerState === 'downloading' || (!spkHosted && speakerState !== 'ready')}
                    onChange={(e) => toggleSpeakerSep(e.target.checked)} />
                  <span id="listen-speaker-sep-label">{t('speaker_enable_label', '启用说话人标签（≥2.5 秒发言）')}</span>
                </label>
                {speakerSep && speakerState === 'downloading' && (
                  <div className="speaker-status-box" id="speaker-dl-box">
                    <p className="note">{t('speaker_downloading_note', '正在下载端侧声纹模型（7.0 MB，仅首次离线下载，音频不离机）…')}</p>
                    <progress id="speaker-dl-progress" max="100" value={speakerPct}></progress>
                  </div>
                )}
                {speakerSep && speakerState === 'failed' && (
                  <div className="speaker-status-box" id="speaker-err-box" role="alert">
                    <p className="note err">{t('speaker_download_failed', '声纹模型下载失败（{why}）—— 不影响正常听译与实时字幕。').replace('{why}', speakerErr || 'network')}</p>
                    <div className="speaker-btn-row">
                      <button type="button" id="speaker-retry-dl" className="secondary" onClick={() => downloadSpeakerModel(true)}>
                        {t('speaker_retry_dl', '重新下载（7.0 MB）')}
                      </button>
                    </div>
                  </div>
                )}
                {speakerSep && speakerState === 'evicted' && (
                  <div className="speaker-evict-box" id="speaker-evict-box" role="status">
                    <span>{t('speaker_evicted_settings', '系统内存吃紧，已自动释放声纹模型（回收约 94 MB）；普通听译照常进行。')}</span>
                    <button type="button" id="speaker-reload-btn" className="link" onClick={() => probeSpeakerModel(true, selfSuppress)}>
                      {t('speaker_evicted_reload', '恢复')}
                    </button>
                  </div>
                )}
                {speakerSep && speakerState === 'ready' && (
                  <div className="speaker-self-box" id="speaker-self-box">
                    <div className="speaker-self-head">
                      <div>
                        <div className="speaker-self-title">{t('speaker_self_title', '本机自声参考声纹')}</div>
                        <p className="note" id="speaker-self-status">
                          {speakerHasSelf
                            ? t('speaker_self_saved', '已录好（仅本机沙盒 · 已排除云备份）')
                            : t('speaker_self_absent', '未录制 · 录制 3 秒即可在听译页一键过滤自声')}
                        </p>
                      </div>
                      <div className="speaker-btn-row">
                        <button type="button" id="speaker-enroll-open" className={speakerHasSelf ? 'secondary' : ''} onClick={openEnrollSheet}>
                          {speakerHasSelf ? t('speaker_reenroll_btn', '重录 3 秒') : t('speaker_enroll_btn', '去录制（3 秒）')}
                        </button>
                        {speakerHasSelf && (
                          <button type="button" id="speaker-clear-ask" className="secondary speaker-danger-btn"
                            onClick={() => setConfirmClearSelf(true)}>
                            {t('speaker_clear_btn', '删除')}
                          </button>
                        )}
                      </div>
                    </div>
                    {confirmClearSelf && (
                      <div className="speaker-confirm-box" id="speaker-clear-confirm-box" role="alert">
                        <p className="note err">{t('speaker_clear_confirm_note', '确认覆零删除？将以零字节覆写本机声纹并释放内存，同时关闭「过滤自声」。')}</p>
                        <div className="speaker-btn-row">
                          <button type="button" id="speaker-clear-confirm" className="secondary speaker-danger-btn"
                            onClick={clearSelfVoiceprintConfirmed}>
                            {t('speaker_clear_confirm_btn', '确认覆零删除')}
                          </button>
                          <button type="button" id="speaker-clear-cancel" className="secondary"
                            onClick={() => setConfirmClearSelf(false)}>
                            {t('cancel', '取消')}
                          </button>
                        </div>
                      </div>
                    )}
                    <label className="check speaker-check-row">
                      <input id="listen-self-suppress" type="checkbox" checked={selfSuppress && speakerHasSelf}
                        disabled={!speakerHasSelf}
                        onChange={(e) => toggleSelfSuppress(e.target.checked)} />
                      <span id="listen-self-suppress-label">{t('speaker_self_suppress_label', '默认过滤自声（听译页也可随时切）')}</span>
                    </label>
                  </div>
                )}
                {listenModel.isMacHost() && (
                  <p className="note speaker-mac-hint">
                    {t('speaker_mac_hint', 'Mac 提示：线上会议外放或走系统音频采集时，建议开启「过滤自声」以避免桌面麦克风回音触发重复翻译。')}
                  </p>
                )}
              </div>
            );
          })()}
          {/* BEL-451 / BEL-452 / BEL-453 / BEL-455：C+B 混合离线语音模型管理（默认折叠，展开可看硬件分档、空间占用、一键删包与大包选项；零 5 名额限额）。 */}
          {(listenModel.isMacHost() || listenModel.isIOSHost()) && (() => {
            const tier = (asrCaps && asrCaps.tier) || (listenModel.isMacHost() ? 'desktop_pro' : 'standard');
            const diskMap = (asrCaps && asrCaps.packDiskBytes) || {};
            const availBytes = (asrCaps && asrCaps.availableDiskBytes) || 0;
            const supportsEu = tier === 'high_spec' || tier === 'desktop_pro';
            const supportsFlagship = tier === 'desktop_pro';
            const tierText = tier === 'desktop_pro'
              ? t('asr_tier_desktop_pro', '桌面旗舰档 · 支持全部大模型')
              : tier === 'high_spec'
                ? t('asr_tier_high_spec', '高配档 · 支持欧语大包')
                : tier === 'legacy'
                  ? t('asr_tier_legacy', '兼容档 · 建议配合系统朗读')
                  : t('asr_tier_standard', '标准档 · 全 12 语离线双包');
            const flavor = (Registry.flavor && Registry.flavor()) || 'global';
            const pkManifest = (typeof mtDeviceParakeetFor === 'function') ? mtDeviceParakeetFor(flavor) : null;
            const qwManifest = (typeof mtDeviceQwen3AsrFor === 'function') ? mtDeviceQwen3AsrFor(flavor) : null;
            const pkHosted = !!(pkManifest && pkManifest.hostedReady);
            const qwHosted = !!(qwManifest && qwManifest.hostedReady);
            const packs = [
              {
                id: 'sensevoice_4lang',
                title: t('asr_pack_a_title', '极速包 · 中/英/日/韩'),
                desc: t('asr_pack_a_desc', 'SenseVoice-Small v4 · 下载约 153 MB · 43× 实时'),
                bytes: Number(diskMap.sensevoice_4lang) || 0,
                eligible: true,
                hosted: true,
              },
              {
                id: 'whisper_12lang',
                title: t('asr_pack_b_title', '全 12 语包 · 泰/阿/欧语'),
                desc: t('asr_pack_b_desc', 'Whisper-small 12 语 · 下载约 186 MB · 无名额上限'),
                bytes: Number(diskMap.whisper_12lang) || 0,
                eligible: true,
                hosted: true,
              },
              {
                id: 'parakeet_tdt_eu',
                title: t('asr_pack_eu_title', '欧语高精大包 · Parakeet 0.6B'),
                desc: t('asr_pack_eu_desc', '英/法/德/西/意/葡/俄 · 下载约 466 MB · 36× 实时'),
                bytes: Number(diskMap.parakeet_tdt_eu) || 0,
                eligible: supportsEu,
                lockText: t('asr_lock_high_spec', '需要 8 GB 及以上内存设备'),
                hosted: pkHosted,
              },
              {
                id: 'qwen3_asr',
                title: t('asr_pack_flagship_title', '旗舰全 12 语大包 · Qwen3-ASR 0.6B'),
                desc: t('asr_pack_flagship_desc', '单模型统一 12 语 · 下载约 838 MB · 8.2× 实时'),
                bytes: Number(diskMap.qwen3_asr) || 0,
                eligible: supportsFlagship,
                lockText: t('asr_lock_desktop_pro', '仅限 Apple Silicon Mac / 16 GB iPad Pro'),
                hosted: qwHosted,
              },
            ];
            return (
              <details className="subblock asr-models-block" id="asr-models-block">
                <summary id="asr-models-summary">
                  <span>{t('asr_models_title', '离线语音模型（高级）')}</span>
                  <span className="asr-tier-pill" id="asr-tier-pill">{tierText}</span>
                </summary>
                <p className="note" id="asr-models-lede">
                  {t('asr_models_lede', '全部 12 门语言均使用自托管离线模型，无系统 5 语名额上限，音频不离开设备。').replace(/[。.]\s*$/, '')}
                  {availBytes > 0 ? (' · ' + t('asr_disk_free', '可用空间 {size}').replace('{size}', formatSizeMB(availBytes))) : ''}
                </p>
                {asrPackErr === 'disk' && (
                  <p className="note err asr-disk-alert" id="asr-disk-alert" role="alert">
                    {t('asr_disk_full_action', '可用存储空间不足（需预留约 1.5 倍解压空间）。请先删除下方暂不使用的模型包或清理系统空间后再试。')}
                  </p>
                )}
                {asrPackErr && asrPackErr !== 'disk' && (
                  <p className="note err" id="asr-pack-err" role="alert">
                    {t('listen_pack_failed', '识别语言包下载失败：{why} —— 多半是网络问题，稍后重试').replace('{why}', asrPackErr)}
                  </p>
                )}
                <div className="asr-pack-grid" id="asr-pack-grid">
                  {packs.map((p) => {
                    const installed = p.bytes > 0;
                    const busy = asrBusyPack === p.id;
                    return (
                      <div key={p.id} className={'asr-pack-card' + (!p.eligible ? ' locked' : '') + (installed ? ' installed' : '')} id={'asr-pack-' + p.id}>
                        <div className="asr-pack-head">
                          <strong className="asr-pack-name">{p.title}</strong>
                          <span className="asr-pack-badge">
                            {busy
                              ? (asrPackPct + '%')
                              : installed
                                ? (t('firstrun_packs_done', '已就绪') + ' · ' + formatSizeMB(p.bytes))
                                : !p.eligible
                                  ? t('asr_pack_locked', '硬件未达档')
                                  : !p.hosted
                                    ? t('asr_pack_pending', '即将上架')
                                    : t('firstrun_quota_tag_absent', '未下载')}
                          </span>
                        </div>
                        <p className="note asr-pack-desc">{!p.eligible && p.lockText ? p.lockText : p.desc}</p>
                        <div className="asr-pack-acts">
                          {installed ? (
                            <button type="button" className="secondary asr-pack-btn" disabled={!!asrBusyPack}
                              onClick={() => deleteAsrPack(p.id)}>
                              {t('asr_pack_delete', '删除释放空间')}
                            </button>
                          ) : (p.eligible && p.hosted) ? (
                            <button type="button" className="secondary asr-pack-btn" disabled={!!asrBusyPack}
                              onClick={() => downloadAsrPack(p.id)}>
                              {busy ? t('asr_pack_downloading', '下载中…') : t('listen_pack_dl', '下载')}
                            </button>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <label className="field asr-pref-field" htmlFor="asr-preferred-pack">
                  <span>{t('asr_pref_label', '识别模型策略')}</span>
                  <select id="asr-preferred-pack" value={asrPreferred} onChange={async (e) => {
                    const v = String(e.target.value || '');
                    setAsrPreferred(v);
                    await settingsModel.set({ asrPreferredPack: v });
                    showToast(t('toast_saved', '已保存'));
                  }}>
                    <option value="">{t('asr_pref_auto', '自动匹配最佳模型（推荐）')}</option>
                    <option value="sensevoice_4lang">{t('asr_pack_a_title', '极速包 · 中/英/日/韩')}</option>
                    <option value="whisper_12lang">{t('asr_pack_b_title', '全 12 语包 · 泰/阿/欧语')}</option>
                    {supportsEu && (
                      <option value="parakeet_tdt_eu" disabled={!(Number(diskMap.parakeet_tdt_eu) > 0)}>
                        {t('asr_pack_eu_title', '欧语高精大包 · Parakeet 0.6B')}
                      </option>
                    )}
                    {supportsFlagship && (
                      <option value="qwen3_asr" disabled={!(Number(diskMap.qwen3_asr) > 0)}>
                        {t('asr_pack_flagship_title', '旗舰全 12 语大包 · Qwen3-ASR 0.6B')}
                      </option>
                    )}
                  </select>
                </label>
              </details>
            );
          })()}
          {/* 1.21.2 泰语 Grok BYOK（Pencil B-01/02/03）。china flavor 与 BEL-519 App Store 托管模式整块不渲染。 */}
          {!hostedOnly ? (
          <div id="thai-grok-block" hidden>
            <h4 id="thai-grok-title">{t('thai_grok_section', '泰语识别（Grok）')}</h4>
            <label className="check">
              <input id="thai-grok-enable" type="checkbox" />
              <span id="thai-grok-enable-label">{t('thai_grok_enable_label', '使用 Grok 识别泰语')}</span>
            </label>
            <label className="field" id="thai-grok-key-row">
              <span id="thai-grok-key-label">{t('thai_grok_key_label', 'API Key · xAI')}</span>
              <div className="row">
                <input id="thai-grok-key" type="password" autoComplete="off" spellCheck="false"
                  placeholder={t('thai_grok_key_placeholder', '粘贴 xAI API Key')} />
                <button id="thai-grok-key-clear" type="button" className="secondary">
                  {t('thai_grok_key_clear', '清空')}
                </button>
              </div>
            </label>
            <p className="note" id="thai-grok-nokey" hidden role="status">
              {t('thai_grok_nokey', '未填 API Key · 泰语识别不可用')}
            </p>
            <p className="note" id="thai-grok-nokey-scope" hidden>
              {t('thai_grok_nokey_scope', '只影响泰语识别，不中断整场听译')}
            </p>
            <p className="note" id="thai-grok-local-note">{t('thai_grok_local_note', '密钥只存在本机')}</p>
          </div>
          ) : null}
        </div>
      </div>

      <div className="sec settings-pane" id="sec-subtitles" hidden={page !== 'sec-subtitles'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('subtitle_title', '实时字幕')}</h3></div></div>
        <div className="sgroup" id="g-subtitles">
          <h3 id="subtitles-title" hidden>{t('subtitle_title', '实时字幕')}</h3>
          <p className="note" id="set-subs-privacy">{listenModel.isMacHost()
            ? t('subtitle_privacy', '只在你点「开始」后听这台 Mac 正在播放的声音；声音只在本机识别（或只发往你配置的转写端点），不录音、不保存，我们的服务器不参与。只有「字幕进复习」开着时，识别出的文字才会留在复习里。')
            : t('subtitle_privacy_ios', '只在你点「开始」后听这台 iPhone 外放的声音；声音只在本机识别（或只发往你配置的转写端点），不录音、不保存，我们的服务器不参与。只有「字幕进复习」开着时，识别出的文字才会留在复习里。')}</p>
          <label className="check">
            <input id="subtitle-capture" type="checkbox" />
            <span id="subtitle-capture-label">{t('subtitle_capture_label', '字幕进复习（来源「实时字幕」）')}</span>
          </label>
        </div>
      </div>

      <div className="sec settings-pane" id="sec-quick" hidden={page !== 'sec-quick'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('quick_title', '快速翻译')}</h3></div></div>
        <div className="sgroup" id="g-quick" hidden>
          <h3 id="quick-title" hidden>{t('quick_title', '快速翻译')}</h3>
          <label className="check">
            <input id="quick-enabled" type="checkbox" />
            <span id="quick-enabled-label">{t('quick_enabled_label', '在菜单栏常驻')}</span>
          </label>
          <p className="note" id="quick-enabled-note">{t('quick_enabled_note', '关掉后菜单栏图标消失，关闭窗口即退出 App。')}</p>
          {/* 三个全局快捷键（M-7）。行由 app/quick-settings.js 画：录制控件五态；「输入翻译」那一行在下面的「更多选项」里。 */}
          <div className="hk-head"><h4 id="quick-hotkeys-title"></h4><button id="quick-hotkeys-reset" type="button" className="link"></button></div>
          <div id="quick-hotkeys"></div>
          {/* 增强取词（M-5）：默认关，打开才问系统权限。原生没回 postEvent 能力时整行不出现。 */}
          <div id="quick-enhanced-row" hidden>
            <label className="check">
              <input id="quick-enhanced" type="checkbox" />
              <span id="quick-enhanced-label">{t('quick_enh_label', '增强取词')}</span>
            </label>
            <p className="note" id="quick-enhanced-hint">{t('quick_enh_hint', '选中文字后直接按快捷键，不用先按 ⌘C。需要一项系统权限，默认关闭。')}</p>
            <p className="note" id="quick-enhanced-state" role="status" hidden></p>
            <div className="row" id="quick-enhanced-actions" hidden>
              <button id="quick-enhanced-relaunch" type="button">{t('quick_enh_relaunch', '现在重开')}</button>
              <button id="quick-enhanced-privacy" type="button" className="secondary">{t('quick_enh_open_privacy', '打开系统设置')}</button>
            </div>
          </div>
          {/* 存入复习库（quickCapture，默认开；受学习总闸控制）。 */}
          <label className="check">
            <input id="quick-capture" type="checkbox" />
            <span id="quick-capture-label"></span>
          </label>
          <p className="note" id="quick-capture-hint"></p>
          {/* 「更多选项」：输入翻译的快捷键、屏幕录制状态、登录时启动（默认关）、给右键「服务」绑快捷键。
               画布写的是「详细档多露几行」，但「快速 / 详细」两档只许管「引擎与密钥」一节（test:app 的不变量）⇒
               这一块不跟全局档位，用块内自己的折叠区，默认收起。 */}
          <details className="quick-more" id="quick-more">
            <summary id="quick-more-title"></summary>
            <div id="quick-hotkeys-more"></div>
            <p className="note" id="quick-screen-state" role="status"></p>
            <div className="row"><button id="quick-screen-privacy" type="button" className="secondary" hidden></button></div>
            <div id="quick-login-row" hidden>
              <label className="check">
                <input id="quick-login" type="checkbox" />
                <span id="quick-login-label"></span>
              </label>
              <p className="note" id="quick-login-hint"></p>
              <p className="note" id="quick-login-approval" role="status" hidden></p>
              <div className="row"><button id="quick-login-go" type="button" className="secondary" hidden></button></div>
            </div>
            <p className="note"><button id="quick-services-go" type="button" className="link"></button></p>
          </details>
        </div>
      </div>

      <div className="sec settings-pane" id="sec-docs" hidden={page !== 'sec-docs'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('doc_title', '文档翻译')}</h3></div></div>
        <div className="sgroup" id="g-docs">
          <h3 id="docs-title" hidden>{t('doc_title', '文档翻译')}</h3>
          <DepLineView id="dep-docs" {...depProps} slots={['chat']} />
          <label className="check">
            <input id="doc-capture" type="checkbox" />
            <span id="doc-capture-label">{t('doc_capture_label', '文档译文进复习（来源「文档」）')}</span>
          </label>
          <p className="note" id="doc-capture-note">{t('doc_privacy', '文档只保存在本机，不同步、不导出。翻译时，文档的文字按你点开的页发往你配置的翻译端点 —— 不是整份，也不是打开就发；图片与扫描页以图片形式发往同一端点识别，只在你的引擎支持识别图片时。')}</p>
          <label className="check">
            <input id="doc-prefetch" type="checkbox" />
            <span id="doc-prefetch-label">{t('doc_prefetch_label', '提前解析下一页（不翻译）')}</span>
          </label>
        </div>
      </div>

      <div className="sec settings-pane" id="sec-drive" hidden={page !== 'sec-drive'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('drive_entry', '播客模式')}</h3></div></div>
        <div className="sgroup" id="g-drive">
          <h3 id="drive-title" hidden>{t('drive_entry', '播客模式')}</h3>
          <DepLineView id="dep-drive" {...depProps} slots={['tts', 'notes']} />
          <label className="check">
            <input id="drive-play-notes" type="checkbox" />
            <span id="drive-play-notes-label">{t('drive_play_notes', '播放时朗读句子解析')}</span>
          </label>
          <p className="note" id="drive-play-notes-note">{t('drive_play_notes_note', '开启后每张卡在原文和译文之后再读一遍解析（生词 / 短语 / 语法）。**没解析过的卡会自动调用你配置的解析引擎**——每张卡只收一次费，之后一直用缓存。不开则只读原文和译文。')}</p>
          {/* 出发前预载（learning-design §9.5）。第一下只算账、不发请求；第二下才花钱。
               这是 §9.2 修订后「允许的批量」的唯一实例，四个构成要件（先算账 / 第二下才跑 /
               可停 / 具名报账）都长在这几个元素上，别把它简化成一个直接开跑的按钮。 */}
          <label className="field">
            <span id="drive-preload-days-label">{t('drive_preload_days', '预载范围')}</span>
            <select id="drive-preload-days">
              <option value="0" id="drive-preload-days-0">{t('drive_preload_days_0', '今天要听的牌库')}</option>
              <option value="3" id="drive-preload-days-3">{t('drive_preload_days_3', '今天 + 未来 3 天')}</option>
              <option value="7" id="drive-preload-days-7">{t('drive_preload_days_7', '今天 + 未来 7 天')}</option>
            </select>
          </label>
          {/* 裸 button，**不要**包进 <label class="field">：label 会把激活转发给它内部的
               那个控件，于是一次点击派发两个 click 事件。旁边 btn-test-notes 之类包在 label
               里没出事，只是因为 runTest 在同步阶段就 disabled 了按钮（禁用的按钮不再派发）。
               这个按钮是两态的（算账 → 开跑），第二个事件会在开跑的瞬间把自己停掉。 */}
          <button id="btn-drive-preload" type="button" className="secondary"></button>
          <p className="note" id="drive-preload-note" role="status" aria-live="polite"></p>
          <p className="note" id="drive-preload-hint">{t('drive_preload_hint', '出发前点一下，把要听的语音、解析、译文全部下载到本机，路上没网也能整轮播完。第一下只算账、不花钱，看清楚要调用多少次再点第二下。')}</p>
          <p className="note" id="drive-audio-cache"></p>
          <button id="btn-drive-clear-audio" type="button" className="danger">{t('tts_clear_cache', '清空语音缓存')}</button>
          {/* 亮屏（§9.5）。App 在前台时屏幕不自动锁，这是 app:sync 的 idle-timer 补丁。
               但**锁屏之后保持亮屏第三方 App 做不到** —— 唯一能让锁屏卡片持续可见的是
               系统的「息屏常显」。所以这里写的是「去哪儿开」，不是「我们做不到」。 */}
          <p className="note" id="drive-awake-note">{t('drive_awake_note',
            '播客模式在前台时屏幕不会自动锁。锁屏之后想一直看到卡片，请打开系统的「息屏常显」：设置 → 显示与亮度 → 始终显示。')}</p>
        </div>
      </div>

      <div className="sec settings-pane" id="sec-sources" hidden={page !== 'sec-sources'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('learn_sources_manage', '来源管理')}</h3></div></div>
        <div className="sgroup" id="g-sources">
          <div id="app-sources"></div>
        </div>
      </div>

      <div className="sec settings-pane" id="sec-systrans" hidden={page !== 'sec-systrans'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('systrans_title', '系统翻译')}</h3></div></div>
        <div className="sgroup" id="g-systrans" hidden>
          <h3 id="systrans-title" hidden></h3>
          <p className="note" id="systrans-state" role="status" aria-live="polite"></p>
          <p className="note" id="systrans-intro"></p>
          <ol className="steps" id="systrans-steps">
            <li id="systrans-step1"></li>
            <li id="systrans-step2"></li>
            <li id="systrans-step3"></li>
          </ol>
          <p className="note" id="systrans-need"></p>
          <label className="check">
            <input id="systrans-capture" type="checkbox" />
            <span id="systrans-capture-label"></span>
          </label>
          <p className="note" id="systrans-capture-hint"></p>
          {/* 弹层字号（#495）：三档与字幕条 FONT_STEPS 同族（0.85/1/1.2），select 的
               option 值就是存储里的数。只缩放原文+译文正文；改完经 vault 快照，下次弹层生效。 */}
          <label className="field">
            <span id="systrans-font-label"></span>
            <select id="systrans-font">
              <option value="0.85" id="systrans-font-small"></option>
              <option value="1" id="systrans-font-std"></option>
              <option value="1.2" id="systrans-font-large"></option>
            </select>
          </label>
          <p className="note" id="systrans-font-hint"></p>
        </div>
      </div>

      <div className="sec settings-pane" id="sec-webext" hidden={page !== 'sec-webext'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('settings_row_webext', '浏览器扩展')}</h3></div></div>
        <div className="sgroup" id="g-webext">
          <h3 id="webext-title">{t('app_ext_unknown_title', '先把浏览器那半边打通')}</h3>
          <p className="note" id="webext-note">{t('app_ext_ios_body', '卡片来自 Safari 扩展：在 Safari 里点地址栏左边的扩展图标 →「管理扩展」→ 打开大肚猴翻译。')}</p>
          <button id="webext-setup" type="button" className="secondary">{t('app_ext_open_setup', '在网页上完成设置')}</button>
        </div>
      </div>

      <div className="sec settings-pane" id="sec-extbanner" hidden={page !== 'sec-extbanner'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('extb_title', 'Safari 扩展')}</h3></div></div>
        <div className="sgroup" id="g-extbanner" hidden>
          <h3 id="extb-title" hidden></h3>
          <p className="note" id="extb-note"></p>
          <button id="extb-restore" type="button" className="secondary"></button>
          <p className="note" id="extb-done" role="status" aria-live="polite" hidden></p>
        </div>
      </div>

      {/* ── 账号与数据：方案 A 宽屏直接平铺账号/学习库/缓存/遥测/诊断，窄屏仍按子页独立进入 ── */}
      <div className="sec settings-pane" id="sec-account"
        hidden={wide ? railForPage(page) !== 'sec-account' : !ACCOUNT_SUBS.has(page)}>
        <div className="sec-head"><div className="sec-title"><h3>{t('opt_sec_account', '账号与数据')}</h3></div></div>

        <div className="sec-sub" id="sec-account-profile" hidden={!wide && page !== 'sec-account-profile'}>
          <div className="sgroup" id="g-account">
            <h3 id="account-title" hidden={!wide}>{t('app_set_account', '账号')}</h3>
            <p className="note" id="account-who"></p>
            {/* BEL-151 设备桥（Mac P0）。按钮字与说明都逐字取 agent/copy.js 的锁
                （ACTIONS.pair_device），不在这里造第二句；点击走 needsConfirm 的确认卡。
                只在 Mac 揭开：device-bridge 的 platform 就是 mac，iPhone 上没有可配对的
                另一半，给一个按钮就是给一个假的承诺。状态行由 paintPairStatus 涂写。 */}
            <button id="pair-device-btn" type="button" className="secondary"
              hidden={!listenModel.isMacHost()}>{PAIR_LABEL}</button>
            <p className="note" id="pair-device-hint" hidden={!listenModel.isMacHost()}>{PAIR_HINT}</p>
            <p className="note" id="pair-device-status" role="status" aria-live="polite"></p>
            <button id="settings-signout" type="button" className="secondary">{t('app_set_signout', '退出登录')}</button>
            {/* Apple requires in-app account deletion wherever accounts exist
                 (learning-design §10 Gate B). Not a nice-to-have: without it the app cannot
                 ship. Destructive, so it confirms and says exactly what goes. */}
            <button id="delete-account" type="button" className="danger">{t('app_set_delete', '删除账号与云端数据')}</button>
            <p className="note" id="delete-note">{t('app_set_delete_note', '删除后，服务器上的语料与复习记录会被永久移除，账号也会注销。这台设备上已经下载的内容不受影响 —— 想一并清掉，删除 App 即可。')}</p>
          </div>
        </div>

        <div className="sec-sub" id="sec-corpus" hidden={!wide && page !== 'sec-corpus'}>
          <CorpusDataSection
            host="app"
            t={t}
            signedIn={signedIn}
            refreshTick={corpusTick}
            showCloudQuota
            showAudioCache
            ttsCacheLine={ttsCacheLine}
            ttsClearBusy={ttsClearBusy}
            onClearTts={clearAudioCache}
            getSettingsSnapshot={async () => {
              const snap = await settingsModel.get(settingsModel.KEYS);
              const resolved = (typeof AppTargetLang !== 'undefined' && AppTargetLang.resolve)
                ? AppTargetLang.resolve(snap, (typeof navigator !== 'undefined' && navigator.language) || '')
                : (snap.targetLang || 'zh-CN');
              return Object.assign({}, snap, { targetLang: resolved });
            }}
            onNotify={(msg, opts) => {
              showToast(msg, opts && opts.duration);
            }}
            onDataChanged={() => paintNow()}
            onAfterWipe={async () => {
              const h = settingsModel.hooks();
              if (h.onSignOut) await h.onSignOut({ skipConfirm: true, deleted: true });
              await paintNow();
            }}
          />
        </div>

        <div className="sec-sub" id="sec-telemetry" hidden={!wide && page !== 'sec-telemetry'}>
          <div className="sgroup" id="telemetry-block" hidden>
            <h3 id="telemetry-title" hidden={!wide}>{t('telemetry_section', '匿名用量数据')}</h3>
            <label className="row-toggle"><span id="telemetry-label">{t('telemetry_toggle', '分享匿名用量数据')}</span><input type="checkbox" id="telemetry-on" /></label>
            <p className="note" id="telemetry-note">{t('telemetry_hint', '只发送用了哪些功能、在哪个平台、翻译成功还是失败 —— 不含你读的网页、文字、地址、密钥或账号标识；登录时另记一张账号↔安装 id 的第一方台账（仅支持与滥用排查）。关掉会删除这台设备发过的事件行，已写入的第一方行按 90 天保留期删除。')}</p>
            <button id="telemetry-what" type="button" className="secondary">{t('telemetry_what', '会发送什么')}</button>
          </div>
        </div>

        <div className="sec-sub" id="sec-diag" hidden={!wide && page !== 'sec-diag'}>
          {/* BEL-356（r3 签署）：三张 Organic 分组卡 —— 匿名诊断上报（默认开，可关）/ 本机诊断日志 / 诊断录音（默认关）。 */}
          <div className="settings-card-group">
            <h3 className="settings-group-title" id="diag-upload-title">{t('diag_upload_group', '匿名诊断上报')}</h3>
            <div className="sgroup settings-card" id="g-diag-upload">
              <label className="settings-field-row settings-switch-row">
                <span id="diag-upload-label">{t('diag_upload_toggle', '自动发送匿名诊断事件')}</span>
                <input id="diag-upload-on" type="checkbox" className="settings-switch" defaultChecked />
              </label>
            </div>
            <p className="note settings-card-hint" id="diag-upload-note">{t('diag_upload_hint', '默认开启。仅发送随机安装 ID、事件名与计数（模型下载、引擎加载、登录阶段等），不含你读过或翻译过的任何文字、URL、账号或密钥。关闭后即刻停止自动发送。')}</p>
          </div>

          <div className="settings-card-group">
            <h3 className="settings-group-title" id="diag-title">{t('diag_local_group', '本机诊断日志')}</h3>
            <div className="sgroup settings-card" id="g-diag">
              <div className="diag-btn-row">
                <button id="diag-copy" type="button" className="secondary">{t('diag_copy', '复制诊断日志')}</button>
                <button id="diag-clear" type="button" className="secondary">{t('diag_clear', '清空')}</button>
              </div>
              <span id="diag-copied" className="ok diag-copied" hidden>{t('diag_copied', '已复制')}</span>
            </div>
            <p className="note settings-card-hint" id="diag-note">{t('diag_hint', '本机保留最近约 200 条排障记录，不含任何正文或密钥。点「复制」可将记录粘贴给开发者排查；清空只删除本机缓存。')}</p>
          </div>

          <div className="settings-card-group">
            <h3 className="settings-group-title" id="diag-audio-title">{t('diag_audio_group', '诊断录音（可选）')}</h3>
            <div className="sgroup settings-card" id="g-diag-audio">
              <label className="settings-field-row settings-switch-row">
                <span id="diag-audio-label">{t('diag_audio_toggle', '上传诊断录音（排查转写质量）')}</span>
                <input id="diag-audio-on" type="checkbox" className="settings-switch" />
              </label>
            </div>
            <p className="note settings-card-hint" id="diag-audio-note">{t('diag_audio_hint', '开启后，听译会话的麦克风声音、朗读声音和对应文字会打包上传到我们的服务器（仅用于排查转写问题，72 小时后自动删除）。默认关闭；关闭即刻停止采集。')}</p>
          </div>
        </div>
      </div>

      {/* ── 关于：方案 A 宽屏直接平铺版本与反馈（与扩展一致），窄屏仍按子页独立进入 ── */}
      <div className="sec settings-pane" id="sec-about"
        hidden={wide ? railForPage(page) !== 'sec-about' : !ABOUT_SUBS.has(page)}>
        <div className="sec-head"><div className="sec-title"><h3>{t('options_about_section', '关于')}</h3></div></div>

        <div className="sec-sub" id="sec-version" hidden={!wide && page !== 'sec-version'}>
          <div className="sgroup" id="g-version">
            <h3 id="version-title" hidden={!wide}>{t('settings_row_version', '版本')}</h3>
            <p className="settings-version-value" id="settings-version">{appVer ? ('v' + appVer) : ''}</p>
            <p className="note" id="about-desc">{t('options_about_desc', '双语对照翻译 + 学习闭环：真正读过的句子变成复习卡。')}</p>
            <div className="mac-update-box" id="mac-update-box" hidden={!directMacDist}>
              <div className="mac-update-row">
                <button
                  id="mac-update-check"
                  type="button"
                  className="secondary"
                  disabled={macUpdate.status === 'checking'}
                  onClick={handleMacUpdateCheck}
                >
                  {macUpdate.status === 'checking'
                    ? t('mac_update_checking', '正在检查更新…')
                    : t('mac_update_check', '检查更新')}
                </button>
              </div>
              <p
                id="mac-update-status"
                className={macUpdate.status === 'error' ? 'note mac-update-status err' : 'note mac-update-status'}
                role="status"
                aria-live="polite"
                hidden={!macUpdateStatusText || macUpdate.status === 'checking'}
              >
                {macUpdateStatusText}
              </p>
              <div className="mac-update-actions" id="mac-update-actions" hidden={macUpdate.status !== 'update_available'}>
                <button id="mac-update-download" type="button" className="secondary" onClick={handleMacUpdateDownload}>
                  {t('mac_update_download', '下载更新')}
                </button>
                <button id="mac-update-notes" type="button" className="link" onClick={handleMacUpdateNotes}>
                  {t('mac_update_notes', '更新说明')}
                </button>
              </div>
              <label className="settings-field-row settings-switch-row mac-update-auto-row">
                <span id="mac-update-auto-label">{t('mac_update_auto', '启动时自动检查更新')}</span>
                <input
                  id="mac-update-auto"
                  type="checkbox"
                  className="settings-switch"
                  checked={macUpdateAuto}
                  onChange={handleMacUpdateAutoChange}
                />
              </label>
              <p className="note" id="mac-update-privacy">
                {t('mac_update_privacy', '仅向 belliedmonkey.cc 读取最新版本号，不发送账号、安装 ID 或任何使用内容。')}
              </p>
            </div>
          </div>
        </div>

        <div className="sec-sub" id="sec-feedback" hidden={!wide && page !== 'sec-feedback'}>
          <div className="sgroup" id="g-feedback">
            {/* 反馈 / 讨论 / 评分：宿主 App 里 window.open 是哑的，按钮经原生桥在系统里打开。 */}
            <h3 id="feedback-title" hidden={!wide}>{t('feedback_section', '反馈')}</h3>
            <div className="corpus-actions">
              <button id="feedback-mail" type="button" className="secondary">{t('feedback_row', '发送反馈')}</button>
              <button id="feedback-discuss" type="button" className="secondary">{t('feedback_discuss', 'GitHub 讨论区')}</button>
              <button id="feedback-rate" type="button" className="secondary">{t('feedback_rate', '去商店评分')}</button>
            </div>
            <p className="note" id="feedback-note">{t('feedback_hint', '会打开你的邮件 App。主题里带着版本号和平台，除此之外什么都不发送。')}</p>
          </div>
        </div>
      </div>
      </SettingsShell>
      {/* BEL-474（B+）：3 秒本机自声录样引导抽屉（窄屏贴底升起，≥720 居中弹窗；完成/取消立即释放麦克风）。 */}
      {enrollSheetOpen && (
        <div className="speaker-sheet-mask" id="speaker-enroll-mask" onClick={closeEnrollSheet}>
          <div className="speaker-sheet" id="speaker-enroll-sheet" ref={enrollSheetRef}
            role="dialog" aria-labelledby="speaker-enroll-title"
            onClick={(e) => e.stopPropagation()}>
            <div className="speaker-sheet-head">
              <h3 id="speaker-enroll-title">{t('speaker_enroll_title', '录制本机自声参考声纹')}</h3>
              <span className="speaker-pill terra" id="speaker-enroll-timer">
                {enrollStatus === 'recording'
                  ? t('speaker_enroll_progress', '{sec} / 3.0 秒').replace('{sec}', enrollSec.toFixed(1))
                  : t('speaker_enroll_need_sec', '需约 3 秒')}
              </span>
            </div>
            <p className="note">
              {t('speaker_enroll_privacy', '按平时与人对话的音量朗读下面这句即可；仅存本机沙盒，不进云备份，不上传，随时可一键覆零删除。')}
            </p>
            <div className="speaker-sample-quote" id="speaker-sample-quote">
              {t('speaker_enroll_sample', '「今天下午的会议我们三点准时开始，请大家先看一下文档。」')}
            </div>
            {enrollStatus === 'recording' && (
              <div className="speaker-wave-row" id="speaker-enroll-live" aria-live="polite">
                <div className="speaker-wave-bars" aria-hidden="true">
                  {[0.55, 0.85, 1.0, 0.65, 0.9, 0.7].map((w, idx) => {
                    const amp = Math.min(1, Math.max(0.22, (enrollRms || 0.02) * 18 * w));
                    return <span key={idx} style={{ transform: `scaleY(${amp.toFixed(2)})` }} />;
                  })}
                </div>
                <progress className="speaker-enroll-bar" max="100" value={enrollPct}></progress>
              </div>
            )}
            {enrollStatus === 'denied' && (
              <div className="speaker-status-box" role="alert">
                <p className="note err">{t('speaker_enroll_denied', '未获得麦克风权限，无法录制本机自声声纹。')}</p>
                <button type="button" className="link" onClick={() => {
                  try { if (typeof NativeAudio !== 'undefined' && NativeAudio && NativeAudio.micPermOpenSettings) NativeAudio.micPermOpenSettings(); } catch (_) {}
                }}>{t('mic_perm_open_settings', '去系统设置打开麦克风')}</button>
              </div>
            )}
            {enrollStatus === 'failed' && (
              <p className="note err" role="alert">{t('speaker_enroll_failed', '声纹提取未完成，请靠近麦克风清晰朗读约 3 秒后再试。')}</p>
            )}
            <div className="speaker-sheet-acts">
              {enrollStatus === 'recording' ? (
                <button type="button" id="speaker-enroll-cancel" className="secondary" onClick={closeEnrollSheet}>
                  {t('speaker_enroll_cancel_mic', '取消录制并释放麦克风')}
                </button>
              ) : (
                <>
                  <button type="button" id="speaker-enroll-start" onClick={startSpeakerEnroll}>
                    {t('speaker_enroll_start_btn', '开始 3 秒录音')}
                  </button>
                  <button type="button" id="speaker-enroll-later" className="secondary" onClick={closeEnrollSheet}>
                    {t('speaker_enroll_later_btn', '暂不录制')}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
      <IapSheet
        open={iapOpen}
        mode={iapMode}
        flavor={Registry.flavor()}
        busy={iapBusy}
        busyAction={iapBusyAction}
        prices={iapPrices}
        errorText={iapError}
        statusText={iapStatus}
        isSubscribed={quotaPool.isPro}
        t={t}
        onClose={() => { if (!iapBusy) dismissIapSheet('close', true); }}
        onContinueOffline={() => { if (!iapBusy) dismissIapSheet('continue_offline', true); }}
        onSelectPlan={(productId) => {
          const s = iapSessionRef.current;
          if (!s || s.mode === 'cap_reached') return;
          const nextKind = TelemetrySession.skuKindOf(productId);
          if (nextKind && nextKind !== s.selectedSkuKind) {
            s.selectedSkuKind = nextKind;
            s.toggledPlan = true;
          }
        }}
        onPurchase={handleIapPurchase}
        onRestore={handleIapRestore}
        onManageSubscriptions={() => {
          if (iapBusy) return;
          dismissIapSheet('manage_sub', false);
          handleIapManage();
        }}
        onOpenExternal={(url) => {
          const h = settingsModel.hooks();
          if (h.openExternal) h.openExternal(url);
        }}
      />
      <SettingsToast message={toastMsg} />
    </section>
  );
}
