// src/app/listen-model.js — 「对话 · 实时听译」(learning-design §9.6 / interaction-spec 同名一节) — App-only.
//
// 线下听外语：对方说 → 手机上看中文；按住「我说」说中文 → 松手译成外语，放大给对方看并朗读。
// 双显与扩展的直播字幕同型：上卡是**当下**（逐词原文 + 边说边译的临时译文），下面是
// **整句定稿历史**（原文 + 整句译文，可加星）。定稿句对进复习，来源「对话」（默认开）。
//
// 分工（PR6c，原 app/listen.js 拆两半）：
//   · app/listen-core.js —— 纯逻辑：归属、门、语料形状、静音、计时、边说边译策略（不动）。
//   · 这个文件 —— 模型：麦克风（原生桥）、socket、翻译、TTS、语料写入、锁屏卡、停止态，
//     以及全部渲染决策（entryView/historyView/pillView… 把「该画什么」算成数据）。
//   · src/app/listen-view.jsx —— 画布：把数据映射成 JSX，唯一 import React 的一半。
//
// **画布回调（canvas）**：原 renderX()/note()/paint* 的每个调用点，在这里换成
// canvas.view(area) / canvas.entry() —— 画布实现里 flushSync 落 DOM，与原代码逐调用点
// 同时序（verify-listen 的 0 段 / M 段都在 `await AppListen.refreshEntry()` 的**下一条
// 同步语句**里读 DOM，通知不能走异步总线）。画布未挂载时是 no-op（模型单独被测试引入）。
// 入口卡与主视图分两个 store（视图侧）：storage.onChanged 的 refreshEntry 只 bump 入口，
// 不会连坐重渲染主 section —— 页外脚本（verify-listen T2）直写的 #app-listen.hidden 不被盖回。
//
// **直写保留**：#app-listen 与首页 section 的 hidden 切换（open/leave）沿用原直写 —— 它是
// shell 级视图互斥（shell-model 也读它），ListenView 的 JSX 把 hidden 恒写 true，vdom 不变
// React 就永不覆盖真实 DOM（与「孤岛承诺」同一条纪律）。
//
// 麦克风为什么走原生桥（PR-L0，2026-09-07 真机三轮）：WebKit 在 App 不可见时一律静音页内的
// getUserMedia —— 锁屏期间采集帧恒为 0，页内音频保活只能保住 JS。所以 PCM 由 Swift 的
// AVAudioEngine tap 采、重采样、经 mtAudio 桥送进来（NativeAudio.micStart）；socket、翻译、
// 语料写在这里，与扩展共用同一份 ws-transcribe 的收法。没有桥的宿主（Chrome 里的 test:app、
// 扩展页）退回页内 getUserMedia —— 那里没有锁屏问题，能力语义。
//
// 音频只发往用户配置的转写端点（§2.4 规则 5 / §10 Gate E）；不保存任何录音，只保留文字。
import PageText from '../lib/i18n.js';
import Registry from '../lib/registry.js';
import SETTINGS_SCHEMA from '../store/schema.js';
import * as FirstRun from './firstrun.js';
import * as PackProgress from './pack-progress.js';
import * as MicPerm from './mic-permission.js';   // BEL-273：进听译前的麦克风权限状态机
import * as TelemetrySession from './telemetry-session.js';   // BEL-223/225/226 的 launch_id/surface/gate
import * as GrantFirstValue from './grant-first-value.js'; // BEL-342 陪跑停掉 / 离开收口
import { makeListenRescueObs } from './listen-rescue-obs.js'; // 听译救援旁证 listen_rescue_obs
import { reportPackUnit, packFailCode, packSourceFromSpec, packSizeFromSpec, packTierFromAttempts, createVadRepairBudget } from './pack-unit.js';   // BEL-290：两处裸 ensureVad 的 start→ok/fail；BEL-328：VAD 换源 tier
import { packRetryShared, packFailureReason, isPackRetryCapCode } from './pack-retry-policy.js';   // BEL-326 / BEL-434：冷却/24h 上限与自助解封
import * as PackPending from './pack-pending.js';   // BEL-269：跳过包屏后入口必须说「包未就绪」
import {
  createHalt, meterText, meterLabel, failSurface, effectiveRemainingUsd, hasRemainingQuota,
} from './n26-session.js';
import * as Quota from '../shared/quota.js';   // P1-1：余额的唯一运行时来源（刷新 / stale / 同口径）
import { showOnlySection } from './sections.js';
import {
  captionChromeForSubtitle,
  captionDeskBand,
  readLayoutContext,
} from './layout-caption.js';

const listenModel = (() => {
  const $ = (id) => document.getElementById(id);
  const t = (k, fb) => PageText.t(k, fb);
  // macOS 宿主：有物理键盘、没有触屏 —— 「按住」的提示要把空格说出来（interaction-spec「macOS」）。
  const isMacHost = () => { try { return typeof navigator !== 'undefined' && /^Mac/.test(navigator.platform || '') && !(navigator.maxTouchPoints > 0); } catch (_) { return false; } };
  // iOS 宿主：iPhone/iPad（含 iPadOS 13+ 的桌面 UA —— platform 报 MacIntel、maxTouchPoints > 0）。
  // 只用来判断「这台设备能不能跑 App 的端侧 SenseVoice」，与 macOS 判定互斥。
  const isIOSHost = () => {
    try {
      if (typeof navigator === 'undefined') return false;
      const p = navigator.platform || '';
      if (/^(iPhone|iPad|iPod)/.test(p)) return true;
      return /^Mac/.test(p) && navigator.maxTouchPoints > 0;
    } catch (_) { return false; }
  };
  const C = ListenCore;
  const PROCESSOR_FRAMES = 4096;
  const SOURCE_LABEL = () => t('listen_source_label', '对话');
  const SUBTITLE_LABEL = () => t('subtitle_source_label', '实时字幕');

  // 页内保活（PR-L0 第三轮实证）：一段不可闻的 WAV 循环播放（8 kHz、0.5 s、全零样本 ——
  // WebKit 只看「有没有元素在播」，不看幅度），WebContent 进程在锁屏后就不会被挂起
  // （计时器 2 s 节流但全程活着）。只在会挂起进程的宿主上放。
  // PR-L2 真机若证明原生录音本身已足以保住 WebContent，这一段就删掉（§9.6）。
  const KEEP_ALIVE_WAV = (() => {
    const rate = 8000, n = rate / 2, data = n * 2;
    const b = new Uint8Array(44 + data);
    const w32 = (o, v) => { b[o] = v & 255; b[o + 1] = (v >> 8) & 255; b[o + 2] = (v >> 16) & 255; b[o + 3] = (v >>> 24) & 255; };
    const w16 = (o, v) => { b[o] = v & 255; b[o + 1] = (v >> 8) & 255; };
    const tag = (o, s) => { for (let i = 0; i < 4; i++) b[o + i] = s.charCodeAt(i); };
    tag(0, 'RIFF'); w32(4, 36 + data); tag(8, 'WAVE'); tag(12, 'fmt '); w32(16, 16); w16(20, 1); w16(22, 1);
    w32(24, rate); w32(28, rate * 2); w16(32, 2); w16(34, 16); tag(36, 'data'); w32(40, data);
    if (typeof btoa !== 'function') return '';
    let s = ''; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return 'data:audio/wav;base64,' + btoa(s);
  })();
  let keepAlive = null;

  // ── 会话状态 ──────────────────────────────────────────────────────────────
  // phase: 'idle' | 'preparing' | 'listening' | 'paused' | 'halted' | 'ended'
  // Duo P0 INV-1 / INV-6（SPEC-DUO-P0 T8）：任意时刻最多一个 ListenSession。
  // 尺寸/姿态变化（LayoutContextChanged、resize、visualViewport、size class）
  // **不得** createSession / leave()+open()；半句 livePartial 可重排，定稿 timeline 不丢。
  // 会话只由用户开始/结束（start/end/leave）推进 —— 布局桥不碰 phase。
  // Duo P0 T8：壳层 LayoutContextChanged 只重排，不得进 leave/open/start。
  // 这里挂一个只读探针：若未来误把布局事件接到会话 API，测试/自测能立刻发现。
  try {
    if (typeof window !== 'undefined' && !window.__mtDuoLayoutSessionGuard) {
      window.__mtDuoLayoutSessionGuard = true;
      window.addEventListener('LayoutContextChanged', () => {
        /* 有意空：布局事件不得改 phase/session。AC-D1 / INV-1。 */
        try {
          if (mode === 'subtitle') {
            canvas.view('mode');
            const lay = subtitleChromeLayout();
            if (lay.captionChrome === 'captionDesk') {
              pipRectOff();
              NativeAudio.subtitleFloat(null);
            } else if (session && pipHost()) pipRectOn();
          }
        } catch (_) {}
      });
    }
  } catch (_) {}

  // （2026-09-08 去掉了 'speaking'：不再有「按住我说」，双方自由说话、归属按语言判）
  // 放大展示（给对方看）不是 phase：它是历史行上的一个叠层，底下照常在听（showRid）。
  let phase = 'idle';
  let rescueObs = null;   // 本场 listen_rescue_obs 累加器（每场至多 1 条）

  // 改稿 G：下载进度与「这一侧能不能开口」不走会话相位。相位仍只描述一场正在进行的听译。
  let prep = {
    probed: false, running: false, pct: 0, name: '', forCode: '', stalled: false,
    readyUntil: 0, flashUntil: 0, didDownload: false,
    assets: { asr: {}, tts: {}, lid: false, vad: false },
    // BEL-326：系统识别包等待中的主文案、失败 pack_id / 原因，以及被冷却/上限挡住时
    // 要画在重试按钮上的倒计时。warmPacks 每次开始都重置这些一次性状态。
    waitingAsr: false, failedPackId: '', failedReason: '', retryGate: null,
  };
  // 听译页补包的轮次。切语言就加一，上一轮的回调不再写卡片。
  let warmJob = 0;
  let warmTail = Promise.resolve();
  let inflight = null;
  // BEL-327：reason=load/other 的手动「删候选再下」预算（一次）；只在 retryPacks() 消费。
  const vadRepairBudget = createVadRepairBudget();
  let lastVadFailReason = '';
  // BEL-326：与首启包屏共用同一个冷却/24h 账本；下一次 warmPacks 是用户手势还是
  // 进入自动补包。retryPacks 置 'user'，warmPacks 取走并复位。
  const packRetry = packRetryShared();
  let nextAttemptSource = 'auto';
  let prepRetryTimer = 0;
  const PACK_REASON_UNSUPPORTED = 'unsupported';
  // 用法（learning-design §9.8）：'conv' = 对话 · 实时听译；'subtitle' = 实时字幕。差别查 ListenCore.MODES。
  let mode = 'conv';
  let subsReason = '';   // 实时字幕入口最近一次的判定（'' / hidden / no-live / no-key / os / device-os）
  let pauseReason = '';     // 'user' | 'silence' | 'denied' | 'socket' | 'socket-retry' | 'locked' | 'failed'
  let showRid = 0;          // 放大展示中的历史行（0 = 没有）
  let socketRetried = false; // socket 断开后自动重连过一次了吗（成功 ready 时清零）
  // 本机转写路（§9.6.1）：final 按 locale 串句的切句器；离线资产下载进度（downloading 态的胶囊）
  let cutter = null, dlPct = 0, dlLang = '';
  // 模型断句路（2026-10-10 用户批准）：conv 模式下 final 不再「串完句直接出行」，而是进
  // makeSegmentRouter 的缓冲，由用户配置的翻译模型一次调用断句+翻译。`seg` 与 socket 生命周期
  // **解耦**（closeSocket/openSocket 不动它——切语言重连时旧缓冲就是这么丢的）；只在
  // start()/leave() 重建。`segDegrade`：引擎不是通用对话模型（google/qwen_mt/翻译专用模型）
  // 或运行时连续两条非法 JSON ⇒ 退回旧串句器。
  let seg = null, segDegrade = false, segRoute = 'legacy';
  let finalGate = null;   // 当前 socket 的「低置信句头闸」（收口时要放行扣住的那一小片）
  let xferGate = null;    // R14 ②：中文路 → 英文路的候补转交计时器（每场一个，随 socket 生命周期）
  let xtalkGate = null;   // BEL-337：对话 / PTT 同一段音频两路 final 只留一句（字幕模式保持 null）
  let attribCatchupFlush = () => {};  // BEL-337：换门后补收 attrib 丢片（openDevice 内重绑）
  let attribCatchupClear = () => {};  // BEL-346 (B-21)：PTT 换边时清掉上一轮未结算的补收片
  // Finals already handed to the live crosstalk arbiter in this socket. A later
  // intake pass for the same span must not feed it a second time.
  let liveOffered = new Set();
  function liveKey(locale, text, t0, t1) {
    return [locale || '', String(text || '').trim(), Number(t0), Number(t1)].join('\0');
  }
  // 诊断计数（只有原因/计数；内容字段只在本机，见 diag-log 的 scrub）。
  // ★ 桶必须**先建**：gateDiag 走 'gate'，第七轮漏了这个桶 ⇒ segDiag['gate'] 为 undefined，
  //   diagBump 抛 TypeError 被句头闸的 try/catch 吞掉 —— 所有 gate:hold/release/drop 一条都没记上。
  const segDiag = { intake: {}, fail: {}, final: {}, gate: {}, emit: {}, rescue: {} };
  function diagBump(bucket, reason, extra) {
    const b = segDiag[bucket] || (segDiag[bucket] = {});   // 再兜一层：新桶不许让诊断本身炸掉
    const k = String(reason || 'unknown'); b[k] = (b[k] || 0) + 1;
    // 纯计数：每种原因每会话最多一条；**带内容**（第七轮批准：remainder-mismatch / 句头闸裁决）每条都记。
    if (b[k] === 1 || extra) {
      const cut = (x) => String(x == null ? '' : x).slice(0, 200);
      const f = { reason: bucket + '-' + k, calls: 0, json_bad: 0 };
      if (extra) { if (extra.text != null) f.text = cut(extra.text); if (extra.rem != null) f.rem = cut(extra.rem); if (extra.raw != null) f.raw = cut(extra.raw); if (extra.why != null) f.why = cut(extra.why); }
      try { if (typeof DiagLog !== 'undefined' && DiagLog.push) DiagLog.push('seg', f); } catch (_) {}
    }
  }
  // 语种识别（LID，§9.6.1.3，2026-10-07）：端上模型判「这段音频是哪门语言」，归属由它给。
  // 半句与定稿都**只收 LID 判定的那一路**；'' = 还没判出来（此时什么都不上屏，不是随机先画一路）。
  let lidLang = '';
  let lidLangAt = 0;      // 当前判词是什么时候换过来的（确认用，见 lidConfirm）
  let lidUnsub = null;
  // BEL-188：「自动」字幕在 LID 完全没判词时的兜底窗口（最近一次放行的 base / 时刻）。
  // 只影响 noLidAdmit 的去重，不参与正常 LID 归属。
  let noLidLast = null;
  let session = null;
  let cfg = null;
  let sock = null;
  let inc = null;           // 边说边译（ListenCore.makeIncremental）
  let partial = '', partialTr = '';
  let partialRec = '';   // 当前识别中的文字（partial = 缓冲 + partialRec；P1-6 的 result 比对用这个）
  let partialTrFor = ''; // 当前 partialTr 对应的原文快照
  let incEpoch = 0;      // 每次清半句/定稿/重置递增，防止旧句增量译文迟到覆盖新句
  let clockTimer = null;
  // P1-2：来源必须显式从登录态来，不能再读 DOM 可见性 —— 进了 listen 视图之后
  // #signed-in 本来就是 hidden 的，再 open() 一次就会把自己记成「未登录」。
  let cameFrom = '';
  let sessionGetter = null;      // wire({ session })：shell 的 currentSession getter
  let gen = 0;              // 会话代际：旧会话的异步回调按它作废
  // BEL-230 Q1：**账号**代际，与会话 gen 分开。gen 回答「这一场还算不算」，
  // acctEpoch 回答「这一刻登录的是不是开场时那个人」。换号/退出都要递增：cfg 在
  // start() 只读一次（:2244），旧快照里是 A 的 provider/apiKey，不递增就会继续
  // 拿 A 的令牌发请求、并把结果写进 B 的界面。
  let acctEpoch = 0;
  // BEL-323：换号后要等新账号的 claim 落盘再读 cfg。accountChanged() 只做同步复位，
  // refreshAccountConfig() 负责按 B 重新读；这个标记让后者知道「旧 socket 已被 gen
  // 作废」——即使 B 的令牌为空也要把识别路重新接上，而不是让页面停在再用不动的旧 socket。
  let accountReset = false;
  let cfgReloadSeq = 0;
  let speakingRid = 0;      // 正在朗读哪一行（0 = 没在读）
  const sq = C.makeSpeakQueue();     // 朗读队列（裁定 7：排队逐句读完）
  const echo = C.makeEchoGuard();    // 回声闸第一层：自己读出去的别再当成一句话收回来
  let speakPumping = false;          // 泵在跑（同一时刻只有一个）
  let speakFails = 0;                // 连续失败次数：三次才说话，不是每句弹一次
  let autoSpeakOff = false;          // 只关**本次会话**的自动朗读，绝不改用户的设置
  let autoAt = [];                   // 保险丝：最近自动入队的时刻
  let lastSpoken = '';               // 最后读出去的那句（端到端测试的读取点）
  // 页内麦克风（无桥宿主的退路）
  let audioCtx = null, stream = null, proc = null, srcNode = null;
  // BEL-273 方案 B（2026-11-18 过审）：麦克风权限只做行内提示，不再有独立卡 / 继续步。
  // `micPermFirstHint` 记「本页第一次在 not_determined 上点开始」——只画一行 note，
  // 同时照常发 mic-start（系统框只出现一次）。
  let micPerm = MicPerm.initial();
  let micPermPending = null;   // 旧「继续」路径的 pending；方案 B 不再写入，保留只读读数兼容
  let micPermFirstHint = false;
  let lastAsrNativeCode = '';

  // ── 原来从 DOM 读的四处，提取为模型状态（PR6c）────────────────────────────
  let noteGo = '';                        // 提示可点时去设置页的哪一处（额度 / key 停机）
  let noteMsg = '', noteErr = true;       // app-listen-note（onMicState 'sound' 与 paintClock 撤销分支要比较它的现值）；初始 err 类对齐原 DOM 的静态 className="note err"
  let speakingShow = false;               // app-listen-flip-speaking（speakOut 异步前点亮、异步后熄灭）
  let ephemeralChecked = false;           // app-listen-ephemeral（start() 在开始那一刻钉住它）
  let mySelVal = '', otherSelVal = '';    // 语言对两个下拉的受控值
  let autoSpeakVal = false;               // 自动朗读勾选框
  let subsCaptureVal = true;              // 「字幕进复习」勾选框（paintMode 的 storage 回填）
  let showShown = false;                  // 放大展示卡（renderShow/closeShow）
  // 历史卡外框（app-listen-history-wrap）原 DOM 没有 hidden 属性 —— 恒可见，start() 里那句
  // hidden=false 是空操作。视图静态渲染，不需要状态。

  // 画布：视图挂载时赋实现（listen-view.jsx），默认 no-op。
  // BEL-362 P0-3：batchView 把 open()/配置回填里连续多次 canvas.view 合并成 1 次 flushSync，
  // 消除 listen_enter / subs_enter 首帧 7–9× 同步重渲染爆发；批次外调用仍同步直达。
  let viewImpl = (_area) => {};
  let viewBatchDepth = 0;
  let viewBatchDirty = false;
  let viewBatchArea = '';
  function flushCanvasView(area) {
    if (viewBatchDepth > 0) {
      viewBatchDirty = true;
      viewBatchArea = area || viewBatchArea || 'state';
      return;
    }
    viewImpl(area);
  }
  function batchView(fn) {
    viewBatchDepth++;
    try {
      return fn();
    } finally {
      viewBatchDepth--;
      if (viewBatchDepth === 0 && viewBatchDirty) {
        const area = viewBatchArea;
        viewBatchDirty = false;
        viewBatchArea = '';
        viewImpl(area);
      }
    }
  }
  const canvas = {
    entry() {},                       // 入口卡（独立 store，不连坐主视图）
    get view() { return flushCanvasView; },
    set view(fn) { viewImpl = typeof fn === 'function' ? fn : (() => {}); },
    pipRectOn() {},                   // 视图挂载时覆盖：启/停 pip 预览矩形的几何监听
    pipRectOff() {},
  };

  const now = () => Date.now();

  // ── 设置 ──────────────────────────────────────────────────────────────────
  // 2026-09-17：不再读 stt* 四键 —— 那是说题（整段转写）的槽；对话 · 实时字幕固定走本机识别器。
  // PR9：READ_KEYS 手抄清单已删，键表 = schema 的 listen 面（含 notes×4，resolveConfig 用）。
  const READ_KEYS = SETTINGS_SCHEMA.keysFor('listen');
  // 语种识别引擎：**默认 ECAPA**（app/device-models.config.js 的 MT_DEVICE_LID，见那里的注释）。
  // 这个键是**开发开关**、刻意不进 schema（schema 的键会出现在设置界面 ⇒ 就成了用户可见改动）：
  // 不设 = ECAPA；'whisper' = 回到旧的 sherpa SLID（判词会乱跳，只作对照）。
  // lidThreshold 是 ECAPA 的 |LLR| 阈值（默认 6）；lidCpuOnly 只用于排查计算单元争用。
  // 1.21.2：thaiGrokStt 已进 SETTINGS_SCHEMA（默认 false）—— 产品 BYOK 开关。
  // LID_DEV 其余键仍是开发开关、不进 schema。Debug 可继续手灌 storage.local.thaiGrokStt
  //（与 schema 同键，OR 自然成立）；Release 商店路径只认设置页写入的 schema 值。
  const LID_DEV_KEYS = ['lidEngine', 'lidThreshold', 'lidCpuOnly', 'lidTrace', 'lidRewriteFix'];
  // 泰语 Grok Key：真源 = 本机 Keychain（AppSecureStore account=thaiGrokSttApiKey）。
  // 内存快照只在开关开时填充；绝不 console / DiagLog / 写仓库。
  // Debug OR：进程 env XAI_API_KEY、或 storage.local.thaiGrokSttApiKey（旧手灌捷径）。
  let grokVaultKey = '';
  function grokApiKey() {
    try {
      if (typeof process !== 'undefined' && process && process.env && process.env.XAI_API_KEY) {
        return String(process.env.XAI_API_KEY);
      }
    } catch (_) {}
    return grokVaultKey || '';
  }
  const TTS_CFG_KEYS = ['ttsEngine', 'ttsApiKey', 'ttsKeyOwner', 'ttsBaseUrl', 'ttsModel', 'ttsVoice', 'ttsRate', 'ttsPreferredPack', 'ttsFlagshipVoice'];
  function syncTtsFromSettings(s) {
    if (typeof LearnTTS === 'undefined' || !LearnTTS.configure || !s) return;
    try {
      LearnTTS.configure(Object.assign({}, LearnTTS.config, {
        engineId: s.ttsEngine || '',
        apiKey: s.ttsApiKey || '',
        keyOwner: s.ttsKeyOwner || '',
        baseUrl: s.ttsBaseUrl || '',
        model: s.ttsModel || '',
        voice: s.ttsVoice || '',
        rate: Number(s.ttsRate) > 0 ? Number(s.ttsRate) : 1,
        preferredPack: String(s.ttsPreferredPack || ''),
        flagshipVoice: String(s.ttsFlagshipVoice || 'Vivian'),
      }));
    } catch (_) {}
  }
  function readCfg() {
    return new Promise((resolve) => {
      chrome.storage.local.get(READ_KEYS.concat(LID_DEV_KEYS, TTS_CFG_KEYS, ['grantBalance', 'grantTail']), (s) => {
        s = s || {};
        applyGrant(s);
        syncTtsFromSettings(s);
        const tr = LearnNotes.resolveConfig(s);
        const rules = s.learnRules && typeof s.learnRules === 'object' ? s.learnRules : {};
        const B = C.baseCode;
        const sub = mode === 'subtitle';
        // 实时字幕：「对方的语言」换成「视频的语言」（subtitleVideoLang，§9.8 协议补充决定 6）
        // **读的时候就要挡掉不支持的短码**（2026-10-07 真机：`nn` 被写进 listenOtherLang 之后，
        // 每次进场都拿它去探识别器 ⇒ 整场 halt。存量坏值在这一层自愈）。
        // 「译成」（= 用户想读的语言，2026-10-07 真机反馈后定名）：**默认系统语言** ——
        // 之前跟着界面语言走，界面语言不是中文的人拿到的译文就不是「自己读得懂的那门」。
        // 只在读取时回落，不往存储播种默认值（播种了，用户以后改系统语言这一项就不会跟着动）。
        // 系统语言也要过 `langOk`：系统是 nn/cy 这类我们没有的语言时，落到英文而不是拿它去探识别器。
        const storedTarget = B(s.listenMyLang);
        if (storedTarget === 'auto') { try { chrome.storage.local.remove('listenMyLang'); } catch (_) {} }
        const sysLang = B((typeof navigator !== 'undefined' && navigator.language) || '');
        const target = langOk(storedTarget) ? storedTarget : (langOk(sysLang) ? sysLang : 'en');
        // 字幕内部沿用「myLang = 左格（视频的语言）/ otherLang = 右格（译成）」—— deviceLocales /
        // targetLangFor / lidOn 都按这个读；**存储**按设计：视频的语言 = subtitleVideoLang（缺省「自动」），
        // 译成 = listenMyLang（与对话共用「我的语言」）。#590：两格曾挂在相反的键上。
        let myLang, otherLang;
        if (sub) {
          otherLang = target;
          const v = B(s.subtitleVideoLang);
          // BEL-218：旧数据没有「点过」标记；只有显式点选过才保留存量 en，
          // 否则无标记的 en（旧 schema 默认）读时当 auto（ACCEPT-1，不写盘）。
          const picked = s.subtitleVideoLangPicked === true;
          myLang = videoLangOf(v, target, picked);
        } else {
          myLang = target;
          const storedOther = B(s.listenOtherLang);
          otherLang = langOk(storedOther) ? storedOther : 'en';
        }
        const out = {
          tr,
          // targetLang = 「译成」（对话里就是 myLang；原来直接读 uiLang）。留着这个名字是因为
          // draftFor 与端到端测试都在读它 —— 不在同一步里既改语义又改名字。
          targetLang: target,
          myLang,
          autoSpeak: !sub && s.listenAutoSpeak !== false,
          rawAutoSpeak: s.listenAutoSpeak !== false,
          subtitleCapture: s.subtitleCapture !== false,
          selMyLang: B(s.listenMyLang) || B(s.uiLang !== 'auto' ? s.uiLang : '')
            || B((typeof navigator !== 'undefined' && navigator.language) || '') || 'zh',
          selOtherLang: B(s.listenOtherLang) || 'en',
          fontScale: C.fontStep(s.subtitleFontScale, 0),
          captureOn: sub ? s.subtitleCapture !== false : s.listenCapture !== false,
          mode: sub ? 'subtitle' : 'conv',
          lidEngine: s.lidEngine === 'whisper' ? 'whisper' : 'ecapa',
          // BEL-451：去 Apple SA 后全 12 语纯自托管离线转写，保留 asrPreferredPack 供高阶大包切换。
          asrPreferredPack: String(s.asrPreferredPack || ''),
          zhAsrE1Arm: 'e1_b1',
          lidThreshold: Number(s.lidThreshold) > 0 ? Number(s.lidThreshold) : 6,
          lidCpuOnly: s.lidCpuOnly === true,
          lidTrace: s.lidTrace === true,
          lidRewriteFix: s.lidRewriteFix !== false,   // 轻量修正（L-16 关掉做方向核实）
          thaiGrokStt: s.thaiGrokStt === true,   // 产品 BYOK 开关（schema 默认 false）
          // BEL-474：端侧低音量说话人声纹分离与本机自声抑制（默认关闭，易失 RAM 聚类）。
          listenSpeakerSep: s.listenSpeakerSep === true,
          listenSelfSuppress: s.listenSelfSuppress === true,
          otherLang,
          lang: otherLang,   // 对方说的语言 = 「对方的语言」选择（进语料时的 lang）
          langs: Array.isArray(rules.langs) && rules.langs.length ? rules.langs : null,
          registry: Registry.langs(),
          label: sub ? SUBTITLE_LABEL() : SOURCE_LABEL(),
        };
        if (Registry.hostedOnly()) out.thaiGrokStt = false;
        // Key 只在开关开时再取（开关关时不碰 Keychain / 存储，STT 路径与基线同形）。
        if (out.thaiGrokStt !== true) { grokVaultKey = ''; resolve(out); return; }
        (async () => {
          let key = '';
          try {
            if (typeof AppSecureStore !== 'undefined' && AppSecureStore.get) {
              const r = await AppSecureStore.get('thaiGrokSttApiKey');
              if (r && r.present && r.value) key = String(r.value);
            }
          } catch (_) {}
          // Debug OR：旧手灌 storage.local（Release 设置页只写 Keychain，不写这项）。
          if (!key) {
            try {
              key = await new Promise((res) => {
                try {
                  chrome.storage.local.get(['thaiGrokSttApiKey'], (k) => {
                    res(k && k.thaiGrokSttApiKey ? String(k.thaiGrokSttApiKey) : '');
                  });
                } catch (_) { res(''); }
              });
            } catch (_) { key = ''; }
          }
          grokVaultKey = key || '';
          resolve(out);
        })();
      });
    });
  }
  // 本机转写（§9.6.1）是这一页**唯一**的转写路（2026-09-17 起，learning-design §9.6 门控修订）：
  // 没有云端 socket、没有引擎下拉、没有 key。桥在不在由 NativeSpeech 探过才知道。
  function deviceBridge() { return typeof NativeSpeech !== 'undefined' && NativeSpeech.available(); }
  // BEL-223：把「桥 / 探针」的原始状态报给 TelemetrySession.liveGate()，由它翻成票面
  // result。script_missing = 桥脚本不在包里；channel_missing = 脚本在、mtSpeech 通道不在。
  function bridgeState() {
    if (typeof NativeSpeech === 'undefined') return 'script_missing';
    return NativeSpeech.available() ? 'ok' : 'channel_missing';
  }
  // 五个功能面里的两个：这个页面的会话是「对话听译」还是「实时字幕」。
  function funnelSurface() { return mode === 'subtitle' ? 'live_caption' : 'listen'; }
  function gateCopyClass(result) {
    if (result === 'locale_unsupported') return 'switch_locale';
    if (result === 'os_below_min' || result === 'no_transcriber'
        || result === 'script_missing' || result === 'channel_missing') return 'need_os';
    return 'other';
  }
  // 原生 reason:'os' 不区分「低于 26」与「SpeechTranscriber.isAvailable=false」。
  // UA 能读到 iOS 主版本时 ≥26 ⇒ no_transcriber；读不到（Mac / 非 iOS UA）按
  // os_below_min 记 —— 原生桥缺字段，宁可偏保守，缺口写进 RESULT。
  function gateOsResult(probe) {
    if (probe && probe.reason === 'os') {
      try {
        const ua = String((typeof navigator !== 'undefined' && navigator.userAgent) || '');
        const m = /OS (\d+)[._]/.exec(ua);
        if (m && Number(m[1]) >= 26) return 'no_transcriber';
      } catch (_) {}
    }
    return 'os_below_min';
  }
  function gateResult(probe, ok) {
    const bridge = bridgeState();
    if (bridge !== 'ok') return bridge;
    if (ok) return 'ok';
    const r = probe || (typeof NativeSpeech !== 'undefined' ? NativeSpeech.probeResult() : null);
    const why = String((r && r.reason) || '');
    if (why === 'timeout') return 'probe_timeout';
    if (why === 'locale') return 'locale_unsupported';
    if (why === 'no-bridge') return 'channel_missing';
    if (why === 'os') return gateOsResult(r);
    return 'no_transcriber';
  }
  // BEL-223：no_transcriber 的前提就是 UA 已确认 iOS ≥26、只是识别器没开放 ——
  // 所以 os_meets_min 必须为 true；只有 os_below_min 才是系统不达标。
  // 超时 / 桥缺失（含字幕入口的 hidden）这类「不知道」的情况省略键。
  function gateOsMeetsMin(result) {
    if (result === 'no_transcriber' || result === 'ok' || result === 'locale_unsupported') return true;
    if (result === 'os_below_min') return false;
    return undefined;
  }
  // 一个 locale 一路识别器：我方 + 对方（两边一样时只开一路）。
  function deviceLocales(c) {
    // 实时字幕只开「视频的语言」一路识别器（MODES.subtitle.recognizers = 1）
    // 实时字幕：左边那格是**视频的语言**（A），右边是**译成**（B）。
    //   · 用户指了视频语言 ⇒ 只开那一路；
    //   · 「自动」（A = 'auto'）⇒ 开「上次认出来的那门（或 en）+ 译成」两路，由 LID 在两门里取，
    //     并把认出来的那门记下来（下次「自动」的候选就是它）。
    // 2026-10-07 修：以前这里用的是 `otherLang`（= 译成），而左格标的是「视频的语言」——
    // **两格是挂反的**（识别器开在译成上、译文去了视频语言）。
    if (c && c.mode === 'subtitle') {
      const a = C.baseCode(c.myLang);
      if (a && a !== 'auto') return [C.toLocale(a)];
      const guess = subGuess || 'en';
      const tg = C.baseCode(c.otherLang);
      return guess === tg ? [C.toLocale(guess)] : [C.toLocale(guess), C.toLocale(tg)];
    }
    const a = C.toLocale(c && c.myLang), b = C.toLocale(c && c.otherLang);
    return a === b ? [a] : [a, b];
  }
  // R14 ②：按语言短码找当前这一对里对应的识别器 locale（转交时要把结果喂给英文路）。
  function localeForBase(b) {
    const want = C.baseCode(b);
    if (!want || !cfg) return '';
    const list = deviceLocales(cfg);
    for (const loc of list) if (C.baseCode(loc) === want) return loc;
    return C.toLocale(want);
  }
  // 入口可用 ⇔ 原生桥报告本机识别器可用（探过 probe 之后读缓存的结果）
  function liveCapable() { return deviceBridge() && NativeSpeech.probeResult().ok; }
  // 不可用的原因只有两句、互斥：系统太旧（桥回 os / 无桥）或语言不支持（桥回 locale）。
  // 都不是配置问题 —— 所以没有「去设置里选择 →」。
  // `probe` 参数：refreshEntry 直接用**本 round 的探针结论**，不回读全局缓存（并发探针会互相覆盖）。
  function unavailableReason(probe) {
    if (!deviceBridge()) return 'os';
    const r = probe || NativeSpeech.probeResult();
    return r.ok ? '' : (r.reason === 'locale' ? 'locale' : 'os');
  }
  function needText(reason) {
    if (!reason) return '';
    return reason === 'locale'
      ? t('listen_need_locale', '本机识别器不支持这门语言 —— 换一种语言试试')
      : t('listen_need_os', '对话 · 实时字幕需要 iOS 16.4 / macOS 13.3');
  }
  let trackedNoLive = false;
  let gateRefreshSeen = false;

  // ── 首页入口（门控与播客模式同规矩：门不过入口不存在，留一条去设置的路）──────
  // 入口在登录前后两个首页上都有（对话不依赖账号：语料写本机，§9.6），同一门控。
  const ENTRY_SUFFIXES = ['', '2'];
  // 入口卡的**数据**（entryView），视图按它渲染。键按 sfx 分存。
  const entryState = { '': null, '2': null };
  let firstEntryP = null;
  // BEL-444: 首页揭屏前等待冷启首轮 refreshEntry（复用已在飞的 firstEntryP，零重复探针/遥测，
  // 且设上限超时防止原生桥异常拖死冷启），避免 #app-listen-entry / #app-subs-entry 晚 0.3–0.5s 异步插入推挤下方复习卡。
  function readyEntry(timeoutMs) {
    if (entryState[''] && subsEntryState['']) return Promise.resolve();
    const p = firstEntryP || (firstEntryP = refreshEntry());
    const ms = Number(timeoutMs) > 0 ? Number(timeoutMs) : 1200;
    let timer = 0;
    return Promise.race([
      Promise.resolve(p).catch(() => {}),
      new Promise((res) => { timer = setTimeout(res, ms); }),
    ]).finally(() => { if (timer) clearTimeout(timer); });
  }
  async function refreshEntry() {
    let ok = false;
    let probe = null;
    let locales = [];
    const firstRefresh = !gateRefreshSeen;
    gateRefreshSeen = true;
    // BEL-269：探针说「识别器可用」只代表硬件/系统这一层；包没下完时入口仍不可用。
    // 与探针分开读，避免把「包缺」误记成 no_live / locale_unsupported 的遥测结果。
    const packsPending = await PackPending.readPacksPending();
    try {
      const c = await readCfg();
      locales = deviceLocales(c);
      // 先探桥（旧系统 / 语言不支持 / 资产缺失都在这里得到具名答案），再判门。
      // **用 probe() 的返回值**，不 `probeResult()` 回读全局：并发探针（首启包屏的逐门探针）
      // 会把全局结论换成别的 round 的（第 4 轮问题 1/4）。
      probe = deviceBridge() ? await NativeSpeech.probe(locales) : null;
      ok = deviceBridge() && !!(probe && probe.ok);
      // BEL-362 P0-3：已知语言包全部装好时顺手同步 prep.assets，避免重进对话页再发一轮重复探针。
      if (packsPending) {
        prep.probed = false;
      } else if (ok && FirstRun.asrInstalled(probe)) {
        for (const loc of locales) {
          const code = FirstRun.baseCode(loc);
          if (code) prep.assets.asr[code] = true;
        }
        try {
          if (NativeSpeech.lidResult && NativeSpeech.lidResult() && NativeSpeech.lidResult().ok) prep.assets.lid = true;
        } catch (_) {}
        try {
          if (NativeSpeech.vadResult && NativeSpeech.vadResult() && NativeSpeech.vadResult().ok) prep.assets.vad = true;
        } catch (_) {}
      }
    } catch (_) { ok = false; }
    try { canvas.view('langs'); } catch (_) {}   // 探到支持的语种清单 ⇒ 下拉只列支持的
    // 探针没落定（超时）**不是**「不可用」：保留上一次入口状态，别把已就绪的入口灰掉。
    const reusedPrior = !!(probe && (probe.stale || (probe.reason === 'timeout' && entryState[''])));
    // BEL-223 live_gate：首页入口判定（先桥后探针）。探测成功也记 result:'ok'；
    // 失败原因拆分以这里为准，asr_entry.result:'no_live' 暂时继续记。
    const gateRes = gateResult(probe, ok);
    try {
      TelemetrySession.liveGate({
        surface: 'listen',
        ok,
        bridgeState: bridgeState(),
        probeReason: probe && probe.reason,
        result: gateRes,
        osMeetsMin: gateOsMeetsMin(gateRes),
        probeLocale: locales[0],
        reasonCopyClass: gateCopyClass(gateRes),
        firstRefresh,
        reusedPriorState: reusedPrior,
      });
    } catch (_) {}
    // 超时保留上一次入口状态，但包未就绪是硬事实 —— 它不能沿用「上次可用」。
    if (!packsPending && probe && probe.reason === 'timeout' && entryState['']) return;
    const reason = ok ? '' : unavailableReason(probe);
    const packsGate = PackPending.packsEntryGate(packsPending, ok);
    const packWhy = t('packs_pending_why', '语言包未就绪 —— 先去「语言包」页下载');
    const entryAvailable = packsGate.available;
    // 门没过：入口**灰掉 + 一句原因**（用户 09-07 裁定 A），而不是消失 —— 灰掉更容易被发现，
    // 也回答了「这个按钮为什么不能用」。播客模式仍按它自己的规矩（门不过不存在）。
    // 2026-09-17 起原因只有两句（系统 / 语言），都不是配置问题 ⇒ 「去设置里选择 →」常藏。
    // asr_entry{no_live}（telemetry §3.3.3）：含义改为「本机识别器不可用」，每次启动记一次。
    // 包未就绪同样意味着「听译入口不可用」：沿用同一个既有 asr_entry/no_live，
    // 这样「没包也进来」在没有 app_open 屏序枚举的宿主上也是可观测的（无新事件/枚举）。
    if ((!ok || packsPending) && !trackedNoLive) {
      trackedNoLive = true;
      try { if (typeof MTTelemetry !== 'undefined') MTTelemetry.track('asr_entry', { surface: 'app_home', result: 'no_live' }); } catch (_) {}
      // BEL-342：回执资格快照 —— 设备不可用 vs 仅包未就绪要分开（工作流 2 只吃前者）。
      try {
        TelemetrySession.noteHomeNoLive({
          deviceUnavailable: !ok,
          packsPending: !!packsPending,
        });
      } catch (_) {}
    }
    // 写序同原文的 DOM 写序：refreshEntry **先**写对话行，refreshSubtitleEntry 在里面读它
    // 刚写的文案做「合成一句」比对 —— 所以这里先落 listen 数据，再 await 字幕行，最后统一 bump。
    // 形状与 subsEntryState 平齐（entryView 原样转发）：对话行的 ok 也要在顶层 ——
    // 隐私句的 hidden=!ok 由它驱动。此前误包了一层 listen:{}，视图读到的全是 undefined。
    for (const sfx of ENTRY_SUFFIXES) {
      entryState[sfx] = {
        ok,
        hidden: false, disabled: !entryAvailable,
        // 说明位也换成「包未就绪」：卡上的灰态与下面那行原因必须说同一件事，
        // 否则用户会以为点了就能用（或去系统设置里找一个不存在的开关）。
        hint: packsPending
          ? packWhy
          : t('listen_entry_short', '对方说，你看中文；按住或点一下「说中文」，译给对方'),
        privacy: t('listen_entry_privacy_device', '本机转写，边说边出字；整句定稿后接上你自己配置的翻译引擎。'),
        needShown: !entryAvailable,          // 原 need.hidden = ok
        why: packsPending ? packWhy : (ok ? '' : needText(reason)),
      };
    }
    await refreshSubtitleEntry(ok, reason, {
      probe, locales, firstRefresh, reusedPrior, packsPending,
    });
    canvas.entry();
  }

  // 实时字幕入口（learning-design §9.8 + 协议补充决定 3）：原生不回 audio-caps ⇒ 整行不显示（老壳）；
  // 回了就按 ListenCore.entryGate 的顺序给灰态原因（本机识别器不可用 → Mac 系统声音版本）。
  const subsEntryState = { '': null, '2': null };
  async function refreshSubtitleEntry(ok, deviceReason, gateCtx) {
    let caps = null;
    try { caps = bridged() ? await NativeAudio.capsProbe(1500) : null; } catch (_) { caps = null; }
    const reason = C.entryGate({ caps, deviceOk: ok, deviceReason });
    subsReason = reason;
    // BEL-223 live_gate：实时字幕入口是首页第二道闸，与对话入口分开记 surface。
    // entryGate 的顺序（本机识别器 → Mac 系统声音）保持不动，只在结论处翻译成票面 result。
    const ctx = gateCtx || {};
    let subResult;
    if (bridgeState() !== 'ok') subResult = bridgeState();
    else if (reason === '') subResult = 'ok';
    else if (reason === 'locale') subResult = 'locale_unsupported';
    else if (reason === 'hidden') subResult = 'channel_missing';
    // 'device-os' / 'os'：与对话入口同一套 UA 判断，iOS ≥26 而识别器没开放也是
    // no_transcriber（界面同样只说「需要 iOS 26」，os_meets_min 不能记反）。
    else subResult = gateOsResult(ctx.probe);
    const subCopy = gateCopyClass(subResult);
    try {
      TelemetrySession.liveGate({
        surface: 'live_caption',
        ok: subResult === 'ok',
        bridgeState: bridgeState(),
        probeReason: ctx.probe && ctx.probe.reason,
        result: subResult,
        osMeetsMin: gateOsMeetsMin(subResult),
        probeLocale: ctx.locales && ctx.locales[0],
        reasonCopyClass: subCopy,
        firstRefresh: ctx.firstRefresh,
        reusedPriorState: ctx.reusedPrior,
      });
    } catch (_) {}
    const ctxPacks = !!(gateCtx && gateCtx.packsPending);
    const packWhy = t('packs_pending_why', '语言包未就绪 —— 先去「语言包」页下载');
    for (const sfx of ENTRY_SUFFIXES) {
      const subs = {
        // 包没齐时即便原生没回 audio-caps 也要留一行灰卡 + 原因（而不是整行消失）。
        hidden: reason === 'hidden' && !ctxPacks,
        disabled: !!reason || ctxPacks,
        hint: ctxPacks
          ? packWhy
          : t('subtitle_entry_hint', '给正在播放的视频、直播、会议配双语字幕'),
        needShown: false, needWhy: '',
        // 没有任何一种灰态是「去设置」能解决的（系统版本 / 语言）—— 不给一个点了也没用的按钮
      };
      if (ctxPacks) {
        subs.needShown = true;
        subs.needWhy = packWhy;
      } else if (reason && reason !== 'hidden') {
        subs.needShown = true;
        // 2026-09-29 清理（1.19.0）：删掉了「系统声音字幕需要 macOS 14.4 或更新」那句 ——
        // 2026-09-17 §9.6 修订后实时转写只走设备内置识别器（iOS/macOS 26 下限），而 26 ≥ 14.4，
        // 所以 caps.system='os' 只可能出现在 deviceOk=false 的机器上，那时 entryGate 先回
        // 'device-os'，这里显示的已经是 needText('os') 那句**真**的「需要 iOS 26 / macOS 26」。
        // 万一未来哪条路真把 'os' 送进来（deviceOk=true 而 caps 却说 'os'），也落同一句，
        // 不再有第二份版本号要维护。
        subs.needWhy = needText(reason === 'locale' ? 'locale' : 'os');
      }
      // 两个入口因同一个原因灰掉时（例：旧系统上选了设备内置转写），首页只说一次 —— 同一句连写两遍像出错了
      // （用户 2026-09-15 裁定「合成一句」）。留对话那一行：它在上面，「去设置里选择 →」去的是同一个地方。
      // 原代码比对的是 refreshEntry 刚写上 DOM 的 listen 行文案；entryState 里躺的就是同一份
      // 数据（listen.needShown = !ok，why = needText(listenReason)），直接比字符串。
      // 包未就绪是例外：两张卡都不能用，各自的原因都要看得见（且与横幅同一句）。
      const listen = entryState[sfx];
      if (!ctxPacks && subs.needShown && listen && listen.needShown && listen.why === subs.needWhy) {
        subs.needShown = false;
      }
      subsEntryState[sfx] = subs;
    }
  }

  // ── 翻译结果泵的停机（n26-session）────────────────────────────────────────
  // 听译和实时字幕共用这一闸：credit_exhausted / grant_unavailable /
  // model_not_allowed / auth 一次即停；timeout 连续 5 次才停；http / network / 429
  // 只留在行上。停的是翻译请求，不是麦克风（phase 不动）。
  let trHalt = createHalt();
  let creditHaltMeta = null;
  let grantBalance = null;
  let grantOn = false;
  let openSettingsFn = null;
  function n26Region() {
    try { return Registry.flavor() === 'china' ? 'cn' : 'global'; }
    catch (_) { return 'global'; }
  }
  function applyGrant(s) {
    grantBalance = (s && s.grantBalance && typeof s.grantBalance === 'object') ? s.grantBalance : null;
    try {
      grantOn = typeof LearnGrant !== 'undefined' && typeof LearnGrant.activeIn === 'function'
        ? !!LearnGrant.activeIn(s || {}, 'chat') : false;
    } catch (_) { grantOn = false; }
  }
  function haltErr() {
    const e = new Error('n26-halt');
    e.code = trHalt.code || 'unknown';
    e.halted = true;
    return e;
  }
  function n26Opts() {
    return { t, region: n26Region(), grantBalance, hostedOnly: Registry.hostedOnly() };
  }
  function haltRowNote() {
    if (!trHalt.blocksPump()) return '';
    return failSurface(trHalt.code, n26Opts()).rowNote || '';
  }
  function markPumpBlocked(row) {
    if (!row) return;
    row.trBusy = false;
    row.tr = '';
    row.trErr = true;
    row.trTemp = false;
    canvas.view('history');
    subFinal(row);
  }
  // BEL-555：额度耗尽（credit_exhausted）后在设置页充值（订阅/加量包）或跨端刷新回来时，
  // apiKey（bmg_ 令牌）与 provider（grant）不变；只要收到非 stale 的有效正余额，立即解泵、
  // 收起停机卡并重试此前失败行。防误清：若 402 时本机缓存还留着停机前旧正余额，要求新快照
  // 时间戳严格更新（at > balAt）或有效余量严格增加，避免旧缓存 / 离线 stale 误解除停机。
  function maybeClearCreditHalt(bal) {
    if (!trHalt.blocksPump() || trHalt.code !== 'credit_exhausted') return false;
    if (!grantOn) return false;
    if (!hasRemainingQuota(bal)) return false;
    const nextRem = effectiveRemainingUsd(bal);
    if (creditHaltMeta && creditHaltMeta.balRemainingUsd > 0) {
      const nextAt = Number(bal && bal.at) || 0;
      if (!(nextAt > creditHaltMeta.balAt) && !(nextRem > creditHaltMeta.balRemainingUsd)) {
        return false;
      }
    }
    trHalt.retry();
    creditHaltMeta = null;
    if (noteGo === 'grant-card') note('');
    const rows = session ? session.rows.filter((r) => r.trErr && !r.tr) : [];
    batchView(() => {
      canvas.view('history');
      canvas.view('meter');
      canvas.view('state');
    });
    for (const row of rows) retranslate(row, true);
    return true;
  }
  // 本代际的失败才进闸。旧会话的迟到回执不能把新一场停掉。
  function notePumpFailure(err, myGen) {
    if (myGen != null && myGen !== gen) return trHalt.blocksPump();
    const wasHalted = trHalt.blocksPump();
    const snap = trHalt.noteFailure(err);
    if (snap.halted) {
      if (!wasHalted && snap.code === 'credit_exhausted') {
        creditHaltMeta = {
          at: now(),
          balAt: Number(grantBalance && grantBalance.at) || 0,
          balRemainingUsd: effectiveRemainingUsd(grantBalance),
        };
      }
      canvas.view('history');
    }
    return snap.halted;
  }
  function notePumpSuccess(myGen) {
    if (myGen != null && myGen !== gen) return;
    if (!trHalt.blocksPump()) trHalt.noteSuccess();
  }

  // ── 翻译 ──────────────────────────────────────────────────────────────────
  // errOut：定稿行的调用方传一个空对象进来接住错误（遥测要它的 code）；半句的增量翻译不传 ——
  // 半句失败没有界面后果，也不记。
  function staleAccountError() {
    const e = new Error('stale-account');
    e.code = 'stale_account';
    return e;
  }
  async function translate(text, toLang, errOut, myGen) {
    // BEL-230 Q1：捕获账号代际 + cfg 快照。之后所有 await 回来都要再比一次 ——
    // 换号后 cfg 已置空，绝不能再用旧账号的 cfg.tr.apiKey 发请求或接结果。
    const myEpoch = acctEpoch;
    const c = cfg;
    if (!c || !c.tr || !c.tr.provider || !c.tr.apiKey) return '';
    if (myEpoch !== acctEpoch) return '';
    if (trHalt.blocksPump()) {
      if (errOut) errOut.err = haltErr();
      return '';
    }
    if (!String(text || '').trim()) return '';
    noteTranslateStart();
    // 计数（P-06 / P-07 的判据是**翻译请求 0 次**）：没出声、或被暂停/结束点掉的那一句，
    // 一行都不该落、一次翻译都不该发 —— 光看界面「没出行」分不清是没发还是发了没回来。
    translateCalls++;
    try {
      const out = await TranslationAPI.translate(text, toLang, TranslationAPI.resolveProvider(c.tr.provider), c.tr.apiKey, c.tr.baseUrl || '', c.tr.model || '',
        { surface: funnelSurface(), kind: 'subtitle', telemetry: true });
      if (myEpoch !== acctEpoch) return '';
      if (out) notePumpSuccess(myGen);
      return out;
    } catch (e) {
      if (myEpoch === acctEpoch) notePumpFailure(e, myGen);
      if (errOut) errOut.err = e;
      return '';
    }
  }

  // ── 用量事件（docs/telemetry-design.md §3.3 裁定 1、§3.4 裁定 A）────────────────
  // App 的听译 / 实时字幕出译文 ⇒ translate_ok{kind:'subtitle'}：`host='app'` 已经把它与网页
  // 视频字幕分开，不新增 kind。与网页侧同义 —— **每个会话一次**（第一句定稿译文落地），
  // 不是每句一条。这条 09-16 就裁定了，却只进了文档没进代码：1.12.x 有 7 台开始了听译，
  // 译文事件 0 条（§3.4）。
  //
  // 失败同理：每个会话、每个 code 至多一条 —— 一场里三十句全 401 是一件事，不是三十件
  // （网页侧一段一条，5 天里 308 条 401 来自同一台机器，§3.1）。只记**请求真的失败**：
  // 没配引擎（没有 err）不是一次失败的翻译，那是 asr_entry / engine_set 回答的问题。
  // 没有原文、没有地址 —— 只有引擎 id、错误码、状态码、通路。
  function tmProvider() { return String((cfg && cfg.tr && cfg.tr.provider) || ''); }
  function tmId(v) { return /^[a-z0-9_-]{1,32}$/.test(String(v || '')) ? String(v) : ''; }
  // 可选属性：对不上 id 型就整键省略。多一个非法值会让白名单把整条事件丢掉。
  function funnelProps() {
    const p = {};
    const eng = tmId(tmProvider());
    if (eng) p.engine = eng;
    if (cfg) {
      const a = String(C.baseCode(cfg.myLang) || '');
      const b = String(C.baseCode(cfg.otherLang) || '');
      const pair = tmId(a && b ? a + '-' + b : '');
      if (pair) p.locale_pair = pair;
    }
    return p;
  }
  function track(name, props) {
    try { if (typeof MTTelemetry !== 'undefined') MTTelemetry.track(name, props || {}); } catch (_) {}
  }
  // 听译救援旁证：没有口播脚本时，现网遥测不能单独证明「前缀当时确实被定稿丢掉」；
  // 它只能证明「真句首标点定稿 +（可选）partial 在/不在 + before 空/非空 + 有无 rescue-* + 其它收句路径旁证」。
  function resetRescueObs() {
    rescueObs = makeListenRescueObs({
      track: (name, props) => track(name, props),
      getSurface: () => funnelSurface(),
      getLocalePair: () => {
        try {
          const p = funnelProps();
          return p.locale_pair || '';
        } catch (_) { return ''; }
      },
      enabled: () => {
        try {
          if (typeof MTTelemetry === 'undefined' || !MTTelemetry) return false;
          if (typeof MTTelemetry.enabled === 'function') return !!MTTelemetry.enabled();
          return true;
        } catch (_) { return false; }
      },
    });
  }
  function flushRescueObs() {
    try {
      if (!rescueObs) return;
      // 默认 t0 旁证：多片 en final 且出行行数更少 ⇒ 合并旁证；判不清保持 unknown（不得编造 yes）
      try {
        const snap = rescueObs.snapshot && rescueObs.snapshot();
        if (snap && snap.enFinalPieces >= 2 && session && Array.isArray(session.rows)) {
          const enRows = session.rows.filter((r) => C.baseCode(r.locale || r.lang) === 'en' || (!r.locale && r.who === 'them')).length;
          // 粗判：行数明显少于片数才记 yes；否则 unknown（N7 注释：yes ≠ 救援已证明）
          if (enRows > 0 && enRows < snap.enFinalPieces) rescueObs.noteJoinSignal('yes');
          else rescueObs.noteJoinSignal('unknown');
        }
      } catch (_) {}
      rescueObs.flush();
    } catch (_) {}
  }
  // asr_fail.fail_reason：短枚举。系统长文（NSError 描述）一律收成 capture，不进事件。
  function asrFailReason(reason, why) {
    const w = String(why || '');
    if (reason === 'denied') return 'permission';
    if (reason === 'headphones' || reason === 'locked' || reason === 'interrupted') return 'interrupted';
    if (reason === 'socket' || reason === 'device') {
      if (w === 'locale') return 'locale';
      if (w === 'assets') return 'assets';
      if (w === 'locales') return 'quota';
      if (w === 'os') return 'os';
      return reason === 'socket' ? 'socket' : 'device';
    }
    if (reason === 'os') return 'os';
    if (reason === 'assets') return w === 'timeout' ? 'timeout' : 'assets';
    if (reason === 'failed') {
      if (w === 'os') return 'os';
      if (w === 'timeout') return 'timeout';
      return 'capture';
    }
    return 'other';
  }
  // ── BEL-273：麦克风权限门 + 采集链 native_code ──────────────────────────────
  // 原生只送有界的 `domain:code`（AVFoundation / NSOSStatus / AVAudioSession /
  // AVAudioEngine / NSURLError），JS 侧把它归一成遥测契约的短码：
  //   AVFoundationErrorDomain → avf_<code>   NSOSStatusErrorDomain → os_<code>
  //   AVAudioSession          → session_<code>  AVAudioEngine       → engine_<code>
  //   NSURLErrorDomain        → url_<code>    denied/interrupted   → denied/interrupted
  // 未知域折成 other；长文/带空白/引号的原始 NSError 描述一律不收。输出只允许
  // /^[a-z0-9_-]{1,32}$/，因此原始 domain/description/用户内容不会进事件。
  const NATIVE_CODE_RE = /^(?:(?:avf|os|session|engine|url)_[a-z0-9_]{1,28}|denied|interrupted|other|unknown)$/;
  const NATIVE_DOMAIN_PREFIX = [
    ['avfoundation', 'avf'],
    ['nsosstatus', 'os'],
    ['avaudiosession', 'session'],
    ['avaudioengine', 'engine'],
    ['nsurlerror', 'url'],
  ];
  function sanitizeNativePart(v) {
    return String(v || '').toLowerCase().replace(/[^a-z0-9_]/g, '');
  }
  // 幂等：已经归一化过的码（noteAsrFail 会再收一次）原样通过。
  function normalizeNativeCode(v) {
    const s = String(v || '').trim();
    if (!s || s.length > 96 || /[\s"'\u201c\u201d]/.test(s)) return '';   // 老壳 NSError 长文
    if (NATIVE_CODE_RE.test(s)) return s.length <= 32 ? s : '';
    const at = s.indexOf(':');
    if (at < 0) return '';                    // 裸 reason（native/input-format…）不是 code
    const domain = s.slice(0, at).toLowerCase();
    const rawCode = s.slice(at + 1);
    if (/^denied$|permission|not[-_ ]?determined|restricted/.test(domain)) return 'denied';
    if (/^interrupted$|interruption/.test(domain)) return 'interrupted';
    let prefix = '';
    for (const pair of NATIVE_DOMAIN_PREFIX) {
      if (domain.indexOf(pair[0]) >= 0) { prefix = pair[1]; break; }
    }
    if (!prefix) return 'other';              // 未知 domain：分类，但不带原文
    const code = sanitizeNativePart(rawCode).replace(/^_+|_+$/g, '').slice(0, 32 - prefix.length - 1);
    return code ? prefix + '_' + code : prefix + '_unknown';
  }
  // 原生 reason 若还是老壳的 NSError 长文，只保留已知短码，其余折成 'native'。
  function captureReason(reason, nativeCode) {
    const code = normalizeNativeCode(nativeCode) || normalizeNativeCode(reason);
    if (code) return code;
    const r = String(reason || '');
    return /^(os|timeout|input-format|converter|native|system)$/.test(r) ? r : 'native';
  }
  function noteAsrNativeCode(code) {
    const c = normalizeNativeCode(code);
    if (!c) return '';
    lastAsrNativeCode = c;
    if (session) session.nativeCode = c;
    return c;
  }
  // 实时字幕在 Mac 上听的是系统声音（屏幕与系统录音），不是麦克风 —— 麦克风门不能拦它。
  // iPhone 的字幕仍然走麦克风（caps 报 system:'unsupported'），照常预检。
  function micPermRequired() {
    if (mode !== 'subtitle') return true;
    try { return C.captureSource(NativeAudio.audioCaps()) !== 'system'; } catch (_) { return true; }
  }
  function micPermEnter() {
    // Mac 字幕听的是系统声音，不是麦克风：不预检、不画任何麦克风提示。
    if (!micPermRequired()) {
      micPerm = Object.assign({}, micPerm, { gate: '' });
      micPermFirstHint = false;
      canvas.view('state');
      return;
    }
    micPerm = MicPerm.enter(micPerm, micPerm.state);
    micPermFirstHint = false;   // 本页还没点过开始
    // 进听译页就读一次真实状态，不弹框（BEL-273；老壳不认这条就保持 unknown）。
    if (bridged() && NativeAudio.micPermRead) { try { NativeAudio.micPermRead(); } catch (_) {} }
    canvas.view('state');
  }
  function micPermObserve(state) {
    if (!MicPerm.norm(state)) return;
    micPerm = MicPerm.observe(micPerm, state);
    // 授权 / 拒绝 / 系统框已出：first-hint 的使命结束（waiting 由按钮/行内 note 接管）。
    if (micPerm.state !== 'not_determined') micPermFirstHint = false;
    canvas.view('state');
  }
  // 返回 true = 可以开麦。
  // 方案 B：not_determined **放行**（并标记本页画 first-hint，与 #701「先解释再继续」相反）；
  // prompted / denied / restricted 挡住开麦；granted / unknown / 无需麦克风放行且不画提示。
  function micPermCanStart(intent) {
    if (!micPermRequired()) { micPermFirstHint = false; return true; }
    const st = micPerm.state;
    if (st === 'denied' || st === 'restricted') { micPermFirstHint = false; return false; }
    if (st === 'prompted') { micPermFirstHint = false; return false; }
    if (st === 'not_determined') {
      micPermFirstHint = true;
      canvas.view('state');
      return true;
    }
    micPermFirstHint = false;
    return true;
  }
  // 返回本页要画的行内权限视图。`kind`:
  //   'hint'   第一次点开始（not_determined）—— 一行 note，同时已发 mic-start
  //   'waiting'系统框在飞（prompted）—— 字幕页由按钮文案承载；PTT 页画在双键上方
  //   'denied' denied / restricted —— 一行 fail + 文本链「去设置」
  // 没有要画的就 shown:false。独立权限卡（permView）恒不显示，这里也不是卡。
  function permInlineView() {
    const empty = { shown: false, kind: '', hint: '', link: '' };
    if (!micPermRequired()) return empty;
    const st = micPerm.state;
    if (st === 'denied' || st === 'restricted') {
      return {
        shown: true,
        kind: 'denied',
        hint: t('listen_perm_denied_inline', '麦克风权限未开启。到系统设置打开麦克风，回来点开始即可。'),
        link: t('listen_perm_open_settings', '去设置'),
      };
    }
    if (st === 'prompted') {
      return {
        shown: true,
        kind: 'waiting',
        hint: t('listen_perm_waiting', '等待系统授权…'),
        link: '',
      };
    }
    if (st === 'not_determined' && micPermFirstHint) {
      return {
        shown: true,
        kind: 'hint',
        hint: t('listen_perm_first_hint', '第一次开始会弹出麦克风授权，点「允许」即可。'),
        link: '',
      };
    }
    return empty;
  }
  function permView() {
    // 方案 B：永远没有独立权限卡。保留这个 getter 只为旧接线与「必须恒 false」的断言。
    return { shown: false, gate: '', title: '', next: '', primary: null, secondary: null };
  }
  // 文本链「去设置」：只走原生设置深链；回来由 visibilitychange 自动 micPermRead。
  function permOpenSettings() {
    micPerm = MicPerm.openSettings(micPerm);
    try {
      if (typeof NativeAudio !== 'undefined' && NativeAudio.micPermOpenSettings) NativeAudio.micPermOpenSettings();
    } catch (_) {}
    canvas.view('state');
  }
  // 「继续 / 重试」主路径已废：permAct 只保留设置深链一种动作，其它一律不动。
  function permAct(which) {
    if (which === 'settings') permOpenSettings();
  }

  const permSeen = {};
  function trackPerm(state, kind) {
    const k = kind === 'system' ? 'system' : 'mic';
    if (['prompted', 'granted', 'denied', 'restricted', 'not_determined'].indexOf(state) < 0) return;
    // BEL-223：去重键带上功能面 —— 否则开机时先记了 listen 的 granted，进实时字幕页
    // 同状态就被吞掉，live_caption 这一面永远没有权限读数。同一面内仍按 kind+状态去重。
    const surface = funnelSurface();
    const sk = k + ':' + surface;
    if (permSeen[sk] === state) return;
    permSeen[sk] = state;
    track('mic_permission', Object.assign({ permission_state: state, kind: k, surface }, funnelProps()));
  }
  function noteAsrStart() {
    if (!session || session.asrStartSent) return;
    session.asrStartSent = true;
    // BEL-223：真正开始本机识别的这一刻，带可区分的功能面。
    track('asr_start', Object.assign({ surface: funnelSurface() }, funnelProps()));
  }
  function noteAsrFail(reason, why) {
    if (!session || session.asrFailSent || reason === 'socket-retry') return;
    const fail_reason = asrFailReason(reason, why);
    if (!tmId(fail_reason)) return;
    noteAsrStart();
    session.asrFailSent = true;
    const props = Object.assign({ fail_reason }, funnelProps());
    // BEL-273：只有采集链失败带 native_code；permission/interrupted/socket 等不带。
    // 码已在 noteAsrNativeCode 归一过，这里再收一次，保证发出的一定过 'id' 型。
    if (fail_reason === 'capture') {
      const code = normalizeNativeCode((session && session.nativeCode) || lastAsrNativeCode);
      if (code) props.native_code = code;
    }
    track('asr_fail', props);
  }
  function noteTranslateStart() {
    if (!session || session.tmStart) return;
    session.tmStart = true;
    // BEL-290：与页面翻译的 kind:'page' 对齐，App 侧补 kind 与功能面。
    // engine / locale_pair 仍由 funnelProps() 在合法时带上。
    track('translate_start', Object.assign({ kind: 'subtitle', surface: funnelSurface() }, funnelProps()));
  }
  function tmOk() {
    if (!session || session.tmOk) return;
    session.tmOk = true;
    try {
      if (typeof MTTelemetry !== 'undefined') {
        // BEL-223：kind 保留（老口径），surface 是新分析口径 —— 两个都发。
        MTTelemetry.track('translate_ok', { provider: tmProvider(), kind: 'subtitle', surface: funnelSurface() });
      }
    } catch (_) {}
    // BEL-342：首次 translate_ok 后停掉陪跑（stopped_after_ok），本安装不再出示。
    try { GrantFirstValue.onTranslateOk(funnelSurface()); } catch (_) {}
  }
  function tmFail(e) {
    if (!session || !e) return;
    const code = typeof e.code === 'string' ? e.code : 'network';
    session.tmFailed = session.tmFailed || {};
    if (session.tmFailed[code]) return;
    session.tmFailed[code] = true;
    try {
      if (typeof MTTelemetry !== 'undefined') {
        const fail = {
          provider: tmProvider(), kind: 'subtitle', code,
          ...(Number.isInteger(e.status) ? { status: e.status } : {}),
          route: e.route === 'proxy' ? 'proxy' : (e.route === 'direct' ? 'direct' : ''),
        };
        // §3.11 A：这里原来发的是**会话时长**（now - startedAt），把 p50 拉成 962 秒。
        // 只发 apiFetch 挂上来的本次请求耗时；没有就不发，绝不补 0。
        if (Number.isInteger(e.ms)) fail.ms = e.ms;
        MTTelemetry.track('translate_fail', fail);
      }
    } catch (_) {}
  }
  // 方向的唯一来源：我说的译成对方的语言，对方说的译成我的语言。换语言（↔）之后同一行
  // 会换一个方向重译，所以它必须**按 row.who 现算**，不能记在行上。
  function targetLangFor(row) {
    // 实时字幕是**单向**的（没有「我」这一侧）：视频的话 → 译成（右格）。
    if (cfg && cfg.mode === 'subtitle') return cfg.otherLang;
    // 听译是两门**对称**互译：听到 A 译 B、听到 B 译 A —— 行归属（who）本来就是「这一路是 A 还是 B」。
    return row.who === 'me' ? cfg.otherLang : cfg.myLang;
  }

  // 一行的译文：失败要留下「译文失败 · 重试」，不是永远的 ⏳（silent-failures-need-visible-exit）
  async function translateRow(row, toLang, quiet) {
    if (trHalt.blocksPump()) { row.trErr = true; row.trBusy = false; canvas.view('history'); return; }
    const myGen = gen;
    const myEpoch = acctEpoch;
    const dst = toLang == null ? targetLangFor(row) : toLang;
    // BEL-346 (A-44 / UX-13): 实时字幕源语言与「译成」同语言时直接单行直出，不发无意义同语言翻译、不回显双份原文。
    if (cfg && cfg.mode === 'subtitle') {
      const src = subSrcLang(row);
      if (src && dst && C.baseCode(src) === C.baseCode(dst)) {
        row.sameLang = true; row.trBusy = false; row.trTemp = false; row.tr = ''; row.trErr = false;
        canvas.view('history'); paintNowPlaying(); if (showRid === row.rid) canvas.view('show');
        subFinal(row);
        return;
      }
    }
    row.sameLang = false;
    row.trErr = false; row.trBusy = true; canvas.view('history');
    const t0 = now();
    const eo = {};
    const tr = await translate(row.text, dst, eo, myGen);
    // BEL-230 Q1：账号变了 ⇒ 这行属于上一账号，迟到译文丢掉（并把忙态收掉，
    // 免得旧行永远转圈）。
    if (myGen !== gen || myEpoch !== acctEpoch) { row.trBusy = false; canvas.view('history'); return; }
    if (row.lat) row.lat.pass = now() - t0;
    row.trBusy = false; row.tr = tr || ''; row.trErr = !tr;
    if (row.tr) tmOk(); else if (!(eo.err && eo.err.halted)) tmFail(eo.err);
    canvas.view('history'); paintNowPlaying(); if (showRid === row.rid) canvas.view('show');
    subFinal(row);
    if (row.tr) { maybeWrite(row); if (!quiet) autoSpeak(row); }
  }

  // 本机路（§9.6.1）：每句一次远程「修正 + 翻译」。原始句先上屏（row.raw），修正稿回来换成 row.text，
  // 语料写修正文；修正不过接受门就只取译文。失败与 translateRow 同形：留「译文失败 · 重试」。
  function langName(code) {
    const c = String(code || '');
    const n = (TranslationAPI.LANG_NAMES || {})[c] || (TranslationAPI.LANG_NAMES || {})[c.split('-')[0]];
    return n || langLabel(c) || c;
  }
  function subSrcLang(row) {
    const a = C.baseCode(cfg && cfg.myLang);
    if (a && a !== 'auto') return a;
    const byRec = C.baseCode(row && row.srcLocale);
    if (byRec) return byRec;
    return lidLang && lidLang !== C.baseCode(cfg && cfg.otherLang) ? lidLang : '';
  }
  async function passRow(row, quiet) {
    if (trHalt.blocksPump()) { row.trErr = true; row.trBusy = false; canvas.view('history'); return; }
    // BEL-230 Q1：cfg 快照 + 账号代际。cfg 在 start() 读一次；换号后它已被置空，
    // 这里不能再回读旧快照。
    const c = cfg;
    const myEpoch = acctEpoch;
    if (!c || !c.tr || !c.tr.provider || !c.tr.apiKey) { row.trErr = true; row.trBusy = false; canvas.view('history'); return; }
    if (trHalt.blocksPump()) { markPumpBlocked(row); return; }
    const myGen = gen;
    row.trErr = false; row.trBusy = true; canvas.view('history');
    // 字幕：源语言是**视频的语言**（左格），「自动」时取这句识别器那一路的语言。#590 之前这里
    // 取的是 otherLang（= 译成）⇒ 提示写成「一句中文转写 … 译成中文」，英文被原样当译文留下。
    const srcLang = c.mode === 'subtitle' ? subSrcLang(row) : row.who === 'me' ? c.myLang : c.otherLang;
    const dstLang = targetLangFor(row);
    // BEL-346 (A-44 / UX-13): 「自动」字幕听到本身已是目标语言（如中文视频配「译成：中文」）时，
    // 不发同语言 LLM 翻译，直接单行呈现原文（不出现同语双行回显、也不误翻成英文）。
    if (c.mode === 'subtitle' && srcLang && dstLang && C.baseCode(srcLang) === C.baseCode(dstLang)) {
      row.sameLang = true; row.trBusy = false; row.trTemp = false; row.tr = ''; row.trErr = false;
      canvas.view('history'); paintNowPlaying(); if (showRid === row.rid) canvas.view('show');
      subFinal(row);
      return;
    }
    row.sameLang = false;
    const prompt = C.buildListenPrompt({
      text: row.raw || row.text, alts: row.alts || [], who: row.who,
      srcLang, dstLang, srcName: srcLang ? langName(srcLang) : 'the language it was spoken in', dstName: langName(dstLang),
      context: C.contextRows(session ? session.rows : [], row),
    });
    let reply = '', passErr = null;
    const t0 = now();
    noteTranslateStart();
    try {
      // passRow（P_CORRECT）不传自定义 budget，默认沿用 MAX_OUT_TRANSLATION（2000），
      // 避免强制推理模型（如 OpenRouter gpt-5-mini，单句可烧 448–960 思考 tok）被 512 预算饿死（BEL-386）。
      reply = await TranslationAPI.listenPass(prompt, TranslationAPI.resolveProvider(c.tr.provider), c.tr.apiKey, c.tr.baseUrl || '', c.tr.model || '');
      if (myEpoch === acctEpoch && reply) notePumpSuccess(myGen);
    } catch (e) { reply = ''; passErr = e; if (myEpoch === acctEpoch) notePumpFailure(e, myGen); }
    // 账号在 await 期间变了：回复属于 A，不能写进 B 的界面。
    if (myGen !== gen || myEpoch !== acctEpoch) { row.trBusy = false; canvas.view('history'); return; }
    if (row.lat) row.lat.pass = now() - t0;
    const parsed = C.parseListenReply(reply, row.raw || row.text);
    if (parsed.tagged && C.acceptCorrection(row.raw || row.text, parsed.text, routeDeps)) row.text = parsed.text;
    row.trBusy = false; row.trTemp = false; row.tr = parsed.tr || ''; row.trErr = !row.tr;
    if (row.tr) tmOk(); else if (!(passErr && passErr.halted)) tmFail(passErr);
    canvas.view('history'); paintNowPlaying(); if (showRid === row.rid) canvas.view('show');
    subFinal(row);
    if (row.tr) { maybeWrite(row); if (!quiet) autoSpeak(row); }
  }
  // 重译入口：本机路走修正契约，云端路走普通翻译。
  function retranslate(row, quiet) { return row.raw != null ? passRow(row, quiet) : translateRow(row, null, quiet); }

  // ── 模型断句路（2026-10-10 用户批准）────────────────────────────────────────
  // conv 模式 + 通用对话引擎 ⇒ final 进 makeSegmentRouter 缓冲，行由一次「断句+翻译」调用给。
  // 降级（旧串句器）：google / qwen_mt / 翻译专用模型名（host 无关，WireFormat.translationModelName）
  // / 运行时连续两条非法 JSON / 没配引擎。免费额度（grant）是 chat-compat ⇒ 新路。
  // 字幕模式不动（有自己的行协议）。**会话开始算一次**（segRoute），中途不因设置改动换路。
  function segRouteMode() {
    if (mode !== 'conv') return 'legacy';
    if (segDegrade) return 'legacy';
    if (!cfg || !cfg.tr || !cfg.tr.provider || !cfg.tr.apiKey) return 'legacy';
    try {
      // resolveProvider 返回的是**归一化后的 id 字符串**（不是配置对象）—— 要拿条目必须再过
      // EngineState.byId（P0-1）。装配线统一走 C.segRouteFor（测试与生产同一条）。
      const id = TranslationAPI.resolveProvider(cfg.tr.provider);
      const p = (typeof EngineState !== 'undefined' && EngineState.byId) ? EngineState.byId(id) : null;
      return C.segRouteFor({
        providerId: id, provider: p, model: cfg.tr.model || '', baseUrl: cfg.tr.baseUrl || '',
        formatOf: WireFormat.formatFor, resolveEndpoint: WireFormat.resolveEndpoint,
        isTranslationModel: WireFormat.translationModelName,
      });
    } catch (_) { return 'legacy'; }
  }
  // 行上的 ASR 区间只从路由器/串句器交来的 asr 抄。不进提示词，不进遥测，不进 draftFor。
  function stampAsr(row, asr) {
    if (!row) return;
    const q = asr && asr.range_quality;
    const t0 = asr && asr.t0, t1 = asr && asr.t1;
    if ((q === 'exact' || q === 'approx') && Number.isInteger(t0) && Number.isInteger(t1) && t1 > t0 && !(asr && asr.range_unavailable)) {
      const out = { t0: t0, t1: t1, range_quality: q };
      if (asr.covers === 'batch' || asr.covers === 'pieces') out.covers = asr.covers;
      row.asr = out;
      return;
    }
    row.asr = { range_unavailable: true, range_quality: 'unavailable' };
  }
  // 模型断出的段落成行（emit 回调）。译文已随段带回 ⇒ 不再走 passRow；行出生即有 tr。
  // 旧会话的迟到回执由 makeSeg 的包装按 gen 丢弃，这里不用再判。
  function segEmit(list, meta) {
    if (!session || !cfg) return;
    const base = C.baseCode(meta && meta.locale);
    const who = base && base === C.baseCode(cfg.myLang) ? 'me' : 'them';
    for (const item of list) {
      const pinned = pinnedFor(base, meta && meta.feedAt);
      const row = C.addFinal(session, item.source, now(), cfg, Object.assign({}, routeDeps, { who, pinned }));
      if (!row) continue;
      stampAsr(row, meta && meta.asr);
      stampSpeaker(row, (meta && meta.speakerId) || (base ? lastSpeakerByBase[base] : ''));
      row.lat = { final: now(), engine: 'device', seg: 'model', pass: meta.ms != null ? meta.ms : 0,
        segFeedAt: meta.feedAt || 0, segSentAt: meta.sentAt || 0, segEmitAt: now() };
      row.tr = item.translation || ''; row.trErr = !row.tr; row.trBusy = false; row.trTemp = false;
      if (row.tr) tmOk();
      canvas.view('history'); paintNowPlaying(); if (showRid === row.rid) canvas.view('show');
      subFinal(row);
      if (row.tr) { maybeWrite(row); autoSpeak(row); }
    }
    // 实时框（P1-6）：出行后清掉旧句暂定译文并重置增量译器，避免上一句预览译文残留到下一句；
    // 再调一次 refreshPartial 把剩余 remainder（若有）画出来。
    if (list.length) {
      partialTr = '';
      partialTrFor = '';
      incEpoch++;
      if (inc) { try { inc.reset(); } catch (_) {} }
    }
    if (meta && meta.locale) refreshPartial();
  }
  // 兜底单句（fallback 回调）：硬切出来的段 / force 违规的 remainder —— 走旧的修正+翻译契约。
  function segFallback(text, meta) {
    if (!session || !cfg) return;
    const base = C.baseCode(meta && meta.locale);
    const who = base && base === C.baseCode(cfg.myLang) ? 'me' : 'them';
    const pinned = !!(pttForce && pttLangOf(pttForce.side) === base);
    const row = C.addFinal(session, text, now(), cfg, Object.assign({}, routeDeps, { who, pinned }));
    if (!row) return;
    stampAsr(row, meta && meta.asr);
    stampSpeaker(row, (meta && meta.speakerId) || (base ? lastSpeakerByBase[base] : ''));
    row.lat = { final: now(), engine: 'device', seg: 'fallback' };
    row.srcLocale = (meta && meta.locale) || '';
    row.raw = row.text;   // 原句上屏，修正稿回来换正体 —— 与旧路 onFinal 的本机分支同形
    if (trHalt.blocksPump()) {
      row.tr = ''; row.trErr = true; row.trBusy = false; row.trTemp = false;
      canvas.view('history');
      return;
    }
    canvas.view('history'); canvas.view('now');
    subShow(row.text, '', true);
    passRow(row);
  }
  // 一次「断句+翻译」调用：budget 1536（2026-12-16 BEL-386 从 512 抬高：实测强制推理模型
  // OpenRouter openai/gpt-5-mini 在 effort:low 下单句思考可达 448–576 tok，512 预算会在
  // P_SEG_PROMPT 上 2/6 饿死（seg-zh-02 JSON 截断、seg-zh-03 吐 0 字）；抬至 1536 后
  // 6/6 finish=stop 且 JSON 合规 100%，同时在非思考模型 deepseek-v4-flash / qwen-plus 上
  // 实测新增 0 completion tokens、$0 额外费用）；客户端 12s 截止
  // （中转不代管超时，AbortController 在 direct/proxy 两条路上都在调用方这一侧）。
  function segCall(prompt) {
    const myGen = gen;
    // BEL-230 Q1：断句+翻译也是一次网络往返。捕获账号代际与 cfg 快照；回来时
    // 账号变了就 reject（让路由器丢弃这一段），绝不把 A 的结果交给 B 的会话。
    const myEpoch = acctEpoch;
    const c = cfg;
    if (!c || !c.tr || !c.tr.provider || !c.tr.apiKey) return Promise.reject(staleAccountError());
    if (myEpoch !== acctEpoch) return Promise.reject(staleAccountError());
    if (trHalt.blocksPump()) return Promise.reject(haltErr());
    translateCalls++;
    noteTranslateStart();
    return TranslationAPI.listenPass(prompt,
      TranslationAPI.resolveProvider(c.tr.provider), c.tr.apiKey, c.tr.baseUrl || '', c.tr.model || '',
      { budget: 1536, timeoutMs: 12000 }).then((raw) => {
      if (myEpoch !== acctEpoch) throw staleAccountError();
      if (raw) notePumpSuccess(myGen);
      return raw;
    }, (err) => {
      if (myEpoch === acctEpoch) {
        notePumpFailure(err, myGen);
        if (myGen === gen && !(err && err.halted)) tmFail(err);
      }
      throw err;
    });
  }
  // 断句 prompt 的中文模板（规则五条，2026-10-10 用户批准）。**这不是界面文案，是给模型的
  // 固定指令**（改 UI 语言不该改模型行为）——写成 t() 只因为出货代码里的中文只许出现在 t()
  // 的 fallback 位（no-hardcoded-copy 门）；**故意不登记 i18n 键**：缺键时 t() 原样返回兜底串，
  // 正是我们要的「固定指令」。
  const SEG_SYS_TMPL = t('listen_seg_system', '你是实时口译的断句+翻译器。输入是语音识别的流式文本，可能没有标点、可能有识别错误。源语言：{src}，目标语言：{dst}。规则：\n1 只在语义完整处断句；不在数字中间断（如"三千八百五十"），不在称谓与姓名之间断（"Mr. Zhang"），a.m./p.m./Mr./Dr. 不是句末。\n2 逗号前后同一句意不断。\n3 最后一段语义未完放进 remainder 不翻译；force=true 时 remainder 必须为空。\n4 可按上下文修正明显识别错误（同音字、专有名词、数字），不增删意思。\n5 只输出 JSON，不加任何其他文字。输出格式：{"segments":[{"source":"<断出的句段原文（含修正）>","translation":"<该段译文>"}],"remainder":"<语义未完、不翻译的尾巴；没有则为空字符串>"}');
  const SEG_USER_TMPL = t('listen_seg_user', '已定稿的上文（只作参考，不要重复输出）：\n{ctx}\n\n待处理文本：\n{buffer}\n\n是否强制收尾：{force}');
  // 路由器的上下文（prompt 用）：源/目标语言名 + 最近 6 行已定稿 + prompt 模板。
  function segCtx(locale) {
    // 账号在旧路由器的计时器里被换掉时 cfg 已为空 —— 交一个空上下文，让路由器
    // 自己按 gen 收尾，而不是在这里抛 TypeError。
    if (!cfg) {
      return { srcName: '', dstName: '', context: [], sysTmpl: SEG_SYS_TMPL, userTmpl: SEG_USER_TMPL };
    }
    const base = C.baseCode(locale);
    const srcLang = base === C.baseCode(cfg.myLang) ? cfg.myLang : cfg.otherLang;
    const dstLang = srcLang === cfg.myLang ? cfg.otherLang : cfg.myLang;
    return {
      srcName: langName(srcLang), dstName: langName(dstLang),
      context: C.contextRows(session ? session.rows : [], null, C.LISTEN_CONTEXT_ROWS),
      sysTmpl: SEG_SYS_TMPL, userTmpl: SEG_USER_TMPL,
    };
  }
  function makeSeg(myGen) {
    const r = C.makeSegmentRouter({
      // P1-1：call 前判会话代际 —— 旧会话已 dispose 的路由器一个请求都不该发出去。
      call: (prompt) => (myGen !== gen ? Promise.reject(new Error('stale-session')) : segCall(prompt)),
      emit: (list, meta) => { if (myGen !== gen) return; segEmit(list, meta); },
      fallback: (text, meta) => { if (myGen !== gen) return; segFallback(text, meta); },
      ctx: segCtx,
      onDegrade: (why) => {
        segDegrade = true;
        // 只记诊断计数（零内容）。**不弹任何文案**（规则 6）：这条提示没有 Pencil 稿，
        // 用户可见的行为变化不允许无稿上线。额度 / key 不走这里，走 onQuota。
        try { if (typeof DiagLog !== 'undefined' && DiagLog.push) DiagLog.push('seg', { reason: String(why || ''), calls: r.state().calls, json_bad: 1 }); } catch (_) {}
      },
      // 额度用完 / key 被拒：原文已由路由器交出。整场停，不再交旧路（#590 K）。
      // 文案是已有的 haltMessage，不是新的一句。
      // 方案要求：清理（dispose）只能在 settle 之后；账本不为空 ⇒ 漏了一个出口 —— 记诊断。
      onFail: (reason, extra) => {
        diagBump('fail', reason, extra);
        try {
          if (rescueObs && String(reason) === 'remainder-mismatch') {
            const rem = extra && (extra.rem != null ? extra.rem : extra.remainder);
            rescueObs.noteRemainderMismatch(rem != null ? rem : null);
          }
        } catch (_) {}
      },
      onDiag: (kind, extra) => routerDiag(kind, extra),   // 方案 1/2（R12）：rescue:replace / emit:trim-dup
      onLeak: (left) => {
        try { if (typeof DiagLog !== 'undefined' && DiagLog.push) DiagLog.push('seg', { reason: 'dispose-nonempty', calls: r.state().calls, json_bad: (left || []).length }); } catch (_) {}
      },
    });
    r._gen = myGen;
    return r;
  }
  // 自动朗读的「正在朗读」深度计数（P0-3）：speakOut 出声即返回，真正播完要等 r.done；
  // 到 0 之后再等一个回声尾巴（ECHO_TAIL_MS）才恢复 idle 计时 —— 朗读期间不计时。
  let segSpeakN = 0;
  function segSpeakStart() { segSpeakN++; if (seg) seg.setSpeaking(true); }
  const SEG_SPEAK_TAIL_MS = 800;   // P1-D：回声尾巴从 3s 缩到 0.8s（P1-C 撤掉后无需长尾）
  function segSpeakEnd() {
    if (segSpeakN > 0) segSpeakN--;
    if (segSpeakN > 0) return;
    const s = seg, g = gen;
    setTimeout(() => { if (seg === s && gen === g) s.setSpeaking(false); }, SEG_SPEAK_TAIL_MS);
  }

  // 归属判断的注入点。生产里就是 LearnRules.dominantScript（已在 App 包里）；
  // 拿不到它时 sideOf 恒返回空，归属全走粘性兜底 —— 不抛，也不假装判得准。
  const routeDeps = {
    dominantScript: (text) => (typeof LearnRules !== 'undefined' && LearnRules.dominantScript
      ? LearnRules.dominantScript(text) : null),
  };

  // ── 语料写入（§9.6：定稿译文首次进历史时写一次；星绕过门）────────────────────
  const deps = {
    langAllowed: (lang, text, langs, registry) => (typeof LearnRules !== 'undefined' ? LearnRules.langAllowed(lang, text, langs, registry) : true),
    shouldCapture: (draft) => (typeof LearnModel !== 'undefined' && LearnModel.shouldCapture ? LearnModel.shouldCapture(draft) : true),
  };
  async function maybeWrite(row) {
    if (!session || !C.shouldWrite(row, session, cfg, deps)) return;
    if (typeof LearnStore === 'undefined' || typeof LearnModel === 'undefined') return;
    row.written = true;   // 先标再写：写失败下一次不会重试，但也不会把同一句写两遍
    try {
      const draft = C.draftFor(row, session, cfg);
      const item = LearnModel.makeItem(draft, now());
      await LearnStore.mergeBatch([item], [C.sourceFor(session, cfg.label)]);
      // 写成功之后才记（Collector law 2）—— 失败会走下面的 catch 把 written 退回去。
      // 同 app/docs.js：内容脚本 learn-collector.js 不进 App 包，App 的采集 seam 只有这里。
      try { if (typeof MTTelemetry !== 'undefined') MTTelemetry.once('capture_first'); } catch (_) {}
    } catch (_) { row.written = false; }
    canvas.view('history');
  }
  async function toggleStar(row) {
    row.starred = !row.starred;
    canvas.view('history');
    if (!row.starred) return;   // 取消星不删卡：卡已经是用户的了（同复习页的规则）
    if (row.written) {
      // 已写过：再合并一次，mergeItem 的 starred 是 OR，state 随之升为 learning
      try {
        const item = LearnModel.makeItem(C.draftFor(row, session, cfg), now());
        await LearnStore.mergeBatch([item], [C.sourceFor(session, cfg.label)], { accumulate: false });
      } catch (_) {}
      return;
    }
    await maybeWrite(row);
  }

  // ── socket ────────────────────────────────────────────────────────────────
  // 2026-09-17 之前这里按引擎分流：云端 socket（WsTranscribe.open）或本机路。云端实时档下线后
  // 只剩本机路；`sock` 这个名字与生命周期（open / close / socketLost 重连一次）原样保留 ——
  // NativeSpeech.sttOpen 本来就是照 socket 的返回形状做的。
  function openSocket() { openDevice(gen); }
  function closeSocket() {
    // 先把串台闸扣着的片放进行（sock 还在），再拆 socket。放行后的计时器不再跨 socket。
    if (xtalkGate) { try { xtalkGate.flush(); } catch (_) {} }
    const s = sock; sock = null;
    if (cutter && typeof cutter.cancel === 'function') { try { cutter.cancel(); } catch (_) {} }
    cutter = null;
    if (xtalkGate) { try { xtalkGate.cancel(); } catch (_) {} xtalkGate = null; }
    if (xferGate) { try { xferGate.cancel(); } catch (_) {} xferGate = null; }   // R14：候补计时器不跨 socket
    try { if (s) s.close(); } catch (_) {}
  }
  // 本机路：NativeSpeech.sttOpen 返回 { sendPcm(){}, close() }，事件 ready / partial / final / error / close。
  // 两路识别器同时出 final，先按「文字系 + 置信度」收（C.acceptDeviceFinal），再按 locale 串句
  // （C.makeStreamCutter），归属直接由 locale 给（addFinal 的 deps.who）。
  // ── 半句与定稿的归属：由端上 LID 模型给（§9.6.1.3）────────────────────────────
  // 这一条是「半句闪错语言」的根治（2026-10-07 真音频复现后定案）。旧办法在**没有信息**时做选择：
  // 半句阶段两路识别器都没有置信度（conf -1），谁先到谁上屏就是随机 —— 说中文时泰语路把中文硬解成
  // 泰文的半句先画上去，几秒后才被改回来。端上 LID（sherpa-onnx SLID / whisper tiny）直接给语言，
  // 两路里只有那一路的半句/定稿能上屏；判出来之前**什么都不画**（显示「正在说…」）。
  // 代价如实记（§9.6.1.3）：LID 要 ~1–2s 才稳 ⇒ 每句话的开头一小段没有实时预览，第一句最明显。
  const PARTIAL_TTL_MS = 2500;
  const LETTER_RE = /[\p{L}\p{N}]/u;   // 有字母/数字（方案 3 判「垃圾定稿」的判据）
  const RESCUE_LETTER_GAP = 3;         // partial 比 final 至少多这么多字母才算「明显更完整」（R12 方案 4）
  const RESCUE_LEAD_PUNCT = /^[\s,.;:!?…、。，！？]+/u;   // final 以标点开头（识别器把句首吞了）
  const RESCUE_TS_TOL = 120;           // 音频区间端点抖动容差（ms）
  function letterCount(s) { const m = String(s || '').match(/[\p{L}\p{N}]/gu); return m ? m.length : 0; }
  // 该不该用最近的 partial 当定稿（R12 第十轮 · 方案 4；第十三轮补两前提）。
  //
  // 前提 ①：**只有 final 本身不合格**才可能补救。合格的 final 是识别器对**这一段音频**的正式结果，
  //   拿「流式 partial 领先于 final」的更长文字去顶替它，会把**后续音频的词**混进这一句；而方案 1
  //   的替换逻辑又会把这条补救记录当成「同段重识别」替换掉（r12 §4.2 的使能条件：conf 0.957 的
  //   `Please make 3 copies of this` 被 partial `. Please make 3 copies of this contract and` 顶掉，
  //   随后首尾相接的续接片再把它替换掉 ⇒ 整段句首丢）。不合格 = 其一：
  //     · 置信度低于句头闸的低置信阈值（**复用同一常量 LATIN_MIN_CONF**，不新造数）；
  //     · final 以标点开头（识别器把句首吞了）；
  //     · final 一个字母/数字都没有（纯标点 / 空）。
  //
  // 前提 ②：**只取 partial 中属于该 final 音频区间的文字**，不得混入后面的词。partial 事件带
  //   `{locale,text,conf}`（app/native/speech-bridge.swift:474），**没有 t0/t1** —— 按时间切分做不到。
  //   保守做法：只有 final **一个字母都没有**时才救 —— 那种 final 没有任何可用文字，partial 是唯一
  //   候选（此时 partial 顶多把这一句写得更长，不会替换掉合格的正式 final 内容）。反之，只要 final
  //   自己还有字母，就保留它自己的文字，不用 partial。若将来 partial 也带音频区间：要求 partial
  //   整段落在 final 区间内（±RESCUE_TS_TOL）才救，等于「这一整段 partial 都属于这条 final」。
  const ELLIPSIS_TAIL_RE = /(?:\.{2,}|…)\s*$/;
  const ELLIPSIS_COLLAPSE_TTL_MS = 12000;
  const CJK_CHAR_RE = /[\u3400-\u9FFF]/;
  function normLatinWords(s) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9'\s]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  }
  // BEL-370: 窄识别「多词英文半句塌陷成单个词 + 省略号」(如 `Turn left right after the elevator.` → `the...`)。
  function isSingleWordEllipsisCollapse(text, priorText) {
    const t = String(text || '').trim();
    const p = String(priorText || '').trim();
    if (!t || !p || CJK_CHAR_RE.test(t) || CJK_CHAR_RE.test(p)) return false;
    if (!ELLIPSIS_TAIL_RE.test(t)) return false;
    const w = normLatinWords(t);
    if (w.length !== 1) return false;
    const pw = normLatinWords(p);
    if (pw.length < 3 || letterCount(p) < 12) return false;
    return pw.indexOf(w[0]) >= 0;
  }

  function partialWorthRescue(ev, p, at) {
    const text = String((ev && ev.text) || '');
    if (!p || !LETTER_RE.test(p.text)) return false;
    const ellipsisCollapse = isSingleWordEllipsisCollapse(text, p.text);
    const maxAge = ellipsisCollapse ? ELLIPSIS_COLLAPSE_TTL_MS : PARTIAL_TTL_MS;
    if ((at - p.at) > maxAge) return false;
    // ① final 本身不合格
    const letters = letterCount(text);
    const conf = Number(ev && ev.conf);
    const lowConf = Number.isFinite(conf) && conf >= 0 && conf < C.LATIN_MIN_CONF;
    if (!(letters === 0 || RESCUE_LEAD_PUNCT.test(text) || lowConf || ellipsisCollapse)) return false;
    // ② 界定 partial 里属于这条 final 的部分
    const fTsOk = Number.isFinite(ev && ev.t0) && Number.isFinite(ev && ev.t1);
    const pTsOk = Number.isFinite(p.t0) && Number.isFinite(p.t1);
    if (fTsOk && pTsOk) {
      const plea = letterCount(p.text);
      if (plea < letters + RESCUE_LETTER_GAP && !(RESCUE_LEAD_PUNCT.test(text) && plea > letters)) return false;
      return p.t0 >= ev.t0 - RESCUE_TS_TOL && p.t1 <= ev.t1 + RESCUE_TS_TOL;   // 整段 partial 都在 final 区间内
    }
    return letters === 0 || ellipsisCollapse;   // 无区间可界定 ⇒ 无字母或单词省略号塌陷时救
  }
  let partialBy = {};   // locale base → { text, at }（正常至多一条：只有 LID 那一路会进来）
  // 当前该显示的那一条半句：只有 LID 那一路会进 partialBy，取最新即可（戴上时钟帽防挂死）。
  function pickPartial() {
    const at = Date.now();
    const list = Object.keys(partialBy).map((k) => partialBy[k]).filter((c) => c && (at - c.at) < PARTIAL_TTL_MS);
    if (!list.length) return null;
    return list.reduce((a, b) => ((b.at || 0) >= (a.at || 0) ? b : a));
  }
  function clearPartials() { partialBy = {}; partial = ''; partialRec = ''; partialTr = ''; partialTrFor = ''; incEpoch++; }
  // BEL-444: 实时字幕在 ECAPA 切语种（如 en → zh）前，若旧语种有稳定 >= 1.8s 且非省略号塌陷的未定稿短句
  // （如 "Sure." 译文 "当然。" 已停留 2.5s 但原生未吐 stt-final），先按原语种保序落行再切语种；
  // 新语种 2s 判词窗内产生的新鲜错语幻觉（stableMs < 1800ms）、"eating..." 与第三语噪点严格拒收。
  const LID_SWITCH_PARTIAL_MIN_STABLE_MS = 1800;
  function commitPendingSubtitlePartialOnLidSwitch(prevLang, nextLang) {
    if (mode !== 'subtitle' || !session || phase !== 'listening' || !sock || ptt || pttForce) return;
    if (!prevLang || !nextLang || prevLang === nextLang) return;
    const locales = deviceLocales(cfg);
    if (!locales.some((loc) => C.baseCode(loc) === nextLang)) return;
    const p = partialBy[prevLang];
    if (!p) return;
    const pTxt = String(p.text || '').trim();
    const pLoc = localeForBase(prevLang);
    const nowAt = Date.now();
    const stableMs = nowAt - (p.changedAt || p.at || 0);
    const ageMs = nowAt - (p.at || 0);
    const lastRow = (session.rows && session.rows.length) ? session.rows[session.rows.length - 1] : null;
    const dupLast = !!(lastRow && C.normDupText && C.normDupText(lastRow.text) === C.normDupText(pTxt));
    const valid = !!(pLoc && pTxt && LETTER_RE.test(pTxt)
      && !ELLIPSIS_TAIL_RE.test(pTxt)
      && !C.crosstalkShape(pTxt)
      && !echo.isEcho(pTxt, now())
      && !dupLast
      && stableMs >= LID_SWITCH_PARTIAL_MIN_STABLE_MS
      && ageMs <= 15000);
    delete partialBy[prevLang];
    if (!valid) return;
    feedRecognized(pLoc, pTxt, { force: true, rescued: true });
    if (cutter && cutter.flush) cutter.flush(pLoc);
  }
  // LID 判词订阅（§9.6.1.3）。**本场归属的唯一判据**：判词到一条就把当前语言换成它。
  // 订阅一次即可（会话结束麦克风也就停了，不会再判词），新会话只把语言清空从头来。
  function lidOn() {
    lidLang = '';
    lidLangAt = 0;
    noLidLast = null;
    if (lidUnsub) return;
    try {
      lidUnsub = NativeSpeech.onLid((r) => {
        const lang = C.lidBase(r && r.lang);
        if (!lang || lang === lidLang) return;   // 同一门语言重复报：不算新的（稳定性按「换的那一刻」起算）
        const prevLang = lidLang;
        try { commitPendingSubtitlePartialOnLidSwitch(prevLang, lang); } catch (_) {}
        lidLang = lang;
        // BEL-370: ECAPA 已在原生侧过 2.0s + |LLR|>=6.0 硬闸（MTLidPolicy），切语言无需再叠 500ms 静默窗；
        // Whisper 等弱判词仍走完整 LID_CONFIRM_MS 确认。
        lidLangAt = (r && r.engine === 'ecapa') ? (Date.now() - LID_CONFIRM_MS) : Date.now();
        try { attribCatchupFlush(); } catch (_) {}
        // 字幕处在「自动」时，把认出来的那门记在内存里 —— 下次进场的候选就是它（「自动」只能覆盖
        // 上次见过的那门 + 译成，这是「两门并行」天然的限制，如实记）。**不写进 subtitleVideoLang**：
        // 写进去，用户选的「自动」下次就变成了一门具体语言（#590 iOS 3 / C）。
        if (mode === 'subtitle' && C.baseCode(cfg && cfg.myLang) === 'auto'
          && lang !== C.baseCode(cfg && cfg.otherLang)) subGuess = lang;
        canvas.view('state');
        // **不再自动跟随**（2026-10-07 用户拍：「让用户选两种语言……听到一种语言就译另一种」）——
        // 两门语言由用户指定，LID 只负责判「这一段是其中哪一门」。
      });
    } catch (_) { lidUnsub = null; }
  }
  /** 归属用的语言：**只在用户选的那两门里取**（2026-10-07 用户拍）。
   *  为什么不要「稳住 1.5s」了：判词落在**第三门**上不是「另一个答案」，只是「还没判到」——
   *  丢掉继续听就是；而落在两门里那一条就是答案。这样第一句预览从 ~3.5s 提前到 ~0.5–1s。
   *  代价（用户已在稿上接受）：判词在 A/B 之间翻错时，译文会译成另一门。 */
  // 确认时长短：**0.5s**（原来 §9.6.1.4 是 1.5s）。为什么还要这一道：0.5s 那一条判词本来就会乱报
  // （实测：泰语前 1–2s 会先报 `ms`/`id`/`zh`），而「落在两门里」只挡住了第三门，挡不住**两门之间的
  // 错报** —— 一旦错报成另一门，那一路的半句立刻上屏（Mac 实测：2069ms 上屏的是一条中文垃圾）。
  // 0.5s 的确认能把「一条就翻」滤掉，代价只是比「立刻用」晚半秒。
  const LID_CONFIRM_MS = 500;
  function lidPair() {
    // 按住说 / 锁定期间**不跑语种判定**：这一句的语言由人指定（2026-10-08 终稿 3）。
    // `pttForce` 在松手后仍然生效，直到这一句的 final 到 —— 否则收口那一片会被下面这道闸丢掉。
    if (pttForce) return pttLangOf(pttForce.side) || '';
    // 字幕钉死「视频的语言」：只开那一路识别器，归属就是它 —— 不必等 LID（假桥 e2e 也不发判词）。
    // 「自动」仍走下面的 LID / subGuess 候选。
    if (mode === 'subtitle' && cfg) {
      const pinned = C.baseCode(cfg.myLang);
      if (pinned && pinned !== 'auto') return pinned;
    }
    if (!lidLang || !cfg) return '';
    const a = C.baseCode(cfg.myLang) === 'auto' ? (subGuess || 'en') : C.baseCode(cfg.myLang);
    const b = C.baseCode(cfg.otherLang);
    if (lidLang !== a && lidLang !== b) return '';          // 第三门 = 还没判到
    return (Date.now() - lidLangAt) >= LID_CONFIRM_MS ? lidLang : '';
  }

  // ── 按住说 / 点一下（2026-10-08 终稿 3 · Pencil jERJ5 / gitVW）────────────────────────
  // 语义（改稿 D，2026-10-09 用户裁定）：**两个键只有「点一下」**。点一下谁，这一句就按谁的
  // 语言识别（不跑语种判定）、并**开始收音（＝开麦）**；再点同一个键 = 停止收音并定稿；点另一个
  // 键 = 先定稿这边、再换到那一侧继续收音。**没有按住、没有锁定、没有静音自动停**（一直录到你
  // 点停）。「开始收音」时正常的话就是 `start()` / `resume()`，所以收音＝会话在跑的同一个开关。
  let ptt = null;                      // null | { side }：正在收音的那一侧（'me' | 'other'）
  let pttForce = null;                 // { side, at }：归属的强制语言（定稿后清）
  // 最近一次「点另一侧录音键」的换边记录（EA-01）：{ from, at }。旧一侧被 cut 收口的 final
  // 要 0.4–0.9s 才回来，而 pttForce 已换到新语言 —— openDevice 的 final 分支靠它在 1.5s
  // 内放行旧语言的收口片（否则整句丢，第三十二批验收「切换后第一句丢失」的一种）。
  let pttSwitch = null;
  // 点停之后给收口留的一点时间：cut 出去的那一片要等识别器吐 final，立刻关麦会把它丢掉。
  const PTT_STOP_GRACE_MS = 450;
  // BEL-363 PTT：停麦宽限期内收到对应语言定稿后缩短为 50ms 微宽限（保留紧随的第二片定稿，
  // 总时长不超过原 450ms 上限），不再在尾词已到时仍空等 450ms。
  const PTT_STOP_FINAL_SETTLE_MS = 50;
  let pttStopTimer = 0;
  let pttStopDeadline = 0;
  function pttOnFinalDuringStop(base) {
    if (!pttStopTimer || !ptt) return;
    const want = pttLangOf(ptt.side);
    if (want && base && want !== base) return;
    const remaining = Math.max(0, pttStopDeadline - Date.now());
    const delay = Math.min(PTT_STOP_FINAL_SETTLE_MS, remaining);
    clearTimeout(pttStopTimer);
    pttStopTimer = setTimeout(() => {
      pttStopTimer = 0;
      pttStopDeadline = 0;
      try { if (cutter && cutter.flushAll) cutter.flushAll(); } catch (_) {}
      pause('user');
    }, delay);
  }
  // 自动续听要恢复的收音侧（断线重连 / 来电结束）；只有 halt 的那两种自动续会用到。
  let resumeSide = '';
  /// 按住/锁定期间**朗读队列暂停**（2026-10-08 评审定）：按下时停掉正在播的那一句并把队列冻住，
  /// 松手 / 退出锁定后按原顺序接着播。为什么必须冻住整队：只要后面还有一句在念，它的声音立刻
  /// 又会被回声闸整门挡掉用户这句话 —— 那正是这个改动要解决的问题。
  let translateCalls = 0;              // 翻译请求计数（P-06/P-07：这些情况下必须是 0）
  const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;
  function pttOn() { return !!ptt; }
  function pttLangOf(side) { return C.baseCode(side === 'me' ? (cfg && cfg.myLang) : (cfg && cfg.otherLang)); }
  /** 「正在听」+ 本名 +「…」：本名不是中日韩文字时中间加一个空格（2026-10-08 18:34 用户定）。
   *  模板由调用方用 `t()` 取好再传进来 —— 文案必须落在 t() 的 fallback 位上（no-hardcoded-copy）。 */
  function pttPhrase(tmpl, name) {
    const head = String(tmpl).split('{lang}')[0];
    const n = String(name || '');
    const pad = (n && !CJK_RE.test(n.charAt(0)) && CJK_RE.test(head.slice(-1))) ? ' ' : '';
    return tmpl.replace('{lang}', pad + n);
  }
  // 「English下载中」「English已就绪」中间补一个空格。模板是各语言的，只在本名/就绪清单的
  // 最后一个字符与紧挨着的字不是同一系时加。纯逻辑在 ListenCore.fillPrepDetail（可单测）。
  function fillPrepDetail(tmpl, name, pct, ready) {
    return C.fillPrepDetail(tmpl, name, pct, ready);
  }
  // 每段按键收音的时间窗（按语言）：行是否 pinned 按**文字进账本的时刻**判，不按出行时刻 ——
  // 断句模型的回执常在点停之后才到，那时 pttForce 已清，按出行判会把录音键的行画成可 ↔（P-12）。
  const pttSpans = [];   // { base, from, to }（to=0 = 还在录）
  function pttSpanClose() { const s = pttSpans[pttSpans.length - 1]; if (s && !s.to) s.to = Date.now(); }
  function pinnedFor(base, at) {
    if (pttForce && pttLangOf(pttForce.side) === base) return true;
    if (!(at > 0)) return false;
    return pttSpans.some((s) => s.base === base && at >= s.from && (!s.to || at <= s.to));
  }
  function pttForceOn(side) {
    pttSpanClose();
    pttForce = { side, at: Date.now() };
    pttSpans.push({ base: C.baseCode(pttLangOf(side)), from: pttForce.at, to: 0 });
    if (pttSpans.length > 8) pttSpans.shift();
    // 兜底：收口那一片迟迟不来（识别器没吐 final）时，别让强制语言一直挂着。
    // **但按住/锁定还没结束就绝不能清** —— 锁定可以持续到 8 秒静默上限，这中间用户可能一直不说话；
    // 清了它就等于这一句的归属又回到「没有判词」⇒ 注入/说出的话会被归属闸整句丢掉
    // （2026-10-08 真机前夜：P-03 连续五轮红，现场 `force=` 空，就是这个看门狗咬的）。
    setTimeout(() => {
      if (pttForce && !ptt && Date.now() - pttForce.at >= 3000) { pttSpanClose(); pttForce = null; }
    }, 3200);
  }
  function pttForceOff() { if (pttForce) pttSpanClose(); pttForce = null; }
  function pttCut() { try { if (sock && sock.cut) sock.cut(); } catch (_) {} }
  // vbD0C（「收音时停朗读 + 冻队列」）**已撤**（2026-10-09 用户裁定 A）：收音＝常开，队列在收音
  // 期间冻住就等于自动朗读永不发声。改为**只靠回声闸**（M3/M4 正验的那个）挡 App 自己的声音；
  // 达不到效果再谈 B（只冻「用户这句在说」的那一小段）。
  function endonymOf(code) {
    const base = FirstRun.baseCode(code);
    try {
      const e = (Registry.langs() || []).find((l) => FirstRun.baseCode(l.code) === base);
      if (e && e.label) return e.label;
    } catch (_) {}
    return base;
  }
  function prepAssets() {
    return {
      asr: Object.assign({}, prep.assets.asr),
      tts: Object.assign({}, prep.assets.tts),
      lid: !!prep.assets.lid,
      vad: !!prep.assets.vad,
    };
  }
  /** 这一侧的识别包 + 基础组件都在，说话键才可点。没有本机桥时不拦（云端路没有这些包）。 */
  function talkSideReady(side) {
    if (!deviceBridge()) return true;
    if (!prep.probed) return false;
    const lang = side === 'other' ? (cfg && cfg.otherLang) : (cfg && cfg.myLang);
    return FirstRun.readiness(prepAssets(), FirstRun.sideNeed(lang)).ready;
  }
  function flashNotReady(side) {
    prep.flashUntil = Date.now() + 700;
    prep.flashSide = side || '';
    canvas.view('state');
    setTimeout(() => { if (Date.now() >= prep.flashUntil) canvas.view('state'); }, 740);
  }
  function pageChrome() {
    if (mode === 'subtitle') return FirstRun.talkChrome({ sideReady: true, recording: phase === 'listening', phase });
    if (ptt && talkSideReady(ptt.side) && phase === 'listening') {
      return FirstRun.talkChrome({ sideReady: true, recording: true, phase: 'listening' });
    }
    // 还没探完就当没就绪：两个键先灰，卡片写「还不能开始」。探完之前不许画成可以开口。
    if (deviceBridge() && !prep.probed) {
      return FirstRun.talkChrome({ sideReady: false, recording: false, phase });
    }
    const pending = !!(deviceBridge() && (prep.running || (prep.probed && (!talkSideReady('me') || !talkSideReady('other')))));
    if (pending && !(ptt && talkSideReady(ptt.side) && phase === 'listening')) {
      return FirstRun.talkChrome({ sideReady: false, recording: false, phase });
    }
    if (!ptt && prep.readyUntil > Date.now()) {
      return FirstRun.talkChrome({ sideReady: true, recording: false, phase: 'idle', justReady: true });
    }
    return FirstRun.talkChrome({ sideReady: true, recording: !!(ptt && phase === 'listening'), phase });
  }
  function pairLangs() {
    const langs = [];
    for (const lang of [cfg && cfg.myLang, cfg && cfg.otherLang]) {
      const code = FirstRun.baseCode(lang);
      if (code && langs.indexOf(code) < 0) langs.push(code);
    }
    return langs;
  }
  // 卡片上的进度只写当前这一轮、当前这一门。上一门的 locale 字符串（ja-JP）不许留着。
  function showPrep(job, state) {
    if (warmJob !== job || !state) return;
    prep.name = state.name;
    prep.pct = state.pct;
    prep.forCode = state.code || prep.forCode;
    prep.stalled = !!state.stalled;
    canvas.view('state');
  }
  // 进听译页、以及听译里改语言，都在后台把缺的包补上。不改相位、不开麦、下完也不自己开始。
  // 切语言不等上一轮结束才排队：先撤掉还挂着的那次 ensureAssets（否则它的 waiter 会把下一轮的
  // stt-state 一起吃掉），进度立刻换成新的一门，再排队跑正文。
  // BEL-451：纯自托管双包全 12 语零 5 名额限额，不再有「名额已满 / 让出一门」流程。
  function quotaView() { return { shown: false, sheetShown: false }; }

  async function warmPacks() {
    // BEL-269：跳过包屏后，听译页的「进入即补包」必须停下来 —— 它没有用户手势，
    // 而且正是它把「包没齐」表现成一个没有尽头的 preparing。补包只走包页/设置里的
    // 显式「下载」，两条入口都不会在心跳或重绘里被触发。
    const attemptSource = nextAttemptSource;
    nextAttemptSource = 'auto';
    if (PackPending.packsPendingSync()) return;
    const job = ++warmJob;
    if (inflight && inflight.cancel) inflight.cancel();
    inflight = null;
    if (mode !== 'subtitle' && deviceBridge()) {
      const unknown = pairLangs().filter((c) => !prep.assets.asr[c]);
      if (unknown.length) {
        const code = unknown[unknown.length - 1];
        prep.forCode = code;
        prep.name = endonymOf(code);
        prep.pct = 0;
        prep.stalled = false;
        prep.readyUntil = 0;
        canvas.view('state');
      }
    }
    const run = warmTail.then(() => warmBody(job, attemptSource));
    warmTail = run.then(() => {}, () => {});
    return run;
  }
  async function warmBody(job, attemptSource) {
    if (warmJob !== job) return;
    if (mode === 'subtitle' || !deviceBridge()) { prep.probed = true; canvas.view('state'); return; }
    const langs = pairLangs();
    const needAsr = langs.filter((c) => prep.assets.asr[c] !== true);
    const needLid = prep.assets.lid !== true;
    const needVad = prep.assets.vad !== true;
    // BEL-362 P0-3：当前语言对的 ASR + LID + VAD 均已确认就绪时直接复用缓存，零重复探针。
    if (!needAsr.length && !needLid && !needVad) {
      prep.probed = true;
      prep.running = false;
      prep.stalled = false;
      canvas.view('state');
      return;
    }
    const toProbeAsr = needAsr;
    try {
      const tasks = [];
      for (const code of toProbeAsr) {
        tasks.push((async () => {
          let ready = false;
          try {
            const r = await NativeSpeech.probe([C.toLocale(code)]);
            ready = FirstRun.asrInstalled(r);
          } catch (_) { ready = false; }
          if (warmJob !== job) return;
          prep.assets.asr[code] = ready;
        })());
      }
      if (needLid) {
        tasks.push((async () => {
          try {
            const lm = lidModel();
            if (lm && NativeSpeech.lidProbe) {
              const lr = await NativeSpeech.lidProbe(lm);
              if (warmJob !== job) return;
              prep.assets.lid = !!(lr && lr.ok);
            } else prep.assets.lid = true;
          } catch (_) { if (warmJob === job) prep.assets.lid = false; }
        })());
      }
      if (needVad) {
        tasks.push((async () => {
          try {
            const vm = vadModel();
            if (vm && NativeSpeech.vadProbe) {
              const vr = await NativeSpeech.vadProbe(vm);
              if (warmJob !== job) return;
              prep.assets.vad = !!(vr && vr.ok);
            } else prep.assets.vad = true;
          } catch (_) { if (warmJob === job) prep.assets.vad = false; }
        })());
      }
      if (tasks.length) await Promise.all(tasks);
    } catch (_) {}
    if (warmJob !== job) return;
    prep.probed = true;
    canvas.view('state');
    const missingBase = !(prep.assets.lid && prep.assets.vad);
    const missingAsr = langs.filter((c) => !prep.assets.asr[c]);
    if (!missingBase && !missingAsr.length) { prep.running = false; prep.stalled = false; canvas.view('state'); return; }
    prep.running = true;
    prep.didDownload = true;
    prep.stalled = false;
    prep.failedPackId = '';
    prep.failedReason = '';
    prep.retryGate = null;
    prep.waitingAsr = false;
    canvas.view('state');
    const baseName = t('firstrun_packs_base', '基础组件');
    // BEL-293：当前 VAD 单元的归因上下文（无换源链 ⇒ 不写 tier；progress 来自已有回调）。
    let vadInfo = null;
    const stampBase = (m) => {
      if (warmJob !== job) return;
      const named = FirstRun.nameProgress(Object.assign({}, m, { name: baseName }), baseName);
      const pct = Math.round((Number(named.fraction) || 0) * 100);
      if (vadInfo) vadInfo.progress = pct;
      showPrep(job, { name: named.name, pct, code: '', stalled: false });
    };
    try {
      if (!prep.assets.vad) {
        const vm = vadModel();
        if (vm && NativeSpeech.ensureVad) {
          // BEL-326：同一份冷却 / 24h 上限也管听译页的补包；被挡住时不再发下载。
          const gate = packRetry.canAttempt('vad', attemptSource, Date.now());
          if (!gate.ok) {
            prep.stalled = true;
            prep.failedPackId = 'vad';
            prep.retryGate = gate;
            canvas.view('state');
            return;
          }
          packRetry.noteAttempt('vad', attemptSource);
          showPrep(job, PackProgress.beginLangProgress('vad', baseName));
          // BEL-290：预热/开麦前的裸 ensureVad 也要有 start→ok/fail。warmBody 开头
          // `mode === 'subtitle'` 已 return，所以这条只在对话听译页 ⇒ surface=listen。
          // cancellable / racePack / inflight 的语义不变：包的等待仍可被下一次 warm 取消，
          // 原生 ensureVad 本身照旧不因取消而中断。
          const vadUnitInfo = {
            pack_kind: 'vad', pack_id: 'vad', surface: 'listen', source: packSourceFromSpec(vm),
            // BEL-328：VAD 与 LID 同一套 ModelSources；tier 在失败时才确定，直调路径不写 tier。
            size: packSizeFromSpec(vm), progress: 0,
          };
          const p = cancellable(reportPackUnit(TelemetrySession, vadUnitInfo, async () => {
            // stampBase 与 info 是同一个对象：失败时 reportPackUnit 会读到最后的 progress。
            vadInfo = vadUnitInfo;
            try {
              if (typeof ModelSources !== 'undefined' && ModelSources && typeof ModelSources.run === 'function') {
                const r = await ModelSources.run([vm], Registry.flavor() || 'global',
                  (spec) => NativeSpeech.ensureVad(spec[0], stampBase));
                if (r && r.ok === false) {
                  vadUnitInfo.tier = packTierFromAttempts(r.attempts);
                  throw Object.assign(new Error(String(r.why || 'vad')), {
                    mtBaseFailed: true, reason: r.why || 'download', tier: vadUnitInfo.tier,
                    size: vadUnitInfo.size, progress: vadUnitInfo.progress,
                  });
                }
              } else {
                await NativeSpeech.ensureVad(vm, stampBase);
              }
            } catch (e) {
              lastVadFailReason = String((e && e.reason) || '');
              packRetry.noteFailure('vad', packFailureReason(e));
              prep.failedPackId = 'vad';
              prep.failedReason = packFailureReason(e);
              throw e;
            }
          }, (e) => packFailCode(e, 'vad')));
          inflight = p;
          await racePack(p);
          if (warmJob !== job) return;
          prep.assets.vad = true;
          packRetry.noteSuccess('vad');
          vadRepairBudget.settle(true);
          lastVadFailReason = '';
        }
      }
      warmSmartTurn();
      warmDenoise();
      warmPunct();
      if (!prep.assets.lid) {
        const lm = lidModel();
        if (lm && NativeSpeech.ensureLid) {
          // BEL-326：base 行拆成 lid + vad 两个 pack_id，各记各的冷却/次数。
          const gate = packRetry.canAttempt('lid', attemptSource, Date.now());
          if (!gate.ok) {
            prep.stalled = true;
            prep.failedPackId = 'lid';
            prep.retryGate = gate;
            canvas.view('state');
            return;
          }
          packRetry.noteAttempt('lid', attemptSource);
          showPrep(job, PackProgress.beginLangProgress('lid', baseName));
          const p = cancellable(NativeSpeech.ensureLid(lm, stampBase));
          inflight = p;
          try {
            await racePack(p);
          } catch (e) {
            packRetry.noteFailure('lid', packFailureReason(e));
            prep.failedPackId = 'lid';
            prep.failedReason = packFailureReason(e);
            throw e;
          }
          if (warmJob !== job) return;
          prep.assets.lid = true;
          packRetry.noteSuccess('lid');
        }
      }
      if (missingAsr.length) {
        // BEL-326：按 pack_id 先过冷却 / 24h 上限；任一门被挡住就停在这一屏，
        // 按钮画倒计时（不再发 ensureAssets）。
        for (const code of missingAsr) {
          const gate = packRetry.canAttempt('asr_' + C.baseCode(code), attemptSource, Date.now());
          if (!gate.ok) {
            prep.stalled = true;
            prep.failedPackId = 'asr_' + C.baseCode(code);
            prep.retryGate = gate;
            canvas.view('state');
            return;
          }
        }
        for (const code of missingAsr) packRetry.noteAttempt('asr_' + C.baseCode(code), attemptSource);
        prep.waitingAsr = true;
        canvas.view('state');
        let dl;
        try {
          dl = await PackProgress.downloadAsrLangs(missingAsr, {
            generation: job,
            current: () => warmJob,
            toLocale: (c) => C.toLocale(c),
            nameOf: (c) => endonymOf(c),
            track: (p) => { inflight = p; },
            ensureAssets: (kind, spec, onProgress, ms) => NativeSpeech.ensureAssets(kind, spec, onProgress, ms),
            onState: (s) => showPrep(job, s),
          });
        } finally {
          prep.waitingAsr = false;
        }
        if (warmJob !== job) return;
        const bad = dl.find((x) => !x.ok);
        if (bad) {
          const reason = packFailureReason({ reason: bad.reason, mtSttTimeout: !!bad.stalled });
          packRetry.noteFailure('asr_' + bad.code, reason);
          prep.failedPackId = 'asr_' + bad.code;
          prep.failedReason = reason;
          prep.stalled = true;
          prep.readyUntil = 0;
          canvas.view('state');
          return;
        }
        for (const code of missingAsr) {
          prep.assets.asr[code] = true;
          packRetry.noteSuccess('asr_' + C.baseCode(code));
        }
      }
      prep.stalled = false;
      prep.readyUntil = Date.now() + 4000;
    } catch (e) {
      if (warmJob !== job) return;
      if (e && e.reason === 'cancelled') return;
      prep.stalled = true;
      prep.readyUntil = 0;
    } finally {
      if (warmJob === job) {
        prep.running = false;
        prep.probed = true;
        inflight = null;
        canvas.view('state');
        if (prep.readyUntil) setTimeout(() => canvas.view('state'), 4200);
      }
    }
  }
  function cancellable(promise) {
    let rejectCancel = null;
    const gate = new Promise((_res, rej) => { rejectCancel = rej; });
    const raced = Promise.race([promise, gate]);
    raced.cancel = () => { if (rejectCancel) rejectCancel({ reason: 'cancelled' }); };
    return raced;
  }
  function racePack(promise) {
    let timer = null;
    const timeout = new Promise((_res, rej) => {
      timer = setTimeout(() => {
        const e = new Error('stt-timeout');
        e.mtSttTimeout = true;
        e.reason = 'timeout';
        rej(e);
      }, PackProgress.ASR_PACK_TIMEOUT_MS);
    });
    return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer); });
  }
  async function retryPacks() {
    // 重试必须**真的重新发起**（第 4 轮问题 2）：清掉这一门缓存的结论、撤掉还挂着的那次
    // ensureAssets，再走和进场/切语言同一条「探针 → 缺则 ensureAssets（重发 stt-assets）」的路。
    // 原来 `if (!prep.stalled) return;` + 只重探针 ⇒ 探针结论过时的时候点了等于没点。
    //
    // BEL-326：先过与首启包屏同一份冷却 / 24h 上限；被挡住时连重探/删候选都不做。
    // 正在自动补包（含 5s 自动再跑窗口）时也不接受第二次用户手势。
    if (prep.running) return;
    const pending = [];
    if (!prep.assets.vad) pending.push('vad');
    if (!prep.assets.lid) pending.push('lid');
    for (const code of pairLangs()) {
      if (!prep.assets.asr[code]) pending.push('asr_' + C.baseCode(code));
    }
    const gate = packRetry.gateFor(pending, 'user', Date.now());
    if (gate && gate.ok === false) {
      prep.retryGate = gate;
      prep.failedPackId = gate.packId || prep.failedPackId;
      prep.stalled = true;
      canvas.view('state');
      return;
    }
    prep.retryGate = null;
    if (prep.forCode) prep.assets.asr[prep.forCode] = false;
    prep.stalled = false;
    if (inflight && inflight.cancel) { try { inflight.cancel(); } catch (_) {} }
    inflight = null;
    // BEL-327：load/other 的手动重试先删本地候选（一次限额），再走同一条补包路。
    if (lastVadFailReason && vadRepairBudget.take(lastVadFailReason)) {
      const vm = vadModel();
      if (vm && typeof NativeSpeech !== 'undefined' && NativeSpeech.resetVad) {
        try { await NativeSpeech.resetVad(vm); } catch (_) {}
      }
    }
    nextAttemptSource = 'user';
    warmPacks();
  }
  async function resetPackRetryAndRetry() {
    if (prep.running) return;
    const pending = [];
    if (!prep.assets.vad) pending.push('vad');
    if (!prep.assets.lid) pending.push('lid');
    for (const code of pairLangs()) {
      if (!prep.assets.asr[code]) pending.push('asr_' + C.baseCode(code));
    }
    if (prep.failedPackId && pending.indexOf(prep.failedPackId) < 0) pending.push(prep.failedPackId);
    packRetry.resetManualCap(pending.length ? pending : undefined, Date.now());
    await retryPacks();
  }
  /** 点一下：开 / 停收音（改稿 D 的核心）。返回 false = 没接（字幕模式 / 设备不支持 / 这一侧还没下好）。 */
  function pttToggle(side) {
    if (mode === 'subtitle') return false;                 // 字幕是单向的，没有「谁在说」
    // 没授权麦克风：复用既有那句「麦克风被拒绝」（不新增说法）。`__mtMicDenied` 由 Debug 的
    // 测试桥 micPermission('denied') 设置，正式包里没人设它 ⇒ 这段是死代码。
    if (typeof window !== 'undefined' && window.__mtMicDenied) { halt('denied'); return false; }
    if (!liveCapable()) return false;                      // 灰掉（原因见 pttView）
    if (!talkSideReady(side)) { flashNotReady(side); return false; }
    // 已经在收音（ptt 非空）：**同侧 = 停止**（任何相位都算 —— 正在准备中也该能停）；
    // 异侧 = 换边（准备中就直接改侧，等管道起来就按新侧走）。
    if (ptt) {
      if (ptt.side === side) { pttStop(); return true; }
      // 点另一个键 = 先收口这一句、再换边。**收口要立刻把尾巴放出来**（同 pttStop 的道理）：
      // 只 cut 不说话时，串句器要等 STREAM_FLUSH_MS(1200ms) 空闲才放 —— 而换过去之后麦克风
      // 还在收音，环境音会一直喂半句、空闲永远不来，这一句就悬在那儿不落行（round F P-03 实测）。
      const oldBase = pttLangOf(ptt.side);
      const oldLoc = localeForBase(oldBase);
      const freshOldPartial = !!(partialBy[oldBase] && (Date.now() - (partialBy[oldBase].at || 0)) < PARTIAL_TTL_MS);
      const hadPending = !!(freshOldPartial
        || (seg && seg.pending && seg.pending(oldLoc))
        || (cutter && cutter.pending && cutter.pending(oldLoc)));
      if (phase === 'listening') {
        drainGateHeld();
        pttCut();
        // 模型断句路：旧一侧的缓冲 force 收尾（remainder 必须为空；cut 出去的收口片会晚
        // 0.4–0.9s 到，由 pttSwitch 宽限放进缓冲，再由 idle 触发兜住）。
        if (seg) { try { seg.settle('switch'); } catch (_) {} }   // 唯一收尾出口：等待中的强制送
        try { if (cutter && cutter.flushAll) cutter.flushAll(); } catch (_) {}   // 旧路（字幕/降级引擎）
      }
      // BEL-346 (A-45 / B-21): 换边立刻清空上一轮半句与增量暂定译文、取消未结算的旧路补收/候补，
      // 防止上一轮的 "请..." 悬在界面上或把旧侧噪声串进新轮。
      clearPartials();
      if (inc) { try { inc.reset(); } catch (_) {} }
      try { attribCatchupClear(); } catch (_) {}
      if (xferGate) { try { xferGate.cancel(); } catch (_) {} }
      pttSwitch = { from: oldBase, at: Date.now(), used: false, hadPending };
      pttBegin(side);
      canvas.view('now');
      canvas.view('state');
      return true;
    }
    // BEL-273：开麦前过权限门。未决定先解释、拒绝给「去设置」，被挡的这一次记在 pending。
    if (!micPermCanStart({ kind: 'ptt', side })) return false;
    // 开始收音。**顺序不能反**：`start()` 内部会 `pttAbort()`（清收音态），先设会被它清掉。
    if (pttStopTimer) { clearTimeout(pttStopTimer); pttStopTimer = 0; pttStopDeadline = 0; }   // 收尾间隙里又点了 ⇒ 继续录
    if (phase === 'idle' || phase === 'ended') start();
    else if (phase === 'paused' || phase === 'halted') resumeByUser();
    pttBegin(side);
    canvas.view('state');
    return true;
  }
  /// 停止收音：先把这一句**收口**（cut），再**手动 flush 串句器的尾巴**，然后关麦 / 清灵动岛。
  /// 两条都必要：
  ///   · cut：让识别器把这一句定稿；
  ///   · flushAll：串句器的尾巴本来要等 `STREAM_FLUSH_MS`(1200ms) 才放出（收口后的 final
  ///     常不带句号），而这里 450ms 后就 `pause()` 关 socket 了 —— 不主动放，刚说的那句会被丢掉
  ///     （2026-10-09 test:mac P-02 实测：行落不下来）。
  // 收口（按住说停 / 换边 / 结束）时把句头闸扣住的那一小片放行 —— 它没有等到下一片，
  // 直接当一条定稿送（2026-10-10 用户裁定；低置信单词「Yes.」就是这样被静默丢掉的）。
  // 句头闸的诊断（gate:hold / gate:release / gate:drop）：计数 + 截短原文（≤200，内部诊断）
  function gateDiag(kind, text, why) { diagBump('gate', String(kind).replace(/^gate:/, ''), { text, why }); }
  // 路由器（listen-core）的诊断：kind 形如 'emit:trim-dup' / 'rescue:replace'，按 ':' 拆成
  // 桶名与原因（R12 第十轮：方案 1 的补救去重与方案 2 的重复前缀裁剪都要留痕）。
  function routerDiag(kind, extra) {
    const s = String(kind || '');
    const i = s.indexOf(':');
    const bucket = i > 0 ? s.slice(0, i) : 'seg';
    const reason = i > 0 ? s.slice(i + 1) : s;
    diagBump(bucket, reason, extra);
    try {
      if (rescueObs && bucket === 'rescue' && (reason === 'trim' || reason === 'nomatch' || reason === 'lead')) {
        rescueObs.noteDiagRescue(reason);
      }
    } catch (_) {}
  }
  // 裁决=放行：这条片已经过完所有闸（朗读/归属/回声/置信）——直接进账本，不再重新裁决。
  // 进账本的唯一出口（模型断句缓冲或旧串句器）。对话路先过串台闸；字幕路 xtalkGate 恒为 null。
  // 区间仍走 asrOptsFromFinal：串台闸只决定留哪一句，不改端点、不收成点。
  function rawFeedRecognized(locale, text, opts) {
    const o = opts || {};
    const extra = {};
    if ('waited' in o) extra.waited = !!o.waited;
    if ('rescued' in o) extra.rescued = !!o.rescued;
    if ('force' in o) extra.force = !!o.force;
    const feedOpts = C.asrOptsFromFinal(o, extra);
    const feedBase = C.baseCode(locale);
    if (typeof o.speakerId === 'string' && o.speakerId.indexOf('spk_') === 0 && diarizationActive()) {
      feedOpts.speakerId = o.speakerId;
      if (feedBase) lastSpeakerByBase[feedBase] = o.speakerId;
    } else if (feedBase) {
      delete lastSpeakerByBase[feedBase];
    }
    if (seg && segRoute === 'model' && !segDegrade && mode === 'conv' && sock) seg.feed(locale, text, feedOpts);
    else if (cutter) cutter.add(locale, text, feedOpts);
    refreshPartial();
  }
  function feedRecognized(locale, text, opts) {
    if (!text) return;
    if (xtalkGate && mode === 'conv') {
      const o = opts || {};
      const k = liveKey(locale, text, o.t0, o.t1);
      if (liveOffered.has(k)) return;
      liveOffered.add(k);
      xtalkGate.offer(Object.assign({ locale, text }, o));
      return;
    }
    rawFeedRecognized(locale, text, opts);
  }
  function releaseGateText(locale, text, meta) {
    if (!text) return;
    const base = C.baseCode(locale);
    delete partialBy[base];
    // 方案 4：这条文字在句头闸里已经等过 idleMs（1.5s）才放行 —— 把那段等待算作「已等过一次空闲」，
    // 放行后直接送模型，不再等第二次空闲（waited=true，见 listen-core 的 feed）。
    // 方案 1（R12）：补救文字带着它的音频区间（rescued/t0/t1）一起进账本，供同区间 final 去重。
    const m = meta || {};
    const feedOpts = C.asrOptsFromFinal(m, { waited: true, rescued: !!m.rescued });
    if (typeof m.conf === 'number') feedOpts.conf = m.conf;
    if (typeof m.speakerId === 'string' && m.speakerId) feedOpts.speakerId = m.speakerId;
    feedRecognized(locale, text, feedOpts);
    refreshPartial();
  }
  function drainGateHeld() {
    if (!finalGate || !cfg) return;
    finalGate.flushAll();   // 立即放行（放行回调负责进账本 + 诊断 gate:release）
  }
  function pttStop() {
    if (pttStopTimer) clearTimeout(pttStopTimer);
    pttCut();
    try { if (cutter && cutter.flushAll) cutter.flushAll(); } catch (_) {}
    // R14 ②：点停时若中文路的候补已在等，就到此为止（转交或丢弃）；还没来的候补由 pause() 兜。
    if (xferGate) { try { xferGate.stop(); } catch (_) {} }
    // 模型断句路：收口片落进缓冲后由 pause() 里的 force 收尾统一送出（cut 的 final 晚
    // 0.4–0.9s 到，这里不抢 —— 抢了会把尾巴留在缓冲里没人管）。
    // 句头闸的放行**不在这里**（太早：final 还没进闸）——统一走 pttExit/pause 的「关麦前放行」。
    pttStopDeadline = Date.now() + PTT_STOP_GRACE_MS;
    pttStopTimer = setTimeout(() => { pttStopTimer = 0; pttStopDeadline = 0; commitPendingPttPartial(); pause('user'); }, PTT_STOP_GRACE_MS);
    canvas.view('state');
  }
  /** 方案 1（单一入口）：进入收音态。`seg.setPtt(true)` **只在这里**做。
   *  交互是「点一下开始/点一下停」= 自动听（连续收听）⇒ 第二次空闲仍用 0.8s（SEG_RELEASE_MS）；
   *  「按住说」1.5s 那条参数与 setPtt 解耦（listen-core 的 setHold），当前 App 不用。 */
  /** 把当前收音态套到当前 seg 上。`seg.setPtt(...)` **只在这里**调（方案 1 的单一入口）。
   *  为什么还要在 start() 里再调一次：`start()` 异步，`pttBegin` 先于新 `seg` 建好，
   *  新路由器一开始并不知道自己处在「按键收音」里。 */
  function pttApplySeg() {
    if (seg) { try { seg.setPtt(!!ptt); } catch (_) {} }
  }
  function pttBegin(side) {
    ptt = { side };
    pttForceOn(side);
    pttApplySeg();
    try { if (deviceBridge() && NativeSpeech.lidPause) NativeSpeech.lidPause(true, pttLangOf(side)); } catch (_) {}
    try { attribCatchupFlush(); } catch (_) {}
  }
  /** 方案 1（单一入口）：退出收音态。清收音态 + 强制语言 + 原生判定暂停 + seg.setPtt(false)。 */
  function pttExit() {
    ptt = null;
    pttForceOff();
    pttApplySeg();
    try { if (deviceBridge() && NativeSpeech.lidPause) NativeSpeech.lidPause(false); } catch (_) {}
  }
  /** 停止收音 / 具名停止 / 结束 / 暂停 / 新一场：这一句丢掉，收音态与强制语言一起清。
   *  唯一出口 —— pause/halt/end/leave/start 都走它，免得四条路各清一遍、漏掉一条。
   *  注意：放行句头闸**不在这里**（调用方在关麦前单独调用 drainGateHeld()，
   *  因为 hold 的片要等 final 到 —— pttStop 之后 0.4–0.9s，不能在这之前放）。 */
  function pttAbort() {
    if (pttStopTimer) { clearTimeout(pttStopTimer); pttStopTimer = 0; }
    pttStopDeadline = 0;
    if (!ptt && !pttForce) return;
    pttExit();
  }
  function pttHintFor(chrome, lang) {
    if (chrome.hint === 'preparing') {
      const code = FirstRun.baseCode(lang);
      // 百分比只属于正在下的那一门。另一侧不许借走上一门留下的 100。
      const pct = (prep.forCode && code === prep.forCode) ? (prep.pct || 0) : 0;
      // BEL-184: 没在真下（首帧 pct 尚为 0）就不报百分比，改说在检查语言包。
      if (!(pct > 0)) return t('listen_ptt_checking', '准备中 · 正在检查语言包');
      return t('listen_ptt_preparing', '准备中 · {lang} 下载 {pct}%')
        .replace('{lang}', endonymOf(lang)).replace('{pct}', String(pct));
    }
    if (chrome.hint === 'recording') return t('listen_ptt_recording', '● 正在录 · 点一下停');
    return t('listen_ptt_tap_start', '点一下开始');
  }
  function pttView() {
    const sub = mode === 'subtitle';
    // BEL-184: cfg 由 readCfg() 异步写入、prep 也要等探针。首帧/未进面不得画成「准备中 0%」。
    if (!sub && (!cfg || !prep.probed)) {
      const loadingHint = t('listen_ptt_loading', '正在读取设置…');
      return {
        shown: true,
        loading: true,
        mineSide: 'me',
        otherSide: 'other',
        mineLabel: t('listen_ptt_loading_label', '说本机语言'),
        otherLabel: t('listen_ptt_loading_other', '对方的语言'),
        mineHint: loadingHint,
        otherHint: loadingHint,
        activeSide: '',
        disabled: true,
        mineDisabled: true,
        otherDisabled: true,
        whyText: t('listen_ptt_loading_why', '正在读取设置与语言包，请稍候…'),
      };
    }
    const canUse = !sub && liveCapable();
    // 方案 B waiting：系统框在飞 ⇒ 双键置灰，等待文案走行内 note（不把某一侧 PTT
    // 改成「等待系统授权…」当第三颗主按钮）。
    const permWaiting = !sub && micPermRequired() && micPerm.state === 'prompted';
    // 高亮只在这一侧真的在录（相位已经是 listening）。没下好的那一侧保持灰，不亮成「正在录」。
    const on = !!ptt && phase === 'listening';
    const mineChrome = FirstRun.talkChrome({
      sideReady: talkSideReady('me'),
      recording: !!(ptt && ptt.side === 'me'),
      phase, blocked: !canUse,
    });
    const otherChrome = FirstRun.talkChrome({
      sideReady: talkSideReady('other'),
      recording: !!(ptt && ptt.side === 'other'),
      phase, blocked: !canUse,
    });
    return {
      // 对话页永远显示这两个键（它们就是这一页唯一的启停控件）。
      shown: !sub,
      mineSide: 'me',
      otherSide: 'other',
      mineLabel: pttPhrase(t('listen_ptt_say', '说{lang}'), langLabel(cfg && cfg.myLang)),
      // 两个键的小字都**跟界面语言**（改稿 D，2026-10-09 用户定）：未收音「点一下开始」，
      // 收音中「● 正在录 · 点一下结束」。没就绪的那一侧改成「准备中 · 语言本名 下载 xx%」。
      mineHint: pttHintFor(mineChrome, cfg && cfg.myLang),
      otherLabel: langLabel(cfg && cfg.otherLang),
      otherHint: pttHintFor(otherChrome, cfg && cfg.otherLang),
      activeSide: on ? ptt.side : '',
      disabled: permWaiting || mineChrome.disabled,
      mineDisabled: permWaiting || mineChrome.disabled,
      otherDisabled: permWaiting || otherChrome.disabled,
      whyText: sub
        ? t('listen_ptt_subtitle_only', '实时字幕模式没有对话收音键')
        : canUse
          ? ((mineChrome.hint === 'preparing' || otherChrome.hint === 'preparing')
            ? t('listen_ptt_preparing_why', '正在准备本机识别包…')
            : '')
          : needText(unavailableReason()),
    };
  }
  // 这里曾经有一道「整句落行要判词稳住 1.5s」的闸（2026-10-08 上午，`1ae1280a`）—— 为挡 whisper
  // 首判错导致的一行错语言。**默认引擎换成 ECAPA 后撤掉了**：那道闸的前提是 whisper 的判词乱跳
  // （实测每场 27–36 次变更），而 ECAPA 每场恒为 1 次稳定判词 ⇒ 闸只会白等、还会推迟第一行。
  // 前提若回来（把 lidEngine 设成 whisper 做对照），那一行错语言是**已知缺口**，见 learning-design §9.6.1.10。
  // LID 模型清单（app/device-models.config.js 的 MT_DEVICE_LID）；只在 App 包里。
  function lidModel() {
    try {
      if (typeof mtDeviceLidModelsFor !== 'function') return null;
      const engine = cfg && cfg.lidEngine === 'whisper' ? 'whisper' : 'ecapa';
      return mtDeviceLidModelsFor(Registry.flavor() || 'global', {
        engine,
        // BEL-188：ECAPA 只算这两门的 LLR，少于两门就永远不出判词。「自动」字幕必须把
        // deviceLocales() 解析出来的真实 locale 给它 —— 字面量 'auto' 会被 native 的
        // labels 过滤掉，只剩一门 ⇒ LLR 恒为 0 ⇒ 所有 final 被 attrib 丢掉。
        langs: cfg ? C.lidPairLangs(cfg, deviceLocales(cfg)) : [],
        threshold: (cfg && Number(cfg.lidThreshold)) || 6,
        cpuOnly: !!(cfg && cfg.lidCpuOnly),
        trace: !!(cfg && cfg.lidTrace),
        rewriteFix: !(cfg && cfg.lidRewriteFix === false),
      });
    } catch (_) { return null; }
  }
  // VAD 模型清单（app/device-models.config.js 的 MT_DEVICE_VAD）；只在 App 包里。
  function vadModel() {
    try {
      if (typeof mtDeviceVadFor !== 'function') return null;
      return mtDeviceVadFor(Registry.flavor() || 'global');
    } catch (_) { return null; }
  }
  // Smart Turn BM12 语义轮次检测清单（BEL-415B，domain-design §2.4 Rule 11）；后台静默预热，绝不阻塞听译。
  let smartTurnWarmStarted = false;
  function turnModel() {
    try {
      if (typeof mtDeviceSmartTurnFor !== 'function') return null;
      return mtDeviceSmartTurnFor(Registry.flavor() || 'global');
    } catch (_) { return null; }
  }
  function warmSmartTurn() {
    if (smartTurnWarmStarted) return;
    const tm = turnModel();
    if (!tm || typeof NativeSpeech === 'undefined' || !NativeSpeech || !NativeSpeech.turnProbe || !NativeSpeech.ensureTurn) return;
    smartTurnWarmStarted = true;
    (async () => {
      try {
        const pr = await NativeSpeech.turnProbe(tm);
        if (pr && pr.ok) return;
        if (typeof ModelSources !== 'undefined' && ModelSources && typeof ModelSources.run === 'function') {
          await ModelSources.run([tm], Registry.flavor() || 'global', (spec) => NativeSpeech.ensureTurn(spec[0]));
        } else {
          await NativeSpeech.ensureTurn(tm);
        }
      } catch (_) {
        // 失败不阻塞听译；原生自动回退 BEL-408 标准静默窗。
        smartTurnWarmStarted = false;
      }
    })();
  }
  // BEL-470：端侧双分支流式语音降噪（GTCRN-2x C=32 v2，607 KB MIT）；后台静默预热，绝不阻塞听译。
  let denoiseWarmStarted = false;
  function denoiseModel() {
    try {
      if (typeof mtDeviceDenoiseFor !== 'function') return null;
      return mtDeviceDenoiseFor(Registry.flavor() || 'global');
    } catch (_) { return null; }
  }
  function warmDenoise() {
    if (denoiseWarmStarted) return;
    const dm = denoiseModel();
    if (!dm || typeof NativeSpeech === 'undefined' || !NativeSpeech || !NativeSpeech.denoiseProbe || !NativeSpeech.ensureDenoise) return;
    denoiseWarmStarted = true;
    (async () => {
      try {
        const pr = await NativeSpeech.denoiseProbe(dm);
        if (pr && pr.ok) return;
        if (typeof ModelSources !== 'undefined' && ModelSources && typeof ModelSources.run === 'function') {
          await ModelSources.run([dm], Registry.flavor() || 'global', (spec) => NativeSpeech.ensureDenoise(spec[0]));
        } else {
          await NativeSpeech.ensureDenoise(dm);
        }
      } catch (_) {
        // 失败不阻塞听译；原生自动零开销透传 Branch A Raw。
        denoiseWarmStarted = false;
      }
    })();
  }
  // ── BEL-472：端侧 12+1 语零改写标点切分器 v2（§2.4 Rule 15 + §2.9 Rule 5）────
  // D2 硬件分档：high_spec / desktop_pro 默认启用；内存告警逐出或零改写自检失败时静默回落 streamCutter。
  let punctWarmStarted = false;
  let punctReady = false;
  let punctTierAllowed = false;
  let punctSessionActive = false;
  function punctModel() {
    try {
      if (typeof mtDevicePunctFor !== 'function') return null;
      return mtDevicePunctFor(Registry.flavor() || 'global');
    } catch (_) { return null; }
  }
  function resolvePunctTierAllowed() {
    try {
      if (typeof NativeSpeech === 'undefined' || !NativeSpeech) return false;
      const caps = typeof NativeSpeech.hwCapsResult === 'function' ? NativeSpeech.hwCapsResult() : null;
      const tier = (caps && caps.tier) || (isMacHost() ? 'desktop_pro' : 'standard');
      if (typeof NativeSpeech.punctDefaultEnabledForTier === 'function') {
        return !!NativeSpeech.punctDefaultEnabledForTier(tier);
      }
      return tier === 'high_spec' || tier === 'desktop_pro';
    } catch (_) { return false; }
  }
  function warmPunct() {
    if (punctWarmStarted) return;
    const pm = punctModel();
    if (!pm || !pm.hostedReady || typeof NativeSpeech === 'undefined' || !NativeSpeech || !NativeSpeech.punctProbe) return;
    punctTierAllowed = resolvePunctTierAllowed();
    punctWarmStarted = true;
    (async () => {
      try {
        const pr = await NativeSpeech.punctProbe(pm);
        if (pr && pr.ok) { punctReady = true; return; }
        if (!punctTierAllowed || !NativeSpeech.ensurePunct) return;
        if (typeof ModelSources !== 'undefined' && ModelSources && typeof ModelSources.run === 'function') {
          await ModelSources.run([pm], Registry.flavor() || 'global', (spec) => NativeSpeech.ensurePunct(spec[0]));
        } else {
          await NativeSpeech.ensurePunct(pm);
        }
        const pr2 = await NativeSpeech.punctProbe(pm);
        punctReady = !!(pr2 && pr2.ok);
      } catch (_) {
        // 失败不阻塞听译；静默回落 streamCutter。
        punctReady = false;
        punctWarmStarted = false;
      }
    })();
  }

  // ── BEL-474：端侧低音量说话人声纹分离与本机自声抑制（CAM++ v2 · §2.4 Rule 16 · B+）──
  let speakerReady = false;
  let speakerHasSelf = false;
  let speakerEvicted = false;
  let sessionSelfSuppress = false;
  let lastSpeakerByBase = {};
  function speakerModel() {
    try {
      if (typeof mtDeviceSpeakerFor !== 'function') return null;
      return mtDeviceSpeakerFor(Registry.flavor() || 'global');
    } catch (_) { return null; }
  }
  function applySpeakerStateSnap(st) {
    if (!st || typeof st !== 'object') return;
    speakerHasSelf = !!st.hasSelf;
    if (st.state === 'evicted' || st.reason === 'memory') {
      speakerEvicted = true;
      speakerReady = false;
    } else if (st.ok) {
      speakerEvicted = false;
      speakerReady = true;
    } else {
      speakerReady = false;
    }
    try { canvas.view('speaker'); canvas.view('history'); } catch (_) {}
  }
  function diarizationActive() {
    return !!(cfg && cfg.listenSpeakerSep && speakerReady && !speakerEvicted);
  }
  function selfSuppressActive() {
    return !!(diarizationActive() && sessionSelfSuppress && speakerHasSelf);
  }
  function stampSpeaker(row, spkId) {
    if (!row || !diarizationActive()) return;
    const id = String(spkId || '');
    if (id.indexOf('spk_') === 0) row.speakerId = id;
  }
  function syncSpeakerBridge(c) {
    const useCfg = c || cfg;
    const enabled = !!(useCfg && useCfg.listenSpeakerSep);
    sessionSelfSuppress = !!(useCfg && useCfg.listenSelfSuppress);
    if (typeof NativeSpeech === 'undefined' || !NativeSpeech || !NativeSpeech.available || !NativeSpeech.available()) {
      speakerReady = false;
      return;
    }
    const sm = speakerModel();
    if (!enabled) {
      speakerEvicted = false;
      try { if (NativeSpeech.speakerConfigure) NativeSpeech.speakerConfigure({ enabled: false, selfSuppression: false }); } catch (_) {}
      canvas.view('speaker');
      return;
    }
    (async () => {
      try {
        if (sm && NativeSpeech.speakerProbe) {
          const pr = await NativeSpeech.speakerProbe(sm);
          applySpeakerStateSnap(pr);
          if (NativeSpeech.speakerConfigure) {
            NativeSpeech.speakerConfigure({
              enabled: !!(pr && pr.ok),
              selfSuppression: !!(pr && pr.ok && sessionSelfSuppress && pr.hasSelf),
            });
          }
        }
      } catch (_) {}
    })();
  }
  function reloadSpeaker() {
    const sm = speakerModel();
    if (!sm || typeof NativeSpeech === 'undefined' || !NativeSpeech || !NativeSpeech.speakerProbe) return;
    speakerEvicted = false;
    (async () => {
      try {
        const pr = await NativeSpeech.speakerProbe(sm);
        applySpeakerStateSnap(pr);
        if (pr && pr.ok && NativeSpeech.speakerConfigure) {
          NativeSpeech.speakerConfigure({
            enabled: !!(cfg && cfg.listenSpeakerSep),
            selfSuppression: !!(cfg && cfg.listenSpeakerSep && sessionSelfSuppress && pr.hasSelf),
          });
        }
      } catch (_) {}
    })();
  }
  function setSelfSuppress(on) {
    sessionSelfSuppress = !!on;
    if (cfg) cfg.listenSelfSuppress = sessionSelfSuppress;
    try { chrome.storage.local.set({ listenSelfSuppress: sessionSelfSuppress }); } catch (_) {}
    try {
      if (typeof NativeSpeech !== 'undefined' && NativeSpeech && NativeSpeech.speakerConfigure) {
        NativeSpeech.speakerConfigure({
          enabled: !!(cfg && cfg.listenSpeakerSep && speakerReady && !speakerEvicted),
          selfSuppression: !!(cfg && cfg.listenSpeakerSep && sessionSelfSuppress && speakerHasSelf && speakerReady && !speakerEvicted),
        });
      }
    } catch (_) {}
    canvas.view('speaker');
  }
  function restoreSuppressedRow(row) {
    if (!row || !row.selfSuppressed) return;
    row.selfSuppressed = false;
    row.speakerRestored = true;
    canvas.view('history');
    retranslate(row, false);
  }
  function speakerView() {
    const enabled = !!(cfg && cfg.listenSpeakerSep);
    const ready = !!(enabled && speakerReady && !speakerEvicted);
    return {
      enabled,
      ready,
      hasSelf: speakerHasSelf,
      evicted: !!(enabled && speakerEvicted),
      selfSuppress: !!sessionSelfSuppress,
      quickToggleShown: !!(ready && speakerHasSelf),
      pillLabel: t('listen_self_suppress_pill', '过滤自声'),
      evictedText: t('speaker_evicted_listen', '内存吃紧：声纹标签已自动让位，听译照常进行'),
      reloadLabel: t('speaker_evicted_reload', '恢复'),
    };
  }
  // SenseVoice 清单（BEL-19 E1）；只在 Debug 臂 e1_b1 时随 stt-start 下发。
  function senseVoiceModel() {
    try {
      if (typeof mtDeviceSenseVoiceFor !== 'function') return null;
      return mtDeviceSenseVoiceFor(Registry.flavor() || 'global');
    } catch (_) { return null; }
  }
  // 画当前该显示的那一路半句（只有 LID 那一路会进 partialBy，见 pickPartial）。
  // 第二轮 P1-6：实时框 = **缓冲里尚未出行的全部文字** + 当前识别中的文字，一直显示到对应行
  // 出来（`segEmit` 才清）。缓冲文字不受 PARTIAL_TTL_MS（2.5s）影响 —— 那段是「说过、还没出行」，
  // 不是过期识别。
  function segBufferedText() {
    if (seg) {
      try {
        const bufs = ((seg.state() || {}).bufs || []).filter((b) => b.len > 0);
        if (bufs.length) {
          const t = seg.pending(bufs[0].locale) || '';
          if (t) return t;
        }
      } catch (_) {}
    }
    if (cutter && typeof cutter.pending === 'function') {
      try {
        const pick = pickPartial();
        const loc = pick && pick.base ? C.toLocale(pick.base) : '';
        const t = (loc && cutter.pending(loc)) || cutter.pending() || '';
        if (t) return t;
      } catch (_) {}
    }
    return '';
  }
  function partialMatchesUtterance(curPartial, curRec, origText) {
    const origN = C.normDupText(origText);
    if (!origN) return false;
    const recN = C.normDupText(curRec);
    const partN = C.normDupText(curPartial);
    if (recN && (recN === origN || recN.startsWith(origN))) return true;
    if (partN && (partN === origN || partN.startsWith(origN))) return true;
    if (origN.length >= C.SEG_DUP_MIN && partN && partN.indexOf(origN) >= 0) return true;
    return false;
  }
  function refreshPartial() {
    const pick = pickPartial();
    // 回声闸要拦**半句**，而且要**先判再赋值**（2026-10-10 修）：原来 `partial = pick.text`
    // 在前、判完回声只 return，partial 已被换成回声文本 —— canvas.view('now') 照样把它画
    // 出来，边说边译还会拿它发增量翻译（钱花出去了，环才断在定稿那层）。
    const rec = (pick && pick.text && !echo.isEcho(pick.text, now())) ? pick.text : '';
    partialRec = rec;   // P1-6：斜体暂定译文的 result 比对用**识别中文字**，不跟合并后的 partial 比
    partial = C.joinFrag(segBufferedText(), rec);
    if (partialTr && (!partial || !partialMatchesUtterance(partial, rec, partialTrFor))) {
      partialTr = '';
      partialTrFor = '';
    }
    // 斜体暂定译文仍只喂「当前识别中的文字」（rec）—— 缓冲那部分已经/即将由断句模型翻译，
    // 再走一次增量翻译就是重复计费（界面显示用合并后的 partial）。
    if (inc) inc.onPartial(rec);
    canvas.view('now');
    if ((partial && LETTER_RE.test(partial)) || (partialTr && LETTER_RE.test(partialTr))) {
      subShow(partial, partialTr, true);
    }
  }
  // 识别器只开已经装好的语言。按住的那一侧若已就绪，一定在里面。
  // 缺包的另一侧留在后台下，不塞进这次 stt-start —— 塞进去原生会以 assets 失败，
  // 自动重连再把没装的语言拉下来并开麦（2026-10-11 真机 G1 / G4）。
  function sessionLocales() {
    const all = deviceLocales(cfg).filter(Boolean);
    const held = ptt ? C.toLocale(pttLangOf(ptt.side)) : '';
    const out = [];
    for (const loc of all) {
      const code = FirstRun.baseCode(loc);
      if (code && prep.assets.asr[code] && out.indexOf(loc) < 0) out.push(loc);
    }
    if (held && ptt && talkSideReady(ptt.side) && out.indexOf(held) < 0) out.unshift(held);
    if (out.length) return out;
    if (held) return [held];
    return all;
  }
  function openDevice(myGen) {
    liveOffered = new Set();
    attribCatchupFlush = () => {};
    attribCatchupClear = () => {};
    if (xferGate) { try { xferGate.cancel(); } catch (_) {} xferGate = null; }   // R14：重连时清掉旧场的候补计时器
    if (xtalkGate) { try { xtalkGate.cancel(); } catch (_) {} xtalkGate = null; }
    const locales = sessionLocales();
    // ── 泰语 Grok 路由（1.21.2 产品开关；与原生互斥）────────────────────────────
    // 开关开且本场有 th 时，把 th 从原生 stt-start 里摘出来单独走 GrokStt：同一路 PCM 只喂
    // 一个识别器，避免双开双计费 / 双行。开关关、或本场没有 th ⇒ nativeLocales 保持 null，
    // 下面走原来那条单路 NativeSpeech.sttOpen（基线逐字同形）。
    let nativeLocales = null;
    let thaiLocale = '';
    if (cfg && cfg.thaiGrokStt === true) {
      nativeLocales = [];
      for (const loc of locales) {
        if (C.baseCode(loc) === 'th') { if (!thaiLocale) thaiLocale = loc; }
        else nativeLocales.push(loc);
      }
    }
    const grokRoute = !!(nativeLocales && thaiLocale);
    const me = C.toLocale(cfg.myLang);
    const rawCut = C.makeStreamCutter((locale, sent, info) => {
      if (myGen !== gen || cutter !== cut || !sock) return;
      const base = C.baseCode(locale);
      const spkId = (info && info.speakerId) || (base ? lastSpeakerByBase[base] : '');
      onFinal(sent, { who: locale === me ? 'me' : 'them', locale, asr: info && info.asr, speakerId: spkId });
    });
    // BEL-472（§2.4 Rule 15 + §2.9 Rule 5）：一条会话只选一次路。
    // 非 LLM 模型断句路（实时字幕 / Google / qwen-mt / 降级回退）且 Punct v2 已就绪时，
    // 经零改写端侧标点切分器确定性断句；逐出或失败则静默回落 rawCut（streamCutter），绝不丢字。
    const punctAvail = !!(punctReady || (typeof NativeSpeech !== 'undefined' && NativeSpeech && NativeSpeech.punctResult && NativeSpeech.punctResult().ok));
    const canUsePunct = !!(
      !(segRoute === 'model' && seg && !segDegrade && mode === 'conv')
      && punctAvail
      && (punctTierAllowed || resolvePunctTierAllowed() || punctReady)
      && typeof NativeSpeech !== 'undefined' && NativeSpeech && typeof NativeSpeech.punctSegment === 'function'
    );
    punctSessionActive = canUsePunct;
    const cut = !canUsePunct ? rawCut : (() => {
      let active = true;
      const pendingByLoc = Object.create(null);
      const metaByLoc = Object.create(null);
      const timerByLoc = Object.create(null);
      const chainByLoc = Object.create(null);
      const IDLE_FLUSH_MS = 1800;

      const emitText = (locale, segText, meta) => {
        const s = String(segText || '').trim();
        if (!s || myGen !== gen || cutter !== cut || !sock) return;
        const base = C.baseCode(locale);
        const spkId = (meta && meta.speakerId) || (base ? lastSpeakerByBase[base] : '');
        onFinal(s, { who: locale === me ? 'me' : 'them', locale, asr: meta && meta.asr, speakerId: spkId });
      };
      const clearTimer = (locale) => {
        if (timerByLoc[locale]) { clearTimeout(timerByLoc[locale]); delete timerByLoc[locale]; }
      };
      const fallbackRaw = (locale, text, meta) => {
        active = false;
        punctSessionActive = false;
        clearTimer(locale);
        const carry = pendingByLoc[locale] || '';
        delete pendingByLoc[locale];
        const joined = carry ? C.joinFrag(carry, text || '') : String(text || '');
        if (joined) rawCut.add(locale, joined, meta || metaByLoc[locale] || {});
      };
      const runSegment = (locale, flush) => {
        const prev = chainByLoc[locale] || Promise.resolve();
        const next = prev.then(async () => {
          if (myGen !== gen || cutter !== cut || !sock) return;
          const text = String(pendingByLoc[locale] || '').trim();
          const meta = metaByLoc[locale] || {};
          if (!text) return;
          if (!active) {
            delete pendingByLoc[locale];
            rawCut.add(locale, text, meta);
            if (flush && rawCut.flush) rawCut.flush(locale);
            return;
          }
          delete pendingByLoc[locale];
          clearTimer(locale);
          let res = null;
          try {
            res = await NativeSpeech.punctSegment(text, locale, !!flush, 1500);
          } catch (_) { res = null; }
          if (myGen !== gen || cutter !== cut || !sock) return;
          if (!res || !res.ok) {
            fallbackRaw(locale, text, meta);
            if (flush && rawCut.flush) rawCut.flush(locale);
            return;
          }
          const segs = Array.isArray(res.segments) ? res.segments : [];
          for (const s of segs) emitText(locale, s, meta);
          const tail = String(res.tail || '').trim();
          if (tail) {
            if (!flush && res.holdTail) {
              pendingByLoc[locale] = pendingByLoc[locale] ? C.joinFrag(tail, pendingByLoc[locale]) : tail;
              clearTimer(locale);
              timerByLoc[locale] = setTimeout(() => { runSegment(locale, true); }, IDLE_FLUSH_MS);
            } else {
              emitText(locale, tail, meta);
            }
          }
          refreshPartial();
        });
        chainByLoc[locale] = next.catch(() => {});
        return chainByLoc[locale];
      };
      return {
        add(locale, text, feedOpts) {
          if (!active) { rawCut.add(locale, text, feedOpts); return; }
          const t0 = String(text || '').trim();
          if (!t0) return;
          metaByLoc[locale] = feedOpts || {};
          pendingByLoc[locale] = pendingByLoc[locale] ? C.joinFrag(pendingByLoc[locale], t0) : t0;
          runSegment(locale, false);
        },
        flush(locale) {
          if (!active) { if (rawCut.flush) rawCut.flush(locale); return; }
          clearTimer(locale);
          if (pendingByLoc[locale]) runSegment(locale, true);
        },
        flushAll() {
          if (!active) { if (rawCut.flushAll) rawCut.flushAll(); return; }
          for (const loc of Object.keys(pendingByLoc)) {
            clearTimer(loc);
            if (pendingByLoc[loc]) runSegment(loc, true);
          }
        },
        cancel() {
          for (const loc of Object.keys(timerByLoc)) clearTimer(loc);
          for (const loc of Object.keys(pendingByLoc)) delete pendingByLoc[loc];
          if (rawCut.cancel) rawCut.cancel();
        },
        pending(locale) {
          if (!active) return rawCut.pending ? rawCut.pending(locale) : '';
          if (locale) return pendingByLoc[locale] || '';
          for (const loc of Object.keys(pendingByLoc)) {
            if (pendingByLoc[loc]) return pendingByLoc[loc];
          }
          return '';
        },
      };
    })();
    cutter = cut;
    const gate = C.makeFinalGate(Object.assign({}, routeDeps, {   // 低置信拉丁句头闸（唯一入口之内过）
      now: () => Date.now(), setTimeout: setTimeout, clearTimeout: clearTimeout, idleMs: C.SEG_IDLE_MS,
      onRelease: (locale, text, meta) => releaseGateText(locale, text, meta),   // 裁决=放行：进账本（已过闸）
      onDiag: (kind, text, why) => gateDiag(kind, text, why),
    }));
    finalGate = gate;
    const liveSpans = [];
    // BEL-337：只在对话 / PTT 上比较两路 final 的音频区间。字幕「只开视频语言」不经过这道闸。
    xtalkGate = (mode === 'conv') ? C.makeDualFinalArbiter({
      now: () => Date.now(), setTimeout, clearTimeout,
      onDiag: (kind, text, why) => gateDiag(kind, text, why),
      onCommit: (item) => {
        if (myGen !== gen || !item) return;
        rawFeedRecognized(item.locale, item.text, item);
      },
      onDrop: (item) => {
        if (myGen !== gen || !item) return;
        for (const s of liveSpans) {
          if (s.locale === item.locale && s.text === String(item.text || '').trim() && s.t0 === Number(item.t0) && s.t1 === Number(item.t1)) s.dropped = true;
        }
        if (!seg || !seg.dropWaitText) return;
        let pulled = false;
        try { pulled = !!seg.dropWaitText(item.locale, item.text); } catch (_) { pulled = false; }
        if (!pulled) gateDiag('xtalk:late', item.text, 'sent');
      },
    }) : null;
    const segActive = seg;   // 这一路 socket 存活期间喂的账本（closeSocket 不清 seg，重连接着喂）
    const useSeg = () => !!(segRoute === 'model' && seg && !segDegrade && mode === 'conv');
    // R14 ②：中文路纯拉丁短结果的候补转交（只限中文路 → 英文路）。等待一次空闲（自动听）或
    // 停止收音（点停）；等待期间英文路一有带字母的结果（含补救文字）就丢弃候补。
    const xfer = C.makeTransferGate({
      now: () => Date.now(), setTimeout, clearTimeout, waitMs: C.SEG_IDLE_MS,
      onDiag: (kind, extra) => routerDiag(kind, extra),
      canXfer: () => C.baseCode(lidPair()) === 'en' && useSeg() && !!sock,
      // 第 5 轮 0-b：转交执行前按目标语言再过一遍**同一道回声闸**（朗读中同语言硬闸 + 文字回声）。
      targetLang: () => 'en',
      playing: () => echo.playingLangs(Date.now()),
      isEcho: (s) => echo.isEcho(s, Date.now()),
      onXfer: (text, locale, cand) => {
        if (myGen !== gen || !text) return;
        // R15：候补转交已经等过那一次空闲（transfer gate 的 waitMs = SEG_IDLE_MS），
        // 入账带 waited ⇒ 路由器不再重复等第二个 1.5s 空闲（r14 g2 实测 4.08–4.49s → 目标 2–2.6s）。
        if (useSeg()) {
          const opts = C.asrOptsFromFinal(cand, { rescued: true, waited: true });
          if (cand && typeof cand.conf === 'number') opts.conf = cand.conf;
          feedRecognized(locale, text, opts);
        }
        refreshPartial();
      },
    });
    xferGate = xfer;
    // Both recognizers' positive-length finals, including ones attribution would
    // reject. Same-stretch and abutting decisions read this list before the
    // transfer prefilter (en-letter-pre) can drop a span, and before a rejected
    // final is thrown away without ever becoming a ledger row.
    function spanOf(ev) {
      if (!(xtalkGate && mode === 'conv') || !ev) return null;
      const t0 = Number(ev.t0), t1 = Number(ev.t1);
      const text = String(ev.text || '').trim();
      if (!text || !Number.isFinite(t0) || !Number.isFinite(t1) || !(t1 > t0)) return null;
      return {
        locale: ev.locale, base: C.baseCode(ev.locale), text, t0, t1, conf: ev.conf, ev,
        offered: false, dropped: false, xferHold: 0, abutNoted: false, mustKeep: false,
      };
    }
    function offerLive(s) {
      if (!s || s.dropped || !xtalkGate) return;
      if (s.xferHold) { clearTimeout(s.xferHold); s.xferHold = 0; }
      const k = liveKey(s.locale, s.text, s.t0, s.t1);
      if (liveOffered.has(k)) { s.offered = true; return; }
      liveOffered.add(k);
      s.offered = true;
      xtalkGate.offer({
        locale: s.locale, text: s.text, t0: s.t0, t1: s.t1, conf: s.conf,
        range_quality: s.ev && s.ev.range_quality,
        rescued: !!(s.ev && s.ev.rescued),
        waited: !!(s.ev && s.ev.waited),
        speakerId: (s.ev && typeof s.ev.speakerId === 'string') ? s.ev.speakerId : undefined,
      });
    }
    function noteAbut(s) {
      if (!s || s.abutNoted) return;
      s.abutNoted = true;
      gateDiag('xtalk:keep', s.text, 'abut');
    }
    function rememberSpan(s) {
      liveSpans.push(s);
      if (liveSpans.length > 16) liveSpans.shift();
    }
    function clearPartial(b) {
      delete partialBy[b];
      refreshPartial();
    }
    // BEL-337：attrib 换门补收队列（对话 / PTT）。字幕不装。不恢复已撤的旧定稿扣住队列。
    const attribCatchup = [];
    const lastCatchupMultiAt = {};
    function clearAttribCatchup() {
      for (const it of attribCatchup) {
        if (it && it.timer) { try { clearTimeout(it.timer); } catch (_) {} }
      }
      attribCatchup.length = 0;
    }
    attribCatchupClear = () => { try { clearAttribCatchup(); } catch (_) {} };
    function catchupOpts() {
      const textOf = (t) => String(t || '');
      return {
        mode,
        candidates: cfg ? [cfg.myLang, cfg.otherLang] : [],
        registry: cfg && cfg.registry,
      };
    }
    function commitAttribCatchup(item, why) {
      if (myGen !== gen || !sock || !item || !item.ev) return;
      const ev = item.ev;
      const base = item.base;
      // BEL-369 / BEL-346 (B-21)：attribCatchup 提交前再过一遍回声闸；对话外放朗读进行中
      // （含跨语种拾音，例如中文 TTS 被英文识别器听成英文）同样拦截。
      if (isConvSelfSpeaking() || (base && echo.playingLangs(Date.now()).has(base))) {
        diagBump('intake', 'speaking', { text: item.text, why: 'catchup' });
        return;
      }
      if (item.text && echo.isEcho(item.text, now())) {
        diagBump('intake', 'echo', { text: item.text, why: 'catchup' });
        try { if (rescueObs) rescueObs.noteEcho(); } catch (_) {}
        delete partialBy[base];
        refreshPartial();
        return;
      }
      diagBump('intake', 'attrib-catchup', { text: item.text, why: why || '' });
      if (C.xtalkCjkCount && C.xtalkCjkCount(item.text) >= 2) lastCatchupMultiAt[base] = Date.now();
      try { if (rescueObs) rescueObs.noteAttribCatchup(); } catch (_) {}
      try {
        if (finalGate && finalGate.noteOtherText) {
          finalGate.noteOtherText(base, String(item.text || ''), ev && ev.t0, ev && ev.t1);
        }
      } catch (_) {}
      delete partialBy[base];
      const texts = gate.push(ev);
      if (texts.length && item.lead) {
        diagBump('rescue', 'lead', { text: item.lead });
        try { if (rescueObs) rescueObs.noteDiagRescue('lead'); } catch (_) {}
        const leadOpts = C.asrOptsFromFinal(ev, { force: false, rescued: true });
        if (typeof ev.conf === 'number') leadOpts.conf = ev.conf;
        feedRecognized(ev.locale, item.lead, leadOpts);
      }
      for (const tt of texts) {
        const piece = C.asrOptsFromFinal(ev, { force: false, rescued: !!ev.rescued });
        if (typeof ev.conf === 'number') piece.conf = ev.conf;
        feedRecognized(ev.locale, tt, piece);
      }
      refreshPartial();
    }
    function flushAttribCatchup(reason) {
      if (mode !== 'conv' || myGen !== gen) return;
      if (!attribCatchup.length) return;
      const items = attribCatchup.splice(0).sort((a, b) => (Number(a.t0) || 0) - (Number(b.t0) || 0));
      const keep = [];
      const common = catchupOpts();
      const multiBases = {};
      for (const x of items) {
        if (x && x.base && C.xtalkCjkCount && C.xtalkCjkCount(x.text) >= 2) multiBases[x.base] = true;
      }
      for (const item of items) {
        const recentMulti = !!(lastCatchupMultiAt[item.base] && (Date.now() - lastCatchupMultiAt[item.base]) <= 3000);
        const dec = C.attribCatchupDecide(Object.assign({}, common, {
          phase: 'flush',
          base: item.base,
          locale: item.locale,
          lid: lidPair(),
          lidRaw: lidLang,
          text: item.text,
          script: routeDeps.dominantScript(String(item.text || '')),
          wantScript: C.scriptOfLocale(item.locale),
          shapeGarbage: C.crosstalkShape(String(item.text || '')),
          batchHasMultiChar: !!(multiBases[item.base] || recentMulti),
        }));
        if (dec.action === 'admit') {
          if (item.timer) { try { clearTimeout(item.timer); } catch (_) {} item.timer = 0; }
          commitAttribCatchup(item, dec.why || reason || '');
        } else if (dec.action === 'hold') {
          keep.push(item);
        } else if (item.timer) {
          try { clearTimeout(item.timer); } catch (_) {}
          item.timer = 0;
        }
      }
      for (const it of keep) attribCatchup.push(it);
    }
    attribCatchupFlush = () => { try { flushAttribCatchup('lid'); } catch (_) {} };
    // ── 识别定稿的**唯一入口**（方案 §四）：所有闸按顺序过一遍，然后才分给「模型断句」或「旧路」。
    //   顺序：① 正在朗读这门语言 → ② 换边宽限 / LID 归属 → ③ 回声文本相似度 → ④ 清识别中 → ⑤ 低置信句头闸 → 分流。
    //   回声只按文本相似度判（不按置信度），所以不会因为朗读丢掉用户自己插的话。
    const intakeFinal = (ev0) => {
      if (myGen !== gen || (useSeg() ? seg !== segActive : cutter !== cut) || !sock) return;
      const base = C.baseCode(ev0 && ev0.locale);
      if (!base) return;
      let ev = ev0;
      const pNow = partialBy[base];
      // R14 ⑤：识别器把英文句首吞了、正式 final 以标点开头（`. and send them to Mr.`）——
      // 把 final 文字在当前 partial 里对齐，取对齐位置**之前**的部分作句首临时稿补回。
      let lead = '';
      // 方案 3（用户批准；B 真机核实成立）：识别器对很短的英文常给「只有标点/为空」的垃圾定稿，
      // 而同一句最近一次 partial 是完整的（实测 16 句里 6 次垃圾定稿，6 次的前置 partial 都含 "Yes"）。
      // 用该 partial 当定稿，记 final:from-partial（带原文，仅本机）。
      // 第九轮放宽（r9 C-en-3/5 整句无行、C3-en 丢尾）：不再要求 final「一个字母都没有」——
      // final 的字母占非空白字符 <50%（'to make...............' 这种被识别器吐成一串点）**且**
      // 同句 2.5s 内 partial 的字母数更多时，也用 partial。数字/标点等其它字符的占比不参与判据。
      // 救回时打 `rescued` 标记：句头闸据此不再按原 final 的低 conf 丢（工程问题 1）。
      let fromPartial = false;
      if (partialWorthRescue(ev, pNow, Date.now())) {
        const p = pNow;
        ev = Object.assign({}, ev, { text: p.text, rescued: true });
        diagBump('final', 'from-partial', { text: p.text });
        fromPartial = true;
        try { if (rescueObs) rescueObs.noteDiagRescue('from_partial'); } catch (_) {}
      } else if (pNow && base === 'en') {
        lead = C.rescueLead(ev.text, pNow.text);
      }
      // listen_rescue_obs：句首标点 / partial / before 旁证（字符类对齐 rescueLead；不可观测标未知）
      try {
        if (rescueObs && base === 'en') {
          const hasPartial = !!(pNow && String(pNow.text || ''));
          let leadVal = null;
          if (!fromPartial && hasPartial) leadVal = lead;
          else if (!hasPartial) leadVal = null;
          rescueObs.noteEnFinal({
            base: 'en',
            text: String((ev && ev.text) || ''),
            hasPartial: hasPartial ? true : false,
            lead: (!fromPartial && hasPartial) ? lead : null,
            fromPartial,
          });
        }
      } catch (_) {}
      // BEL-346 (B-21): 回声闸必须在 rivals/abutters 跨路仲裁之前拦截，防止外放回声经由 liveSpans 绕过回声闸。
      // 对话模式外放自动朗读进行中（speakingRid !== 0）时，跨语种拾音同样丢弃（修复 macOS 中文朗读触发英文 "not here."）。
      const textNow = String((ev && ev.text) || '').replace(/\s+/g, ' ').trim();
      if (isConvSelfSpeaking() || echo.playingLangs(Date.now()).has(base)) {
        diagBump('intake', 'speaking');
        return;
      }
      if (textNow && echo.isEcho(textNow, now())) {
        diagBump('intake', 'echo');
        try { if (rescueObs) rescueObs.noteEcho(); } catch (_) {}
        clearPartial(base);
        return;
      }
      // BEL-474（§2.4 Rule 16 · B+）：opt-in 本机自声抑制命中 `speakerId === 'self'` 且非手动按住说话（!pttForce）时，
      // 跳过翻译 API、不朗读、不写入复习/学习记忆层、绝不送进字幕大字舞台（subShow/subFinal），
      // 仅在会话历史里留一条可一键「翻译这句」还原的折叠灰行，防止误杀时找不到刚才说的话。
      const evSpeakerId = (typeof ev.speakerId === 'string' && ev.speakerId) ? ev.speakerId : '';
      if (evSpeakerId === 'self' && selfSuppressActive() && !pttForce && textNow) {
        clearPartial(base);
        const sRow = C.addFinal(session, textNow, now(), cfg, Object.assign({}, routeDeps, { who: 'me', pinned: false }));
        if (sRow) {
          sRow.speakerId = 'self';
          sRow.selfSuppressed = true;
          sRow.raw = sRow.text;
          sRow.srcLocale = ev.locale;
          sRow.tr = '';
          sRow.trBusy = false;
          sRow.trErr = false;
          canvas.view('history');
        }
        return;
      }
      if (evSpeakerId.indexOf('spk_') === 0 && diarizationActive()) {
        lastSpeakerByBase[base] = evSpeakerId;
      } else {
        delete lastSpeakerByBase[base];
      }
      // BEL-346 (B-21): PTT 换边后若新侧已开始吐有效定稿，旧侧的换边宽限随之结束。
      if (ptt && pttSwitch && base === pttLangOf(ptt.side) && textNow && !C.crosstalkShape(textNow)) {
        pttSwitch = null;
      }
      // Live ledger: compare this span with the other recognizer before attribution
      // or the transfer prefilter can swallow it. A zero-length interval is not a
      // span (spanOf requires t1 > t0). Abutting (t1 == t0) is not sameStretch.
      const span = spanOf(ev);
      if (span) {
        const rivals = liveSpans.filter((o) => o.base && o.base !== span.base && !o.dropped
          && C.sameStretch(span.t0, span.t1, o.t0, o.t1));
        rememberSpan(span);
        if (rivals.length) {
          if (xferGate) { try { xferGate.cancel(); } catch (_) {} }
          for (const o of rivals) offerLive(o);
          offerLive(span);
          clearPartial(base);
          pttOnFinalDuringStop(base);
          return;
        }
        const isPttWrongBleed = (s) => !!(pttForce && s && s.base && s.base !== pttLangOf(pttForce.side)
          && ((C.xtalkHasCjk && C.xtalkHasCjk(s.text) && C.xtalkCjkCount(s.text) < 2) || C.crosstalkShape(s.text)));
        const abutters = isPttWrongBleed(span) ? [] : liveSpans.filter((o) => o !== span && o.base && o.base !== span.base && !o.dropped
          && !isPttWrongBleed(o)
          && (o.t1 === span.t0 || span.t1 === o.t0));
        if (abutters.length) {
          span.mustKeep = true;
          for (const o of abutters) { offerLive(o); noteAbut(o); }
          noteAbut(span);
        }
      }
      // R14 ②：归属语言（英文）这一路给了带字母的结果 ⇒ 记时刻；中文路的候补就此作废。
      const lidB = C.baseCode(lidPair());
      if (lidB && base === lidB && /[A-Za-z]/.test(String((ev && ev.text) || ''))) {
        if (xferGate) xferGate.noteEnLetter();
      }
      // 唯一闸（两条路共用；纯函数在 listen-core，可测）：朗读中 / 换边宽限 / LID 归属 / 回声文本相似度
      // BEL-188 兜底：只在「自动」字幕、本场一条 LID 原始判词都没有时启用；规则在 listen-core
      // 的 noLidAdmit（文字系唯一匹配 + 同一时间窗只放行一路）。
      const autoSub = mode === 'subtitle'
        && (C.baseCode(cfg && cfg.myLang) === 'auto' || C.baseCode(cfg && cfg.otherLang) === 'auto');
      const noLid = (autoSub && !lidPair()) ? {
        candidates: C.lidPairLangs(cfg, deviceLocales(cfg)),
        prefer: C.baseCode(cfg && cfg.myLang),
        registry: cfg && cfg.registry,
        script: routeDeps.dominantScript(String((ev && ev.text) || '')),
        since: startedAt,
        graceMs: 2500,
        windowMs: 1500,
        now: Date.now(),
        last: noLidLast,
      } : null;
      const dec = C.intakeDecide({
        base, lid: lidPair(), lidRaw: lidLang, noLid, pttSwitch, now: Date.now(),
        playing: echo.playingLangs(Date.now()),
        text: String((ev && ev.text) || ''),
        isEcho: (s) => echo.isEcho(s, now()),
      });
      if (!dec.admit) {
        diagBump('intake', dec.reason);
        try {
          if (rescueObs) {
            if (dec.reason === 'attrib') rescueObs.noteAttribHold();
            else if (dec.reason === 'echo') rescueObs.noteEcho();
            else rescueObs.noteIntakeOther(dec.reason);
          }
        } catch (_) {}
        if (dec.reason === 'echo') { delete partialBy[base]; refreshPartial(); }
        // Abutting partner must still be written. Echo stays dropped.
        if (span && span.mustKeep && dec.reason !== 'echo') {
          if (xferGate) { try { xferGate.cancel(); } catch (_) {} }
          offerLive(span);
          clearPartial(base);
          pttOnFinalDuringStop(base);
          return;
        }
        // BEL-337：attrib 且文字系/形匹配本路 ⇒ 短窗补收（对话 / PTT；字幕不启）。
        if (dec.reason === 'attrib' && mode === 'conv') {
          const offer = C.attribCatchupDecide(Object.assign({}, catchupOpts(), {
            phase: 'offer',
            base,
            locale: ev && ev.locale,
            lid: lidPair(),
            lidRaw: lidLang,
            text: String((ev && ev.text) || ''),
            script: routeDeps.dominantScript(String((ev && ev.text) || '')),
            wantScript: C.scriptOfLocale(ev && ev.locale),
            shapeGarbage: C.crosstalkShape(String((ev && ev.text) || '')),
          }));
          if (offer.action === 'hold') {
            const item = {
              base, locale: ev.locale, text: String((ev && ev.text) || ''),
              ev, span, lead, t0: ev && ev.t0, t1: ev && ev.t1, timer: 0,
            };
            item.timer = setTimeout(() => {
              item.timer = 0;
              const i = attribCatchup.indexOf(item);
              if (i < 0) return;
              attribCatchup.splice(i, 1);
              const hasSiblingMulti = attribCatchup.some((x) => x && x.base === item.base && C.xtalkCjkCount && C.xtalkCjkCount(x.text) >= 2);
              const recentMulti = !!(lastCatchupMultiAt[item.base] && (Date.now() - lastCatchupMultiAt[item.base]) <= 3000);
              const timed = C.attribCatchupDecide(Object.assign({}, catchupOpts(), {
                phase: 'flush',
                base: item.base,
                locale: item.locale,
                lid: lidPair(),
                lidRaw: lidLang,
                text: item.text,
                script: routeDeps.dominantScript(String(item.text || '')),
                wantScript: C.scriptOfLocale(item.locale),
                shapeGarbage: C.crosstalkShape(String(item.text || '')),
                batchHasMultiChar: !!(hasSiblingMulti || recentMulti),
              }));
              if (timed.action === 'admit') commitAttribCatchup(item, timed.why || 'timeout');
            }, C.ATTRIB_CATCHUP_MS);
            attribCatchup.push(item);
            return;
          }
        }
        // R14 ②：中文路被归属闸拒掉的纯拉丁短结果 ⇒ 先当候补，等一次空闲 / 等停止收音再裁决。
        // The span is already in liveSpans, so a later same-stretch partner can still
        // score it. en-letter-pre only drops the transfer, not that later comparison.
        if (dec.xfer && xferGate) {
          xferGate.offer({
            text: C.xferClean(ev.text), locale: localeForBase(lidB),
            t0: ev && ev.t0, t1: ev && ev.t1,
          });
        }
        return;
      }
      // 当前片已可进：先冲刷同场待补收片（按 t0），避免只留下后半截。
      try { flushAttribCatchup('pre-admit'); } catch (_) {}
      try { if (rescueObs) rescueObs.noteAdmit(); } catch (_) {}
      if (dec.note) noLidLast = dec.note;
      if (dec.markUsed && pttSwitch) {
        // BEL-346 (B-21): 换边时旧侧并无未完语句却在 1.5s 窗内收到单字汉字串台（如说英文 "Turn" 误识 "其"），直接丢弃。
        if (!pttSwitch.hadPending && C.scriptOfLocale(ev.locale) === 'Han' && C.xtalkCjkCount && C.xtalkCjkCount(textNow) < 2) {
          pttSwitch.used = true;
          diagBump('intake', 'short-bleed');
          return;
        }
        pttSwitch.used = true;
      }
      // BEL-370: 紧随同侧已收口中文整句（4s 内或 PTT 换边收口）的 2 字 1 字重叠微尾（如 `请问洗手间在哪？` → `哪里`），
      // 丢弃重切微尾，避免换边/句尾冒出孤立卡片与多余译文朗读；不误伤 `好的`/`谢谢` 等无重叠真实短答。
      if (textNow && session && session.rows && session.rows.length && C.isCjkOverlapMicroTail) {
        const lastRow = session.rows[session.rows.length - 1];
        const expectWho = base === C.baseCode(cfg && cfg.myLang) ? 'me' : 'them';
        const sameSide = !!(lastRow && (lastRow.who === expectWho || C.baseCode(lastRow.locale) === base));
        if (sameSide && (dec.markUsed || (now() - (lastRow.at || 0)) <= 4000) && C.isCjkOverlapMicroTail(lastRow.text, textNow)) {
          delete partialBy[base];
          refreshPartial();
          diagBump('intake', 'cjk-overlap-tail');
          return;
        }
      }
      // 告诉句头闸「另一门语言收到了这条定稿」：**唯一**裁决入口 noteOtherText ——
      // 只把「已被入口接收且**含汉字**」的定稿记进重叠表（短片与长片共用这一套判定）；
      // 含汉字且与本闸扣住的片时间重叠时当场丢弃那片。被 attrib 拒掉的拉丁垃圾不会走到这里。
      try { if (finalGate && finalGate.noteOtherText) finalGate.noteOtherText(base, String((ev && ev.text) || ''), ev && ev.t0, ev && ev.t1); } catch (_) {}
      // 这条 final 的文字进账本了，把这一路的「识别中」清掉（否则实时框会重复显示）
      delete partialBy[base];
      // 低置信句头闸 → 分流
      const texts = gate.push(ev);
      // R14 ⑤：补回的句首临时稿先于正式 final 进账本（它覆盖的音频在前）。
      if (texts.length && lead) {
        diagBump('rescue', 'lead', { text: lead });
        try { if (rescueObs) rescueObs.noteDiagRescue('lead'); } catch (_) {}
        // 句首补救覆盖的是这条 final 的音频，端点用事件自己的 [t0,t1)，不得收成点。
        const leadOpts = C.asrOptsFromFinal(ev, { force: false, rescued: true });
        if (typeof ev.conf === 'number') leadOpts.conf = ev.conf;
        // BEL-337：对话路在这里过同一段音频的串台闸（字幕路 xtalkGate 为 null，原样进账本）。
        feedRecognized(ev.locale, lead, leadOpts);
      }
      for (const tt of texts) {
        // R14：补救文字（from-partial）带着 rescued 进账本；去重按文字，区间只界定是不是同一句。
        const piece = C.asrOptsFromFinal(ev, { force: dec.force, rescued: !!ev.rescued });
        if (typeof ev.conf === 'number') piece.conf = ev.conf;
        if (evSpeakerId.indexOf('spk_') === 0 && diarizationActive()) piece.speakerId = evSpeakerId;
        feedRecognized(ev.locale, tt, piece);
      }
      refreshPartial();
      pttOnFinalDuringStop(base);
    };
    const vadMs = (mode === 'conv' && segRoute === 'model') ? 600 : undefined;
    // 主动 close 时的 close 事件不算掉线：GrokStt.close() **同步** fire('close')，而改语言那条路
    // （langChange）是先 closeSocket、再把 phase 从 listening 改 preparing —— 不挡这一下，
    // 一次正常的重连会被读成 socketLost，整场被 halt 在「断线」上。基线 NativeSpeech 的 close
    // 不同步发事件，这个标志在基线分支里恒为 false，行为与原来相同。
    let closing = false;
    // 步 2b 热修：th 路（Grok）只是本场的一路。它自己失败/掉线时，若还有健康的原生非 th 路，
    // 只丢 Grok 句柄并记诊断，不 socketLost 拖垮整场；整场只剩 Grok（nativeLocales 空）时才按掉线处理。
    const handles = [];
    let grokHandle = null;
    let grokDropped = false;
    const hasNativeRoute = !!(grokRoute && nativeLocales && nativeLocales.length);
    const GROK_ISOLATED_ERRORS = { 'no-key': true, 'no-grok': true, 'server': true, 'ws': true };
    const dropGrok = (why) => {
      if (grokDropped) return;
      grokDropped = true;
      diagBump('grok', String(why || 'unknown'));
      const h = grokHandle;
      grokHandle = null;
      if (!h) return;
      const i = handles.indexOf(h);
      if (i >= 0) handles.splice(i, 1);
      try { if (typeof h.close === 'function') h.close(); } catch (_) {}
    };
    const onEvent = (kind, ev, src) => {
      if (kind === 'close' && closing) return;
      if (myGen !== gen) return;
      if (!sock && (kind === 'partial' || kind === 'final')) return;
      if (src === 'grok' && hasNativeRoute) {
        const why = String((ev && ev.reason) || '');
        if (kind === 'close' || (kind === 'error' && GROK_ISOLATED_ERRORS[why])) {
          dropGrok(why || (kind === 'close' ? 'socket' : 'error'));
          return;
        }
      }
      if (kind === 'ready') { socketRetried = false; }
      else if (kind === 'partial') {
        const base = C.baseCode(ev && ev.locale);
        // 我们自己正在朗读 ⇒ 这条半句是外放回声（对话模式下跨语种拾音一并拦掉，防 macOS 中文朗读漏进英文 PTT）
        if (isConvSelfSpeaking() || (base && echo.playingLangs(Date.now()).has(base))) return;
        if (!C.sideMatchesLid(ev && ev.locale, lidPair())) return;   // LID 判的不是这一路（或还没稳住）⇒ 半句不上屏（§9.6.1.3）
        // R14 ②：归属这一路（英文）的 partial 只要有字母，也算「英文路有结果」——长句里中文路
        // 早早吐一句拉丁垃圾当候补时，英文路的流式 partial 正好在这 1.5s 内到达 ⇒ 候补被丢，
        // 不会把中文路的垃圾转进来（提案 §2 的「英文长句不转交」）。
        if (base && base === C.baseCode(lidPair()) && /[A-Za-z]/.test(String(ev && ev.text))) {
          if (xferGate) { try { xferGate.noteEnLetter(); } catch (_) {} }
        }
        if (C.acceptDeviceFinal(ev, routeDeps)) onPartial(ev.locale, ev.text, ev);
      }
      else if (kind === 'final') { intakeFinal(ev); }
      else if (kind === 'error') socketLost(ev.reason || '');
      else if (kind === 'close') { if (phase !== 'ended' && phase !== 'halted' && phase !== 'paused' && phase !== 'idle') socketLost(ev.reason || ''); }
    };
    // BEL-451：纯自托管离线识别清单（NativeSpeech 也会按 flavor 自动附齐，此处显式传入偏好大包）。
    const preferredPack = (cfg && cfg.asrPreferredPack) ? String(cfg.asrPreferredPack) : undefined;
    if (!grokRoute) {
      sock = NativeSpeech.sttOpen({
        locales,
        // 只有**模型断句路**才把静音定稿门槛设为 600ms（相对原生默认 400ms 抬高 200ms）。
        // 原生 final 因此更晚、更粗；行界仍由账本 + 模型断句决定。走旧路（Google / qwen-mt /
        // 降级）时不传 vadMs，两个模式都维持原生默认 400ms。
        vadMs,
        lane: (locales || []).some((x) => String(x).toLowerCase().split(/[-_]/)[0] === 'zh') ? 'zh' : String((locales && locales[0]) || 'en'),
        preferredPack,
        // BEL-337：仅对话 / PTT 装原生 emit 闸；字幕不传（闸 off）。
        emitPolicy: (mode === 'conv') ? 'conv-stretch-gate' : undefined,
        onEvent,
      });
      return;
    }
    const grokOnEvent = (kind, ev) => onEvent(kind, ev, 'grok');
    if (nativeLocales.length) {
      handles.push(NativeSpeech.sttOpen({
        locales: nativeLocales, vadMs, onEvent,
        lane: (nativeLocales || []).some((x) => String(x).toLowerCase().split(/[-_]/)[0] === 'zh') ? 'zh' : String((nativeLocales && nativeLocales[0]) || 'en'),
        preferredPack,
        emitPolicy: (mode === 'conv') ? 'conv-stretch-gate' : undefined,
      }));
    }
    try {
      if (typeof GrokStt !== 'undefined' && GrokStt && typeof GrokStt.open === 'function') {
        // locale 用会话里那一个（th-TH）；getApiKey 只读 env / Debug 字段快照。
        // App 内默认无 key ⇒ GrokStt 异步 error reason=no-key（具名失败，不是假装成功）。
        grokHandle = GrokStt.open({ locale: thaiLocale || 'th-TH', getApiKey: grokApiKey, onEvent: grokOnEvent });
      }
    } catch (_) { grokHandle = null; }
    if (grokHandle) handles.push(grokHandle);
    else setTimeout(() => { try { grokOnEvent('error', { reason: 'no-grok' }); } catch (_) {} }, 0);
    sock = {
      sendPcm(pcm) {
        for (const h of handles) { try { if (h && typeof h.sendPcm === 'function') h.sendPcm(pcm); } catch (_) {} }
      },
      cut() {
        for (const h of handles) { try { if (h && typeof h.cut === 'function') h.cut(); } catch (_) {} }
      },
      close() {
        closing = true;   // 主动关：后续（含 GrokStt 同步发出的）close 事件不再算掉线
        for (const h of handles) { try { if (h && typeof h.close === 'function') h.close(); } catch (_) {} }
      },
    };
  }
  // socket 断了：先自动重连一次（2 s），期间主按钮「重连中…」、我说灰；再断才停在具名态。
  // assets 不是连接断了：缺的是还没装的语言包。自动重连会把那一门下完再开麦。
  function socketLost(why) {
    if (String(why || '') === 'assets') { halt('socket', why); return; }
    if (!socketRetried && (phase === 'listening' || phase === 'preparing')) {
      socketRetried = true;
      halt('socket-retry', why);
      setTimeout(() => { if (phase === 'halted' && pauseReason === 'socket-retry') resume(); }, 2000);
      return;
    }
    halt('socket', why);
  }

  function onPartial(locale, text, ev) {
    const key = C.baseCode(locale);
    const t = String(text || '').trim();
    // BEL-346 (B-21): 新侧 PTT 已开始吐出有效半句 ⇒ 旧侧换边宽限结束，防止起音串台借宽限漏入。
    if (t && ptt && pttSwitch && key && key === pttLangOf(ptt.side) && LETTER_RE.test(t)) pttSwitch = null;
    if (!t) delete partialBy[key];
    else {
      // BEL-370: 英文多词半句塌陷成 `单词+...`（如 `Turn left right after the elevator.` → `the...`）
      // 时保留好快照，既防 UI 闪成 `the...`，也保住后续补救候选。
      const prevP = partialBy[key];
      const nowAt = Date.now();
      if (key === 'en' && prevP && (nowAt - (prevP.at || 0)) <= ELLIPSIS_COLLAPSE_TTL_MS && isSingleWordEllipsisCollapse(t, prevP.text)) {
        return;
      }
      // BEL-370: 紧随已收口中文整句的 2 字重叠微尾（如 `请问洗手间在哪？` 后重吐 `哪里`）不入 partialBy，防止换边误触发收口孤立卡片。
      if (session && session.rows && session.rows.length && C.isCjkOverlapMicroTail) {
        const lastRow = session.rows[session.rows.length - 1];
        const expectWho = key === C.baseCode(cfg && cfg.myLang) ? 'me' : 'them';
        const sameSide = !!(lastRow && (lastRow.who === expectWho || C.baseCode(lastRow.locale) === key));
        if (sameSide && (now() - (lastRow.at || 0)) <= 4000 && C.isCjkOverlapMicroTail(lastRow.text, t)) {
          return;
        }
      }
      // partial 事件目前只带 {locale,text,conf}（app/native/speech-bridge.swift:474）—— t0/t1 是 final
      // 才有的。若将来原生给 partial 也带音频区间，就一并存下：partialWorthRescue 用它界定「哪段
      // partial 文字属于这条 final 的音频区间」（没有就退回「只在 final 无字母时救」的保守判据）。
      const t0 = Number(ev && ev.t0), t1 = Number(ev && ev.t1);
      const sameText = !!(prevP && C.normDupText && C.normDupText(prevP.text) === C.normDupText(t));
      const changedAt = (sameText && prevP.changedAt) ? prevP.changedAt : nowAt;
      partialBy[key] = (Number.isFinite(t0) && Number.isFinite(t1))
        ? { text: t, base: key, at: nowAt, changedAt, t0, t1 }
        : { text: t, base: key, at: nowAt, changedAt };
    }
    // 方案 2（R12）：告诉路由器「这条 locale 的 partial 还在到达」—— 命中窗口内的 ≤2 词短片
    // 留在缓冲与后文合并，不强制补调/不硬切/不走旧路（listen-core 的 partialSpeaking）。
    if (t && seg && seg.notePartial) { try { seg.notePartial(locale); } catch (_) {} }
    refreshPartial();   // 归属已由 LID 定死 ⇒ 不必再扣住等另一路（旧的三档择一随 LID 退场）
  }
  function onFinal(text, meta) {
    // 闸（正在朗读 / 换边宽限 / LID 归属 / 回声文本相似度 / 低置信句头）全在唯一入口
    // intakeFinal 里过完了，这里**只负责旧路的出行**（原始句上屏 + 修正+翻译一次调用）。
    if (diagAudioOn) { try { diagSidecar.push({ t: Date.now(), k: 'stt', loc: (meta && meta.locale) || '', text: String(text || '').slice(0, 500) }); } catch (_) {} }
    // 按住说的行：归属由人指定、出生即 pinned（没有「判错」这回事 ⇒ 界面不给 ↔，P-12）。
    const pttRow = !!pttForce;
    const deps = Object.assign({}, routeDeps, meta && meta.who ? { who: meta.who } : {}, pttRow ? { pinned: true } : {});
    const row = C.addFinal(session, text, now(), cfg, deps);
    if (!row) return;
    stampAsr(row, meta && meta.asr);
    stampSpeaker(row, meta && meta.speakerId);
    // 改稿 D：**收音是一整段**（点一下开始、再点一下停）—— 还在收音就绝不能撤强制语言。
    // 撤了的话下一句既没有判词（LID 被收音暂停着）又没有强制语言 ⇒ 归属闸整句丢
    // （2026-10-09 用户真机：中英两个键切换几次之后「不再转写+翻译」，就是这个）。
    if (pttRow && !ptt) pttForceOff();
    // 时延埋点（§9.6.1 四段目标的读数来源；只给 _debug / 真机读回，不进遥测）
    row.lat = { final: now(), engine: 'device' };   // 2026-09-17 起只有本机路
    const prevPartialTr = partialTr, prevPartialTrFor = partialTrFor;
    partial = ''; partialRec = ''; partialTr = ''; partialTrFor = '';
    incEpoch++;
    // 两边的定稿走同一条路，只是目标语言相反（targetLangFor）。2026-09-08 之前
    // 「我说的」在这里直接 return，等松手时整段处理 —— 那条路随按住一起没了。
    const reuse = inc ? inc.close(row.text) : '';
    canvas.view('now'); canvas.view('history');
    if (meta && meta.locale) {
      // 本机路：原始句立即上屏；复用的临时译文斜体，等修正稿回来换正体；修正契约必发
      row.raw = row.text; row.alts = Array.isArray(meta.alts) ? meta.alts : [];
      row.srcLocale = meta.locale;
      const tempTr = reuse || (prevPartialTr && partialMatchesUtterance(row.text, row.text, prevPartialTrFor) ? prevPartialTr : '');
      if (reuse) { row.tr = reuse; row.trTemp = true; canvas.view('history'); }
      subShow(row.text, row.tr || tempTr || '', true);
      passRow(row);
      return;
    }
    if (reuse) { row.tr = reuse; canvas.view('history'); paintNowPlaying(); subFinal(row); maybeWrite(row); autoSpeak(row); }
    else { subShow(row.text, '', true); translateRow(row); }
  }

  // ── 实时字幕：字幕条 / 画中画（§9.8）──────────────────────────────────────
  // 原生零文案：半句与定稿走 subtitle-show，停机态走 subtitle-state，每个态的字在 subtitle-config 里。
  function subOn() { return !!(session && session.mode === 'subtitle' && bridged()); }
  let pipWindow = '';            // iPhone 画中画小窗状态：inline / floating / closed（subtitle-window，协议补充决定 19）
  // closed 的原因：**空 = 用户点了小窗上的 ✕**（⇒ 暂停听，19 修订）；failed / not-active = 根本没浮出来（⇒ 出「浮出字幕窗」）
  let pipReason = '';
  let subPartialShown = false;   // 条上此刻是不是一个半句（停下时要清掉，否则「粗加工。…」一直挂着 —— 真机读数 2026-09-14）
  let subLastFinalRid = 0;       // 单调行号守卫：慢回来的旧行定稿不得把悬浮条往回覆盖
  function subShow(orig, tr, isPartial) {
    if (!subOn()) return;
    const o = orig || '', s = tr || '';
    if (isPartial && !(LETTER_RE.test(o) || LETTER_RE.test(s))) return;
    subPartialShown = !!isPartial;
    NativeAudio.subtitleShow({ orig: o, tr: s, partial: !!isPartial });
  }
  function subFinal(row) {
    if (!subOn() || !row) return;
    if (!row.tr && !row.sameLang && !row.trErr) return;
    const rid = Number(row.rid) || 0;
    const caps = bridged() ? NativeAudio.audioCaps() : null;
    // BEL-379: iOS 多行画中画（system === 'unsupported'）按 rid 保序插入历史，慢回来的长句译文不得因短句/同语种先到被静默丢弃；
    // macOS 单行悬浮条仍保留单调行号守卫（PROD-R2-04），避免旧行把最新一句往回覆盖。
    const multiLinePip = !!(caps && caps.system === 'unsupported');
    const isLatest = !(rid > 0 && rid < subLastFinalRid);
    if (!multiLinePip && !isLatest) return;
    if (rid > subLastFinalRid) subLastFinalRid = rid;
    const ridField = rid > 0 ? { rid } : {};
    if (row.tr) {
      if (isLatest) subPartialShown = false;
      NativeAudio.subtitleShow(Object.assign({ orig: row.text, tr: row.tr, partial: false }, ridField));
      if (isLatest && phase === 'listening') NativeAudio.subtitleState('listening');
    } else if (row.sameLang) {
      if (isLatest) subPartialShown = false;
      NativeAudio.subtitleShow(Object.assign({ orig: row.text, tr: '', partial: false }, ridField));
      if (isLatest && phase === 'listening') NativeAudio.subtitleState('listening');
    } else if (row.trErr) {
      if (isLatest) subPartialShown = false;
      NativeAudio.subtitleShow(Object.assign({ orig: row.text, tr: haltRowNote(), partial: false }, ridField));
      if (isLatest) NativeAudio.subtitleState('tr-failed');
    }
  }
  function subState(state, pct) {
    if (!subOn()) return;
    // 停下的几种状态：条上悬着的半句已经作废（暂停/停机时 partial 已清空），换成空，只留状态行与出口
    if (subPartialShown && !/^(listening|downloading|reconnecting|silent)$/.test(state)) { subPartialShown = false; NativeAudio.subtitleShow({ orig: '', tr: '', partial: false }); }
    NativeAudio.subtitleState(state, pct);
  }
  // 字幕条 A− / A+（§9.8 协议补充决定 9）：字号由页面存（设置与条永远一致），改完重发 subtitle-config
  function subFont(dir) {
    if (!subOn() || !cfg) return;
    cfg.fontScale = C.fontStep(cfg.fontScale, dir);
    try { chrome.storage.local.set({ subtitleFontScale: cfg.fontScale }); } catch (_) {}
    NativeAudio.subtitleConfig({ labels: subtitleLabels(), clickThrough: false, fontScale: cfg.fontScale, opacity: 1 });
  }

  // iPhone 画中画（§9.8 协议补充决定（三）17、19、20）：「现在」卡里的占位块就是小窗预览的位置 —— 系统要求画中画的来源在屏幕上，
  // 原生在同一矩形上叠预览，离开 App 时由它自动浮出。位置随版面 / 滚动节流重发；滚出视口发 null。
  function subtitleChromeLayout() {
    const caps = bridged() ? NativeAudio.audioCaps() : null;
    const macLike = caps ? caps.system !== 'unsupported' : isMacHost();
    const ctx = readLayoutContext(typeof window !== 'undefined' ? window : null);
    const captionChrome = captionChromeForSubtitle({ subtitle: mode === 'subtitle', macLike, ctx });
    const deskBand = captionDeskBand(ctx, captionChrome);
    return { captionChrome, deskBand, ctx };
  }
  function pipHost() {
    const c = bridged() ? NativeAudio.audioCaps() : null;
    if (!(session && session.mode === 'subtitle' && c && c.system === 'unsupported')) return false;
    return subtitleChromeLayout().captionChrome === 'compactPipPath';
  }
  let pipOff = null, pipLastRect = '';
  // 预览占位块的几何从**画布**来（rect 感知在视图）：视图装 ResizeObserver/滚动监听，
  // 节流后把算好的矩形（或 null）递回来，去重与发桥留在这里。
  function pipRectUpdate(rect) {
    if (!pipHost()) return;
    const key = JSON.stringify(rect);
    if (key === pipLastRect) return;
    pipLastRect = key;
    NativeAudio.subtitleFloat(rect);
  }
  function pipRectOn() {
    if (!pipHost()) return;
    pipLastRect = '';     // 先清（原 :495 同序）：首发矩形与上一场相同也不能被去重吃掉
    canvas.pipRectOn();   // 视图实现：装监听 + 首发一次（会回调 pipRectUpdate）
  }
  function pipRectOff() { if (pipOff) { pipOff(); pipOff = null; } canvas.pipRectOff(); pipLastRect = ''; }
  function paintPipFloat() {
    // 只有**小窗没浮出来**（failed / not-active）才给这个按钮；用户自己 ✕ 关掉的那次是暂停，回来的路是主按钮「继续」
    canvas.view('pip');
  }
  function pipFloatShown() { return !!(pipHost() && phase !== 'ended' && pipWindow === 'closed' && !!pipReason); }
  // 预览占位块上的一句话：开始前 / 结束后原生预览不在（会话中它盖在这句上面）——不是一块莫名其妙的黑（用户 2026-09-14 手测）
  function pipNoteText() {
    return phase === 'ended' ? t('subtitle_pip_note_ended', '这次字幕已结束，小窗已关闭')
      : (!session || phase === 'idle') ? t('subtitle_pip_note_idle', '点「开始」后，这里是字幕小窗的预览；离开本 App 时它会浮在其它 App 上')
        : t('subtitle_pip_note_live', '字幕小窗的预览 —— 离开 App 时会浮在其它 App 上');
  }
  function subtitleLabels() {
    // iPhone（原生报 system:'unsupported'）听的是麦克风里的外放，不是系统声音 —— 两句状态文案按平台分（15 Pro 手测看到沿用了 Mac 的说法）
    const caps = bridged() ? NativeAudio.audioCaps() : null;
    const mic = !!(caps && caps.system === 'unsupported');
    const subAsrLang = (cfg && C.baseCode(cfg.myLang) && C.baseCode(cfg.myLang) !== 'auto')
      ? cfg.myLang
      : ((prep && prep.forCode) || (cfg && deviceLocales(cfg)[0]) || (cfg && cfg.otherLang));
    return {
      // 画中画小窗（iPhone）：空窗时的说明、翻看历史时顶部那行（用户 2026-09-14 手测后裁定）
      pip: {
        title: t('subtitle_pip_title', '实时字幕'),
        hint: t('subtitle_pip_hint', '在任意 App 里外放视频或音频，字幕会出现在这里'),
        close: t('subtitle_pip_close', '点一下小窗：⏸ 暂停 · ⏪⏩ 翻看历史 · ✕ 关掉（回 App 可再打开）'),
        history: t('subtitle_pip_history', '历史 · 点 ⏩ 回到最新'),
      },
      state: {
        'waiting-permission': t('subtitle_bar_waiting', '等待系统授权 — 请在弹出的权限框里点「允许」'),
        listening: mic ? t('subtitle_bar_listening_mic', '正在听外放的声音…') : t('subtitle_bar_listening', '正在听系统声音…'),
        paused: t('subtitle_bar_paused', '已暂停'),
        silence: t('subtitle_bar_silence', '30 秒没有声音，已暂停以免计费'),
        denied: mic ? t('listen_stop_denied', '麦克风被拒绝 — 去「设置 › 隐私 › 麦克风」允许大肚猴翻译。')
          : t('subtitle_bar_denied', '听不到系统声音 — 请到 系统设置 › 隐私与安全性 › 屏幕与系统录音，允许「大肚猴翻译」'),
        socket: t('subtitle_bar_socket', '转写连接中断'),
        reconnecting: t('subtitle_bar_reconnecting', '正在重连…'),
        // {pct} 留给原生按实时进度填；{lang} 取视频识别语言（cfg.myLang / auto 候选）而非译成语言
        downloading: t('subtitle_bar_downloading', '正在下载{lang}识别资产 · {pct}%').replace('{lang}', langLabel(subAsrLang)),
        'tr-failed': t('subtitle_bar_tr_failed', '这句译文失败 · 主窗口里可重试'),
        silent: silentHint(),
        // 静音门暂停、本场出过 silent 却从没 sound（决定 10 修订二补 O2）：全屏看视频只看得见条，条上也指向权限
        'silence-permission': t('subtitle_bar_silence_permission', '30 秒没有声音，已暂停 — 视频在放却没字？可能没开系统录音权限'),
      },
      controls: {
        pause: t('subtitle_ctl_pause', '暂停'), resume: t('subtitle_ctl_resume', '继续'),
        clickThrough: t('subtitle_ctl_clickthrough', '穿透'), main: t('subtitle_ctl_main', '主窗口'),
        end: t('subtitle_ctl_end', '结束'), openSettings: t('subtitle_ctl_open_settings', '打开系统设置'),
        float: t('subtitle_pip_float', '浮出字幕窗'),
      },
      menu: {
        showMain: t('subtitle_menu_show_main', '显示主窗口'),
        cancelClickThrough: t('subtitle_menu_cancel_clickthrough', '取消字幕条穿透'),
        end: t('subtitle_menu_end', '结束实时字幕'),
      },
    };
  }

  // ── 麦克风：原生桥优先，页内 getUserMedia 是无桥宿主的退路 ────────────────────
  function bridged() { return typeof NativeAudio !== 'undefined' && NativeAudio.available(); }
  let pcmFrames = 0, pcmSent = 0;
  function onPcm(int16) {
    pcmFrames++;
    if (!session || !sock) return;
    if (phase !== 'listening') return;
    if (sock.sendPcm(int16) !== false) pcmSent++;
    // 30 秒静音自动暂停**只留给实时字幕**（改稿 D，2026-10-09）：对话页现在是「点一下开麦、
    // 点一下关麦」，没有「一直在听」这回事，静音门在那边只会误停；用户也明确要「一直录到你点停」。
    if (phase === 'listening' && session.mode === 'subtitle' && C.silenceCheck(session, C.rmsOf(int16), now())) pause('silence');
  }
  // 本机路：原生不发 PCM，只发电平（≤10 Hz）—— 静音守卫吃它，其余一律在原生
  function onLevel(rms) {
    pcmFrames++;
    if (!session || !sock || phase !== 'listening') return;
    if (session.mode === 'subtitle' && C.silenceCheck(session, rms, now())) pause('silence');
  }
  function onMicState(state, reason, source, nativeCode) {
    const kind = source === 'system' ? 'system' : 'mic';
    if (state === 'waiting' && reason === 'waiting-permission') trackPerm('prompted', 'system');
    else if (state === 'denied') trackPerm('denied', kind);
    else if (state === 'granted') trackPerm('granted', kind);
    // BEL-273：系统框的结果也要回到权限门（kind=system 是 Mac 系统录音，不是麦克风）。
    if (kind !== 'system' && (state === 'denied' || state === 'granted' || state === 'prompted')) {
      micPermObserve(state);
    }
    // iOS 字幕档：输出路由是耳机 ⇒ 麦克风听不到外放（§9.8 协议补充决定 7）
    if (reason === 'headphones') { halt('headphones', ''); return; }
    // Mac 系统声音：权限框还没点（§9.8 协议补充决定 10）—— 停在「准备中」，页面与字幕条都说在等授权
    if (state === 'waiting') {
      if (phase === 'preparing') { note(t('subtitle_bar_waiting', '等待系统授权 — 请在弹出的权限框里点「允许」'), false); subState('waiting-permission'); }
      return;
    }
    // Mac 系统声音：开始后 3 秒全零且有别的 App 开着输出（§9.8 协议补充决定 10 修订二）—— 可能没开权限，
    // 也可能只是开始那一刻恰好静音（全回归 F13），所以不停：页面与条上一句不中断的提示；一有声音就撤掉
    if (state === 'silent') {
      sysSilent = true;
      if (!sysSound && phase === 'listening') { note(silentHint(), false); subState('silent'); }
      return;
    }
    if (state === 'sound') {
      sysSound = true;
      // 原生说「有声」与我们自己收到非零样本是同一件事的两个来源（#424）：本机路只发电平、
      // 不发 PCM，两边都记进同一个 heardAny，免得同一场里两套判据打架。
      if (session) session.heardAny = true;
      if (phase === 'listening' && sysSilent) {
        if (noteMsg === silentHint()) note('');
        subState('listening');
      }
      return;
    }
    if (state === 'denied') halt('denied', '');
    else if (state === 'failed') {
      // BEL-273：采集链失败带上有界的 native_code（domain:code）。事件仍发
      // fail_reason='capture'，native_code 归一后进 asr_fail；原始长文/domain 不进事件。
      noteAsrNativeCode(nativeCode) || noteAsrNativeCode(reason);
      halt('failed', captureReason(reason, nativeCode));
    }
    else if (state === 'interrupted') {
      // 刚起就被打断（3 s 内）多半是别的音频会话（页内保活/朗读走 WebKit 自己的会话）在
      // 抢，不是真的来电：带退避再试三次（0.8 / 1.6 / 3.2 s），**期间胶囊仍是「准备中」、
      // 不闪红字**；都不行才停在具名态等用户。
      if (now() - startedAt < 3000 && earlyRetries < 3) {
        const wait = 800 * Math.pow(2, earlyRetries); earlyRetries++;
        micStop(); closeSocket();
        phase = 'preparing'; canvas.view('state');
        setTimeout(() => { if (phase === 'preparing') beginPipeline(); }, wait);
        return;
      }
      halt('locked', '');
    }
    else if (state === 'granted') {
      earlyRetries = 0;
      if (session) session.lastVoiceAt = now();   // 静音计时从麦克风真正开始出帧算起，不从点按算起
      if (phase === 'preparing') {
        phase = 'listening';
        note('');
        // 桥上的麦要等 granted 才算 listening。resume() 在那之前看相位，续不上收音侧，
        // 于是胶囊已是「听译中」、两个键仍写「点一下开始」（2026-10-11 真机）。
        if (!ptt && resumeSide) { const s = resumeSide; resumeSide = ''; pttBegin(s); }
        canvas.view('state');
        subState('listening');
      }
    }
  }
  async function micStart() {
    noteAsrStart();
    // 本机路：PCM 留在原生侧喂识别器，过桥的只有电平（§9.6.1）；采样率只给原生建 tap 用。
    // 1.21.2 例外：thaiGrokStt 开时 th 已从原生 stt-start 摘走，Grok 只吃 JS 送的
    // grok-stt-pcm —— 必须 deliver:'pcm'（原生仍 deliverToSink 喂非 th 识别器；见 audio-bridge）。
    // 开关关时保持 level，避免无谓跨桥 base64。
    const rate = 16000;
    if (bridged()) {
      const needGrokPcm = !!(cfg && cfg.thaiGrokStt === true);
      const h = needGrokPcm
        ? { onPcm, onLevel, onState: onMicState, deliver: 'pcm' }
        : { onLevel, onState: onMicState, deliver: 'level' };
      if (session && session.mode === 'subtitle') {
        // 声音来源只从原生报的能力来（§9.8）：既没有 system:'ok'、也不是 iOS 的 'unsupported' ⇒ 不开始
        const src = C.captureSource(NativeAudio.audioCaps());
        if (!src) { halt('os', ''); return false; }
        h.source = src;
      }
      if (NativeAudio.micStart(rate, h) === false && h.source) { halt('os', ''); return false; }
      return true;
    }
    // 退路：页内采集（Chrome / 无桥）。AudioContext 必须在手势里建 —— start() 由点击触发。
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') await audioCtx.resume();
      if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        halt('failed', 'mediaDevices unavailable');
        return false;
      }
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      if (e && e.name === 'NotAllowedError') trackPerm('denied', 'mic');
      halt(e && e.name === 'NotAllowedError' ? 'denied' : 'failed', e && e.message);
      return false;
    }
    trackPerm('granted', 'mic');
    const resample = makeResampler(audioCtx.sampleRate, rate);
    srcNode = audioCtx.createMediaStreamSource(stream);
    proc = audioCtx.createScriptProcessor(PROCESSOR_FRAMES, 1, 1);
    proc.onaudioprocess = (e) => { const pcm = resample(e.inputBuffer.getChannelData(0)); if (pcm.length) onPcm(pcm); };
    srcNode.connect(proc);
    const mute = audioCtx.createGain(); mute.gain.value = 0; proc.connect(mute); mute.connect(audioCtx.destination);
    proc._mute = mute;
    return true;
  }
  function micStop() {
    if (bridged()) NativeAudio.micStop();
    try { if (proc) { proc.disconnect(); if (proc._mute) proc._mute.disconnect(); } } catch (_) {}
    try { if (srcNode) srcNode.disconnect(); } catch (_) {}
    try { if (stream) stream.getTracks().forEach((tr) => tr.stop()); } catch (_) {}
    proc = null; srcNode = null; stream = null;
  }
  function makeResampler(fromRate, toRate) {
    const ratio = fromRate / toRate;
    let carry = new Float32Array(0);
    return (f32) => {
      const input = carry.length ? concatF32(carry, f32) : f32;
      const n = Math.floor(input.length / ratio);
      const out = new Int16Array(n);
      for (let i = 0; i < n; i++) {
        const a = Math.floor(i * ratio), b = Math.max(a + 1, Math.floor((i + 1) * ratio));
        let s = 0; for (let j = a; j < b; j++) s += input[j];
        const v = s / (b - a);
        out[i] = v < 0 ? Math.max(-32768, Math.round(v * 32768)) : Math.min(32767, Math.round(v * 32767));
      }
      carry = input.subarray(Math.floor(n * ratio));
      return out;
    };
  }
  function concatF32(a, b) { const o = new Float32Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; }

  // 返回 promise：**必须在启动麦克风之前放起来**。WebKit 一开始播页内媒体就会把音频会话
  // 类别改回 .playback，正在启动的录音引擎会被当场打断（2026-09-07 真机：第一次进入与
  // 结束后重开都是「起了半秒就断」，8 s 后重试才成功 —— 那时保活已在播，不再冲突）。
  async function keepAliveOn() {
    // 实时字幕两个平台都不播保活音频（§9.8 协议补充决定 5）
    if (session && session.mode === 'subtitle') return;
    if (!bridged() || !NativeAudio.suspends()) return;
    try {
      if (!keepAlive) { keepAlive = new Audio(KEEP_ALIVE_WAV); keepAlive.loop = true; }
      await keepAlive.play();
      await new Promise((r) => setTimeout(r, 250));   // 让 WebKit 把类别动完
    } catch (_) {}
  }
  function keepAliveOff() { try { if (keepAlive) keepAlive.pause(); } catch (_) {} }

  // ── 会话生命周期 ──────────────────────────────────────────────────────────
  // 收音＝开麦（改稿 D）：音频会话 / 灵动岛 / 锁屏卡（Now Playing）与收音**同生共死**。
  // 只在 JS 侧 micStop 是不够的 —— 锁屏那张「Conversation · live interpreter」会一直挂着
  // （2026-10-09 用户真机实测：回到 App 停止对话后，锁屏卡还在）。
  function nativeSessionOn() {
    if (!bridged() || !session) return;
    NativeAudio.onEvent(onNative);
    NativeAudio.recordMode(true, C.modeOf(session).profile);
    NativeAudio.sessionStart();
    if (session.mode === 'subtitle') { NativeAudio.subtitleConfig({ labels: subtitleLabels(), clickThrough: false, fontScale: cfg.fontScale || 1, opacity: 1 }); pipRectOn(); }
  }
  function nativeSessionOff() {
    if (!bridged()) return;
    NativeAudio.sessionStop();
    NativeAudio.recordMode(false);
  }
  // BEL-230 Q1：账号变了（退出或换号）。shell 的 show() 是唯一汇合点，由它调这里。
  //   · acctEpoch++：在途的 translate / passRow / segCall 回来时作废（它们捕获的是
  //     旧 epoch），迟到结果不再写进界面；
  //   · gen++：旧会话的 socket/回调也一并失效（与 start/leave 同一条作废语义）；
  //   · cfg = null：cfg 只在 start() 读一次；不置空，下一次翻译还会拿 A 的
  //     provider/apiKey 发请求（:511 / :681 / :767）。
  function accountChanged() {
    acctEpoch++;
    gen++;
    cfg = null;
    accountReset = true;
    // BEL-323：停泵闸（credit_exhausted 的停机卡 +「去看额度」主按钮）
    // 是内存态，只在 start() 里重建。换号/退出若不复位，它会把上一账号的用尽态一直画在
    // 新账号的同一场会话上 —— 这就是 2026-11-27 用户实测到的残留。
    const wasHalted = trHalt.blocksPump();
    trHalt = createHalt();
    creditHaltMeta = null;
    // 停机时挂过的那条「额度用完，点此看怎么继续」也属于上一账号；其它行内提示不动。
    if (wasHalted && noteGo === 'grant-card') note('');
    // 余额同样是账号级缓存：先清掉，等 refreshAccountConfig() 按新账号重读。留着 A 的
    // $0.20/$0.20 会让换号后的额度条/停机面说出一个不属于 B 的数字。
    grantBalance = null;
    grantOn = false;
    try { Quota.clear(); } catch (_) {}
    sq.clear(); speakingRid = 0;
    // 旧账号的断句路由器还挂着计时器/在途请求：先停掉。它的 emit/fallback 本来就会
    // 按 gen 丢弃，但留着计时器没有意义，且 segCtx 读不到 cfg。
    if (seg) { try { seg.dispose(); } catch (_) {} }
    seg = null; segDegrade = false; segSpeakN = 0;
    if (inc) { try { inc.reset(); } catch (_) {} }
    partialTr = ''; partialTrFor = ''; incEpoch++;
    try { if (typeof LearnTTS !== 'undefined' && LearnTTS.stop) LearnTTS.stop(); } catch (_) {}
    // 同一帧就把用尽态收掉，不等下一次 storage 事件 / 重新进场。
    try { canvas.view('state'); canvas.view('history'); canvas.view('meter'); } catch (_) {}
  }
  // BEL-323：账号切换的第二步。shell 的 show() 在 B 的 claim 落盘之后调这里，用新账号的
  // 设置重读 cfg，并把已经被 gen 作废的识别路重新接上 —— 仍是同一场会话（session/gen 的
  // 「场」不变；只有 socket 回调的 gen 前进），所以不需要杀进程或重新开一场。
  async function refreshAccountConfig() {
    if (!session || !signedInNow()) return false;
    const myEpoch = acctEpoch;
    const seq = ++cfgReloadSeq;
    let c;
    try { c = await readCfg(); } catch (_) { return false; }
    if (seq !== cfgReloadSeq || myEpoch !== acctEpoch || !signedInNow()) return false;
    const oldKey = (cfg && cfg.tr && cfg.tr.apiKey) || '';
    const newKey = (c && c.tr && c.tr.apiKey) || '';
    const wasReset = accountReset;
    accountReset = false;
    cfg = c;
    // 旧 socket 的事件处理器捕获的是旧 gen，换号后它们全被丢弃；只换 cfg 不重开，页面
    // 会「看起来好了」却再也收不到新句子。重开前先按新 cfg 重建断句路由，行为与
    // start() 一致（模型断句路仍在，而不是悄悄降级成旧串句器）。
    const listening = phase === 'listening';
    const active = listening || phase === 'paused' || phase === 'halted'
      || phase === 'preparing' || phase === 'downloading';
    if (active && (wasReset || (listening && oldKey !== newKey))) {
      if (seg) { try { seg.dispose(); } catch (_) {} }
      seg = null; segDegrade = false; segSpeakN = 0;
      segRoute = segRouteMode();
      seg = makeSeg(gen);
      pttApplySeg();
      if (listening) {
        try { closeSocket(); } catch (_) {}
        try { openSocket(); } catch (_) {}
      }
    }
    try { canvas.view('state'); canvas.view('history'); canvas.view('meter'); } catch (_) {}
    return true;
  }
  function initInc(incGen) {
    // 边说边译的方向也按半句的语言实时判：我说中文时译成外语，对方说外语时译成中文。
    // 判不出就按「对方」走 —— 与 attributeByLang 的兜底同向，免得半句和定稿打架。
    // 实时字幕单向：半句一律译成「译成」（cfg.otherLang），且源半句已为目标语言时跳过（BEL-346 A-44）。
    inc = C.makeIncremental((text) => {
      const reqEpoch = incEpoch;
      const p = (() => {
        if (C.modeOf(session).oneWay) {
          const dst = C.baseCode(cfg && cfg.otherLang);
          const pk = pickPartial();
          if (dst && pk && pk.base && pk.base === dst) return Promise.resolve('');
          return translate(text, cfg.otherLang);
        }
        return translate(text, C.sideOf(text, cfg, routeDeps) === 'me' ? cfg.otherLang : cfg.myLang);
      })();
      return Promise.resolve(p).then((tr) => (incGen === gen && reqEpoch === incEpoch ? tr : ''));
    });
    inc.result((text, tr) => {
      if (incGen !== gen) return;
      if (!partial && !partialRec) return;
      if (!partialMatchesUtterance(partial, partialRec, text)) return;
      partialTr = tr;
      partialTrFor = text;
      canvas.view('now');
      if ((partial && LETTER_RE.test(partial)) || (partialTr && LETTER_RE.test(partialTr))) {
        subShow(partial, partialTr, true);
      }
    });
  }
  async function start() {
    if (phase !== 'idle' && phase !== 'ended') return;
    // BEL-273：字幕页的「开始」也走这里；权限门在会话说建之前。
    if (!micPermCanStart({ kind: 'start' })) return;
    gen++;
    trHalt = createHalt();
    creditHaltMeta = null;
    lastAsrNativeCode = '';
    pttAbort();            // 新一场：按住态与强制语言清零（含原生「恢复判定」）
    cfg = await readCfg();
    // BEL-223 live_gate 已移到首页入口判定（refreshEntry / refreshSubtitleEntry）：
    // 那里才有探针的完整结论（桥 / os / locale / timeout），且能分开 listen 与
    // live_caption。这里不再重复发一条只有 ok 的门事件。
    if (!liveCapable()) { note(needText(unavailableReason()), true); return; }
    session = C.newSession(now(), Math.random(), mode);
    subLastFinalRid = 0;
    resetRescueObs();
    lidOn();   // 新会话：LID 语言从头判（§9.6.1.3，半句/定稿归属的唯一判据）
    try { chrome.storage.local.get(['listenLangManual'], (st) => { langManual = !!st.listenLangManual; canvas.view('state'); }); } catch (_) {}
    diagAudioArm(session.id);
    sysSilent = false; sysSound = false; deafHinted = false; ttsHinted = false;
    // 「这次不留记录」在**开始的这一刻钉住**，会话中途不可改 —— 改了之后前半场已经
    // 写进去的怎么办，没有诚实的答案。它也**不进存储**：记住上次的勾选反而危险，
    // 用户会以为在留记录而其实没有。
    session.ephemeral = ephemeralChecked;
    initInc(gen);
    // 模型断句路：新一场新路由器（gen 作废旧回执）。路由**会话开始算一次**（P0-1）——
    // 中途改引擎设置不换路（要换就重开一场）。旧路由器先 dispose（P1-1：清掉还活着的计时器）。
    if (seg) { try { seg.dispose(); } catch (_) {} }
    segDegrade = false;
    segSpeakN = 0;
    segRoute = segRouteMode();
    seg = makeSeg(gen);
    pttApplySeg();   // 新路由器要知道自己是否已在「按键收音」里（pttBegin 早于它建好）
    pttSwitch = null;
    clearPartials();
    nativeSessionOn();   // 挂监听 + 建音频会话 + 挂灵动岛/锁屏卡（对话档不带 profile，消息逐字节不变）
    canvas.view('history');
    if (!clockTimer) clockTimer = setInterval(paintClock, 1000);
    await beginPipeline();
  }
  // 按当前语言对补齐识别资产与朗读模型（2026-10-06 抽出共用）：进场（beginPipeline）与
  // 听译内改语言（langChange）都要走 —— 92 号包真机：首启 zh/en 只下英语包，听译里切泰语
  // **不触发**泰语包下载，必须退出重进。进度复用同一个 downloading/「准备中」态。
  // **按当前语言对过滤**（2026-10-06，90 号包真机）：不传 langOpt = 探注册表全量（zh+en+th）
  // —— 包屏按 zh/en 正确地没下泰语之后，这里会把它补判成「未就绪」、开下 105MB 泰语并把
  // 会话堵在「准备中」。与 probePacks/runFirstRunPacks（a1e9a232）、speak()（tts.js）同一条
  // 纪律：这一场要念哪些语言，就只探/只下哪些。调用前提 phase==='preparing'；返回 false
  // 表示已被 halt/改态接管，调用方直接返回。
  async function ensurePacksForPair(opts) {
    const epopts = opts || {};
    {
      if (!deviceBridge()) { halt('device', 'os'); return false; }
      // 已经按住某一侧时，只等这一侧的识别包。另一侧还在下，不拦已经就绪的这一侧开口。
      // 按住的那一侧也用完整 locale（ja-JP），与 deviceLocales / 闲时补包同一条下载。
      const locales = (ptt ? [C.toLocale(pttLangOf(ptt.side))] : deviceLocales(cfg)).filter(Boolean);
      const r = await NativeSpeech.probe(locales);
      if (phase !== 'preparing') return false;
      if (!r.ok) { halt('device', r.reason || ''); return false; }
      if (!FirstRun.asrInstalled(r)) {
        const codes0 = [];
        for (const loc of locales) {
          const code = FirstRun.baseCode(loc);
          if (code && codes0.indexOf(code) < 0) codes0.push(code);
        }
        phase = 'downloading';
        const codes = codes0;
        const job = ++warmJob;
        const first = endonymOf(codes[0]);
        dlPct = 0; dlLang = first; prep.name = first; prep.pct = 0; prep.forCode = codes[0] || '';
        prep.didDownload = true; prep.dlGen = (prep.dlGen || 0) + 1; prep.stalled = false;
        canvas.view('state');
        if (inflight && inflight.cancel) inflight.cancel();
        inflight = null;
        const dl = await PackProgress.downloadAsrLangs(codes, {
          generation: job,
          current: () => warmJob,
          toLocale: (c) => C.toLocale(c),
          nameOf: (c) => endonymOf(c),
          track: (p) => { inflight = p; },
          ensureAssets: (kind, spec, onProgress, ms) => NativeSpeech.ensureAssets(kind, spec, onProgress, ms),
          onState: (s) => {
            if (warmJob !== job) return;
            dlPct = s.pct; dlLang = s.name; prep.name = s.name; prep.pct = s.pct; prep.forCode = s.code;
            paintClock();
          },
        });
        if (warmJob !== job) return false;
        const bad = dl.find((x) => !x.ok);
        if (bad) {
          if (phase === 'downloading') halt('assets', bad.stalled ? 'timeout' : (bad.reason || 'download'));
          return false;
        }
        if (phase !== 'downloading') return false;
        for (const code of codes) prep.assets.asr[code] = true;
        phase = 'preparing'; canvas.view('state');
      }
    }
    // 语种识别（LID，§9.6.1.3）：端上模型判「这段音频是哪门语言」—— 半句与定稿的归属全靠它。
    // 与转写资产/朗读模型共用同一个 downloading 态。缺了它就没有归属判据：宁可先说「下载中」，
    // 也不退回「谁先到谁上屏」那套（那正是半句闪错语言的老病根）。
    if (deviceBridge() && !prep.assets.lid) {
      const lm = lidModel();
      if (lm) {
        const onProg = (m) => {
          const baseName = t('firstrun_packs_base', '基础组件');
          const named = FirstRun.nameProgress(Object.assign({}, m, { name: baseName }), baseName);
          if (phase === 'preparing') {
            phase = 'downloading'; dlPct = 0; canvas.view('state');
            // 只在进入下载时记一次。每一条进度都加，会把「包本来就在」误判成这一轮下过。
            prep.didDownload = true;
            prep.dlGen = (prep.dlGen || 0) + 1;
          }
          if (phase !== 'downloading') return;
          dlPct = Math.max(dlPct, Math.round((Number(named.fraction) || 0) * 100));
          dlLang = named.name;
          prep.name = named.name;
          prep.pct = dlPct;
          paintClock();
        };
        try {
          // 地址从哪来（§9.6.1.1）：与朗读包**同一套** —— 后端表 `bt_model_sources` 决定默认/备源，
          // 探测与换源重试都在 `ModelSources` 里；表里存的是**中继地址**（真实托管由服务端按 IP 选），
          // 表读不到时兜回清单内置的中继地址。sha256/size 永远来自清单（规则 1）。
          if (typeof ModelSources !== 'undefined' && ModelSources && typeof ModelSources.run === 'function') {
            const r = await ModelSources.run([lm], Registry.flavor() || 'global',
              (spec) => NativeSpeech.ensureLid(spec[0], onProg));
            if (!r.ok) { if (phase === 'preparing' || phase === 'downloading') halt('assets', r.why || 'download'); return false; }
          } else {
            await NativeSpeech.ensureLid(lm, onProg);
          }
        } catch (e) {
          if (phase === 'preparing' || phase === 'downloading') halt('assets', e && e.reason);
          return false;
        }
        if (phase !== 'preparing' && phase !== 'downloading') return false;
        if (phase === 'downloading') { phase = 'preparing'; canvas.view('state'); }
      }
    }
    // 语音活动检测（VAD，2026-10-07）：难音频（背景乐 / 多人交叠 / 低电平）上 LID 的判词会在十几门
    // 语言之间乱跳，判错一次就让错语言那一路的定稿上屏（真泰语多人对谈实测）。装好 silero VAD 后，
    // 只有它判为语音的片段才累计进 LID。**644KB，下不下来都不拦听译** —— 失败就退回能量门（原行为）。
    if (deviceBridge() && !prep.assets.vad) {
      const vm = vadModel();
      if (vm) {
        const baseName = t('firstrun_packs_base', '基础组件');
        // BEL-293：这次 VAD 单元的归因上下文；进度仍来自既有 onProg。
        const vadUnitInfo = {
          pack_kind: 'vad', pack_id: 'vad', surface: funnelSurface(), source: packSourceFromSpec(vm),
          // BEL-328：VAD 与 LID 同一套 ModelSources；tier 在失败时才确定，直调路径不写 tier。
          size: packSizeFromSpec(vm), progress: 0,
        };
        const onVadProg = (m) => {
          const named = FirstRun.nameProgress(Object.assign({}, m, { name: baseName }), baseName);
          dlLang = named.name;
          prep.name = named.name;
          if (typeof named.fraction === 'number') {
            prep.pct = Math.round(named.fraction * 100);
            vadUnitInfo.progress = prep.pct;
          }
        };
        try {
          // BEL-290：实时听译首启的裸 ensureVad 也接同一条 start→ok/fail。
          // ensurePacksForPair 被对话与实时字幕的 beginPipeline 共用（start() 不分模式），
          // 所以面按当前页面报：对话 listen / 字幕 live_caption（funnelSurface 的既有判据）。
          await reportPackUnit(TelemetrySession, vadUnitInfo, async () => {
            if (typeof ModelSources !== 'undefined' && ModelSources && typeof ModelSources.run === 'function') {
              const r = await ModelSources.run([vm], Registry.flavor() || 'global',
                (spec) => NativeSpeech.ensureVad(spec[0], onVadProg));
              if (r && r.ok === false) {
                vadUnitInfo.tier = packTierFromAttempts(r.attempts);
                throw Object.assign(new Error(String(r.why || 'vad')), {
                  mtBaseFailed: true, reason: r.why || 'download', tier: vadUnitInfo.tier,
                  size: vadUnitInfo.size, progress: vadUnitInfo.progress,
                });
              }
            } else {
              await NativeSpeech.ensureVad(vm, onVadProg);
            }
          }, (e) => packFailCode(e, 'vad'));
          prep.assets.vad = true;
          vadRepairBudget.settle(true);
          lastVadFailReason = '';
          // BEL-188 Q7：VAD **不计入**这一轮的 dlGen。ensureVad 成功不等于这一轮真下过
          // （模型本来就在时它照样回成功、进度回调也可能回一帧 100%），而 VAD 本来就不拦
          // 听译（失败退回能量门）。原来这里无条件 +1，冷启动首点「开始」会把它当成
          // 「这一轮下过包」而在开麦前 return。ASR 真下载由上面的 downloadAsrLangs 计。
        } catch (e) {
          // BEL-327：记下 VAD 的失败原因；retryPacks() 据此决定是否删候选再下（一次）。
          lastVadFailReason = String((e && e.reason) || '');
          if (ptt) { halt('assets', e && e.reason); return false; }
        }
      }
    }
    // BEL-415B / BEL-470 / BEL-472：听译启动时后台静默探测/拉取 Smart Turn、GTCRN 降噪与 Punct v2，绝不阻塞开麦。
    if (!ptt && deviceBridge()) { warmSmartTurn(); warmDenoise(); warmPunct(); }
    // 设备内置朗读（§9.6.1）：模型缺失 ⇒ 同一个 downloading 态先下载（与转写资产共用一种态）
    // 设备内置朗读（§9.6.1）：**自动识别换来的语言不在这里下朗读包**（`skipTts`）——
    // 用户什么都没点，不该因为 LID 听到一门新语言就悄悄下 105MB（2026-10-07 真机批 28：
    // 首启按 zh/en 下好之后进听译，LID 认出泰语 ⇒ 又开下泰语朗读包、卡在「准备中…」）。
    // 没有那个包不影响听译：朗读那一步会回落系统语音（既有行为）。
    if (!epopts.skipTts && deviceTts() && mode !== 'subtitle' && !ptt && deviceBridge()) {
      // 四处首播同一个下载入口（§9.1.1）：模型缺失时 LearnTTS.ensureDeviceReady 自己下载，
      // 进度回到这里画成 downloading 态（与转写语言包共用一种态）。
      const rd = await LearnTTS.ensureDeviceReady((m) => {
        if (phase === 'preparing') { phase = 'downloading'; dlPct = 0; dlLang = ''; canvas.view('state'); }
        if (phase !== 'downloading') return;
        const named = FirstRun.nameProgress(m, endonymOf(m && m.locale) || t('firstrun_packs_tts', '高质量朗读包（朗读 / 播客）'));
        dlPct = Math.max(dlPct, Math.round((Number(named.fraction) || 0) * 100)); dlLang = named.name; prep.name = named.name; prep.pct = dlPct; paintClock();
      }, undefined, deviceLocales(cfg));
      if (phase !== 'preparing' && phase !== 'downloading') return false;
      if (!rd.ok && rd.reason === 'assets') { halt('assets', rd.why); return false; }
      if (phase === 'downloading') { phase = 'preparing'; canvas.view('state'); }
      // 其它失败（no-engine 等）不拦听译：朗读那一步会具名失败，行上留「朗读」可重试
    }
    prep.probed = true;
    prep.assets.lid = true;
    if (prep.assets.vad !== true) prep.assets.vad = true;
    const held = (ptt ? [pttLangOf(ptt.side)] : deviceLocales(cfg)).filter(Boolean);
    for (const loc of held) {
      const code = FirstRun.baseCode(loc);
      if (code) prep.assets.asr[code] = true;
    }
    return true;
  }

  // 起管线：麦克风 + socket。暂停/中断之后「开始听」也走这里（同一场会话继续）。
  async function beginPipeline() {
    phase = 'preparing';
    pauseReason = '';
    note('');
    C.resume(session, now());
    // 恢复听 ⇒ 预览矩形重新发给原生（✕ 暂停时发过 rect:null 收起预览），之后离开 App 照旧自动浮出（19 修订）
    if (bridged() && session && session.mode === 'subtitle') pipRectOn();
    // 本机路：先探（旧系统 / 语言不支持 / 资产缺失都具名），缺资产就先进 downloading 态下载，下完再起识别
    const beforeGen = prep.dlGen || 0;
    if (!(await ensurePacksForPair())) return;
    // BEL-188 Q7：这一侧已经真的能开口 ⇒ 不管这一轮下过什么，都继续开麦。
    // 冷启动首点「开始」时 VAD 的 ensure 成功曾被无条件记成「下过包」，side 明明 ready
    // 也在开麦前 return（随后胶囊显示「已暂停」）。开麦前 return 只能留给还没就绪的一侧。
    const sideReady = ptt ? talkSideReady(ptt.side) : false;
    // 这一轮真的下过 ASR / 基础包、且这一侧还没就绪：停在「下好了，点下面的键开始」，不开麦（改稿 G）。
    if ((prep.dlGen || 0) !== beforeGen && !sideReady) {
      pttAbort();
      phase = 'idle';
      prep.readyUntil = Date.now() + 4000;
      prep.running = false;
      canvas.view('state');
      setTimeout(() => canvas.view('state'), 4200);
      return;
    }
    // 这一侧仍没就绪（基础组件或识别包没落地）、也不在下载：不静默 idle ——
    // 给具名错误（识别包还没装好），卡片上的「重试」走 retryPacks；胶囊留在「准备中」。
    if (ptt && !sideReady) {
      pttAbort();
      prep.stalled = true;
      halt('device', 'assets');
      return;
    }
    openSocket();
    canvas.view('state');
    startedAt = now();
    await keepAliveOn();
    if (phase !== 'preparing') return;   // 等保活的这一拍里被停掉了
    const ok = await micStart();
    if (!ok) return;
    // 桥的路：granted 事件把 preparing 切成 listening；页内的路：这里就切
    if (!bridged() && phase === 'preparing') phase = 'listening';
    canvas.view('state');
  }
  let startedAt = 0, earlyRetries = 0;
  // 本场收到过 silent / sound 没有（决定 10 修订二）：决定静音门的暂停句指不指向权限
  let sysSilent = false, sysSound = false;
  // 听了这么久还一个非零样本都没有 ⇒ 说一句（#424）。8 秒：比原生那条 3 秒的探测宽松，
  // 给「开始 → 切到浏览器 → 点播放」留足时间，又远早于 30 秒的静音门。
  const DEAF_HINT_MS = 8000;
  let deafHinted = false;
  function silentHint() { return t('subtitle_bar_silent', '还没听到系统声音 — 视频在放却一直没字？可能没开系统录音权限'); }
  // BEL-370: PTT 点停收口时若当前侧仍有肉眼可见的多词半句从未收到原生 final（如 macOS SpeechTranscriber
  // 长静默挂起或被丢弃），在关麦前兜底提交该半句，避免用户点停后屏幕上刚翻出的句子凭空消失。
  function commitPendingPttPartial() {
    const activePttBase = ptt ? pttLangOf(ptt.side) : '';
    if (!activePttBase || !partialBy[activePttBase]) return;
    const pLeft = partialBy[activePttBase];
    const pTxt = String((pLeft && pLeft.text) || '').trim();
    const pLoc = localeForBase(activePttBase);
    const segHas = !!(seg && seg.pending && seg.pending(pLoc));
    const multiWord = normLatinWords(pTxt).length >= 2 || (C.xtalkCjkCount && C.xtalkCjkCount(pTxt) >= 4);
    const lastRow = (session && session.rows && session.rows.length) ? session.rows[session.rows.length - 1] : null;
    const dupLast = !!(lastRow && C.normDupText && C.normDupText(lastRow.text) === C.normDupText(pTxt));
    if (pTxt && multiWord && !segHas && !dupLast && (Date.now() - (pLeft.at || 0)) <= 15000) {
      delete partialBy[activePttBase];
      feedRecognized(pLoc, pTxt, { force: true, rescued: true });
    }
  }
  // 暂停：不再发 PCM，麦克风与 socket 都停（暂停期间不该产生任何计费）。
  function pause(reason) {
    // R14 ②：候补转交必须在 pttAbort 前结算（pttAbort 会清强制语言 ⇒ canXfer 失效）。
    if (xferGate) { try { xferGate.stop(); } catch (_) {} }
    // 方案 1：必须在 pttAbort 之前记住「这一停是按键收音」，否则关麦前的句头闸放行条件永远为假
    //（第七轮那处 `if (ptt || pttStopTimer)` 就是这么失效的）。
    const wasPtt = !!(ptt || pttStopTimer);
    pttAbort();   // 按住/锁定时点「暂停」：以这一下为准，这一句丢掉、不落行（P-07）
    if (phase !== 'listening') return;
    phase = 'paused'; pauseReason = reason || 'user'; resumeSide = '';
    C.pause(session, now());
    sq.clear(); speakingRid = 0;
    if (typeof LearnTTS !== 'undefined') LearnTTS.stop();
    try { if (bridged() && NativeAudio.micMute) NativeAudio.micMute(false); } catch (_) {}
    // 模型断句路：关 socket 前把缓冲 force 收尾（点停的那句的收口片此刻已在缓冲里）。
    // 异步回来时 phase 已是 paused —— 行照落（addFinal 不看相位），这是设计：用户点停
    // 后 1–2s 行补上是「补完」，不是「跳动」。
    if (seg) { try { seg.settle('stop'); } catch (_) {} }   // 唯一收尾出口：等待中的强制送（在飞的等它回来）
    // 句头闸放行**放在这里**（收口之后、关麦之前）：final 一般要收口后 0.4–0.9s 才到，
    // 太早放行时它还没进闸（第六轮评审：放行时机挪到关麦前）。只有按键收音才放行，自动模式不放行
    // （wasPtt 在 pttAbort 之前就记住了）。
    if (wasPtt) drainGateHeld();
    else if (mode === 'subtitle') drainGateHeld();
    micStop(); closeSocket();
    nativeSessionOff();   // 锁屏卡 / 灵动岛也一起收（收音＝开麦，见 nativeSessionOn 的注释）
    if (inc) inc.reset();
    clearPartials();
    // 「没有声音」与「拿不到声音」是两回事，出口也相反（#424）。指向权限的条件有两个，
    // 任一成立即可：
    //   · 原生报过 silent 且从没报过 sound（决定 10 修订二 + O2，需要「别的 App 正在出声」）；
    //   · **这一场一个非零样本都没收到**（`session.heardAny`）—— 原生那条判据只在开始后
    //     3 秒量一次，而我们自己的文档教的顺序是「先在 App 里开始，再去点播放」，
    //     于是最常见的那一种恰好量不到：#420 当天就是这样，30 秒后得到的是「没有声音」。
    const deaf = !session.heardAny || (sysSilent && !sysSound);
    // BEL-188：静音门那句「可能没开权限」指哪一门，由采集源决定。iOS 的 capsProbe() 报
    // 'unsupported' ⇒ captureSource() 是 'mic'，不能把 macOS 的「屏幕与系统录音」印给 iPhone。
    const src = (session && session.mode === 'subtitle')
      ? C.captureSource(bridged() ? NativeAudio.audioCaps() : null)
      : null;
    if (reason === 'silence') note(session.mode !== 'subtitle' ? t('listen_stop_silence', '听不到声音（30 秒静音）— 已暂停以免计费。')
      : deaf && src === 'system' ? t('subtitle_stop_silence_permission', '30 秒没有声音 — 已暂停。如果视频一直在放却没字，可能没开系统录音权限：到 系统设置 › 隐私与安全性 › 屏幕与系统录音 允许「大肚猴翻译」，再点「继续」。')
      : deaf && src === 'mic' ? t('subtitle_stop_silence_mic_permission', '30 秒没有声音 — 已暂停。如果视频一直在放却没字，可能没开麦克风权限：到 设置 › 隐私与安全性 › 麦克风 允许「大肚猴翻译」，再点「继续」。')
      : t('subtitle_stop_silence', '30 秒没有声音 — 已暂停以免计费。视频继续播放后点「继续」。'), false);
    // 'silence-permission' 会渲染 subtitle_bar_silence_permission 并在条上给「打开系统设置」，
    // 只在真·系统录音（macOS）时发；mic / 未知源发通用的 'silence'，别把 iOS 引去 Mac 设置。
    subState(reason !== 'silence' ? 'paused' : session.mode === 'subtitle' && deaf && src === 'system' ? 'silence-permission' : 'silence');
    canvas.view('state');
  }
  // 具名停止：与暂停同一形状，但原因来自外部（拒绝、连接断、被打断、启动失败）。
  /** 改语言之后这场起不来 ⇒ **回到改之前那一对**（2026-10-07 真机批 28）。
   *  失败可能发生在补包那一步，也可能发生在 `stt-start` 之后（设备说支持、但识别包没装好）——
   *  所以兜在 halt 上，而不是只兜在补包那一步。 */
  let langRevert = null;     // { other }：一次改语言期间记下「改之前那门」
  function revertLangIfNeeded() {
    const r = langRevert; langRevert = null;
    if (r && r.video && session && cfg && mode === 'subtitle') {
      if (C.baseCode(cfg.myLang) === r.video) return;
      cfg.myLang = r.video;
      try { chrome.storage.local.set({ subtitleVideoLang: r.video }); } catch (_) {}
      const backTo = r.video === 'auto' ? t('lang_auto', '自动') : langLabel(r.video);
      beginPipeline().then(() => { if (phase === 'listening' || phase === 'preparing') note(t('listen_lang_unsupported_revert', '这门语言这台设备识别不了 — 已经回到「{lang}」').replace('{lang}', backTo)); }).catch(() => {});
      canvas.view('mode');
      return;
    }
    if (!r || !r.other || !session || !cfg) return;
    if (C.baseCode(cfg.otherLang) === r.other) return;
    cfg.otherLang = r.other; cfg.lang = r.other; otherSelVal = r.other;
    const key = mode === 'subtitle' ? 'subtitleVideoLang' : 'listenOtherLang';
    try { const patch = {}; patch[key] = r.other; chrome.storage.local.set(patch); } catch (_) {}
    const back = t('listen_lang_unsupported_revert', '这门语言这台设备识别不了 — 已经回到「{lang}」').replace('{lang}', langLabel(r.other));
    beginPipeline().then(() => { if (phase === 'listening' || phase === 'preparing') note(back); }).catch(() => {});
  }

  function halt(reason, why) {
    // 改稿 D：**能自动续听**的两种停机（断线重连 / 来电）先记下收音侧 —— resume() 要用它把
    // 「收音中」恢复回来（否则重连之后麦开了却没有收音侧）。其它停机一律不续。
    if ((reason === 'socket-retry' || reason === 'locked') && ptt) resumeSide = ptt.side;
    pttAbort();   // 具名停止（拒绝/断线/被打断）：收音态与强制语言一起清掉
    if (phase === 'ended' || phase === 'idle') return;
    // 「这门语言这台设备弄不了」⇒ 回到上一对，别把整场丢掉（见上面那段注释）。
    // 没有待回退的改语言时，assets 要落到下面那句「包没装好」，不能在这里吞掉。
    // 回退成功的那次不是停机：人还在这一场里，不记 asr_fail。
    if ((reason === 'device' || reason === 'socket') && (why === 'locale' || why === 'assets') && langRevert) { revertLangIfNeeded(); return; }
    if (reason !== 'socket-retry') noteAsrFail(reason, why);
    phase = 'halted'; pauseReason = reason;
    // listen_rescue_obs：具名 halt 且不会自动续听时发；socket-retry / locked 会续听，不在中途 flush
    if (reason !== 'socket-retry' && reason !== 'locked') {
      try { flushRescueObs(); } catch (_) {}
    }
    C.pause(session, now());
    // 停了听就别再读积压的译文 —— 那些话的上下文已经过去了
    sq.clear(); speakingRid = 0;
    if (typeof LearnTTS !== 'undefined') LearnTTS.stop();
    try { if (bridged() && NativeAudio.micMute) NativeAudio.micMute(false); } catch (_) {}
    micStop(); closeSocket();
    nativeSessionOff();   // 具名停止同样收会话（socket-retry / 来电的自动续听会再开）
    if (inc) inc.reset();
    clearPartials();
    const why1 = String(why || '').replace(/\s+/g, ' ').slice(0, 80);
    const grantCode = reason === 'grant' ? (why1 || 'auth') : '';
    const msg = reason === 'grant' ? (typeof TranslationCore !== 'undefined' ? TranslationCore.haltMessage(grantCode) : '')
      : reason === 'headphones' ? t('subtitle_bar_headphones', '听不到视频声音 · 摘下耳机用外放')
      : reason === 'denied' ? (session && session.mode === 'subtitle' && C.captureSource(bridged() ? NativeAudio.audioCaps() : null) === 'system'
        ? t('subtitle_bar_denied', '听不到系统声音 — 请到 系统设置 › 隐私与安全性 › 屏幕与系统录音，允许「大肚猴翻译」')
        : t('listen_stop_denied', '麦克风被拒绝 — 去「设置 › 隐私 › 麦克风」允许大肚猴翻译。'))
      // `locale` 是「这台设备的识别器不支持这门语言」的协议码（原生刚来的 reason），
      // 别把码当原文印出来（2026-10-07 批 28：屏上出现过「转写连接中断：locale」）。
      : reason === 'socket' && why1 === 'locale' ? needText('locale')
      : reason === 'socket' ? t('listen_stop_socket', '转写连接中断：{why} — 已听的句子还在。').replace('{why}', why1)
      : reason === 'socket-retry' ? t('listen_stop_socket_retry', '转写连接中断：{why} — 正在重连…').replace('{why}', why1)
      : reason === 'locked' ? t('listen_stop_locked', '录音被系统停止了（来电或其它 App 占用麦克风）— 挂断后会自动继续，或点「开始听」。')
      // 失败原因**按协议码**翻成人话（原生送的是 offline/http/sha/load，不是系统原文）——
      // 真机批 28 上这里把 `Error Domain=SFSpeechErrorDomain Code=11 "Too many allocated locales"`
      // 原样拼进「多半是网络问题」，既看不懂、又说错了原因。
      : reason === 'assets' && why1 !== 'locales' ? t('listen_assets_failed2', '离线模型下载失败：{why} — 再点一次「开始听」重试。')
        .replace('{why}', (typeof LearnTTS !== 'undefined' && LearnTTS.reason) ? LearnTTS.reason(why1, t) : why1)
      // 识别器的语言名额用满（Apple 每 App 上限由系统报）：**与网络无关**。第 5 轮起改由
      // 「名额已满」卡片说（含让出出路），这里不再印一句会误导的说明。
      : (reason === 'device' || reason === 'socket') && why1 === 'locales'
        ? ''
      // 「设备说支持、但它的识别包还没装好」是另一种情况（2026-10-07 查实：probe 回
      // `{ok:true, assets:"missing"}`）—— 以前一律说成「不支持这门语言」，用户以为系统没有它。
      : (reason === 'device' || reason === 'socket') && why1 === 'assets'
        ? t('listen_lang_assets_missing', '这门语言的识别包还没装好。连上网后点一次「开始听」就能补上。')
      // 'os' 与 'device' 同归 needText（2026-09-29 清理）：那句「macOS 14.4」已删 —— 26 下限
      // 把它挡在前面，真到这里也是「需要 iOS 26 / macOS 26」这句真的。
      : (reason === 'device' || reason === 'os') ? needText(why1 === 'locale' ? 'locale' : 'os')
      : t('listen_stop_failed', '麦克风启动失败：{why} — 再点一次「开始听」。').replace('{why}', why1);
    note(msg, true, grantCode ? (grantCode === 'auth' ? 'sec-engines' : 'grant-card') : '');
    subState(reason === 'grant' ? 'grant' : reason === 'socket-retry' ? 'reconnecting' : reason === 'socket' ? 'socket' : reason === 'denied' ? 'denied' : 'paused');
    canvas.view('state');
  }
  async function resume() {
    if (phase !== 'paused' && phase !== 'halted') return;
    await beginPipeline();
    nativeSessionOn();   // 续听要把音频会话 / 灵动岛 / 锁屏卡一起开回来
    // 改稿 D：断线重连 / 来电结束的**自动**续听，要回到「收音中」—— 否则麦开了却没有收音侧，
    // 界面（高亮 / 小字）与麦克风对不上。用户手动「点一下」开的那种不经过这里（pttToggle 自己设）。
    if (resumeSide && phase === 'listening') {
      const s = resumeSide; resumeSide = '';
      pttBegin(s);   // 方案 1：统一进入收音态（setPtt(true) 只在这里/上面那一处）
      canvas.view('state');
    }
  }
  function resumeByUser() { earlyRetries = 0; return resume(); }
  function toggle() {
    if (phase === 'listening') { pause('user'); return; }
    if (phase === 'paused' || phase === 'halted') {
      // 方案 B：拒绝 / 系统框在飞时这颗「开始」不开麦、也不 resume；
      // 从设置回来授权之后才放行（not_determined 放行并画 first-hint）。
      if (!micPermCanStart({ kind: 'start' })) return;
      resumeByUser();
      return;
    }
    if (phase === 'idle' || phase === 'ended') start();
  }
  function end() {
    const wasPtt = !!(ptt || pttStopTimer);   // 同 pause：先记，再清（方案 1）
    pttAbort();   // 按住/锁定时点「结束」：这一句丢掉，然后正常结束（P-07）
    if (!session || phase === 'ended') return Promise.resolve();
    diagAudioDisarm();
    C.pause(session, now());
    phase = 'ended'; resumeSide = '';
    if (wasPtt) drainGateHeld();
    else if (mode === 'subtitle') drainGateHeld();   // 方案 1：关麦前立即放行句头闸扣住的片
    micStop(); closeSocket(); keepAliveOff();
    if (clockTimer) { clearInterval(clockTimer); clockTimer = null; }
    // P2（第二轮）：结束前把缓冲**同步**交给旧路出行（drain 硬切 → fallback/passRow），
    // 再 dispose。否则「点结束」会把还没送出的字直接清掉（回归）。
    let settleP = Promise.resolve();
    if (seg) {
      const s0 = seg;
      // 收尾（第四轮）：settle('end') 把等待中的立即交旧路、在飞那段最多等 3s（超时作废），
      // 之后才 dispose（成功或异常都必须收掉计时器）。
      try {
        settleP = Promise.resolve(s0.settle('end')).then(
          () => { try { s0.dispose(); } catch (_) {} },
          () => { try { s0.dispose(); } catch (_) {} },
        );
      } catch (_) { try { s0.dispose(); } catch (_) {} }
    }
    segSpeakN = 0;
    if (inc) inc.reset();
    clearPartials();
    pipRectOff(); pipWindow = ''; pipReason = ''; paintPipFloat();
    if (bridged() && session.mode === 'subtitle') NativeAudio.subtitleHide();
    nativeSessionOff();
    sq.clear(); speakingRid = 0;
    if (typeof LearnTTS !== 'undefined') LearnTTS.stop();
    try { if (bridged() && NativeAudio.micMute) NativeAudio.micMute(false); } catch (_) {}
    closeShow();
    canvas.view('state');
    // 收获时刻（telemetry-design §3.12 ④）：听译 / 实时字幕结束、而且真的出过句子。
    // 发生在会话结束的回调里（包括自动结束），与「结束」按钮本身是否被点无关 —— 门槛
    // 与节奏都在 feedback.js，这里只报「发生了」。
    try {
      const s = C.summary(session, now());
      // 评分只在这场真的出过译文、而且眼前没有失败面 / 停泵面的时候问。
      const failUp = trHalt.blocksPump() || (session.rows || []).some((r) => r.trErr);
      if (s && Number(s.them) > 0 && session.tmOk && !failUp
        && typeof MTFeedback !== 'undefined' && MTFeedback.noteValueMoment) {
        MTFeedback.noteValueMoment('listen').catch(() => {});
      }
    } catch (_) {}
    // listen_rescue_obs：正常结束，发送至多 1 条会话级旁证（发送门在累加器内）
    try { flushRescueObs(); } catch (_) {}
    return settleP;   // leave() 要 await 它：收尾（≤3s）之后再清账本
  }
  // 返回 = 结束会话（语料已逐句写了，不丢）；还在听时先确认一下（用户 09-07 裁定 B）。
  // 页内确认（LearnDialog）：App 的 WKWebView 没有原生确认框，window.confirm 恒为 false。
  // 离开页 = 用户主动结束会话。布局/尺寸变化路径禁止调用 leave（INV-1）。
  async function leave() {
    let settleBg = null;
    if (session && phase !== 'ended' && phase !== 'idle') {
      const hasRows = !!(session.rows && session.rows.length);
      const prepEmpty = (phase === 'preparing' || phase === 'downloading') && !hasRows;
      if (!prepEmpty) {
        const paused = phase === 'paused' || phase === 'halted';
        const ask = session.mode === 'subtitle'
          ? (paused
            ? t('subtitle_leave_confirm_paused', '已暂停。离开会结束这次字幕，已出的句子保留。')
            : t('subtitle_leave_confirm', '还在听。离开会结束这次字幕，已出的句子保留。'))
          : (paused
            ? t('listen_leave_confirm_paused', '已暂停。离开会结束这次对话，已听的句子保留。')
            : t('listen_leave_confirm', '还在听。离开会结束这次对话，已听的句子保留。'));
        // B-23: hide iOS native PiP inline preview subview while LearnDialog is open
        // so Apple's native placeholder ("此视频正以画中画播放。") cannot punch through the modal.
        const hadPip = !!(session.mode === 'subtitle' && pipHost());
        if (hadPip) {
          pipRectOff();
          try { NativeAudio.subtitleFloat(null); } catch (_) {}
        }
        const okLeave = await LearnDialog.confirm(ask, { ok: t('listen_leave_ok', '结束并离开') });
        if (!okLeave) {
          if (hadPip && session && phase !== 'ended') pipRectOn();
          return;
        }
      }
      // BEL-362 P0-3：立即切回首页，不卡在 s0.settle('end')（最多 3s）上；
      // end() 已同步停麦/关 socket/停保活，并在后台完成 s0.settle('end') -> s0.dispose()。
      settleBg = end();
    }
    gen++;
    if (clockTimer) { clearInterval(clockTimer); clockTimer = null; }
    session = null; phase = 'idle'; subLastFinalRid = 0;
    trHalt = createHalt();
    creditHaltMeta = null;
    speakerEvicted = false; lastSpeakerByBase = {}; punctSessionActive = false;
    if (!settleBg && seg) { try { seg.dispose(); } catch (_) {} }   // P1-1：清掉计时器，停掉旧会话的在途
    seg = null; segDegrade = false; segSpeakN = 0;
    try { GrantFirstValue.onCompanionFinished(); } catch (_) {}
    cameFrom = sourceNow();
    showOnlySection(document, cameFrom);
    if (settleBg && typeof settleBg.catch === 'function') settleBg.catch(() => {});
    // 回首页时把入口状态按**当下的系统真实资产状态**重算一次（第 4 轮问题 1）：会话期间
    // 的探针（切语言触发的 storage 变更）可能留下过时结论，离开不重算就会把入口钉成灰的。
    // 不阻塞切页返回，在后台完成刷新。
    try { Promise.resolve(refreshEntry()).catch(() => {}); } catch (_) {}
  }
  // P1-2：当前登录态只从宿主显式注入的 getter 读（shell 的 currentSession）。
  // 没有 getter 就是「未知 → 按未登录处理」；绝不读 #signed-in.hidden 猜。
  // LearnAuth.userId() 是 async，Promise 恒真 —— 不能拿它做同步判据。
  function signedInNow() {
    try {
      if (typeof sessionGetter === 'function') return !!sessionGetter();
    } catch (_) {}
    return false;
  }
  function sourceNow() { return signedInNow() ? 'signed-in' : 'signed-out'; }

  // P1-1：进 listen / 回前台拉一次余额。失败时 quota 保留上次值并带 stale，
  // meterView 会由 spentText 统一标注「未刷新」。
  function refreshGrantBalance(force) {
    try {
      Quota.refresh({ force: !!force }).then((r) => {
        if (r && r.balance) {
          grantBalance = r.balance;
          if (!maybeClearCreditHalt(grantBalance)) {
            try { canvas.view('meter'); } catch (_) {}
          }
        }
      }).catch(() => {});
    } catch (_) {}
  }

  // 跳进设置页时暂存当前会话与已听句子，关闭后原位恢复；iOS 需顺带收起原生 PiP。
  function suspendForSettings() {
    if (phase === 'listening') pause('user');
    sq.clear(); speakingRid = 0;
    try { if (typeof LearnTTS !== 'undefined' && LearnTTS.stop) LearnTTS.stop(); } catch (_) {}
    try { if (bridged() && NativeAudio.micMute) NativeAudio.micMute(false); } catch (_) {}
    if (mode === 'subtitle' && pipHost()) {
      pipRectOff();
      try { NativeAudio.subtitleFloat(null); } catch (_) {}
    }
  }
  // 从设置页返回时重读配置并刷新额度条；若先前因鉴权/额度停泵且新配置可用，自动解泵并重试。
  async function resumeFromSettings() {
    const prevKey = (cfg && cfg.tr && cfg.tr.apiKey) || '';
    const prevProv = (cfg && cfg.tr && cfg.tr.provider) || '';
    let nextCfg = null;
    try { nextCfg = await readCfg(); } catch (_) { nextCfg = null; }
    if (nextCfg) {
      cfg = nextCfg;
      mySelVal = nextCfg.selMyLang || mySelVal;
      otherSelVal = nextCfg.selOtherLang || otherSelVal;
      autoSpeakVal = nextCfg.rawAutoSpeak !== false;
      subsCaptureVal = nextCfg.subtitleCapture !== false;
    }
    const clearedByQuota = maybeClearCreditHalt(grantBalance);
    refreshGrantBalance(true);
    const nextKey = (cfg && cfg.tr && cfg.tr.apiKey) || '';
    const nextProv = (cfg && cfg.tr && cfg.tr.provider) || '';
    const engineChanged = nextKey !== prevKey || nextProv !== prevProv;
    if (!clearedByQuota && trHalt.blocksPump() && (engineChanged || (!grantOn && nextKey))) {
      trHalt.retry();
      creditHaltMeta = null;
      note('');
      const rows = session ? session.rows.filter((r) => r.trErr && !r.tr) : [];
      for (const row of rows) retranslate(row, true);
    }
    if (session && mode === 'subtitle' && pipHost() && phase !== 'ended') {
      pipRectOn();
    }
    batchView(() => {
      canvas.view('mode');
      canvas.view('state');
      canvas.view('history');
      canvas.view('meter');
      canvas.view('now');
    });
  }
  function abortOnSignOut() {
    try { if (session && phase !== 'ended') end(); } catch (_) {}
    gen++;
    if (clockTimer) { clearInterval(clockTimer); clockTimer = null; }
    session = null; phase = 'idle'; subLastFinalRid = 0;
    trHalt = createHalt();
    creditHaltMeta = null;
    if (seg) { try { seg.dispose(); } catch (_) {} }
    seg = null; segDegrade = false; segSpeakN = 0;
    if ($('app-listen')) $('app-listen').hidden = true;
  }

  // m === 'subtitle' 打开实时字幕（§9.8）：先停在准备态，点「开始」才开始（画布 M3 / I2）；
  // 其余（含点击事件对象）一律是对话，照旧一进来就开始听。
  // 打开听译页。若已有 session（例如从设置返回），不新建 —— 尺寸变化更不得走 open（INV-1）。
  function open(m) {
    mode = m === 'subtitle' ? 'subtitle' : 'conv';
    // BEL-273：新一次进入重新走权限门；保留已读到的真实状态，只清解释/待重放。
    if (!session) {
      trHalt = createHalt();
      creditHaltMeta = null;
      micPerm = Object.assign(MicPerm.initial(), { state: micPerm.state });
      micPermPending = null;
      micPermFirstHint = false;
    }
    // BEL-223：把这次进入的功能面记给冷启会话 —— listen（对话听译）/ live_caption（实时字幕）。
    // App 没有 web_caption 这个面（它只由扩展的网页字幕会话产生），这里不发。
    try { TelemetrySession.enter(mode === 'subtitle' ? 'live_caption' : 'listen'); } catch (_) {}
    // asr_entry（telemetry-design §3，surface 'app_home' 是 2026-09-16 加的枚举）：
    // 两张模式卡的**共同落点**，一处覆盖「对话 · 实时听译」与「实时字幕」。
    // BEL-223：started 是「打开了听译页 / 字幕页」，不是开麦；surface 用功能面
    // listen / live_caption 分开（灰卡 no_live 仍是 app_home）。
    // 只可能是 started —— 灰态时按钮是 disabled，不发 click；「想用但被挡住」那一下
    // 记在 app.js 的 need-live-go 上（result:'no_live'）。
    try {
      if (typeof MTTelemetry !== 'undefined') {
        MTTelemetry.track('asr_entry', { surface: funnelSurface(), result: 'started' });
      }
    } catch (_) {}
    cameFrom = sourceNow();
    showOnlySection(document, 'app-listen');
    try { GrantFirstValue.onEntryOpened(funnelSurface()).catch(() => {}); } catch (_) {}
    refreshGrantBalance(true);
    // BEL-362 P0-3：把 open() 同步阶段的 note / paintMode / history / now / summary / micPermEnter / state
    // 全部合并为 1 次 flushSync，消除进入听译/实时字幕时的 7–9× 连续整树提交。
    batchView(() => {
      note('');
      paintMode(true);
      canvas.view('history'); canvas.view('now'); canvas.view('summary');   // 原开页收小结卡：原 :712 直写 hidden=true
      // BEL-273：进入听译/字幕就预检麦克风权限（只读，不弹框）。
      micPermEnter();
      canvas.view('state');
    });
    if (mode === 'subtitle') {
      readCfg().then((c) => {
        if (mode === 'subtitle' && !session) {
          batchView(() => {
            cfg = c;
            subsCaptureVal = c.subtitleCapture !== false;
            canvas.view('mode');
            canvas.view('state');
            syncSpeakerBridge(c);
            warmPunct();
          });
        }
      });
      return;
    }
    // 对话页（改稿 D，2026-10-09）**不再一进来就开麦**：点底部那两个键才开始收音 / 开麦。
    // 只把配置读起来（语言名、灰掉原因要它），会话建在第一次点键那一刻。
    readCfg().then((c) => {
      if (!session) {
        batchView(() => {
          cfg = c;
          mySelVal = c.selMyLang || mySelVal;
          otherSelVal = c.selOtherLang || otherSelVal;
          autoSpeakVal = c.rawAutoSpeak !== false;
          subsCaptureVal = c.subtitleCapture !== false;
          canvas.view('mode');
          canvas.view('state');
          warmPacks();
          syncSpeakerBridge(c);
          warmPunct();
        });
      }
    });
  }

  // 两种用法共用这一页：只切文案与几个只属于对话的控件（§9.8 表：没有 ↔ / 给对方看 / 朗读 / 锁屏卡）。
  function paintMode(skipStorage) {
    const sub = mode === 'subtitle';
    const caps = bridged() ? NativeAudio.audioCaps() : null;
    // 文案按原生报的能力分 Mac / iPhone（有系统声音 = Mac）；还不知道时退回宿主形态
    const macLike = caps ? caps.system !== 'unsupported' : isMacHost();
    if (!skipStorage) {
      try {
        chrome.storage.local.get(['listenOtherLang', 'subtitleVideoLang', 'subtitleCapture'], (st) => {
          st = st || {};
          if (!sub) otherSelVal = C.baseCode(st.listenOtherLang) || 'en';
          subsCaptureVal = st.subtitleCapture !== false;
          canvas.view('mode');
        });
      } catch (_) {}
    }
    canvas.view('mode');
  }
  // modeView：paintMode 的静态部分数据化（macLike 在渲染时现算，与原同步涂写同一时点）。
  function modeView() {
    const sub = mode === 'subtitle';
    const caps = bridged() ? NativeAudio.audioCaps() : null;
    const macLike = caps ? caps.system !== 'unsupported' : isMacHost();
    const lay = subtitleChromeLayout();
    const compactPip = lay.captionChrome === 'compactPipPath';
    const pipOn = sub && !!caps && caps.system === 'unsupported' && compactPip;
    const deskWide = lay.deskBand === 'deskWide';
    const deskLangA = langLabel(cfg && cfg.myLang);
    const deskLangB = langLabel(cfg && cfg.otherLang);
    return {
      sub,
      captionChrome: lay.captionChrome,
      captionDesk: lay.captionChrome === 'captionDesk',
      deskWide,
      deskNarrow: lay.deskBand === 'deskNarrow',
      deskCtaText: t('subtitle_desk_wide_cta', '在分屏另一半打开视频或浏览器播放；这边看字幕。也可离开 App，字幕浮在画中画。'),
      deskLangLine: lay.captionChrome === 'captionDesk' ? `${deskLangA} ⇋ ${deskLangB}` : '',
      title: sub ? t('subtitle_title', '实时字幕') : t('listen_title', '对话'),
      myLabel: sub ? t('listen_my_lang_label', '我的语言') : t('listen_lang_me_label', '我'),
      otherLabel: sub ? t('subtitle_video_lang_label', '视频的语言') : t('listen_lang_other_label', '对方'),
      arrow: sub ? '←' : '⇄',
      // 语言区（§9.6.1.8，2026-10-07 用户拍）：**两门对称互译** ——
      // 「听到一种语言，就译另一种语言」。没有「我 / 对方」的角色，也没有自动跟随、没有 sheet。
      // 字幕那页没有「我」这一侧，用角色标签（视频语言 → 译成），同一对键、同一个控件。
      langPairLabels: sub ? [t('subtitle_video_lang_label', '视频语言：'), t('target_lang_label', '译成')] : ['', ''],
      langDirArrow: sub ? (lay.captionChrome === 'captionDesk' ? '⇋' : '→') : '⇄',
      // 改稿 D（2026-10-09）：听译页不再有「听到 A → 译成 B」那一行提示 —— 语言对本身就写在
      // 两个录音键上（左＝你说的、右＝对方说的）。字幕页本来就没有。`langDirsText` 随之退役。
      // 字幕左格多一个「自动」（默认）：视频语言交给 LID 认（候选 = 上次认出来的 + 译成）。
      langOptionsA: (sub ? [{ code: 'auto', label: t('lang_auto', '自动'), disabled: false }] : []).concat(langOptionsFor(cfg && cfg.myLang)),
      langOptionsB: langOptionsFor(cfg && cfg.otherLang),
      langValueA: C.baseCode(cfg && cfg.myLang),
      langValueB: C.baseCode(cfg && cfg.otherLang),
      autospeakRowHidden: sub,
      macNoteShown: !sub && isMacHost(),
      prepHidden: !sub,
      pipShown: pipOn,
      pipGeom: pipOn,
      pipFloatLabel: t('subtitle_pip_float', '字幕'),   // 原 paintMode 恒写 #app-subs-float
      partialsHidden: pipOn,   // 半句两行被小窗预览占位顶掉（协议补充决定（三）17）
      subsTipText: sub && compactPip ? (macLike
        ? t('subtitle_tip_mac', '开始后，字幕出现在屏幕下方的悬浮条上；每句定稿也会列在这里。')
        : t('subtitle_tip_ios', '先点开始，再去任意 App（Safari、Chrome、YouTube、播客…）外放播放；字幕会浮在画中画小窗里。戴耳机时听不到视频声音。')) : '',
    };
  }

  // ── ↔ 换语言（归属判错时用户点一下）──────────────────────────────────────────
  //
  // 一次点击要做完五件事，顺序是硬的：**先按旧方向算出已写进语料的那张卡，再翻转** ——
  // 反过来就算不出它的 id 了（语料里「学的永远是外语那一面」，换语言会让两面互换）。
  async function flipRow(row) {
    if (!row || !session) return;
    session.flips = (session.flips || 0) + 1;
    const before = C.flipWho(row);          // 翻转并钉住，交回旧方向的快照
    const wasWritten = row.written;
    row.written = false;                    // 新方向的卡等译文到了再按正常的门写一次

    // ① 界面先一致，再做别的。旧方向的译文必须**同步**清掉：语料回收是异步的，
    //    把清空排在它后面，屏幕上会有一段「归属已经翻了、译文还是旧方向」的时间。
    row.tr = ''; row.trErr = false;
    if (speakingRid === row.rid) { speakingRid = 0; if (typeof LearnTTS !== 'undefined') LearnTTS.stop(); }
    sq.drop(row.rid);
    canvas.view('history');
    if (showRid === row.rid) canvas.view('show');

    // ② 立刻按新方向重译。**不自动重读**：用户翻历史点 ↔ 时突然大声念一句是最吓人的
    //    副作用，而且换语言这个动作本身说明前一次朗读已经发生过了。
    retranslate(row, true);

    // ③ 回收旧卡。用**翻转前**的快照算 id —— 语料里「学的永远是外语那一面」，换语言会让
    //    两面互换，不回收就留下一张面反了的卡。走 deleteItems 而不是绕过账本：它写删除
    //    账本，会同步到别的设备。放在重译之后是因为它不该拖慢屏幕。
    if (wasWritten && typeof LearnStore !== 'undefined' && typeof LearnModel !== 'undefined') {
      try {
        const old = C.draftFor(Object.assign({}, row, before), session, cfg);
        const n = await LearnStore.deleteItems([LearnModel.itemId(old.lang, old.text)], now());
        // deleteItems 返回**真删掉的条数**。0 = 被「用户已经复习过」的保护挡下了
        // （也可能它早被淘汰了，但那时这句提示无害）。如实说一声，不假装删干净了。
        if (!n) note(t('listen_flip_kept_card',
          '换到另一种语言了 · 之前那张卡你已经复习过，留在「来源 › 对话」里'), false);
      } catch (_) { /* 删不掉不该挡住换语言本身 */ }
    }
  }
  // 「识别原文」展开开关（原视图内 r.showRaw=!r.showRaw; renderHistory()）
  function toggleShowRaw(row) { row.showRaw = !row.showRaw; canvas.view('history'); }

  // ── 放大给对方看（历史行叠层，底下照常在听）────────────────────────────────
  function ttsReady() { return typeof LearnTTS !== 'undefined' && !!(LearnTTS.engine && LearnTTS.engine()); }
  function deviceTts() { const e = ttsReady() ? LearnTTS.engine() : null; return !!(e && e.type === 'device-speech'); }
  function foreignOf(row) { return row.who === 'me' ? row.tr : row.text; }
  function nativeOf(row) { return row.who === 'me' ? row.text : row.tr; }
  function openShow(row) {
    if (!row) return;
    showRid = row.rid;
    canvas.view('show');
  }
  // showView：renderShow 的数据版。row 缺失时收卡并清 showRid（与原 renderShow 同一副作用）。
  function showView() {
    const row = session && session.rows.find((r) => r.rid === showRid);
    if (!row) { showShown = false; if (showRid) showRid = 0; return { shown: false }; }
    const big = foreignOf(row), small = nativeOf(row);
    return {
      shown: true,
      big: big || (row.trErr ? t('listen_tr_failed', '译文失败 · 重试') : t('listen_pending', '⏳ 译文准备中…')),
      sub: small || '',
      againShown: !!(ttsReady() && big),
      speakingShown: speakingShow,
    };
  }
  function closeShow() {
    showRid = 0;
    showShown = false;
    speakingShow = false;
    canvas.view('show');
    // 关卡片只掐**一次性**的那种朗读（队列空 = 用户手点读了一句）。整场排队的自动朗读
    // 不该因为关了一张卡就断掉 —— 它读的是整段对话，不是这张卡。
    if (!sq.size() && typeof LearnTTS !== 'undefined') LearnTTS.stop();
  }
  let speakOutGen = 0;
  // 语言从参数来（对方的话读给我听、我的话读给对方听），不再写死一个方向。
  async function speakOut(text, lang, opts) {
    if (diagAudioOn) { try { diagSidecar.push({ t: Date.now(), k: 'tts', lang: String(lang || ''), text: String(text || '').slice(0, 500) }); } catch (_) {} }
    if (!ttsReady() || !text) return null;
    const my = ++speakOutGen;
    const rid = (opts && opts.rid) || 0;
    let r = null;
    try {
      // 展示卡上的「朗读中」只在这一行正被放大时点亮；行内的那个由 historyView 按
      // speakingRid 画。原来无条件点亮，展示卡关着时是个不可见的空操作。
      if (showRid && showRid === rid) { speakingShow = true; canvas.view('show'); }
      const t0 = now();
      r = await LearnTTS.speak(text, lang || (cfg && cfg.otherLang));
      // 出声耗时：从要求朗读到引擎报「已开始出声」（browser 是 start 事件、device 是 tts-start）
      if (session && rid) { const row = session.rows.find((x) => x.rid === rid); if (row && row.lat) { row.lat.ttsStart = now() - t0; row.lat.ttsEngine = (r && r.engine) || ''; row.lat.ttsOk = !!(r && r.ok); } }
    } catch (_) { r = null; }
    if (my === speakOutGen) { speakingShow = false; canvas.view('show'); }
    // 设备内置朗读回落到系统语音（模型不含这个语言）：行上具名，不静默
    if (r && r.ok && r.fallback === 'lang' && session && rid) {
      const row = session.rows.find((x) => x.rid === rid);
      if (row && !row.ttsFallback) { row.ttsFallback = lang || (cfg && cfg.otherLang) || ''; canvas.view('history'); }
    }
    return r;
  }

  // ── 自动朗读：一个泵 + 一条队列 ──────────────────────────────────────────────
  //
  // 队列不是为了优雅：朗读引擎每次开口前都会先掐掉上一次，并发调用互相打断。
  async function speakPump() {
    if (speakPumping) return;
    speakPumping = true;
    try {
      for (let job; ;) {
        job = sq.next();
        if (!job) break;
        if (job.gen !== gen) continue;            // 旧会话的残留
        speakingRid = job.rid; canvas.view('history');
        const at = now();
        echo.speaking(job.text, at, job.lang);   // lang 给「朗读进行中」那道闸用（回声修）
        // P0-3：断句路记「正在朗读」——出声到真正播完（r.done）期间 idle 计时暂停；
        // 播完再等一个回声尾巴才恢复（见 segSpeakEnd）。
        segSpeakStart();
        sq.noteSpoken(job.text, at);
        lastSpoken = job.text;
        // 每句必须超时（#565 六轮真机教训）：speakOut 挂住（下载卡死 / 网络不通）不得阻塞
        // 后续句子。超时后跳过该句、标失败、继续下一句。30 s = 模型装载上限（1–2 s）+
        // 网络重试窗口（MTBackgroundDownloader 默认 3 次退避）的余量。
        let speakTimer = null;
        const r = await Promise.race([
          speakOut(job.text, job.lang, { rid: job.rid, auto: true }),
          new Promise((res) => { speakTimer = setTimeout(() => { speakTimer = null; res({ ok: false, reason: 'timeout' }); }, 30000); }),
        ]).finally(() => {
          if (speakTimer != null) { clearTimeout(speakTimer); speakTimer = null; }
        });
        if (r && r.done) { try { await r.done; } catch (_) {} }   // 真正播完在这里
        echo.spoke(now());                        // 播完：回声窗口从这里开始倒计时
        speakingRid = 0;
        onSpeakResult(r);
        segSpeakEnd();
      }
    } finally {
      speakPumping = false;
      try { if (bridged() && NativeAudio.micMute) NativeAudio.micMute(false); } catch (_) {}
      canvas.view('history');
    }
  }

  // 失败要出错，但要有节制：no_voice / http 这类会**每一句都复现**，不设门槛就是满屏
  // 错误行。三次之后只关这一场的自动朗读，行内的单句朗读照常可用。
  // **assets / timeout 例外（#565 六轮真机）**：模型没下好 / 下载卡死**不是瞬态错误** ——
  // 它不会自愈，用户等 3 次只是在等一个不会来的好转。第一次就说。
  function onSpeakResult(r) {
    if (!r) return;
    if (r.ok) { speakFails = 0; return; }
    if (r.reason === 'superseded' || r.reason === 'empty') return;   // tts.js 明说调用方不该报错
    if (r.reason === 'assets' || r.reason === 'timeout') {
      autoSpeakOff = true; sq.clear();
      const why = (typeof LearnTTS !== 'undefined' && LearnTTS.reason) ? LearnTTS.reason(r.reason, t) : r.reason;
      note(t('listen_autospeak_off', '自动朗读已停 · {why} — 行尾的朗读仍可单句用').replace('{why}', why), false);
      return;
    }
    speakFails++;
    if (speakFails < 3) return;
    autoSpeakOff = true; sq.clear();
    const why = (typeof LearnTTS !== 'undefined' && LearnTTS.reason) ? LearnTTS.reason(r.reason, t) : r.reason;
    note(t('listen_autospeak_off', '自动朗读已停 · {why} — 行尾的朗读仍可单句用').replace('{why}', why), false);
  }

  // 译文首次落地时自动入队。换语言后的重译与手动重试**不走这里**（裁定：不自动重读）。
  // §0.6.1 诊断录音（2026-10-06 用户拍板）：设置里显式开启才武装。sidecar 收「stt_final 文本/
  // speak 文本」—— 只随音频包上传（对齐回放用），零内容事件通道一个字节不变。
  let diagAudioOn = false;
  let diagSidecar = [];
  const diagAudioUrl = () => {
    // 尾斜杠是 Caddy 路由的硬前提：/diag-audio/* 不匹配裸 /diag-audio（2026-10-06 部署实测）
    try { return String(Registry.backend().url || '') + '/diag-audio/'; } catch (_) { return ''; }
  };
  function diagAudioArm(sessionId) {
    diagSidecar = [];
    diagAudioOn = false;
    // 先读出开关、再武装原生录音。**顺序不能反**：原录音同步立刻开始写盘，而开关是异步读的；
    // 老写法（先武装、回调里才置 diagAudioOn）会让会话开头几秒的定稿被录到、却漏进 sidecar ——
    // 音频没有对齐文本，判分时对不上（2026-10-06 自检）。开关关着就干脆不武装（默认关）。
    const arm = () => {
      try { if (typeof NativeSpeech !== 'undefined' && NativeSpeech.diagAudio) NativeSpeech.diagAudio(true, sessionId, diagAudioUrl()); } catch (_) {}
    };
    try {
      chrome.storage.local.get(['mtDiagAudio'], (v) => { diagAudioOn = !!(v && v.mtDiagAudio); if (diagAudioOn) arm(); });
    } catch (_) { /* 读不到开关就不武装：默认关是安全的一侧 */ }
  }
  function diagAudioDisarm() {
    try { if (typeof NativeSpeech !== 'undefined' && NativeSpeech.diagAudio) NativeSpeech.diagAudio(false, '', '', JSON.stringify(diagSidecar)); } catch (_) {}
    diagSidecar = []; diagAudioOn = false;
  }
  function isConvSelfSpeaking() {
    return mode === 'conv' && (speakingRid !== 0 || echo.playingLangs(Date.now()).size > 0);
  }
  let autoSkip = '';   // 最近一次自动朗读没入队的原因（只给 _debug 看；'tts' 那一类会另出一次可见提示）
  let ttsHinted = false;   // 「朗读引擎不可用」的提示每场只说一次（autoSpeak）
  function autoSpeak(row) {
    const stoppedByUser = phase === 'ended' || (phase === 'paused' && pauseReason === 'user');
    autoSkip = !cfg ? 'cfg' : stoppedByUser ? 'paused' : !cfg.autoSpeak ? 'off' : autoSpeakOff ? 'fuse' : !ttsReady() ? 'tts' : !row || !row.tr ? 'row' : '';
    if (autoSkip) {
      // #565 六轮「TTS 的问题不许静默」漏了这一类：引擎不可用（存了注册表解析不了的 id /
      // 没配）不会自愈、用户等到的是一整场没有声音。第一句就说，指到设置去；只说一次。
      // （2026-10-06 中国版中泰全哑真机：这里曾是零提示的哑跳。）
      if (autoSkip === 'tts' && !ttsHinted) {
        ttsHinted = true;
        note(t('listen_tts_unusable', '自动朗读不可用 —— 朗读引擎没配置好，到 设置 › 朗读 里选一个'), true);
      }
      return;
    }
    // 回声第二道闸：这段话我们刚读过 ⇒ 不再读第二遍。漏过第一层的回声，环在这里断掉。
    if (sq.spokenRecently(row.tr, now())) { autoSkip = 'recent'; return; }
    // 保险丝：任何会自己往前跑的东西都要有一个人能按下的停止。
    const at = now();
    autoAt = autoAt.filter((x) => at - x < 10000);
    autoAt.push(at);
    if (autoAt.length > 6) {
      autoSpeakOff = true; sq.clear(); autoAt = [];
      note(t('listen_autospeak_echo', '自动朗读暂停 · 检测到回声循环 — 调低音量或用耳机后可重开'), false);
      canvas.view('history');
      return;
    }
    sq.push({ rid: row.rid, text: row.tr, lang: targetLangFor(row), gen });
    canvas.view('history');
    speakPump();
  }

  // 手点行内的朗读：优先级最高，清队直接读，并把本场的自动朗读重新打开。
  function speakNow(row) {
    if (!ttsReady() || !row || !row.tr) return;
    sq.clear();
    if (typeof LearnTTS !== 'undefined') LearnTTS.stop();
    autoSpeakOff = false; speakFails = 0; autoAt = [];
    sq.push({ rid: row.rid, text: row.tr, lang: targetLangFor(row), gen });
    speakPump();
  }

  // ── 锁屏卡片（复用 §9.5 的 Now Playing 通道）────────────────────────────────
  function paintNowPlaying() {
    // 实时字幕没有锁屏卡（画布 v5：iPhone 用画中画字幕窗，锁屏卡不做）
    if (!bridged() || !session || session.mode === 'subtitle') return;
    const last = session.rows.length ? session.rows[session.rows.length - 1] : null;
    const listening = phase === 'listening';
    NativeAudio.playingState(listening);
    NativeAudio.nowPlaying({
      title: last ? last.text : t('listen_np_title', '对话 · 实时听译中'),
      subtitle: last ? (last.tr || t('listen_pending', '⏳ 译文准备中…')) : '',
      album: t('listen_np_album', '对话 · 实时听译中 · {t} · {n} 句')
        .replace('{t}', C.fmtClock(C.listenedMs(session, now()))).replace('{n}', String(session.rows.length)),
    });
  }
  function onNative(msg) {
    if (msg && msg.type === 'mic-perm') {
      const kind = String(msg.kind || 'mic');
      trackPerm(String(msg.state || ''), kind);
      // 系统录音（Mac 字幕）不是麦克风权限，不驱动听译页的权限门（BEL-273）。
      if (kind !== 'system') micPermObserve(String(msg.state || ''));
      return;
    }
    if (!msg || ($('app-listen') && $('app-listen').hidden) || !session) return;
    if (msg.type === 'subtitle-window') {
      pipWindow = String(msg.state || ''); pipReason = String(msg.reason || '');
      // ✕ 关掉小窗 = 暂停听（§9.8 协议补充决定（三）19 修订，2026-09-15 用户裁定）：关掉后屏幕上一个字都看不到，
      // 麦克风却还在听、云端转写还在计费。不带 reason 的 closed 才是用户关的；failed / not-active 不暂停。
      // 一并发 rect:null 收起预览：不然离开 App 时，刚被关掉的窗又自动浮出来。
      if (pipWindow === 'closed' && !pipReason && phase === 'listening') {
        pipRectOff(); NativeAudio.subtitleFloat(null); pause('user');
      }
      paintPipFloat();
      return;
    }
    if (msg.type === 'remote') {
      if (msg.command === 'pause') { if (phase === 'listening') pause('user'); }
      else if (msg.command === 'play') { if (phase === 'paused' || phase === 'halted') resumeByUser(); }
      else if (msg.command === 'toggle') toggle();
      // 字幕条的「结束」（§9.8 协议补充决定 4：叫 end，不叫 stop —— 媒体控制的 stop 映射成暂停）
      else if (msg.command === 'end') end();
      else if (msg.command === 'font-up') subFont(1);
      else if (msg.command === 'font-down') subFont(-1);
      // 'open-app'：原生已经把主窗口拉回来了（协议补充决定 9），页面无事可做
    } else if (msg.type === 'interrupt' && msg.phase === 'begin') {
      if (phase === 'listening') halt('locked', '');
    } else if (msg.type === 'interrupt' && msg.phase === 'end') {
      // 中断结束且系统说可以继续（来电挂断、别的 App 放开麦克风）⇒ 自动续听 ——
      // 与播客模式 §9.5 的「.shouldResume 才自动续播」同一条规则；没有它就等用户点。
      if (msg.resume && phase === 'halted' && pauseReason === 'locked') resume();
    }
  }

  // ── 界面（涂写点全部换成 canvas.view；数据在下方 *View() getter 里）─────────
  function note(msg, isErr, go) {
    noteMsg = msg || '';
    noteErr = !!isErr;
    noteGo = go || '';
    canvas.view('note');
  }
  function noteTap() { if (noteGo && openSettingsAt) { try { openSettingsAt(noteGo); } catch (_) {} } }
  function paintClock() {
    if (!session) return;
    // 早说一句（#424）：字幕档听了 DEAF_HINT_MS 还**一个非零样本都没收到** ⇒ 采集链路多半
    // 是死的（Mac 上通常是系统录音权限），不是环境安静。原来这句话只在原生报 silent 时出，
    // 而那条判据只在开始后 3 秒量一次；等不到它的人要一直等到 30 秒静音门，然后收到一句
    // 指错方向的「没有声音」。不中断会话、不改计费，只是把话说对，并给一条去系统设置的路。
    const ms = C.listenedMs(session, now());
    const listening = phase === 'listening';
    if (phase === 'downloading') subState('downloading', dlPct);
    if (listening && session.mode === 'subtitle' && !session.heardAny && !deafHinted
        && ms >= DEAF_HINT_MS) {
      deafHinted = true;
      note(silentHint(), false);
      subState('silent');
    } else if (listening && deafHinted && session.heardAny) {
      // 声音终于来了 ⇒ 把那句话撤掉（同原生 'sound' 那一支的做法：只撤**我们自己写的**
      // 那一句，别把用户看到的别的提示一并清了）。
      deafHinted = false;
      if (noteMsg === silentHint()) note('');
      if (!sysSilent || sysSound) subState('listening');
    }
    canvas.view('clock');
    if (listening && (Math.floor(ms / 1000) % 5 === 0)) paintNowPlaying();
  }
  // pillView：paintClock 的胶囊数据版（视图每秒随 clock bump 重画）。
  function prepPill() {
    if (prep.running) {
      const name = prep.name || '';
      return {
        text: t('listen_pill_pct', '{lang} {pct}%').replace('{lang}', name).replace('{pct}', String(prep.pct || 0)),
        live: false,
      };
    }
    if (prep.readyUntil > Date.now()) return { text: t('listen_pill_ready', '✓ 已就绪'), live: false };
    return null;
  }
  function pillView() {
    const early = prepPill();
    if (!session) return early;
    const ms = C.listenedMs(session, now());
    const listening = phase === 'listening';
    if (mode !== 'subtitle' && early && !listening) return early;
    const dlName = dlLang ? (endonymOf(dlLang) || dlLang) : (prep.name || '');
    return {
      text: phase === 'downloading' ? t('listen_pill_pct', '{lang} {pct}%').replace('{lang}', dlName).replace('{pct}', String(dlPct))
        : phase === 'preparing' ? t('listen_pill_preparing', '准备中')
        : listening ? (session.mode === 'subtitle'
          ? (subtitleChromeLayout().captionChrome === 'captionDesk'
            ? t('subtitle_desk_pill_live', '听译中 · {t}')
            : t('subtitle_pill_live', '● 字幕中 · {t}')).replace('{t}', C.fmtClock(ms))
          : t('listen_pill_listening', '听译中 · {t}')).replace('{t}', C.fmtClock(ms))
        : phase === 'ended' ? t('listen_pill_ended', '已结束 · {t}').replace('{t}', C.fmtClock(ms))
        // BEL-188 Q7：只有用户主动暂停 / 不可重试的停机才是「已暂停」。idle（刚下完待点开始、
        // 准备还没完成）和可重试的失败都还在「准备中」，不能再无条件落到「已暂停」——
        // 冷启动那 9 秒 idle 曾被显示成「已暂停 · 00:0x」。
        : (phase === 'paused' || (phase === 'halted' && !prep.stalled))
          ? t('listen_pill_paused', '已暂停 · {t}').replace('{t}', C.fmtClock(ms))
        : t('listen_pill_preparing', '准备中'),
      live: listening,
    };
  }
  // footView（页尾披露 + 用量行）随改稿 D 退役：披露搬去「设置 › 听译」、费用行撤下。
  // paint：paintPipNote → 表 1 全量 → paintClock/paintNowPlaying/renderNow。
  function paint() {
    canvas.view('state');
    canvas.view('clock');
    canvas.view('now');
    paintNowPlaying();
  }
  // paint 的数据版（视图渲染时逐项取）。
  
  function nowLabel() {
    const sub = mode === 'subtitle';
    // 上卡的归属**按半句实时判**：句子还没定稿就先给出归属，判错了用户当场看得见，
    // 而不是等整句出来才发现。判不出就说「正在说…」，不假装知道。
    // **不分「说 / 听」**（2026-10-08 用户拍）：「对 App 来说谁说话都是在听」——
    // 所以「现在」卡在 listening 时永远只写「正在听…」，不再有「我正在说 / 对方正在说」。
    // 不是 listening 的态（暂停 / 准备 / 结束）保留既有的那句「正在说…」（那时说「正在听」是假的）。
    // 按住说 / 锁定时，这一句的语言是人指定的 ⇒ 直接说清在听哪一门（C-09：「正在听中文…」）。
    if (!sub) {
      const chrome = pageChrome();
      if (!chrome.showsListening && !chrome.showsRecording) {
        if (chrome.card === 'not-ready') return t('listen_not_ready', '还不能开始，下好后再点');
        if (chrome.card === 'ready-tap') return t('listen_ready_tap', '下好了，点下面的键开始');
      }
      if (chrome.showsListening && ptt) return pttPhrase(t('listen_listening_lang', '正在听{lang}…'), langLabel(pttLangOf(ptt.side)));
      if (phase === 'paused' || phase === 'halted') return t('listen_clock_paused', '已暂停');
      if (phase === 'idle') return t('listen_idle_tap', '点下面的键开始');
    }
    return sub ? t('subtitle_now_label', '现在')
      : phase === 'listening' ? t('listen_listening', '正在听…')
        : t('listen_now_any', '正在说…');
  }
  function ephemeralView() {
    const live = !!session && phase !== 'ended';
    const pillShown = !!(session && session.ephemeral);
    // 没勾又在会话中 ⇒ 一个纯灰的勾选框；家规是「灰 = 45% 透明 + 文案不变，且屏上一定有原因」
    // （2026-09-08 用户实测发现没原因）。勾上了的那种情况由胶囊说话。
    const whyShown = live && !(session && session.ephemeral);
    return {
      live,
      pillShown,
      whyShown,
      whyText: t('listen_ephemeral_locked', '这一场已经开始，要不留记录请先结束再重开'),
    };
  }
  function toggleView() {
    const ended = phase === 'ended';
    // 方案 B waiting：系统框还在飞时，**同一颗**「开始」置灰、文案换短句。
    // 注意不要贴现网长句 subtitle_bar_waiting（那是字幕条 / Mac 系统声音等待用的）。
    const permWaiting = micPermRequired() && micPerm.state === 'prompted';
    // 第一次点开始（not_determined）到原生回 prompted 之间：这颗按钮仍叫「开始」，
    // 配合上方 first-hint（框还没出、或刚出），不要闪成「准备中…」。
    const permFirstHint = micPermRequired() && micPerm.state === 'not_determined' && micPermFirstHint;
    // 拒绝态：这颗按钮仍是「开始」（不是「重试」），由 micPermCanStart 挡住开麦。
    // 从设置回来已授权但会话还停在 denied 的 halted 上时，也仍叫「开始」——点它才 resume。
    const permDenied = micPermRequired()
      && (micPerm.state === 'denied' || micPerm.state === 'restricted') && phase !== 'listening';
    const permResumeFromDenied = micPermRequired() && micPerm.state === 'granted'
      && phase === 'halted' && pauseReason === 'denied';
    const startText = mode === 'subtitle' ? t('subtitle_start', '开始') : t('listen_toggle_start', '开始听');
    return {
      text: permWaiting ? t('listen_perm_waiting', '等待系统授权…')
        : (permDenied || permResumeFromDenied || permFirstHint) ? startText
        : phase === 'listening'
          ? (mode === 'subtitle' ? t('subtitle_ctl_pause', '暂停') : t('listen_toggle_pause', '● 正在听 · 暂停'))
        : (phase === 'preparing' || phase === 'downloading') ? t('listen_toggle_preparing', '准备中…')
        : (phase === 'halted' && pauseReason === 'socket-retry') ? t('listen_toggle_reconnecting', '重连中…')
        : mode === 'subtitle' ? (session && phase !== 'ended' ? t('subtitle_ctl_resume', '继续') : t('subtitle_start', '开始'))
        : t('listen_toggle_start', '开始听'),
      disabled: permWaiting || phase === 'preparing' || phase === 'downloading' || (phase === 'halted' && pauseReason === 'socket-retry'),
      ended,                                       // 结束后主按钮与上卡都不出现（要说话就「再来一段」）
      endHidden: !session || ended,                // 「结束」按钮：没有会话或已结束时藏（原 :1216）
    };
  }
  function langLabel(code) {
    const c = String(code || '');
    const base = c.split('-')[0].toLowerCase();
    const e = Registry.langs().find((l) => l.code === base || l.code === c);
    return e ? (e.labelKey ? t(e.labelKey, e.label) : e.label) : c;
  }
  // 语言下拉的选项（wire 里 fillLangSel 的数据版）：**始终列全注册表**。
  // 2026-10-04 用户裁定「所有选语言的地方都要有泰语（ไทย）……不能只在部分入口有」——
  // 引擎当下不支持的语言**不从列表里拿掉**，而是标记出来（`disabled` + 后缀），
  // 并在这一行旁边给「换引擎」的出路（见 ListenView）。
  function langOptions(keep) {
    let allowed = null;
    try { const l = deviceBridge() ? NativeSpeech.supportedLocales() : []; if (l.length) allowed = new Set(l.map((x) => String(x).split(/[-_]/)[0].toLowerCase())); } catch (_) { allowed = null; }
    const out = [];
    for (const l of Registry.langs()) {
      const code = String(l.code).toLowerCase();
      const name = l.labelKey ? t(l.labelKey, l.label) : l.label;
      // 正选中那门照旧留着（与设置页同一条规则：不能把用户当前的选择从列表里抹掉）。
      // **泰语不受这条规则影响**（回归 R-07，P0）：用户 2026-10-04 裁定「所有选语言的地方都要有
      // 泰语（ไทย）」，2026-10-08 再确认「泰语不能是灰的」—— 它永远可选。实测支撑：
      // `DictationTranscriber` 的语言集比最窄那台宽（54 ⊃ 45，含 th-TH），泰语真的能用。
      const bad = !!(allowed && !allowed.has(code) && l.code !== keep && l.code !== 'th');
      out.push({
        code: l.code,
        label: bad ? name + ' · ' + t('listen_lang_engine_unsupported', '当前引擎不支持') : name,
        disabled: bad,
        note: bad ? t('listen_lang_engine_unsupported', '当前引擎不支持') : '',
      });
    }
    return out;
  }

  /// 行上的「换引擎」由 shell 注入（它才拥有 openSettings）—— 与 §10 里「模型画控件、shell 管跳转」
  /// 同一条分工。听译页原来的出路只是一句「去设置里选」，用户 2026-10-04 裁定要**就地**给入口。
  let openEnginePicker = null, openSettingsAt = null;
  function setOpenEnginePicker(fn) { openEnginePicker = fn; }
  function changeEngine() { try { if (openEnginePicker) openEnginePicker(); } catch (_) {} }
  /// 这一页此刻有没有被引擎挡住的语言（有才显示「换引擎」）。
  function anyLangUnsupported() { return langOptions(null).some((o) => o.disabled); }
  // 语言对状态从盘上回填（wire 里 paintLangs 的存储读；wire 时调一次，storage.onChanged 的
  // listenMyLang/listenOtherLang 分支也会顺路经 refreshEntry 重探 —— 下拉的值以这里为准）。
  function keepLangSel() {
    try {
      chrome.storage.local.get(['listenOtherLang', 'listenMyLang', 'listenAutoSpeak', 'uiLang'], (s) => {
        s = s || {};
        const B = C.baseCode;
        otherSelVal = B(s.listenOtherLang) || 'en';
        mySelVal = B(s.listenMyLang) || B(s.uiLang !== 'auto' ? s.uiLang : '')
          || B((typeof navigator !== 'undefined' && navigator.language) || '') || 'zh';
        autoSpeakVal = s.listenAutoSpeak !== false;
        canvas.view('mode');
      });
    } catch (_) {}
  }
  // 行内「↔ 改语言」（原 wire 里两个 select 的 change handler）：对调规则在 ListenCore.langPatch。
  /** 注册表支持的语言短码（12 门）。LID 的闭集里有我们根本没有的（`nn`/`cy`/…），一律不认。 */
  function supportedCodes() { try { return (Registry.langs() || []).map((l) => l.code); } catch (_) { return []; } }
  function langOk(code) {
    if (!C.langSupported(code, supportedCodes())) return false;   // 注册表那 12 门之外一律不认
    // **设备支持**这一道（2026-10-07 批 28）：注册表里有、但这台设备的识别器没有的语言
    // （实测 Mac 上 fr/de 不在本机清单里）—— 自动跟随选到它 ⇒ 探针 `locale` 失败 ⇒ 整场 halt。
    // 设备报过清单就以它为准；没报过（老壳/还没探）只按注册表。
    let dev = [];
    try { dev = deviceBridge() ? NativeSpeech.supportedLocales() : []; } catch (_) { dev = []; }
    if (!dev.length) return true;
    return C.langSupported(code, dev);
  }

  /** 字幕「视频的语言」：'auto' 或一门具体语言。存量里与「译成」相同的值是 #590 之前挂反的键
   *  留下的（那时 subtitleVideoLang 存的是译成），一律当「自动」。 */
  let subGuess = '';
  function videoLangOf(v, target, picked) {
    const b = C.baseCode(v);
    if (!b || b === 'auto' || b === C.baseCode(target) || !langOk(b)) return 'auto';
    // BEL-218：无「点过」标记的存量 en 是旧 schema 默认（ACCEPT-1），读时当 auto；
    // 只是读时 coercion，不写盘。点过的 en / 存量 zh 等具体值保留（ACCEPT-2）。
    if (!picked && b === 'en') return 'auto';
    return b;
  }
  /** 视图要的选项清单（与 langOptions 同一份；这里只是包一层，视图不必再读全局）。 */
  function langOptionsFor(cur) { try { return langOptions(cur); } catch (_) { return []; } }

  /** 字幕的两格：左 = 视频的语言（subtitleVideoLang，可「自动」，动识别器 ⇒ 在听就重连），
   *  右 = 译成（listenMyLang，只改译文方向，不重连）。两格撞同一门 ⇒ 对调（「自动」不参与对调）。 */
  function subLangChange(which, value) {
    if (!cfg) return;
    const v = C.baseCode(value);
    const prevVideo = C.baseCode(cfg.myLang) || 'auto', prevTarget = C.baseCode(cfg.otherLang);
    let video = prevVideo, target = prevTarget, swapped = false;
    if (which === 'my') {
      video = v || 'auto';
      if (video !== 'auto' && video === target) { target = prevVideo !== 'auto' ? prevVideo : target; swapped = target !== prevTarget; if (!swapped) video = 'auto'; }
    } else {
      target = v || prevTarget;
      if (target === video) { video = prevTarget || 'auto'; swapped = true; }
    }
    const p = {};
    if (video !== prevVideo) p.subtitleVideoLang = video;
    // BEL-218：写 subtitleVideoLang 的**用户动作**（左格点选/对调）同时置「点过」标记；
    // revertLangIfNeeded 的回退不写标记，旧默认 en 的窄迁移只在读取侧做。
    if (p.subtitleVideoLang !== undefined) p.subtitleVideoLangPicked = true;
    if (target !== prevTarget) p.listenMyLang = target;
    if (!Object.keys(p).length) { canvas.view('mode'); return; }
    chrome.storage.local.set(p);
    cfg.myLang = video; cfg.otherLang = target; cfg.targetLang = target; cfg.lang = target;
    if (swapped) note(t('listen_lang_swapped', '两边不能是同一种语言 — 已对调'), false);
    if (video !== prevVideo && session && sock && (phase === 'listening' || phase === 'preparing')) {
      langRevert = { video: prevVideo };
      closeSocket();
      if (phase === 'listening') phase = 'preparing';
      ensurePacksForPair({}).then((ok) => {
        if (!ok) return;
        openSocket();
        if (phase === 'preparing') phase = 'listening';
        canvas.view('state');
      });
    }
    canvas.view('mode');
    if (session) canvas.view('state');
  }
  function langChange(which, value, opts) {
    if (mode === 'subtitle') return subLangChange(which, value);
    const lo = opts || {};
    const prev = which === 'my'
      ? { myLang: (cfg && cfg.myLang) || '', otherLang: otherSelVal }
      : { myLang: mySelVal, otherLang: (cfg && cfg.otherLang) || '' };
    const p = C.langPatch(which, value, prev);
    const swapped = p.swapped; delete p.swapped;
    const otherVal = p.listenOtherLang;
    chrome.storage.local.set(p);
    if (p.listenMyLang !== undefined) mySelVal = C.baseCode(p.listenMyLang);
    if (otherVal !== undefined) otherSelVal = C.baseCode(otherVal);
    if (cfg) {
      cfg.myLang = mySelVal; cfg.targetLang = mySelVal;
      cfg.otherLang = otherSelVal; cfg.lang = otherSelVal;
    }
    // 语言不下发给转写端（langs 恒为空数组，厂商自动检测），所以改语言**不重连**，
    // 只影响翻译方向与归属判断。已定稿的行不动 —— 要改用行尾的 ↔。
    if (swapped) note(t('listen_lang_swapped', '两边不能是同一种语言 — 已对调'), false);
    // **「译成」只改译文方向，一个识别器都不动** ⇒ 不重连、不补包（2026-10-07 真机批 28：
    // 改「译成」以前会走下面那条重连 ⇒ 顶部「正在下载离线模型 · 15%」、按钮卡在「准备中…」，
    // 甚至误报「本机识别器不支持这门语言」）。识别器由 LID 管，和「译成」无关。
    if (which === 'my') { canvas.view('mode');
      if (session) canvas.view('state');
      // 「译成」不重连识别器。没在听的时候，这一侧的识别包仍要补上，否则说话键停在上一门的进度上。
      if (!(session && sock && (phase === 'listening' || phase === 'preparing')) && mode !== 'subtitle') warmPacks();
      return;
    }
    // 本机路（§9.6.1）：一路识别器一个 locale，改语言**要重连**（只动识别器，麦克风不停）。
    // **先按新对补包再重连**（2026-10-06，92 号包真机）：zh/en 场里切泰语不触发泰语包下载、
    // 必须退出重进 —— 现在与进场同一段（ensurePacksForPair，复用 downloading/「准备中」态），
    // 缺什么下什么（只下新对），下好自动用新语言继续。
    if (session && sock && (phase === 'listening' || phase === 'preparing')) {
      const prevOther = C.baseCode((prev || {}).otherLang || cfg.otherLang);
      langRevert = { other: prevOther };
      closeSocket();
      const wasListening = phase === 'listening';
      if (wasListening) { phase = 'preparing'; }   // 与 beginPipeline 同一入口语义
      const beforeGen = prep.dlGen || 0;
      ensurePacksForPair({ skipTts: !!lo.skipTts }).then((ok) => {
        if (!ok) return;             // halt 已接管（具名态，与进场失败一致）
        openSocket();
        if (wasListening && phase === 'preparing') {
          // 下完不自动开麦（改稿 G）。包本来就在，才接着听。
          if ((prep.dlGen || 0) !== beforeGen) {
            pttAbort();
            phase = 'idle';
            prep.readyUntil = Date.now() + 4000;
          } else phase = 'listening';
          canvas.view('state');
        }
      });
    } else if (mode !== 'subtitle') {
      // 没在听：切到还没装的语言也要走和开会话同一条 ensureAssets（完整 locale），不许干等。
      warmPacks();
    }
    canvas.view('mode');   // 受控 select：mySelVal/otherSelVal 变了必须 bump，否则 React 把 DOM 值拉回去
    if (session) canvas.view('state');
  }
  function setAutoSpeak(on) {
    autoSpeakVal = on;
    chrome.storage.local.set({ listenAutoSpeak: on });
    if (cfg) cfg.autoSpeak = on;
    canvas.view('mode');   // 受控 checkbox：不 bump 会被 React 拉回旧值
  }
  function setSubsCapture(on) {
    subsCaptureVal = on;
    chrome.storage.local.set({ subtitleCapture: on });
    if (cfg && mode === 'subtitle') cfg.captureOn = on;
    canvas.view('mode');
  }
  function setEphemeral(on) { ephemeralChecked = !!on; canvas.view('state'); }

  // 免费额度条：只在翻译槽正在用额度、且缓存里有 spentUsd/limitUsd 时出现。
  // 用完那张失败面自己带同一行数字，这里就不再重复。
  function meterView() {
    const hostedOnly = Registry.hostedOnly();
    const text = grantOn ? meterText(grantBalance, { t, hostedOnly }) : '';
    if (!text || (trHalt.blocksPump() && trHalt.code === 'credit_exhausted')) {
      return { shown: false, label: '', text: '' };
    }
    return { shown: true, label: meterLabel(grantBalance, { t, hostedOnly }), text };
  }
  function failView() {
    if (!trHalt.blocksPump()) {
      return { shown: false, title: '', next: '', footnote: '', meter: '', meterLabel: '', primary: null, secondary: null, primaryDisabled: false };
    }
    const surface = failSurface(trHalt.code, n26Opts());
    const busy = !!(session && session.rows.some((r) => r.trBusy));
    return {
      shown: true,
      title: surface.title,
      next: surface.next,
      footnote: surface.footnote,
      meter: surface.meter,
      meterLabel: surface.meter ? surface.meterLabel : '',
      primary: surface.primary,
      secondary: surface.secondary,
      primaryDisabled: !!(surface.primary && surface.primary.action === 'retry' && busy),
    };
  }
  function failAct(which) {
    if (!trHalt.blocksPump()) return;
    const surface = failSurface(trHalt.code, n26Opts());
    const btn = which === 'secondary' ? surface.secondary : surface.primary;
    if (!btn) return;
    if (btn.action === 'retry') {
      trHalt.retry();
      creditHaltMeta = null;
      const rows = session ? session.rows.filter((r) => r.trErr && !r.tr) : [];
      canvas.view('history');
      for (const row of rows) retranslate(row, true);
      return;
    }
    if (btn.action === 'open' && btn.landing && openSettingsFn) {
      try { openSettingsFn(btn.landing); } catch (_) {}
    }
  }

  // historyView：renderHistory 的数据版（视图映射 JSX；行动作经 model 动作回流）。
  // 展示序默认新→旧（P0-B / BEL-33）；session.rows 存储序仍旧→新。
  function historyView() {
    const rows = session ? session.rows : [];
    const sub = mode === 'subtitle';   // 单向：不画归属标、↔、朗读、给对方看（§9.8）
    const starable = !(session && session.ephemeral);
    // P0-B（1.21.1）：「最近句子」/「整句定稿」默认新→旧（最新在上）。
    // session.rows 仍旧→新（addFinal push；context/transcript/latency 不动）；仅展示层翻转，一处、禁双排序分叉。
    const pumpHalted = trHalt.blocksPump();
    const haltNote = pumpHalted ? haltRowNote() : '';
    const out = rows.map((r) => ({
      row: r,
      who: r.who,
      // 按住说的行出生即 pinned ⇒ 不画 ↔（语言是人指定的，没有「判错」这回事）。
      pinned: !!r.pinned,
      // 行的左侧标签 = **那门语言的名字**（2026-10-08 用户拍：两门对称之后「我 / 对方」没意义，
      // 对 App 来说谁说话都是在听）。`who` 是从行归属推的 A/B，映射回两门里对应的那门；
      // 判错就点 ↔ —— 语义就是「这句换到另一门去」。
      // 字幕模式也画（2026-10-08 用户拍，E8）：字幕是单向译成，行仍是某**一门**语言，
      // 标签就用那门语言的本名 —— 与听译同一套规则；「我 / 对方」只在该语言名拿不到时才兜底。
      langLabel: r.who === 'me' ? langLabel(cfg && cfg.myLang) : langLabel(cfg && cfg.otherLang),
      guessed: !!(r.guessed && !r.pinned),
      whoTitle: t('listen_who_guessed', '判错了？点 ↔ 换成另一种语言'),
      text: r.text,
      hasRaw: r.raw != null && r.raw !== r.text,
      showRaw: !!r.showRaw,
      raw: r.raw,
      trErr: !!r.trErr,
      halted: !!(r.trErr && pumpHalted),
      tr: r.tr,
      trTemp: !!r.trTemp,
      sameLang: !!r.sameLang,
      trBusy: !!r.trBusy,
      canSpeak: !!(r.tr && !sub && ttsReady()),
      speaking: speakingRid === r.rid,
      ttsFallback: r.ttsFallback || '',
      starred: !!r.starred,
      starable,
      // BEL-474（B+）：仅会话内存态说话人编号（#1 / #2）与自声折叠灰行；Collector 绝不触碰。
      speakerId: r.speakerId || '',
      speakerTag: (r.speakerId && r.speakerId.indexOf('spk_') === 0) ? ('#' + r.speakerId.slice(4)) : '',
      selfSuppressed: !!r.selfSuppressed,
    }));
    // 唯一翻转点（架构短核钉2）：新鲜 map 数组上 reverse；不碰 session.rows。
    out.reverse();   // 展示：新→旧；rows[0] = 最新定稿
    const qn = sq.size();
    return {
      rows: out,
      sub,
      // 空态（§9.6.1.9，2026-10-08）：**还在听**时先给一行「正在听…」，下面才是原来那句说明 ——
      // 第一行要等 3–12s（识别器第一次出字的延迟），这段空白得看得出在干活。
      listeningText: (phase === 'listening' && !sub) ? t('listen_listening', '正在听…') : '',
      emptyText: sub ? t('subtitle_history_empty', '每句定稿后会出现在这里。') : t('listen_history_empty', '点下面的语言键开始说话，每句定稿后会出现在这里。'),
      title: (sub ? t('subtitle_recent', '最近句子') : t('listen_history', '整句定稿')) + (rows.length ? ' · ' + rows.length : ''),
      queueShown: !!qn,
      queueText: t('listen_read_queue_n', '朗读中 · 还有 {n} 句待读').replace('{n}', String(qn)),
      copyShown: !!rows.length,
      // 复制闪字期间视图自己持有 copied 态，这里不给文本（原 dataset.flash 的语义）
      swapToThem: t('listen_swap_to_them', '改成对方说的'),
      swapToMe: t('listen_swap_to_me', '改成我说的'),
      rawLabel: t('listen_raw_label', '识别原文'),
      trFailed: haltNote || t('listen_tr_failed', '译文失败 · 重试'),
      pending: t('listen_pending', '⏳ 译文准备中…'),
      whoMe: t('listen_who_me', '我'),
      whoThem: t('listen_who_them', '对方'),
      reading: t('listen_reading', '朗读中'),
      readAloud: t('listen_read_aloud', '朗读'),
      showOther: t('listen_show_other', '给对方看'),
      ttsFallbackText: (lang) => t('tts_device_lang_fallback', '用系统语音朗读（离线模型不含{lang}）').replace('{lang}', langLabel(lang)),
      starLabel: t('listen_star', '加星'),
      suppressedBadge: t('speaker_suppressed_badge', '已过滤自声'),
      restoreLabel: t('speaker_restore_translate', '翻译这句'),
    };
  }
  function copyText() { return t('listen_copy_all', '复制全文'); }
  async function copyAll() {
    const text = C.transcriptText(session, t('listen_me_prefix', '我：'));
    let ok = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch (_) {
      // 无剪贴板 API 的宿主：退到选区复制
      try { const ta = document.createElement('textarea'); ta.value = text; ta.style.cssText = 'position:fixed;left:-9999px'; document.body.appendChild(ta); ta.select(); ok = document.execCommand('copy'); ta.remove(); } catch (_2) { ok = false; }
    }
    return ok;
  }
  // 小结卡已退役（改稿 D，2026-10-09）：没有「结束」按钮了，也就不需要收尾卡 —— 每句定稿即
  // 进学习素材，用户不需要再点一次保存。这里保留一个恒 false 的壳，免得视图那边的 `sv` 取不到。
  function summaryView() { return { shown: false }; }
  function floatBtn() { if (bridged()) NativeAudio.subtitleFloat(); }
  function speakShownRow() {
    const row = session && session.rows.find((r) => r.rid === showRid);
    if (row) speakOut(foreignOf(row));
  }

  // ── 接线 ──────────────────────────────────────────────────────────────────
  // 原 wire() 的事件挂载与静态文案全部落到 listen-view.jsx（JSX + onClick）；
  // 这里只留 IO 订阅与初始探询。回调经 model 动作（导出的 open 等），与原 addEventListener
  // 挂的是同一批函数。
  function wire(opts) {
    // P1-2：登录态是显式的宿主输入，不是 DOM 可见性。shell 的 currentSession 是
    // 启动恢复 / 登录 / 退出三处唯一的汇合点，所以进程重开后它已经就位。
    if (opts && typeof opts.session === 'function') sessionGetter = opts.session;
    else if (opts && typeof opts.getSession === 'function') sessionGetter = opts.getSession;
    // P1-1：订阅同一个 provider。storage 里的 grantBalance 被别的宿主写时，
    // watch() 把内存快照也换掉；refresh() 成功时由 subscribe() 回调。
    try { Quota.watch(); } catch (_) {}
    try {
      Quota.subscribe((bal) => {
        grantBalance = bal || null;
        if (!maybeClearCreditHalt(grantBalance)) {
          try { canvas.view('meter'); } catch (_) {}
        }
      });
    } catch (_) {}
    // 「换引擎」就地入口（2026-10-04）：shell 拥有 openSettings，所以由它注入 —— 与
    // `AppDocs.wire({ openSettings })` 同一条分工（模型画控件、shell 管跳转）。
    if (opts && typeof opts.openSettings === 'function') {
      openSettingsFn = opts.openSettings;
      setOpenEnginePicker(() => opts.openSettings('stt-engine'));
      openSettingsAt = (id) => opts.openSettings(id);
    }
    firstEntryP = refreshEntry();
    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area && area !== 'local') return;
        // 语言变了要重探（本机识别器按 locale 判支持）；转写引擎那四键与这一页无关了（2026-09-17）
        if (['listenMyLang', 'listenOtherLang', 'subtitleVideoLang', 'uiLang'].some((k) => k in (changes || {}))) refreshEntry();
        if (['grantBalance', 'grantTail', 'apiKey', 'provider'].some((k) => k in (changes || {}))) {
          try {
            chrome.storage.local.get(READ_KEYS.concat(['grantBalance', 'grantTail']), (st) => {
              applyGrant(st);
              if (!maybeClearCreditHalt(grantBalance)) canvas.view('meter');
            });
          } catch (_) {}
        }
      });
    } catch (_) {}
    keepLangSel();
    if (bridged()) NativeAudio.onEvent(onNative);
    if (bridged() && NativeAudio.micPermRead) NativeAudio.micPermRead();
    // tick（尖刺 S3）：主窗口隐藏时页面计时器被钳到 1 Hz，时钟改吃原生每 250 ms 一条的 tick
    if (bridged() && NativeAudio.onTick) NativeAudio.onTick(() => { if (document.hidden && session && phase !== 'ended') paintClock(); });
    try {
      packRetry.subscribe(() => {
        if (prep.stalled && prep.retryGate && prep.retryGate.ok === false) {
          prep.retryGate = null;
          try { canvas.view('state'); } catch (_) {}
        }
      });
    } catch (_) {}
    try {
      if (typeof NativeSpeech !== 'undefined' && NativeSpeech && typeof NativeSpeech.onNetwork === 'function') {
        NativeSpeech.onNetwork((kind) => { packRetry.resetForNetworkChange(kind); });
      }
      if (typeof NativeSpeech !== 'undefined' && NativeSpeech && typeof NativeSpeech.onSpeakerState === 'function') {
        NativeSpeech.onSpeakerState((st) => { applySpeakerStateSnap(st); });
      }
    } catch (_) {}
    try {
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('online', () => { packRetry.resetForNetworkChange(); });
      }
    } catch (_) {}
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      refreshGrantBalance(true);   // 回前台：余额可能已经在会话里走了一段
      if (bridged() && NativeAudio.micPermRead) NativeAudio.micPermRead();
      if (session) paint();
      // 回前台且没在会话里：入口按系统真实资产状态重算（第 4 轮问题 1/2，不靠一次性缓存）。
      else refreshEntry();
    });
  }

  return {
    canvas,
    wire, open, leave, start, pause, resume, end, refreshEntry, readyEntry,
    // BEL-230 Q1：shell 的 show() 在退出/换号时调；递增账号 epoch、清 cfg、停 TTS。
    accountChanged,
    // BEL-323：B 的 claim 落盘后由 shell 调；按新账号重读 cfg、复位额度缓存并重开识别路。
    refreshAccountConfig,
    suspendForSettings,
    resumeFromSettings,
    abortOnSignOut,
    // 视图动作（原 addEventListener 的 handler 们）
    toggle, flipRow, toggleShowRaw, openShow, closeShow, speakNow, speakShownRow, floatBtn,
    copyAll, langChange, noteTap, setAutoSpeak, setSubsCapture, setEphemeral,
    setSelfSuppress, restoreSuppressedRow, reloadSpeaker, speakerView,
    retryPacks, resetPackRetryAndRetry,
    // BEL-451：零 5 名额限制，quotaView 恒返回空对象（保留导出避免外部只读探针报错）。
    quotaView,
    // 收音（点一下开 / 停；改稿 D）；listen-view 的点击事件 → 状态机
    pttToggle, pttView,
    // BEL-273 方案 B：行内 hint / waiting / denied（不再有独立权限卡或「继续」）
    permView, permAct, permInlineView, permOpenSettings,
    retranslate, toggleStar,   // 历史行内的「重试译文」与加星（原 renderHistory 逐行挂的 handler）
    meterView, failView, failAct,
    // 渲染数据（listen-view.jsx 渲染期调用）
    modeView, pillView, nowLabel, ephemeralView, toggleView,
    nowView: () => {
      const chrome = mode === 'subtitle' ? null : pageChrome();
      // BEL-187：与 BEL-184 同一 readiness 判据（cfg 由 readCfg() 异步写入、prep 等探针）。
      // 首帧/未就绪不画「下载中 0% · 已就绪」；只有真实下载进度才报百分比。
      const prepLoading = !cfg || !prep.probed;
      const prepProgress = !prepLoading && (prep.running || prep.pct > 0);
      const readyNames = [];
      if (prep.assets.lid && prep.assets.vad) readyNames.push(t('firstrun_packs_base', '基础组件'));
      for (const code of Object.keys(prep.assets.asr || {})) {
        if (prep.assets.asr[code]) readyNames.push(endonymOf(code));
      }
      const stalled = !!(chrome && chrome.card === 'not-ready' && prep.stalled);
      // BEL-326：系统识别包等待中用票面主文案；120s 到点无回执换成票面第二句。
      const waitingSystem = !!(prep.waitingAsr && !stalled);
      const prepText = prepLoading
        ? t('listen_prep_loading', '正在读取设置与语言包…')
        : stalled
        ? (prep.failedReason === 'timeout'
          ? t('firstrun_packs_system_timeout', '系统语言包这 2 分钟里没有返回，可以再试一次。这不一定是网络断开。')
          : prep.failedReason === 'disk'
            ? t('firstrun_packs_disk_full', '设备空间不足，清理空间后再试。')
            : prep.failedReason === PACK_REASON_UNSUPPORTED
              ? t('firstrun_packs_unsupported', '这台设备不支持这个语言包。')
              : (prep.failedReason === 'hash' || prep.failedReason === 'other')
                ? t('firstrun_packs_verify_failed', '这个语言包的文件校验没通过（加载或校验失败），先不自动重试。稍后可到「设置 › 语言包」再试。')
                : t('firstrun_packs_stt_slow', '系统语音包下载没动静 — 检查网络，再点一次。'))
        : waitingSystem
        ? t('firstrun_packs_system_wait', '正在等待系统语言包，最多约 2 分钟')
        : !prepProgress
          ? t('listen_prep_checking', '准备中 · 正在检查语言包')
          : (readyNames.length
            ? fillPrepDetail(t('listen_prep_detail', '{what}下载中 · {pct}% · {ready}已就绪'), prep.name || '', prep.pct || 0, readyNames.join('、'))
            : fillPrepDetail(t('listen_prep_downloading', '{what}下载中 · {pct}%'), prep.name || '', prep.pct || 0, ''));
      // BEL-326 / BEL-434：失败后重试按钮按 pack_id 画冷却倒计时 / 上限；撞上限时另给切网解封入口。
      let prepRetry = '';
      let prepRetryDisabled = false;
      let prepRetryReset = '';
      let prepRetryResetDisabled = false;
      if (stalled) {
        const retryGate = prep.failedPackId
          ? packRetry.canAttempt(prep.failedPackId, 'user', Date.now())
          : (prep.retryGate || { ok: true });
        if (retryGate && retryGate.ok === false) {
          prepRetryDisabled = true;
          if (retryGate.code === 'cooldown') {
            prepRetry = t('firstrun_packs_retry_cooldown', '{n} 秒后可重试')
              .replace('{n}', String(Math.max(1, Math.ceil((Number(retryGate.retryAfterMs) || 0) / 1000))));
            if (!prepRetryTimer) {
              prepRetryTimer = setTimeout(() => {
                prepRetryTimer = 0;
                try { canvas.view('state'); } catch (_) { /* 倒计时重画失败不挡重试 */ }
              }, 1000);
            }
          } else {
            prepRetry = t('firstrun_packs_retry_later_settings', '稍后在设置里再试');
            if (isPackRetryCapCode(retryGate.code)) {
              prepRetryReset = t('firstrun_packs_retry_reset_network', '我已切换网络，重新尝试');
              prepRetryResetDisabled = !!prep.running;
            }
          }
        } else {
          prepRetry = t('tts_pack_retry', '重试');
        }
      }
      const readySub = (chrome && chrome.card === 'ready-tap')
        ? t('listen_ready_tap_sub', '不会自动开始 · 点「说{mine}」或「{other}」开始收音')
          .replace('{mine}', endonymOf(cfg && cfg.myLang))
          .replace('{other}', endonymOf(cfg && cfg.otherLang))
        : '';
      return {
        partial: partial || '',
        partialTr: partial && partialTr ? partialTr + '…' : '',
        flash: !!(chrome && prep.flashUntil > Date.now()),
        prepShown: !!(chrome && chrome.card === 'not-ready'),
        prepText,
        prepBar: !!(chrome && chrome.card === 'not-ready' && !stalled && prepProgress),
        prepPct: prepLoading ? 0 : (prep.pct || 0),
        prepRetry,
        prepRetryDisabled,
        prepRetryReset,
        prepRetryResetDisabled,
        readySub,
      };
    },
    // 受控表单现值（两个下拉 + 三个勾选框）：keepLangSel 回填与 setXxx 之后都要经 canvas bump
    formView: () => ({ my: mySelVal, other: otherSelVal, autoSpeak: autoSpeakVal, subsCapture: subsCaptureVal, ephemeral: ephemeralChecked }),
    noteView: () => ({ text: noteMsg, err: noteErr, go: !!noteGo }),
    historyView, summaryView, showView, pipNoteText, pipFloatShown,
    entryView: (sfx) => ({ listen: entryState[sfx], subs: subsEntryState[sfx] }),
    langOptions, langLabel, copyText, isMacHost, isIOSHost,
    setOpenEnginePicker, changeEngine, anyLangUnsupported,
    // 视图直写 pip 预览矩形的通道（几何感知在画布，去重与发桥在模型）
    pipRectUpdate,
    _debug: () => ({ mode, subsReason, pipWindow, pipReason, phase, pauseReason, showRid, rows: session ? session.rows.slice() : [], partial, partialTr, id: session && session.id,
      acctEpoch, cfgReady: !!cfg,   // BEL-230 Q1：账号代际 / 旧 cfg 是否已作废
      cfgE1Arm: cfg ? cfg.zhAsrE1Arm : undefined,   // BEL-19：本场钉住的 E1 臂（测试/真机只读）
      lid: lidPair(), lidRaw: lidLang,   // §9.6.1.3：归属用的是**已稳住**的判词；lidRaw 是当前原始判词
      pcmFrames, pcmSent, sock: !!sock, bridged: bridged(), ctx: audioCtx ? audioCtx.state : null, track: stream && stream.getAudioTracks()[0] ? stream.getAudioTracks()[0].readyState : null,
      echoDropped: echo.dropped(), speakQueue: sq.size(), speakingRid, autoSpeakOff, lastSpoken, autoSkip, speakPumping,
      ptt: ptt ? { on: true, side: ptt.side, stopping: !!pttStopTimer } : { on: false, side: '', stopping: false },
      pttForce: pttForce ? pttForce.side : '', translateCalls,
      n26: { halted: trHalt.halted, code: trHalt.code, streak: trHalt.streak },
      cameFrom, signedIn: signedInNow(),
      // 断句路读数（2026-10-10）：走的是模型断句还是旧串句器、降级没有、调用数、各路缓冲长度。
      seg: Object.assign({ route: segRoute, degrade: segDegrade, diag: segDiag, punctActive: punctSessionActive, punctReady }, seg ? seg.state() : {}),
      speaker: { enabled: !!(cfg && cfg.listenSpeakerSep), ready: speakerReady, hasSelf: speakerHasSelf, evicted: speakerEvicted, selfSuppress: sessionSelfSuppress },
      // 句头闸读数（2026-10-11 第九轮）：扣住（hold）**不等于**路由器扣住结果 —— 扣住的片还没进账本，
      // `seg.hold` 看不到它。D 节的端到端要断言「先扣住、还没出行」，只能从这里读。
      gateHeld: finalGate ? finalGate.heldLocales() : [],
      // 判定收音是否暂停了自动识别（H3 的 ptt.state().lidPaused；原生那两条消息另由 rec() 断言）
      lidPaused: !!ptt || !!pttForce,
      // 方案 4（R12）的纯判据读数点：测试直接喂 (finalEv, partial, at) 读结论，不重启会话。
      rescueWorth: (ev, p, at) => partialWorthRescue(ev, p, at),
      asrFailReason: (reason, why) => asrFailReason(reason, why),
      // BEL-273：权限门与采集链 native_code 的只读读数点（native_code 现在进 asr_fail 契约）。
      perm: { state: micPerm.state, gate: micPerm.gate, firstHint: micPermFirstHint,
        settingsOpened: micPerm.settingsOpened, pending: micPermPending },
      asrNativeCode: lastAsrNativeCode,
      normalizeNativeCode: (v) => normalizeNativeCode(v),
      // BEL-216/218 的读数点（真模型跑在假 NativeSpeech 上时，测试直接读这三项）：
      // 当前 pair、挂起卡与已装资产、以及左格迁移的纯判据。
      cfgLangs: () => (cfg ? { myLang: cfg.myLang, otherLang: cfg.otherLang, targetLang: cfg.targetLang } : null),
      quotaState: () => ({
        full: null,
        asr: Object.assign({}, prep.assets.asr),
      }),
      videoLangOf: (v, target, picked) => videoLangOf(v, target, picked),
    lat: C.latencySummary(session ? session.rows : []) }),
    // DEBUG-only：强制 phase=listening（绕过麦授权/STT ready）。AC-D3 PiP✕/暂停语义用。
    // 无 session 时先建一场 subtitle/conv 会话；不 openSocket、不抢真麦。
    _testForceListening() {
      if (!session || phase === 'ended') {
        try {
          cfg = cfg || null;
        } catch (_) {}
        if (!cfg) {
          // 最小 cfg，避免 addFinal/UI 空引用
          cfg = { myLang: 'zh', otherLang: 'en', tr: { provider: '', apiKey: '' }, fontScale: 1 };
        }
        session = C.newSession(now(), Math.random(), mode || 'subtitle');
        resetRescueObs();
        session.ephemeral = true;
      }
      phase = 'listening';
      pauseReason = '';
      try { canvas.view('state'); } catch (_) {}
      return { ok: true, phase, id: session.id, mode };
    },
    // DEBUG-only：直接灌定稿 timeline 行（绕过系统 STT / intakeFinal / LID）。
    // Duo sim SpeechTranscriber.isAvailable=false 时 AC-D1/H3 用；正式产品路径不调用。
    // 仅在 session 存在且非 ended 时写入；不 createSession、不改 phase。
    _testInjectFinal(text, opts) {
      if (!session || phase === 'ended') {
        return { ok: false, reason: 'no-session', phase, id: session && session.id || null };
      }
      const o = opts || {};
      const who = (o.who === 'them' || o.who === 'me') ? o.who : 'me';
      const row = C.addFinal(session, String(text || ''), now(), cfg, { who, pinned: !!o.pinned });
      if (!row) return { ok: false, reason: 'empty', id: session.id, phase };
      if (o.tr != null) row.tr = String(o.tr);
      row.raw = row.text;
      row.lat = { final: now(), engine: 'test-inject' };
      try { canvas.view('history'); canvas.view('now'); } catch (_) {}
      return {
        ok: true, id: session.id, phase, rid: row.rid, seq: session.seq,
        rowN: session.rows.length,
        ids: session.rows.map((r) => r.rid),
      };
    },
  };
})();

export default listenModel;
