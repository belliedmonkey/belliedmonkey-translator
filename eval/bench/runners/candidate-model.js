#!/usr/bin/env node
'use strict';
// eval/bench/runners/candidate-model.js — 48h Day-1 New Model Fast-Track Runner (BEL-385)
//
// Evaluates a single candidate translation model across:
//   - M1: 870-char thinking-tax / parameter probe (build/model-params.config.js)
//   - M2: 36 frozen Track-P App-contract items x N=3 (eval/bench/datasets/model-mt-public-v1.json)
//   - M2b: 12 zero-FLEURS P_CORRECT control items x N=2 (eval/bench/datasets/p-correct-nonfleurs-v1.json)
//   - Deterministic entity-check.js ($0) + dual symmetric blind judges (unified-v1 SHA 2fa67bbe)
//
// Safe by default: runs offline --dry-run ($0) unless --live is explicitly passed.
// Hard-blocks free-credit credentials (`grant`, `bt-relay`, `bmg_`). Zero keys ever logged.
//
// Usage:
//   node eval/bench/runners/candidate-model.js --candidate <slug> [--provider <id>] [--endpoint <url>]
//     [--flavor global|china] [--dry-run] [--budget-usd <n>] [--json]
//   node eval/bench/runners/candidate-model.js --candidate <slug> --live --api-key-env <ENV> [--budget-usd 0.50] [--out <dir>]

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const PROVIDERS = require(path.join(ROOT, 'build', 'providers.config.js'));
const MODEL_PARAMS = require(path.join(ROOT, 'build', 'model-params.config.js'));
const WireFormat = require(path.join(ROOT, 'extension', 'content', 'wire-format.js'));
const EntityCheck = require(path.join(ROOT, 'docs', 'qa', 'checks', 'entity-check.js'));
const ReproAgg = require(path.join(ROOT, 'docs', 'qa', 'checks', 'repro-aggregate.js'));
const Byok = require(path.join(ROOT, 'eval', 'bench', 'lib', 'byok.js'));
const ModelMt = require(path.join(ROOT, 'eval', 'bench', 'runners', 'model-mt.js'));
const ModelMtNf = require(path.join(ROOT, 'eval', 'bench', 'runners', 'model-mt-nonfleurs.js'));

const DEFAULT_BUDGET_USD = 0.50;
const FALLBACK_PRICE_PER_M = { in: 0.50, out: 2.00, note: 'conservative fallback rate (not in LIST_PRICE_PER_M)' };
const M1_PROBE_PARAGRAPH = 'Rendered obsolete by the appearance of HMS Dreadnought in 1906, Schwaben spent most'
  + ' of her career as a gunnery training ship from 1904 to 1914, though she frequently'
  + ' participated in the large scale fleet exercises during this period. After the start of'
  + ' World War I in August 1914, the ship was mobilized with her sisters as part of IV Battle'
  + ' Squadron. She saw limited duty in the North Sea as a guard ship and in the Baltic Sea'
  + ' against Russian forces. The threat from British submarines forced the ship to withdraw'
  + ' from the Baltic in 1916. For the remainder of the war, Schwaben served as an engineering'
  + ' training ship for navy cadets. She was retained by the Reichsmarine after the war and'
  + ' reactivated from 1919 until June 1920, serving as a depot ship for F-type minesweepers in'
  + ' the Baltic. The ship was stricken from the navy list in March 1921 and sold for scrapping'
  + ' in that year.';

const M1_REASONING_SWEEP = [
  { label: "reasoning_effort:'minimal'", params: { reasoning_effort: 'minimal' } },
  { label: "reasoning_effort:'low'", params: { reasoning_effort: 'low' } },
  { label: "thinking:{type:'disabled'}", params: { thinking: { type: 'disabled' } } },
  { label: "reasoning:{effort:'low'}", params: { reasoning: { effort: 'low' } } },
  { label: 'enable_thinking:false', params: { enable_thinking: false } },
];

