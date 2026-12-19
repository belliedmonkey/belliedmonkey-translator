#!/usr/bin/env node
'use strict';
// eval/bench/runners/model-simul.js — BM-Bench v2 Wave 3 · BM-Model M5
// Dedicated MT × SimulMT × S2S Benchmark + 48h Flagship Fast-Track Template (BEL-395)
//
// Strictly separates:
//   - M5a: Dedicated Text MT vs. Free Google Web Translate vs. Shipped General Chat LLM Controls
//          (24 frozen CC0-1.0 sentences across 6 language pairs, explicit zh-TW purity gate)
//   - M5b: Realtime SimulMT & End-to-End S2S vs. BelliedMonkey On-Device Cascade Baseline
//          (StreamLAAL/LAAL derived from committed R1/R2/BEL-408 ledgers + archival/unreachable S2S rows)
//
// Usage:
//   node eval/bench/runners/model-simul.js --dry-run [--mode mt|s2s|all] [--candidate <provider:model>] [--json]
//   node eval/bench/runners/model-simul.js --run [--mode mt|s2s|all] [--cap=0.35] [--candidate <provider:model>]
//   node eval/bench/runners/model-simul.js --judge [--cap=0.35] [--candidate <provider:model>]
//   node eval/bench/runners/model-simul.js --aggregate
//
// Hard guards:
//   - BYOK cap <= $0.35 USD; $0.00 free credit (Byok.assertNotFreeCredit on every outbound request)
//   - 100% silent execution (zero speaker output, zero mic capture)
//   - Honest provenance tags: self-measured | archival-self-measured | vendor-reported | unreachable
//   - compositeScore: null, semanticHumanReview: 0, qualityPass: false

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DATASET_PATH = path.join(ROOT, 'eval', 'bench', 'datasets', 'model-simul-v1.json');
const LEDGER_OUT_PATH = path.join(ROOT, 'bench', 'results', 'models', 'model-simul-v1.json');
const SVG_OUT_PATH = path.join(ROOT, 'bench', 'results', 'charts', 'bm-model-m5-simul.svg');

const PROVIDERS = require(path.join(ROOT, 'build', 'providers.config.js'));
const MODEL_PARAMS = require(path.join(ROOT, 'build', 'model-params.config.js'));
const WireFormat = require(path.join(ROOT, 'extension', 'content', 'wire-format.js'));
const EntityCheck = require(path.join(ROOT, 'docs', 'qa', 'checks', 'entity-check.js'));
const ReproAgg = require(path.join(ROOT, 'docs', 'qa', 'checks', 'repro-aggregate.js'));
const Byok = require(path.join(ROOT, 'eval', 'bench', 'lib', 'byok.js'));
const ModelMt = require(path.join(ROOT, 'eval', 'bench', 'runners', 'model-mt.js'));

const DEFAULT_BUDGET_CAP_USD = 0.35;
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const DASHSCOPE_COMPAT_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';
const DASHSCOPE_NATIVE_MM_URL = 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation';
const ARK_RESPONSES_URL = 'https://ark.cn-beijing.volces.com/api/v3/responses';
const ARK_CHAT_URL = 'https://ark.cn-beijing.volces.com/api/v3/chat/completions';
const GOOGLE_WEB_TRANSLATE_BASE = 'https://translate.googleapis.com/translate_a/single';

const JUDGE_MODELS = {
  'judge-a': 'openai/gpt-4.1-mini',
  'judge-b': 'qwen/qwen3-235b-a22b-2507',
};
const JUDGE_PROMPT_VERSION = 'unified-v1-multilang';
const DIMS = ReproAgg.DIMS;

const SOURCE_LANG_LABELS = {
  en: 'English',
  'zh-CN': 'Simplified Chinese',
  'zh-TW': 'Traditional Chinese',
  ja: 'Japanese',
  ko: 'Korean',
  de: 'German',
  fr: 'French',
};

const M5_LIST_PRICE_PER_M = Object.assign({}, ModelMt.LIST_PRICE_PER_M, {
  'qwen-mt-flash': { in: 0.10, out: 0.30, note: 'DashScope CN qwen-mt-flash reference rate' },
  'qwen-mt-plus': { in: 0.30, out: 0.90, note: 'DashScope CN qwen-mt-plus reference rate' },
  'qwen-mt-uni': { in: 0.25, out: 0.75, note: 'DashScope CN qwen-mt-uni reference rate (character/token estimate)' },
  'doubao-seed-translation-250915': { in: 0.17, out: 0.50, note: 'Volcengine Ark doubao-seed-translation public list estimate (~1.2/3.6 RMB/M)' },
  'google-web-free': { in: 0, out: 0, note: 'Zero-config free Google Web Translate endpoint ($0.00)' },
});

// 175 strictly Mainland-only Simplified Han characters that are NEVER valid in Taiwan Traditional Chinese.
const SIMPLIFIED_ONLY_CHARS = new Set([
  '软','体','务','网','络','标','数','据','库','视','频','盘','设','备','显','键',
  '缓','输','转','换','译','简','这','个','为','与','对','将','从','经','过','时',
  '间','计','机','处','执','发','现','连','优','测','试','错','误','报','统','项',
  '录','单','档','资','讯','宽','迟','响','应','码','钥','权','证','书','签','溃',
  '坏','动','业','无','给','让','说','话','请','读','写','载','储','检','补','断',
  '滤','态','栏','级','节','构','帧','组','线','织','纤','蓝','质','认','导','营',
  '产','运','济','国','华','东','车','电','脑','语','点','击','开','关','门','问',
  '题','页','类','图','画','声','听','见','观','觉','记','编','辑','删','复','旧',
  '长','两','万','亿','币','圆','场','区','厂','广','边','达','实','际','验','尽',
  '满','总','结','绝','续','继','维','护','办','仪','摄','虽','仅','来','会','们',
  '样','种','条','约','专','当','卫','汇','却','并','进','还','远','内','没',
]);

// Unambiguous Mainland IT / technical lexical items even when converted to Traditional script.
const GLOBAL_MAINLAND_LEXICAL_LEAKS = [
  '軟件', '服務器', '內存', '内存', '鼠標', '網絡', '數據庫', '視頻', '默認',
  '硬件', '固件', '硬盤', '操作系統', '打印機', '帶寬', '屏幕', '質量',
  '分辨率', '插件', '兼容', '激活', '音頻',
];

const M5A_LIVE_CANDIDATES = [
  {
    id: 'dashscope-qwen-mt-flash',
    label: 'qwen-mt-flash (DashScope CN)',
    shortLabel: 'qwen-mt-flash',
    category: 'dedicated-mt',
    provider: 'qwen_mt',
    model: 'qwen-mt-flash',
    flavor: 'both',
    chinaReachable: true,
    format: 'translate-compat',
    url: DASHSCOPE_COMPAT_URL,
    keySlot: 'key_chat_qwen_mt_china',
    keyFallbackSlot: 'key_chat_qwen_china',
    shippedRole: 'Shipped qwen_mt default (BEL-386)',
    supportsCustomPrompt: false,
    supportsAsrRepair: false,
  },
  {
    id: 'dashscope-qwen-mt-plus',
    label: 'qwen-mt-plus (DashScope CN)',
    shortLabel: 'qwen-mt-plus',
    category: 'dedicated-mt',
    provider: 'qwen_mt',
    model: 'qwen-mt-plus',
    flavor: 'both',
    chinaReachable: true,
    format: 'translate-compat',
    url: DASHSCOPE_COMPAT_URL,
    keySlot: 'key_chat_qwen_mt_china',
    keyFallbackSlot: 'key_chat_qwen_china',
    shippedRole: 'DashScope CN higher-tier dedicated MT',
    supportsCustomPrompt: false,
    supportsAsrRepair: false,
  },
  {
    id: 'dashscope-qwen-mt-uni',
    label: 'qwen-mt-uni (DashScope CN Native)',
    shortLabel: 'qwen-mt-uni',
    category: 'dedicated-mt',
    provider: 'qwen_mt',
    model: 'qwen-mt-uni',
    flavor: 'china',
    chinaReachable: true,
    format: 'dashscope-uni-native',
    url: DASHSCOPE_NATIVE_MM_URL,
    keySlot: 'key_chat_qwen_mt_china',
    keyFallbackSlot: 'key_chat_qwen_china',
    shippedRole: 'Incompatible w/ shipped translate-compat (HTTP 400); measured via native multimodal-generation',
    supportsCustomPrompt: false,
    supportsAsrRepair: false,
  },
  {
    id: 'ark-doubao-seed-translation-250915',
    label: 'doubao-seed-translation-250915 (Ark)',
    shortLabel: 'doubao-seed-mt',
    category: 'dedicated-mt',
    provider: 'ark',
    model: 'doubao-seed-translation-250915',
    flavor: 'china',
    chinaReachable: true,
    format: 'ark-responses-translation',
    url: ARK_RESPONSES_URL,
    keySlot: 'key_chat_ark',
    shippedRole: 'Volcengine Ark Responses translation dialect (not in shipped providers.config.js)',
    supportsCustomPrompt: false,
    supportsAsrRepair: false,
  },
  {
    id: 'google-web-free',
    label: 'Google Web Translate (Free $0)',
    shortLabel: 'google-web-free',
    category: 'free-web-mt',
    provider: 'google',
    model: 'translate_a/single (gtx)',
    flavor: 'global',
    chinaReachable: false,
    format: 'google',
    url: GOOGLE_WEB_TRANSLATE_BASE,
    keySlot: null,
    shippedRole: 'Shipped Global zero-config free baseline ($0.00)',
    supportsCustomPrompt: false,
    supportsAsrRepair: false,
  },
  {
    id: 'deepseek-v4-flash',
    label: 'deepseek-v4-flash (DeepSeek Control)',
    shortLabel: 'deepseek-v4-flash',
    category: 'chat-llm-control',
    provider: 'deepseek',
    model: 'deepseek-v4-flash',
    flavor: 'both',
    chinaReachable: true,
    format: 'chat-compat',
    url: 'https://api.deepseek.com/v1/chat/completions',
    keySlot: 'key_chat_deepseek',
    shippedRole: 'Shipped Global/CN BYOK fast baseline',
    supportsCustomPrompt: true,
    supportsAsrRepair: true,
  },
  {
    id: 'qwencloud-qwen3.7-plus',
    label: 'qwen3.7-plus (QwenCloud Global Control)',
    shortLabel: 'qwen3.7-plus',
    category: 'chat-llm-control',
    provider: 'qwencloud',
    model: 'qwen3.7-plus',
    flavor: 'global',
    chinaReachable: false,
    format: 'chat-compat',
    url: 'https://maas.qwencloudapi.com/compatible-mode/v1/chat/completions',
    keySlot: 'key_chat_qwencloud_global',
    shippedRole: 'Shipped Global default (P_PAGE/P_CORRECT/P_SEG)',
    supportsCustomPrompt: true,
    supportsAsrRepair: true,
  },
  {
    id: 'dashscope-qwen-plus',
    label: 'qwen-plus (DashScope CN Control)',
    shortLabel: 'qwen-plus (CN)',
    category: 'chat-llm-control',
    provider: 'qwen',
    model: 'qwen-plus',
    flavor: 'china',
    chinaReachable: true,
    format: 'chat-compat',
    url: DASHSCOPE_COMPAT_URL,
    keySlot: 'key_chat_qwen_china',
    shippedRole: 'Shipped China default (P_PAGE/P_CORRECT/P_SEG)',
    supportsCustomPrompt: true,
    supportsAsrRepair: true,
  },
];

const M5A_ARCHIVAL_CONTROLS = [
  {
    id: 'apple-translation-lowlatency',
    label: 'Apple TranslationSession (.lowLatency)',
    shortLabel: 'Apple System MT',
    category: 'on-device-archival',
    provider: 'apple-system',
    model: 'TranslationSession.lowLatency',
    provenance: 'archival-self-measured',
    flavor: 'both',
    chinaReachable: true,
    audioLeavesDevice: false,
    ruling: 'rejected',
    linear: 'BEL-31',
    evidenceDoc: 'models/apple-translation-lowlatency.md',
    costPer10kCharsUsd: 0,
    supportsCustomPrompt: false,
    supportsAsrRepair: false,
    archivalMetrics: {
      dataset: 'zh<->en n=100 paired (Mac + physical iPhone 14 Pro, 2026-10-25..26)',
      zhToEnComet: 86.77,
      zhToEnDeltaVsQwen37Plus: -1.14,
      enToZhComet: 85.32,
      enToZhDeltaVsQwen37Plus: -4.30,
      semanticHumanReview: 0,
      qualityPass: false,
      rejectionReason: 'Lagged qwen3.7-plus by -1.14 (zh->en) and -4.30 (en->zh) COMET; cannot perform ASR T:/X: repair or custom prompt instructions.',
    },
  },
  {
    id: 'hy-mt2-1.8b',
    label: 'Hy-MT2 1.8B (GGUF On-Device)',
    shortLabel: 'Hy-MT2 1.8B',
    category: 'on-device-archival',
    provider: 'tencent-hunyuan-local',
    model: 'Hy-MT2-1.8B-GGUF',
    provenance: 'archival-self-measured',
    flavor: 'both',
    chinaReachable: true,
    audioLeavesDevice: false,
    ruling: 'rejected',
    linear: 'BEL-256 / BEL-91',
    evidenceDoc: 'models/hy-mt2-1.8b.md',
    costPer10kCharsUsd: 0,
    supportsCustomPrompt: false,
    supportsAsrRepair: false,
    archivalMetrics: {
      dataset: 'BEL-256 80/80 paired vs qwen3.7-plus (16-source human blind) + BEL-91 FLEURS SA swap',
      humanBlindWins: 3,
      humanBlindLossesVsQwen37Plus: 10,
      humanBlindTies: 2,
      humanBlindUnsure: 1,
      gembaVsQwenPlus: { hyMt2: 65.19, qwenPlus: 76.42, delta: -11.23 },
      cometVsQwenPlus: { hyMt2: 83.45, qwenPlus: 85.04, delta: -1.59 },
      vendorReportedWeightsMb4Bit: 440,
      semanticHumanReview: 16,
      qualityPass: false,
      rejectionReason: 'Lost 3 vs 10 in independent bilingual human blind review (BEL-256) and trailed by -11.23 GEMBA on same-SA swap (BEL-91).',
    },
  },
];

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round6(n) {
  return Math.round(n * 1e6) / 1e6;
}

function cacheDirPath() {
  return path.join(Byok.resolveMainRepoRoot(ROOT), '.local', 'bm-bench-m5-simul-cache');
}

function readJsonSafe(p) {
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
}

function writeJsonAtomic(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, p);
}

function loadDataset(datasetPath = DATASET_PATH) {
  return JSON.parse(fs.readFileSync(datasetPath, 'utf8'));
}

