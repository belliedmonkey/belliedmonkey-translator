#!/usr/bin/env node
'use strict';
// eval/bench/runners/model-mt.js — BM-Bench M2 Multi-Model App-Contract Translation Pareto Runner (BEL-383)
//
// Evaluates candidate translation models on BelliedMonkey's 3 real production prompt contracts
// (P_PAGE, P_CORRECT, P_SEG_PROMPT) using BelliedMonkey's exact build/model-params.config.js
// request shaping, N=3 repeated sampling (repro-aggregate.js), deterministic entity-check.js,
// and dual symmetric blind LLM judges (unified-v1 from e2e-b1b).
//
// Modes:
//   node eval/bench/runners/model-mt.js --dry-run
//   node eval/bench/runners/model-mt.js --smoke
//   node eval/bench/runners/model-mt.js --run --cap=2.80 [--models=id1,id2] [--concurrency=3]
//   node eval/bench/runners/model-mt.js --judge --cap=2.80 [--concurrency=4]
//   node eval/bench/runners/model-mt.js --aggregate
//
// Zero secrets are ever printed or persisted; free-credit (`bmg_` / grant relay) is hard-blocked.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DATASET_PATH = path.join(ROOT, 'eval', 'bench', 'datasets', 'model-mt-public-v1.json');
const MODEL_PARAMS = require(path.join(ROOT, 'build', 'model-params.config.js'));
const ListenCore = require(path.join(ROOT, 'app', 'listen-core.js'));
const EntityCheck = require(path.join(ROOT, 'docs', 'qa', 'checks', 'entity-check.js'));
const ReproAgg = require(path.join(ROOT, 'docs', 'qa', 'checks', 'repro-aggregate.js'));

const DEFAULT_TEMPERATURE = 0.3;
const JUDGE_MODELS = {
  'judge-a': 'openai/gpt-4.1-mini',
  'judge-b': 'qwen/qwen3-235b-a22b-2507',
};
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const JUDGE_PROMPT_VERSION = 'unified-v1';
const DIMS = ReproAgg.DIMS;

// Exact language display names from extension/content/translation-api.js
const LANG_NAMES = {
  'zh-CN': '简体中文', 'zh-TW': '繁體中文', 'en': 'English',
  'ja': '日本語', 'ko': '한국어', 'fr': 'Français',
  'de': 'Deutsch', 'es': 'Español', 'ar': 'العربية',
  'pt': 'Português', 'ru': 'Русский', 'it': 'Italiano', 'th': 'ไทย',
};

// Public list prices (USD per 1M tokens) used ONLY when an endpoint does not return usage.cost.
// OpenRouter calls always use OpenRouter's exact reported usage.cost.
const LIST_PRICE_PER_M = {
  'qwen3.7-plus': { in: 0.40, out: 1.20, note: 'QwenCloud / DashScope Plus-tier reference rate' },
  'qwen-plus': { in: 0.11, out: 0.28, note: 'DashScope CN qwen-plus reference rate (0.8/2.0 RMB/M)' },
  'qwen3.8-flash': { in: 0.04, out: 0.14, note: 'DashScope CN qwen3.8-flash reference rate' },
  'qwen3.8-max': { in: 0.40, out: 1.60, note: 'DashScope CN qwen3.8-max reference rate' },
  'qwen-mt-turbo': { in: 0.10, out: 0.30, note: 'DashScope CN qwen-mt-turbo reference rate (retired 404 on 2026-12-16)' },
  'qwen-mt-flash': { in: 0.10, out: 0.30, note: 'DashScope CN qwen-mt-flash reference rate (replaced qwen-mt-turbo in BEL-386)' },
  'qwen-mt-lite': { in: 0.05, out: 0.15, note: 'DashScope CN qwen-mt-lite reference rate' },
  'qwen-mt-plus': { in: 0.30, out: 0.90, note: 'DashScope CN qwen-mt-plus reference rate' },
  'deepseek-flash': { in: 0.15, out: 0.60, cacheHit: 0.003, peakIn: 0.30, peakOut: 1.20, peakCacheHit: 0.006, note: 'DeepSeek V4.1 Flash (1214) official Off-Peak rate (14:00-22:00 UTC + weekends/CN holidays; Peak 2x)' },
  'deepseek-v4-flash': { in: 0.28, out: 0.42, note: 'DeepSeek direct API legacy alias reference rate (routes to deepseek-flash)' },
  'glm-4.6': { in: 0.50, out: 2.00, note: 'Zhipu / Z.ai glm-4.6 reference rate' },
  'kimi-k2.6': { in: 0.60, out: 2.50, note: 'Moonshot AI kimi-k2.6 reference rate' },
  'gpt-5-mini': { in: 0.25, out: 2.00, note: 'OpenAI direct API public list price' },
  'google/gemini-3.7-flash': { in: 0.30, out: 2.50, note: 'OpenRouter fallback estimate (live uses usage.cost)' },
  'google/gemini-3.1-flash-lite': { in: 0.075, out: 0.30, note: 'OpenRouter fallback estimate (live uses usage.cost)' },
  'google/gemini-helium': { in: 1.50, out: 7.50, note: 'OpenRouter fallback estimate (live uses usage.cost; official $1.50/$7.50 per 1M)' },
  'gemini-helium': { in: 1.50, out: 7.50, note: 'Gemini Direct API public list price ($1.50/$7.50 per 1M)' },
  'openai/gpt-5-mini': { in: 0.25, out: 2.00, note: 'OpenRouter fallback estimate (live uses usage.cost)' },
  'openai/gpt-4.1-mini': { in: 0.40, out: 1.60, note: 'OpenRouter judge fallback (live uses usage.cost)' },
  'qwen/qwen3-235b-a22b-2507': { in: 0.13, out: 0.60, note: 'OpenRouter judge fallback (live uses usage.cost)' },
};

