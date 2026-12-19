#!/usr/bin/env node
'use strict';
// eval/colab/bel417/run_cloud_controls.js — BEL-417 4-Slice Cloud Control Sweep (BYOK, $0 free credit)
//
// Runs shipped cloud controls (deepseek-v4-flash, dashscope-qwen-plus, qwencloud-qwen3.7-plus,
// dashscope-qwen-mt-flash) on eval/bench/datasets/bel417-4slice-v1.json (120 frozen items).
// Enforces:
//   - $0 free credit (Byok.assertNotFreeCredit on every outbound request)
//   - Hard BYOK budget cap (default $0.25 USD)
//   - Zero secrets printed or saved to output JSON
//   - Resumable per-model cache under .local/bel417-work/

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const MAIN_ROOT = path.resolve(ROOT, '..', '..', '..'); // fallback to main checkout for .local/keys.md
const DATASET_PATH = path.join(ROOT, 'eval', 'bench', 'datasets', 'bel417-4slice-v1.json');
const OUT_DIR = path.join(ROOT, '.local', 'bel417-work');
const OUT_JSON = path.join(OUT_DIR, 'cloud_controls_outputs.json');

const Byok = require(path.join(ROOT, 'eval', 'bench', 'lib', 'byok.js'));
const MODEL_PARAMS = require(path.join(ROOT, 'build', 'model-params.config.js'));
const EntityCheck = require(path.join(ROOT, 'docs', 'qa', 'checks', 'entity-check.js'));

const LANG_NAMES = {
  'zh-CN': '简体中文',
  'zh-TW': '繁體中文',
  en: 'English',
  th: 'ไทย',
};

const LIST_PRICE_PER_M = {
  'deepseek-v4-flash': { in: 0.28, out: 0.42 },
  'qwen-plus': { in: 0.11, out: 0.28 },
  'qwen3.7-plus': { in: 0.40, out: 1.20 },
  'qwen-mt-flash': { in: 0.10, out: 0.30 },
};

const CLOUD_CANDIDATES = [
  {
    id: 'deepseek-v4-flash',
    label: 'deepseek-v4-flash (DeepSeek)',
    format: 'chat-compat',
    url: 'https://api.deepseek.com/v1/chat/completions',
    model: 'deepseek-v4-flash',
    keySlot: 'key_chat_deepseek',
  },
  {
    id: 'dashscope-qwen-plus',
    label: 'qwen-plus (DashScope CN)',
    format: 'chat-compat',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen-plus',
    keySlot: 'key_chat_qwen_china',
  },
  {
    id: 'qwencloud-qwen3.7-plus',
    label: 'qwen3.7-plus (QwenCloud)',
    format: 'chat-compat',
    url: 'https://maas.qwencloudapi.com/compatible-mode/v1/chat/completions',
    model: 'qwen3.7-plus',
    keySlot: 'key_chat_qwencloud_global',
  },
  {
    id: 'dashscope-qwen-mt-flash',
    label: 'qwen-mt-flash (DashScope MT)',
    format: 'translate-compat',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen-mt-flash',
    keySlot: 'key_chat_qwen_mt_china',
    keyFallbackSlot: 'key_chat_qwen_china',
  },
];

function buildSystemPrompt(item) {
  const name = LANG_NAMES[item.targetLang] || item.targetLang;
  let prompt = `You are a professional translator. Translate the user's text into ${name}.
Rules:
1. Output ONLY the translation — no explanations, notes, or extra content.
2. Preserve the original formatting and line breaks.
3. Keep code, URLs, and well-known brand / product / company names unchanged, but
   DO translate ordinary words, place names, and loanwords (including katakana) —
   never leave foreign-script text untranslated.
4. Make the translation natural and fluent in the target language.`;
  if (item.slice === 'ux09_subtitle') {
    prompt += '\n5. This is a single-line video subtitle: keep the Chinese translation natural, spoken, and concise enough to fit on one line without dropping any numbers, names, or core meaning.';
  }
  return prompt;
}

