// src/app/settings-model.js — App 设置页的模型层（PR6b）。前身 app/settings.js
// 里与 DOM 无关的决策逻辑收编到这里；涂写与接线在 settings-view.jsx。
//
// Scope is plan §F's split, not "everything the extension has": the app owns the
// REVIEW loop's knobs, the account, the corpus — and, per learning-design §7.2's
// 2026-08-08 amendment, ONE device-local credential: a chat engine + key used
// solely for sentence notes (§9.2). The app still never translates and never
// captures; the key never syncs (it is not in any chunk), and it lives in this
// device's localStorage in plaintext — the same standing as the extension's own
// key storage, which the wording below must not claim to improve on.
//
// Reads and writes through the SAME `chrome.storage.local` keys `review.js` and
// `tts.js` read (via the shim's localStorage backing), so there is no second settings
// model to drift — changing a value here changes what those modules see next time
// they read, with no plumbing in between.
//
// BEL-360（2026-12-13 §10.10）：schema 键的读写统一收口到 SettingsStore
// （经 PageSettings.read / write，透传 ok:false 读失败语义，并用 SettingsStore.has(key)
// 精确区分「存储里真实落过该键」与「缺键走 schema 默认兜底」）；非 schema 流程键
// （optDetailMode / ownerFix257 / grant / quickEnhanced 等）走 raw storage。

import PageText from '../lib/i18n.js';
import Registry from '../lib/registry.js';
import SETTINGS_SCHEMA from '../store/schema.js';
import SettingsStore from '../store/settings-store.js';
import { ownerPatchForKey } from '../shared/owner.js';
import {
  classifyGrantFailure as sharedClassifyGrantFailure,
  grantFailureView as sharedGrantFailureView,
  claimWithRetry as sharedClaimWithRetry,
} from '../shared/grant.js';
import * as TelemetrySession from './telemetry-session.js';

// Same i18n as everything else (interaction-spec 「界面语言」: no hardcoded copy).
// Chinese literals below are FALLBACKS beside their keys, never the only copy.
const t = PageText.t;

// PR9：KEYS 手抄清单已删，键表 = schema 的 app 面（App 设置页 + 各 App 模型共用一个
// 面；每键为何在这里的逐键说明随 surfaces 住进了 schema.js）。宽出的 5 键全是
// [flow] 标记（engineChosen/grantTail/grantBalance/onboardSeen/onboardResume），
// 一次 get 无害。
const KEYS = SETTINGS_SCHEMA.keysFor('app');
const APP_KEY_SET = new Set(KEYS);

// 「快速 | 详细」两档的模式键。UI 状态不是配置，不进 SETTINGS_SCHEMA（options.jsx
// 同一条裁定）—— 也因此 SettingsStore 的 onStorageChanged 会跳过它：读写必须走 raw。
const DETAIL_KEY = 'optDetailMode';

// BEL-257 一次性纠正迁移的标记。**不是设置**，不进 SETTINGS_SCHEMA：它只回答
// 「这台设备的坏 owner 已经修过了吗」，不该出现在任何设置页或默认值表里。
const OWNER_FIX_KEY = 'ownerFix257';

function hasPageSettings() {
  return typeof PageSettings !== 'undefined' && PageSettings && typeof PageSettings.read === 'function';
}

function rawGet(keys) {
  return new Promise((res) => chrome.storage.local.get(keys, (v) => res(v || {})));
}
function rawSet(items) {
  return new Promise((res, rej) => {
    try {
      chrome.storage.local.set(items, () => {
        const le = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.lastError) || null;
        if (le) rej(new Error(le.message || String(le)));
        else res();
      });
    } catch (e) { rej(e); }
  });
}

async function initStore() {
  if (!hasPageSettings()) return { ok: true, error: null };
  return SettingsStore.init(KEYS);
}

function storeStatus() {
  return SettingsStore.getSnapshot().status;
}

function storeError() {
  return SettingsStore.getSnapshot().error;
}

function has(key) {
  return SettingsStore.has(key);
}