function verifyDataset(ds) {
  const errors = [];
  if (!ds || ds.schema !== 'belliedmonkey.bm-bench-dataset.v1') errors.push('invalid dataset schema');
  if (!ds || ds.id !== 'model-simul-v1') errors.push('dataset id must be model-simul-v1');
  if (!ds || ds.track !== 'Track-P') errors.push('dataset track must be Track-P');
  if (!Array.isArray(ds && ds.items) || ds.items.length !== 24) {
    errors.push(`dataset items must have 24 entries (got ${ds && ds.items ? ds.items.length : 0})`);
    return errors;
  }
  if (ds.itemCount !== ds.items.length) errors.push(`itemCount (${ds.itemCount}) != items.length (${ds.items.length})`);
  const actualSha = sha256(JSON.stringify(ds.items));
  if (ds.itemsSha256 !== actualSha) errors.push(`itemsSha256 mismatch: expected ${ds.itemsSha256}, got ${actualSha}`);

  const groupCounts = {};
  const ids = new Set();
  for (const it of ds.items) {
    if (!it.id || ids.has(it.id)) errors.push(`duplicate or empty item id: ${it.id}`);
    ids.add(it.id);
    if (sha256(it.authoritativeSource) !== it.sourceSha256) errors.push(`sourceSha256 mismatch on ${it.id}`);
    if (!it.provenance || !it.provenance.license) errors.push(`missing license on ${it.id}`);
    groupCounts[it.pairGroup] = (groupCounts[it.pairGroup] || 0) + 1;
    if (it.targetLang === 'zh-TW') {
      if (!it.zhTwSpec || !Array.isArray(it.zhTwSpec.expectedTerms) || it.zhTwSpec.expectedTerms.length < 3) {
        errors.push(`zh-TW item ${it.id} missing zhTwSpec.expectedTerms`);
      }
    }
  }
  for (const g of ['en->zh-CN', 'zh-CN->en', 'en->zh-TW', 'ja->zh-CN', 'ko->zh-CN', 'de/fr->zh-CN']) {
    if (groupCounts[g] !== 4) errors.push(`pairGroup ${g} expected 4 items, got ${groupCounts[g] || 0}`);
  }
  const deCount = ds.items.filter((x) => x.pair === 'de->zh-CN').length;
  const frCount = ds.items.filter((x) => x.pair === 'fr->zh-CN').length;
  if (deCount !== 2 || frCount !== 2) errors.push(`de/fr split expected 2/2, got ${deCount}/${frCount}`);
  return errors;
}

// ─── Deterministic Source-Echo & zh-TW Traditional Purity Gate ───────────────

function normForEcho(s) {
  return String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

function detectSourceEcho(source, translation, targetLang = '') {
  const tr = String(translation || '').trim();
  if (!tr) return true;
  const ns = normForEcho(source);
  const nt = normForEcho(tr);
  if (!nt) return true;
  if (ns && nt === ns) return true;
  if ((targetLang === 'zh-TW' || targetLang === 'zh-CN') && !/[\u4e00-\u9fff]/.test(tr)) {
    return true;
  }
  return false;
}

function checkZhTwPurity(translation, item = {}) {
  if (item && item.targetLang && item.targetLang !== 'zh-TW') {
    return { applicable: false };
  }
  const text = String(translation || '').trim();
  const echo = item && item.authoritativeSource
    ? detectSourceEcho(item.authoritativeSource, text, 'zh-TW')
    : !text;
  const hasCjk = /[\u4e00-\u9fff]/.test(text);

  const simplifiedSet = new Set();
  for (const ch of text) {
    if (SIMPLIFIED_ONLY_CHARS.has(ch)) simplifiedSet.add(ch);
  }
  const simplifiedCharsFound = [...simplifiedSet];

  const leakCandidates = new Set(GLOBAL_MAINLAND_LEXICAL_LEAKS);
  const spec = item && item.zhTwSpec;
  if (spec && Array.isArray(spec.forbiddenMainlandLeaks)) {
    for (const lk of spec.forbiddenMainlandLeaks) leakCandidates.add(lk);
  }
  const mainlandLeaksFound = [];
  for (const term of leakCandidates) {
    if (term && text.includes(term)) mainlandLeaksFound.push(term);
  }
  mainlandLeaksFound.sort();

  const expectedTerms = (spec && Array.isArray(spec.expectedTerms)) ? spec.expectedTerms : [];
  const expectedTwTermsMatched = [];
  const expectedTwTermsMissed = [];
  for (const entry of expectedTerms) {
    const accepts = Array.isArray(entry.accept) ? entry.accept : [entry.accept];
    if (accepts.some((a) => a && text.includes(a))) {
      expectedTwTermsMatched.push(entry.concept);
    } else {
      expectedTwTermsMissed.push(entry.concept);
    }
  }

  const scriptPure = !echo && hasCjk && simplifiedCharsFound.length === 0;
  const lexicalPure = scriptPure && mainlandLeaksFound.length === 0;
  const strictPass = lexicalPure && expectedTwTermsMissed.length === 0;

  return {
    applicable: true,
    echo,
    hasCjk,
    scriptPure,
    lexicalPure,
    strictPass,
    simplifiedCharsFound,
    mainlandLeaksFound,
    expectedTwTermsMatched,
    expectedTwTermsMissed,
    expectedTwTermsTotal: expectedTerms.length,
    twTermHitPct: expectedTerms.length ? round2((expectedTwTermsMatched.length / expectedTerms.length) * 100) : null,
  };
}

// ─── M5b Mathematical Lagging Functions: Papi et al. (2022) LAAL & StreamLAAL ─

/**
 * Exact Length-Adaptive Average Lagging (Papi et al., 2022) in milliseconds.
 * @param {{ durationMs: number, tokenDelaysMs: number[], refTokenCount?: number }} opts
 */
function computeLaal({ durationMs, tokenDelaysMs, refTokenCount }) {
  const T = Number(durationMs);
  const delays = Array.isArray(tokenDelaysMs) ? tokenDelaysMs.map(Number).filter(Number.isFinite) : [];
  if (!(T > 0) || delays.length === 0) {
    return { laalMs: null, tau: 0, gammaMsPerToken: null, firstTokenDelayMs: null, finalTokenDelayMs: null, tokenCount: 0 };
  }
  const Y = delays.length;
  const refLen = typeof refTokenCount === 'number' && refTokenCount > 0 ? refTokenCount : Y;
  const denomLen = Math.max(Y, refLen);
  const gamma = T / denomLen;

  let tau = Y;
  for (let i = 0; i < Y; i++) {
    if (delays[i] >= T) {
      tau = i + 1;
      break;
    }
  }
  let sum = 0;
  for (let i = 0; i < tau; i++) {
    sum += delays[i] - i * gamma;
  }
  return {
    laalMs: Math.round(sum / tau),
    tau,
    gammaMsPerToken: round2(gamma),
    firstTokenDelayMs: Math.round(delays[0]),
    finalTokenDelayMs: Math.round(delays[Y - 1]),
    tokenCount: Y,
  };
}

/**
 * StreamLAAL over a sequence of emitted translation segments/chunks for one utterance/clip.
 * @param {{ durationMs: number, segments: Array<{ emitAtMs: number, tokenCount: number }>, refTokenCount?: number }} opts
 */
function computeStreamLaal({ durationMs, segments, refTokenCount }) {
  const segs = (Array.isArray(segments) ? segments : [])
    .filter((s) => s && Number.isFinite(Number(s.emitAtMs)) && Number(s.tokenCount) > 0)
    .slice()
    .sort((a, b) => Number(a.emitAtMs) - Number(b.emitAtMs));
  const tokenDelaysMs = [];
  for (const s of segs) {
    const t = Number(s.emitAtMs);
    const n = Math.max(1, Math.round(Number(s.tokenCount)));
    for (let i = 0; i < n; i++) tokenDelaysMs.push(t);
  }
  return computeLaal({ durationMs, tokenDelaysMs, refTokenCount });
}

function estimateTargetUnits(text, targetLang) {
  const s = String(text || '').trim();
  if (!s) return 1;
  if (targetLang === 'en' || targetLang === 'de' || targetLang === 'fr') {
    return Math.max(1, s.split(/\s+/).filter(Boolean).length);
  }
  return Math.max(1, s.replace(/\s+/g, '').length);
}

// ─── M5a Request Builders & Execution ───────────────────────────────────────

function arkTargetLangCode(targetLang) {
  const k = String(targetLang || '').trim().toLowerCase();
  if (k === 'zh-cn') return 'zh';
  if (k === 'zh-tw') return 'zh-Hant';
  return String(targetLang || 'zh').trim();
}

function uniNativeTargetLang(targetLang) {
  const k = String(targetLang || '').trim().toLowerCase();
  if (k === 'zh-cn') return 'zh';
  // Live 2026-12-17 probe: qwen-mt-uni rejects zh-Hant/zh_tw/cht with HTTP 400 and returns
  // HTTP 200 silent source echo on both 'zh-TW' and 'Traditional Chinese'. Pass 'zh-TW' honestly.
  if (k === 'zh-tw') return 'zh-TW';
  return String(targetLang || 'zh').trim();
}

function buildM5aRequest(candidate, item, apiKey) {
  if (candidate.format === 'google') {
    const tl = item.targetLang;
    const url = `${GOOGLE_WEB_TRANSLATE_BASE}?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(item.inputText)}`;
    return { method: 'GET', url, headers: {}, body: null, caps: { id: 'google-web-free', matched: true } };
  }

  Byok.assertNotFreeCredit(apiKey, candidate.url, candidate.provider);

  if (candidate.format === 'dashscope-uni-native') {
    return {
      method: 'POST',
      url: candidate.url,
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + apiKey,
      },
      body: {
        model: candidate.model,
        input: {
          source_texts: [item.inputText],
          source_lang: 'auto',
          target_lang: uniNativeTargetLang(item.targetLang),
        },
      },
      caps: { id: 'dashscope-uni-native', matched: true },
    };
  }

  if (candidate.format === 'ark-responses-translation') {
    return {
      method: 'POST',
      url: candidate.url,
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + apiKey,
      },
      body: {
        model: candidate.model,
        input: [
          {
            role: 'user',
            content: [
              {
                type: 'input_text',
                text: item.inputText,
                translation_options: {
                  target_language: arkTargetLangCode(item.targetLang),
                },
              },
            ],
          },
        ],
      },
      caps: { id: 'ark-responses-translation', matched: true },
    };
  }

  // Production request shaping via ModelMt.buildCandidateRequest (chat-compat, translate-compat, messages-compat)
  const built = ModelMt.buildCandidateRequest(candidate, item, apiKey);
  return { method: 'POST', url: built.url, headers: built.headers, body: built.body, caps: built.caps };
}

function extractM5aOutputAndUsage(format, data) {
  if (format === 'google') {
    const chunks = Array.isArray(data && data[0]) ? data[0] : [];
    const text = chunks.map((c) => (Array.isArray(c) && typeof c[0] === 'string' ? c[0] : '')).join('').trim();
    return {
      text,
      usage: { promptTokens: 0, completionTokens: 0, reasoningTokens: 0, reportedCostUsd: 0, finishReason: 'stop' },
    };
  }
  if (format === 'dashscope-uni-native') {
    const arr = data && data.output && data.output.Data && data.output.Data.TranslatedTexts;
    const text = Array.isArray(arr) ? String(arr[0] || '').trim() : '';
    const u = (data && data.usage) || {};
    return {
      text,
      usage: {
        promptTokens: Number(u.input_tokens || 0),
        completionTokens: Number(u.output_tokens || 0),
        reasoningTokens: 0,
        reportedCostUsd: null,
        finishReason: (data && data.output && data.output.Success) ? 'stop' : 'unknown',
      },
    };
  }
  if (format === 'ark-responses-translation') {
    let text = '';
    if (data && typeof data.output_text === 'string' && data.output_text.trim()) {
      text = data.output_text.trim();
    } else {
      for (const it of (data && Array.isArray(data.output) ? data.output : [])) {
        if (!it || it.type !== 'message') continue;
        for (const c of (Array.isArray(it.content) ? it.content : [])) {
          if (c && typeof c.text === 'string') text += c.text;
        }
      }
      text = text.trim();
    }
    const u = (data && data.usage) || {};
    return {
      text,
      usage: {
        promptTokens: Number(u.input_tokens || 0),
        completionTokens: Number(u.output_tokens || 0),
        reasoningTokens: Number((u.output_tokens_details && u.output_tokens_details.reasoning_tokens) || 0),
        reportedCostUsd: null,
        finishReason: (data && data.status) || null,
      },
    };
  }
  return {
    text: ModelMt.extractResponseText(format, data),
    usage: ModelMt.extractUsage(format, data),
  };
}

function estimateM5CostUsd(model, usage) {
  if (usage && typeof usage.reportedCostUsd === 'number' && Number.isFinite(usage.reportedCostUsd)) {
    return {
      costUsd: round6(usage.reportedCostUsd),
      costSource: usage.reportedCostUsd === 0 ? 'free-zero' : 'provider-reported',
    };
  }
  const rate = M5_LIST_PRICE_PER_M[model];
  if (!rate) return { costUsd: 0, costSource: 'unknown' };
  const inTok = Number((usage && usage.promptTokens) || 0);
  const outTok = Number((usage && usage.completionTokens) || 0);
  return {
    costUsd: round6((inTok * rate.in + outTok * rate.out) / 1e6),
    costSource: 'list-price-estimate',
  };
}

async function getJsonWithRetry(url, { timeoutMs = 20000, maxRetries = 2 } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const t0 = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { method: 'GET', signal: ctrl.signal });
      const text = await res.text();
      const latencyMs = Date.now() - t0;
      clearTimeout(timer);
      if (res.ok) {
        let json = null;
        try { json = JSON.parse(text); } catch (_) {
          return { ok: false, status: res.status, latencyMs, error: `HTTP 200 invalid JSON: ${text.slice(0, 120)}` };
        }
        return { ok: true, status: res.status, latencyMs, json };
      }
      const retryable = res.status === 429 || res.status >= 500;
      const errMsg = `HTTP ${res.status}: ${text.slice(0, 200)}`;
      if (!retryable || attempt === maxRetries) return { ok: false, status: res.status, latencyMs, error: errMsg };
      lastErr = errMsg;
      await new Promise((r) => setTimeout(r, 800 * Math.pow(2, attempt)));
    } catch (e) {
      clearTimeout(timer);
      const latencyMs = Date.now() - t0;
      const msg = e && e.name === 'AbortError' ? `timeout after ${timeoutMs}ms` : String((e && e.message) || e);
      if (attempt === maxRetries) return { ok: false, status: 0, latencyMs, error: msg };
      lastErr = msg;
      await new Promise((r) => setTimeout(r, 800 * Math.pow(2, attempt)));
    }
  }
  return { ok: false, status: 0, latencyMs: 0, error: lastErr || 'unknown' };
}

// ─── Symmetric Multi-Language Dual Blind LLM Judge (unified-v1-multilang) ───

function buildMultilangJudgePrompt(sourceLang, targetLang, authoritativeSource, candidateTranslation) {
  const srcLabel = SOURCE_LANG_LABELS[sourceLang] || sourceLang || 'Source';
  return [
    'You are a bilingual translation reviewer. Judge whether the candidate translation delivers the meaning of the AUTHORITATIVE SOURCE.',
    'Answer only with JSON, no prose.',
    '',
    `AUTHORITATIVE SOURCE (${srcLabel}):`,
    authoritativeSource,
    '',
    `CANDIDATE TRANSLATION (${targetLang}):`,
    candidateTranslation,
    '',
    'Return exactly this JSON shape:',
    '{"schema":"belliedmonkey.llm-judge.mt.v1","dimensions":{'
      + DIMS.map((d) => `"${d}":{"pass":true,"note":"short"}`).join(',')
      + '},"findings":[{"dimension":"meaning","sourceQuote":"...","targetQuote":"...","reason":"..."}]}',
    '',
    'Rules:',
    '- meaning: the authoritative message survives; no added or dropped proposition.',
    '- entities_numbers: names, places, brands and numbers from the authoritative source are preserved or correctly rendered.',
    '- negation: polarity of the authoritative source is preserved.',
    '- omission: nothing material from the authoritative source is left out.',
    '- hallucination: nothing is invented that the authoritative source does not support.',
    '- terminology: domain terms are translated consistently and sensibly.',
    '- fluency: the target reads naturally to a native reader.',
    '- A dimension passes only when you find no real defect in it. Formatting-only differences pass.',
    '- findings: at most 3, each quoting the exact source and target span. Empty array if all pass.',
    '- Do not judge style preference and do not compare against any reference translation.',
  ].join('\n');
}