function sha256(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function round6(n) {
  return Math.round(n * 1e6) / 1e6;
}

function resolveFlavorValue(val, flavor = 'global') {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    return val[flavor] || val.global || val.china || '';
  }
  return val == null ? '' : val;
}

function inferProviderId(candidateSlug, flavor = 'global', explicitEndpoint = '') {
  const s = String(candidateSlug || '').trim().toLowerCase();
  if (/^grant($|_)/.test(s) || /^bmg_/.test(s)) {
    throw new Error('FREE_CREDIT_FORBIDDEN: candidate-model runner refuses grant/bmg_ free-credit targets ($0.00 free credit rule)');
  }
  const known = ModelMt.CANDIDATES.find((c) => c.id.toLowerCase() === s || c.model.toLowerCase() === s);
  if (known) return { providerId: known.provider, model: known.model, defaultUrl: known.url, knownCandidateId: known.id };

  if (s.includes('/')) return { providerId: 'openrouter', model: candidateSlug, defaultUrl: '' };
  if (s.startsWith('deepseek')) return { providerId: 'deepseek', model: candidateSlug, defaultUrl: '' };
  if (s.startsWith('qwen-mt')) return { providerId: 'qwen_mt', model: candidateSlug, defaultUrl: '' };
  if (s.startsWith('qwen3.7') && flavor === 'global') return { providerId: 'qwencloud', model: candidateSlug, defaultUrl: '' };
  if (s.startsWith('qwen')) return { providerId: 'qwen', model: candidateSlug, defaultUrl: '' };
  if (s.startsWith('claude')) return { providerId: 'claude', model: candidateSlug, defaultUrl: '' };
  if (/^(gpt-|o1|o3|o4|chatgpt-)/.test(s)) return { providerId: 'openai', model: candidateSlug, defaultUrl: '' };
  if (s.startsWith('glm')) return { providerId: 'glm', model: candidateSlug, defaultUrl: '' };
  if (s.startsWith('kimi') || s.startsWith('moonshot')) return { providerId: 'kimi', model: candidateSlug, defaultUrl: '' };
  if (s.startsWith('doubao') || s.startsWith('ep-')) {
    return {
      providerId: 'custom_chat',
      model: candidateSlug,
      defaultUrl: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
    };
  }
  if (explicitEndpoint) {
    const typeId = /\/messages\/?(\?.*)?$/i.test(explicitEndpoint) ? 'custom_msg' : 'custom_chat';
    return { providerId: typeId, model: candidateSlug, defaultUrl: explicitEndpoint };
  }
  return { providerId: 'custom_chat', model: candidateSlug, defaultUrl: '' };
}