// BEL-360：schema 键统一走 SettingsStore（用 has(k) 保留「缺键 ≠ 默认值」的精确语义，
// 且在 status==='error' 时不伪造默认值）；非 schema 键走 raw storage。
async function get(keys) {
  const arr = Array.isArray(keys) ? keys : (typeof keys === 'string' ? [keys] : Object.keys(keys || {}));
  if (!hasPageSettings()) return rawGet(keys);
  const schemaKeys = [];
  const extraKeys = [];
  for (const k of arr) {
    if (APP_KEY_SET.has(k)) schemaKeys.push(k);
    else extraKeys.push(k);
  }
  const out = {};
  if (schemaKeys.length) {
    if (!SettingsStore.isReady()) await SettingsStore.init(KEYS);
    if (SettingsStore.getSnapshot().status === 'ok') {
      for (const k of schemaKeys) {
        if (SettingsStore.has(k)) out[k] = SettingsStore.get(k);
      }
    }
  }
  if (extraKeys.length) {
    Object.assign(out, await rawGet(extraKeys));
  }
  return out;
}

async function set(items) {
  const patch = items || {};
  const keys = Object.keys(patch);
  if (!keys.length) return;
  if (!hasPageSettings()) { await rawSet(patch); return; }
  const schemaPatch = {};
  const rawPatch = {};
  for (const k of keys) {
    if (k in SETTINGS_SCHEMA.spec) schemaPatch[k] = patch[k];
    else rawPatch[k] = patch[k];
  }
  const hasSchema = Object.keys(schemaPatch).length > 0;
  const hasRaw = Object.keys(rawPatch).length > 0;
  if (hasSchema && !hasRaw) {
    const r = await SettingsStore.setMany(schemaPatch);
    if (r && r.ok === false) throw new Error(r.error || 'settings write failed');
    return;
  }
  if (!hasSchema && hasRaw) {
    const r = await PageSettings.write(rawPatch);
    if (r && r.ok === false) throw new Error(r.error || 'settings write failed');
    return;
  }
  // 混合写（如 ensureDefaults 带 ownerFix257、claimAndApply 带 grant mark）：保持单笔原子落盘，再同步 store。
  const r = await PageSettings.write(patch);
  if (r && r.ok === false) throw new Error(r.error || 'settings write failed');
  await SettingsStore.init(KEYS);
}

// BEL-230 Q1：**账号**代际。它不是听译的会话 gen（listen-model 里另有一个），也不是
// LearnTTS 的播放 epoch —— 那两个回答「这一场/这一次播放还算不算数」，这个只回答
// 「这次 claim 发起之后，登录的人有没有换」。
//
// 为什么需要它：claim() 是一次网络往返。A 的 claim 晚到时，B 可能已经登录并写好了
// 三槽；没有代际，A 的令牌会覆盖 B 的槽，下一次 relay 又记在 A 头上。代际在
// show(null)（退出）与 show(B)（换号）两处递增；claimAndApply 在 claim 前捕获、
// await 回来后再比一次，变了就整段作废（不写盘、不 trackEngineSet）。
let accountEpoch = 0;
function bumpAccountEpoch() { accountEpoch++; return accountEpoch; }
function currentAccountEpoch() { return accountEpoch; }

// 禁止用户在 API Key 输入框手贴 bmg_ 额度令牌（只能通过领取路径写入）；
// 仅拦新贴入的 bmg_，已领取的令牌改模型或端点时照常放行。
function isManualGrantPaste(nextVal, curVal) {
  const n = String(nextVal == null ? '' : nextVal).trim();
  const c = String(curVal == null ? '' : curVal).trim();
  return /^bmg_/i.test(n) && n !== c;
}

// BEL-266：key 保存时把「key + owner」写成同一个 patch。owner 的判定在
// shared/owner.js（唯一判定点），这里只负责把它和 App 的其它字段合并。
// model 层仍保留 bmg_ → grant* 映射（供领取路径与既有单测）；UI 层手填路径由
// isManualGrantPaste 拦截。
function keyOwnerPatch(key, value, explicitVendor) {
  return ownerPatchForKey(key, value, explicitVendor);
}

function withKeyOwner(patch, key, value, explicitVendor) {
  return Object.assign({}, patch || {}, keyOwnerPatch(key, value, explicitVendor));
}

// 落盘版：一笔 set 里同时写 key 与 owner。拆成两次写会留下「key 已换、owner
// 还是上一家」的窗口，下一次请求正好撞上守卫。
async function saveModelKey(patch, key, value, explicitVendor) {
  const merged = withKeyOwner(patch, key, value, explicitVendor);
  await set(merged);
  return merged;
}