function judgePromptSkeletonSha256() {
  return sha256(buildMultilangJudgePrompt('<SRC_LANG>', '<TARGET_LANG>', '<SOURCE>', '<CANDIDATE>'));
}

// ─── 48h New Flagship Fast-Track Template (--candidate <provider:model>) ────

function parseCandidateSpec(candidateArg, opts = {}) {
  const raw = String(candidateArg || '').trim();
  if (!raw) throw new Error('Missing --candidate <provider:model>');
  if (/^bmg_/i.test(raw) || /(^|:)grant($|_|:)/i.test(raw) || /key_openrouter_grant/i.test(raw)) {
    throw new Error('FREE_CREDIT_FORBIDDEN: --candidate refuses grant/bmg_ free-credit targets ($0.00 free credit rule)');
  }

  let provider = '';
  let model = '';
  const colonIdx = raw.indexOf(':');
  if (colonIdx > 0) {
    provider = raw.slice(0, colonIdx).trim().toLowerCase();
    model = raw.slice(colonIdx + 1).trim();
  } else {
    model = raw;
    if (model.startsWith('qwen-mt')) provider = 'qwen_mt';
    else if (model.startsWith('doubao')) provider = 'ark';
    else if (model.startsWith('deepseek')) provider = 'deepseek';
    else if (model.startsWith('gpt-realtime') || model.startsWith('gpt-4o-realtime')) provider = 'openai';
    else if (model.includes('/')) provider = 'openrouter';
    else provider = 'custom_chat';
  }
  if (!model) throw new Error(`Invalid --candidate "${raw}": expected <provider:model>`);

  const mode = (opts.mode || 'mt').toLowerCase();
  if (!['mt', 's2s', 'all'].includes(mode)) {
    throw new Error(`Invalid --mode "${opts.mode}": expected mt | s2s | all`);
  }

  const endpointOverride = String(opts.endpoint || '').trim();
  Byok.assertNotFreeCredit(opts.apiKey || '', endpointOverride, provider);

  // Check if matches one of our built-in M5a live candidates
  const known = M5A_LIVE_CANDIDATES.find(
    (c) => (c.provider === provider && c.model.toLowerCase() === model.toLowerCase()) || c.id.toLowerCase() === raw.toLowerCase()
  );
  if (known) {
    return Object.assign({}, known, {
      mode,
      candidateArg: raw,
      url: endpointOverride || known.url,
    });
  }

  if (provider === 'google') {
    return {
      id: `google-${model.replace(/[^a-z0-9._-]+/gi, '-')}`,
      label: `Google (${model})`,
      shortLabel: 'google-web-free',
      category: 'free-web-mt',
      provider: 'google',
      model,
      flavor: 'global',
      chinaReachable: false,
      format: 'google',
      url: GOOGLE_WEB_TRANSLATE_BASE,
      keySlot: null,
      mode,
      candidateArg: raw,
    };
  }

  if (provider === 'ark') {
    const isSeedMt = /translation/i.test(model);
    const url = endpointOverride || (isSeedMt ? ARK_RESPONSES_URL : ARK_CHAT_URL);
    return {
      id: `ark-${model}`,
      label: `${model} (Volcengine Ark)`,
      shortLabel: model.slice(0, 18),
      category: isSeedMt ? 'dedicated-mt' : 'chat-llm-control',
      provider: 'ark',
      model,
      flavor: 'china',
      chinaReachable: true,
      format: isSeedMt ? 'ark-responses-translation' : 'chat-compat',
      url,
      keySlot: 'key_chat_ark',
      mode,
      candidateArg: raw,
    };
  }

  const provEntry = PROVIDERS.find((p) => p.id === provider);
  if (provEntry && (provEntry.grantOnly || provEntry.id === 'grant')) {
    throw new Error('FREE_CREDIT_FORBIDDEN: grantOnly provider blocked ($0.00 free credit rule)');
  }
  const flavor = opts.flavor === 'china' ? 'china' : 'global';
  const defEp = provEntry && provEntry.defaultEndpoint
    ? (typeof provEntry.defaultEndpoint === 'object'
      ? (provEntry.defaultEndpoint[flavor] || provEntry.defaultEndpoint.china || provEntry.defaultEndpoint.global)
      : provEntry.defaultEndpoint)
    : '';
  const url = WireFormat.resolveEndpoint(endpointOverride, { defaultEndpoint: defEp });
  if (mode !== 's2s' && (!url || !WireFormat.isAbsolute(url))) {
    throw new Error(`No absolute endpoint resolved for ${provider}:${model}. Pass --endpoint <https://...> explicitly.`);
  }
  Byok.assertNotFreeCredit(opts.apiKey || '', url, provider);

  const wireFmt = url ? WireFormat.formatFor(url, (provEntry && provEntry.type) || 'chat-compat', model) : 'ws-realtime';
  const fmt = (provider === 'qwen_mt' && model === 'qwen-mt-uni' && url.includes('/multimodal-generation/'))
    ? 'dashscope-uni-native'
    : wireFmt;

  const keySlotMap = {
    deepseek: 'key_chat_deepseek',
    qwen: 'key_chat_qwen_china',
    qwen_mt: 'key_chat_qwen_mt_china',
    qwencloud: 'key_chat_qwencloud_global',
    openai: 'key_chat_openai',
    claude: 'key_chat_claude',
    openrouter: 'key_chat_custom_chat',
    glm: flavor === 'china' ? 'key_chat_glm_china' : 'key_chat_glm_global',
    kimi: 'key_chat_kimi_global',
  };

  return {
    id: `${provider}-${model.replace(/[^a-z0-9._-]+/gi, '-')}`,
    label: `${model} (${provider})`,
    shortLabel: model.slice(0, 18),
    category: mode === 's2s' ? 's2s-realtime' : (fmt === 'translate-compat' || fmt === 'dashscope-uni-native' ? 'dedicated-mt' : 'chat-llm-control'),
    provider,
    model,
    flavor,
    chinaReachable: ['deepseek', 'qwen', 'qwen_mt', 'ark', 'glm'].includes(provider),
    format: fmt,
    url,
    keySlot: keySlotMap[provider] || 'key_chat_custom_chat',
    mode,
    candidateArg: raw,
  };
}

// ─── M5b Derivation from Committed Ledgers (Zero Fabricated Scores) ─────────

function deriveM5bCascade(rootDir = ROOT) {
  const r1Path = path.join(rootDir, 'bench', 'results', 'realtime-listen-v1.json');
  const r2Path = path.join(rootDir, 'bench', 'results', 'realtime-subtitles-v1.json');
  const rebenchPath = path.join(rootDir, 'docs', 'qa', 'experiments', 'bm-bench-wave2-bugfix-rebench-20261217', 'rebench-summary.json');

  const r1 = JSON.parse(fs.readFileSync(r1Path, 'utf8'));
  const r2 = JSON.parse(fs.readFileSync(r2Path, 'utf8'));
  const rebench = JSON.parse(fs.readFileSync(rebenchPath, 'utf8'));

  // 1. Compute exact clip-level StreamLAAL over all 20 committed R2 clips (pre-BEL-408 baseline)
  const r2ClipLaal = [];
  for (const clip of r2.clips || []) {
    const durMs = Math.round(Number(clip.durationSec || 0) * 1000);
    const totalUnits = estimateTargetUnits(clip.displayedTranslation, clip.dstLang);
    const rows = Math.max(1, Number(clip.rowsCount || 1));
    const firstTr = Number((clip.latencyMs && clip.latencyMs.firstTranslated) || 0);
    const e2eStable = Number((clip.latencyMs && clip.latencyMs.e2eStable) || 0);
    const endEmit = Math.max(firstTr, durMs + e2eStable);

    const segments = [];
    if (rows === 1) {
      segments.push({ emitAtMs: Math.max(firstTr, durMs + Number((clip.latencyMs && clip.latencyMs.passP50) || 0)), tokenCount: totalUnits });
    } else {
      const perSeg = Math.max(1, Math.floor(totalUnits / rows));
      let rem = totalUnits;
      for (let k = 0; k < rows; k++) {
        const emitAtMs = k === 0
          ? firstTr
          : k === rows - 1
            ? endEmit
            : Math.round(firstTr + ((endEmit - firstTr) * k) / (rows - 1));
        const cnt = k === rows - 1 ? Math.max(1, rem) : perSeg;
        rem -= cnt;
        segments.push({ emitAtMs, tokenCount: cnt });
      }
    }
    const res = computeStreamLaal({ durationMs: durMs, segments, refTokenCount: totalUnits });
    r2ClipLaal.push({
      id: clip.id,
      condition: clip.condition,
      durationMs: durMs,
      rowsCount: rows,
      firstVisibleMs: clip.latencyMs.firstVisible,
      firstTranslatedMs: firstTr,
      passP50Ms: clip.latencyMs.passP50,
      streamLaalMs: res.laalMs,
    });
  }

  const preBel408StreamLaals = r2ClipLaal.map((x) => x.streamLaalMs).filter((n) => n != null).sort((a, b) => a - b);
  const clipDurations = r2ClipLaal.map((x) => x.durationMs).sort((a, b) => a - b);
  const medianClipDurMs = Byok.percentile(clipDurations, 0.5);

  // Post-BEL-408 MTUtteranceFinalizer (20 clips -> 22 whole-sentence rows, 0% guillotine cuts,
  // rebench REPORT.md §2: firstVisible P50=1300ms, firstTranslated P50=8181ms, lat.pass P50=428ms)
  const r1FinalizeP50Ms = r1.latencyWaterfall.finalizePacedMs.p50; // 845ms
  const r1FirstVisWordOnsetP50Ms = r1.latencyWaterfall.firstVisibleFromWordOnsetPacedMs.p50; // 1079ms
  const r1AvSpeechTtfaP50Ms = r1.latencyWaterfall.ttsTtfaOnDeviceAvSpeechMs.p50; // 423ms

  const r1DsPassP50 = r1.latencyWaterfall.byRoute['deepseek-v4-flash'].latPassMs.p50; // 1155ms
  const r1Q37PassP50 = r1.latencyWaterfall.byRoute['qwencloud-qwen3.7-plus'].latPassMs.p50; // 3069ms
  const r1QpPassP50 = r1.latencyWaterfall.byRoute['dashscope-qwen-plus'].latPassMs.p50; // 2163ms

  const r2PostBel408PassP50 = 428; // from bm-bench-wave2-bugfix-rebench-20261217/REPORT.md §2
  const r2PostBel408FirstTrP50 = 8181; // from bm-bench-wave2-bugfix-rebench-20261217/REPORT.md §2
  const r2PostBel408FirstVisP50 = 1300; // unchanged from R2 baseline

  // Compute exact whole-sentence LAAL for canonical 3s / 5s conversational turns & R2 median clip
  const turnLaal = (turnDurMs, finalizeMs, mtPassMs) => computeLaal({
    durationMs: turnDurMs,
    tokenDelaysMs: new Array(20).fill(turnDurMs + finalizeMs + mtPassMs),
    refTokenCount: 20,
  }).laalMs;

  return {
    sources: {
      r1Ledger: 'bench/results/realtime-listen-v1.json',
      r2Ledger: 'bench/results/realtime-subtitles-v1.json',
      wave2BugfixRebench: 'docs/qa/experiments/bm-bench-wave2-bugfix-rebench-20261217/rebench-summary.json',
      wave2BugfixReport: 'docs/qa/experiments/bm-bench-wave2-bugfix-rebench-20261217/REPORT.md',
    },
    r2ClipCount: r2ClipLaal.length,
    r2MedianClipDurationMs: medianClipDurMs,
    r2PreBel408StreamLaalMs: {
      p50: Byok.percentile(preBel408StreamLaals, 0.5),
      p90: Byok.percentile(preBel408StreamLaals, 0.9),
      mean: Math.round(preBel408StreamLaals.reduce((a, b) => a + b, 0) / preBel408StreamLaals.length),
      note: 'Pre-BEL-408 5s guillotine produced lower StreamLAAL by chopping mid-sentence (20 clips -> 47 fragments), collapsing E2E pass rate to 10.0%.',
    },
    r2PostBel408WholeSentenceLaalMs: {
      measuredFirstTranslatedP50Ms: r2PostBel408FirstTrP50,
      firstSourceTokenOnScreenP50Ms: r2PostBel408FirstVisP50,
      postEosMtPassP50Ms: r2PostBel408PassP50,
      turn3sLaalMs: turnLaal(3000, r1FinalizeP50Ms, r2PostBel408PassP50),
      turn5sLaalMs: turnLaal(5000, r1FinalizeP50Ms, r2PostBel408PassP50),
      e2eJudgePassPct: rebench.r2BeforeVsAfter.overallE2eJudgePassPct.after, // 85
      cleanJudgePassPct: rebench.r2BeforeVsAfter.cleanE2eJudgePassPct.after, // 100
      snr15JudgePassPct: rebench.r2BeforeVsAfter.snr15E2eJudgePassPct.after, // 80
      snr8JudgePassPct: rebench.r2BeforeVsAfter.snr8E2eJudgePassPct.after, // 60
      blankBarFlashes: rebench.r2BeforeVsAfter.blankBarFlashesShort.after, // 0
      forcedGuillotineCuts15m: rebench.r2BeforeVsAfter.endurance15mForcedGuillotineCuts.after, // 0
    },
    r1ListenCascade: {
      firstSourceTokenOnScreenP50Ms: r1FirstVisWordOnsetP50Ms,
      finalizeP50Ms: r1FinalizeP50Ms,
      avSpeechTtfaP50Ms: r1AvSpeechTtfaP50Ms,
      routes: {
        'deepseek-v4-flash': {
          latPassP50Ms: r1DsPassP50,
          e2eSpeechAvSpeechP50Ms: r1.latencyWaterfall.byRoute['deepseek-v4-flash'].e2eSpeechOnDeviceAvSpeechMs.p50,
          turn3sLaalMs: turnLaal(3000, r1FinalizeP50Ms, r1DsPassP50),
          turn5sLaalMs: turnLaal(5000, r1FinalizeP50Ms, r1DsPassP50),
          hourlyCostUsdRange: [
            r1.hourlyCostUsd['deepseek-v4-flash'].onDeviceAsrAndTtsUsdPerHr180Turns,
            r1.hourlyCostUsd['deepseek-v4-flash'].onDeviceAsrAndTtsUsdPerHr300Turns,
          ],
          stageAttrCleanPct: r1.stageAttribution['deepseek-v4-flash'].asrClean.judgePassPct,
          stageAttr5dBPct: r1.stageAttribution['deepseek-v4-flash'].asrSnr5.judgePassPct,
        },
        'qwencloud-qwen3.7-plus': {
          latPassP50Ms: r1Q37PassP50,
          physicalIphoneLatPassP50Ms: r1.physicalDeviceBaseline.metrics.latPassMs.p50,
          e2eSpeechAvSpeechP50Ms: r1.latencyWaterfall.byRoute['qwencloud-qwen3.7-plus'].e2eSpeechOnDeviceAvSpeechMs.p50,
          turn3sLaalMs: turnLaal(3000, r1FinalizeP50Ms, r1Q37PassP50),
          turn5sLaalMs: turnLaal(5000, r1FinalizeP50Ms, r1Q37PassP50),
          hourlyCostUsdRange: [
            r1.hourlyCostUsd['qwencloud-qwen3.7-plus'].onDeviceAsrAndTtsUsdPerHr180Turns,
            r1.hourlyCostUsd['qwencloud-qwen3.7-plus'].onDeviceAsrAndTtsUsdPerHr300Turns,
          ],
          stageAttrCleanPct: r1.stageAttribution['qwencloud-qwen3.7-plus'].asrClean.judgePassPct,
          stageAttr5dBPct: r1.stageAttribution['qwencloud-qwen3.7-plus'].asrSnr5.judgePassPct,
        },
        'dashscope-qwen-plus': {
          latPassP50Ms: r1QpPassP50,
          e2eSpeechAvSpeechP50Ms: r1.latencyWaterfall.byRoute['dashscope-qwen-plus'].e2eSpeechOnDeviceAvSpeechMs.p50,
          turn3sLaalMs: turnLaal(3000, r1FinalizeP50Ms, r1QpPassP50),
          turn5sLaalMs: turnLaal(5000, r1FinalizeP50Ms, r1QpPassP50),
          hourlyCostUsdRange: [
            r1.hourlyCostUsd['dashscope-qwen-plus'].onDeviceAsrAndTtsUsdPerHr180Turns,
            r1.hourlyCostUsd['dashscope-qwen-plus'].onDeviceAsrAndTtsUsdPerHr300Turns,
          ],
          stageAttrCleanPct: r1.stageAttribution['dashscope-qwen-plus'].asrClean.judgePassPct,
          stageAttr5dBPct: r1.stageAttribution['dashscope-qwen-plus'].asrSnr5.judgePassPct,
        },
      },
      endurance15m: {
        r1DurationSec: r1.scenarioE_endurance.simulatedDurationSec,
        r1SurvivalPct: 100,
        r1LeakedTimersPostBel407: rebench.r1BeforeVsAfter.endurance15mTimers.activeTimersAfterEnd4s.after,
        r2DurationSec: r2.endurance15m.audioDurationSec,
        r2SurvivalPct: 100,
        r2SilentDrops: r2.endurance15m.silentDroppedLines,
        r2HourlyCostDeepSeekUsd: r2.byokHourlyCost.byModel.find((m) => m.id === 'deepseek-v4-flash').estimatedUsdPerHour,
        r2HourlyCostQwenPlusUsd: r2.byokHourlyCost.byModel.find((m) => m.id === 'dashscope-qwen-plus').estimatedUsdPerHour,
      },
    },
    r2ClipLaalSample: r2ClipLaal,
  };
}

