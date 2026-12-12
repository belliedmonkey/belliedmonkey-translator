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
import settingsModel from './settings-model.js';
import listenModel from './listen-model.js';
import * as PackPending from './pack-pending.js';
import { deviceBridgeHost, DISCONNECT, PAIR_HINT, PAIR_LABEL } from './device-bridge-host.js';
import LearnDialog from '../shared/dialog.jsx';
import DepLineView from '../shared/dep-line-view.jsx';

// PR7b：共享模块从「HTML script 标签挂 window + typeof 守卫」改成 ESM import
// （§9.4：两宿主 import 同一份源、同一次编译）。四个渲染宿主在本页仍是命令式孤岛
// （见头注释）——变了的只有全局查找这一层：render 经各 view 文件的 named export 进来
// （它们保留旧 render 的 `box.hidden` 写入与返回句柄语义，孤岛读回判据不变），
// 纯逻辑经各自的源文件进来。
import EngineFields from '../shared/engine-fields.js';
import QuickSetup from '../shared/quick-setup.js';
import { render as renderQuickSetup } from '../shared/quick-setup-view.jsx';
import * as LearnGrant from '../shared/grant.js';
import * as Quota from '../shared/quota.js';
import { render as renderGrant } from '../shared/grant-view.jsx';
import * as SourcesView from '../shared/sources-view-view.jsx';

const $ = (id) => document.getElementById(id);

// BEL-231（2026-11-09，r2 APPROVED）：≥720 桌面设置侧栏五顶 = 主屏五组。
// 顺序就是 System Settings 的顺序，也是认关图里的顺序；`sec` 是每一组自己的 id。
// 引擎与密钥不再是侧栏一级入口：它从功能组的 engine_keys_row 进入（深链 sec-engines
// 也落那一页），所以不在下表里。
const SETTINGS_PANES = [
  { sec: 'sec-language', icon: 'lang' },
  { sec: 'sec-langpacks', icon: 'sliders' },
  { sec: 'sec-features', icon: 'key' },
  { sec: 'sec-account', icon: 'user' },
  { sec: 'sec-about', icon: 'info' },
];

// 标签的 fallback 中文必须**直接**写在 t() 的第二个参数位（零硬编码文案门禁）。
function paneLabel(sec, t) {
  if (sec === 'sec-language') return t('settings_group_language', '语言');
  if (sec === 'sec-langpacks') return t('settings_group_speech', '朗读与复习');
  if (sec === 'sec-features') return t('opt_sec_features', '功能');
  if (sec === 'sec-account') return t('opt_sec_account', '账号与数据');
  return t('options_about_section', '关于');
}

// 一行一入口（BEL-231）。值靠右、17 号；分组标题 13 号在卡片外。命中区 44。
function SettingsRow({ id, label, value, onClick, chevron = true }) {
  return (
    <button id={id} type="button" className="settings-row" onClick={onClick}>
      <span className="settings-row-label">{label}</span>
      {value != null && value !== '' ? <span className="settings-row-value">{value}</span> : null}
      {chevron ? <span className="settings-row-chevron" aria-hidden="true">›</span> : null}
    </button>
  );
}

function SettingsGroup({ title, children, id }) {
  return (
    <section className="settings-group" id={id}>
      {title ? <h3 className="settings-group-title">{title}</h3> : null}
      <div className="settings-group-card">{children}</div>
    </section>
  );
}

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
  'sec-feedback': 'sec-account',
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
    case 'sec-engines': return t('opt_sec_engines', '引擎与密钥');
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

const NAV_ICON_PATH = {
  key: 'M21 2l-2 2m-7.6 7.6a5.5 5.5 0 1 1-7.8 7.8 5.5 5.5 0 0 1 7.8-7.8ZM15.5 7.5 19 4m-6.5 6.5 3 3',
  sliders: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
  lang: 'M5 8l6 6M4 14l6-6 2-3M2 5h12M7 2h1m14 20-5-10-5 10M14 18h6',
  user: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z',
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM12 16v-4M12 8h.01',
};

function NavIcon({ kind }) {
  return (
    <svg className="settings-nav-ico" width="16" height="16" viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"
      strokeLinejoin="round" aria-hidden="true">
      <path d={NAV_ICON_PATH[kind] || NAV_ICON_PATH.info} />
    </svg>
  );
}