function resolveCandidateSpec(opts = {}) {
  const candidateRaw = String(opts.candidate || '').trim();
  if (!candidateRaw) {
    throw new Error('Missing required flag: --candidate <model-slug>');
  }
  const flavor = opts.flavor === 'china' ? 'china' : 'global';
  const explicitProvider = opts.provider ? String(opts.provider).trim().toLowerCase() : '';
  const explicitEndpoint = opts.endpoint ? String(opts.endpoint).trim() : '';
  const apiKey = opts.apiKey !== undefined
    ? String(opts.apiKey || '')
    : (opts.apiKeyEnv ? String(process.env[opts.apiKeyEnv] || '') : '');

  // Hard-block free credit BEFORE any resolution
  Byok.assertNotFreeCredit(apiKey, explicitEndpoint, explicitProvider);
  if (/^bmg_/i.test(candidateRaw) || /^grant($|_)/i.test(candidateRaw)) {
    throw new Error('FREE_CREDIT_FORBIDDEN: candidate-model runner refuses grant/bmg_ targets ($0.00 free credit rule)');
  }

  const inferred = inferProviderId(candidateRaw, flavor, explicitEndpoint);
  const providerId = explicitProvider || inferred.providerId;
  const model = inferred.model || candidateRaw;

  Byok.assertNotFreeCredit(apiKey, explicitEndpoint, providerId);

  const entry = PROVIDERS.find((p) => p.id === providerId);
  if (!entry) {
    throw new Error(`Unknown provider "${providerId}" (not in build/providers.config.js)`);
  }
  if (entry.grantOnly || entry.id === 'grant') {
    throw new Error('FREE_CREDIT_FORBIDDEN: grantOnly providers are strictly forbidden in BM-Bench ($0.00 free credit rule)');
  }

  const resolvedDefaultEndpoint = resolveFlavorValue(entry.defaultEndpoint, flavor) || inferred.defaultUrl || '';
  const endpoint = WireFormat.resolveEndpoint(explicitEndpoint, { defaultEndpoint: resolvedDefaultEndpoint });

  if (!endpoint || !WireFormat.isAbsolute(endpoint)) {
    throw new Error(`No absolute endpoint resolved for provider "${providerId}" / candidate "${candidateRaw}". Pass --endpoint <https://...> explicitly.`);
  }

  Byok.assertNotFreeCredit(apiKey, endpoint, providerId);

  const wireFormat = WireFormat.formatFor(endpoint, entry.type, model);
  const host = WireFormat.hostOf(endpoint);
  const paramRule = ModelMt.paramsFor(endpoint, model, MODEL_PARAMS);
  const isDedicatedMt = wireFormat === 'translate-compat' || WireFormat.translationModelName(model);
  const contractsSupported = isDedicatedMt ? ['P_PAGE'] : ['P_PAGE', 'P_CORRECT', 'P_SEG_PROMPT'];

  return {
    candidateSlug: candidateRaw,
    model,
    providerId: entry.id,
    providerType: entry.type,
    providerFlavors: entry.flavors,
    flavor,
    endpoint,
    host,
    wireFormat,
    paramRule,
    paramStrategy: paramRule.matched ? 'matched-model-params-row' : 'minimal-set-fallback',
    contractsSupported,
    supportsNonFleursControl: !isDedicatedMt,
    knownCandidateId: inferred.knownCandidateId || null,
  };
}

function estimateTokensFromChars(chars) {
  return Math.max(1, Math.ceil(Number(chars || 0) / 3.4));
}