// BEL-257 / BEL-482 纠正逻辑。**不写盘**：ensureDefaults 把它并进自己那一笔，
// correctKeyOwners 单独调用时也不拆成两笔。
// - 首次运行（ownerFix257 !== true）：执行全量 LearnGrant.migrateOwners 并写标记。
// - 之后每次启动：保持幂等常驻兜底 —— 1.23.4 存量用户在首启置位 ownerFix257=true 之后
//   才从免费额度切到 BYOK 引擎，会留下非 bmg_ 的 key 却挂着 grant* owner 以及免费额度
//   pinModel 写死的跨厂商模型名（如中国版 qwen-plus 残留在 deepseek 上）。干净状态返回
//   空 patch，重复调用仍是 no-op。
function ownerCorrectionPatch(cur) {
  const patch = {};
  if (!cur) return patch;
  if (cur[OWNER_FIX_KEY] !== true) {
    Object.assign(patch, LearnGrant.migrateOwners(cur));
    patch[OWNER_FIX_KEY] = true;
  } else if (typeof LearnGrant.healGrantOwners === 'function') {
    Object.assign(patch, LearnGrant.healGrantOwners(cur));
  }
  const provId = String(cur.provider || '').trim();
  const curModel = String(cur.apiModel || '').trim();
  const curBase = String(cur.apiBaseUrl || '').trim();
  if (provId && provId !== 'grant' && curModel && !curBase) {
    const list = Registry.providers() || [];
    const grantEntry = list.find((p) => p && p.id === 'grant');
    const provEntry = list.find((p) => p && p.id === provId);
    const grantModel = grantEntry && typeof grantEntry.defaultModel === 'string' ? grantEntry.defaultModel.trim() : '';
    const provModel = provEntry && typeof provEntry.defaultModel === 'string' ? provEntry.defaultModel.trim() : '';
    if (grantModel && provEntry && !provEntry.grantOnly && !provEntry.requiresEndpoint
        && curModel === grantModel && provModel && provModel !== grantModel) {
      patch.apiModel = '';
    }
  }
  return patch;
}

// BEL-266：把这一次性纠正做成**独立入口**。它不再绑在 ensureDefaults 上 ——
// App 的 backend-off 启动会提前 return（同步未启用），#quick 面板根本不跑
// bootShell；两条路都在这里走同一份纠正，legacy 用户升级后的第一次请求不再
// 落在「owner 还是 grant*」的旧值上。
async function correctKeyOwners() {
  const cur = await get(KEYS.concat([OWNER_FIX_KEY]));
  const patch = ownerCorrectionPatch(cur);
  if (!Object.keys(patch).length) return false;
  await set(patch);
  return true;
}

// `learnEnabled` 被强制打开，因为「有没有材料来源」在 App 上确实为真：材料经同步
// 进来，浏览器的采集开关不归这个面管。
//
// ⚠️ 2026-08-28 更正：这里原本写着它「gates」复习页那句「去设置里打开采集」。
// 它不 gate —— review.js 全文只有存储键列表那一处提到 learnEnabled，空态分支
// 根本不读它，所以那句错话是**无条件**显示的。真正的修复在 app.js 的
// paintAppEmptyState()：把空态换成 App 自己的说法。这个 flag 与那件事无关。
async function ensureDefaults() {
  const cur = await get(KEYS.concat([OWNER_FIX_KEY]));
  const patch = {};
  if (cur.learnEnabled !== true) patch.learnEnabled = true;
  if (typeof cur.learnDailyNew !== 'number') patch.learnDailyNew = 15;
  // 坏值修复落到 **'off'**，不是 'assist'（2026-09-04）：语音要用户先配引擎才有，
  // 修一个坏值不该顺手把功能打开。chrome-shim 那边同步播种的那一段已经删掉了。
  if (['off', 'assist', 'audio-first'].indexOf(cur.ttsMode) < 0) patch.ttsMode = 'off';
  if (typeof cur.ttsAutoPlay !== 'boolean') patch.ttsAutoPlay = false;
  if (typeof cur.ttsRate !== 'number') patch.ttsRate = 1;
  // BEL-257 纠正迁移：1.23.4 之前，App boot 从不跑 migrateOwners（只有扩展
  // options.jsx 跑），Mac App 上「BYOK key + owner=grant」一旦写进存储就永远
  // 修不到。这里在 App 最早的设置读取点补一次：非 bmg_ 的 key 若带着 grant*
  // owner 就清空（守卫对空 owner 不判），bmg_ + grant 原样保留，key 一个字节
  // 不动。ownerFix257 让整段只跑一次；patch 为空的那次也要落标记，否则每次
  // 启动都会重扫。标记走 raw storage —— 它不是设置，不进 SETTINGS_SCHEMA。
  Object.assign(patch, ownerCorrectionPatch(cur));
  // BEL-519: App Store 国际版严格 3.1.1 托管模式下，存量用户升级若原存第三方/Google 引擎
  // 或非 bmg_ Key，自动收敛至 grant 与本机语音，避免残留旧配置触发第三方直连或假已配好态。
  if (Registry.hostedOnly()) {
    const prov = String(cur.provider || '').trim();
    const key = String(cur.apiKey || '').trim();
    if (prov && prov !== 'grant') {
      patch.provider = 'grant';
      patch.apiBaseUrl = '';
      patch.apiModel = '';
      if (key && !/^bmg_/i.test(key)) { patch.apiKey = ''; patch.apiKeyOwner = ''; }
    } else if (key && !/^bmg_/i.test(key)) {
      patch.apiKey = '';
      patch.apiKeyOwner = '';
    }
    const validTts = new Set((Registry.ttsEngines() || []).map((e) => e && e.id).filter(Boolean));
    if (cur.ttsEngine && !validTts.has(cur.ttsEngine)) {
      patch.ttsEngine = validTts.has('browser') ? 'browser' : '';
      patch.ttsApiKey = '';
      patch.ttsKeyOwner = '';
      patch.ttsBaseUrl = '';
      patch.ttsModel = '';
    }
    const validStt = new Set((Registry.sttEngines() || []).map((e) => e && e.id).filter(Boolean));
    if (cur.sttEngine && !validStt.has(cur.sttEngine)) {
      patch.sttEngine = '';
      patch.sttApiKey = '';
      patch.sttKeyOwner = '';
      patch.sttBaseUrl = '';
      patch.sttModel = '';
    }
    if (cur.thaiGrokStt === true) patch.thaiGrokStt = false;
  }
  if (Object.keys(patch).length) await set(patch);
}