function buildM5bSubTable(cascade, liveProbes = {}) {
  const oaiProbe = liveProbes.openaiRealtime || {
    status: 'unreachable-direct-401',
    httpStatus: 401,
    detail: 'Direct api.openai.com returned HTTP 401 (deactivated API key); OpenRouter /api/v1/models lists 0 realtime WebSocket models.',
    probedOn: '2026-12-17',
  };

  return {
    subTableId: 'M5b_realtimeSimulMtAndS2s',
    strictlySeparateFromM5a: true,
    compositeScore: null,
    laggingDefinition: 'Papi et al. (2022) Length-Adaptive Average Lagging (LAAL / StreamLAAL in ms) computed from speech onset; whole-sentence cascade rows also report Source ASR First-Token-On-Screen (firstVisible) and Post-EOS MT pass latency (lat.pass) separately so streaming vs. utterance-final clocks are never conflated.',
    cascadeDerivation: cascade,
    entries: [
      {
        id: 'cascade-subtitles-post-bel408',
        label: 'BelliedMonkey Cascade · Live Subtitles (Post-BEL-408)',
        shortLabel: 'BM Cascade Sub (BEL-408)',
        architecture: 'On-Device Apple SA + MTUtteranceFinalizer + deepseek-v4-flash',
        provenance: 'self-measured',
        ruling: 'shipped-baseline',
        firstSourceTokenOnScreenP50Ms: cascade.r2PostBel408WholeSentenceLaalMs.firstSourceTokenOnScreenP50Ms,
        firstTranslatedOnScreenP50Ms: cascade.r2PostBel408WholeSentenceLaalMs.measuredFirstTranslatedP50Ms,
        postEosMtPassP50Ms: cascade.r2PostBel408WholeSentenceLaalMs.postEosMtPassP50Ms,
        streamLaalMs: {
          r2PostBel408WholeSentenceP50Ms: cascade.r2PostBel408WholeSentenceLaalMs.measuredFirstTranslatedP50Ms,
          r2PreBel408FragmentedP50Ms: cascade.r2PreBel408StreamLaalMs.p50,
          normalizedTurn3sMs: cascade.r2PostBel408WholeSentenceLaalMs.turn3sLaalMs,
          normalizedTurn5sMs: cascade.r2PostBel408WholeSentenceLaalMs.turn5sLaalMs,
          basis: 'Derived from 20 real-human R2 clips (median 8.33s) + BEL-408 re-bench summary',
        },
        qualitySummary: 'R2 E2E Dual-Judge 85.0% (Clean 100% / 15dB 80% / 8dB 60%), 100% entity no-fail, 0 blank flashes, 0 forced cuts',
        longSession10mSurvivalPct: 100,
        longSessionEvidence: '915.88s (15.26m) continuous audio: 0 disconnects, 0 silent drops, 0 forced cuts, SA RTF 0.0237, RSS 59.56 MB',
        hourlyCostUsd: cascade.r1ListenCascade.endurance15m.r2HourlyCostDeepSeekUsd,
        hourlyCostNote: '$0.0555/hr DeepSeek ($0.0244/hr qwen-plus CN, $0.0098/hr qwen3.8-flash); on-device ASR = $0',
        chinaReachable: true,
        audioLeavesDevice: false,
        evidenceDoc: 'docs/qa/experiments/bm-bench-wave2-bugfix-rebench-20261217/REPORT.md',
      },
      {
        id: 'cascade-listen-qwen3.7-plus',
        label: 'BelliedMonkey Cascade · Realtime Listen (qwen3.7-plus Global)',
        shortLabel: 'BM Listen (qwen3.7+)',
        architecture: 'On-Device Apple SA + MTDeviceEmitGate + qwen3.7-plus + AVSpeech ($0)',
        provenance: 'self-measured',
        ruling: 'shipped-global-default',
        firstSourceTokenOnScreenP50Ms: cascade.r1ListenCascade.firstSourceTokenOnScreenP50Ms,
        firstTranslatedOnScreenP50Ms: null,
        postEosMtPassP50Ms: cascade.r1ListenCascade.routes['qwencloud-qwen3.7-plus'].latPassP50Ms,
        physicalIphoneLatPassP50Ms: cascade.r1ListenCascade.routes['qwencloud-qwen3.7-plus'].physicalIphoneLatPassP50Ms,
        e2eSpeechAvSpeechP50Ms: cascade.r1ListenCascade.routes['qwencloud-qwen3.7-plus'].e2eSpeechAvSpeechP50Ms,
        streamLaalMs: {
          normalizedTurn3sMs: cascade.r1ListenCascade.routes['qwencloud-qwen3.7-plus'].turn3sLaalMs,
          normalizedTurn5sMs: cascade.r1ListenCascade.routes['qwencloud-qwen3.7-plus'].turn5sLaalMs,
          basis: 'Whole-turn LAAL = turnDur + SA finalize (845ms P50) + lat.pass (3,069ms P50; physical iPhone 2,644ms)',
        },
        qualitySummary: 'R1 Stage Attr: 100% Gold / 100% Clean / 87.5% 5dB (84.2% ASR repair, 100% entity strict OK); physical iPhone dup 0.00% / drop 0.76%',
        longSession10mSurvivalPct: 100,
        longSessionEvidence: '904s (15m) continuous endurance: 150/150 rows, 0% dup/drop/badCut/echoLeak, 0 leaked timers post-BEL-407',
        hourlyCostUsd: cascade.r1ListenCascade.routes['qwencloud-qwen3.7-plus'].hourlyCostUsdRange[0],
        hourlyCostNote: '$0.0522-$0.0870/hr (180-300 turns/hr w/ $0 SA+AVSpeech); China twin dashscope qwen-plus is $0.0114-$0.0191/hr (CN reachable, lat.pass 2,163ms)',
        chinaReachable: false,
        chinaTwinReachable: true,
        audioLeavesDevice: false,
        evidenceDoc: 'docs/qa/experiments/bm-bench-r1-listen-20261216/REPORT.md',
      },
      {
        id: 'cascade-listen-deepseek-v4-flash',
        label: 'BelliedMonkey Cascade · Realtime Listen (deepseek-v4-flash)',
        shortLabel: 'BM Listen (DeepSeek)',
        architecture: 'On-Device Apple SA + MTDeviceEmitGate + deepseek-v4-flash + AVSpeech ($0)',
        provenance: 'self-measured',
        ruling: 'shipped-byok-fast',
        firstSourceTokenOnScreenP50Ms: cascade.r1ListenCascade.firstSourceTokenOnScreenP50Ms,
        firstTranslatedOnScreenP50Ms: null,
        postEosMtPassP50Ms: cascade.r1ListenCascade.routes['deepseek-v4-flash'].latPassP50Ms,
        e2eSpeechAvSpeechP50Ms: cascade.r1ListenCascade.routes['deepseek-v4-flash'].e2eSpeechAvSpeechP50Ms,
        streamLaalMs: {
          normalizedTurn3sMs: cascade.r1ListenCascade.routes['deepseek-v4-flash'].turn3sLaalMs,
          normalizedTurn5sMs: cascade.r1ListenCascade.routes['deepseek-v4-flash'].turn5sLaalMs,
          basis: 'Whole-turn LAAL = turnDur + SA finalize (845ms P50) + lat.pass (1,155ms P50)',
        },
        qualitySummary: 'R1 Stage Attr: 100% Gold / 75.0% Clean / 62.5% 5dB (57.1% ASR repair, faster 1,578ms E2E speech)',
        longSession10mSurvivalPct: 100,
        longSessionEvidence: '904s (15m) continuous endurance: 150/150 rows, 0% dup/drop/echoLeak, 0 leaked timers post-BEL-407',
        hourlyCostUsd: cascade.r1ListenCascade.routes['deepseek-v4-flash'].hourlyCostUsdRange[0],
        hourlyCostNote: '$0.0240-$0.0400/hr (180-300 turns/hr w/ $0 SA+AVSpeech)',
        chinaReachable: true,
        audioLeavesDevice: false,
        evidenceDoc: 'docs/qa/experiments/bm-bench-r1-listen-20261216/REPORT.md',
      },
      {
        id: 'gemini-4-live-translate',
        label: 'Gemini 4 Live Translate (BEL-340)',
        shortLabel: 'Gemini 4 Live S2S',
        architecture: 'Cloud End-to-End S2S / S2T (Gemini Live API v1beta WebSocket)',
        provenance: 'archival-self-measured',
        ruling: 'rejected',
        firstSourceTokenOnScreenP50Ms: null,
        firstTranslatedOnScreenP50Ms: 1344,
        firstAudioOffsetP90Ms: 1388,
        postEosMtPassP50Ms: null,
        streamLaalMs: {
          archivalFirstAudioStartOffsetP50Ms: 1344,
          basis: 'Archival BEL-340 Core A en->zh (n=12) audio startOffset P50 1,344ms / P90 1,388ms; not apples-to-apples with whole-sentence cascade.',
        },
        qualitySummary: 'ACL en->zh chrF2 31.67 vs research cascade 34.04 (Qwen RT ASR; BLEU 48.91 vs 52.45); FLEURS zh->en (n=60) chrF2 47.05 vs 54.85 (sentence win/loss 17 vs 43, truncations & mistranslations)',
        longSession10mSurvivalPct: 100,
        longSessionEvidence: '2026-12-19 self-correction: prior M5b draft misattributed sister Gemini Transcribe Live 1 (BEL-348) >10m WS 1008 failure to gemini-4-live-translate. BEL-340 had zh->en long-session n=0; follow-up BEL-421 (2026-12-18) measured 10.19m zh->en single-session survival = 100% (0 disconnects, 2nd/1st=0.992, 424 resumption handles; sampled quality 4/8 after alignment fix, 2/8 raw).',
        hourlyCostUsd: 2.21,
        hourlyCostProvenance: 'self-measured',
        hourlyCostNote: '2026-12-19 self-correction: BEL-421 (2026-12-18) self-measured exact linear 25 in + 25 out audio tok/s ($3.50/$21.00 per 1M) = $2.205/hr (25-200x cascade), superseding the earlier ~$1.51/hr vendor estimate.',
        chinaReachable: false,
        audioLeavesDevice: true,
        evidenceDoc: 'models/gemini-4-live-translate.md',
      },
      {
        id: 'openai-realtime',
        label: 'OpenAI Realtime (gpt-realtime / gpt-4o-realtime-preview)',
        shortLabel: 'OpenAI Realtime S2S',
        architecture: 'Cloud End-to-End S2S (WebSocket / WebRTC Realtime API)',
        provenance: 'unreachable',
        pricingProvenance: 'vendor-reported',
        ruling: 'unreachable-not-evaluated',
        liveProbe: oaiProbe,
        firstSourceTokenOnScreenP50Ms: null,
        firstTranslatedOnScreenP50Ms: null,
        postEosMtPassP50Ms: null,
        streamLaalMs: {
          basis: 'Unmeasured (direct API key HTTP 401 deactivated; OpenRouter has 0 realtime WebSocket models). Zero fabricated scores.',
        },
        qualitySummary: null,
        longSession10mSurvivalPct: null,
        longSessionEvidence: 'Unmeasured by us; vendor docs specify hard session lifetime cap (30-60 min max per WebSocket session).',
        hourlyCostUsd: 3.45,
        hourlyCostProvenance: 'vendor-reported',
        hourlyCostNote: 'Vendor-reported list rates: gpt-realtime $32/1M audio-in & $64/1M audio-out (mini: $10/$20); 1h conversational audio (~600 audio tok/min in [$1.15] + ~36k audio tok out [$2.30]) ≈ $3.45/hr (mini ≈ $1.08/hr). Zero self-measured quality scores.',
        chinaReachable: false,
        audioLeavesDevice: true,
        evidenceDoc: 'docs/qa/experiments/bm-bench-m5-simul-20261217/REPORT.md',
      },
      {
        id: 'hy-simulmt-bel91-anchor',
        label: 'Hy-SimulMT / Hy-MT2 1.8B Cascade Anchor (BEL-91 / BEL-256)',
        shortLabel: 'Hy-MT2 / SimulMT',
        architecture: 'On-Device 1.8B MT (BEL-91 same-SA cascade swap; true streaming audio Hy-SimulMT unmeasured)',
        provenance: 'archival-self-measured',
        ruling: 'rejected',
        firstSourceTokenOnScreenP50Ms: null,
        firstTranslatedOnScreenP50Ms: null,
        postEosMtPassP50Ms: null,
        streamLaalMs: {
          archivalCascadeSegmentLaalMs: 5250,
          baselineQwenPlusSegmentLaalMs: 5130,
          basis: 'Archival BEL-91 FLEURS (n=13/dir) same-SA swap: Hy-MT2 cascade-segment-LAAL 5.25s vs qwen-plus 5.13s (note: cascade MT swap != end-to-end streaming Hy-SimulMT).',
        },
        qualitySummary: 'BEL-91 GEMBA 65.19 vs qwen-plus 76.42 / COMET 83.45 vs 85.04; BEL-256 human blind 3 vs 10 loss vs qwen3.7-plus',
        longSession10mSurvivalPct: null,
        longSessionEvidence: 'On-device GGUF has no cloud session timeout, but >10m streaming thermal/memory endurance not run after quality rejection.',
        hourlyCostUsd: 0,
        hourlyCostNote: '$0/hr on-device inference (~440 MB 4-bit GGUF, vendor-reported); rejected on quality gap.',
        chinaReachable: true,
        audioLeavesDevice: false,
        evidenceDoc: 'models/hy-mt2-1.8b.md',
      },
      {
        id: 'confucius4-t3po',
        label: 'Confucius4-T3PO (14B Append-Only SimulMT)',
        shortLabel: 'Confucius4-T3PO 14B',
        architecture: 'Self-Hosted 14B Text SimulMT (READ/WRITE append-only KV-cache; requires separate streaming ASR)',
        provenance: 'vendor-reported',
        ruling: 'spike',
        firstSourceTokenOnScreenP50Ms: null,
        firstTranslatedOnScreenP50Ms: null,
        postEosMtPassP50Ms: null,
        streamLaalMs: {
          basis: 'Not yet self-measured (status: spike). Vendor reports low/native/high latency modes; requires GPU self-hosting & transport-format domain-design review.',
        },
        qualitySummary: 'Not self-measured; vendor reports Pareto RL COMET-word-CW figures only (no numeric table). Append-only design targets caption rewrite flicker.',
        longSession10mSurvivalPct: null,
        longSessionEvidence: 'Not self-measured; requires self-hosted 14B GPU server (weight license unverified; Apache-2.0 covers code only).',
        hourlyCostUsd: null,
        hourlyCostNote: 'Self-hosted 14B GPU (cannot run on iPhone/iPad; server hosting requires AGENTS.md Rules 4/8/11 compliance).',
        chinaReachable: true,
        audioLeavesDevice: false,
        evidenceDoc: 'models/confucius4-t3po.md',
      },
    ],
    catalogWatchlist: liveProbes.dashscopeLiveTranslateModels || [
      'qwen3-livetranslate-flash',
      'qwen3.5-livetranslate-flash-realtime',
      'qwen3.8-livetranslate-flash-realtime',
    ],
  };
}