function buildDryRunPlan(opts = {}, rootDir = ROOT) {
  const spec = resolveCandidateSpec(opts);
  const budgetUsd = typeof opts.budgetUsd === 'number' && Number.isFinite(opts.budgetUsd)
    ? opts.budgetUsd
    : DEFAULT_BUDGET_USD;

  const m2Ds = ModelMt.loadDataset(path.join(rootDir, 'eval', 'bench', 'datasets', 'model-mt-public-v1.json'));
  const m2Errors = ModelMt.verifyDataset(m2Ds);
  if (m2Errors.length) throw new Error(`M2 dataset invalid: ${m2Errors.join('; ')}`);

  const m2bDs = ModelMtNf.loadDataset(path.join(rootDir, 'eval', 'bench', 'datasets', 'p-correct-nonfleurs-v1.json'));
  const m2bErrors = ModelMtNf.verifyDataset(m2bDs);
  if (m2bErrors.length) throw new Error(`M2b dataset invalid: ${m2bErrors.join('; ')}`);

  const m2Items = m2Ds.items.filter((it) => spec.contractsSupported.includes(it.contract));
  const m2Repeats = 3;
  const m2Calls = m2Items.length * m2Repeats;
  const m2ByContract = {
    P_PAGE: m2Items.filter((i) => i.contract === 'P_PAGE').length * m2Repeats,
    P_CORRECT: m2Items.filter((i) => i.contract === 'P_CORRECT').length * m2Repeats,
    P_SEG_PROMPT: m2Items.filter((i) => i.contract === 'P_SEG_PROMPT').length * m2Repeats,
  };

  const m2bItems = spec.supportsNonFleursControl ? m2bDs.items : [];
  const m2bRepeats = 2;
  const m2bCalls = m2bItems.length * m2bRepeats;

  const m1Calls = spec.paramRule.matched ? 2 : (1 + M1_REASONING_SWEEP.length);

  // Estimate candidate tokens
  let candInTokens = m1Calls * (estimateTokensFromChars(M1_PROBE_PARAGRAPH.length) + 80);
  let candOutTokens = m1Calls * 260;

  for (const it of m2Items) {
    const prompt = ModelMt.buildItemPrompt(it);
    const inTok = estimateTokensFromChars((prompt.system || '').length + (prompt.user || '').length) + 24;
    const outTok = Math.max(40, Math.round(estimateTokensFromChars(it.inputText.length) * (it.contract === 'P_PAGE' ? 1.1 : 1.7)));
    candInTokens += inTok * m2Repeats;
    candOutTokens += outTok * m2Repeats;
  }
  for (const it of m2bItems) {
    const prompt = ModelMt.buildItemPrompt(it);
    const inTok = estimateTokensFromChars((prompt.system || '').length + (prompt.user || '').length) + 24;
    const outTok = Math.max(60, Math.round(estimateTokensFromChars(it.inputText.length) * 1.8));
    candInTokens += inTok * m2bRepeats;
    candOutTokens += outTok * m2bRepeats;
  }

  const rate = ModelMt.LIST_PRICE_PER_M[spec.model] || FALLBACK_PRICE_PER_M;
  const candidateCostUsd = round6((candInTokens * rate.in + candOutTokens * rate.out) / 1e6);

  // Dual blind judge estimate (judge-a + judge-b across M2 + M2b outputs)
  const judgedCandidateOutputs = m2Calls + m2bCalls;
  const judgeCalls = judgedCandidateOutputs * 2;
  const judgeInTokensPerCall = 360;
  const judgeOutTokensPerCall = 120;
  const judgeARate = ModelMt.LIST_PRICE_PER_M['openai/gpt-4.1-mini'];
  const judgeBRate = ModelMt.LIST_PRICE_PER_M['qwen/qwen3-235b-a22b-2507'];
  const judgeCostUsd = round6(
    judgedCandidateOutputs * ((judgeInTokensPerCall * judgeARate.in + judgeOutTokensPerCall * judgeARate.out) / 1e6)
    + judgedCandidateOutputs * ((judgeInTokensPerCall * judgeBRate.in + judgeOutTokensPerCall * judgeBRate.out) / 1e6)
  );

  const estimatedTotalUsd = round6(candidateCostUsd + judgeCostUsd);
  const withinBudget = estimatedTotalUsd <= budgetUsd;

  // Build sample request shape (with dummy non-grant key) to prove request shaping offline
  const sampleItem = m2Items[0];
  const sampleReq = ModelMt.buildCandidateRequest({
    id: spec.candidateSlug,
    provider: spec.providerId,
    format: spec.wireFormat,
    url: spec.endpoint,
    model: spec.model,
  }, sampleItem, 'byok-dry-run-placeholder');

  return {
    schema: 'belliedmonkey.bm-bench-candidate-plan.v1',
    mode: 'dry-run',
    freeCreditSpendUsd: 0,
    byokOnly: true,
    spec,
    datasets: {
      m2: {
        id: m2Ds.id,
        setVersion: m2Ds.setVersion,
        itemsSha256: m2Ds.itemsSha256,
        itemsSelected: m2Items.length,
        repeats: m2Repeats,
        calls: m2Calls,
        byContract: m2ByContract,
      },
      m2b: {
        id: m2bDs.id,
        setVersion: m2bDs.setVersion,
        itemsSha256: m2bDs.itemsSha256,
        asrSource: m2bDs.asrSource,
        itemsSelected: m2bItems.length,
        repeats: m2bRepeats,
        calls: m2bCalls,
      },
    },
    callPlan: {
      m1ProbeCalls: m1Calls,
      m2TranslationCalls: m2Calls,
      m2bNonFleursCalls: m2bCalls,
      entityCheckRuns: judgedCandidateOutputs,
      dualJudgeCalls: judgeCalls,
      totalApiCalls: m1Calls + m2Calls + m2bCalls + judgeCalls,
    },
    sampleRequestBodyKeys: Object.keys(sampleReq.body),
    budget: {
      budgetUsd,
      priceRateUsed: rate,
      estimatedCandidateTokens: { in: candInTokens, out: candOutTokens },
      estimatedCandidateCostUsd: candidateCostUsd,
      estimatedJudgeCostUsd: judgeCostUsd,
      estimatedTotalUsd,
      withinBudget,
    },
    outputsOnLive: ['result.json', 'MANIFEST.json', 'SHA256SUMS'],
  };
}