// **没有回落到第一个引擎**（2026-09-04）。这是全仓第三处同样的谎 —— 另两处在
// `tts.js` 的 engine() 与扩展 `options.js` 的 updateTtsUI，同一天一起删的。
// 回落会让「未配置」在界面上显示成「已选 browser」，而用户从没做过那个选择。
// 未配置返回 null，调用方各自处理（三处都已能吃 null）。
const engineById = (id) => (Registry.ttsEngines() || []).find((e) => e.id === id) || null;

// 对话模式的语言对（§9.6）。两个下拉从语言注册表填 —— 视图不重述语言列表。
// 用 Registry.langs() 而不是界面语言那张表：归属判断要读它的 scripts 字段，而界面语言表没有。
// 2026-09-17：对话的语言只列**本机识别器支持的语种**（learning-design §9.6 门控修订）。清单由原生桥
// 在 stt-probe 时当场报出（NativeSpeech.supportedLocales），不写死；还没探过 / 老壳不报 ⇒ 不过滤。
// 正选中的那个照旧留着 —— 过滤掉它会让下拉显示成空白（「我明明选过」那一类）。
function sttSupportedBases() {
  try {
    const l = (typeof NativeSpeech !== 'undefined' && NativeSpeech.supportedLocales) ? NativeSpeech.supportedLocales() : [];
    return l.length ? new Set(l.map((x) => String(x).split(/[-_]/)[0].toLowerCase())) : null;
  } catch (_) { return null; }
}
// 「我的语言」没选过就跟着界面语言走；界面语言也没选就跟系统。只在读取时回落，
// 不往存储播种默认值 —— 播种了，用户以后改界面语言这一项就不会跟着动。
function myLangOf(cur) {
  const B = ListenCore.baseCode;
  return B(cur.listenMyLang) || B(cur.uiLang !== 'auto' ? cur.uiLang : '')
    || B((typeof navigator !== 'undefined' && navigator.language) || '') || 'zh';
}