export default function SettingsView() {
  const t = PageText.useT();

  // React state 只管派生 hidden / 文案；其余命令式状态进 ref（E1 的闭包读它们）。
  const [, setGen] = useState(0);
  const [busGen, setBusGen] = useState(0);
  const [detail, setDetailState] = useState(false);
  const [quickAvail, setQuickAvail] = useState(true);
  const [grantVisible, setGrantVisible] = useState(false);
  // BEL-233 r3：**chat 槽**是否正在用免费额度。判据从 LearnGrant.active（任一路）
  // 收窄到 activeIn(cur,'chat') —— 三张卡互斥的是「翻译这一路走哪条通道」，朗读 /
  // 转写还留着额度时不等于翻译也在用额度。
  const [grantActive, setGrantActive] = useState(false);
  // 额度卡上的「用自己的 key」是一次**界面意图**：此刻存储里 chat 槽还在用额度，
  // 但用户明确要填自己的 key，所以先出一键卡；填完 key 后存储自己会落到 key 态。
  // 只由这一次点击置位，切回免费额度 / 重新打开设置页时清掉。
  const [keyMode, setKeyMode] = useState(false);
  const [followLabel, setFollowLabel] = useState('');
  // BEL-198：宽窗 = ≥720（与 #app-listen / 首页同一断点）。形态由窗口宽度决定；
  // 窄窗仍是长滚 + ← 返回，宽窗才是 220 侧栏 + 单 pane。
  const [wide, setWide] = useState(() => {
    try { return window.matchMedia('(min-width: 720px)').matches; } catch (_) { return false; }
  });
  // BEL-231：page = 'home'（主屏）或某个 .sec 子页 id。宽窗从第一组进入；窄窗从主屏。
  const [page, setPage] = useState(() => {
    try { return window.matchMedia('(min-width: 720px)').matches ? 'sec-language' : 'home'; } catch (_) { return 'home'; }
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
  // 系统翻译 / Safari 扩展恢复卡是条件节（原生或 shell 决定揭不揭）。它们仍是功能组
  // 的入口，所以行也只在那一节真的可用时出现 —— 不给一个点进去是空的入口。
  const [auxRows, setAuxRows] = useState({ systrans: false, extbanner: false });
  // 额度卡改用 App 自己的 React 画法（r2 的大数字 + 进度条 + 三条链接）；
  // 约束仍是那一个命令式孤岛：renderGrant 负责算卡与写 #grant-box，这里只读它的返回值。
  const [grantState, setGrantState] = useState(null);

  const uiLangNow = useRef('auto');
  const pageRef = useRef(page);
  const wideRef = useRef(wide);
  useEffect(() => { pageRef.current = page; }, [page]);
  useEffect(() => { wideRef.current = wide; }, [wide]);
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
    const follow = AppTargetLang.resolve({ uiLang: uiLangNow.current }, navigator.language);
    const opt = [...$('target-lang').options].find((o) => o.value === follow);
    setFollowLabel(t('target_lang_follow', '跟随界面语言（{lang}）').replace('{lang}', opt ? opt.textContent : follow));
  }

  // 引擎三下拉 + 语言三下拉 + 跟随文案。旧 paintStatic 的动态部分（静态标签已进 JSX）。
  // 界面语言一换要整批重跑：哨兵项与语言名都是 t() 出来的。
  function populateStatic() {
    // 用注册表填下拉：EngineFields.populate 一处实现。它比手抄多做两件事 ——
    // 存着的 id 注册表不认识时**落到一个能用的选项**（换 flavor / 降级安装 / 厂商下架
    // 都会让一个合法保存过的 id 消失，留一个空 select 更糟），以及哨兵项的语义。
    // 哨兵 '' = 未配置（不朗读）。与转写同一套语义 —— 语音不再默认走系统自带。
    EngineFields.populate($('tts-engine'), Registry.ttsEngines() || [], {
      deviceOk: typeof NativeSpeech !== 'undefined' && NativeSpeech.available(),
      t, sentinel: { value: '', text: t('tts_engine_none', '未配置（不朗读）') },
    });
    // The picker lists chat-capable engines ONLY, and asks LearnNotes which those
    // are — the gate and the picker share one definition, so they cannot drift.
    // ⚠️ 哨兵的**语义在两个宿主上不同，这是有意的**：扩展那边 '' = 「跟随翻译引擎」
    // （它有一个翻译引擎可跟随）；App 里没有网页翻译，没有可跟随的对象，所以 '' =
    // 「不使用」。所以这里显式传 sentinel，而不是用 SLOTS.notes 的默认哨兵。
    EngineFields.populate($('notes-provider'), LearnNotes.chatEngines(), {
      t, sentinel: { value: '', text: t('app_set_notes_none', '不使用') },
    });
    // 2026-09-17 起转写注册表里没有本机条目（实时转写固定为设备内置，不是可选引擎），
    // 不再注入 deviceOk —— 这一档只列云端 / 自建，只管说题。
    EngineFields.populate($('stt-engine'), Registry.sttEngines() || [], {
      t, sentinel: { value: '', text: t('stt_engine_none', '未配置（不出「说」题）') },
    });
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
    if (!el) return;
    try {
      const e = settingsModel.engineById($('tts-engine').value);
      if (!e) { el.textContent = ''; $('btn-drive-clear-audio').hidden = true; return; }
      if (!e.returnsAudio) {
        el.textContent = t('tts_cache_na', '设备内置语音不产生缓存');
        $('btn-drive-clear-audio').hidden = true;
        return;
      }
      $('btn-drive-clear-audio').hidden = false;
      const st = await LearnStore.audioStats();
      el.textContent = st.count
        ? t('tts_cache', '语音缓存 {n} 条 · 约 {mb} MB（上限 {cap} MB）')
            .replace('{n}', String(st.count))
            .replace('{mb}', String(Math.max(1, Math.round(st.bytes / 1048576))))
            .replace('{cap}', String(Math.round(LearnStore.MAX_AUDIO_BYTES / 1048576)))
        : t('tts_cache_empty', '语音缓存为空');
    } catch (_) { el.textContent = ''; }
  }

  // 显隐与示例地址一律走 EngineFields —— **不在这里复述规则**。
  //
  // 这三个 paint* 曾经是手抄的（engine-fields.js 的文件头点名了它们），代价是四处
  // 静默漂移。2026-09-04 用户报「App 设置页与扩展不一致」就是这么来的。规则只能有一份。
  // `slot` 是 EngineFields.SLOTS 的槽名 —— **输入框的 id 从那张表取，不在这里抄**。
  // `prefix` 只用于 App 自己的行容器（`<prefix>-key-field` 等），那是 App 的 markup，
  // SLOTS 不管它们。
  //
  // ⚠️ 行 hidden 里并着 `!detailRef.current`：旧 applyDetailMode 会把 .adv-only 全量
  // 盖写一遍、再让逐引擎的判断重新说话（见 setDetailFn 头注释）；React 接管档位后
  // 全量盖写没有了，档位布尔就地并进每一次逐引擎写，DOM 终态与旧一致。
  function applyFields(vis, slot, prefix) {
    const ids = EngineFields.SLOTS[slot].ids;
    const off = !detailRef.current && pageRef.current !== 'sec-langpacks';
    $(prefix + '-key-field').hidden = off || !vis.key;
    const baseField = $(prefix + '-base-field');
    const modelField = $(prefix + '-model-field');
    if (baseField) baseField.hidden = off || !vis.baseUrl;
    if (modelField) modelField.hidden = off || !vis.model;
    // N24 M-04：端点 / 引擎模型名收进「高级参数」折叠
    const adv = $(prefix + '-adv-params');
    if (adv) adv.hidden = off || !(vis.baseUrl || vis.model);
    $(ids.baseUrl).placeholder = vis.basePlaceholder;
    $(ids.model).placeholder = vis.modelPlaceholder;
  }

  function paintTtsFields(engineId) {
    applyFields(EngineFields.visibility(settingsModel.engineById(engineId)), 'tts', 'tts');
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
  async function paintTtsPack(engineId) {
    const row = $('tts-offline-row'); if (!row) return;
    const e = settingsModel.engineById(engineId);
    const dev = !!(e && e.type === 'device-speech');
    row.hidden = (!detailRef.current && pageRef.current !== 'sec-langpacks') || !dev;
    if (!dev) {
      paintTtsTestLabel(null);
      try {
        const st0 = await LearnTTS.deviceStatus(engineId || 'device');
        paintLangpacksTtsLine(st0);
      } catch (_) { paintLangpacksTtsLine(null); }
      return;
    }
    if (ttsPackBusy.current) return;   // 下载中由 downloadTtsPack 自己画进度
    const st = await LearnTTS.deviceStatus(engineId);   // 下拉刚换、还没保存时 LearnTTS 的 cfg 还是旧的 ⇒ 指定引擎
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
  let curLangs = { my: '', other: '' };

  // ── 识别语言包行（对话 · 实时字幕；§9.1.1 镜像 §9.6 的 downloading 态）──────
  // 语言包由**系统**下载（不是我们的文件服务器），换语言时系统也会自动下 —— 这一行只是
  // 让「在不在」在开始听之前就看得见，并给一个手动的「下载」。
  function listenLocales() {
    const L = ListenCore.toLocale;
    const a = L(curLangs.my), b = L(curLangs.other);
    return a === b ? [a] : [a, b];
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
      const msg = r.reason === 'locale' ? t('listen_need_locale', '本机识别器不支持这门语言 —— 换一种语言试试') : t('listen_need_os', '对话 · 实时字幕需要 iOS 26 / macOS 26');
      if (state) state.textContent = msg;
      if (lpState) lpState.textContent = msg;
      if (dl) dl.hidden = true; return;
    }
    // 本名 + 全部**占着名额**的语言（C2：原来只画当前这一对的 code，漏掉了已就绪的 ไทย）。
    let ready = [];
    try {
      const q = (typeof NativeSpeech.quota === 'function') ? NativeSpeech.quota() : null;
      for (const c of ((q && q.reserved) || [])) {
        const b = ListenCore.baseCode(c);
        if (b && ready.indexOf(b) < 0) ready.push(b);
      }
    } catch (_) {}
    if (!ready.length && r.assets === 'installed') ready = locales.map((x) => ListenCore.baseCode(x)).filter(Boolean);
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
  async function paintGovernance(say) {
    const cur = await settingsModel.get(['learnRules']);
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
        paintGovernance(say);
      },
    });
    setLearnLangs((rules && Array.isArray(rules.langs)) ? rules.langs.slice() : null);

    const [items, sources] = await Promise.all([LearnStore.allItems(), LearnStore.allSources()]);
    setSourceCount(sources.length);
    SourcesView.render(srcBox, {
      items, sources, rules, t,
      onDelete: async ({ host, itemIds, sourceIds }) => {
        if (!itemIds.length) { say(t('learn_delete_none', '这个来源已没有可删的卡')); return; }
        if (!(await LearnDialog.confirm(t('learn_delete_confirm', '删除 {host} 的 {n} 张卡？会同步到所有设备，不可恢复。')
          .replace('{host}', host).replace('{n}', String(itemIds.length)), { danger: true }))) return;
        try {
          // BEL-352：与扩展 options.jsx 一致 —— 删文档来源时连 DocStore 文档本体一起删，不吞错。
          for (const sid of (sourceIds || [])) {
            if (/^doc:/.test(sid) && typeof DocStore !== 'undefined') { try { await DocStore.remove(sid.slice(4)); } catch (_) {} }
          }
          const n = await LearnStore.deleteItems(itemIds, Date.now());
          await LearnStore.deleteSourcesIfOrphan(sourceIds);
          say(t('learn_delete_done', '已删除 {n} 张卡').replace('{n}', String(n)));
        } catch (_) {
          say(t('toast_learn_clear_failed', '清空失败'), true);
        }
        if (Registry.backend() && Registry.backend().enabled) {
          LearnSync.autoSync(Date.now(), { force: true }).catch(() => {});
        }
        paintGovernance(say);
      },
      onBlock: async (p) => {
        await settingsModel.writeRules((r) => ({
          block: (r.block || []).indexOf(p) >= 0 ? r.block : (r.block || []).concat([p]),
        }));
        paintGovernance(say);
      },
      onUnblock: async (p) => {
        await settingsModel.writeRules((r) => ({ block: (r.block || []).filter((x) => x !== p) }));
        paintGovernance(say);
      },
      onAddRule: async (p) => {
        await settingsModel.writeRules((r) => ({
          block: (r.block || []).indexOf(p) >= 0 ? r.block : (r.block || []).concat([p]),
        }));
        paintGovernance(say);
      },
      onInvalidRule: () => say(t('learn_block_invalid', '规则格式不对'), true),
    });
  }

  // §9.4 — 同一条规则，同一个组件。
  function paintSttFields(engineId) {
    const e = (Registry.sttEngines() || []).find((x) => x.id === engineId) || null;
    applyFields(EngineFields.visibility(e), 'stt', 'stt');
  }

  // 同一条规则，同一个组件。⚠️ 这一处此前是 `hidden = !p` —— **只要选了引擎就露出
  // Key 框，完全不看引擎要不要 Key**，而扩展那边看。不需要 Key 的引擎在 App 上多一个
  // 空 Key 框，是这次报障里最直观的那一处。
  function paintNotesFields(providerId) {
    const p = LearnNotes.chatEngines().find((e) => e.id === providerId) || null;
    applyFields(EngineFields.visibility(p), 'notes', 'notes');
  }

  // ── 「快速 | 详细」两档 ────────────────────────────────────────────────────
  //
  // 与扩展设置页同一套类名契约，不发明第二套。三条照抄的实现约束：
  //   · **只切 hidden，永不 remove()** —— 这一页按字面量读控件、零 null 保护。
  //   · 模式**单独存**一个 key，不进键表 —— 它是 UI 状态不是配置，混进去等于让
  //     整体式的读写去管一个跟配置无关的东西。
  //   · 这个 flavor 没有可一键的平台时不留空壳（quickAvail）——「只藏不给路
  //     是退化，不是简化」。
  // 让三档引擎的显隐重新说一次话。只读 DOM 当前选中的引擎，不碰存储。
  function repaintEngineFields() {
    try { paintTtsFields($('tts-engine').value); } catch (_) {}
    try { paintSttFields($('stt-engine').value); } catch (_) {}
    try { paintNotesFields($('notes-provider').value); } catch (_) {}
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
    // BEL-353：DepLineView 跨子页跳转必须先切到目标子页（若目标是「一键卡」同步置 keyMode=true）。
    flushSync(() => {
      pageRef.current = targetSec;
      setPage(targetSec);
      if (slot === 'chat') setKeyMode(true);
    });
    setDetailFn(slot !== 'chat');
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
    await settingsModel.applyQuickSetup(plan);
    await settingsModel.markEngineChosen(plan);
    await paintNow();
    try { await paintGrant(session); } catch (_) {}   // 同扩展设置页：一键卡写完后重画额度卡（F07）
    await settingsModel.trackEngineSet();
    // 回执**不在这里显示**。这一刻自检还没跑（onApply 在自检之前调用），此时说任何
    // 结论都是猜的 —— 2026-09-20 真机实测：标题「可以用了」与一个 ✗ 并排挂了几十秒。
    // 回执改由 onResults 触发（见 renderQuickSetup 的 onResults）。
  }

  // ── 免费额度（§8.10）─────────────────────────────────────────────────
  //
  // 与扩展设置页同一套：卡面来自 LearnGrant.cardFor，动作由这一页接。
  // App 里开外链必须走原生桥（WKWebView 的 window.open 是哑的），所以 openExternal
  // 由 shell-model 经 bind() 传进来 —— 这一页自己 postMessage 的话，宿主判断会散成两份。
  async function paintGrant(session) {
    const box = $('grant-box');
    if (!box) return;
    let cur = {};
    try { cur = await settingsModel.get(settingsModel.KEYS.concat(['grant', 'grantTail', 'grantBalance'])); } catch (_) {}
    // P1-1：进设置页先拉一次余额。force 忽略 10 分钟缓存；失败时 quota 保留上次值
    // 并打 stale，卡面的 spentText 会标注「未刷新」，不拿旧数字冒充当前。
    try {
      const q = await Quota.refresh({ settings: cur, force: true });
      if (q && q.balance) cur.grantBalance = q.balance;
    } catch (_) {}
    const status = LearnGrant.status(cur, { signedIn: !!session, unavailable: grantUnavailable.current });
    // 卡面仍由共享的 renderGrant 算（哪个状态说哪句话是纯逻辑层的事）；App 只把它的
    // 返回值重新画成 r2 的大数字卡。box 留在 DOM 里但不可见 —— renderGrant 的
    // `box.hidden` 回读语义不变，别的宿主不受影响。
    const card = renderGrant(box, {
      t,
      status,
      flavor: Registry.flavor(),       // 中国版：官方免费额度那张卡（G5）
      keyUrl: ((Registry.providers() || []).find((x) => x.keyUrl) || {}).keyUrl || '',
      balance: cur.grantBalance || null,
      busy: grantBusy.current,
      onAction: (id) => grantAction(id, session),
    });
    // #grant-box 只是共享渲染器的落点，App 自己画 r2 卡面；renderGrant 会把
    // box.hidden 写成 false，这里回读「有没有卡」后立刻藏回去，否则两张卡同屏。
    const hasGrant = !box.hidden;
    box.hidden = true;
    // grant-card 的 hidden 是 React 派生的（grantVisible）；renderGrant 刚在 box 上
    // 写完 box.hidden —— flushSync 让卡片同一帧跟上，不等下一次渲染。
    // 安全性：paintGrant 只从 paintNow / grantAction 的 async 链调用，从不在 React
    // 渲染生命周期里跑（渲染中不能 flushSync）。
    flushSync(() => {
      setGrantVisible(hasGrant);
      setGrantState({ status, card: card || null, balance: cur.grantBalance || null, signedIn: !!session });
      // 额度**在用** ⇒ 一键卡收起（2026-10-03 用户裁定：这两条路互斥）。BEL-233 r3
      // 把判据收窄到 chat 槽：翻译走额度才算「额度态」，朗读/转写留着额度不影响
      // 翻译这一路要不要出一键卡。
      try {
        setGrantActive(!!(typeof LearnGrant !== 'undefined' && LearnGrant.enabled && LearnGrant.enabled()
          && LearnGrant.activeIn && LearnGrant.activeIn(cur, 'chat')));
      } catch (_) { setGrantActive(false); }
    });
  }

  // 回前台时也刷一次：设置页可能停在前台很久，或者从其它 App 切回来。
  useEffect(() => {
    const onVis = () => {
      if (document.hidden) return;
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
    grantBusy.current = true; await paintGrant(session);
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
      await paintGrant(session);
      await paintNow();
    }
  }

  async function setupQuickCard(session, say, opts) {
    const forceQuick = !!(opts && opts.forceQuick);
    if (!$('quick-setup')) return;
    // **已经挂上的卡不重画。** paintNow 在每次写盘之后都会跑一遍（一键配好 → 写盘 → 重画
    // 详细档的三组字段），而 renderQuickSetup 是清空重建 —— 于是用户刚粘进去的 key、
    // 正在跑的「测试中…」三行，在按下按钮的那一瞬间一起消失，看起来像密码被吃掉了
    // （2026-09-06 用户报，1.7.14 起带入，1.7.16 已上架）。读设置本来就是现读的
    // （readSettings），卡不需要靠重建来保持新鲜。
    if ($('quick-setup').children.length) {
      let on = false;
      try { await detailWriteRef.current; } catch (_) {}   // 先等在途的档位写入，别拿旧值盖掉用户刚点的档
      try { on = await settingsModel.readStoredDetail(); } catch (_) {}
      // 只切档、不落盘（persist:false）：这里读出来的就是盘上的值，写回是多余的一笔。
      // forceQuick（byo 的 keyMode effect）例外：存储里的 optDetailMode=true 必须被忽略。
      await setDetailFn(forceQuick ? false : on, false);
      return;
    }
    // 回显：已经配过的 key 要在卡上看得见（QuickSetup.prefill：翻译那一路优先，退到朗读/转写）。
    // 2026-09-07 用户报「详细里有、快速里空」—— App 这里原来根本没传 prefill。
    let pre = null;
    try { pre = QuickSetup.prefill(await settingsModel.get(settingsModel.KEYS)); } catch (_) { pre = null; }
    // BEL-352：readSettings 必须走 PageSettings.read 返回 { ok, data }，不能返回裸 settingsModel.get()。
    const readQuick = () => (typeof PageSettings !== 'undefined' && PageSettings.read
      ? PageSettings.read(settingsModel.KEYS)
      : settingsModel.get(settingsModel.KEYS).then((data) => ({ ok: true, data: data || {} })));
    renderQuickSetup($('quick-setup'), {
      t,
      prefill: pre,
      readSettings: readQuick,
      replaceKeyTail: () => new Promise((res) => chrome.storage.local.get(['grantTail'], (v) => res((v && v.grantTail) || ''))),
      targetLang: '',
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
    let keyOwner = '';
    if (updateOwner) {
      // BEL-266 / BEL-352：只在 key 输入框显式变更时写 apiKeyOwner（与 key 同笔落盘）；
      // 仅切换下拉或改地址/模型时不动 apiKeyOwner，保留 BEL-257 跨厂商防串用守卫。
      const saved = await settingsModel.saveModelKey(cfgNow, 'apiKey', cfgNow.apiKey, cfgNow.provider);
      keyOwner = saved.apiKeyOwner || '';
    } else {
      await settingsModel.set(cfgNow);
      const curOwner = await settingsModel.get(['apiKeyOwner']);
      keyOwner = (curOwner && curOwner.apiKeyOwner) || '';
    }
    LearnNotes.configure({
      provider: cfgNow.provider, apiKey: cfgNow.apiKey,
      keyOwner,
      baseUrl: cfgNow.apiBaseUrl, model: cfgNow.apiModel,
    });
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
    let keyOwner = '';
    if (updateOwner) {
      // BEL-266 / BEL-352：仅在显式保存 STT key 时更新 sttKeyOwner；只切引擎/地址/模型不改 owner。
      const saved = await settingsModel.saveModelKey(c, 'sttApiKey', c.sttApiKey, c.sttEngine);
      keyOwner = saved.sttKeyOwner || '';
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
  }

  // 地址失焦即判（2026-09-21，#385）：与扩展的 EngineFields 同一份判据、同一份文案
  // （都问 EngineTest.shapeHint）。提示写进该槽的**自检结果行** —— 那正是用户看
  // 「这一项通没通」的地方。用 dataset 记一笔是谁写的，免得把上一次真正的自检结果擦掉。
  function wireShapeHint(inputId, noteId) {
    const inp = $(inputId), note = $(noteId);
    if (!inp || !note) return;
    const paint = () => {
      const hint = (typeof EngineTest !== 'undefined' && typeof EngineTest.shapeHint === 'function')
        ? EngineTest.shapeHint(inp.value, t) : '';
      if (hint) { note.textContent = '✗ ' + hint; note.dataset.shapeHint = '1'; }
      else if (note.dataset.shapeHint) { note.textContent = ''; delete note.dataset.shapeHint; }
    };
    inp.addEventListener('blur', paint);
    // 已经在说话时才跟着输入重判（同 engine-fields.js 的那条理由）。
    inp.addEventListener('input', () => { if (note.dataset.shapeHint) paint(); });
    paint();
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
  const runTest = (btnId, noteId, fn) => async () => {
    const btn = $(btnId), note = $(noteId);
    btn.disabled = true;
    note.textContent = t('engine_test_running', '测试中…');
    try {
      const r = await fn();
      note.textContent = EngineTest.format(r, null, t);
    } catch (e) {
      console.error('[engine-test]', (e && e.url) || '', e);
      note.textContent = EngineTest.format(null, e, t);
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
  const THAI_GROK_KEY_ACCOUNT = 'thaiGrokSttApiKey';
  const XAI_KEY_URL = 'https://console.x.ai/';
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
    if (isChinaFlavor()) { block.hidden = true; return; }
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
    const cur = await settingsModel.get(settingsModel.KEYS);
    // PageText is the in-memory language that the visible UI was just repainted
    // with. Storage can still be one event behind while the SettingsView React
    // tree has already switched; using PageText here avoids reverting the select
    // and the derived row labels to the previous locale.
    const visibleUiLang = PageText.getUiLang() || 'auto';
    $('ui-lang').value = visibleUiLang;
    uiLangNow.current = visibleUiLang;
    $('target-lang').value = cur.targetLang || '';
    updateFollowLabel();
    // 主屏行的值直接取下拉当前显示的文字（界面语言 / 译成都是 t() 或 endonym 出来的，
    // 不在这里再写一份中文表）。
    try {
      const uiChoice = (($('ui-lang').selectedOptions[0] || {}).textContent || '');
      const targetChoice = (($('target-lang').selectedOptions[0] || {}).textContent || '');
      const followCode = (typeof AppTargetLang !== 'undefined' && AppTargetLang.resolve)
        ? AppTargetLang.resolve({ uiLang: visibleUiLang }, navigator.language) : '';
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
    $('review-remind').value = /^\d{2}:\d{2}$/.test(String(cur.learnReviewRemind || ''))
      ? cur.learnReviewRemind : '21:00';
    $('tts-mode').value = cur.ttsMode || 'off';
    // 不认识的 id（换 flavor / 降级安装 / 厂商下架）落到**哨兵**，不是第一个引擎 ——
    // 落到第一个引擎等于替用户做了一个他没做过的选择。
    $('tts-engine').value = (settingsModel.engineById(cur.ttsEngine) || {}).id || '';
    $('tts-api-key').value = cur.ttsApiKey || '';
    $('tts-base-url').value = cur.ttsBaseUrl || '';
    $('tts-model').value = cur.ttsModel || '';
    paintTtsFields($('tts-engine').value);
    await paintVoices(cur.ttsVoice || '');
    $('tts-auto').checked = !!cur.ttsAutoPlay;
    $('tts-rate').value = cur.ttsRate != null ? cur.ttsRate : 1;
    $('tts-rate-out').textContent = Number($('tts-rate').value).toFixed(1) + '×';
    paintRatePct();
    $('notes-provider').value = cur.provider || '';
    $('notes-api-key').value = cur.apiKey || '';
    $('notes-base-url').value = cur.apiBaseUrl || '';
    $('notes-model').value = cur.apiModel || '';
    if ($('adv-translation-reasoning')) {
      $('adv-translation-reasoning').checked = cur.reqTranslationReasoning === 'on';
    }
    if ($('adv-max-tokens')) {
      const v = cur.reqMaxTokens;
      $('adv-max-tokens').value = (v === '' || v == null) ? '' : String(v);
    }
    if ($('adv-translation-prompt')) {
      $('adv-translation-prompt').value = cur.reqTranslationPrompt || '';
    }
    paintNotesFields(cur.provider || '');
    try {
      if (typeof RequestShape !== 'undefined' && RequestShape.prefetchOpenRouterCatalog) {
        RequestShape.prefetchOpenRouterCatalog();
      }
    } catch (_) {}
    // `!== false`：默认开，且不需要往存储里播种默认值（见 src/app/driving-model.js 同款读法）。
    $('drive-play-notes').checked = cur.drivePlayNotes !== false;
    $('listen-capture').checked = cur.listenCapture !== false;
    if ($('subtitle-capture')) $('subtitle-capture').checked = cur.subtitleCapture !== false;
    // 「我的语言」没选过就跟着界面语言走 —— 只在读取时回落，不往存储播种默认值，
    // 这样用户改界面语言时它会跟着变，直到他自己选过一次。
    // 语言下拉在每次进设置页时重填：本机识别器支持的语种清单是探过桥才有的
    curLangs = {
      my: settingsModel.myLangOf(cur),
      other: ListenCore.baseCode(cur.listenOtherLang) || 'en',
    };
    paintListenPack();
    setDepsSettings(Object.assign({}, cur));
    $('listen-autospeak').checked = cur.listenAutoSpeak !== false;
    $('listen-e1').checked = cur.zhAsrE1 !== false;
    await paintThaiGrok(cur);
    $('doc-capture').checked = cur.docCapture !== false;
    if ($('quick-enabled')) $('quick-enabled').checked = cur.quickEnabled !== false;
    $('doc-prefetch').checked = !!cur.docPrefetch;
    $('drive-preload-days').value = String(Number(cur.drivePreloadDays) > 0 ? Math.floor(Number(cur.drivePreloadDays)) : 0);
    resetPreload();
    refreshAudioCache();
    $('stt-engine').value = (Registry.sttEngines() || []).some((e) => e.id === cur.sttEngine)
      ? cur.sttEngine : '';
    $('stt-api-key').value = cur.sttApiKey || '';
    $('stt-base-url').value = cur.sttBaseUrl || '';
    $('stt-model').value = cur.sttModel || '';
    paintSttFields($('stt-engine').value);
    $('account-who').textContent = LearnAuth.displayName(session);
    paintPairStatus();

    const [stats, reviews] = await Promise.all([LearnStore.stats(), LearnStore.allReviews()]);
    $('settings-counts').textContent =
      stats.total + ' ' + t('app_unit_cards', '张卡') + ' · '
      + reviews.length + ' ' + t('app_unit_reviews', '条复习记录')
      + ' · ' + (stats.by.known || 0) + ' ' + t('app_unit_known', '已掌握');
    setCorpusTotal(stats.total);

    await paintGovernance(say);
    await paintGrant(session);          // 额度卡排在一键卡之前（界面上也在它上面）
    await setupQuickCard(session, say);
  }

  // ── 接线（旧 wire() 的全部 addEventListener，一次性）──────────────────────
  useEffect(() => {
    // 先把三张引擎下拉、语言下拉与「跟随」文案填上 —— paintNow 之前下拉必须已有
    // 选项，语言下拉的语种清单也要在探桥结果到来之前先按注册表铺一遍。
    populateStatic();

    const say = (...a) => { const h = settingsModel.hooks(); if (h.say) h.say(...a); };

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
    });
    // 空值 = 跟随界面语言：**删键**而不是存空串，存储里只有用户明说过的选择。
    $('target-lang').addEventListener('change', async () => {
      const v = $('target-lang').value;
      if (v) await settingsModel.set({ targetLang: v }); else await new Promise((r) => chrome.storage.local.remove(['targetLang'], r));
    });
    $('tts-mode').addEventListener('change', () => settingsModel.set({ ttsMode: $('tts-mode').value }));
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
        // （保留 BEL-257 跨厂商防串用守卫）。
        const cleared = clearEndpointOnEngineSwitch('tts-base-url');
        const ttsKey = $('tts-api-key').value.trim();
        const patch = { ttsEngine: id, ttsVoice: '' };
        if (cleared) patch.ttsBaseUrl = '';
        await settingsModel.set(patch);
        if (cleared) say(t('toast_endpoint_cleared', '换引擎了，接口地址已清空'));
        const curOwner = await settingsModel.get(['ttsKeyOwner']);
        const ttsKeyOwner = (curOwner && curOwner.ttsKeyOwner) || '';
        // 选了引擎而朗读模式还是「关」= 配好了却永远不出声的语音。一键配置早就是这条
        // 规则（quick-setup.js：ttsMode off → assist）；手动路径不做，配完 key ▶ 照样不出现。
        if (id && $('tts-mode').value === 'off') {
          $('tts-mode').value = 'assist';
          await settingsModel.set({ ttsMode: 'assist' });
        }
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
          // BEL-266 / BEL-352：只在手动编辑 TTS key 时写 ttsKeyOwner；改地址/模型不覆写 owner。
          const saved = await settingsModel.saveModelKey(c, 'ttsApiKey', c.ttsApiKey, $('tts-engine').value);
          keyOwner = saved.ttsKeyOwner || '';
        } else {
          await settingsModel.set(c);
          const curOwner = await settingsModel.get(['ttsKeyOwner']);
          keyOwner = (curOwner && curOwner.ttsKeyOwner) || '';
        }
        settingsModel.liveTtsConfigure({
          engineId: $('tts-engine').value,
          apiKey: c.ttsApiKey,
          keyOwner,
          baseUrl: c.ttsBaseUrl,
          model: c.ttsModel,
          voice: $('tts-voice').value,
        });
      });
    }
    wireShapeHint('tts-base-url', 'test-tts-note');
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
    });
    $('tts-auto').addEventListener('change', () => settingsModel.set({ ttsAutoPlay: $('tts-auto').checked }));
    $('review-remind').addEventListener('change', () => {
      const v = /^\d{2}:\d{2}$/.test($('review-remind').value) ? $('review-remind').value : '21:00';
      $('review-remind').value = v;
      settingsModel.set({ learnReviewRemind: v });
    });
    $('tts-rate').addEventListener('input', () => {
      $('tts-rate-out').textContent = Number($('tts-rate').value).toFixed(1) + '×';
      paintRatePct();
    });
    $('tts-rate').addEventListener('change', async () => {
      const r = Number($('tts-rate').value);
      await settingsModel.set({ ttsRate: r });
      LearnTTS.configure(Object.assign({}, LearnTTS.config, { rate: r }));
    });
    // Voices can land AFTER the settings page painted (loadVoices' timeout path);
    // re-populate so the picker never sits empty on a machine full of voices.
    // Only meaningful for the browser engine — registry voice lists are static.
    LearnTTS.onVoicesChanged(() => {
      const e = settingsModel.engineById($('tts-engine').value);
      if (e && e.type === 'browser') settingsModel.get(['ttsVoice']).then((c) => paintVoices(c.ttsVoice || ''));
    });

    $('notes-provider').addEventListener('change', async () => {
      const cleared = clearEndpointOnEngineSwitch('notes-base-url');
      paintNotesFields($('notes-provider').value);
      await saveNotesCfg({ updateOwner: false });
      if (cleared) say(t('toast_endpoint_cleared', '换引擎了，接口地址已清空'));
    });
    for (const id of ['notes-api-key', 'notes-base-url', 'notes-model']) {
      $(id).addEventListener('change', () => saveNotesCfg({ updateOwner: id === 'notes-api-key' }));
    }
    if ($('adv-translation-reasoning')) {
      $('adv-translation-reasoning').addEventListener('change', () => {
        settingsModel.set({
          reqTranslationReasoning: $('adv-translation-reasoning').checked ? 'on' : 'off',
        });
      });
    }
    if ($('adv-max-tokens')) {
      const clampMax = (raw) => {
        const cl = (typeof RequestShape !== 'undefined' && RequestShape.CLAMP && RequestShape.CLAMP.reqMaxTokens) || [16, 32000];
        const t = String(raw == null ? '' : raw).trim();
        if (!t) return '';
        const n = Number(t);
        if (!isFinite(n)) return '';
        return Math.max(cl[0], Math.min(cl[1], Math.round(n)));
      };
      const saveMax = () => {
        const v = clampMax($('adv-max-tokens').value);
        $('adv-max-tokens').value = v === '' ? '' : String(v);
        settingsModel.set({ reqMaxTokens: v });
      };
      $('adv-max-tokens').addEventListener('change', saveMax);
      $('adv-max-tokens').addEventListener('blur', saveMax);
    }
    if ($('adv-translation-prompt')) {
      const savePrompt = () => {
        const v = String($('adv-translation-prompt').value || '').trim();
        $('adv-translation-prompt').value = v;
        settingsModel.set({ reqTranslationPrompt: v });
      };
      $('adv-translation-prompt').addEventListener('change', savePrompt);
      $('adv-translation-prompt').addEventListener('blur', savePrompt);
    }
    wireShapeHint('notes-base-url', 'test-notes-note');

    $('listen-capture').addEventListener('change', () => { settingsModel.set({ listenCapture: $('listen-capture').checked }); });
    if ($('subtitle-capture')) $('subtitle-capture').addEventListener('change', () => { settingsModel.set({ subtitleCapture: $('subtitle-capture').checked }); });
    $('listen-autospeak').addEventListener('change', () => { settingsModel.set({ listenAutoSpeak: $('listen-autospeak').checked }); });
    if ($('listen-e1')) $('listen-e1').addEventListener('change', () => { settingsModel.set({ zhAsrE1: $('listen-e1').checked === true }); });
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
    if ($('thai-grok-key-url')) {
      $('thai-grok-key-url').addEventListener('click', () => {
        const hooks = settingsModel.hooks();
        if (hooks.openExternal) hooks.openExternal(XAI_KEY_URL);
      });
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

    $('btn-drive-clear-audio').addEventListener('click', async () => {
      const btn = $('btn-drive-clear-audio');
      btn.disabled = true;
      try { await LearnStore.clearAudio(); } catch (_) {}
      btn.disabled = false;
      resetPreload();
      await refreshAudioCache();
      say(t('toast_cache_cleared', '缓存已清除'));
    });
    $('stt-engine').addEventListener('change', async () => {
      const cleared = clearEndpointOnEngineSwitch('stt-base-url');
      paintSttFields($('stt-engine').value);
      await saveSttCfg({ updateOwner: false });
      if (cleared) say(t('toast_endpoint_cleared', '换引擎了，接口地址已清空'));
    });
    for (const id of ['stt-api-key', 'stt-base-url', 'stt-model']) {
      $(id).addEventListener('change', () => saveSttCfg({ updateOwner: id === 'stt-api-key' }));
    }
    wireShapeHint('stt-base-url', 'test-stt-note');

    // 走 EngineTest 而不是直接调底层（2026-09-21，#385）。此前这两支各自 `LearnNotes.test()`
    // / `LearnSpeech.test()`，绕开了两样东西：① 发请求前的地址形状检查 ② 那一层遥测包装。
    // 后果在线上量到了 —— `engine_test` 至今**没有一条 host='app' 的行**，而 App 是装机
    // 最多的面。注意 SEAMS 门禁在这件事上是绿的：它只验「这个文件里有发送点」，验不了
    // 「用户真走的那条路会不会经过它」（telemetry-design §3.4 那条教训的下一种形状）。
    //
    // 传进去的键名是**存储键**：App 的 notes 输入框写的是翻译引擎那组键
    // （provider/apiKey/apiBaseUrl/apiModel，见 saveNotesCfg），不带 notes 那组独立键 ⇒
    // LearnNotes.resolveConfig 解析出来与 saveNotesCfg 配的是同一份 cfg。
    $('btn-test-notes').addEventListener('click', runTest('btn-test-notes', 'test-notes-note', async () => {
      await saveNotesCfg({ updateOwner: false });
      return EngineTest.notes({
        provider: $('notes-provider').value,
        apiKey: $('notes-api-key').value.trim(),
        apiBaseUrl: $('notes-base-url').value.trim(),
        apiModel: $('notes-model').value.trim(),
      });
    }));
    $('btn-test-stt').addEventListener('click', runTest('btn-test-stt', 'test-stt-note', async () => {
      await saveSttCfg({ updateOwner: false });
      // 2026-09-17 之前这里对「设备内置转写」分流到 EngineTest.device；那条注册表条目已删
      // （实时转写固定为设备内置，不是可选引擎），这一档只剩说 HTTP 的端点。
      // `LearnSpeech` 没加载时 EngineTest.stt 自己抛 no_engine，不必在这里再判一次。
      return EngineTest.stt({
        engineId: $('stt-engine').value,
        apiKey: $('stt-api-key').value.trim(),
        baseUrl: $('stt-base-url').value.trim(),
        model: $('stt-model').value.trim(),
      });
    }));
    // 语音是「听得见才算通」，所以试听而不是探活——与扩展 options 的试听同义。
    $('btn-tts-test').addEventListener('click', async () => {
      const btn = $('btn-tts-test'), note = $('test-tts-note');
      btn.disabled = true;
      // 试听是**播放**不是探活，所以不走 EngineTest 的四条传输；但地址写错离线就能判，
      // 补这一句，语义不变（2026-09-21，#385 —— 与扩展 options 的试听同一处改动）。
      const hint = EngineTest.shapeHint($('tts-base-url').value, t);
      if (hint) { note.textContent = '✗ ' + hint; btn.disabled = false; return; }
      note.textContent = t('tts_testing', '正在合成…');
      try {
        const curOwner = await settingsModel.get(['ttsKeyOwner']);
        settingsModel.liveTtsConfigure({
          engineId: $('tts-engine').value,
          apiKey: $('tts-api-key').value.trim(),
          keyOwner: (curOwner && curOwner.ttsKeyOwner) || '',
          baseUrl: $('tts-base-url').value.trim(),
          model: $('tts-model').value.trim(),
          voice: $('tts-voice').value,
        });
        // 设备内置朗读首次要下载模型：进度画在结果行上（四处首播同一个入口，§9.1.1），完了重画离线模型行
        const r = await LearnTTS.speak(t('tts_test_sample', 'This is what your review cards will sound like.'), 'en', {
          onProgress: (m) => { note.textContent = t('tts_pack_downloading', '正在下载离线朗读 · {lang} · {pct}%').replace('{lang}', m.locale || '').replace('{pct}', String(Math.round((Number(m.fraction) || 0) * 100))); },
        });
        note.textContent = r.ok ? (r.fallback === 'lang' ? t('tts_test_ok_fallback', '播放中 · 离线朗读不含这门语言，用系统语音') : t('tts_test_ok', '播放中')) : ('✗ ' + LearnTTS.reason(r.reason, t));
        paintTtsPack($('tts-engine').value);
        if (r.ok) await Promise.race([(r.done || Promise.resolve()).catch(() => {}),
          new Promise((res) => setTimeout(res, 15000))]);
      } finally { btn.disabled = false; }
    });

    $('split-long').addEventListener('click', async () => {
      // §4.2 存量长段卡治愈。批量写 + 全量重画在途,按钮可见地禁用。
      // 结构性拆分之后,配了解析引擎的话再跑 §4.2c LLM 裁决(走用户自己的
      // key,输出受机械验证,失败只会保整)。
      const btn = $('split-long');
      btn.disabled = true;
      try {
        const r = await LearnStore.splitLongItems().catch(() => null);
        let llm = null;
        if (r && r.skipped && LearnNotes.capable()) {
          try { llm = await LearnAlign.healUnalignable(); } catch (_) { llm = null; }
        }
        await paintNow();
        const parents = r ? r.parents + (llm ? llm.split : 0) : 0;
        const children = r ? r.children + (llm ? llm.children : 0) : 0;
        const skipped = r ? Math.max(0, r.skipped - (llm ? llm.split : 0)) : 0;
        if (!r || (!parents && !skipped)) say(t('learn_split_none', '没有可拆分的长段卡'));
        else {
          let msg = t('learn_split_done', '已把 {p} 张长段卡拆成 {c} 张句子卡')
            .replace('{p}', String(parents)).replace('{c}', String(children));
          if (skipped) msg += t('learn_split_skipped', '（{k} 张译文对不齐，保持原样）')
            .replace('{k}', String(skipped));
          say(msg);
        }
      } finally { btn.disabled = false; }
    });

    $('clean-known').addEventListener('click', async () => {
      // §7.1's targeted cleanup: drop what the scheduler itself concluded you no
      // longer need. Never a starred card, never one being actively learned.
      // interaction-spec 全局原则: bulk delete + full repaint are in flight.
      const btn = $('clean-known');
      btn.disabled = true;
      try {
        const n = await LearnStore.clearKnown().catch(() => 0);
        await paintNow();
        say(n
          ? t('app_set_cleaned', '已清理 {n} 张').replace('{n}', String(n))
          : t('app_set_clean_none', '没有可清理的卡'));
      } finally { btn.disabled = false; }
    });

    $('clear-learn').addEventListener('click', async () => {
      // Destructive and irreversible, so it names what goes rather than asking a
      // generic 「确定吗」 that gets answered without reading. Same string the
      // extension's settings page uses — one sentence, one meaning, eleven locales
      // already written.
      if (!(await LearnDialog.confirm(t('learn_clear_confirm',
        '清空学习库？所有已采集的句子与复习进度都会被删除，且无法恢复。'), { danger: true }))) return;
      const btn = $('clear-learn');
      btn.disabled = true;
      try {
        await LearnStore.clearAll();
        // §7.5's emptying guard: without this the local backup restores the corpus
        // on the next entry — and restored material carries no `syncedAt`, so it
        // would upload itself back as well. The typeof guard is mandatory: the app
        // bundle deliberately ships without LearnBackup.
        if (typeof LearnBackup !== 'undefined') { try { await LearnBackup.clear(); } catch (_) {} }
        // 系统翻译的收件箱（§9.9）：不清的话，下一次打开 App 又从收件箱里长出几十张卡 ——
        // 用户看着清干净了，第二天卡又回来了，而界面上没有任何地方会说这件事。
        try { if (typeof AppVault !== 'undefined') AppVault.clearInbox(); } catch (_) {}
        await paintNow();   // read back: the counts must be 0 now
        say(t('toast_learn_cleared', '学习库已清空'));
      } catch (_) {
        say(t('toast_learn_clear_failed', '清空失败'), true);
      } finally { btn.disabled = false; }
    });

    // 反馈 / 评分。MTFeedback.open 在宿主 App 里走原生桥（window.open 在 WKWebView 里
    // 是哑的），且**同步**发生在点击里 —— 别在它前面 await。
    $('feedback-mail').addEventListener('click', () => { MTFeedback.open(MTFeedback.mailtoUrl('app')); });
    // 诊断日志（§0.6.1）：复制 = 导出全文进剪贴板（按钮点击是手势，WKWebView 允许写剪贴板）
    $('diag-copy').addEventListener('click', async () => {
      const txt = (typeof DiagLog !== 'undefined' && DiagLog.exportText) ? DiagLog.exportText() : '';
      let okFlag = false;
      try { await navigator.clipboard.writeText(txt); okFlag = true; } catch (_) {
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
      say(t('app_set_deleting', '正在删除…'));
      try {
        const r = await LearnAuth.deleteAccount();
        if (r && r.account === false) {
          say(t('sync_deleted_partial', '云端数据已删除，但账号没能删掉（{why}）。可以重试或联系我们。')
            .replace('{why}', String(r.reason || '')), true);
          return;
        }
        say(t('app_set_deleted', '账号已删除。'));
        // BEL-354：删号成功后直接执行登出与令牌/同步游标清理，不再弹出第二次退出确认框。
        await settingsModel.hooks().onSignOut({ skipConfirm: true, deleted: true });
      } catch (e) {
        say(String((e && e.message) || e), true);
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

  useEffect(() => {
    let mq = null;
    try { mq = window.matchMedia('(min-width: 720px)'); } catch (_) { return undefined; }
    const onChange = (e) => {
      setWide(e.matches);
      // 宽 → 窄：主屏是窄窗的家；组页（语言/功能/账号/关于）在窄窗就是主屏本身，
      // 留在组页只会让「← 返回」多一层。详情页（朗读与复习 / 各子页）保留。
      if (!e.matches) {
        setPage((p) => (p === 'sec-language' || p === 'sec-features' || p === 'sec-account' || p === 'sec-about'
          ? 'home' : p === 'home' ? 'home' : p));
      } else {
        setPage((p) => (p === 'home' ? 'sec-language' : p));
      }
    };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
    return () => {
      if (mq.removeEventListener) mq.removeEventListener('change', onChange);
      else if (mq.removeListener) mq.removeListener(onChange);
    };
  }, []);

  // shell 的 openSettings(anchorId) 会在落点元素上加 .anchor-flash（在 paint 之后）。
  // 落点可能在未点开的子页（例如 tts-engine / set-pack-manage / sec-account）：
  // 窄窗与宽窗都先切到它所属的那一页，再滚一次。
  useEffect(() => {
    const box = $('app-settings');
    if (!box || typeof MutationObserver === 'undefined') return undefined;
    const mo = new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.attributeName !== 'class') continue;
        const el = m.target;
        if (!el || el.nodeType !== 1 || !el.classList.contains('anchor-flash')) continue;
        const home = el.closest('#settings-home');
        const sec = el.closest('#app-settings .sec');
        if (!home && !sec) continue;
        if (home) {
          if (pageRef.current !== 'home') { pageRef.current = 'home'; setPage('home'); }
        } else if (pageRef.current !== sec.id) {
          pageRef.current = sec.id;
          setPage(sec.id);
          if (sec.id === 'sec-langpacks') { try { repaintEngineFields(); } catch (_) {} }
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

  // 系统翻译 / Safari 扩展恢复卡由原生或 shell 决定揭不揭（它们直接写 hidden）。
  // 功能组的两行跟着那一笔走：不可用时不给一个点进去是空卡的入口。
  useEffect(() => {
    const read = () => setAuxRows({
      systrans: !!($('g-systrans') && !$('g-systrans').hidden),
      extbanner: !!($('g-extbanner') && !$('g-extbanner').hidden),
    });
    read();
    if (typeof MutationObserver === 'undefined') return undefined;
    const mo = new MutationObserver(read);
    for (const id of ['g-systrans', 'g-extbanner']) {
      const el = $(id);
      if (el) mo.observe(el, { attributes: true, attributeFilter: ['hidden'] });
    }
    return () => mo.disconnect();
  }, []);

  // shell 打开设置页 → 整页重画（旧 paint() 的时序位）。旧 paint 是 async、shell 的
  // 「paint 之后再滚」要等它跑完；换通知制后时序由 notifySettingsShown 的返回值保住。
  // setGen 只是给重渲染一个由头（静态标签的 t 在下一次渲染里换新 locale）。
  // 窄窗每次打开都回主屏；宽窗保留上次的组（侧栏就是导航）。
  useEffect(() => settingsModel.onSettingsShown(() => {
    setPage((p) => (wideRef.current ? (p === 'home' ? 'sec-language' : p) : 'home'));
    // 每次重新打开设置页都从存储判据出发：上次点过「用自己的 key」但没填 key 的
    // 界面意图不该跨一次打开活着（存储里 chat 槽还在用额度）。
    setKeyMode(false);
    setGen((g) => g + 1);
    return paintNow();
  }), []);

  // shell 要切「快速 / 详细」档（旧 setDetail 的时序位）；opts.keyMode 时同步切到引擎页并挂起一键卡。
  useEffect(() => settingsModel.onDetailRequest((on, opts) => {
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
    pageRef.current = id;
    setPage(id);
    if (id === 'sec-langpacks') { try { repaintEngineFields(); } catch (_) {} }
  }
  function openEngine() {
    // 引擎子页是「分项」的落点；从功能组进来先切到分项（quickAvail=false 时也是它）。
    try { setDetailFn(true); } catch (_) {}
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
      // 旧「功能节顶部那条引擎与密钥 → 分项已配」的残件：现在是一行左对齐入口。
      let engineText = t('engine_keys_status_none', '未配置');
      try {
        const rep = QuickSetup.represents(s);
        if (rep) {
          const name = (rep.chat && (rep.chat.label || rep.chat.id)) || rep.host || '';
          engineText = t('engine_keys_status_quick', '{p} · 一键已配')
            .replace('{p}', typeof name === 'string' ? name : (name.global || name.china || rep.host));
        } else if (s.apiKey) {
          engineText = t('engine_keys_status_detail', '分项已配');
        }
      } catch (_) {}
      // 左对齐入口行（旧「引擎与密钥　分项已配」残件）。id 保持 engine_keys_row，
      // 点它打开引擎子页；sec-engines 深链也落同一页。
      if (wideRows) {
        rows.push(<SettingsRow key="engine" id="wide-engine-keys-row"
          label={t('engine_keys_row', '引擎与密钥')} value={engineText} onClick={openEngine} />);
      } else {
        rows.push(<SettingsRow key="engine" id="engine_keys_row"
          label={t('engine_keys_row', '引擎与密钥')} value={engineText} onClick={openEngine} />);
      }
      add('listen', t('listen_settings_title', '对话 · 实时听译'),
        onOff(s.listenCapture), 'sec-listen');
      add('subtitles', t('subtitle_title', '实时字幕'),
        onOff(s.subtitleCapture), 'sec-subtitles');
      add('quick', t('quick_title', '快速翻译'), onOff(s.quickEnabled), 'sec-quick');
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
      add('feedback', t('feedback_section', '反馈'), '', 'sec-feedback');
    } else {
      add('version', t('settings_row_version', '版本'), Registry.version() || '', 'sec-version');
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
  const quotaLimit = Number((quotaBal && quotaBal.limitUsd) || 0);
  const quotaSpent = Number((quotaBal && quotaBal.spentUsd) || 0);
  const quotaPct = quotaLimit > 0 && quotaLeft != null
    ? Math.max(0, Math.min(100, (quotaLeft / quotaLimit) * 100)) : 0;
  const quotaStale = !!(quotaBal && (quotaBal.stale === true || !LearnGrant.fresh(quotaBal)));

  async function refreshQuota() {
    if (grantBusy.current) return;
    grantBusy.current = true;
    try { await paintGrant(settingsModel.currentSession()); }
    finally { grantBusy.current = false; }
  }

  // BEL-233 r3 / BEL-355 r3：额度卡与一键配置卡共用同一个位置，二选一。withTabs=true 是主屏
  // 那颗，false 是「引擎与密钥」页顶那颗（不再画「明细 ›」）。
  // 数字按 P1-1 单一口径展示 spent / limit（r3 选项 1）：
  // 正常态仅显「剩余 · 每账号一次性额度」，stale 态显「上次已知余额 · 未刷新」+「刷新余额」，
  // 用尽态仅显诚实提示 +「用自己的 key」「加入社群」。
  function renderQuotaCard(withTabs) {
    const isExhausted = quotaLeft === 0;
    return (
      <section className="settings-quota-card" id="settings-quota">
        <div className="settings-quota-head">
          <span className="settings-quota-title">{quotaCard ? quotaCard.title : t('grant_title', '免费额度')}</span>
          {withTabs ? (
            <button type="button" className="settings-quota-link settings-quota-detail"
              onClick={openEngine}>
              {t('settings_quota_detail', '明细')} <span aria-hidden="true">›</span>
            </button>
          ) : null}
        </div>
        <section id="grant-card" hidden={!grantVisible}>
          {quotaCard ? (
            <>
              {quotaCard.progress && quotaLeft != null ? (
                <>
                  <div className="settings-quota-amount">
                    <span className="settings-quota-left">{'$' + Number(quotaSpent).toFixed(2)}</span>
                    <span className="settings-quota-total">
                      {t('settings_quota_used_of', '已用 / {limit}')
                        .replace('{limit}', '$' + Number(quotaLimit).toFixed(2))}
                    </span>
                  </div>
                  <div className="settings-quota-bar">
                    <div className="settings-quota-fill" style={{ width: quotaPct + '%' }}></div>
                  </div>
                  <div className="settings-quota-foot">
                    {quotaStale ? (
                      <>
                        <span className="settings-quota-stale">{t('grant_balance_stale', '上次已知余额 · 未刷新')}</span>
                        <button type="button" className="settings-quota-link settings-quota-refresh"
                          data-quota-link="refresh" disabled={grantBusy.current}
                          onClick={() => refreshQuota()}>
                          {t('grant_refresh_balance', '刷新余额')}
                        </button>
                      </>
                    ) : isExhausted ? (
                      <span>{t('grant_body_exhausted_short', '免费额度已用完。填入自己的 API Key 即可继续。')}</span>
                    ) : (
                      <span>{t('settings_quota_left_once', '剩余 {left} · 每账号一次性额度')
                        .replace('{left}', '$' + Number(quotaLeft).toFixed(2))}</span>
                    )}
                  </div>
                  {quotaCard.note ? <p className="settings-quota-note">{quotaCard.note}</p> : null}
                </>
              ) : (
                <>
                  <p className="settings-quota-body">{quotaCard.body}</p>
                  {quotaCard.note ? <p className="settings-quota-note">{quotaCard.note}</p> : null}
                </>
              )}
              {/* 主屏正常态保持简洁 4 行；用尽态与引擎页均提供「用自己的 key」「加入社群」出口（r3 签署）。 */}
              {!(withTabs && quotaCard.progress && !isExhausted) ? (
              <div className="settings-quota-links">
                {!quotaCard.progress && quotaCard.action ? (
                  <button type="button" className="settings-quota-link" data-quota-link={quotaCard.action.id}
                    onClick={() => grantAction(quotaCard.action.id, settingsModel.currentSession())}>
                    {quotaCard.action.text}
                  </button>
                ) : null}
                <button type="button" className="settings-quota-link" data-quota-link="byo"
                  onClick={async () => {
                    // 先置界面意图，让一键卡在 rAF 滚动之前就挂上；分项档确认取消时
                    // grantAction 返回 false，再把意图撤回（额度卡回来、一键卡不出现）。
                    setKeyMode(true);
                    const moved = await grantAction('byo', settingsModel.currentSession());
                    if (!moved) setKeyMode(false);
                  }}>
                  {t('grant_byo', '用自己的 key')}
                </button>
                <button type="button" className="settings-quota-link" data-quota-link="community"
                  onClick={() => grantAction('community', settingsModel.currentSession())}>
                  {t('settings_quota_community', '加入社群')}
                </button>
              </div>
              ) : null}
            </>
          ) : null}
        </section>
      </section>
    );
  }

  return (
    <section id="app-settings" hidden>
      {/* 共享 renderGrant 的落点。额度卡会随判据条件渲染（BEL-233 r3），这个
          hidden 容器必须常驻，否则 key 态下 paintGrant 找不到落点、状态再也回不来。 */}
      <div id="grant-box" hidden></div>
      {/* BEL-217：宽窗内容区左上角的全局「← 返回」。始终渲染（窄窗 CSS display:none，
          不在条件分支里 —— 条件渲染会让启动期没有节点可绑），放在 #settings-rail 之前。
          不进 .sec-head（每页都在 DOM，会出多个同 id），也不进 #settings-nav；
          点击由 shell-model.js 绑一次 closeSettings，本节点**不加** React onClick。 */}
      <button id="settings-page-back" type="button" className="link">{t('app_review_back', '← 返回')}</button>
      {/* BEL-212：#settings-rail 包 nav（上）+ #settings-back（脚）。无 hidden 属性。
          窄窗 CSS display:contents：nav 仍 none，back 回到页顶「← 返回」，title 仍在 back 后。
          宽窗 rail 占左栏，back 文案「完成」；title 仍 display:none。
          五顶仍只在 #settings-nav；#settings-back 不得进 nav（窄窗 nav display:none 会把返回一起藏掉）。 */}
      <div id="settings-rail">
        <nav id="settings-nav" aria-label={t('app_set_title', '设置')}>
          {SETTINGS_PANES.map((p) => (
            <button key={p.sec} type="button" className="settings-nav-item"
              data-sec={p.sec}
              aria-current={wide && railForPage(page) === p.sec ? 'page' : undefined}
              onClick={() => showPane(p.sec)}>
              <NavIcon kind={p.icon} />
              <span>{paneLabel(p.sec, t)}</span>
            </button>
          ))}
        </nav>
        <button id="settings-back" type="button" className="link"
          hidden={!wide && page !== 'home'}>{t('app_set_done', '完成')}</button>
      </div>
      <h2 id="settings-title" hidden={!wide && page !== 'home'}>{t('app_set_title', '设置')}</h2>

      {/* 窄窗子页顶栏：← 返回（回主屏）+ 大标题。宽窗由侧栏切组、内容区左上角
          #settings-page-back 负责关闭设置，所以这一条只在 <720 出现。 */}
      <div id="settings-subpage-head" hidden={wide || page === 'home'}>
        <button id="settings-subpage-back" type="button" className="link"
          onClick={() => goPage('home')}>{t('settings_back', '返回')}</button>
        <h1 id="settings-subpage-title">{subpageTitle(page, t)}</h1>
      </div>

      {/* ── 主屏：1 张额度卡 + 5 组（BEL-231 r2）────────────────────────── */}
      <div id="settings-home" hidden={page !== 'home'}>
        {/* BEL-233 r3：key 态下额度卡不渲染（不是 hidden）；点过「用自己的 key」的
            界面意图也先让位给一键卡，等填完 / 切回免费额度再按存储判据回来。 */}
        {grantActive && !keyMode && page === 'home' ? renderQuotaCard(true) : null}

        {renderGroup('language')}
        {renderGroup('speech')}
        {renderGroup('features')}
        {renderGroup('account')}
        {renderGroup('about')}
      </div>

      {/* ── 语言：组页（宽窗侧栏用） + 三个子页 ─────────────────────────── */}
      <div className="sec settings-pane" id="sec-language" hidden={page !== 'sec-language'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('settings_group_language', '语言')}</h3></div></div>
        {renderGroup('language', true)}
      </div>

      <div className="sec settings-pane" id="sec-ui-lang" hidden={page !== 'sec-ui-lang'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('ui_lang_label', '界面语言')}</h3></div></div>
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

      <div className="sec settings-pane" id="sec-target-lang" hidden={page !== 'sec-target-lang'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('target_lang_label', '译成')}</h3></div></div>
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

      <div className="sec settings-pane" id="sec-learn-lang" hidden={page !== 'sec-learn-lang'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('learn_langs_label', '学习语言')}</h3></div></div>
        <div className="sgroup" id="g-learn-langs">
          <div id="app-langs"></div>
          <p className="note" id="app-langs-note">{t('learn_langs_hint', '只收录选中语言的句子。Safari 无法精确识别语言时按文字系统判断；长按收藏不受限制。')}</p>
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
        </div>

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
            <label className="settings-field-row settings-remind-row">
              <span id="review-remind-label">{t('settings_row_remind', '复习提醒')}</span>
              <input id="review-remind" type="time" step="60" />
            </label>
          </div>
        </div>
        <p className="note" id="speech-hint">{t('settings_speech_hint', '语速只影响朗读，不影响字幕与译文。')}</p>

        <div className="sgroup" id="g-tts">
          <h3 id="tts-title">{t('tts_engine', '语音引擎')}</h3>
          <DepLineView id="dep-review" {...depProps} slots={['tts', 'notes']} />
          <label className="field">
            <span id="tts-engine-label">{t('app_set_notes_provider', '引擎')}</span>
            <select id="tts-engine"></select>
          </label>
          <label className="field" id="tts-key-field">
            <span id="tts-key-label">{t('tts_api_key', '语音 API Key')}</span>
            <input id="tts-api-key" type="password" autoComplete="off" autoCapitalize="none"
              autoCorrect="off" spellCheck="false" />
          </label>
          <details className="adv-params" id="tts-adv-params">
            <summary id="tts-adv-summary">{t('options_advanced', '高级参数')}</summary>
            <label className="field" id="tts-base-field">
              <span id="tts-base-label">{t('tts_base_url', '语音端点地址')}</span>
              <input id="tts-base-url" type="url" autoComplete="off" autoCapitalize="none"
                autoCorrect="off" spellCheck="false" />
            </label>
            <label className="field" id="tts-model-field">
              <span id="tts-model-label">{t('tts_model', '引擎模型名')}</span>
              <input id="tts-model" type="text" autoComplete="off" autoCapitalize="none"
                autoCorrect="off" spellCheck="false" />
            </label>
          </details>
          {/* 离线模型行（learning-design §9.1.1，2026-09-17）：只在选了「设备内置朗读」时出现。此前模型只在
               对话开始那一步下载，设置里选了、试听了都静默回落系统语音 —— 用户「没感受到下载」。
               五态：未下载 · 大小 · [下载] / 下载中 pct% / 已安装 / 下载失败 · [重试] / 试听回落具名（在试听结果行）。
               行 hidden 由 paintTtsPack 写（档位布尔并在里面），React 不碰。 */}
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
          <p className="note" id="tts-note">{t('app_set_tts_note', '语言未知的卡（例如在 Safari 里采集的 —— 那里没有语言检测）只用上面选定的朗读语音；不选则这类卡无法朗读。语音 API Key 与句子解析的密钥一样：只存这台设备、不随账号同步，本机明文保存。')}</p>
        </div>
        <div className="sgroup" id="g-stt">
          <h3 id="stt-title">{t('stt_engine', '转写引擎')}</h3>
          <label className="field">
            <span id="stt-engine-label">{t('app_set_notes_provider', '引擎')}</span>
            <select id="stt-engine"></select>
          </label>
          <label className="field" id="stt-key-field">
            <span id="stt-key-label">{t('stt_api_key', '转写 API Key')}</span>
            <input id="stt-api-key" type="password" autoComplete="off" autoCapitalize="none"
              autoCorrect="off" spellCheck="false" />
          </label>
          <details className="adv-params" id="stt-adv-params">
            <summary id="stt-adv-summary">{t('options_advanced', '高级参数')}</summary>
            <label className="field" id="stt-base-field">
              <span id="stt-base-label">{t('stt_base_url', '转写端点地址')}</span>
              <input id="stt-base-url" type="url" autoComplete="off" autoCapitalize="none"
                autoCorrect="off" spellCheck="false" />
            </label>
            <label className="field" id="stt-model-field">
              <span id="stt-model-label">{t('stt_model', '引擎模型名')}</span>
              <input id="stt-model" type="text" autoComplete="off" autoCapitalize="none"
                autoCorrect="off" spellCheck="false" />
            </label>
          </details>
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
        </div>
      </div>

      {/* ── 功能：组页（宽窗侧栏用） + 各功能子页 ───────────────────────── */}
      <div className="sec settings-pane" id="sec-features" hidden={page !== 'sec-features'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('opt_sec_features', '功能')}</h3></div></div>
        {renderGroup('features', true)}
      </div>

      <div className="sec settings-pane" id="sec-engines" hidden={page !== 'sec-engines'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('opt_sec_engines', '引擎与密钥')}</h3></div></div>
        {/* 引擎子页自己的 segmented：宽窗主屏收起（侧栏直达各组），档位开关必须在这里
            还有一份；额度卡上那一份是窄窗主屏的入口（id 不同，状态同一个 detail）。 */}
        <div className="mode-tabs" id="mode-tabs" role="tablist" hidden={!quickAvail}>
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
        {/* BEL-233 r3：额度卡与一键配置卡在这个位置二选一，按 chat 槽的存储判据
            条件渲染 —— 不是 hidden。key 态下额度卡整块不挂，额度态下一键卡整块不挂。
            分项档（detail=true）只收起一键卡；额度卡与下面的分项三组照旧都在，
            位置随卡片高度自然下移。 */}
        {grantActive && !keyMode && page === 'sec-engines' ? renderQuotaCard(false) : null}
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
        <p className="note adv-only" id="app-adv-hint" hidden={!detail}><button type="button" className="link" id="app-adv-hint-go">{t('opt_adv_hint', '一键配置在「一键」里 →')}</button></p>

        <div className="sgroup adv-only" id="g-notes" hidden={!detail}>
          <h3 id="notes-title">{t('app_set_notes_title', '翻译与句子解析')}</h3>
          <label className="field adv-only" hidden={!detail}>
            <span id="notes-provider-label">{t('app_set_notes_provider', '引擎')}</span>
            <select id="notes-provider"></select>
          </label>
          <label className="field adv-only" id="notes-key-field">
            <span id="notes-key-label">{t('app_set_notes_key', 'API Key')}</span>
            <input id="notes-api-key" type="password" autoComplete="off" autoCapitalize="none"
              autoCorrect="off" spellCheck="false" />
          </label>
          {/* BEL-198：宽窗把「自定义接口地址」从高级参数提到分项主行（认关稿：
              标签左/字段右，企业网关就在这里）。窄窗没有专门的双挂载 —— 同一份
              DOM 仍在字段流里，只是不再折进 <details>。id 不动。 */}
          <label className="field" id="notes-base-field">
            <span id="notes-base-label">{t('app_set_notes_base', '自定义接口地址')}</span>
            <input id="notes-base-url" type="url" autoComplete="off" autoCapitalize="none"
              autoCorrect="off" spellCheck="false" />
          </label>
          <details className="adv-params adv-only" id="notes-adv-params" hidden={!detail}>
            <summary id="notes-adv-summary">{t('options_advanced', '高级参数')}</summary>
            <label className="field" id="notes-model-field">
              <span id="notes-model-label">{t('app_set_notes_model', '引擎模型名')}</span>
              <input id="notes-model" type="text" autoComplete="off" autoCapitalize="none"
                autoCorrect="off" spellCheck="false" />
            </label>
            <label className="check" id="notes-reasoning-row">
              <input id="adv-translation-reasoning" type="checkbox" />
              <span id="adv-translation-reasoning-label">{t('label_adv_translation_reasoning', '翻译时使用推理')}</span>
            </label>
            <p className="note" id="adv-translation-reasoning-note">{t('options_adv_translation_reasoning_hint', '默认关闭。部分 OpenRouter 模型会把输出额度用在思考上，稍长段落可能翻不出正文。可关闭的模型会关掉推理；必须推理的模型会降到最低档。需要更强推理时再打开。')}</p>
            <label className="field" id="notes-max-tokens-field">
              <span id="adv-max-tokens-label">{t('label_adv_max_tokens', '翻译最大输出 Token')}</span>
              <input id="adv-max-tokens" type="number" list="adv-max-tokens-presets" step="100" min="16" max="32000" placeholder="2000" autoComplete="off" />
              <datalist id="adv-max-tokens-presets">
                <option value="2048" />
                <option value="4096" />
                <option value="8192" />
              </datalist>
            </label>
            <p className="note" id="adv-max-tokens-note">{t('options_adv_max_tokens_hint', '只作用于翻译路径，默认 2000。可填 16–32000，也可选用 2048 / 4096 / 8192。上限高于默认思考消耗，稍长段落抬高后仍能留下译文。听译校正额度 512 不受此项影响。')}</p>
            <label className="field" id="notes-translation-prompt-field">
              <span id="adv-translation-prompt-label">{t('label_adv_translation_prompt', '自定义翻译提示词')}</span>
              <textarea id="adv-translation-prompt" rows={4} autoComplete="off" autoCapitalize="none" spellCheck="false"
                placeholder={t('options_adv_translation_prompt_placeholder', '例如：人名「Ada」保持不译；语气偏书面，适合阅读。')} />
            </label>
            <p className="note" id="adv-translation-prompt-note">{t('options_adv_translation_prompt_hint', '默认空。会并入发给模型的翻译指令，用于人名、专名和阅读文风。不会开放任意 JSON 请求体。')}</p>
          </details>
          <label className="field adv-only" hidden={!detail}>
            <button id="btn-test-notes" type="button">{t('engine_test', '测试连接')}</button>
          </label>
          <p className="note" id="test-notes-note"></p>
          <p className="note" id="notes-note">{t('app_set_notes_note', '这个引擎负责 App 里的每一处翻译：系统翻译、快速翻译、文档翻译、对话与实时字幕的译文，以及句子解析（生词 / 短语 / 语法）。调用你自己的 API；密钥只存在这台设备上，不随账号同步；与浏览器扩展里配置的密钥互不相通，安全性也相同 —— 都是本机明文保存。')}</p>
        </div>
      </div>

      <div className="sec settings-pane" id="sec-listen" hidden={page !== 'sec-listen'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('listen_settings_title', '对话 · 实时听译')}</h3></div></div>
        <div className="sgroup" id="g-listen">
          <h3 id="listen-title">{t('listen_settings_title', '对话 · 实时听译')}</h3>
          <DepLineView id="dep-listen" {...depProps} slots={['live', 'chat', 'tts']} />
          <label className="check">
            <input id="listen-capture" type="checkbox" />
            <span id="listen-capture-label">{t('listen_capture_label', '对话进复习（来源「对话」）')}</span>
          </label>
          <p className="note" id="listen-capture-note">{t('listen_capture_note', '「对话 · 实时听译」把麦克风的声音实时发送到你自己配置的转写端点，只在你点底部录音键开始收音之后、只发那一个端点；我们的服务器不接触音频；不保存任何录音，只保留文字（且只在这个开关开着时保留）。')}</p>
          {/* 两段披露从听译页搬到这里（改稿 D，2026-10-09 用户定：听译页精简，说明放设置）。
              文字一字不改 —— 免费额度那条路仍有单独披露（AGENTS.md 规则 4 / learning-design §2.1）。 */}
          <p className="note" id="set-listen-privacy">{t('listen_device_privacy', '本机转写：边说边出字；整句定稿后连同前几句上下文一起发去翻译：自己配了 key 时直接发给你配的服务商，用免费额度时经我们的服务器转发，不保存文字。选「设备内置朗读」时，语音在你的设备上合成，首次使用会下载一次离线朗读。')}</p>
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
          {/* BEL-19 E1 A 层：中文默认开。App 的两个宿主（macOS / iOS）× 两个 flavor 常显；
              行为门在 listen-model（lane==zh 才走 SenseVoice）。 */}
          <label className="check" id="listen-e1-row"
            hidden={!listenModel.isMacHost() && !listenModel.isIOSHost()}>
            <input id="listen-e1" type="checkbox" />
            <span id="listen-e1-label">{t('app_e1_label', '中文听译 SenseVoice')}</span>
          </label>
          <p className="note" id="listen-e1-note"
            hidden={!listenModel.isMacHost() && !listenModel.isIOSHost()}>
            {t('app_e1_note', '默认开启，仅中文（zh）。首次使用会在后台下载约 160MB；下载完成前及失败时仍用系统听写，完成后的下一次会话生效。关闭后回到系统听写。')}
          </p>
          {/* 1.21.2 泰语 Grok BYOK（Pencil B-01/02/03）。china flavor 整块隐藏。 */}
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
            <p className="note">
              <button id="thai-grok-key-url" type="button" className="link">
                {t('thai_grok_key_url', '去 xAI 申请 Key')}
              </button>
            </p>
          </div>
        </div>
      </div>

      <div className="sec settings-pane" id="sec-subtitles" hidden={page !== 'sec-subtitles'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('subtitle_title', '实时字幕')}</h3></div></div>
        <div className="sgroup" id="g-subtitles">
          <h3 id="subtitles-title">{t('subtitle_title', '实时字幕')}</h3>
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
          <h3 id="quick-title">{t('quick_title', '快速翻译')}</h3>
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
          <h3 id="docs-title">{t('doc_title', '文档翻译')}</h3>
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
          <h3 id="drive-title">{t('drive_entry', '播客模式')}</h3>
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
          <h3 id="systrans-title"></h3>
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
          <h3 id="extb-title"></h3>
          <p className="note" id="extb-note"></p>
          <button id="extb-restore" type="button" className="secondary"></button>
          <p className="note" id="extb-done" role="status" aria-live="polite" hidden></p>
        </div>
      </div>

      {/* ── 账号与数据：组页（宽窗侧栏用） + 各子页 ─────────────────────── */}
      <div className="sec settings-pane" id="sec-account" hidden={page !== 'sec-account'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('opt_sec_account', '账号与数据')}</h3></div></div>
        {renderGroup('account', true)}
      </div>

      <div className="sec settings-pane" id="sec-account-profile" hidden={page !== 'sec-account-profile'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('app_set_account', '账号')}</h3></div></div>
        <div className="sgroup" id="g-account">
          <h3 id="account-title">{t('app_set_account', '账号')}</h3>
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

      <div className="sec settings-pane" id="sec-corpus" hidden={page !== 'sec-corpus'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('app_set_corpus', '学习库')}</h3></div></div>
        <div className="sgroup" id="g-corpus">
          <h3 id="corpus-title">{t('app_set_corpus', '学习库')}</h3>
          <div className="counts" id="settings-counts"></div>
          <button id="split-long" type="button" className="secondary">{t('learn_split_long', '拆分长段卡')}</button>
          <button id="clean-known" type="button" className="secondary">{t('app_set_clean_known', '清理已掌握的卡')}</button>
          {/* 本机卫生，不是同步功能：一台设备换过账号之后，唯一的出路不该是删应用
               重装。刻意**不受**后端开关门控 —— 先例是扩展设置页的同一个
               按钮就在同步块之外，所以中国版扩展照样有它。 */}
          <button id="clear-learn" type="button" className="secondary danger">{t('learn_clear', '清空学习库')}</button>
        </div>
      </div>

      <div className="sec settings-pane" id="sec-telemetry" hidden={page !== 'sec-telemetry'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('telemetry_section', '匿名用量数据')}</h3></div></div>
        <div id="telemetry-block" hidden>
          <h3 id="telemetry-title">{t('telemetry_section', '匿名用量数据')}</h3>
          <label className="row-toggle"><span id="telemetry-label">{t('telemetry_toggle', '分享匿名用量数据')}</span><input type="checkbox" id="telemetry-on" /></label>
          <p className="note" id="telemetry-note">{t('telemetry_hint', '只发送用了哪些功能、在哪个浏览器、翻译成功还是失败 —— 不含你读的网页、文字、地址、密钥或账号标识；登录时另记一张账号↔安装 id 的第一方台账（仅支持与滥用排查）。关掉会删除这台设备发过的事件行，已写入的第一方行按 90 天保留期删除。')}</p>
          <button id="telemetry-what" type="button" className="secondary">{t('telemetry_what', '会发送什么')}</button>
        </div>
      </div>

      <div className="sec settings-pane" id="sec-diag" hidden={page !== 'sec-diag'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('diag_section', '诊断日志')}</h3></div></div>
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

      <div className="sec settings-pane" id="sec-feedback" hidden={page !== 'sec-feedback'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('feedback_section', '反馈')}</h3></div></div>
        <div className="sgroup" id="g-feedback">
          {/* 反馈 / 评分：宿主 App 里 window.open 是哑的，两个按钮经原生桥在系统里
               打开（邮件 App / App Store 评分页），地址由 learn/feedback.js 统一给。 */}
          <h3 id="feedback-title">{t('feedback_section', '反馈')}</h3>
          <button id="feedback-mail" type="button" className="secondary">{t('feedback_row', '发送反馈')}</button>
          <button id="feedback-rate" type="button" className="secondary">{t('feedback_rate', '去商店评分')}</button>
          <p className="note" id="feedback-note">{t('feedback_hint', '会打开你的邮件 App。主题里带着版本号和平台，除此之外什么都不发送。')}</p>
        </div>
      </div>

      {/* ── 关于：组页（宽窗侧栏用） + 版本子页 ─────────────────────────── */}
      <div className="sec settings-pane" id="sec-about" hidden={page !== 'sec-about'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('options_about_section', '关于')}</h3></div></div>
        {renderGroup('about', true)}
      </div>

      <div className="sec settings-pane" id="sec-version" hidden={page !== 'sec-version'}>
        <div className="sec-head"><div className="sec-title"><h3>{t('settings_row_version', '版本')}</h3></div></div>
        <div className="sgroup" id="g-version">
          <p className="settings-version-value" id="settings-version">{Registry.version() || ''}</p>
        </div>
      </div>
    </section>
  );
}