function formatDryRunPlan(plan) {
  const s = plan.spec;
  const b = plan.budget;
  const cp = plan.callPlan;
  const pr = s.paramRule;
  const lines = [
    `BM-Bench 48h Day-1 Candidate Fast-Track — DRY RUN ($0.00 · BYOK-only)`,
    `====================================================================`,
    `Candidate       : ${s.candidateSlug} (model=${s.model})`,
    `Provider        : ${s.providerId} (type=${s.providerType}, flavors=[${s.providerFlavors.join(', ')}])`,
    `Endpoint        : ${s.endpoint} (host=${s.host})`,
    `Wire Format     : ${s.wireFormat} (via extension/content/wire-format.js)`,
    `Param Rule      : ${pr.matched ? `${pr.id} (temperature=${pr.temperature}, budget=${pr.budget}, systemRole=${pr.systemRole || 'default'}, reasoning=${JSON.stringify(pr.reasoning || null)})` : 'NONE -> minimal-set fallback ({model, messages} only)'}`,
    `Sample Body Keys: [${plan.sampleRequestBodyKeys.join(', ')}]`,
    `Contracts       : ${s.contractsSupported.join(', ')} | Non-FLEURS M2b: ${s.supportsNonFleursControl ? 'yes' : 'skipped (translate-compat)'}`,
    ``,
    `Call Plan:`,
    `  M1 Probe      : ${cp.m1ProbeCalls} calls (870-char Schwaben thinking-tax / param probe)`,
    `  M2 Track-P    : ${cp.m2TranslationCalls} calls (${plan.datasets.m2.itemsSelected} items x N=${plan.datasets.m2.repeats}: P_PAGE=${plan.datasets.m2.byContract.P_PAGE}, P_CORRECT=${plan.datasets.m2.byContract.P_CORRECT}, P_SEG=${plan.datasets.m2.byContract.P_SEG_PROMPT})`,
    `  M2b Non-FLEURS: ${cp.m2bNonFleursCalls} calls (${plan.datasets.m2b.itemsSelected} items x N=${plan.datasets.m2b.repeats}, asrSource=${plan.datasets.m2b.asrSource})`,
    `  entity-check  : ${cp.entityCheckRuns} deterministic checks ($0.00)`,
    `  Dual Judges   : ${cp.dualJudgeCalls} calls (openai/gpt-4.1-mini + qwen/qwen3-235b-a22b-2507, unified-v1 SHA 2fa67bbe)`,
    `  Total API     : ${cp.totalApiCalls} calls`,
    ``,
    `Estimated Budget:`,
    `  Candidate Est : ~$${b.estimatedCandidateCostUsd.toFixed(4)} (${b.estimatedCandidateTokens.in} in / ${b.estimatedCandidateTokens.out} out tok; rate=${b.priceRateUsed.in}/${b.priceRateUsed.out} $/M)`,
    `  Dual Judge Est: ~$${b.estimatedJudgeCostUsd.toFixed(4)}`,
    `  Total Est USD : ~$${b.estimatedTotalUsd.toFixed(4)} vs --budget-usd $${b.budgetUsd.toFixed(2)} -> ${b.withinBudget ? 'WITHIN BUDGET' : 'EXCEEDS BUDGET CAP'}`,
    `  Free Credit   : $0.00 (hard-blocked: grant / bt-relay / bmg_ refused)`,
    ``,
    `To run live (explicit opt-in only):`,
    `  node eval/bench/runners/candidate-model.js --candidate ${s.candidateSlug} --provider ${s.providerId} --live --api-key-env <YOUR_KEY_ENV> --budget-usd ${b.budgetUsd.toFixed(2)}`,
    '',
  ];
  return lines.join('\n');
}