// ─── Dry-Run & Live Execution Engine ────────────────────────────────────────

function buildDryRunPlan(opts = {}, rootDir = ROOT) {
  const mode = String(opts.mode || 'all').toLowerCase();
  const capUsd = typeof opts.capUsd === 'number' && Number.isFinite(opts.capUsd) ? opts.capUsd : DEFAULT_BUDGET_CAP_USD;
  const ds = loadDataset(path.join(rootDir, 'eval', 'bench', 'datasets', 'model-simul-v1.json'));
  const dsErrs = verifyDataset(ds);
  if (dsErrs.length) throw new Error(`model-simul-v1 dataset invalid: ${dsErrs.join('; ')}`);

  let candidates = M5A_LIVE_CANDIDATES;
  let singleCandidate = null;
  if (opts.candidate) {
    singleCandidate = parseCandidateSpec(opts.candidate, {
      mode: mode === 'all' ? 'mt' : mode,
      endpoint: opts.endpoint,
      flavor: opts.flavor,
      apiKey: opts.apiKey,
    });
    candidates = mode === 's2s' ? [] : [singleCandidate];
  } else if (mode === 's2s') {
    candidates = [];
  }

  // Verify sample request shaping offline for every M5a candidate with dummy non-grant key
  const shapedSamples = [];
  let estTransUsd = 0;
  let estJudgeUsd = 0;
  const judgeARate = M5_LIST_PRICE_PER_M[JUDGE_MODELS['judge-a']];
  const judgeBRate = M5_LIST_PRICE_PER_M[JUDGE_MODELS['judge-b']];

  for (const c of candidates) {
    const sampleItem = ds.items.find((x) => x.targetLang === 'zh-TW') || ds.items[0];
    const req = buildM5aRequest(c, sampleItem, c.format === 'google' ? '' : 'byok-dry-run-placeholder');
    shapedSamples.push({
      id: c.id,
      provider: c.provider,
      model: c.model,
      format: c.format,
      endpoint: c.url,
      method: req.method,
      capsRow: req.caps && req.caps.id,
      bodyKeys: req.body ? Object.keys(req.body) : [],
    });
    const rate = M5_LIST_PRICE_PER_M[c.model] || { in: 0.30, out: 0.90 };
    estTransUsd += (ds.itemCount * (95 * rate.in + 55 * rate.out)) / 1e6;
    estJudgeUsd += ds.itemCount * ((340 * judgeARate.in + 115 * judgeARate.out) / 1e6);
    estJudgeUsd += ds.itemCount * ((340 * judgeBRate.in + 115 * judgeBRate.out) / 1e6);
  }

  const cascadePreview = deriveM5bCascade(rootDir);

  return {
    ok: true,
    mode: 'dry-run',
    requestedMode: mode,
    schema: 'belliedmonkey.bm-bench-model-simul.v1',
    linear: 'BEL-395',
    compositeScore: null,
    semanticHumanReview: 0,
    qualityPass: false,
    freeCreditSpendUsd: 0,
    budgetCapUsd: capUsd,
    silentExecution: true,
    dataset: {
      id: ds.id,
      itemCount: ds.itemCount,
      itemsSha256: ds.itemsSha256,
      pairDistribution: ds.pairDistribution,
    },
    candidateFastTrack: singleCandidate ? {
      candidateArg: singleCandidate.candidateArg,
      id: singleCandidate.id,
      provider: singleCandidate.provider,
      model: singleCandidate.model,
      format: singleCandidate.format,
      endpoint: singleCandidate.url,
    } : null,
    m5aPlan: {
      liveCandidates: candidates.length,
      archivalControls: singleCandidate ? 0 : M5A_ARCHIVAL_CONTROLS.length,
      translationCalls: candidates.length * ds.itemCount,
      dualJudgeCallsMax: candidates.length * ds.itemCount * 2,
      shapedSamples,
    },
    m5bPlan: {
      included: mode === 's2s' || mode === 'all',
      r2ClipCount: cascadePreview.r2ClipCount,
      r2PreBel408StreamLaalP50Ms: cascadePreview.r2PreBel408StreamLaalMs.p50,
      r2PostBel408FirstTranslatedP50Ms: cascadePreview.r2PostBel408WholeSentenceLaalMs.measuredFirstTranslatedP50Ms,
      r1ListenTurn3sLaalMs: {
        deepseek: cascadePreview.r1ListenCascade.routes['deepseek-v4-flash'].turn3sLaalMs,
        qwen37Plus: cascadePreview.r1ListenCascade.routes['qwencloud-qwen3.7-plus'].turn3sLaalMs,
      },
    },
    estimatedCostUsd: {
      translationsUsd: round6(estTransUsd),
      judgesUsd: round6(estJudgeUsd),
      totalUsd: round6(estTransUsd + estJudgeUsd),
      withinCap: (estTransUsd + estJudgeUsd) <= capUsd,
    },
  };
}

function sumCacheSpendUsd(cacheDir) {
  let translationUsd = 0;
  let judgeUsd = 0;
  let probeUsd = 0;
  const walk = (dir, acc) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full, acc);
      else if (ent.name.endsWith('.json')) {
        const d = readJsonSafe(full);
        if (d && typeof d.costUsd === 'number' && !d.reusedFrom) acc(d.costUsd);
      }
    }
  };
  walk(path.join(cacheDir, 'translations'), (c) => { translationUsd += c; });
  walk(path.join(cacheDir, 'judges'), (c) => { judgeUsd += c; });
  walk(path.join(cacheDir, 'probes'), (c) => { probeUsd += c; });
  return {
    translationUsd: round6(translationUsd),
    judgeUsd: round6(judgeUsd),
    probeUsd: round6(probeUsd),
    totalUsd: round6(translationUsd + judgeUsd + probeUsd),
    freeCreditUsd: 0,
  };
}

function resolveCandidateApiKey(candidate, keys, apiKeyEnv = '') {
  if (candidate.format === 'google') return '';
  if (apiKeyEnv && process.env[apiKeyEnv]) {
    Byok.assertNotFreeCredit(process.env[apiKeyEnv], candidate.url, candidate.provider);
    return process.env[apiKeyEnv];
  }
  const slot = candidate.keySlot;
  const fallback = candidate.keyFallbackSlot;
  if (/grant/i.test(String(slot || '')) || /grant/i.test(String(fallback || ''))) {
    throw new Error('FREE_CREDIT_FORBIDDEN: grant key slots are strictly forbidden');
  }
  const k = (slot && keys[slot]) || (fallback && keys[fallback]) || '';
  if (!k) throw new Error(`Missing BYOK key in slot "${slot}" for candidate ${candidate.id}`);
  Byok.assertNotFreeCredit(k, candidate.url, candidate.provider);
  return k;
}

async function runProtocolProbes(keys, cacheDir) {
  const probeFile = path.join(cacheDir, 'probes', 'protocol-probes.json');
  const existing = readJsonSafe(probeFile);
  if (existing && existing.completed === true) return existing;

  const probes = {
    completed: true,
    probedOn: new Date().toISOString().slice(0, 10),
    costUsd: 0,
    qwenMtUniCompatMode: null,
    qwenMtUniZhTwSilentEcho: null,
    arkBareAlias: null,
    arkChatCompletions: null,
    arkZhTwCode: null,
    googleLongTextProbe: null,
    openaiRealtime: null,
    dashscopeLiveTranslateModels: [],
  };

  // 1. DashScope CN catalog discovery + qwen-mt-uni compatible-mode probe
  const dsKey = keys.key_chat_qwen_mt_china || keys.key_chat_qwen_china;
  if (dsKey) {
    Byok.assertNotFreeCredit(dsKey, 'https://dashscope.aliyuncs.com/compatible-mode/v1/models', 'qwen_mt');
    const catRes = await fetch('https://dashscope.aliyuncs.com/compatible-mode/v1/models', {
      headers: { Authorization: 'Bearer ' + dsKey },
    }).then(async (r) => ({ status: r.status, txt: await r.text() })).catch((e) => ({ status: 0, txt: String(e.message) }));
    if (catRes.status === 200) {
      try {
        const list = (JSON.parse(catRes.txt).data || []).map((x) => x.id);
        probes.dashscopeMtCatalog = list.filter((id) => /^qwen-mt/i.test(id)).sort();
        probes.dashscopeLiveTranslateModels = list.filter((id) => /livetranslate/i.test(id)).sort();
      } catch (_) {}
    }

    Byok.assertNotFreeCredit(dsKey, DASHSCOPE_COMPAT_URL, 'qwen_mt');
    const uniCompat = await Byok.postJsonWithRetry(
      DASHSCOPE_COMPAT_URL,
      { 'Content-Type': 'application/json', Authorization: 'Bearer ' + dsKey },
      {
        model: 'qwen-mt-uni',
        messages: [{ role: 'user', content: 'The server ran out of memory.' }],
        translation_options: { source_lang: 'auto', target_lang: 'zh' },
        max_tokens: 64,
      },
      { timeoutMs: 20000, maxRetries: 0 }
    );
    probes.qwenMtUniCompatMode = {
      endpoint: DASHSCOPE_COMPAT_URL,
      httpStatus: uniCompat.status,
      ok: uniCompat.ok,
      latencyMs: uniCompat.latencyMs,
      serverMessage: uniCompat.error || 'HTTP 200',
    };
  }

  // 2. Volcengine Ark protocol probes (bare alias, /chat/completions, target_language: 'zh-TW')
  const arkKey = keys.key_chat_ark;
  if (arkKey) {
    const postArk = async (url, body) => {
      Byok.assertNotFreeCredit(arkKey, url, 'ark');
      const r = await Byok.postJsonWithRetry(
        url,
        { 'Content-Type': 'application/json', Authorization: 'Bearer ' + arkKey },
        body,
        { timeoutMs: 20000, maxRetries: 0 }
      );
      return { endpoint: url, httpStatus: r.status, ok: r.ok, latencyMs: r.latencyMs, serverMessage: r.error || 'HTTP 200' };
    };
    probes.arkBareAlias = await postArk(ARK_RESPONSES_URL, {
      model: 'doubao-seed-translation',
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'Hello.', translation_options: { target_language: 'zh' } }] }],
    });
    probes.arkChatCompletions = await postArk(ARK_CHAT_URL, {
      model: 'doubao-seed-translation-250915',
      messages: [{ role: 'user', content: 'Hello.' }],
    });
    probes.arkZhTwCode = await postArk(ARK_RESPONSES_URL, {
      model: 'doubao-seed-translation-250915',
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'Hello.', translation_options: { target_language: 'zh-TW' } }] }],
    });
  }

  // 3. Google Web Translate long-text GET URI ceiling probe ($0.00)
  const samplePara = 'BelliedMonkey Translator keeps the free path independent of our servers. ';
  const q2000 = samplePara.repeat(28).slice(0, 2000);
  const q6000 = samplePara.repeat(85).slice(0, 6000);
  const q16000 = samplePara.repeat(230).slice(0, 16000);
  const g2000 = await getJsonWithRetry(`${GOOGLE_WEB_TRANSLATE_BASE}?client=gtx&sl=auto&tl=zh-CN&dt=t&q=${encodeURIComponent(q2000)}`, { maxRetries: 0 });
  const g6000 = await getJsonWithRetry(`${GOOGLE_WEB_TRANSLATE_BASE}?client=gtx&sl=auto&tl=zh-CN&dt=t&q=${encodeURIComponent(q6000)}`, { maxRetries: 0 });
  const g16000 = await getJsonWithRetry(`${GOOGLE_WEB_TRANSLATE_BASE}?client=gtx&sl=auto&tl=zh-CN&dt=t&q=${encodeURIComponent(q16000)}`, { maxRetries: 0 });
  probes.googleLongTextProbe = {
    chars2000: {
      httpStatus: g2000.status,
      ok: g2000.ok,
      latencyMs: g2000.latencyMs,
      outChars: g2000.ok ? extractM5aOutputAndUsage('google', g2000.json).text.length : 0,
      error: g2000.error || null,
    },
    chars6000: {
      httpStatus: g6000.status,
      ok: g6000.ok,
      latencyMs: g6000.latencyMs,
      outChars: g6000.ok ? extractM5aOutputAndUsage('google', g6000.json).text.length : 0,
      error: g6000.error || null,
    },
    chars16000: {
      httpStatus: g16000.status,
      ok: g16000.ok,
      latencyMs: g16000.latencyMs,
      outChars: g16000.ok ? extractM5aOutputAndUsage('google', g16000.json).text.length : 0,
      error: g16000.error || null,
    },
  };

  // 4. OpenAI Realtime reachability probe (Direct OpenAI /v1/models & /v1/realtime/client_secrets + OpenRouter catalog)
  const oaiKey = keys.key_chat_openai;
  let oaiStatus = 0;
  let oaiMsg = 'no key_chat_openai slot';
  let oaiRealtimeSecretStatus = 0;
  if (oaiKey) {
    Byok.assertNotFreeCredit(oaiKey, 'https://api.openai.com/v1/models', 'openai');
    const modelsRes = await fetch('https://api.openai.com/v1/models', {
      headers: { Authorization: 'Bearer ' + oaiKey },
    }).then(async (r) => ({ status: r.status, txt: await r.text() })).catch((e) => ({ status: 0, txt: String(e.message) }));
    oaiStatus = modelsRes.status;
    oaiMsg = `HTTP ${modelsRes.status}: ${modelsRes.txt.slice(0, 220).replace(/\s+/g, ' ')}`;

    Byok.assertNotFreeCredit(oaiKey, 'https://api.openai.com/v1/realtime/client_secrets', 'openai');
    const secRes = await Byok.postJsonWithRetry(
      'https://api.openai.com/v1/realtime/client_secrets',
      { 'Content-Type': 'application/json', Authorization: 'Bearer ' + oaiKey },
      { session: { type: 'realtime', model: 'gpt-realtime' } },
      { timeoutMs: 20000, maxRetries: 0 }
    );
    oaiRealtimeSecretStatus = secRes.status;
  }
  const orCat = await getJsonWithRetry('https://openrouter.ai/api/v1/models', { maxRetries: 1 });
  const orRealtimeCount = orCat.ok && Array.isArray(orCat.json && orCat.json.data)
    ? orCat.json.data.filter((x) => /realtime/i.test(String(x.id || ''))).length
    : null;
  probes.openaiRealtime = {
    status: oaiStatus === 401 ? 'unreachable-direct-401' : (oaiStatus === 200 ? 'reachable' : `unreachable-http-${oaiStatus}`),
    httpStatus: oaiStatus,
    realtimeClientSecretsHttpStatus: oaiRealtimeSecretStatus,
    serverMessage: oaiMsg,
    openRouterRealtimeModelsCount: orRealtimeCount,
    probedOn: probes.probedOn,
  };

  writeJsonAtomic(probeFile, probes);
  return probes;
}