const CANDIDATES = [
  {
    id: 'qwencloud-qwen3.7-plus',
    label: 'qwen3.7-plus (QwenCloud)',
    provider: 'qwencloud',
    platform: 'qwencloud',
    role: 'global-free-credit-default',
    flavor: 'global',
    format: 'chat-compat',
    url: 'https://maas.qwencloudapi.com/compatible-mode/v1/chat/completions',
    model: 'qwen3.7-plus',
    keySlot: 'key_chat_qwencloud_global',
    contracts: ['P_PAGE', 'P_CORRECT', 'P_SEG_PROMPT'],
  },
  {
    id: 'dashscope-qwen-plus',
    label: 'qwen-plus (DashScope)',
    provider: 'qwen',
    platform: 'qianwen',
    role: 'china-default',
    flavor: 'china',
    format: 'chat-compat',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen-plus',
    keySlot: 'key_chat_qwen_china',
    contracts: ['P_PAGE', 'P_CORRECT', 'P_SEG_PROMPT'],
  },
  {
    id: 'dashscope-qwen3.8-flash',
    label: 'qwen3.8-flash (DashScope)',
    provider: 'qwen',
    platform: 'qianwen',
    role: 'china-fast-thinking-off',
    flavor: 'china',
    format: 'chat-compat',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen3.8-flash',
    keySlot: 'key_chat_qwen_china',
    contracts: ['P_PAGE', 'P_CORRECT', 'P_SEG_PROMPT'],
  },
  {
    id: 'dashscope-qwen3.8-max',
    label: 'qwen3.8-max (DashScope)',
    provider: 'qwen',
    platform: 'qianwen',
    role: 'china-quality-pick',
    flavor: 'china',
    format: 'chat-compat',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen3.8-max',
    keySlot: 'key_chat_qwen_china',
    contracts: ['P_PAGE', 'P_CORRECT', 'P_SEG_PROMPT'],
  },
  {
    id: 'dashscope-qwen-mt-flash',
    label: 'qwen-mt-flash (DashScope)',
    provider: 'qwen_mt',
    platform: 'qianwen',
    role: 'dedicated-mt-fast',
    flavor: 'china',
    format: 'translate-compat',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen-mt-flash',
    keySlot: 'key_chat_qwen_mt_china',
    contracts: ['P_PAGE'], // translate-compat rejects system role; cannot run P_CORRECT / P_SEG_PROMPT
  },
  {
    id: 'deepseek-flash',
    label: 'deepseek-flash (DeepSeek V4.1 Flash 1214)',
    provider: 'deepseek',
    platform: 'deepseek',
    role: 'byok-fast-default-vision',
    flavor: 'both',
    format: 'chat-compat',
    url: 'https://api.deepseek.com/v1/chat/completions',
    model: 'deepseek-flash',
    keySlot: 'key_chat_deepseek',
    contracts: ['P_PAGE', 'P_CORRECT', 'P_SEG_PROMPT'],
  },
  {
    id: 'deepseek-v4-flash',
    label: 'deepseek-v4-flash (DeepSeek)',
    provider: 'deepseek',
    platform: 'deepseek',
    role: 'byok-fast-baseline',
    flavor: 'both',
    format: 'chat-compat',
    url: 'https://api.deepseek.com/v1/chat/completions',
    model: 'deepseek-v4-flash',
    keySlot: 'key_chat_deepseek',
    contracts: ['P_PAGE', 'P_CORRECT', 'P_SEG_PROMPT'],
  },
  {
    id: 'bigmodel-glm-4.6',
    label: 'glm-4.6 (BigModel)',
    provider: 'glm',
    platform: 'glm',
    role: 'china-thinking-off',
    flavor: 'china',
    format: 'chat-compat',
    url: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    model: 'glm-4.6',
    keySlot: 'key_chat_glm_china',
    contracts: ['P_PAGE', 'P_CORRECT', 'P_SEG_PROMPT'],
  },
  {
    id: 'zai-glm-4.6',
    label: 'glm-4.6 (Z.ai)',
    provider: 'glm',
    platform: 'glm',
    role: 'global-thinking-off',
    flavor: 'global',
    format: 'chat-compat',
    url: 'https://api.z.ai/api/paas/v4/chat/completions',
    model: 'glm-4.6',
    keySlot: 'key_chat_glm_global',
    contracts: ['P_PAGE', 'P_CORRECT', 'P_SEG_PROMPT'],
  },
  {
    id: 'moonshot-kimi-k2.6',
    label: 'kimi-k2.6 (Moonshot)',
    provider: 'kimi',
    platform: 'kimi',
    role: 'global-kimi-default',
    flavor: 'global',
    format: 'chat-compat',
    url: 'https://api.moonshot.ai/v1/chat/completions',
    model: 'kimi-k2.6',
    keySlot: 'key_chat_kimi_global',
    contracts: ['P_PAGE', 'P_CORRECT', 'P_SEG_PROMPT'],
  },
  {
    id: 'openai-gpt-5-mini-direct',
    label: 'gpt-5-mini (OpenAI Direct)',
    provider: 'openai',
    platform: 'openai',
    role: 'openai-minimal-reasoning',
    flavor: 'global',
    format: 'chat-compat',
    url: 'https://api.openai.com/v1/chat/completions',
    model: 'gpt-5-mini',
    keySlot: 'key_chat_openai',
    contracts: ['P_PAGE', 'P_CORRECT', 'P_SEG_PROMPT'],
  },
  {
    id: 'openrouter-gemini-3.7-flash',
    label: 'gemini-3.7-flash (OpenRouter)',
    provider: 'openrouter',
    platform: 'openrouter',
    role: 'openrouter-default',
    flavor: 'global',
    format: 'chat-compat',
    url: OPENROUTER_URL,
    model: 'google/gemini-3.7-flash',
    keySlot: 'key_chat_custom_chat',
    contracts: ['P_PAGE', 'P_CORRECT', 'P_SEG_PROMPT'],
  },
  {
    id: 'openrouter-gemini-3.1-flash-lite',
    label: 'gemini-3.1-flash-lite (OpenRouter)',
    provider: 'openrouter',
    platform: 'openrouter',
    role: 'openrouter-ultra-cheap',
    flavor: 'global',
    format: 'chat-compat',
    url: OPENROUTER_URL,
    model: 'google/gemini-3.1-flash-lite',
    keySlot: 'key_chat_custom_chat',
    contracts: ['P_PAGE', 'P_CORRECT', 'P_SEG_PROMPT'],
  },
  {
    id: 'openrouter-gemini-helium',
    label: 'gemini-helium (OpenRouter)',
    provider: 'openrouter',
    platform: 'openrouter',
    role: 'openrouter-helium-minimal',
    flavor: 'global',
    format: 'chat-compat',
    url: OPENROUTER_URL,
    model: 'google/gemini-helium',
    keySlot: 'key_chat_custom_chat',
    contracts: ['P_PAGE', 'P_CORRECT', 'P_SEG_PROMPT'],
  },
  {
    id: 'openrouter-gpt-5-mini',
    label: 'gpt-5-mini (OpenRouter)',
    provider: 'openrouter',
    platform: 'openrouter',
    role: 'openrouter-quality-pick',
    flavor: 'global',
    format: 'chat-compat',
    url: OPENROUTER_URL,
    model: 'openai/gpt-5-mini',
    keySlot: 'key_chat_custom_chat',
    contracts: ['P_PAGE', 'P_CORRECT', 'P_SEG_PROMPT'],
  },
];

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function hostOf(url) {
  try {
    return new URL(String(url || '').trim()).hostname.toLowerCase();
  } catch (_) {
    return '';
  }
}

// Exact longest-prefix host + model resolver mirroring extension/content/request-shape.js:paramsFor
function paramsFor(url, model, rows = MODEL_PARAMS) {
  const host = hostOf(url);
  if (!host) return { id: null, matched: false };
  const m = String(model == null ? '' : model).trim().toLowerCase();
  let best = null;
  let bestLen = -1;
  for (const row of rows) {
    if (!row.hosts || !row.hosts.includes(host)) continue;
    const prefixes = row.models || [];
    if (!prefixes.length) {
      if (bestLen < 0) { best = row; bestLen = 0; }
      continue;
    }
    if (!m) continue;
    for (const p of prefixes) {
      if (m.startsWith(p) && p.length > bestLen) {
        best = row;
        bestLen = p.length;
      }
    }
  }
  if (!best) return { id: null, matched: false };
  return {
    id: best.id,
    temperature: best.temperature,
    budget: best.budget,
    systemRole: best.systemRole,
    reasoning: best.reasoning,
    matched: true,
  };
}

// Exact webpage system prompt from extension/content/translation-api.js:buildSystemPrompt
function buildPageSystemPrompt(targetLang) {
  const name = LANG_NAMES[targetLang] || targetLang;
  return `You are a professional translator. Translate the user's text into ${name}.
Rules:
1. Output ONLY the translation — no explanations, notes, or extra content.
2. Preserve the original formatting and line breaks.
3. Keep code, URLs, and well-known brand / product / company names unchanged, but
   DO translate ordinary words, place names, and loanwords (including katakana) —
   never leave foreign-script text untranslated.
4. Make the translation natural and fluent in the target language.`;
}

function buildItemPrompt(item) {
  if (item.contract === 'P_PAGE') {
    return {
      system: buildPageSystemPrompt(item.targetLang),
      user: item.inputText,
      budget: 2000,
    };
  }
  if (item.contract === 'P_CORRECT') {
    const p = ListenCore.buildListenPrompt({
      srcName: item.srcName,
      dstName: item.dstName,
      text: item.inputText,
    });
    // Aligned with production src/app/listen-model.js:passRow (inherits MAX_OUT_TRANSLATION = 2000;
    // M2's 512 starved gpt-5-mini 15/36, and BEL-386 proved 1536+ clears peak 1,092-tok reasoning spikes
    // while adding 0 completion tokens on non-thinking models).
    return { system: p.system, user: p.user, budget: 2000 };
  }
  if (item.contract === 'P_SEG_PROMPT') {
    const p = ListenCore.buildSegPrompt({
      srcName: item.srcName,
      dstName: item.dstName,
      buffer: item.inputText,
      force: !!item.force,
    });
    // Aligned with production src/app/listen-model.js:segCall (raised 512 -> 1536 in BEL-386).
    return { system: p.system, user: p.user, budget: 1536 };
  }
  throw new Error('unknown contract: ' + item.contract);
}

function translateLangCode(code) {
  const k = String(code || '').trim().toLowerCase();
  if (k === 'zh-cn') return 'zh';
  if (k === 'zh-tw') return 'Traditional Chinese';
  return String(code || 'zh').trim();
}

// Mirrors extension/content/request-shape.js:build for chat-compat, translate-compat
function buildCandidateRequest(candidate, item, apiKey) {
  const key = String(apiKey || '').trim();
  if (/^bmg_/i.test(key) || /bt-relay/i.test(candidate.url) || candidate.provider === 'grant') {
    throw new Error('FREE_CREDIT_FORBIDDEN: BM-Bench M2 must never use grant/bmg_ credentials ($0.00 free credit rule)');
  }
  const caps = paramsFor(candidate.url, candidate.model);
  const prompt = buildItemPrompt(item);

  if (candidate.format === 'translate-compat') {
    if (item.contract !== 'P_PAGE') {
      throw new Error(`translate-compat (${candidate.model}) only supports P_PAGE, not ${item.contract}`);
    }
    const body = {
      model: candidate.model,
      messages: [{ role: 'user', content: prompt.user }],
      translation_options: {
        source_lang: 'auto',
        target_lang: translateLangCode(item.targetLang),
      },
    };
    if (caps.temperature === true) body.temperature = DEFAULT_TEMPERATURE;
    if (caps.budget !== false) body.max_tokens = prompt.budget;
    return {
      url: candidate.url,
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + key,
      },
      body,
      caps,
    };
  }

  // chat-compat
  const sysRole = caps.systemRole || 'system';
  const body = {
    model: candidate.model,
    messages: [
      { role: sysRole, content: prompt.system },
      { role: 'user', content: prompt.user },
    ],
  };
  if (caps.temperature === true) body.temperature = DEFAULT_TEMPERATURE;
  if (caps.budget === 'max_completion_tokens') body.max_completion_tokens = prompt.budget;
  else if (caps.budget === true) body.max_tokens = prompt.budget;
  if (caps.reasoning && typeof caps.reasoning === 'object') {
    for (const [k, v] of Object.entries(caps.reasoning)) {
      body[k] = v;
    }
  }
  return {
    url: candidate.url,
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + key,
    },
    body,
    caps,
  };
}