function mtLangName(code) {
  const k = String(code || '').trim().toLowerCase();
  if (k === 'zh-cn') return 'Chinese';
  if (k === 'zh-tw') return 'Traditional Chinese';
  if (k === 'en') return 'English';
  if (k === 'th') return 'Thai';
  return code;
}

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch (_) { return ''; }
}

function paramsFor(url, model) {
  const host = hostOf(url);
  const m = String(model || '').toLowerCase();
  let best = null;
  let bestLen = -1;
  for (const row of MODEL_PARAMS) {
    if (!row.hosts || !row.hosts.includes(host)) continue;
    const prefixes = row.models || [];
    if (!prefixes.length) {
      if (bestLen < 0) { best = row; bestLen = 0; }
      continue;
    }
    for (const p of prefixes) {
      if (m.startsWith(p) && p.length > bestLen) {
        best = row;
        bestLen = p.length;
      }
    }
  }
  return best || {};
}

async function callOne(cand, item, apiKey) {
  Byok.assertNotFreeCredit(apiKey, cand.url, cand.id);
  const t0 = Date.now();
  let body;
  if (cand.format === 'translate-compat') {
    body = {
      model: cand.model,
      messages: [{ role: 'user', content: item.inputText }],
      translation_options: {
        source_lang: mtLangName(item.sourceLang),
        target_lang: mtLangName(item.targetLang),
      },
    };
  } else {
    const caps = paramsFor(cand.url, cand.model);
    body = {
      model: cand.model,
      messages: [
        { role: 'system', content: buildSystemPrompt(item) },
        { role: 'user', content: item.inputText },
      ],
      max_tokens: 1024,
    };
    if (caps.temperature !== false) body.temperature = 0.2;
    if (caps.reasoning && caps.reasoning.enable_thinking === false) {
      body.enable_thinking = false;
    }
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const res = await fetch(cand.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    const latencyMs = Date.now() - t0;
    if (!res.ok) {
      return { ok: false, httpStatus: res.status, error: text.slice(0, 200), latencyMs, translation: '', costUsd: 0 };
    }
    const data = JSON.parse(text);
    const msg = data.choices && data.choices[0] && data.choices[0].message;
    const out = String((msg && msg.content) || '').trim();
    const u = data.usage || {};
    const inTok = Number(u.prompt_tokens || 0);
    const outTok = Number(u.completion_tokens || 0);
    const rate = LIST_PRICE_PER_M[cand.model] || { in: 0, out: 0 };
    const costUsd = (inTok * rate.in + outTok * rate.out) / 1e6;
    const ec = EntityCheck.checkPair({
      source: item.authoritativeSource,
      translation: out,
      targetLang: item.targetLang,
    });
    return {
      ok: Boolean(out),
      httpStatus: res.status,
      latencyMs,
      translation: out,
      promptTokens: inTok,
      completionTokens: outTok,
      costUsd: Math.round(costUsd * 1e8) / 1e8,
      entityFail: Boolean(ec && ec.status === 'fail'),
      entityWarn: Boolean(ec && ec.status === 'warn'),
      entityDetails: ec ? { status: ec.status, missingNumbers: ec.missingNumbers || [], missingTerms: ec.missingTerms || [] } : {},
    };
  } catch (err) {
    return { ok: false, httpStatus: 0, error: String(err.message || err).slice(0, 200), latencyMs: Date.now() - t0, translation: '', costUsd: 0 };
  } finally {
    clearTimeout(timer);
  }
}

async function runPool(tasks, concurrency) {
  const results = new Array(tasks.length);
  let next = 0;
  async function worker() {
    while (next < tasks.length) {
      const idx = next++;
      results[idx] = await tasks[idx]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker()));
  return results;
}

async function main() {
  const args = process.argv.slice(2);
  const capArg = args.find((a) => a.startsWith('--cap='));
  const capUsd = capArg ? Number(capArg.split('=')[1]) : 0.25;
  const concArg = args.find((a) => a.startsWith('--concurrency='));
  const concurrency = concArg ? Math.max(1, Number(concArg.split('=')[1])) : 4;
  const dryRun = args.includes('--dry-run');

  const ds = JSON.parse(fs.readFileSync(DATASET_PATH, 'utf8'));
  const keys = fs.existsSync(path.join(ROOT, '.local', 'keys.md'))
    ? Byok.loadKeysFromDisk(ROOT)
    : Byok.loadKeysFromDisk(MAIN_ROOT);

  fs.mkdirSync(OUT_DIR, { recursive: true });
  let existing = { schema: 'belliedmonkey.bel417-cloud-controls.v1', datasetSha256: ds.itemsSha256, models: {} };
  if (fs.existsSync(OUT_JSON)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(OUT_JSON, 'utf8'));
      if (parsed.datasetSha256 === ds.itemsSha256) existing = parsed;
    } catch (_) {}
  }

  let totalCostUsd = 0;
  for (const m of Object.values(existing.models || {})) {
    totalCostUsd += Number(m.totalCostUsd || 0);
  }

  if (dryRun) {
    console.log(`DRY-RUN: ${ds.items.length} items, ${CLOUD_CANDIDATES.length} cloud controls, cap=$${capUsd}`);
    for (const c of CLOUD_CANDIDATES) {
      const hasKey = Boolean(keys[c.keySlot] || (c.keyFallbackSlot && keys[c.keyFallbackSlot]));
      console.log(`  - ${c.id}: key=${hasKey ? 'PRESENT' : 'MISSING'}`);
    }
    return;
  }

  for (const cand of CLOUD_CANDIDATES) {
    const apiKey = keys[cand.keySlot] || (cand.keyFallbackSlot && keys[cand.keyFallbackSlot]) || '';
    if (!apiKey) {
      console.log(`[skip] ${cand.id}: no BYOK key`);
      continue;
    }
    if (!existing.models[cand.id]) {
      existing.models[cand.id] = {
        id: cand.id,
        label: cand.label,
        format: cand.format,
        model: cand.model,
        totalCostUsd: 0,
        records: {},
      };
    }
    const mEntry = existing.models[cand.id];
    const pending = ds.items.filter((it) => !(mEntry.records[it.id] && mEntry.records[it.id].ok));
    console.log(`[${cand.id}] pending=${pending.length}/${ds.items.length}, spentSoFar=$${totalCostUsd.toFixed(5)}/$${capUsd}`);
    if (!pending.length) continue;

    let capHit = false;
    const tasks = pending.map((it) => async () => {
      if (capHit || totalCostUsd >= capUsd) {
        capHit = true;
        return;
      }
      const r = await callOne(cand, it, apiKey);
      totalCostUsd += r.costUsd || 0;
      mEntry.totalCostUsd = Math.round(((mEntry.totalCostUsd || 0) + (r.costUsd || 0)) * 1e8) / 1e8;
      mEntry.records[it.id] = r;
    });
    await runPool(tasks, concurrency);

    const okCount = Object.values(mEntry.records).filter((r) => r.ok).length;
    console.log(`[${cand.id}] DONE ok=${okCount}/${ds.items.length}, modelCost=$${mEntry.totalCostUsd.toFixed(5)}`);
    fs.writeFileSync(OUT_JSON, JSON.stringify(existing, null, 2));
    if (capHit) {
      console.error(`Budget cap $${capUsd} reached (spent $${totalCostUsd.toFixed(5)}). Stopping.`);
      break;
    }
  }

  existing.totalCostUsd = Math.round(totalCostUsd * 1e8) / 1e8;
  existing.freeCreditSpendUsd = 0;
  existing.updatedUtc = new Date().toISOString();
  fs.writeFileSync(OUT_JSON, JSON.stringify(existing, null, 2));
  console.log(`Saved ${OUT_JSON} (total BYOK=$${existing.totalCostUsd.toFixed(5)}, freeCredit=$0)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
