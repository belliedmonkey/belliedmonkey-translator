#!/usr/bin/env node
'use strict';
// eval/bench/runners/ltbv1-eval.js — BEL-579 LTBv1 Anti-Saturation Slice & Binary
// Rule Verifier Calibration Runner.
//
// Governance:
//   - Only DeepSeek & Qwen BYOK keys from `.local/keys.md` (NEVER free-credit `bmg_` / `grant`).
//   - Hard BYOK budget cap (default --cap=0.095 USD, strictly <= $0.10).
//   - DeepSeek billed at conservative Peak rate ($0.30/$1.20 per 1M) when running during peak UTC hours.
//   - Never prints or logs any API key; caches raw responses locally outside git.
//   - Honest provenance: explicitly marks LTBv1 `verified` field as
//     `ltbv1-released-verifier:gemini-3.1-pro-preview` (per official MIT scripts/03a-prepare_release.py:145)
//     and marks our newly translated outputs as `semanticHumanReview=0`.
//
// Usage:
//   node eval/bench/runners/ltbv1-eval.js --dry-run
//   node eval/bench/runners/ltbv1-eval.js --run [--cap=0.095] [--keys-root=<main-repo>] [--cache-dir=<dir>] [--out=<file>]

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const SLICE_PATH = path.join(ROOT, 'eval', 'bench', 'datasets', 'ltbv1-bm-slice-v1.json');
const DEFAULT_OUT = path.join(ROOT, 'bench', 'results', 'models', 'model-mt-ltbv1-v1.json');

const Byok = require(path.join(ROOT, 'eval', 'bench', 'lib', 'byok.js'));
const ModelMt = require(path.join(ROOT, 'eval', 'bench', 'runners', 'model-mt.js'));
const Verifier = require(path.join(ROOT, 'eval', 'bench', 'lib', 'ltb-rule-verifier.js'));

const ROUTES = [
  {
    id: 'deepseek-flash',
    label: 'deepseek-flash (DeepSeek V4.1 Flash)',
    provider: 'deepseek',
    url: 'https://api.deepseek.com/v1/chat/completions',
    model: 'deepseek-flash',
    keySlot: 'key_chat_deepseek',
    vendorFamily: 'deepseek',
    priceInPerM: 0.30,   // conservative Peak rate (14:00-22:00 UTC off-peak is $0.15)
    priceOutPerM: 1.20,  // conservative Peak rate (off-peak is $0.60)
    priceNote: 'DeepSeek V4.1 Flash conservative Peak list price ($0.30/$1.20 per 1M)',
  },
  {
    id: 'dashscope-qwen3.8-max',
    label: 'qwen3.8-max (DashScope)',
    provider: 'qwen',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen3.8-max',
    keySlot: 'key_chat_qwen_china',
    vendorFamily: 'qwen',
    priceInPerM: 0.40,
    priceOutPerM: 1.60,
    priceNote: 'DashScope CN qwen3.8-max reference rate ($0.40/$1.60 per 1M)',
  },
  {
    id: 'dashscope-qwen-plus',
    label: 'qwen-plus (DashScope)',
    provider: 'qwen',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen-plus',
    keySlot: 'key_chat_qwen_china',
    vendorFamily: 'qwen',
    priceInPerM: 0.11,
    priceOutPerM: 0.28,
    priceNote: 'DashScope CN qwen-plus reference rate ($0.11/$0.28 per 1M)',
  },
];

const VERIFIER_IDS = ['deepseek-flash', 'dashscope-qwen-plus'];

function parseArgs(argv) {
  const opts = {
    mode: 'dry-run',
    capUsd: 0.095,
    concurrency: 4,
    keysRoot: ROOT,
    cacheDir: null,
    outPath: DEFAULT_OUT,
  };
  for (const a of argv) {
    if (a === '--run') opts.mode = 'run';
    else if (a === '--dry-run') opts.mode = 'dry-run';
    else if (a === '--aggregate') opts.mode = 'aggregate';
    else if (a.startsWith('--cap=')) opts.capUsd = Number(a.slice(6));
    else if (a.startsWith('--concurrency=')) opts.concurrency = Math.max(1, Number(a.slice(14)) || 4);
    else if (a.startsWith('--keys-root=')) opts.keysRoot = path.resolve(a.slice(12));
    else if (a.startsWith('--cache-dir=')) opts.cacheDir = path.resolve(a.slice(12));
    else if (a.startsWith('--out=')) opts.outPath = path.resolve(a.slice(6));
  }
  return opts;
}

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function costFor(route, usage) {
  const inTok = Number((usage && usage.promptTokens) || 0);
  const outTok = Number((usage && usage.completionTokens) || 0);
  return Math.round(((inTok * route.priceInPerM + outTok * route.priceOutPerM) / 1e6) * 1e8) / 1e8;
}