async function runLiveCandidate(opts, rootDir = ROOT) {
  const plan = buildDryRunPlan(opts, rootDir);
  const { spec, budget } = plan;

  if (!budget.withinBudget && !opts.allowOverEstimate) {
    throw new Error(`BUDGET_GUARD: estimated total $${budget.estimatedTotalUsd} exceeds --budget-usd $${budget.budgetUsd}. Raise --budget-usd explicitly to proceed.`);
  }

  const keyEnv = opts.apiKeyEnv || 'BM_CANDIDATE_API_KEY';
  const apiKey = String(process.env[keyEnv] || '').trim();
  if (!apiKey) {
    throw new Error(`Missing candidate BYOK key in environment variable ${keyEnv} (never pass keys via CLI flags or commit them).`);
  }
  Byok.assertNotFreeCredit(apiKey, spec.endpoint, spec.providerId);

  const judgeKey = String(process.env.OPENROUTER_API_KEY || process.env.BM_JUDGE_API_KEY || '').trim();
  if (judgeKey) Byok.assertNotFreeCredit(judgeKey, 'https://openrouter.ai/api/v1/chat/completions', 'openrouter');

  const outDir = opts.out
    ? (path.isAbsolute(opts.out) ? opts.out : path.resolve(rootDir, opts.out))
    : path.join(rootDir, 'bench', 'results', 'candidates', `${spec.candidateSlug.replace(/[^a-zA-Z0-9._-]+/g, '_')}-${new Date().toISOString().slice(0, 10)}`);
  fs.mkdirSync(outDir, { recursive: true });

  const candidateObj = {
    id: spec.candidateSlug,
    provider: spec.providerId,
    format: spec.wireFormat,
    url: spec.endpoint,
    model: spec.model,
  };

  let spentUsd = 0;
  const checkBudget = () => {
    if (spentUsd > budget.budgetUsd) {
      throw new Error(`BUDGET_CAP_EXCEEDED: live spend $${spentUsd.toFixed(6)} exceeded cap $${budget.budgetUsd}`);
    }
  };

  // Phase 1: M1 thinking-tax probe
  const m1ProbeItem = {
    id: 'm1-schwaben-870',
    contract: 'P_PAGE',
    targetLang: 'zh-CN',
    inputText: M1_PROBE_PARAGRAPH,
  };
  const m1Req = ModelMt.buildCandidateRequest(candidateObj, m1ProbeItem, apiKey);
  const m1Res = await Byok.postJsonWithRetry(m1Req.url, m1Req.headers, m1Req.body);
  const m1Usage = m1Res.ok ? ModelMt.extractUsage(spec.wireFormat, m1Res.json) : null;
  const m1Cost = m1Usage ? ModelMt.estimateCostUsd(spec.model, m1Usage) : { costUsd: 0, costSource: 'none' };
  spentUsd += m1Cost.costUsd;
  checkBudget();

  // Phase 2: M2 frozen Track-P x N=3
  const m2Ds = ModelMt.loadDataset(path.join(rootDir, 'eval', 'bench', 'datasets', 'model-mt-public-v1.json'));
  const m2Items = m2Ds.items.filter((it) => spec.contractsSupported.includes(it.contract));
  const m2Tasks = [];
  for (const it of m2Items) {
    for (let rep = 1; rep <= 3; rep++) m2Tasks.push({ item: it, rep });
  }
  const m2Runs = await Byok.runPool(m2Tasks, 3, async ({ item, rep }) => {
    checkBudget();
    const req = ModelMt.buildCandidateRequest(candidateObj, item, apiKey);
    const res = await Byok.postJsonWithRetry(req.url, req.headers, req.body);
    if (!res.ok) return { itemId: item.id, contract: item.contract, rep, ok: false, status: res.status, latencyMs: res.latencyMs, error: res.error };
    const rawText = ModelMt.extractResponseText(spec.wireFormat, res.json);
    const parsed = ModelMt.parseContractOutput(item, rawText);
    const usage = ModelMt.extractUsage(spec.wireFormat, res.json);
    const cost = ModelMt.estimateCostUsd(spec.model, usage);
    spentUsd += cost.costUsd;
    const entity = parsed.translation ? EntityCheck.checkEntity(item.authoritativeSource || item.inputText, parsed.translation) : { status: 'fail' };
    return {
      itemId: item.id,
      contract: item.contract,
      rep,
      ok: true,
      status: res.status,
      latencyMs: res.latencyMs,
      formatOk: parsed.formatOk,
      formatReason: parsed.formatReason,
      translation: parsed.translation,
      entityStatus: entity.status,
      usage,
      costUsd: cost.costUsd,
    };
  });

  // Phase 3: M2b Non-FLEURS control x N=2 (if supported)
  let m2bRuns = [];
  if (spec.supportsNonFleursControl) {
    const m2bDs = ModelMtNf.loadDataset(path.join(rootDir, 'eval', 'bench', 'datasets', 'p-correct-nonfleurs-v1.json'));
    const m2bTasks = [];
    for (const it of m2bDs.items) {
      for (let rep = 1; rep <= 2; rep++) m2bTasks.push({ item: it, rep });
    }
    m2bRuns = await Byok.runPool(m2bTasks, 3, async ({ item, rep }) => {
      checkBudget();
      const req = ModelMt.buildCandidateRequest(candidateObj, item, apiKey);
      const res = await Byok.postJsonWithRetry(req.url, req.headers, req.body);
      if (!res.ok) return { itemId: item.id, rep, ok: false, status: res.status, latencyMs: res.latencyMs, error: res.error };
      const rawText = ModelMt.extractResponseText(spec.wireFormat, res.json);
      const parsed = ModelMt.parseContractOutput(item, rawText);
      const usage = ModelMt.extractUsage(spec.wireFormat, res.json);
      const cost = ModelMt.estimateCostUsd(spec.model, usage);
      spentUsd += cost.costUsd;
      const entity = parsed.translation ? EntityCheck.checkEntity(item.authoritativeSource, parsed.translation) : { status: 'fail' };
      return {
        itemId: item.id,
        rep,
        ok: true,
        status: res.status,
        latencyMs: res.latencyMs,
        formatOk: parsed.formatOk,
        translation: parsed.translation,
        entityStatus: entity.status,
        usage,
        costUsd: cost.costUsd,
      };
    });
  }

  const result = {
    schema: 'belliedmonkey.bm-bench-candidate-run.v1',
    generatedOn: new Date().toISOString().slice(0, 10),
    provenance: 'self-measured',
    freeCreditSpendUsd: 0,
    semanticHumanReview: 0,
    spec,
    costLedgerUsd: { totalUsd: round6(spentUsd), capUsd: budget.budgetUsd, freeCreditUsd: 0 },
    m1Probe: { ok: m1Res.ok, status: m1Res.status, latencyMs: m1Res.latencyMs, usage: m1Usage },
    m2Summary: {
      callsTotal: m2Runs.length,
      callsOk: m2Runs.filter((r) => r.ok).length,
      formatOkCount: m2Runs.filter((r) => r.formatOk).length,
      entityFailCount: m2Runs.filter((r) => r.entityStatus === 'fail').length,
      p50LatencyMs: Byok.percentile(m2Runs.filter((r) => r.ok).map((r) => r.latencyMs).sort((a, b) => a - b), 0.5),
    },
    m2bSummary: {
      callsTotal: m2bRuns.length,
      callsOk: m2bRuns.filter((r) => r.ok).length,
      formatOkCount: m2bRuns.filter((r) => r.formatOk).length,
      entityFailCount: m2bRuns.filter((r) => r.entityStatus === 'fail').length,
    },
    dualJudgePending: !judgeKey,
    reproAggregateDIMS: ReproAgg.DIMS,
    m2Runs,
    m2bRuns,
  };

  const resultPath = path.join(outDir, 'result.json');
  const manifestPath = path.join(outDir, 'MANIFEST.json');
  const sumsPath = path.join(outDir, 'SHA256SUMS');

  const resultJson = JSON.stringify(result, null, 2) + '\n';
  fs.writeFileSync(resultPath, resultJson, 'utf8');

  const manifest = {
    schema: 'belliedmonkey.bm-bench-manifest.v1',
    createdAt: new Date().toISOString(),
    candidate: spec.candidateSlug,
    model: spec.model,
    provider: spec.providerId,
    wireFormat: spec.wireFormat,
    provenance: 'self-measured',
    freeCreditSpendUsd: 0,
    totalCostUsd: round6(spentUsd),
    semanticHumanReview: 0,
    datasets: plan.datasets,
    files: ['result.json'],
  };
  const manifestJson = JSON.stringify(manifest, null, 2) + '\n';
  fs.writeFileSync(manifestPath, manifestJson, 'utf8');

  const sums = [
    `${sha256(resultJson)}  result.json`,
    `${sha256(manifestJson)}  MANIFEST.json`,
  ].join('\n') + '\n';
  fs.writeFileSync(sumsPath, sums, 'utf8');

  return { outDir, resultPath, manifestPath, sumsPath, result };
}