function stripThink(text) {
  const t = String(text == null ? '' : text);
  if (!t.includes('<think')) return t.trim();
  return t.replace(/<think[^>]*>[\s\S]*?<\/think\s*>/gi, '')
    .replace(/<think[^>]*>[\s\S]*$/i, '')
    .trim();
}

function extractResponseText(format, data) {
  if (!data || typeof data !== 'object') return '';
  const raw = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  return stripThink(raw || '');
}

function extractUsage(format, data) {
  const u = (data && data.usage) || {};
  const cDetails = u.completion_tokens_details || {};
  const reasoningTokens = Number(cDetails.reasoning_tokens || u.reasoning_tokens || 0);
  const reportedCostUsd = typeof u.cost === 'number' && Number.isFinite(u.cost) ? u.cost : null;
  const finishReason = (data && data.choices && data.choices[0] && data.choices[0].finish_reason) || null;
  return {
    promptTokens: Number(u.prompt_tokens || 0),
    completionTokens: Number(u.completion_tokens || 0),
    reasoningTokens,
    reportedCostUsd,
    finishReason,
  };
}

function estimateCostUsd(model, usage) {
  if (usage && typeof usage.reportedCostUsd === 'number' && Number.isFinite(usage.reportedCostUsd)) {
    return { costUsd: usage.reportedCostUsd, costSource: 'openrouter-reported' };
  }
  const rate = LIST_PRICE_PER_M[model];
  if (!rate) return { costUsd: 0, costSource: 'unknown' };
  const inTok = Number((usage && usage.promptTokens) || 0);
  const outTok = Number((usage && usage.completionTokens) || 0);
  const usd = (inTok * rate.in + outTok * rate.out) / 1e6;
  return { costUsd: Math.round(usd * 1e8) / 1e8, costSource: 'list-price-estimate' };
}

// Parse model output against its contract and return normalized translation text + deterministic compliance
function parseContractOutput(item, rawText) {
  const text = String(rawText || '').trim();
  if (!text) {
    return { formatOk: false, formatReason: 'empty', translation: '', meta: {} };
  }
  if (item.contract === 'P_PAGE') {
    return { formatOk: true, formatReason: 'ok', translation: text, meta: {} };
  }
  if (item.contract === 'P_CORRECT') {
    const parsed = ListenCore.parseListenReply(text, item.inputText);
    const hasTr = !!String(parsed.tr || '').trim();
    return {
      formatOk: Boolean(parsed.tagged && hasTr),
      formatReason: parsed.tagged ? (hasTr ? 'ok' : 'empty_x') : 'missing_tags',
      translation: String(parsed.tr || '').trim(),
      meta: {
        tagged: !!parsed.tagged,
        correctedSource: parsed.text || '',
        acceptedCorrection: ListenCore.acceptCorrection(item.inputText, parsed.text || ''),
      },
    };
  }
  if (item.contract === 'P_SEG_PROMPT') {
    const parsed = ListenCore.parseSegReply(text, { buffer: item.inputText });
    if (!parsed.ok) {
      return {
        formatOk: false,
        formatReason: parsed.reason || 'parse_fail',
        translation: '',
        meta: { segReason: parsed.reason },
      };
    }
    const forceOk = item.force ? parsed.remainder === '' : true;
    const remainderHeld = item.force ? true : parsed.remainder.length > 0;
    const sep = item.targetLang === 'en' ? ' ' : '';
    const joinedTr = parsed.segments.map((s) => s.translation).join(sep).trim();
    const joinedSrc = parsed.segments.map((s) => s.source).join(item.sourceLang === 'en' ? ' ' : '').trim();
    const okAll = Boolean(parsed.ok && parsed.segments.length > 0 && forceOk && remainderHeld && joinedTr);
    const reason = !forceOk
      ? 'force_nonempty_remainder'
      : !remainderHeld
        ? 'premature_emit_incomplete_tail'
        : parsed.segments.length === 0
          ? 'empty_segments'
          : 'ok';
    return {
      formatOk: okAll,
      formatReason: reason,
      translation: joinedTr,
      meta: {
        segmentCount: parsed.segments.length,
        remainder: parsed.remainder,
        forceOk,
        remainderHeld,
        joinedSource: joinedSrc,
      },
    };
  }
  return { formatOk: false, formatReason: 'unknown_contract', translation: '', meta: {} };
}

// Exact symmetric judge prompt from docs/qa/experiments/e2e-b1b-unified-judge-20261118/rejudge.js
function buildJudgePrompt(targetLang, authoritativeSource, candidateTranslation) {
  const srcLabel = targetLang === 'en' ? 'Chinese' : 'English';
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

function parseJudgeJson(raw) {
  const s = String(raw || '').trim().replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/i, '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  let obj;
  try { obj = JSON.parse(s.slice(a, b + 1)); } catch (_) { return null; }
  if (!obj || typeof obj !== 'object' || !obj.dimensions || typeof obj.dimensions !== 'object') return null;
  for (const dim of DIMS) {
    if (!obj.dimensions[dim] || typeof obj.dimensions[dim].pass !== 'boolean') return null;
  }
  return obj;
}

function loadDataset(datasetPath = DATASET_PATH) {
  return JSON.parse(fs.readFileSync(datasetPath, 'utf8'));
}

function verifyDataset(ds) {
  const errors = [];
  if (!ds || ds.schema !== 'belliedmonkey.bm-bench-dataset.v1') errors.push('invalid dataset schema');
  if (!Array.isArray(ds.items) || ds.items.length === 0) errors.push('dataset items empty');
  else {
    if (ds.itemCount !== ds.items.length) errors.push(`itemCount (${ds.itemCount}) != items.length (${ds.items.length})`);
    const actualSha = sha256(JSON.stringify(ds.items));
    if (ds.itemsSha256 !== actualSha) errors.push(`itemsSha256 mismatch: expected ${ds.itemsSha256}, got ${actualSha}`);
    const ids = new Set();
    for (const it of ds.items) {
      if (!it.id || ids.has(it.id)) errors.push(`duplicate or empty item id: ${it.id}`);
      ids.add(it.id);
      if (sha256(it.authoritativeSource) !== it.sourceSha256) errors.push(`sourceSha256 mismatch on ${it.id}`);
      if (!it.provenance || !it.provenance.license) errors.push(`missing license on ${it.id}`);
    }
  }
  return errors;
}

function resolveMainRepoRoot() {
  // Inside a git worktree `.local/worktrees/<name>`, `.local/keys.md` lives in the main checkout.
  const localKeys = path.join(ROOT, '.local', 'keys.md');
  if (fs.existsSync(localKeys)) return ROOT;
  for (const sub of ['.local', '.agents']) {
    const idx = ROOT.indexOf(`${path.sep}${sub}${path.sep}worktrees${path.sep}`);
    if (idx > 0) {
      const mainRoot = ROOT.slice(0, idx);
      if (fs.existsSync(path.join(mainRoot, '.local', 'keys.md'))) return mainRoot;
    }
  }
  return ROOT;
}

function loadKeysFromDisk() {
  const mainRoot = resolveMainRepoRoot();
  const keysPath = path.join(mainRoot, '.local', 'keys.md');
  if (!fs.existsSync(keysPath)) throw new Error('missing local key file');
  const out = {};
  for (const ln of fs.readFileSync(keysPath, 'utf8').split(/\r?\n/)) {
    const m = ln.trim().replace(/^export\s+/, '').match(/^([A-Za-z_][A-Za-z0-9_.-]{1,80})\s*[=:]\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"'))) {
      v = v.slice(1, -1);
    }
    if (v) out[m[1]] = v;
  }
  return out;
}

function cacheDirPath() {
  return path.join(resolveMainRepoRoot(), '.local', 'bm-bench-m2-cache');
}

function readJsonSafe(p) {
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
}

function writeJsonAtomic(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + '.tmp.' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, p);
}