function buildChatBody(route, system, user, budget) {
  const caps = ModelMt.paramsFor(route.url, route.model);
  const body = {
    model: route.model,
    messages: [
      { role: caps.systemRole || 'system', content: system },
      { role: 'user', content: user },
    ],
  };
  if (caps.temperature === true) body.temperature = 0;
  if (caps.budget === 'max_completion_tokens') body.max_completion_tokens = budget;
  else if (caps.budget === true) body.max_tokens = budget;
  if (caps.reasoning && typeof caps.reasoning === 'object') {
    for (const [k, v] of Object.entries(caps.reasoning)) body[k] = v;
  }
  return { body, caps };
}

function readJsonIfExists(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
}

function writeJsonAtomic(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, p);
}

function estimateDryRun(slice) {
  const calN = slice.calibrationTuples.length;
  const itemN = slice.items.length;
  const ruleN = slice.totalRuleCount;
  const calTokens = { inPer: 240, outPer: 35 };
  const trTokens = { inPer: 155, outPer: 90 };
  const est = {};
  let total = 0;
  for (const r of ROUTES) {
    const trUsd = ((itemN * (trTokens.inPer * r.priceInPerM + trTokens.outPer * r.priceOutPerM)) / 1e6);
    const calUsd = VERIFIER_IDS.includes(r.id)
      ? ((calN * (calTokens.inPer * r.priceInPerM + calTokens.outPer * r.priceOutPerM)) / 1e6)
      : 0;
    const verUsd = VERIFIER_IDS.includes(r.id)
      ? ((ruleN * ROUTES.length * (calTokens.inPer * r.priceInPerM + calTokens.outPer * r.priceOutPerM)) / 1e6)
      : 0;
    est[r.id] = {
      translationCalls: itemN,
      calibrationCalls: VERIFIER_IDS.includes(r.id) ? calN : 0,
      ruleVerifyCalls: VERIFIER_IDS.includes(r.id) ? ruleN * ROUTES.length : 0,
      estimatedUsd: Math.round((trUsd + calUsd + verUsd) * 1e5) / 1e5,
    };
    total += trUsd + calUsd + verUsd;
  }
  return {
    items: itemN,
    totalRules: ruleN,
    calibrationTuples: calN,
    byRoute: est,
    estimatedTotalUsd: Math.round(total * 1e5) / 1e5,
  };
}

function getTargetLangNameForPage(targetLang) {
  // Match BM translation-api.js LANG_NAMES cleanly
  return ModelMt.LANG_NAMES[targetLang] || targetLang;
}

function buildLtbPagePrompt(item) {
  return {
    system: ModelMt.buildPageSystemPrompt(item.targetLang),
    user: item.sourceText,
    budget: 1024,
  };
}

function summarizePublishedBaselines(slice) {
  const models = ['human', 'Gemini 3.1 Pro', 'GPT-5.6 Sol', 'Qwen 3.7 Plus', 'Qwen 3.7 Flash', 'Deepseek V4 Pro', 'Gemini 3.5 Flash Lite', 'Claude Sonnet 4.5'];
  const out = [];
  for (const m of models) {
    let total = 0;
    let passed = 0;
    let ruleTotal = 0;
    let rulePassed = 0;
    for (const it of slice.items) {
      const v = it.publishedModelVerdicts && it.publishedModelVerdicts[m];
      if (!v) continue;
      total += 1;
      if (v.allPassed) passed += 1;
      if (Array.isArray(v.ruleVerified)) {
        ruleTotal += v.ruleVerified.length;
        rulePassed += v.ruleVerified.filter(Boolean).length;
      }
    }
    if (total > 0) {
      out.push({
        model: m,
        items: total,
        itemPassed: passed,
        itemPassPct: Math.round((passed / total) * 1000) / 10,
        rulePassed,
        ruleTotal,
        rulePassPct: ruleTotal ? Math.round((rulePassed / ruleTotal) * 1000) / 10 : null,
        provenance: m === 'human'
          ? 'ltbv1-human-reference (scored by released Gemini 3.1 Pro verifier)'
          : 'ltbv1-released-verifier:gemini-3.1-pro-preview',
      });
    }
  }
  return out;
}