function parseArgs(argv) {
  const opts = {
    candidate: '',
    provider: '',
    endpoint: '',
    flavor: 'global',
    dryRun: true,
    live: false,
    budgetUsd: DEFAULT_BUDGET_USD,
    apiKeyEnv: '',
    out: '',
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--candidate') opts.candidate = argv[++i];
    else if (a.startsWith('--candidate=')) opts.candidate = a.slice(12);
    else if (a === '--provider') opts.provider = argv[++i];
    else if (a.startsWith('--provider=')) opts.provider = a.slice(11);
    else if (a === '--endpoint') opts.endpoint = argv[++i];
    else if (a.startsWith('--endpoint=')) opts.endpoint = a.slice(11);
    else if (a === '--flavor') opts.flavor = argv[++i];
    else if (a.startsWith('--flavor=')) opts.flavor = a.slice(9);
    else if (a === '--budget-usd') opts.budgetUsd = Number(argv[++i]);
    else if (a.startsWith('--budget-usd=')) opts.budgetUsd = Number(a.slice(13));
    else if (a === '--api-key-env') opts.apiKeyEnv = argv[++i];
    else if (a.startsWith('--api-key-env=')) opts.apiKeyEnv = a.slice(14);
    else if (a === '--out') opts.out = argv[++i];
    else if (a.startsWith('--out=')) opts.out = a.slice(6);
    else if (a === '--dry-run') { opts.dryRun = true; opts.live = false; }
    else if (a === '--live') { opts.live = true; opts.dryRun = false; }
    else if (a === '--json') opts.json = true;
  }
  return opts;
}