async function runTranslations({ candidates, ds, keys, cacheDir, capUsd, concurrency = 3, apiKeyEnv = '' }) {
  const tasks = [];
  for (const c of candidates) {
    for (const item of ds.items) {
      tasks.push({ candidate: c, item });
    }
  }
  let capHit = false;
  let executed = 0;
  let cached = 0;

  await Byok.runPool(tasks, concurrency, async ({ candidate, item }) => {
    const outPath = path.join(cacheDir, 'translations', candidate.id, `${item.id}.json`);
    const prev = readJsonSafe(outPath);
    if (prev && prev.itemSha256 === item.sourceSha256 && prev.ok === true) {
      cached++;
      return;
    }
    const spend = sumCacheSpendUsd(cacheDir);
    if (spend.totalUsd >= capUsd) {
      capHit = true;
      return;
    }

    const apiKey = resolveCandidateApiKey(candidate, keys, apiKeyEnv);
    const req = buildM5aRequest(candidate, item, apiKey);

    let res;
    if (req.method === 'GET') {
      // Gentle pacing for Google Web Translate to avoid 429 burst blocking
      await new Promise((r) => setTimeout(r, 150));
      res = await getJsonWithRetry(req.url, { timeoutMs: 20000, maxRetries: 2 });
    } else {
      res = await Byok.postJsonWithRetry(req.url, req.headers, req.body, { timeoutMs: 45000, maxRetries: 2 });
    }

    let text = '';
    let usage = { promptTokens: 0, completionTokens: 0, reasoningTokens: 0, reportedCostUsd: null, finishReason: null };
    let cost = { costUsd: 0, costSource: 'unknown' };
    if (res.ok) {
      const ex = extractM5aOutputAndUsage(candidate.format, res.json);
      text = ex.text;
      usage = ex.usage;
      cost = estimateM5CostUsd(candidate.model, usage);
    }

    const ec = text
      ? EntityCheck.checkPair({
        source: item.authoritativeSource,
        translation: text,
        targetLang: item.targetLang,
        glossary: item.glossary,
      })
      : { status: 'fail', missingNumbers: ['empty'], missingTerms: [], infoNames: [], checked: { numbers: 0, terms: 0 } };

    const echo = detectSourceEcho(item.authoritativeSource, text, item.targetLang);
    const zhTw = checkZhTwPurity(text, item);

    writeJsonAtomic(outPath, {
      candidateId: candidate.id,
      model: candidate.model,
      provider: candidate.provider,
      format: candidate.format,
      itemId: item.id,
      pair: item.pair,
      pairGroup: item.pairGroup,
      sourceLang: item.sourceLang,
      targetLang: item.targetLang,
      itemSha256: item.sourceSha256,
      ok: res.ok && !!text,
      httpStatus: res.status,
      error: res.ok ? (text ? null : 'empty_output') : res.error,
      latencyMs: res.latencyMs,
      translation: text,
      translationSha256: text ? sha256(text) : null,
      echo,
      entityCheck: ec,
      zhTwPurity: zhTw,
      usage,
      costUsd: cost.costUsd,
      costSource: cost.costSource,
      recordedAt: new Date().toISOString(),
    });
    executed++;
  });

  return { executed, cached, capHit, spend: sumCacheSpendUsd(cacheDir) };
}

async function runJudges({ candidates, ds, keys, cacheDir, capUsd, concurrency = 4 }) {
  const orKey = keys.key_chat_custom_chat;
  if (!orKey) throw new Error('Missing BYOK OpenRouter key (key_chat_custom_chat) for dual blind judges');
  Byok.assertNotFreeCredit(orKey, OPENROUTER_URL, 'openrouter');

  const itemById = new Map(ds.items.map((x) => [x.id, x]));
  const uniquePairs = new Map();

  for (const c of candidates) {
    for (const item of ds.items) {
      const rec = readJsonSafe(path.join(cacheDir, 'translations', c.id, `${item.id}.json`));
      if (!rec || !rec.ok || !rec.translation) continue;
      const dedupHash = sha256(`${item.id}::${rec.translation}`);
      if (!uniquePairs.has(dedupHash)) {
        uniquePairs.set(dedupHash, {
          dedupHash,
          item,
          translation: rec.translation,
        });
      }
    }
  }

  const tasks = [];
  for (const entry of uniquePairs.values()) {
    for (const [judgeId, judgeModel] of Object.entries(JUDGE_MODELS)) {
      tasks.push({ entry, judgeId, judgeModel });
    }
  }

  let executed = 0;
  let cached = 0;
  let capHit = false;

  await Byok.runPool(tasks, concurrency, async ({ entry, judgeId, judgeModel }) => {
    const outPath = path.join(cacheDir, 'judges', judgeId, `${entry.dedupHash}.json`);
    const prev = readJsonSafe(outPath);
    if (prev && prev.ok && prev.parsed) {
      cached++;
      return;
    }
    const spend = sumCacheSpendUsd(cacheDir);
    if (spend.totalUsd >= capUsd) {
      capHit = true;
      return;
    }

    const prompt = buildMultilangJudgePrompt(
      entry.item.sourceLang,
      entry.item.targetLang,
      entry.item.authoritativeSource,
      entry.translation
    );
    Byok.assertNotFreeCredit(orKey, OPENROUTER_URL, 'openrouter');
    const res = await Byok.postJsonWithRetry(
      OPENROUTER_URL,
      {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + orKey,
      },
      {
        model: judgeModel,
        temperature: 0,
        max_tokens: 800,
        messages: [{ role: 'user', content: prompt }],
      },
      { timeoutMs: 45000, maxRetries: 2 }
    );

    const raw = res.ok ? ModelMt.extractResponseText('chat-compat', res.json) : '';
    const parsed = raw ? ModelMt.parseJudgeJson(raw) : null;
    const usage = res.ok ? ModelMt.extractUsage('chat-compat', res.json) : {};
    const cost = estimateM5CostUsd(judgeModel, usage);

    writeJsonAtomic(outPath, {
      judgeId,
      judgeModel,
      promptVersion: JUDGE_PROMPT_VERSION,
      itemId: entry.item.id,
      dedupHash: entry.dedupHash,
      ok: Boolean(res.ok && parsed),
      httpStatus: res.status,
      error: res.ok ? (parsed ? null : `invalid_judge_json: ${raw.slice(0, 120)}`) : res.error,
      latencyMs: res.latencyMs,
      parsed,
      usage,
      costUsd: cost.costUsd,
      costSource: cost.costSource,
      recordedAt: new Date().toISOString(),
    });
    executed++;
  });

  return { executed, cached, capHit, uniqueEvaluated: uniquePairs.size, spend: sumCacheSpendUsd(cacheDir) };
}

// ─── Aggregation into bench/results/models/model-simul-v1.json ──────────────

function aggregateModelRow(candidate, ds, cacheDir) {
  const pairGroups = ['en->zh-CN', 'zh-CN->en', 'en->zh-TW', 'ja->zh-CN', 'ko->zh-CN', 'de/fr->zh-CN'];
  const byPair = {};
  for (const g of pairGroups) {
    byPair[g] = { items: 0, ok: 0, judged: 0, passCount: 0, passPct: null, entityStrictOk: 0, entityNoFail: 0, echoCount: 0 };
  }

  const itemResults = [];
  const latencies = [];
  let callsOk = 0;
  let totalSourceChars = 0;
  let totalCostUsd = 0;
  let promptTokensTotal = 0;
  let completionTokensTotal = 0;
  let reasoningTokensTotal = 0;
  let entityStrictOk = 0;
  let entityNoFail = 0;
  let echoCount = 0;
  let judgeAgreeCount = 0;
  let judgeBothCount = 0;
  let zhTwScriptPureCount = 0;
  let zhTwLexicalPureCount = 0;
  let zhTwStrictPassCount = 0;
  let zhTwTermsMatched = 0;
  let zhTwTermsTotal = 0;
  let zhTwItemCount = 0;
  const zhTwSimplifiedCharsAll = new Set();
  const zhTwMainlandLeaksAll = new Set();

  for (const item of ds.items) {
    const rec = readJsonSafe(path.join(cacheDir, 'translations', candidate.id, `${item.id}.json`));
    const pg = byPair[item.pairGroup];
    pg.items++;

    if (!rec || !rec.ok) {
      itemResults.push({
        itemId: item.id,
        pair: item.pair,
        pairGroup: item.pairGroup,
        ok: false,
        httpStatus: rec ? rec.httpStatus : 0,
        error: rec ? rec.error : 'missing',
        judgeComplete: false,
        judgePass: false,
      });
      continue;
    }

    callsOk++;
    latencies.push(rec.latencyMs);
    totalSourceChars += item.authoritativeSource.length;
    totalCostUsd += Number(rec.costUsd || 0);
    promptTokensTotal += Number((rec.usage && rec.usage.promptTokens) || 0);
    completionTokensTotal += Number((rec.usage && rec.usage.completionTokens) || 0);
    reasoningTokensTotal += Number((rec.usage && rec.usage.reasoningTokens) || 0);
    pg.ok++;

    const ec = EntityCheck.checkPair({
      source: item.authoritativeSource,
      translation: rec.translation,
      targetLang: item.targetLang,
      glossary: item.glossary,
    });
    const isEcho = detectSourceEcho(item.authoritativeSource, rec.translation, item.targetLang);
    if (isEcho) {
      echoCount++;
      pg.echoCount++;
    }
    if (!isEcho && ec.status === 'ok') {
      entityStrictOk++;
      pg.entityStrictOk++;
    }
    if (!isEcho && ec.status !== 'fail') {
      entityNoFail++;
      pg.entityNoFail++;
    }

    const zhTw = checkZhTwPurity(rec.translation, item);
    if (zhTw.applicable) {
      zhTwItemCount++;
      if (zhTw.scriptPure) zhTwScriptPureCount++;
      if (zhTw.lexicalPure) zhTwLexicalPureCount++;
      if (zhTw.strictPass) zhTwStrictPassCount++;
      zhTwTermsMatched += zhTw.expectedTwTermsMatched.length;
      zhTwTermsTotal += zhTw.expectedTwTermsTotal;
      for (const ch of zhTw.simplifiedCharsFound) zhTwSimplifiedCharsAll.add(ch);
      for (const lk of zhTw.mainlandLeaksFound) zhTwMainlandLeaksAll.add(lk);
    }

    const dedupHash = sha256(`${item.id}::${rec.translation}`);
    const ja = readJsonSafe(path.join(cacheDir, 'judges', 'judge-a', `${dedupHash}.json`));
    const jb = readJsonSafe(path.join(cacheDir, 'judges', 'judge-b', `${dedupHash}.json`));
    const verdict = ReproAgg.judgeSample({
      'judge-a': ja && ja.parsed,
      'judge-b': jb && jb.parsed,
    });

    if (verdict.complete) {
      judgeBothCount++;
      const aPass = !(verdict.failed && verdict.failed['judge-a']);
      const bPass = !(verdict.failed && verdict.failed['judge-b']);
      if (aPass === bPass) judgeAgreeCount++;
      pg.judged++;
      if (verdict.pass) pg.passCount++;
    }

    itemResults.push({
      itemId: item.id,
      pair: item.pair,
      pairGroup: item.pairGroup,
      ok: true,
      latencyMs: rec.latencyMs,
      echo: isEcho,
      entityStatus: isEcho ? 'fail' : ec.status,
      missingNumbers: ec.missingNumbers,
      missingTerms: ec.missingTerms,
      zhTwPurity: zhTw.applicable ? zhTw : undefined,
      judgeComplete: verdict.complete,
      judgePass: verdict.pass,
      judgeFailed: verdict.failed,
      translationExcerpt: rec.translation.slice(0, 140),
    });
  }

  for (const g of pairGroups) {
    const pg = byPair[g];
    pg.passPct = pg.judged ? round2((pg.passCount / pg.judged) * 100) : null;
  }

  const judgedItems = itemResults.filter((x) => x.judgeComplete);
  const judgePassCount = judgedItems.filter((x) => x.judgePass).length;
  const judgePassPct = judgedItems.length ? round2((judgePassCount / judgedItems.length) * 100) : null;
  const sortedLat = latencies.slice().sort((a, b) => a - b);
  const usdPer10kChars = totalSourceChars > 0 ? round6((totalCostUsd / totalSourceChars) * 10000) : 0;

  return {
    id: candidate.id,
    label: candidate.label,
    shortLabel: candidate.shortLabel,
    category: candidate.category,
    provider: candidate.provider,
    model: candidate.model,
    format: candidate.format,
    flavor: candidate.flavor,
    provenance: 'self-measured',
    chinaReachable: candidate.chinaReachable,
    supportsCustomPrompt: candidate.supportsCustomPrompt,
    supportsAsrRepair: candidate.supportsAsrRepair,
    shippedRole: candidate.shippedRole,
    callsTotal: ds.itemCount,
    callsOk,
    echoCount,
    overall: {
      judged: judgedItems.length,
      passCount: judgePassCount,
      judgePassPct,
      judgeAgreementPct: judgeBothCount ? round2((judgeAgreeCount / judgeBothCount) * 100) : null,
      entityStrictOkCount: entityStrictOk,
      entityStrictOkPct: round2((entityStrictOk / ds.itemCount) * 100),
      entityNoFailCount: entityNoFail,
      entityNoFailPct: round2((entityNoFail / ds.itemCount) * 100),
    },
    zhTwGate: {
      itemCount: zhTwItemCount,
      scriptPureCount: zhTwScriptPureCount,
      scriptPurePct: zhTwItemCount ? round2((zhTwScriptPureCount / zhTwItemCount) * 100) : null,
      lexicalPureCount: zhTwLexicalPureCount,
      lexicalPurePct: zhTwItemCount ? round2((zhTwLexicalPureCount / zhTwItemCount) * 100) : null,
      strictPassCount: zhTwStrictPassCount,
      strictPassPct: zhTwItemCount ? round2((zhTwStrictPassCount / zhTwItemCount) * 100) : null,
      twTermsMatched: zhTwTermsMatched,
      twTermsTotal: zhTwTermsTotal,
      twTermHitPct: zhTwTermsTotal ? round2((zhTwTermsMatched / zhTwTermsTotal) * 100) : null,
      simplifiedCharsLeaked: [...zhTwSimplifiedCharsAll],
      mainlandLexicalLeaks: [...zhTwMainlandLeaksAll].sort(),
    },
    latencyMs: {
      n: sortedLat.length,
      p50: Byok.percentile(sortedLat, 0.5),
      p90: Byok.percentile(sortedLat, 0.9),
      min: sortedLat.length ? sortedLat[0] : null,
      max: sortedLat.length ? sortedLat[sortedLat.length - 1] : null,
      mean: sortedLat.length ? Math.round(sortedLat.reduce((a, b) => a + b, 0) / sortedLat.length) : null,
    },
    cost: {
      totalUsd: round6(totalCostUsd),
      usdPer10kChars,
      promptTokens: promptTokensTotal,
      completionTokens: completionTokensTotal,
      reasoningTokens: reasoningTokensTotal,
      sourceChars: totalSourceChars,
      costSource: candidate.format === 'google' ? 'free-zero' : 'list-price-estimate',
    },
    byPairGroup: byPair,
    itemResults,
  };
}