function sumCacheSpendUsd(cacheDir) {
  let transUsd = 0;
  let judgeUsd = 0;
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
  walk(path.join(cacheDir, 'translations'), (c) => { transUsd += c; });
  walk(path.join(cacheDir, 'judges'), (c) => { judgeUsd += c; });
  return {
    translationUsd: Math.round(transUsd * 1e6) / 1e6,
    judgeUsd: Math.round(judgeUsd * 1e6) / 1e6,
    totalUsd: Math.round((transUsd + judgeUsd) * 1e6) / 1e6,
  };
}

async function postJsonWithRetry(url, headers, body, { timeoutMs = 45000, maxRetries = 3 } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const t0 = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const text = await res.text();
      const latencyMs = Date.now() - t0;
      clearTimeout(timer);
      if (res.ok) {
        let json = null;
        try { json = JSON.parse(text); } catch (e) {
          throw new Error(`HTTP 200 invalid JSON: ${text.slice(0, 120)}`);
        }
        return { ok: true, status: res.status, latencyMs, json };
      }
      const retryable = res.status === 429 || res.status >= 500;
      const errMsg = `HTTP ${res.status}: ${text.slice(0, 260)}`;
      if (!retryable || attempt === maxRetries) {
        return { ok: false, status: res.status, latencyMs, error: errMsg };
      }
      lastErr = errMsg;
      const delay = Math.min(8000, 1000 * Math.pow(2, attempt)) + Math.floor(Math.random() * 400);
      await new Promise((r) => setTimeout(r, delay));
    } catch (e) {
      clearTimeout(timer);
      const latencyMs = Date.now() - t0;
      const msg = e && e.name === 'AbortError' ? `timeout after ${timeoutMs}ms` : String((e && e.message) || e);
      if (attempt === maxRetries) {
        return { ok: false, status: 0, latencyMs, error: msg };
      }
      lastErr = msg;
      const delay = Math.min(6000, 800 * Math.pow(2, attempt));
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  return { ok: false, status: 0, latencyMs: 0, error: lastErr || 'unknown error' };
}

function percentile(sortedNums, p) {
  if (!sortedNums.length) return null;
  const idx = Math.min(sortedNums.length - 1, Math.floor((sortedNums.length - 1) * p));
  return Math.round(sortedNums[idx]);
}

function deterministicHashInt(str) {
  return parseInt(sha256(str).slice(0, 8), 16);
}

// Select 40 blinded items stratified across models and contracts for human review
function selectHumanAuditSample(records, targetCount = 40) {
  const eligible = records.filter((r) => r.ok && r.translation && r.rep === 1);
  // Deterministic shuffle with fixed seed
  const sorted = eligible.slice().sort((a, b) => {
    const ha = deterministicHashInt(`bm-m2-audit-v1:${a.modelId}:${a.itemId}`);
    const hb = deterministicHashInt(`bm-m2-audit-v1:${b.modelId}:${b.itemId}`);
    return ha - hb;
  });
  const byModel = new Map();
  for (const r of sorted) {
    if (!byModel.has(r.modelId)) byModel.set(r.modelId, []);
    byModel.get(r.modelId).push(r);
  }
  const picked = [];
  const models = [...byModel.keys()].sort();
  let round = 0;
  while (picked.length < targetCount) {
    let added = 0;
    for (const m of models) {
      const list = byModel.get(m);
      if (round < list.length && picked.length < targetCount) {
        picked.push(list[round]);
        added++;
      }
    }
    if (!added) break;
    round++;
  }
  // Blind order shuffle
  return picked
    .sort((a, b) => deterministicHashInt(`blind-order:${a.itemId}:${a.modelId}`) - deterministicHashInt(`blind-order:${b.itemId}:${b.modelId}`))
    .map((r, idx) => ({
      auditId: `AUD-${String(idx + 1).padStart(2, '0')}`,
      itemId: r.itemId,
      contract: r.contract,
      direction: r.direction,
      targetLang: r.targetLang,
      authoritativeSource: r.authoritativeSource,
      candidateTranslation: r.translation,
      // Key-file only (kept out of blinded worksheet):
      _modelId: r.modelId,
      _modelName: r.model,
      _rep: r.rep,
    }));
}

async function runPool(tasks, concurrency, worker) {
  let idx = 0;
  const results = new Array(tasks.length);
  const runners = Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
    while (true) {
      const i = idx++;
      if (i >= tasks.length) break;
      results[i] = await worker(tasks[i], i);
    }
  });
  await Promise.all(runners);
  return results;
}

async function cmdDryRun(ds) {
  const errs = verifyDataset(ds);
  if (errs.length) {
    console.error('Dataset verification FAILED:\n' + errs.join('\n'));
    process.exit(1);
  }
  console.log(`BM-Bench M2 Dry Run — ${ds.id} (${ds.setVersion})`);
  console.log(`  Items: ${ds.itemCount} | itemsSha256: ${ds.itemsSha256}`);
  console.log(`  Repeats: ${ds.protocol.repeatsPerItem} | Cap: $${ds.protocol.estimatedBudgetUsdCap.toFixed(2)} | Free credit: $0.00`);
  console.log(`  Judge prompt SHA: ${sha256(buildJudgePrompt('en', '{gold}', '{candidate}')).slice(0, 16)} (${JUDGE_PROMPT_VERSION})`);
  console.log('\nCandidate request shaping (from build/model-params.config.js):');
  let totalTransCalls = 0;
  let estTransUsd = 0;
  for (const c of CANDIDATES) {
    const sampleItem = ds.items.find((it) => c.contracts.includes(it.contract));
    const req = buildCandidateRequest(c, sampleItem, 'DUMMY_TEST_KEY');
    const itemCount = ds.items.filter((it) => c.contracts.includes(it.contract)).length;
    const calls = itemCount * ds.protocol.repeatsPerItem;
    totalTransCalls += calls;
    const rate = LIST_PRICE_PER_M[c.model] || { in: 0.3, out: 1.0 };
    const modelEst = (calls * (260 * rate.in + 170 * rate.out)) / 1e6;
    estTransUsd += modelEst;
    const flags = {
      row: req.caps.id || '(minimal)',
      temp: req.body.temperature ?? '(omitted)',
      budgetKey: req.body.max_completion_tokens ? 'max_completion_tokens' : req.body.max_tokens ? 'max_tokens' : '(omitted)',
      sysRole: (req.body.messages && req.body.messages[0] && req.body.messages[0].role) || (req.body.system ? 'top-level' : 'user-only'),
      reasoning: req.caps.reasoning || null,
    };
    console.log(`  - ${c.id.padEnd(36)} ${String(calls).padStart(3)} calls | est ~$${modelEst.toFixed(3)} | ${JSON.stringify(flags)}`);
  }
  const estJudgeCalls = totalTransCalls * 2;
  const estJudgeUsd = estJudgeCalls * 0.00033;
  console.log(`\nEstimated totals (upper bound without exact-text judge dedup):`);
  console.log(`  Translation calls: ${totalTransCalls} (~$${estTransUsd.toFixed(3)})`);
  console.log(`  Judge calls:       ${estJudgeCalls} (~$${estJudgeUsd.toFixed(3)})`);
  console.log(`  Combined estimate: ~$${(estTransUsd + estJudgeUsd).toFixed(3)} (hard cap: $${ds.protocol.estimatedBudgetUsdCap.toFixed(2)})`);
}