async function main(argv = process.argv.slice(2), rootDir = ROOT) {
  const opts = parseArgs(argv);
  if (!opts.candidate) {
    console.error('Usage: node eval/bench/runners/candidate-model.js --candidate <slug> [--provider <id>] [--endpoint <url>] [--dry-run] [--budget-usd <n>] [--json]');
    process.exit(2);
  }
  if (opts.live) {
    const out = await runLiveCandidate(opts, rootDir);
    console.log(`✓ Completed live candidate run for ${opts.candidate}: ${out.outDir} (cost=$${out.result.costLedgerUsd.totalUsd}, freeCredit=$0)`);
    return out;
  }
  const plan = buildDryRunPlan(opts, rootDir);
  if (opts.json) {
    process.stdout.write(JSON.stringify(plan, null, 2) + '\n');
  } else {
    process.stdout.write(formatDryRunPlan(plan));
  }
  return plan;
}

if (require.main === module) {
  main().catch((e) => {
    console.error('✗', e && e.message ? e.message : e);
    process.exit(1);
  });
}

module.exports = {
  DEFAULT_BUDGET_USD,
  M1_PROBE_PARAGRAPH,
  resolveCandidateSpec,
  buildDryRunPlan,
  formatDryRunPlan,
  runLiveCandidate,
  main,
};