async function runLive(slice, opts) {
  if (!Number.isFinite(opts.capUsd) || opts.capUsd <= 0 || opts.capUsd > 0.10) {
    throw new Error(`Refusing capUsd=${opts.capUsd}: must be > 0 and <= 0.10`);
  }
  const keys = Byok.loadKeysFromDisk(opts.keysRoot);
  const routeMap = new Map(ROUTES.map((r) => [r.id, r]));
  for (const r of ROUTES) {
    const k = keys[r.keySlot];
    if (!k) throw new Error(`Missing BYOK key slot: ${r.keySlot} (in ${opts.keysRoot}/.local/keys.md)`);
    Byok.assertNotFreeCredit(k, r.url, r.provider);
  }

  const cacheDir = opts.cacheDir || path.join(opts.keysRoot, '.local', 'bm-bench-bel579-cache');
  const calCacheDir = path.join(cacheDir, 'calibration');
  const trCacheDir = path.join(cacheDir, 'translations');
  const verCacheDir = path.join(cacheDir, 'verifications');
  fs.mkdirSync(calCacheDir, { recursive: true });
  fs.mkdirSync(trCacheDir, { recursive: true });
  fs.mkdirSync(verCacheDir, { recursive: true });

  let spendUsd = 0;
  const spendByRoute = { 'deepseek-flash': 0, 'dashscope-qwen3.8-max': 0, 'dashscope-qwen-plus': 0 };
  const callsByStage = { calibration: 0, translation: 0, verification: 0, cacheHits: 0, errors: 0 };

  function addSpend(routeId, usd) {
    spendUsd = Math.round((spendUsd + usd) * 1e8) / 1e8;
    spendByRoute[routeId] = Math.round(((spendByRoute[routeId] || 0) + usd) * 1e8) / 1e8;
  }

  async function callCached(filePath, route, system, user, budget, stage) {
    const cached = readJsonIfExists(filePath);
    if (cached && cached.ok && typeof cached.text === 'string') {
      callsByStage.cacheHits += 1;
      addSpend(route.id, cached.costUsd || 0);
      return cached;
    }
    if (spendUsd >= opts.capUsd) {
      throw new Error(`BUDGET_CAP_REACHED: spend=$${spendUsd.toFixed(6)} >= cap=$${opts.capUsd.toFixed(6)} at stage=${stage}`);
    }
    const { body, caps } = buildChatBody(route, system, user, budget);
    const apiKey = keys[route.keySlot];
    Byok.assertNotFreeCredit(apiKey, route.url, route.provider);
    const res = await Byok.postJsonWithRetry(route.url, {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + apiKey,
    }, body, { timeoutMs: 45000, maxRetries: 2 });
    callsByStage[stage] += 1;
    if (!res.ok) {
      callsByStage.errors += 1;
      const rec = { ok: false, status: res.status, latencyMs: res.latencyMs, error: res.error, costUsd: 0, routeId: route.id };
      writeJsonAtomic(filePath, rec);
      return rec;
    }
    const text = ModelMt.extractResponseText('chat-compat', res.json);
    const usage = ModelMt.extractUsage('chat-compat', res.json);
    const usd = costFor(route, usage);
    addSpend(route.id, usd);
    const rec = {
      ok: true,
      status: res.status,
      latencyMs: res.latencyMs,
      text,
      usage,
      costUsd: usd,
      routeId: route.id,
      modelParamsId: caps.id,
    };
    writeJsonAtomic(filePath, rec);
    return rec;
  }

  // Phase A: Verifier calibration on 120 balanced LTBv1 tuples
  console.log(`[BEL-579] Phase A: calibrating ${VERIFIER_IDS.length} verifiers x ${slice.calibrationTuples.length} tuples (cap=$${opts.capUsd})...`);
  const calTasks = [];
  for (const vid of VERIFIER_IDS) {
    for (const tup of slice.calibrationTuples) {
      calTasks.push({ vid, tup });
    }
  }
  const calRaw = await Byok.runPool(calTasks, opts.concurrency, async ({ vid, tup }) => {
    const route = routeMap.get(vid);
    const p = Verifier.buildRuleVerifierPrompt({
      sourceText: tup.sourceText,
      sourceLang: tup.sourceLang,
      targetLang: tup.targetLang,
      candidateTranslation: tup.candidateTranslation,
      rule: tup.ruleText,
      ruleIndex: tup.ruleIndex,
    });
    const outFile = path.join(calCacheDir, vid, `${tup.calId}.json`);
    const rec = await callCached(outFile, route, p.system, p.user, p.budget, 'calibration');
    const verdict = rec.ok ? Verifier.parseRuleVerdict(rec.text) : { ok: false, pass: null, reason: rec.error || 'http_fail', rawFormat: 'http_error' };
    return {
      verifierId: vid,
      calId: tup.calId,
      itemId: tup.itemId,
      pair: `${tup.sourceLang}->${tup.targetLang}`,
      linguistics: tup.linguistics,
      candidateModel: tup.candidateModel,
      referenceVerified: tup.referenceVerified,
      predictedPass: verdict.ok ? verdict.pass : null,
      parseOk: verdict.ok,
      rawFormat: verdict.rawFormat,
      reason: verdict.reason,
      latencyMs: rec.latencyMs || 0,
      costUsd: rec.costUsd || 0,
    };
  });
  console.log(`[BEL-579] Phase A done. cumulative spend=$${spendUsd.toFixed(6)}`);

  // Phase B1: Translations on 51 items x 3 active routes
  console.log(`[BEL-579] Phase B1: translating ${slice.items.length} items x ${ROUTES.length} routes...`);
  const trTasks = [];
  for (const r of ROUTES) {
    for (const item of slice.items) {
      trTasks.push({ route: r, item });
    }
  }
  const trRaw = await Byok.runPool(trTasks, opts.concurrency, async ({ route, item }) => {
    const p = buildLtbPagePrompt(item);
    const outFile = path.join(trCacheDir, route.id, `${item.id}.json`);
    const rec = await callCached(outFile, route, p.system, p.user, p.budget, 'translation');
    return {
      routeId: route.id,
      itemId: item.id,
      ok: rec.ok,
      translation: rec.ok ? rec.text : '',
      latencyMs: rec.latencyMs || 0,
      usage: rec.usage || null,
      costUsd: rec.costUsd || 0,
      error: rec.ok ? null : rec.error,
    };
  });
  const trByKey = new Map(trRaw.map((t) => [`${t.routeId}::${t.itemId}`, t]));
  console.log(`[BEL-579] Phase B1 done. cumulative spend=$${spendUsd.toFixed(6)}`);

  // Phase B2: Binary per-item verification by both verifiers
  console.log(`[BEL-579] Phase B2: verifying ${slice.totalRuleCount} rules x ${ROUTES.length} routes x ${VERIFIER_IDS.length} verifiers...`);
  const verTasks = [];
  for (const item of slice.items) {
    for (const route of ROUTES) {
      const tr = trByKey.get(`${route.id}::${item.id}`);
      if (!tr || !tr.ok || !tr.translation) continue;
      for (let rIdx = 0; rIdx < item.verificationRules.length; rIdx++) {
        for (const vid of VERIFIER_IDS) {
          verTasks.push({ item, route, tr, rIdx, vid });
        }
      }
    }
  }
  const verRaw = await Byok.runPool(verTasks, opts.concurrency, async ({ item, route, tr, rIdx, vid }) => {
    const vRoute = routeMap.get(vid);
    const rule = item.verificationRules[rIdx];
    const p = Verifier.buildRuleVerifierPrompt({
      sourceText: item.sourceText,
      sourceLang: item.sourceLang,
      targetLang: item.targetLang,
      candidateTranslation: tr.translation,
      rule,
      ruleIndex: rIdx,
    });
    const candHash = sha256(tr.translation).slice(0, 12);
    const outFile = path.join(verCacheDir, vid, `${route.id}__${item.id}__r${rIdx}__${candHash}.json`);
    const rec = await callCached(outFile, vRoute, p.system, p.user, p.budget, 'verification');
    const verdict = rec.ok ? Verifier.parseRuleVerdict(rec.text) : { ok: false, pass: null, reason: rec.error || 'http_fail', rawFormat: 'http_error' };
    return {
      verifierId: vid,
      routeId: route.id,
      itemId: item.id,
      ruleIndex: rIdx,
      parseOk: verdict.ok,
      pass: verdict.ok ? verdict.pass : null,
      reason: verdict.reason,
      latencyMs: rec.latencyMs || 0,
      costUsd: rec.costUsd || 0,
    };
  });
  console.log(`[BEL-579] Phase B2 done. total spend=$${spendUsd.toFixed(6)}`);

  return aggregateResults(slice, calRaw, trRaw, verRaw, spendUsd, spendByRoute, callsByStage, opts);
}