// 账单文案。**能力缺失也要在这里说出来** —— 用户开着「播放解析」却没配引擎时，
// 默默把那些卡从计划里删掉，就是 build 38 那次「表现得和功能没做完全一样」的复刻。
function priceText(p) {
  const lines = [];
  if (!p.cards.length) {
    // 「没有可听读的卡」单独说不够：语音引擎配坏了会让 speakableDeck 把**每一张**卡都
    // 判成读不出来，于是真正的原因（缺地址 / 缺 key）被一句「没卡」盖住。下面那些
    // 具名的行照常追加，所以用户看到的是原因，不是症状。
    lines.push(t('drive_empty', '没有可听读的卡'));
  } else {
    const parts = [t('drive_preload_cards', '{n} 张卡').replace('{n}', String(p.cards.length))];
    if (p.audioCacheable) {
      parts.push(t('drive_preload_audio', '待合成 {n} 段语音').replace('{n}', String(p.audioMissing)));
    }
    if (p.notesMissing) parts.push(t('drive_preload_notes', '待解析 {n} 张').replace('{n}', String(p.notesMissing)));
    if (p.trMissing) parts.push(t('drive_preload_tr', '待补译文 {n} 张').replace('{n}', String(p.trMissing)));
    lines.push(parts.join(' · '));
  }
  if (!p.audioCacheable) {
    lines.push(t('drive_preload_no_audio_cache',
      '设备内置语音不产生缓存，本来就能离线播放；这里只预载解析与译文。'));
  }
  if (p.audioCacheable && !p.engineReady) {
    lines.push(t('drive_preload_tts_bad',
      '语音引擎还没配置好（{reason}），这次一段音频都合成不出来（设置 → 语音引擎）')
      .replace('{reason}', p.engineReason || ''));
  }
  if (p.notesBlocked) {
    lines.push(t('drive_notes_engine_missing',
      '「播放解析」需要先在设置里配好解析引擎（设置 → 句子解析）'));
  } else if (p.fillBlocked) {
    lines.push(t('drive_preload_no_fill_engine',
      '没配解析引擎，没有译文的卡这次补不了译文（设置 → 句子解析）'));
  }
  if (p.skipped) {
    lines.push(t('drive_skipped', '跳过 {n} 张读不出来的卡（媒体卡或无语音）')
      .replace('{n}', String(p.skipped)));
  }
  return lines.join('\n');
}

function tallyText(r) {
  const head = (r.stopped ? t('drive_preload_stopped', '已停止：完成 {done}/{total}')
                          : t('drive_preload_done', '完成 {done}/{total}'))
    .replace('{done}', String(r.done)).replace('{total}', String(r.total));
  if (!r.failures.length) return head;
  const named = r.failures.map((f) => f.reason + ' ×' + f.n).join('、');
  return head + ' · ' + t('drive_preload_failed', '{n} 处失败（{reasons}）')
    .replace('{n}', String(r.failures.reduce((a, f) => a + f.n, 0)))
    .replace('{reasons}', named);
}

// ─── 来源治理 (§4.1/§7.4/§8.9) ─────────────────────────────────────────
// 规则随下一次 push 作为一条 `g` 行走；删除是账号意图，强制同步一次（§7.4）。
async function writeRules(mutate) {
  const cur = await get(['learnRules']);
  const base = cur.learnRules || { v: 1, block: [], langs: null };
  const next = LearnRules.withUpdate(base, mutate(base));
  await set({ learnRules: next });
  const b = Registry.backend();
  if (b && b.enabled) {
    LearnSync.autoSync(Date.now(), { force: true }).catch(() => {});
  }
  return next;
}

// Push the WHOLE speech config into the live LearnTTS — configure() is
// RESET-style (DEFAULTS + next), and review.js only reads settings once at
// bundle load, so this is what makes a change work on the NEXT card instead
// of the next launch.
//
// 参数显式（视图把五个输入框的当前值递进来）：model 不摸 DOM。
function liveTtsConfigure(cfg) {
  const c = cfg || {};
  LearnTTS.configure(Object.assign({}, LearnTTS.config, {
    // **没有回落。** 这里曾经是 `|| 'browser'` —— 于是「未配置」在试听时被静默
    // 换成系统自带，真的出了声，而界面说「播放中」。tts.js 里的那个回落 2026-09-04
    // 拆掉了，这一处漏了：同一条规则的第二份实现，正是这一轮在消灭的东西。
    engineId: c.engineId,
    apiKey: String(c.apiKey || '').trim(),
    // BEL-257：TTS 的 key 归属跟着一起推给在线模块，否则切到 vendor 引擎后
    // 它只能靠 flow-key 缓存，晚一拍就会漏一次。
    keyOwner: String(c.keyOwner || ''),
    baseUrl: String(c.baseUrl || '').trim(),
    model: String(c.model || '').trim(),
    voice: c.voice,
    ...(c.preferredPack !== undefined ? { preferredPack: String(c.preferredPack || '') } : {}),
    ...(c.flagshipVoice !== undefined ? { flagshipVoice: String(c.flagshipVoice || 'Vivian') } : {}),
  }));
}