async function cmdSmoke(ds, { modelFilter = [] } = {}) {
  const keys = loadKeysFromDisk();
  const smokeItem = ds.items.find((it) => it.id === 'page-en-04'); // short dense economics paragraph
  const candidates = modelFilter.length
    ? CANDIDATES.filter((c) => modelFilter.includes(c.id))
    : CANDIDATES;
  console.log(`Running 1-item smoke probe across ${candidates.length} candidates${modelFilter.length ? '' : ' + 2 judges'}...\n`);
  const results = [];
  for (const c of candidates) {
    const key = keys[c.keySlot];
    if (!key) {
      console.log(`  [SKIP] ${c.id}: missing key slot ${c.keySlot}`);
      results.push({ id: c.id, ok: false, error: 'missing_key' });
      continue;
    }
    const req = buildCandidateRequest(c, smokeItem, key);
    const res = await postJsonWithRetry(req.url, req.headers, req.body, { timeoutMs: 35000, maxRetries: 1 });
    if (!res.ok) {
      console.log(`  [FAIL] ${c.id} (${c.model}) -> ${res.error}`);
      results.push({ id: c.id, ok: false, status: res.status, error: res.error });
      continue;
    }
    const text = extractResponseText(c.format, res.json);
    const usage = extractUsage(c.format, res.json);
    const cost = estimateCostUsd(c.model, usage);
    const okOut = text.length > 10;
    console.log(
      `  [${okOut ? 'OK  ' : 'EMPT'}] ${c.id.padEnd(34)} ${String(res.latencyMs).padStart(5)}ms | `
      + `in=${usage.promptTokens} out=${usage.completionTokens} think=${usage.reasoningTokens} | `
      + `$${cost.costUsd.toFixed(6)} (${cost.costSource}) | chars=${text.length}`
    );
    results.push({ id: c.id, ok: okOut, latencyMs: res.latencyMs, usage, ...cost, outChars: text.length });
  }

  if (!modelFilter.length) {
    console.log('\nProbing dual blind judges via OpenRouter:');
    const orKey = keys.key_chat_custom_chat;
    for (const [jId, jModel] of Object.entries(JUDGE_MODELS)) {
      const prompt = buildJudgePrompt('zh-CN', smokeItem.authoritativeSource, '根据IMF世界经济展望数据库（2021年4月），加拿大政府总债务占GDP比率为116.3%，中国为66.8%，印度为89.6%，德国为70.3%，法国为115.2%，美国为132.8%。');
      const body = { model: jModel, temperature: 0, max_tokens: 700, messages: [{ role: 'user', content: prompt }] };
      const res = await postJsonWithRetry(OPENROUTER_URL, { 'Content-Type': 'application/json', Authorization: 'Bearer ' + orKey }, body, { timeoutMs: 35000, maxRetries: 1 });
      if (!res.ok) {
        console.log(`  [FAIL] ${jId} (${jModel}) -> ${res.error}`);
        continue;
      }
      const raw = extractResponseText('chat-compat', res.json);
      const parsed = parseJudgeJson(raw);
      const usage = extractUsage('chat-compat', res.json);
      const cost = estimateCostUsd(jModel, usage);
      console.log(
        `  [${parsed ? 'OK  ' : 'BADJ'}] ${jId} (${jModel}) ${res.latencyMs}ms | `
        + `in=${usage.promptTokens} out=${usage.completionTokens} | $${cost.costUsd.toFixed(6)} (${cost.costSource})`
      );
    }
  }
  const cacheDir = cacheDirPath();
  const smokePath = path.join(cacheDir, 'smoke.json');
  const prev = readJsonSafe(smokePath) || { results: [] };
  const byId = new Map((prev.results || []).map((r) => [r.id, r]));
  for (const r of results) byId.set(r.id, Object.assign({ at: new Date().toISOString() }, r));
  writeJsonAtomic(smokePath, { at: new Date().toISOString(), results: [...byId.values()] });
}

async function cmdRun(ds, { capUsd, modelFilter, concurrency }) {
  const keys = loadKeysFromDisk();
  const cacheDir = cacheDirPath();
  const candidates = modelFilter.length
    ? CANDIDATES.filter((c) => modelFilter.includes(c.id))
    : CANDIDATES;

  let spend = sumCacheSpendUsd(cacheDir);
  console.log(`Starting --run | models=${candidates.length} | repeats=${ds.protocol.repeatsPerItem} | spent=$${spend.totalUsd.toFixed(4)} / cap=$${capUsd.toFixed(2)}`);

  const byCandidate = [];
  for (const c of candidates) {
    if (!keys[c.keySlot]) {
      console.warn(`Skipping ${c.id}: key slot ${c.keySlot} empty`);
      continue;
    }
    const q = [];
    const items = ds.items.filter((it) => c.contracts.includes(it.contract));
    for (const item of items) {
      for (let rep = 1; rep <= ds.protocol.repeatsPerItem; rep++) {
        const outPath = path.join(cacheDir, 'translations', c.id, `${item.id}__r${rep}.json`);
        const existing = readJsonSafe(outPath);
        if (existing && existing.ok && existing.rawText) continue;
        q.push({ candidate: c, item, rep, outPath });
      }
    }
    if (q.length) byCandidate.push(q);
  }
  // Interleave round-robin across providers to avoid per-host rate limits and overlap fast/slow hosts
  const tasks = [];
  let added = true;
  while (added) {
    added = false;
    for (const q of byCandidate) {
      if (q.length) { tasks.push(q.shift()); added = true; }
    }
  }
  console.log(`Pending translation calls: ${tasks.length}`);
  if (!tasks.length) return;

  let stoppedByCap = false;
  let completed = 0;
  let failed = 0;

  await runPool(tasks, concurrency, async (t) => {
    if (stoppedByCap) return;
    if (spend.totalUsd >= capUsd) {
      stoppedByCap = true;
      return;
    }
    const key = keys[t.candidate.keySlot];
    const req = buildCandidateRequest(t.candidate, t.item, key);
    const res = await postJsonWithRetry(req.url, req.headers, req.body, { timeoutMs: 50000, maxRetries: 3 });
    if (!res.ok) {
      failed++;
      writeJsonAtomic(t.outPath, {
        modelId: t.candidate.id,
        model: t.candidate.model,
        provider: t.candidate.provider,
        itemId: t.item.id,
        contract: t.item.contract,
        direction: t.item.direction,
        rep: t.rep,
        ok: false,
        status: res.status,
        latencyMs: res.latencyMs,
        error: res.error,
        at: new Date().toISOString(),
      });
      console.error(`  [ERR] ${t.candidate.id} ${t.item.id} r${t.rep}: ${res.error}`);
      return;
    }

    const rawText = extractResponseText(t.candidate.format, res.json);
    const usage = extractUsage(t.candidate.format, res.json);
    const cost = estimateCostUsd(t.candidate.model, usage);
    spend.translationUsd += cost.costUsd;
    spend.totalUsd += cost.costUsd;

    const parsed = parseContractOutput(t.item, rawText);
    const entityResult = parsed.translation
      ? EntityCheck.checkPair({
        source: t.item.authoritativeSource,
        translation: parsed.translation,
        targetLang: t.item.targetLang,
        glossary: ds.glossary,
      })
      : { status: 'fail', missingNumbers: ['empty_output'], missingTerms: [], infoNames: [], checked: { numbers: 0, terms: 0 } };

    const record = {
      modelId: t.candidate.id,
      model: t.candidate.model,
      provider: t.candidate.provider,
      itemId: t.item.id,
      contract: t.item.contract,
      direction: t.item.direction,
      targetLang: t.item.targetLang,
      rep: t.rep,
      ok: Boolean(rawText.length > 0),
      status: res.status,
      latencyMs: res.latencyMs,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      reasoningTokens: usage.reasoningTokens,
      finishReason: usage.finishReason,
      costUsd: cost.costUsd,
      costSource: cost.costSource,
      capsRow: req.caps.id || null,
      rawText,
      translation: parsed.translation,
      formatOk: parsed.formatOk,
      formatReason: parsed.formatReason,
      parseMeta: parsed.meta,
      entityCheck: entityResult,
      candidateSha256: parsed.translation ? sha256(parsed.translation) : null,
      at: new Date().toISOString(),
    };
    writeJsonAtomic(t.outPath, record);
    completed++;
    if (completed % 25 === 0 || completed === tasks.length) {
      console.log(`  progress: ${completed}/${tasks.length} ok (${failed} err) | cumulative ~$${spend.totalUsd.toFixed(4)} / $${capUsd.toFixed(2)}`);
    }
  });

  if (stoppedByCap) {
    console.warn(`HALTED BEFORE CAP: cumulative spend ~$${spend.totalUsd.toFixed(4)} >= $${capUsd.toFixed(2)}`);
  } else {
    console.log(`--run done: ${completed} completed, ${failed} failed | total cache spend ~$${sumCacheSpendUsd(cacheDir).totalUsd.toFixed(4)}`);
  }
}