function aggregateLedger(rootDir = ROOT) {
  const ds = loadDataset(path.join(rootDir, 'eval', 'bench', 'datasets', 'model-simul-v1.json'));
  const dsErrs = verifyDataset(ds);
  if (dsErrs.length) throw new Error(`dataset invalid: ${dsErrs.join('; ')}`);

  const cacheDir = cacheDirPath();
  const spend = sumCacheSpendUsd(cacheDir);
  const probes = readJsonSafe(path.join(cacheDir, 'probes', 'protocol-probes.json')) || {};
  const m5aLiveModels = M5A_LIVE_CANDIDATES.map((c) => aggregateModelRow(c, ds, cacheDir));
  const cascade = deriveM5bCascade(rootDir);
  const m5b = buildM5bSubTable(cascade, probes);

  const ledger = {
    schema: 'belliedmonkey.bm-bench-model-simul.v1',
    suite: 'BM-Model',
    subSuite: 'M5_dedicatedMtAndSimulS2s',
    linear: 'BEL-395',
    wave: 'bm-bench-v2-wave3',
    generatedOn: '2026-12-17',
    provenance: 'self-measured',
    subTablesStrictlySeparated: true,
    compositeScore: null,
    semanticHumanReview: 0,
    qualityPass: false,
    silentExecution: true,
    freeCreditSpendUsd: 0,
    budgetCapUsd: DEFAULT_BUDGET_CAP_USD,
    costUsd: spend.totalUsd,
    costLedgerUsd: {
      capUsd: DEFAULT_BUDGET_CAP_USD,
      translationUsd: spend.translationUsd,
      judgeUsd: spend.judgeUsd,
      probeUsd: spend.probeUsd,
      totalUsd: spend.totalUsd,
      freeCreditUsd: 0,
      withinCap: spend.totalUsd <= DEFAULT_BUDGET_CAP_USD,
    },
    hostPlatform: {
      os: process.platform,
      arch: process.arch,
      node: process.version,
    },
    dataset: {
      id: ds.id,
      track: ds.track,
      license: ds.license.spdx,
      itemCount: ds.itemCount,
      itemsSha256: ds.itemsSha256,
      pairDistribution: ds.pairDistribution,
      datasetRef: 'eval/bench/datasets/model-simul-v1.json',
    },
    protocol: {
      judges: JUDGE_MODELS,
      judgePromptVersion: JUDGE_PROMPT_VERSION,
      judgePromptSkeletonSha256: judgePromptSkeletonSha256(),
      zhTwSimplifiedCharSetSize: SIMPLIFIED_ONLY_CHARS.size,
      zhTwGlobalMainlandLeakTerms: GLOBAL_MAINLAND_LEXICAL_LEAKS.length,
      fastTrackCommand: 'npm run bench:simul -- --mode mt --dry-run --candidate <provider:model>',
    },
    m5a_dedicatedTextMt: {
      subTableId: 'M5a_dedicatedTextMt',
      strictlySeparateFromM5b: true,
      compositeScore: null,
      liveModels: m5aLiveModels,
      archivalOnDeviceControls: M5A_ARCHIVAL_CONTROLS,
      protocolProbes: {
        qwenMtUniCompatMode: probes.qwenMtUniCompatMode || null,
        arkBareAlias: probes.arkBareAlias || null,
        arkChatCompletions: probes.arkChatCompletions || null,
        arkZhTwCode: probes.arkZhTwCode || null,
        googleLongTextProbe: probes.googleLongTextProbe || null,
        dashscopeMtCatalog: probes.dashscopeMtCatalog || [],
      },
    },
    m5b_realtimeSimulMtAndS2s: m5b,
    limitations: [
      'semanticHumanReview=0 and qualityPass=false: M5a semantic pass rates rely on calibrated dual blind LLM judges (openai/gpt-4.1-mini + qwen/qwen3-235b-a22b-2507) plus deterministic entity-check.js and zh-TW script/lexical purity gates; human bilingual audit is not yet performed.',
      'M5a evaluates N=1 single draw across 24 frozen sentences (4 per language pair); per e2e-b2c noise-floor findings, single-draw differences within ~5-8pp should be treated as noisy unless backed by deterministic zh-TW/entity/protocol failures.',
      'Direct-vendor M5a USD figures convert exact measured tokens via public list prices (Google Web Translate is $0.00; OpenRouter judges report exact usage.cost). Latency reflects single-region macOS residential broadband on 2026-12-17.',
      'M5b StreamLAAL/LAAL for BelliedMonkey Cascade is computed directly from committed silent Apple SA + production listen-model.js ledgers (realtime-listen-v1.json, realtime-subtitles-v1.json, wave2-bugfix-rebench); Gemini 4 Live Translate and Hy-MT2/Apple Translation are archival-self-measured; OpenAI Realtime is unreachable (direct HTTP 401 deactivated key, 0 OpenRouter realtime models) with vendor-reported pricing only and zero fabricated quality scores.',
      'qwen-mt-uni returned HTTP 400 on shipped compatible-mode translate-compat and was additionally measured via DashScope native multimodal-generation to expose its HTTP 200 silent-echo behavior on zh-TW; doubao-seed-translation-250915 returned HTTP 400 on /chat/completions and was measured via Ark /api/v3/responses translation_options.',
    ],
  };

  return ledger;
}

// ─── Deterministic 2-Panel SVG Generator ────────────────────────────────────

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function pillColors(pct) {
  if (pct == null) return { bg: '#262220', bd: '#453D39', fg: '#A89E96' };
  if (pct >= 90) return { bg: '#1D3326', bd: '#2E5C41', fg: '#6EE7B7' };
  if (pct >= 75) return { bg: '#332818', bd: '#6B4E23', fg: '#FCD34D' };
  if (pct >= 50) return { bg: '#31211B', bd: '#6E3B2B', fg: '#FDBA74' };
  return { bg: '#3B1C1C', bd: '#8F3131', fg: '#FCA5A5' };
}

function provBadge(prov) {
  const map = {
    'self-measured': { label: 'SELF', bg: '#1B3126', bd: '#2E5E44', fg: '#6EE7B7' },
    'archival-self-measured': { label: 'ARCH', bg: '#22283A', bd: '#3B4A70', fg: '#93C5FD' },
    'vendor-reported': { label: 'VEND', bg: '#332718', bd: '#6B4F24', fg: '#FCD34D' },
    unreachable: { label: 'UNRCH', bg: '#3B1C1C', bd: '#8F3131', fg: '#FCA5A5' },
  };
  return map[prov] || map['vendor-reported'];
}