// BEL-230 Q1（TTS 那半）：把**当前存储**里的三槽/引擎推给在线的 LearnTTS。
//
// 选了「落盘后立即重配」而不是「让 fetchAudio() 每请求读当前令牌」：后者的落点在
// extension/learn/tts.js，本拍冻结（extension/** 不许动）。而 liveTtsConfigure 是 App
// 已有的唯一在线入口 —— 设置页每改一个朗读字段都走它。领取/退出写完 storage 后立刻
// 调一次，旧令牌就不会留在模块级 cfg 里继续发请求（那正是「B 的朗读记在 A 头上」）。
async function syncLiveTts(settings) {
  if (typeof LearnTTS === 'undefined' || !LearnTTS || typeof LearnTTS.configure !== 'function') return false;
  const s = settings || await get(KEYS);
  liveTtsConfigure({
    engineId: s.ttsEngine,
    apiKey: s.ttsApiKey,
    keyOwner: s.ttsKeyOwner,
    baseUrl: s.ttsBaseUrl,
    model: s.ttsModel,
    voice: s.ttsVoice,
    preferredPack: String(s.ttsPreferredPack || ''),
    flagshipVoice: String(s.ttsFlagshipVoice || 'Vivian'),
  });
  return true;
}

// BEL-266：一键卡（QuickSetup.plan）除了 writes 还给 marks —— 四把 *KeyOwner 是
// [flow] 元数据，不在 SAVE_KEYS 里，所以不能混进普通保存。write 与 owner 必须是
// **一笔**写：拆开会在中间留下「key 写了、owner 还是上一家」的窗口，下一次请求
// 就会被 key_owner_mismatch 拦下。这里只放行 owner 键，grantTail / grant 等仍归
// 领取路径自己写。
const OWNER_MARK_KEYS = ['apiKeyOwner', 'ttsKeyOwner', 'sttKeyOwner', 'notesKeyOwner'];

async function applyQuickSetup(plan) {
  const patch = Object.assign({}, (plan && plan.writes) || {});
  const marks = (plan && plan.marks) || {};
  for (const k of OWNER_MARK_KEYS) if (k in marks) patch[k] = marks[k];
  if (!Object.keys(patch).length) return;
  // 写失败必须抛出去：quick-setup-view 的 catch 会把槽标红并保留按钮；
  // 在这里吞掉 = 界面继续跑自检、最后说「配好了」，而 owner 根本没落盘。
  await set(patch);
}

// `engineChosen` 此前**在 App 里一处都没写**（只有扩展设置页与扩展引导页写过），
// 而 `EngineState.needsSetup` 要读它：于是在 App 里选了一个不需要 key 的引擎之后，
// 界面仍然说「还没配过翻译引擎」。写入点跟着「真的写了 provider」走。
async function markEngineChosen(plan, expectedEpoch) {
  const w = (plan && plan.writes) || {};
  if (!w.provider) return;
  // BEL-230 Q1：读完设置到写 engineChosen 之间也可能换号；多一道代际检查，
  // 让 A 的领取不会在 B 的会话里留下「选过引擎」。
  if (expectedEpoch != null && expectedEpoch !== accountEpoch) return;
  try { await set({ engineChosen: 1 }); } catch (_) {}
}

// 对称于扩展设置页 options.jsx 的 maybeTrackEngineSet。App 里写**主翻译引擎**的路
// 有两条：一键卡（applyQuickSetup）与领免费额度（grantAction 的 claim / restore）——
// App 没有 provider 下拉（只有 tts-engine / notes-provider / stt-engine）。
// 两条都要走到这里；漏了任何一条，telemetry-design §1 第一问的激活漏斗「配了引擎 →
// 翻出东西」在 App 上就缺一段。09-16 补一键卡时写的是「一键卡是唯一入口」，那句话当时
// 就不成立：领取直接 set(plan.writes)、不经 applyQuickSetup，于是 #297 把「免费开始」
// 提成引导的默认路径之后，默认路径上没有 engine_set（telemetry-design §3.4）。
//
// 判据走 EngineState.needsSetup，与扩展那侧**同一个出口**，不另写一份
// （engine-state.js 那条「没有人再另写一份判据」由 test/engine-state.test.js 守着）。
// 两条路写完都带 key，所以这里几乎总为真；照样走判据，是为了两个宿主的 engine_set
// 永远表示同一件事 —— 否则同一个数在两张表里含义不同，比没有更糟。
async function trackEngineSet(expectedEpoch) {
  try {
    const cur = await get(KEYS.concat(['engineChosen']));
    // BEL-230 Q1：await 期间换号 ⇒ 这一次 claim 的 engine_set 不算数。
    if (expectedEpoch != null && expectedEpoch !== accountEpoch) return;
    if (typeof EngineState !== 'undefined' && typeof MTTelemetry !== 'undefined'
        && !EngineState.needsSetup(cur)) {
      MTTelemetry.track('engine_set', { provider: String(EngineState.resolve(cur.provider) || '') });
    }
  } catch (_) {}
}