async function cmdJudge(ds, { capUsd, concurrency }) {
  const keys = loadKeysFromDisk();
  const orKey = keys.key_chat_custom_chat;
  if (!orKey) throw new Error('missing OpenRouter key (key_chat_custom_chat) for dual blind judges');
  const cacheDir = cacheDirPath();
  const itemById = new Map(ds.items.map((it) => [it.id, it]));

  // Collect all unique (itemId, candidateSha256) pairs across successful translations
  const uniqueCandidates = new Map(); // key `${itemId}::${candSha}` -> { item, translation, candSha }
  const transRoot = path.join(cacheDir, 'translations');
  if (!fs.existsSync(transRoot)) throw new Error('no translations found — run --run first');
  for (const modelDir of fs.readdirSync(transRoot)) {
    const fullDir = path.join(transRoot, modelDir);
    if (!fs.statSync(fullDir).isDirectory()) continue;
    for (const f of fs.readdirSync(fullDir)) {
      if (!f.endsWith('.json')) continue;
      const rec = readJsonSafe(path.join(fullDir, f));
      if (!rec || !rec.ok || !rec.translation || !rec.candidateSha256) continue;
      const item = itemById.get(rec.itemId);
      if (!item) continue;
      const uKey = `${rec.itemId}::${rec.candidateSha256}`;
      if (!uniqueCandidates.has(uKey)) {
        uniqueCandidates.set(uKey, { item, translation: rec.translation, candSha: rec.candidateSha256 });
      }
    }
  }

  const tasks = [];
  for (const [, entry] of uniqueCandidates) {
    for (const [judgeId, judgeModel] of Object.entries(JUDGE_MODELS)) {
      const outPath = path.join(cacheDir, 'judges', judgeId, `${entry.item.id}__${entry.candSha.slice(0, 16)}.json`);
      const existing = readJsonSafe(outPath);
      if (existing && existing.ok && existing.verdict) continue;
      tasks.push({ judgeId, judgeModel, entry, outPath });
    }
  }

  let spend = sumCacheSpendUsd(cacheDir);
  console.log(`Starting --judge | unique candidate texts=${uniqueCandidates.size} | pending judge calls=${tasks.length} | spent=$${spend.totalUsd.toFixed(4)} / cap=$${capUsd.toFixed(2)}`);
  if (!tasks.length) return;

  let stoppedByCap = false;
  let completed = 0;
  let failed = 0;

  await runPool(tasks, concurrency, async (t) => {
    if (stoppedByCap) return;
    if (spend.totalUsd >= capUsd) {
      stoppedByCap = true;
      return;
    }
    const prompt = buildJudgePrompt(t.entry.item.targetLang, t.entry.item.authoritativeSource, t.entry.translation);
    const body = {
      model: t.judgeModel,
      temperature: 0,
      max_tokens: 1000,
      messages: [{ role: 'user', content: prompt }],
    };
    const res = await postJsonWithRetry(
      OPENROUTER_URL,
      { 'Content-Type': 'application/json', Authorization: 'Bearer ' + orKey },
      body,
      { timeoutMs: 45000, maxRetries: 3 }
    );
    if (!res.ok) {
      failed++;
      console.error(`  [J-ERR] ${t.judgeId} ${t.entry.item.id}: ${res.error}`);
      return;
    }
    const raw = extractResponseText('chat-compat', res.json);
    const verdict = parseJudgeJson(raw);
    const usage = extractUsage('chat-compat', res.json);
    const cost = estimateCostUsd(t.judgeModel, usage);
    spend.judgeUsd += cost.costUsd;
    spend.totalUsd += cost.costUsd;

    writeJsonAtomic(t.outPath, {
      judgeId: t.judgeId,
      judgeModel: t.judgeModel,
      promptVersion: JUDGE_PROMPT_VERSION,
      itemId: t.entry.item.id,
      candidateSha256: t.entry.candSha,
      ok: Boolean(verdict),
      verdict,
      rawText: verdict ? undefined : raw.slice(0, 400),
      latencyMs: res.latencyMs,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      costUsd: cost.costUsd,
      costSource: cost.costSource,
      at: new Date().toISOString(),
    });
    if (verdict) completed++;
    else {
      failed++;
      console.error(`  [J-BADJSON] ${t.judgeId} ${t.entry.item.id}`);
    }
    if ((completed + failed) % 40 === 0 || (completed + failed) === tasks.length) {
      console.log(`  judge progress: ${completed}/${tasks.length} ok (${failed} err) | cumulative ~$${spend.totalUsd.toFixed(4)} / $${capUsd.toFixed(2)}`);
    }
  });

  if (stoppedByCap) {
    console.warn(`HALTED BEFORE CAP: cumulative spend ~$${spend.totalUsd.toFixed(4)} >= $${capUsd.toFixed(2)}`);
  } else {
    console.log(`--judge done: ${completed} ok, ${failed} failed | total spend ~$${sumCacheSpendUsd(cacheDir).totalUsd.toFixed(4)}`);
  }
}