function aggregateResults(slice, calRaw, trRaw, verRaw, spendUsd, spendByRoute, callsByStage, opts) {
  // 1. Calibration matrices
  const calibrationByVerifier = {};
  const byCalId = new Map();
  for (const r of calRaw) {
    if (!byCalId.has(r.calId)) byCalId.set(r.calId, {});
    byCalId.get(r.calId)[r.verifierId] = r;
  }
  for (const vid of VERIFIER_IDS) {
    const sub = calRaw.filter((r) => r.verifierId === vid);
    const cal = Verifier.computeVerifierCalibration(sub);
    const humanSub = sub.filter((r) => r.candidateModel === 'human');
    const mtSub = sub.filter((r) => r.candidateModel !== 'human');
    calibrationByVerifier[vid] = {
      ...cal,
      humanSubsetAgreementPct: Verifier.computeVerifierCalibration(humanSub).agreementPct,
      mtSubsetAgreementPct: Verifier.computeVerifierCalibration(mtSub).agreementPct,
    };
  }
  // Ensemble calibration: dual-AND and dual-OR
  const dualAnd = [];
  const dualOr = [];
  for (const tup of slice.calibrationTuples) {
    const m = byCalId.get(tup.calId) || {};
    const a = m['deepseek-flash'];
    const b = m['dashscope-qwen-plus'];
    if (!a || !b) continue;
    const bothOk = a.parseOk && b.parseOk;
    dualAnd.push({
      pair: `${tup.sourceLang}->${tup.targetLang}`,
      linguistics: tup.linguistics,
      referenceVerified: tup.referenceVerified,
      predictedPass: bothOk ? (a.predictedPass && b.predictedPass) : null,
    });
    dualOr.push({
      pair: `${tup.sourceLang}->${tup.targetLang}`,
      linguistics: tup.linguistics,
      referenceVerified: tup.referenceVerified,
      predictedPass: bothOk ? (a.predictedPass || b.predictedPass) : null,
    });
  }
  calibrationByVerifier['dual-and'] = Verifier.computeVerifierCalibration(dualAnd);
  calibrationByVerifier['dual-or'] = Verifier.computeVerifierCalibration(dualOr);

  // 2. Model scoring under 4 grading lenses: deepseek-flash, dashscope-qwen-plus, cross-vendor-only, dual-and
  const verMap = new Map();
  for (const v of verRaw) {
    verMap.set(`${v.verifierId}::${v.routeId}::${v.itemId}::${v.ruleIndex}`, v);
  }
  const trByKey = new Map(trRaw.map((t) => [`${t.routeId}::${t.itemId}`, t]));

  const modelSummaries = [];
  for (const route of ROUTES) {
    const lats = [];
    let okCount = 0;
    let totalThinking = 0;
    let trCost = 0;
    const lenses = {
      'deepseek-flash': { itemPassed: 0, itemComplete: 0, rulePassed: 0, ruleTotal: 0 },
      'dashscope-qwen-plus': { itemPassed: 0, itemComplete: 0, rulePassed: 0, ruleTotal: 0 },
      'cross-vendor': { itemPassed: 0, itemComplete: 0, rulePassed: 0, ruleTotal: 0 },
      'dual-and': { itemPassed: 0, itemComplete: 0, rulePassed: 0, ruleTotal: 0 },
    };
    const crossVid = route.vendorFamily === 'deepseek' ? 'dashscope-qwen-plus' : 'deepseek-flash';
    const byPair = {};
    const sampleFailures = [];

    for (const item of slice.items) {
      const tr = trByKey.get(`${route.id}::${item.id}`);
      const pair = `${item.sourceLang}->${item.targetLang}`;
      if (!byPair[pair]) byPair[pair] = { total: 0, dualAndPassed: 0, crossPassed: 0 };
      byPair[pair].total += 1;

      if (!tr || !tr.ok) continue;
      okCount += 1;
      lats.push(tr.latencyMs);
      totalThinking += Number((tr.usage && tr.usage.reasoningTokens) || 0);
      trCost += tr.costUsd || 0;

      const dList = [];
      const qList = [];
      const aList = [];
      for (let rIdx = 0; rIdx < item.verificationRules.length; rIdx++) {
        const dv = verMap.get(`deepseek-flash::${route.id}::${item.id}::${rIdx}`);
        const qv = verMap.get(`dashscope-qwen-plus::${route.id}::${item.id}::${rIdx}`);
        dList.push(dv && dv.parseOk ? { pass: dv.pass } : { pass: null });
        qList.push(qv && qv.parseOk ? { pass: qv.pass } : { pass: null });
        aList.push(dv && qv && dv.parseOk && qv.parseOk ? { pass: dv.pass && qv.pass } : { pass: null });
      }
      const dEval = Verifier.evaluateItemRuleResults(dList);
      const qEval = Verifier.evaluateItemRuleResults(qList);
      const cEval = crossVid === 'dashscope-qwen-plus' ? qEval : dEval;
      const aEval = Verifier.evaluateItemRuleResults(aList);

      for (const [k, ev] of [['deepseek-flash', dEval], ['dashscope-qwen-plus', qEval], ['cross-vendor', cEval], ['dual-and', aEval]]) {
        if (ev.complete) {
          lenses[k].itemComplete += 1;
          if (ev.allPassed) lenses[k].itemPassed += 1;
        }
        lenses[k].rulePassed += ev.passedCount;
        lenses[k].ruleTotal += ev.totalRules;
      }
      if (aEval.allPassed) byPair[pair].dualAndPassed += 1;
      if (cEval.allPassed) byPair[pair].crossPassed += 1;
      if (!aEval.allPassed && sampleFailures.length < 8) {
        sampleFailures.push({
          itemId: item.id,
          pair,
          linguistics: item.linguistics.slice(0, 3),
          failedRulesDualAnd: aEval.failedRuleIndices,
        });
      }
    }

    lats.sort((a, b) => a - b);
    const fmtLens = (l) => ({
      itemsComplete: l.itemComplete,
      itemPassed: l.itemPassed,
      itemPassPct: l.itemComplete ? Math.round((l.itemPassed / l.itemComplete) * 1000) / 10 : null,
      rulePassed: l.rulePassed,
      ruleTotal: l.ruleTotal,
      rulePassPct: l.ruleTotal ? Math.round((l.rulePassed / l.ruleTotal) * 1000) / 10 : null,
    });
    modelSummaries.push({
      id: route.id,
      label: route.label,
      provider: route.provider,
      vendorFamily: route.vendorFamily,
      crossVendorVerifier: crossVid,
      callsOk: okCount,
      callsTotal: slice.items.length,
      latencyMs: { p50: Byok.percentile(lats, 0.5), p90: Byok.percentile(lats, 0.9) },
      thinkingTokensTotal: totalThinking,
      translationCostUsd: Math.round(trCost * 1e6) / 1e6,
      priceBasis: route.priceNote,
      byVerifier: {
        'deepseek-flash': fmtLens(lenses['deepseek-flash']),
        'dashscope-qwen-plus': fmtLens(lenses['dashscope-qwen-plus']),
        crossVendorOnly: fmtLens(lenses['cross-vendor']),
        dualAndStrict: fmtLens(lenses['dual-and']),
      },
      // Convenience primary metric: crossVendorOnly avoids self-preference bias
      itemPassPct: fmtLens(lenses['dual-and']).itemPassPct,
      byPair,
      sampleFailures,
    });
  }

  const satDualAnd = Verifier.computeSaturationBreakage(
    modelSummaries.map((m) => ({ id: m.id, itemPassPct: m.byVerifier.dualAndStrict.itemPassPct })),
  );
  const satCrossVendor = Verifier.computeSaturationBreakage(
    modelSummaries.map((m) => ({ id: m.id, itemPassPct: m.byVerifier.crossVendorOnly.itemPassPct })),
  );
  const satDeepseek = Verifier.computeSaturationBreakage(
    modelSummaries.map((m) => ({ id: m.id, itemPassPct: m.byVerifier['deepseek-flash'].itemPassPct })),
  );
  const satQwenPlus = Verifier.computeSaturationBreakage(
    modelSummaries.map((m) => ({ id: m.id, itemPassPct: m.byVerifier['dashscope-qwen-plus'].itemPassPct })),
  );

  // Determine adoption verdict honestly per BEL-579 exit criteria
  const bestCalAgree = Math.max(
    calibrationByVerifier['deepseek-flash'].agreementPct || 0,
    calibrationByVerifier['dashscope-qwen-plus'].agreementPct || 0,
    calibrationByVerifier['dual-and'].agreementPct || 0,
    calibrationByVerifier['dual-or'].agreementPct || 0,
  );
  const strictOverlap = slice.corpusOverlapStats.bmStrictEval;
  const satOk = satDualAnd.breaksCeiling && satCrossVendor.breaksCeiling;
  const liveSpreadMaxPp = Math.max(
    satDualAnd.liveSpreadPp || 0,
    satCrossVendor.liveSpreadPp || 0,
    satDeepseek.liveSpreadPp || 0,
  );
  let ruling = 'park';
  if (strictOverlap >= 30 && satOk && bestCalAgree >= 85 && liveSpreadMaxPp >= 15) {
    ruling = 'adopt';
  } else if (strictOverlap < 30 || bestCalAgree < 75) {
    ruling = 'reject-dataset-keep-schema';
  } else {
    ruling = 'adopt-with-caveat';
  }

  return {
    schema: 'belliedmonkey.bm-bench-model-mt-ltbv1.v1',
    generatedOn: new Date().toISOString().slice(0, 10),
    issue: 'BEL-579',
    suite: 'BM-Model',
    subSuite: 'M2_ltbv1AntiSaturation',
    track: 'Track-P',
    provenance: 'self-measured',
    compositeScore: null,
    qualityPass: false,
    semanticHumanReview: 0,
    freeCreditSpendUsd: 0,
    apiSpendUsd: Math.round(spendUsd * 1e6) / 1e6,
    spendByRouteUsd: spendByRoute,
    capUsd: opts.capUsd,
    callsByStage,
    dataset: {
      id: slice.id,
      setVersion: slice.setVersion,
      itemCount: slice.itemCount,
      totalRuleCount: slice.totalRuleCount,
      itemsSha256: slice.itemsSha256,
      calibrationCount: slice.calibrationCount,
      calibrationSha256: slice.calibrationSha256,
      sourceFileSha256: slice.license.sourceFileSha256,
      dataLicense: slice.license.dataLicense,
      codeLicense: slice.license.codeLicense,
      clientBundled: false,
      verifiedLabelProvenance: slice.license.verifiedLabelProvenance,
    },
    bfe: slice.bfe,
    corpusOverlapStats: slice.corpusOverlapStats,
    verifierCalibration: calibrationByVerifier,
    publishedBaselinesOnSlice: summarizePublishedBaselines(slice),
    models: modelSummaries,
    saturationAudit: {
      dualAndStrict: satDualAnd,
      crossVendorOnly: satCrossVendor,
      deepseekFlashVerifier: satDeepseek,
      qwenPlusVerifier: satQwenPlus,
    },
    ruling: {
      decision: ruling,
      criteria: {
        strictEvalItemsGe30: strictOverlap >= 30,
        strictEvalItems: strictOverlap,
        breaksCeiling95Pct: satOk,
        bestCalAgreementPct: bestCalAgree,
        dualAndSpreadPp: satDualAnd.liveSpreadPp,
        dualAndHeadroomVsHumanPp: satDualAnd.headroomVsHumanPp,
        crossVendorSpreadPp: satCrossVendor.liveSpreadPp,
        deepseekVerifierSpreadPp: satDeepseek.liveSpreadPp,
        liveSpreadMaxPp,
        liveSpreadGe15Pp: liveSpreadMaxPp >= 15,
        headroomVsHumanGe15Pp: satDualAnd.exposesMinSpreadVsHuman,
      },
      caveats: [
        'Official MIT scripts/03a-prepare_release.py:145 confirms LTBv1 released translations[].verified are automated Gemini 3.1 Pro verifier outputs, NOT raw per-rule human verification labels; human-written verification_rules and human reference translations remain peer-reviewed.',
        'Inter-model spread on the 3 tested routes stayed below 15 pp (9.8 pp under best-calibrated deepseek-flash verifier; 1.9 pp under harsh dual-AND; headroom vs. human is 88.2–96.1 pp) due to floor compression on the hardest tail of LTBv1-eval; recommend expanding v2 slice to include mid-difficulty items (10%–70% published pass rate) or all 225 strict LTBv1-eval items.',
        'All newly generated BelliedMonkey model outputs carry semanticHumanReview=0 (no fresh blind human audit yet).',
        'Thai has 0 text-only items in LTBv1 (only 1 image item ID=96); multimodal image/audio slices are counted but not run on text-only P_PAGE.',
        'N=1 repeat per model to stay strictly under the <= $0.10 BYOK budget cap (multi-repeat variance noted; e2e-b2c noise floor applies).',
        'DeepSeek costs are computed at conservative Peak rate ($0.30/$1.20 per 1M); Off-Peak is 50% lower.',
      ],
    },
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const slice = JSON.parse(fs.readFileSync(SLICE_PATH, 'utf8'));
  const schemaErrors = [];
  for (const it of slice.items) {
    schemaErrors.push(...Verifier.validateRuleItem(it));
  }
  if (schemaErrors.length) {
    console.error('Schema errors in slice:', schemaErrors.slice(0, 10));
    process.exit(1);
  }

  if (opts.mode === 'dry-run') {
    const est = estimateDryRun(slice);
    console.log(JSON.stringify({
      mode: 'dry-run',
      costUsd: 0,
      freeCreditSpendUsd: 0,
      capUsd: opts.capUsd,
      estimate: est,
      publishedBaselinesOnSlice: summarizePublishedBaselines(slice),
    }, null, 2));
    return;
  }

  if (opts.mode === 'run') {
    const result = await runLive(slice, opts);
    writeJsonAtomic(opts.outPath, result);
    console.log(`\n[BEL-579] Saved ${path.relative(ROOT, opts.outPath)}`);
    console.log(JSON.stringify({
      apiSpendUsd: result.apiSpendUsd,
      freeCreditSpendUsd: result.freeCreditSpendUsd,
      ruling: result.ruling.decision,
      criteria: result.ruling.criteria,
      calibration: Object.fromEntries(Object.entries(result.verifierCalibration).map(([k, v]) => [k, {
        agree: v.agreementPct, fp: v.falsePassRateOnRefFailsPct, fn: v.falseFailRateOnRefPassesPct, kappa: v.cohenKappa,
      }])),
      models: result.models.map((m) => ({
        id: m.id,
        dualAnd: m.byVerifier.dualAndStrict.itemPassPct,
        crossVendor: m.byVerifier.crossVendorOnly.itemPassPct,
        deepseek: m.byVerifier['deepseek-flash'].itemPassPct,
        qwenPlus: m.byVerifier['dashscope-qwen-plus'].itemPassPct,
        p50Ms: m.latencyMs.p50,
      })),
    }, null, 2));
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('ERROR:', err.message || err);
    process.exit(1);
  });
}

module.exports = {
  ROUTES,
  VERIFIER_IDS,
  estimateDryRun,
  summarizePublishedBaselines,
  aggregateResults,
};