// BEL-271（P0）：失败分类与一次瞬时重试已收敛至 src/shared/grant.js（双端共用唯一实现）。
// 这里薄转发并保持对外导出签名不变，供 settings-view 与测试调用。
export function classifyGrantFailure(err) {
  return sharedClassifyGrantFailure(err);
}

export function grantFailureView(err) {
  return sharedGrantFailureView(err, t);
}

async function claimWithRetry(o) {
  return sharedClaimWithRetry(Object.assign({}, o, {
    claimFn: () => LearnGrant.claim(),
  }));
}

// 领额度 → 写进三槽 → 记 engine_set → 三行自检回执。**这一段是共用的**：
// 设置页的「领取 / 改回」按钮走它，引导页登录成功后的自动领取也走它
// （2026-09-22，learning-design §8.10.1）。抽出来的理由不是复用，是**不能有第二份**
// —— 它里面有四件容易各写各的事：overwrite 的语义、engine_set 什么时候才算数、
// 「已配好」这句话要有证据、以及一个槽都没写时那句话是假的。
async function claimAndApply(opts) {
  const o = opts || {};
  // BEL-230 Q1：捕获**账号**代际。claim() 是网络往返，期间完全可能退出/换号 ——
  // 那时这枚令牌属于上一账号，写进三槽就是覆盖 B 的配置，并让下一次 relay 记在 A 上。
  const myEpoch = accountEpoch;
  let claimed;
  try {
    claimed = await claimWithRetry(o);
  } catch (e) {
    // BEL-223：领取失败**只记事件**，文案/流程由调用方决定（错误原样抛回）。
    // BEL-271：这里收到的是**最终**失败（瞬时类已经重试过一次）；每次失败不各记
    // 一条，否则「重试成功」也会留下一条 fail。成功路径也不会走进来 —— grant.js
    // 只在 claim() 真正成功时记 grant_claimed，重试成功后仍只有一条。
    try { TelemetrySession.grantClaimFail(e, o.path); } catch (_) {}
    throw e;
  }
  // 账号变了 ⇒ 整段作废：不读设置、不写盘、不 trackEngineSet。返回值带 stale，
  // 调用方（autoClaimGrant / 设置页按钮）照常收口，只是什么都不落。
  if (myEpoch !== accountEpoch) return { wroteAny: false, plan: null, stale: true };
  const cur = await get(KEYS);
  // 读设置也是一次 await；期间换了号同样不能继续。
  if (myEpoch !== accountEpoch) return { wroteAny: false, plan: null, stale: true };
  // BEL-230：换号时三槽已在 claim 之前清空，replaceKeyTail 由调用方显式带旧尾号
  // 进来，plan() 仍按「这是上一枚额度令牌」处理（而不是把它当用户自己的 key）。
  const plan = LearnGrant.plan(claimed, cur, window, {
    overwrite: !!o.overwrite,
    replaceKeyTail: o.replaceKeyTail != null ? o.replaceKeyTail : undefined,
  });
  // writes + marks 一笔落盘：拆成两次 set 会在中间留下「槽写了、grantTail 还没写」
  // 的半状态，而两次 await 之间正是换号能插进来的地方。
  const patch = Object.assign({}, plan.writes || {}, plan.marks || {});
  if (Object.keys(patch).length) {
    await set(patch);
    if (myEpoch !== accountEpoch) return { wroteAny: false, plan, stale: true };
  }
  // 落盘后立即把新令牌推给在线 TTS。放在 trackEngineSet / 自检之前：朗读要用的
  // 就是刚落盘的那一枚，晚一步就可能先读出去一次旧令牌。
  try { await syncLiveTts(Object.assign({}, cur, patch)); } catch (_) {}
  // 领到额度并写进了槽 = 引擎配好了（grant_claimed 由 LearnGrant.claim() 自己记）。
  if (plan.writes && Object.keys(plan.writes).length) await trackEngineSet(myEpoch);
  // 一个槽都没写（三槽都是用户自己的 key）时，「已配好」是假话（扩展设置页同一条）。
  // §8.10.3（2026-09-30）：判据从「写过任何一槽」改成「**翻译槽**真被写了」——见 grant.toastKey。
  const wroteAny = plan.tests && plan.tests.length > 0;
  await markEngineChosen(plan, myEpoch);
  if (o.say) o.say(LearnGrant.toastKey(plan) === 'grant_claimed_toast'
    ? t('grant_claimed_toast', '免费额度已配好')
    : t('grant_claimed_kept_toast', '免费额度已领到。你自己的 key 保留着 —— 想换用额度，点「改回免费额度」。'));
  // **这句「已配好」此前没有证据** —— 领取这条路一次自检都不跑（plan.tests 只用来
  // 数槽位）。与一键卡走同一份回执：跑一次真的请求，通了才算。
  if (wroteAny && o.selfTest !== false) {
    try { if (typeof AppSetupDone !== 'undefined') await AppSetupDone.show(plan.tests); } catch (_) {}
  }
  // BEL-342：把 claimed（含 reused）交回调用方；回执只在 !reused 的静默领取后触发。
  return { wroteAny, plan, claimed };
}