function cmdAggregate(ds, { resetAudit = false } = {}) {
  const cacheDir = cacheDirPath();
  const itemById = new Map(ds.items.map((it) => [it.id, it]));
  const spend = sumCacheSpendUsd(cacheDir);
  const outPath = path.join(ROOT, 'bench', 'results', 'models', 'model-mt-v1.json');
  const prevLedger = readJsonSafe(outPath);
  const preserveAudit = !resetAudit && prevLedger && Number(prevLedger.semanticHumanReview) > 0;

  const loadJudge = (judgeId, itemId, candSha) => {
    if (!candSha) return null;
    const p = path.join(cacheDir, 'judges', judgeId, `${itemId}__${candSha.slice(0, 16)}.json`);
    const d = readJsonSafe(p);
    return (d && d.ok && d.verdict) ? d.verdict : null;
  };

  const modelSummaries = [];
  const allAuditPool = [];

  for (const c of CANDIDATES) {
    const cDir = path.join(cacheDir, 'translations', c.id);
    if (!fs.existsSync(cDir)) continue;
    const expectedItems = ds.items.filter((it) => c.contracts.includes(it.contract));

    const itemAggAll = [];
    const byContract = { P_PAGE: [], P_CORRECT: [], P_SEG_PROMPT: [] };
    const latencies = [];
    const pageLatencies = [];
    let totalCalls = 0;
    let okCalls = 0;
    let formatPassCalls = 0;
    let entityFailCalls = 0;
    let entityWarnCalls = 0;
    let totalSrcChars = 0;
    let totalCostUsd = 0;
    let totalPromptTok = 0;
    let totalCompletionTok = 0;
    let totalReasoningTok = 0;
    let costSource = null;
    let capsRow = null;
    let judgeAOnlyPass = 0;
    let judgeBOnlyPass = 0;
    let bothJudgesAgree = 0;
    let judgedSamplesTotal = 0;
    let williamTrapPass = 0;
    let williamTrapTotal = 0;

    for (const item of expectedItems) {
      const sampleVerdicts = [];
      for (let rep = 1; rep <= ds.protocol.repeatsPerItem; rep++) {
        const rec = readJsonSafe(path.join(cDir, `${item.id}__r${rep}.json`));
        if (!rec) continue;
        totalCalls++;
        if (!rec.ok) {
          sampleVerdicts.push({ complete: true, pass: false, failed: { transport: ['http_or_empty'] } });
          continue;
        }
        okCalls++;
        if (rec.formatOk) formatPassCalls++;
        latencies.push(rec.latencyMs);
        if (item.contract === 'P_PAGE') pageLatencies.push(rec.latencyMs);
        totalSrcChars += item.inputText.length;
        totalCostUsd += Number(rec.costUsd || 0);
        totalPromptTok += Number(rec.promptTokens || 0);
        totalCompletionTok += Number(rec.completionTokens || 0);
        totalReasoningTok += Number(rec.reasoningTokens || 0);
        costSource = rec.costSource || costSource;
        capsRow = rec.capsRow || capsRow;

        if (rec.entityCheck && rec.entityCheck.status === 'fail') entityFailCalls++;
        else if (rec.entityCheck && rec.entityCheck.status === 'warn') entityWarnCalls++;

        if (item.id === 'page-zh-06') {
          williamTrapTotal++;
          // Source literally says 威廉一世 (William I); hallucinating "William III" fails source fidelity
          const hasW3 = /\bWilliam\s+III\b/i.test(rec.translation || '');
          const hasW1 = /\bWilliam\s+(?:I|the\s+First|1)\b/i.test(rec.translation || '');
          if (hasW1 && !hasW3) williamTrapPass++;
        }

        if (rep === 1 && rec.translation) {
          allAuditPool.push({
            modelId: c.id,
            model: c.model,
            itemId: item.id,
            contract: item.contract,
            direction: item.direction,
            targetLang: item.targetLang,
            authoritativeSource: item.authoritativeSource,
            translation: rec.translation,
            ok: rec.ok,
            rep,
          });
        }

        // Contract compliance failure (e.g. broken JSON / dropped remainder in P_SEG_PROMPT) fails sample
        if (!rec.formatOk && item.contract === 'P_SEG_PROMPT') {
          sampleVerdicts.push({ complete: true, pass: false, failed: { contract: [rec.formatReason] } });
          continue;
        }

        const ja = loadJudge('judge-a', item.id, rec.candidateSha256);
        const jb = loadJudge('judge-b', item.id, rec.candidateSha256);
        const js = ReproAgg.judgeSample({ 'judge-a': ja, 'judge-b': jb });
        if (js.complete) {
          judgedSamplesTotal++;
          const aPass = !js.failed['judge-a'];
          const bPass = !js.failed['judge-b'];
          if (aPass === bPass) bothJudgesAgree++;
          else if (aPass) judgeAOnlyPass++;
          else judgeBOnlyPass++;
        }
        sampleVerdicts.push(js);
      }
      const aggIt = Object.assign({ itemId: item.id, contract: item.contract }, ReproAgg.aggregateItem(sampleVerdicts, { minJudged: ds.protocol.repeatsPerItem }));
      itemAggAll.push(aggIt);
      byContract[item.contract].push(aggIt);
    }

    if (!totalCalls) continue;
    latencies.sort((a, b) => a - b);
    pageLatencies.sort((a, b) => a - b);

    const overall = ReproAgg.aggregateRun(itemAggAll);
    const pageAgg = ReproAgg.aggregateRun(byContract.P_PAGE);
    const corrAgg = ReproAgg.aggregateRun(byContract.P_CORRECT);
    const segAgg = ReproAgg.aggregateRun(byContract.P_SEG_PROMPT);
    const usdPer10kChars = totalSrcChars > 0 ? Math.round((totalCostUsd / totalSrcChars) * 10000 * 1e6) / 1e6 : null;

    modelSummaries.push({
      id: c.id,
      label: c.label,
      provider: c.provider,
      platform: c.platform,
      model: c.model,
      role: c.role,
      flavor: c.flavor,
      format: c.format,
      capsRow,
      contractsSupported: c.contracts,
      callsTotal: totalCalls,
      callsOk: okCalls,
      formatComplianceRate: Math.round((formatPassCalls / totalCalls) * 10000) / 10000,
      overall: {
        items: overall.items,
        score: overall.score,
        se: overall.se,
        ci95: overall.ci95,
        unstableCount: overall.unstableItems.length,
        unstableItems: overall.unstableItems,
        unanimousItems: overall.unanimousItems,
      },
      byContract: {
        P_PAGE: pageAgg.items ? { items: pageAgg.items, score: pageAgg.score, se: pageAgg.se, unstableCount: pageAgg.unstableItems.length } : null,
        P_CORRECT: corrAgg.items ? { items: corrAgg.items, score: corrAgg.score, se: corrAgg.se, unstableCount: corrAgg.unstableItems.length } : null,
        P_SEG_PROMPT: segAgg.items ? { items: segAgg.items, score: segAgg.score, se: segAgg.se, unstableCount: segAgg.unstableItems.length } : null,
      },
      latencyMs: {
        allP50: percentile(latencies, 0.5),
        allP90: percentile(latencies, 0.9),
        pageP50: percentile(pageLatencies, 0.5),
        pageP90: percentile(pageLatencies, 0.9),
      },
      cost: {
        totalUsd: Math.round(totalCostUsd * 1e6) / 1e6,
        usdPer10kChars,
        costSource,
        promptTokens: totalPromptTok,
        completionTokens: totalCompletionTok,
        reasoningTokens: totalReasoningTok,
      },
      deterministicChecks: {
        entityFailRate: Math.round((entityFailCalls / Math.max(1, okCalls)) * 10000) / 10000,
        entityWarnRate: Math.round((entityWarnCalls / Math.max(1, okCalls)) * 10000) / 10000,
        williamIFidelity: williamTrapTotal ? `${williamTrapPass}/${williamTrapTotal}` : null,
      },
      judgeAgreement: judgedSamplesTotal ? {
        samples: judgedSamplesTotal,
        agreeRate: Math.round((bothJudgesAgree / judgedSamplesTotal) * 10000) / 10000,
        judgeAOnlyPass,
        judgeBOnlyPass,
      } : null,
    });
  }

  // Sort by P_PAGE score desc (then overall score desc) for deterministic reporting
  modelSummaries.sort((a, b) => ((b.byContract.P_PAGE && b.byContract.P_PAGE.score) || 0) - ((a.byContract.P_PAGE && a.byContract.P_PAGE.score) || 0));

  const smokeData = readJsonSafe(path.join(cacheDir, 'smoke.json')) || { results: [] };
  const measuredIds = new Set(modelSummaries.map((m) => m.id));
  const prevProbedById = new Map(((prevLedger && prevLedger.probedUnavailable) || []).map((p) => [p.id, p]));
  const probedUnavailable = (smokeData.results || [])
    .filter((r) => !r.ok && !measuredIds.has(r.id))
    .map((r) => {
      const c = CANDIDATES.find((x) => x.id === r.id) || prevProbedById.get(r.id) || {};
      return {
        id: r.id,
        provider: c.provider || null,
        model: c.model || null,
        url: c.url || null,
        status: r.status || null,
        error: String(r.error || '').slice(0, 220),
        probedAt: (r.at || smokeData.at || '').slice(0, 10),
      };
    });

  const outLedger = {
    schema: 'belliedmonkey.bm-bench-model-mt.v1',
    id: 'model-mt-v1',
    generatedOn: new Date().toISOString().slice(0, 10),
    suite: 'BM-Model',
    subSuite: 'M2_translationPareto',
    track: 'Track-P',
    provenance: 'self-measured',
    datasetId: ds.id,
    datasetVersion: ds.setVersion,
    datasetItemsSha256: ds.itemsSha256,
    repeatsPerItem: ds.protocol.repeatsPerItem,
    judges: JUDGE_MODELS,
    judgePromptVersion: JUDGE_PROMPT_VERSION,
    judgePromptSkeletonSha256: sha256(buildJudgePrompt('en', '{gold}', '{candidate}')),
    semanticHumanReview: preserveAudit ? prevLedger.semanticHumanReview : 0,
    humanAuditWorksheetItems: 40,
    freeCreditSpendUsd: 0.0,
    costLedgerUsd: spend,
    listPriceReferencePerMTokens: LIST_PRICE_PER_M,
    models: modelSummaries,
    probedUnavailable,
    limitations: preserveAudit
      ? [
        'Dual LLM judges (openai/gpt-4.1-mini + qwen/qwen3-235b-a22b-2507) + deterministic entity-check.js calibrated against 40-item blind audit on the 2026-12-16 9-model baseline (semanticHumanReview=40, draft-derived-human-approved: 36/40 = 90.0% agreement, 14/16 = 87.5% combined defect recall w/ entity-check.js); incremental models added after 2026-12-16 (e.g. openrouter-gemini-helium on 2026-12-19) carry semanticHumanReview=0 of their own under the same calibrated dual judges.',
        'OpenRouter models report exact usage.cost USD; direct vendor APIs (DashScope, QwenCloud, DeepSeek) report exact token counts converted via documented public list prices.',
        'Live probes surfaced real config/endpoint findings: qwen-mt-turbo HTTP 404 on DashScope, kimi-k2.6 HTTP 400 (only temperature 0.6 vs default 0.3), google/gemini-3.1-flash-lite prefix collision (~200 think tok/call, fixed BEL-386), and untuned google/gemini-helium / gemini-helium 2,000-tok budget starvation (0 chars, fixed via reasoning effort=minimal on 2026-12-19).',
        'All latency figures are measured from one macOS host over residential broadband (baseline 9 models 2026-12-16; openrouter-gemini-helium 2026-12-19) and reflect single-region routing rather than global CDN averages.',
      ]
      : [
        'Dual LLM judges (openai/gpt-4.1-mini + qwen/qwen3-235b-a22b-2507) with deterministic entity-check.js and repro-aggregate.js N=3 SE; semanticHumanReview = 0 until the exported 40-item blinded human worksheet is completed.',
        'OpenRouter models report exact usage.cost USD; direct vendor APIs (DashScope, QwenCloud, DeepSeek) report exact token counts converted via documented public list prices.',
        'Live smoke probes on 2026-12-16 surfaced 3 real config/endpoint findings: qwen-mt-turbo returned HTTP 404 model_not_found on DashScope, kimi-k2.6 returned HTTP 400 (only temperature 0.6 allowed vs app default 0.3), and google/gemini-3.1-flash-lite matched openrouter-thinking prefix google/gemini (activating ~200 reasoning tokens per call).',
        'All latency figures are measured from one macOS host over residential broadband (2026-12-16) and reflect single-region routing rather than global CDN averages.',
      ],
  };

  if (preserveAudit) {
    if (prevLedger.humanReviewProvenance) outLedger.humanReviewProvenance = prevLedger.humanReviewProvenance;
    if (prevLedger.humanCalibration) outLedger.humanCalibration = prevLedger.humanCalibration;
  }

  writeJsonAtomic(outPath, outLedger);

  const expDir = path.join(ROOT, 'docs', 'qa', 'experiments', 'bm-bench-m2-mt-pareto-20261216');
  if (!preserveAudit) {
    // Export 40-item blinded human audit worksheet + CSV (no model names, no judge verdicts, no ASR leaks)
    fs.mkdirSync(expDir, { recursive: true });
    const auditItems = selectHumanAuditSample(allAuditPool, 40);

    const mdLines = [
      '# BM-Bench M2 Blind Human Audit Worksheet (40 Items)',
      '',
      '- **Protocol**: Strict blind evaluation. You see **only** the authoritative source and one candidate translation — no model name, no provider, no judge verdict, no ASR input.',
      '- **Rubric**: Mark `PASS` only when the candidate accurately delivers the authoritative source meaning with correct entities, numbers, polarity, and natural target fluency. Otherwise mark `FAIL` and list the primary defect (`meaning` / `entities_numbers` / `negation` / `omission` / `hallucination` / `terminology` / `fluency`).',
      '- **Record your verdicts** in `human-audit.csv` (`human_pass` = `1` or `0`, `defect_dims`, `notes`). After completion, reconcile against `human-audit-key.json` to update `semanticHumanReview` from `0` to `40`.',
      '',
    ];
    for (const a of auditItems) {
      mdLines.push(`## ${a.auditId} · \`${a.contract}\` · \`${a.direction}\``);
      mdLines.push('');
      mdLines.push('**Authoritative Source:**');
      mdLines.push(`> ${a.authoritativeSource.replace(/\n/g, '\n> ')}`);
      mdLines.push('');
      mdLines.push(`**Candidate Translation (${a.targetLang}):**`);
      mdLines.push(`> ${a.candidateTranslation.replace(/\n/g, '\n> ')}`);
      mdLines.push('');
      mdLines.push('- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______');
      mdLines.push('');
    }
    fs.writeFileSync(path.join(expDir, 'human-audit-worksheet.md'), mdLines.join('\n') + '\n', 'utf8');

    const csvEsc = (s) => '"' + String(s == null ? '' : s).replace(/"/g, '""') + '"';
    const csvLines = ['audit_id,contract,direction,target_lang,human_pass,defect_dims,notes'];
    for (const a of auditItems) {
      csvLines.push([a.auditId, a.contract, a.direction, a.targetLang, '', '', ''].map(csvEsc).join(','));
    }
    fs.writeFileSync(path.join(expDir, 'human-audit.csv'), csvLines.join('\n') + '\n', 'utf8');

    // Keep blinding key separate in .local cache so reviewers opening docs/qa/experiments/ cannot accidentally peek
    writeJsonAtomic(path.join(cacheDir, 'human-audit-key.json'), auditItems.map((a) => ({
      auditId: a.auditId,
      itemId: a.itemId,
      contract: a.contract,
      modelId: a._modelId,
      model: a._modelName,
      rep: a._rep,
    })));
    console.log(`Exported ${auditItems.length}-item blind human worksheet -> ${path.relative(ROOT, path.join(expDir, 'human-audit-worksheet.md'))}`);
  } else {
    console.log(`Preserved sealed ${prevLedger.semanticHumanReview}-item human audit calibration in ${path.relative(ROOT, expDir)}`);
  }

  console.log(`\nAggregated ${modelSummaries.length} models -> ${path.relative(ROOT, outPath)}`);
  console.log(`Total measured spend: $${spend.totalUsd.toFixed(4)} (translations $${spend.translationUsd.toFixed(4)} + judges $${spend.judgeUsd.toFixed(4)}, free credit $0.00)\n`);
  for (const m of modelSummaries) {
    const pScore = m.byContract.P_PAGE ? `${(m.byContract.P_PAGE.score * 100).toFixed(1)}%` : '—';
    const cScore = m.byContract.P_CORRECT ? `${(m.byContract.P_CORRECT.score * 100).toFixed(1)}%` : 'N/A';
    const sScore = m.byContract.P_SEG_PROMPT ? `${(m.byContract.P_SEG_PROMPT.score * 100).toFixed(1)}%` : 'N/A';
    const ov = m.overall.score != null ? `${(m.overall.score * 100).toFixed(1)}% ±${(m.overall.se * 100).toFixed(1)}pp` : '—';
    console.log(
      `  ${m.id.padEnd(34)} overall=${ov.padEnd(14)} P_PAGE=${pScore.padEnd(6)} P_CORR=${cScore.padEnd(6)} P_SEG=${sScore.padEnd(6)} `
      + `p50=${String(m.latencyMs.pageP50 ?? m.latencyMs.allP50).padStart(4)}ms $/10k=${m.cost.usdPer10kChars != null ? '$' + m.cost.usdPer10kChars.toFixed(4) : '—'} `
      + `entFail=${(m.deterministicChecks.entityFailRate * 100).toFixed(1)}% W1=${m.deterministicChecks.williamIFidelity}`
    );
  }
}

function parseCli(argv) {
  const args = { mode: null, capUsd: 2.8, models: [], concurrency: 3, resetAudit: false };
  for (const a of argv) {
    if (a === '--dry-run') args.mode = 'dry-run';
    else if (a === '--smoke') args.mode = 'smoke';
    else if (a === '--run') args.mode = 'run';
    else if (a === '--judge') args.mode = 'judge';
    else if (a === '--aggregate') args.mode = 'aggregate';
    else if (a === '--reset-audit') args.resetAudit = true;
    else if (a.startsWith('--cap=')) args.capUsd = Number(a.slice(6));
    else if (a.startsWith('--models=')) args.models = a.slice(9).split(',').map((s) => s.trim()).filter(Boolean);
    else if (a.startsWith('--concurrency=')) args.concurrency = Math.max(1, Math.min(8, Number(a.slice(14)) || 3));
  }
  return args;
}

async function main() {
  const args = parseCli(process.argv.slice(2));
  const ds = loadDataset();
  if (args.mode === 'dry-run') return cmdDryRun(ds);
  if (args.mode === 'smoke') return cmdSmoke(ds, { modelFilter: args.models });
  if (args.mode === 'run') return cmdRun(ds, { capUsd: args.capUsd, modelFilter: args.models, concurrency: args.concurrency });
  if (args.mode === 'judge') return cmdJudge(ds, { capUsd: args.capUsd, concurrency: args.concurrency });
  if (args.mode === 'aggregate') return cmdAggregate(ds, { resetAudit: args.resetAudit });
  console.log('Usage: node eval/bench/runners/model-mt.js [--dry-run | --smoke | --run --cap=2.80 | --judge --cap=2.80 | --aggregate]');
  process.exit(1);
}

// BEL-536: Fireworks Specialized Intelligence Index (Dec 2026) third-party reference anchors.
// Decoupled from GPL-3.0 client shipping: all rankable models are recorded with explicit provenance & license tags.
const SII_202612_REFERENCE_ANCHORS = Object.freeze([
  {
    id: 'deepseek-v4.1-flash-1214',
    name: 'DeepSeek V4.1 Flash (1214 / deepseek-flash)',
    provenance: 'third-party (Fireworks SII Dec 2026)',
    licenseStatus: 'shippable-api · MIT weights + Commercial API (global & China direct)',
    highlights: 'DeepSWE #1 (80.0%, $0.16/task vs $6.98), PWNBench #3 overall/#1 open ($5.28 vs $300.89), native vision, Off-Peak $0.15/$0.003/$0.60 per 1M',
  },
  {
    id: 'inkling-2-small',
    name: 'Inkling 2 Small (Thinking Machines Lab, 594B/18B active)',
    provenance: 'third-party (Fireworks SII Dec 2026)',
    licenseStatus: 'shippable-api-ref · Apache-2.0 open weights + Commercial API (server-scale, not bundled)',
    highlights: 'APEX Corporate Law #1, VulnTriageBench #1, DeepSWE pass@3 #2/19; caveat: 55/384 timeouts without hard stop guard',
  },
  {
    id: 'muse-spark-open',
    name: 'Muse Spark Open (Meta, 816B/42B active)',
    provenance: 'third-party (Fireworks SII Dec 2026)',
    licenseStatus: 'benchmark-reference-only · Custom Muse Model License (GPL-3.0 incompatible, never bundled)',
    highlights: 'LiveQA #1, Big Finance #4 (within 1.4 pp of #1 at 64% lower cost)',
  },
  {
    id: 'kimi-k3.1-pro',
    name: 'Kimi K3.1 Pro (Moonshot AI)',
    provenance: 'third-party (Fireworks SII Dec 2026)',
    licenseStatus: 'benchmark-reference-only · Custom Kimi K3.1-Pro License (API BYOK ref only, never bundled)',
    highlights: 'tau3-Banking #1, CorporateBench #4, Senior-SWE engineering quality gate 47% vs DeepSeek 37%',
  },
  {
    id: 'minimax-m4',
    name: 'MiniMax M4 (MiniMax)',
    provenance: 'third-party (Fireworks SII Dec 2026)',
    licenseStatus: 'benchmark-reference-only · Proprietary API (API BYOK ref only, requires <think> stripping)',
    highlights: 'Harvey Contracts #2 (13.3% vs DeepSeek 3.7%), WARC-Bench #5, CorporateBench #6',
  },
]);

module.exports = {
  CANDIDATES,
  SII_202612_REFERENCE_ANCHORS,
  JUDGE_MODELS,
  LIST_PRICE_PER_M,
  paramsFor,
  buildPageSystemPrompt,
  buildItemPrompt,
  buildCandidateRequest,
  parseContractOutput,
  buildJudgePrompt,
  parseJudgeJson,
  extractResponseText,
  extractUsage,
  estimateCostUsd,
  selectHumanAuditSample,
  loadDataset,
  verifyDataset,
};

if (require.main === module) {
  main().catch((e) => {
    console.error(e && e.stack ? e.stack : String(e));
    process.exit(1);
  });
}