function renderM5SimulChartSvg(ledger) {
  const W = 1160;
  const H = 610;
  const live = (ledger.m5a_dedicatedTextMt && ledger.m5a_dedicatedTextMt.liveModels) || [];
  const archival = (ledger.m5a_dedicatedTextMt && ledger.m5a_dedicatedTextMt.archivalOnDeviceControls) || [];
  const m5bEntries = (ledger.m5b_realtimeSimulMtAndS2s && ledger.m5b_realtimeSimulMtAndS2s.entries) || [];

  const sortedLive = live.slice().sort((a, b) => {
    const sa = a.overall.judgePassPct != null ? a.overall.judgePassPct : -1;
    const sb = b.overall.judgePassPct != null ? b.overall.judgePassPct : -1;
    if (sb !== sa) return sb - sa;
    return (a.latencyMs.p50 || 99999) - (b.latencyMs.p50 || 99999);
  });

  const pillCell = (x, y, w, text, pct) => {
    const st = pillColors(pct);
    return `<rect x="${x}" y="${y}" width="${w}" height="19" rx="5" fill="${st.bg}" stroke="${st.bd}" stroke-width="0.9"/>
      <text x="${x + w / 2}" y="${y + 13}" text-anchor="middle" fill="${st.fg}" font-size="9.8" font-weight="600" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${esc(text)}</text>`;
  };

  const tagColor = (cat) => ({
    'dedicated-mt': '#F59E0B',
    'free-web-mt': '#38BDF8',
    'chat-llm-control': '#4ADE80',
  }[cat] || '#A89E96');

  // Panel A rows (8 live + 2 archival = 10 rows; panel x=24..544, w=520)
  const m5aRowsSvg = sortedLive.map((m, idx) => {
    const y = 148 + idx * 33;
    const jp = m.overall.judgePassPct;
    const ent = m.overall.entityStrictOkPct;
    const twLex = m.zhTwGate.lexicalPurePct;
    const twTxt = m.zhTwGate.scriptPurePct === 0 && m.echoCount > 0
      ? 'ECHO 0%'
      : `${m.zhTwGate.lexicalPureCount}/${m.zhTwGate.itemCount}`;
    const latStr = m.latencyMs.p50 != null ? `${m.latencyMs.p50}ms` : 'N/A';
    const costStr = m.cost.usdPer10kChars === 0 ? '$0.00' : `$${m.cost.usdPer10kChars.toFixed(4)}`;
    const cnStr = m.chinaReachable ? 'CN' : 'GLB';
    const cnCol = m.chinaReachable ? '#6EE7B7' : '#9E948C';
    return `
    <g>
      <circle cx="42" cy="${y + 10}" r="3.5" fill="${tagColor(m.category)}"/>
      <text x="52" y="${y + 13}" fill="#F4EFEA" font-size="10.5" font-weight="${idx < 3 ? '700' : '500'}">${esc(m.shortLabel)}</text>
      ${pillCell(192, y, 52, jp != null ? `${jp.toFixed(1)}%` : 'N/A', jp)}
      ${pillCell(250, y, 48, `${ent.toFixed(0)}%`, ent)}
      ${pillCell(304, y, 58, twTxt, twLex)}
      <text x="418" y="${y + 13}" text-anchor="end" fill="#D6CFC8" font-size="9.8" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${esc(latStr)}</text>
      <text x="484" y="${y + 13}" text-anchor="end" fill="#E89B63" font-size="9.5" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${esc(costStr)}</text>
      <text x="518" y="${y + 13}" text-anchor="middle" fill="${cnCol}" font-size="9" font-weight="700">${esc(cnStr)}</text>
    </g>`;
  }).join('');

  const archRowsSvg = archival.map((a, idx) => {
    const y = 434 + idx * 32;
    const b = provBadge(a.provenance);
    const summary = a.id === 'apple-translation-lowlatency'
      ? 'BEL-31: -1.14 / -4.30 COMET vs qwen3.7+ · no ASR repair'
      : 'BEL-256: 3 vs 10 blind loss · GEMBA 65.2 vs 76.4 · $0';
    return `
    <g>
      <rect x="38" y="${y + 1}" width="36" height="16" rx="4" fill="${b.bg}" stroke="${b.bd}" stroke-width="0.8"/>
      <text x="56" y="${y + 12}" text-anchor="middle" fill="${b.fg}" font-size="8.2" font-weight="700">${esc(b.label)}</text>
      <text x="80" y="${y + 12}" fill="#E5DCD5" font-size="10" font-weight="600">${esc(a.shortLabel)}</text>
      <text x="192" y="${y + 12}" fill="#A89E96" font-size="9.2">${esc(summary)}</text>
      <rect x="478" y="${y + 1}" width="52" height="16" rx="4" fill="#3B1C1C" stroke="#8F3131" stroke-width="0.8"/>
      <text x="504" y="${y + 12}" text-anchor="middle" fill="#FCA5A5" font-size="8.4" font-weight="700">REJECT</text>
    </g>`;
  }).join('');

  // Panel B rows (M5b strictly separate; panel x=556..1136, w=580)
  const m5bRowsSvg = m5bEntries.map((e, idx) => {
    const y = 148 + idx * 51;
    const b = provBadge(e.provenance);
    let lagTxt = 'N/A';
    if (e.id === 'cascade-subtitles-post-bel408') lagTxt = `${(e.streamLaalMs.normalizedTurn3sMs / 1000).toFixed(2)}s (3s)`;
    else if (e.id === 'cascade-listen-qwen3.7-plus') lagTxt = `${(e.streamLaalMs.normalizedTurn3sMs / 1000).toFixed(2)}s (3s)`;
    else if (e.id === 'cascade-listen-deepseek-v4-flash') lagTxt = `${(e.streamLaalMs.normalizedTurn3sMs / 1000).toFixed(2)}s (3s)`;
    else if (e.id === 'gemini-4-live-translate') lagTxt = '1.34s audio';
    else if (e.id === 'hy-simulmt-bel91-anchor') lagTxt = '5.25s seg';
    else if (e.id === 'confucius4-t3po') lagTxt = 'spike N/A';
    else if (e.id === 'openai-realtime') lagTxt = 'HTTP 401';

    const survTxt = e.longSession10mSurvivalPct === 100
      ? (e.id === 'gemini-4-live-translate' ? '100% (10m)' : '100% (15m)')
      : e.longSession10mSurvivalPct === 0 ? 'FAIL (1008)' : 'N/A';
    const survCol = e.longSession10mSurvivalPct === 100 ? '#6EE7B7' : e.longSession10mSurvivalPct === 0 ? '#FCA5A5' : '#9E948C';
    const costTxt = e.hourlyCostUsd === 0 ? '$0/hr' : (typeof e.hourlyCostUsd === 'number' ? `$${e.hourlyCostUsd.toFixed(2)}/hr` : 'GPU host');
    const costCol = e.hourlyCostUsd != null && e.hourlyCostUsd <= 0.15 ? '#6EE7B7' : (e.hourlyCostUsd != null ? '#FCA5A5' : '#FCD34D');
    const cnTxt = e.chinaReachable ? 'YES' : (e.chinaTwinReachable ? 'TWIN' : 'NO');
    const cnCol = e.chinaReachable ? '#6EE7B7' : (e.chinaTwinReachable ? '#FCD34D' : '#FCA5A5');
    const localTxt = e.audioLeavesDevice ? 'CLOUD' : 'LOCAL';
    const localCol = e.audioLeavesDevice ? '#FCA5A5' : '#6EE7B7';

    const subLine = e.id === 'cascade-subtitles-post-bel408'
      ? 'R2 E2E 85% (100% Clean / 80% 15dB / 60% 8dB) · 1stVis 1.30s · 0 blank / 0 guillotine'
      : e.id === 'cascade-listen-qwen3.7-plus'
        ? 'R1 100% Clean / 87.5% 5dB (84.2% ASR repair) · iPhone pass 2.64s · dup 0%'
        : e.id === 'cascade-listen-deepseek-v4-flash'
          ? 'R1 75% Clean / 62.5% 5dB · E2E AVSpeech 1.58s · CN direct'
          : e.id === 'gemini-4-live-translate'
            ? 'REJECTED (BEL-340): ACL 31.7 vs 34.0 · FLEURS 47.1 vs 54.9 (17 vs 43) · CoreA startOffset 1.34s'
            : e.id === 'openai-realtime'
              ? 'UNREACHABLE (Direct 401 / OR 0 models) · vendor $32/$64 per 1M · zero fabricated scores'
              : e.id === 'hy-simulmt-bel91-anchor'
                ? 'REJECTED (BEL-256): 3 vs 10 blind loss · BEL-91 GEMBA 65.2 vs 76.4 (same-SA swap)'
                : 'SPIKE: 14B append-only READ/WRITE · weight license unverified · not self-measured';

    return `
    <g>
      <rect x="568" y="${y + 1}" width="40" height="16" rx="4" fill="${b.bg}" stroke="${b.bd}" stroke-width="0.8"/>
      <text x="588" y="${y + 12}" text-anchor="middle" fill="${b.fg}" font-size="8" font-weight="700">${esc(b.label)}</text>
      <text x="614" y="${y + 13}" fill="#F4EFEA" font-size="10.4" font-weight="${idx < 3 ? '700' : '600'}">${esc(e.shortLabel)}</text>
      <text x="844" y="${y + 13}" text-anchor="end" fill="${survCol}" font-size="9.2" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${esc(survTxt)}</text>
      <text x="914" y="${y + 13}" text-anchor="end" fill="${costCol}" font-size="9.4" font-weight="600" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${esc(costTxt)}</text>
      <text x="954" y="${y + 13}" text-anchor="middle" fill="${cnCol}" font-size="9.2" font-weight="700">${esc(cnTxt)}</text>
      <text x="1012" y="${y + 13}" text-anchor="middle" fill="${localCol}" font-size="9.2" font-weight="700">${esc(localTxt)}</text>
      <text x="1124" y="${y + 13}" text-anchor="end" fill="#E89B63" font-size="9.1" font-family="ui-monospace,SFMono-Regular,Menlo,monospace">${esc(lagTxt)}</text>
      <text x="568" y="${y + 30}" fill="${e.id === 'gemini-4-live-translate' ? '#FCA5A5' : '#9E948C'}" font-size="9">${esc(subLine)}</text>
      <line x1="568" y1="${y + 41}" x2="1124" y2="${y + 41}" stroke="#26201D" stroke-width="0.8"/>
    </g>`;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="BelliedMonkey BM-Model M5 Dedicated MT vs SimulMT and S2S Benchmark">
  <rect width="${W}" height="${H}" rx="14" fill="#161311" stroke="#2E2723" stroke-width="1.2"/>
  <rect x="24" y="18" width="108" height="22" rx="11" fill="#2F1F16" stroke="#C67139" stroke-width="1"/>
  <text x="78" y="33" text-anchor="middle" fill="#E89B63" font-size="11" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">BM-MODEL M5</text>
  <text x="144" y="34" fill="#F4EFEA" font-size="16.5" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Dedicated Text MT (M5a) vs. Realtime SimulMT &amp; S2S (M5b) — Strictly Separated</text>
  <text x="24" y="57" fill="#A89E96" font-size="11.2" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">24 frozen CC0 sentences × 6 pairs (en↔zh-CN, en→zh-TW, ja/ko/de/fr→zh-CN) · $${esc(ledger.costUsd.toFixed(4))} BYOK ($0 free credit) · compositeScore=null · semanticHumanReview=0</text>

  <!-- Panel A: M5a Dedicated Text MT -->
  <rect x="24" y="74" width="520" height="444" rx="10" fill="#1C1815" stroke="#2B2420" stroke-width="1"/>
  <text x="38" y="96" fill="#E7DDD5" font-size="12" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Panel A · M5a Dedicated Text MT vs. Controls (N=24, 6 Pairs)</text>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif" font-size="9.2">
    <circle cx="42" cy="112" r="3.5" fill="#F59E0B"/><text x="50" y="115" fill="#BDB3AB">Dedicated MT</text>
    <circle cx="132" cy="112" r="3.5" fill="#38BDF8"/><text x="140" y="115" fill="#BDB3AB">Free Google ($0)</text>
    <circle cx="238" cy="112" r="3.5" fill="#4ADE80"/><text x="246" y="115" fill="#BDB3AB">Shipped Chat LLM Control</text>
  </g>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif" font-size="9.5" fill="#9E948C">
    <text x="38" y="136">Model</text>
    <text x="218" y="136" text-anchor="middle">Judge</text>
    <text x="274" y="136" text-anchor="middle">Entity</text>
    <text x="333" y="136" text-anchor="middle">zh-TW</text>
    <text x="418" y="136" text-anchor="end">P50</text>
    <text x="484" y="136" text-anchor="end">$/10k</text>
    <text x="518" y="136" text-anchor="middle">Reg</text>
  </g>
  <line x1="38" y1="142" x2="532" y2="142" stroke="#2C2521" stroke-width="1"/>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">${m5aRowsSvg}</g>
  <line x1="38" y1="418" x2="532" y2="418" stroke="#2C2521" stroke-width="1"/>
  <text x="38" y="429" fill="#93C5FD" font-size="9.4" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Archival On-Device Dedicated MT Controls (Zero Re-Inference)</text>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">${archRowsSvg}</g>

  <!-- Panel B: M5b Realtime SimulMT & S2S -->
  <rect x="556" y="74" width="580" height="444" rx="10" fill="#1C1815" stroke="#2B2420" stroke-width="1"/>
  <text x="568" y="96" fill="#E7DDD5" font-size="12" font-weight="700" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Panel B · M5b Realtime Cascade vs. SimulMT &amp; S2S (Red-Lines)</text>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif" font-size="8.6">
    <rect x="568" y="104" width="32" height="14" rx="3" fill="#1B3126" stroke="#2E5E44"/><text x="584" y="114" text-anchor="middle" fill="#6EE7B7" font-weight="700">SELF</text><text x="605" y="114" fill="#A89E96">self-measured</text>
    <rect x="684" y="104" width="34" height="14" rx="3" fill="#22283A" stroke="#3B4A70"/><text x="701" y="114" text-anchor="middle" fill="#93C5FD" font-weight="700">ARCH</text><text x="723" y="114" fill="#A89E96">archival</text>
    <rect x="774" y="104" width="34" height="14" rx="3" fill="#332718" stroke="#6B4F24"/><text x="791" y="114" text-anchor="middle" fill="#FCD34D" font-weight="700">VEND</text><text x="813" y="114" fill="#A89E96">vendor-reported</text>
    <rect x="896" y="104" width="40" height="14" rx="3" fill="#3B1C1C" stroke="#8F3131"/><text x="916" y="114" text-anchor="middle" fill="#FCA5A5" font-weight="700">UNRCH</text><text x="941" y="114" fill="#A89E96">unreachable</text>
  </g>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif" font-size="9.3" fill="#9E948C">
    <text x="568" y="136">System</text>
    <text x="844" y="136" text-anchor="end">&gt;10m</text>
    <text x="914" y="136" text-anchor="end">Cost/hr</text>
    <text x="954" y="136" text-anchor="middle">CN</text>
    <text x="1012" y="136" text-anchor="middle">Audio</text>
    <text x="1124" y="136" text-anchor="end">Lag (LAAL)</text>
  </g>
  <line x1="568" y1="142" x2="1124" y2="142" stroke="#2C2521" stroke-width="1"/>
  <g font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">${m5bRowsSvg}</g>

  <!-- Bottom summary banner -->
  <rect x="24" y="530" width="1112" height="44" rx="8" fill="#211C19" stroke="#302824" stroke-width="1"/>
  <text x="38" y="549" fill="#E5DCD5" font-size="10.8" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">Takeaway: <tspan fill="#F59E0B" font-weight="700">Dedicated MT</tspan> is ultra-fast (335-445ms) for plain text but fails custom prompts/ASR repair &amp; leaks zh-TW/echo traps; <tspan fill="#6EE7B7" font-weight="700">On-Device SA Cascade</tspan></text>
  <text x="38" y="565" fill="#E5DCD5" font-size="10.8" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">wins Realtime on accuracy (85-100%), 15m survival (100%), cost ($0.01-$0.09/hr vs $2.21-$3.45/hr S2S), CN reachability, and local audio privacy.</text>
  <text x="24" y="594" fill="#857B74" font-size="9.5" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Helvetica,Arial,sans-serif">BEL-395 · 2026-12-17 · Dual blind judges (gpt-4.1-mini + qwen3-235b) + entity-check.js + zh-TW purity gate · bench/results/models/model-simul-v1.json · qualityPass=false</text>
</svg>
`;
}

// ─── CLI Argument Parsing & Main Entry ──────────────────────────────────────

function parseArgs(argv) {
  const out = {
    mode: 'all',
    dryRun: false,
    run: false,
    judge: false,
    aggregate: false,
    json: false,
    capUsd: DEFAULT_BUDGET_CAP_USD,
    concurrency: 3,
    candidate: '',
    endpoint: '',
    flavor: 'global',
    apiKeyEnv: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--run') out.run = true;
    else if (a === '--judge') out.judge = true;
    else if (a === '--aggregate') out.aggregate = true;
    else if (a === '--json') out.json = true;
    else if (a === '--mode' && argv[i + 1]) out.mode = argv[++i];
    else if (a.startsWith('--mode=')) out.mode = a.slice('--mode='.length);
    else if (a === '--candidate' && argv[i + 1]) out.candidate = argv[++i];
    else if (a.startsWith('--candidate=')) out.candidate = a.slice('--candidate='.length);
    else if (a === '--endpoint' && argv[i + 1]) out.endpoint = argv[++i];
    else if (a.startsWith('--endpoint=')) out.endpoint = a.slice('--endpoint='.length);
    else if (a === '--flavor' && argv[i + 1]) out.flavor = argv[++i];
    else if (a.startsWith('--flavor=')) out.flavor = a.slice('--flavor='.length);
    else if (a === '--api-key-env' && argv[i + 1]) out.apiKeyEnv = argv[++i];
    else if (a.startsWith('--api-key-env=')) out.apiKeyEnv = a.slice('--api-key-env='.length);
    else if (a === '--cap' && argv[i + 1]) out.capUsd = Number(argv[++i]);
    else if (a.startsWith('--cap=')) out.capUsd = Number(a.slice('--cap='.length));
    else if (a === '--concurrency' && argv[i + 1]) out.concurrency = Number(argv[++i]);
    else if (a.startsWith('--concurrency=')) out.concurrency = Number(a.slice('--concurrency='.length));
  }
  if (!out.dryRun && !out.run && !out.judge && !out.aggregate) out.dryRun = true;
  return out;
}

async function main(argv = process.argv.slice(2), rootDir = ROOT) {
  const args = parseArgs(argv);
  if (args.dryRun) {
    const plan = buildDryRunPlan(args, rootDir);
    if (args.json) {
      console.log(JSON.stringify(plan, null, 2));
    } else {
      console.log(`BM-Model M5 Dry-Run (${plan.requestedMode}) · dataset=${plan.dataset.id} (${plan.dataset.itemCount} items, sha=${plan.dataset.itemsSha256.slice(0, 12)})`);
      console.log(`  compositeScore=${plan.compositeScore} | freeCreditSpendUsd=$${plan.freeCreditSpendUsd} | budgetCapUsd=$${plan.budgetCapUsd}`);
      if (plan.candidateFastTrack) {
        console.log(`  48h Fast-Track Candidate: ${plan.candidateFastTrack.provider}:${plan.candidateFastTrack.model} (${plan.candidateFastTrack.format}) -> ${plan.candidateFastTrack.endpoint}`);
      }
      console.log(`  M5a live candidates=${plan.m5aPlan.liveCandidates}, archival=${plan.m5aPlan.archivalControls}, calls=${plan.m5aPlan.translationCalls}, maxJudgeCalls=${plan.m5aPlan.dualJudgeCallsMax}`);
      console.log(`  M5b included=${plan.m5bPlan.included}, R2 clips=${plan.m5bPlan.r2ClipCount}, R2 post-BEL-408 1stTr=${plan.m5bPlan.r2PostBel408FirstTranslatedP50Ms}ms`);
      console.log(`  Estimated BYOK spend: $${plan.estimatedCostUsd.totalUsd} (withinCap=${plan.estimatedCostUsd.withinCap})`);
    }
    return plan;
  }

  const ds = loadDataset(path.join(rootDir, 'eval', 'bench', 'datasets', 'model-simul-v1.json'));
  const dsErrs = verifyDataset(ds);
  if (dsErrs.length) throw new Error(`Dataset invalid: ${dsErrs.join('; ')}`);

  const cacheDir = cacheDirPath();
  const candidates = args.candidate
    ? [parseCandidateSpec(args.candidate, { mode: args.mode === 'all' ? 'mt' : args.mode, endpoint: args.endpoint, flavor: args.flavor })]
    : (args.mode === 's2s' ? [] : M5A_LIVE_CANDIDATES);

  if (args.run) {
    const keys = Byok.loadKeysFromDisk(rootDir);
    if (!args.candidate) {
      const probes = await runProtocolProbes(keys, cacheDir);
      console.log('✓ Protocol probes complete:', JSON.stringify({
        qwenMtUniCompat: probes.qwenMtUniCompatMode && probes.qwenMtUniCompatMode.httpStatus,
        arkBare: probes.arkBareAlias && probes.arkBareAlias.httpStatus,
        arkChat: probes.arkChatCompletions && probes.arkChatCompletions.httpStatus,
        arkZhTw: probes.arkZhTwCode && probes.arkZhTwCode.httpStatus,
        oaiRealtime: probes.openaiRealtime && probes.openaiRealtime.status,
      }));
    }
    if (candidates.length) {
      const r = await runTranslations({
        candidates,
        ds,
        keys,
        cacheDir,
        capUsd: args.capUsd,
        concurrency: args.concurrency,
        apiKeyEnv: args.apiKeyEnv,
      });
      console.log(`✓ M5a translations: executed=${r.executed}, cached=${r.cached}, capHit=${r.capHit}, totalSpend=$${r.spend.totalUsd} (freeCredit=$0)`);
    }
  }

  if (args.judge) {
    const keys = Byok.loadKeysFromDisk(rootDir);
    const jr = await runJudges({
      candidates,
      ds,
      keys,
      cacheDir,
      capUsd: args.capUsd,
      concurrency: Math.max(2, args.concurrency),
    });
    console.log(`✓ M5a dual blind judges: executed=${jr.executed}, cached=${jr.cached}, unique=${jr.uniqueEvaluated}, capHit=${jr.capHit}, totalSpend=$${jr.spend.totalUsd} (freeCredit=$0)`);
  }

  if (args.aggregate) {
    if (args.candidate) {
      const row = aggregateModelRow(candidates[0], ds, cacheDir);
      console.log(JSON.stringify(row, null, 2));
      return row;
    }
    const ledger = aggregateLedger(rootDir);
    writeJsonAtomic(path.join(rootDir, 'bench', 'results', 'models', 'model-simul-v1.json'), ledger);
    const svg = renderM5SimulChartSvg(ledger);
    fs.mkdirSync(path.join(rootDir, 'bench', 'results', 'charts'), { recursive: true });
    fs.writeFileSync(path.join(rootDir, 'bench', 'results', 'charts', 'bm-model-m5-simul.svg'), svg, 'utf8');
    console.log(`✓ Wrote bench/results/models/model-simul-v1.json and bench/results/charts/bm-model-m5-simul.svg (totalSpend=$${ledger.costUsd}, freeCredit=$0)`);
    return ledger;
  }
  return null;
}

if (require.main === module) {
  main().catch((e) => {
    console.error('✗', e && e.message ? e.message : e);
    process.exit(1);
  });
}

module.exports = {
  DATASET_PATH,
  LEDGER_OUT_PATH,
  SVG_OUT_PATH,
  DEFAULT_BUDGET_CAP_USD,
  SIMPLIFIED_ONLY_CHARS,
  GLOBAL_MAINLAND_LEXICAL_LEAKS,
  M5A_LIVE_CANDIDATES,
  M5A_ARCHIVAL_CONTROLS,
  JUDGE_MODELS,
  JUDGE_PROMPT_VERSION,
  loadDataset,
  verifyDataset,
  detectSourceEcho,
  checkZhTwPurity,
  computeLaal,
  computeStreamLaal,
  deriveM5bCascade,
  buildM5bSubTable,
  buildM5aRequest,
  extractM5aOutputAndUsage,
  buildMultilangJudgePrompt,
  judgePromptSkeletonSha256,
  parseCandidateSpec,
  buildDryRunPlan,
  aggregateLedger,
  renderM5SimulChartSvg,
  parseArgs,
  main,
};