// ── 宿主 → 设置页的三条通路（旧 wire(opts) 单例换成 bind + 两个订阅口）──────
// 旧 AppSettings 是单例：shell 直接调 paint(session, say) / setDetail(on) / wire。
// React 之后视图是组件、shell-model 不 import 组件 —— 三条命令改走 model 转发：
//   · notifySettingsShown(session)：shell 打开设置页时调；视图订阅 onSettingsShown
//     后整页重画（旧 paint() 的时序位）。
//   · requestDetail(on)：shell 要切「快速 / 详细」档（旧 setDetail 的时序位）。
//   · bind({say, getSession, openExternal, onSignIn, onSignOut})：额度卡要的三样
//     都在宿主那边 —— 开外链走原生桥、登录切视图、提示条（旧 _grantHooks）。
let _hooks = null;
let _session = null;
const _shownSubs = [];
const _detailSubs = [];

function bind(opts) { _hooks = opts || {}; }
function hooks() { return _hooks || {}; }

// 订阅者返回自己的重画 promise（视图的 paintNow），这里收集后统一等 —— 旧 paint()
// 是 async、shell 的 openSettings「paint 之后再滚」要等它跑完；换通知制后时序由
// 返回值保住。requestDetail 同理：shell 要「切完档再滚」，订阅者的 setDetailFn
// 返回 promise，收集后 await。
async function notifySettingsShown(session) {
  _session = session || null;
  try { await initStore(); } catch (_) {}
  const ps = _shownSubs.map((fn) => { try { return fn(); } catch (_) { return null; } });
  return Promise.all(ps).then(() => {});
}
function onSettingsShown(fn) { _shownSubs.push(fn); }
// 以 notifySettingsShown 传入的 session 为准（PR6b 裁定）：shell 每次打开设置页都
// 先调 notifySettingsShown，新鲜度在调用点保证；verify 脚本也只经这一口注入假
// session。_session 为 null 时才回落到 bind({session}) 的 getter —— 兜宿主只绑
// getter、从不通知的旧路径。
function currentSession() {
  if (_session !== null) return _session;
  const h = hooks();
  return (typeof h.session === 'function') ? h.session() : null;
}

function requestDetail(on, opts) {
  const ps = _detailSubs.map((fn) => { try { return fn(!!on, opts || null); } catch (_) { return null; } });
  return Promise.all(ps).then(() => {});
}
function onDetailRequest(fn) { _detailSubs.push(fn); }

// detail 档的持久化（raw —— 见 DETAIL_KEY 处的注释）。
function readStoredDetail() {
  return new Promise((res) => {
    try {
      chrome.storage.local.get([DETAIL_KEY], (r) => res(!!(r && r[DETAIL_KEY] === true)));
    } catch (_) { res(false); }
  });
}
function writeStoredDetail(on) {
  return new Promise((res) => {
    try { chrome.storage.local.set({ [DETAIL_KEY]: !!on }, () => res()); } catch (_) { res(); }
  });
}

export default {
  KEYS, DETAIL_KEY, initStore, storeStatus, storeError, has, get, set, ensureDefaults, engineById, sttSupportedBases, myLangOf,
  priceText, tallyText, writeRules, liveTtsConfigure, syncLiveTts, markEngineChosen, trackEngineSet,
  claimAndApply, classifyGrantFailure, grantFailureView, applyQuickSetup,
  keyOwnerPatch, withKeyOwner, saveModelKey, isManualGrantPaste, correctKeyOwners,
  bumpAccountEpoch, currentAccountEpoch,
  bind, hooks, notifySettingsShown, onSettingsShown, currentSession,
  requestDetail, onDetailRequest, readStoredDetail, writeStoredDetail,
};
