#!/usr/bin/env node
'use strict';
// eval/bench/runners/model-mt-nonfleurs.js — BM-Model M2b Non-FLEURS Held-Out P_CORRECT Control Runner (BEL-384)
//
// Directly tests the Phase 1 M2 scientific hypothesis: did google/gemini-3.7-flash's +33.4pp
// lead on FLEURS-derived P_CORRECT come from genuine phonetic-context ASR repair or from
// FLEURS pretraining overlap?
//
// Runs 4 key models x 12 frozen non-FLEURS items (6 en->zh-CN + 6 zh-CN->en; ZERO FLEURS/ASCEND)
// x N=2 repeats (96 translation calls) + dual blind judges (openai/gpt-4.1-mini + qwen/qwen3-235b-a22b-2507,
// <= 192 judge calls, exact unified-v1 prompt SHA 2fa67bbe), aggregated via repro-aggregate.js & entity-check.js.
//
// Zero secrets printed or persisted; free-credit (bmg_ / bt-relay / grant) hard-blocked ($0.00).
//
// Usage:
//   node eval/bench/runners/model-mt-nonfleurs.js --dry-run
//   node eval/bench/runners/model-mt-nonfleurs.js --all [--cap=0.25] [--concurrency=4]
//   node eval/bench/runners/model-mt-nonfleurs.js --aggregate

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DATASET_PATH = path.join(ROOT, 'eval', 'bench', 'datasets', 'p-correct-nonfleurs-v1.json');
const PHASE1_MT_PATH = path.join(ROOT, 'bench', 'results', 'models', 'model-mt-v1.json');
const DEFAULT_OUT = path.join(ROOT, 'bench', 'results', 'models', 'model-mt-nonfleurs-v1.json');

const ModelMt = require(path.join(ROOT, 'eval', 'bench', 'runners', 'model-mt.js'));
const Byok = require(path.join(ROOT, 'eval', 'bench', 'lib', 'byok.js'));
const EntityCheck = require(path.join(ROOT, 'docs', 'qa', 'checks', 'entity-check.js'));
const ReproAgg = require(path.join(ROOT, 'docs', 'qa', 'checks', 'repro-aggregate.js'));

const TARGET_MODEL_IDS = [
  'openrouter-gemini-3.7-flash',
  'deepseek-v4-flash',
  'dashscope-qwen3.8-max',
  'dashscope-qwen-plus',
];
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const DEFAULT_CAP_USD = 0.25;
const REPEATS = 2;

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function loadDataset(datasetPath = DATASET_PATH) {
  return JSON.parse(fs.readFileSync(datasetPath, 'utf8'));
}

function verifyDataset(ds) {
  const errors = ModelMt.verifyDataset(ds);
  if (ds.id !== 'p-correct-nonfleurs-v1') errors.push(`unexpected dataset id: ${ds.id}`);
  if (ds.asrSource !== 'synthetic-sa-homophone-noise') errors.push(`asrSource must be synthetic-sa-homophone-noise, got ${ds.asrSource}`);
  if (ds.fleursItemCount !== 0 || ds.ascendItemCount !== 0) errors.push('fleursItemCount and ascendItemCount must be 0');
  for (const it of ds.items || []) {
    if (it.contract !== 'P_CORRECT') errors.push(`${it.id}: contract must be P_CORRECT`);
    if (it.asrSource !== 'synthetic-sa-homophone-noise') errors.push(`${it.id}: missing synthetic-sa-homophone-noise label`);
    if (it.provenance && /fleurs|ascend/i.test(String(it.provenance.dataset || ''))) {
      errors.push(`${it.id}: forbidden FLEURS/ASCEND provenance`);
    }
    if (it.provenance && it.provenance.fleursOverlap !== false) {
      errors.push(`${it.id}: fleursOverlap must be explicitly false`);
    }
    if (it.inputText === it.authoritativeSource) {
      errors.push(`${it.id}: inputText must contain synthetic ASR noise distinct from authoritativeSource`);
    }
  }
  return errors;
}

function getTargetCandidates() {
  return TARGET_MODEL_IDS.map((id) => {
    const c = ModelMt.CANDIDATES.find((x) => x.id === id);
    if (!c) throw new Error(`Missing candidate ${id} in model-mt.js`);
    return c;
  });
}

function cacheDirPath(rootDir = ROOT) {
  return path.join(rootDir, '.local', 'bm-bench-m2b-cache');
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

async function runTranslations(ds, { rootDir = ROOT, capUsd = DEFAULT_CAP_USD, concurrency = 4 } = {}) {
  const keys = Byok.loadKeysFromDisk(rootDir);
  const candidates = getTargetCandidates();
  const cacheDir = cacheDirPath(rootDir);
  const tasks = [];

  for (const cand of candidates) {
    const apiKey = keys[cand.keySlot];
    if (!apiKey) throw new Error(`Missing BYOK key slot ${cand.keySlot} for ${cand.id}`);
    Byok.assertNotFreeCredit(apiKey, cand.url, cand.provider);
    for (const item of ds.items) {
      for (let rep = 1; rep <= REPEATS; rep++) {
        tasks.push({ cand, item, rep, apiKey });
      }
    }
  }

  let capHit = false;
  let done = 0;
  await Byok.runPool(tasks, concurrency, async ({ cand, item, rep, apiKey }) => {
    const outFile = path.join(cacheDir, 'translations', cand.id, `${item.id}__r${rep}.json`);
    const existing = readJsonSafe(outFile);
    if (existing && existing.ok) {
      done += 1;
      return;
    }
    if (capHit) return;
    const spent = sumCacheSpendUsd(cacheDir).totalUsd;
    if (spent >= capUsd) {
      capHit = true;
      return;
    }

    const req = ModelMt.buildCandidateRequest(cand, item, apiKey);
    const res = await Byok.postJsonWithRetry(req.url, req.headers, req.body, { timeoutMs: 45000, maxRetries: 3 });
    if (!res.ok) {
      writeJsonAtomic(outFile, {
        modelId: cand.id, model: cand.model, itemId: item.id, rep,
        ok: false, status: res.status, latencyMs: res.latencyMs, error: res.error,
        rawText: '', translation: '', formatOk: false, formatReason: 'transport_error',
        costUsd: 0, costSource: 'none',
      });
      done += 1;
      return;
    }

    const rawText = ModelMt.extractResponseText(cand.format, res.json);
    const usage = ModelMt.extractUsage(cand.format, res.json);
    const cost = ModelMt.estimateCostUsd(cand.model, usage);
    const parsed = ModelMt.parseContractOutput(item, rawText);

    writeJsonAtomic(outFile, {
      modelId: cand.id,
      model: cand.model,
      provider: cand.provider,
      itemId: item.id,
      direction: item.direction,
      targetLang: item.targetLang,
      rep,
      ok: true,
      status: res.status,
      latencyMs: res.latencyMs,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      reasoningTokens: usage.reasoningTokens,
      finishReason: usage.finishReason,
      costUsd: cost.costUsd,
      costSource: cost.costSource,
      rawText,
      translation: parsed.translation,
      formatOk: parsed.formatOk,
      formatReason: parsed.formatReason,
      meta: parsed.meta,
    });
    done += 1;
  });

  if (capHit) throw new Error(`M2b spend cap $${capUsd} reached during translation phase`);
  return { completed: done, spend: sumCacheSpendUsd(cacheDir) };
}

async function runJudges(ds, { rootDir = ROOT, capUsd = DEFAULT_CAP_USD, concurrency = 4 } = {}) {
  const keys = Byok.loadKeysFromDisk(rootDir);
  const orKey = keys.key_chat_custom_chat;
  if (!orKey) throw new Error('Missing OpenRouter BYOK key key_chat_custom_chat for dual blind judges');
  Byok.assertNotFreeCredit(orKey, OPENROUTER_URL, 'openrouter');

  const cacheDir = cacheDirPath(rootDir);
  const itemById = new Map(ds.items.map((x) => [x.id, x]));
  const uniquePairs = new Map();

  for (const modelId of TARGET_MODEL_IDS) {
    const mDir = path.join(cacheDir, 'translations', modelId);
    if (!fs.existsSync(mDir)) continue;
    for (const f of fs.readdirSync(mDir).filter((x) => x.endsWith('.json')).sort()) {
      const rec = readJsonSafe(path.join(mDir, f));
      if (!rec || !rec.ok || !rec.formatOk || !rec.translation) continue;
      const key = `${rec.itemId}__${sha256(rec.translation).slice(0, 16)}`;
      if (!uniquePairs.has(key)) {
        uniquePairs.set(key, {
          key,
          itemId: rec.itemId,
          translation: rec.translation,
          item: itemById.get(rec.itemId),
        });
      }
    }
  }

  const judgeTasks = [];
  for (const pair of uniquePairs.values()) {
    for (const [judgeId, judgeModel] of Object.entries(ModelMt.JUDGE_MODELS)) {
      judgeTasks.push({ pair, judgeId, judgeModel });
    }
  }

  let capHit = false;
  await Byok.runPool(judgeTasks, concurrency, async ({ pair, judgeId, judgeModel }) => {
    const outFile = path.join(cacheDir, 'judges', judgeId, `${pair.key}.json`);
    const existing = readJsonSafe(outFile);
    if (existing && existing.ok && existing.verdict) return;
    if (capHit) return;
    if (sumCacheSpendUsd(cacheDir).totalUsd >= capUsd) {
      capHit = true;
      return;
    }

    const prompt = ModelMt.buildJudgePrompt(pair.item.targetLang, pair.item.authoritativeSource, pair.translation);
    const body = {
      model: judgeModel,
      temperature: 0,
      max_tokens: 900,
      messages: [{ role: 'user', content: prompt }],
    };
    const headers = {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + orKey,
    };
    const res = await Byok.postJsonWithRetry(OPENROUTER_URL, headers, body, { timeoutMs: 60000, maxRetries: 3 });
    if (!res.ok) {
      writeJsonAtomic(outFile, {
        judgeId, judgeModel, pairKey: pair.key, itemId: pair.itemId,
        ok: false, status: res.status, latencyMs: res.latencyMs, error: res.error,
        costUsd: 0, verdict: null,
      });
      return;
    }

    const raw = ModelMt.extractResponseText('chat-compat', res.json);
    const usage = ModelMt.extractUsage('chat-compat', res.json);
    const cost = ModelMt.estimateCostUsd(judgeModel, usage);
    const verdict = ModelMt.parseJudgeJson(raw);
    writeJsonAtomic(outFile, {
      judgeId,
      judgeModel,
      pairKey: pair.key,
      itemId: pair.itemId,
      ok: Boolean(verdict),
      status: res.status,
      latencyMs: res.latencyMs,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      costUsd: cost.costUsd,
      costSource: cost.costSource,
      verdict,
      rawSnippet: verdict ? null : String(raw || '').slice(0, 200),
    });
  });

  if (capHit) throw new Error(`M2b spend cap $${capUsd} reached during judge phase`);
  return { uniquePairs: uniquePairs.size, judgeTasks: judgeTasks.length, spend: sumCacheSpendUsd(cacheDir) };
}

function aggregateResults(ds, { rootDir = ROOT, outPath = DEFAULT_OUT, write = true } = {}) {
  const cacheDir = cacheDirPath(rootDir);
  const phase1 = fs.existsSync(PHASE1_MT_PATH) ? JSON.parse(fs.readFileSync(PHASE1_MT_PATH, 'utf8')) : null;
  const phase1ByModel = new Map((phase1 && phase1.models ? phase1.models : []).map((m) => [m.id, m]));
  const candidates = getTargetCandidates();
  const spend = sumCacheSpendUsd(cacheDir);

  let totalJudgeCalls = 0;
  for (const judgeId of Object.keys(ModelMt.JUDGE_MODELS)) {
    const jDir = path.join(cacheDir, 'judges', judgeId);
    if (fs.existsSync(jDir)) totalJudgeCalls += fs.readdirSync(jDir).filter((f) => f.endsWith('.json')).length;
  }

  const modelRows = [];
  for (const cand of candidates) {
    const itemAggs = [];
    const perItemDetails = [];
    const latencies = [];
    let callsTotal = 0, callsOk = 0, formatOkCount = 0, acceptedCorrCount = 0;
    let entityFailCount = 0, entityWarnCount = 0, entityCheckedCount = 0;
    let judgeAgreeNum = 0, judgeAgreeDen = 0;
    let thinkTokTotal = 0, modelCostUsd = 0, srcCharsTotal = 0;
    const costSources = new Set();

    for (const item of ds.items) {
      const sampleVerdicts = [];
      const repRecords = [];
      for (let rep = 1; rep <= REPEATS; rep++) {
        const rec = readJsonSafe(path.join(cacheDir, 'translations', cand.id, `${item.id}__r${rep}.json`));
        if (!rec) continue;
        callsTotal += 1;
        srcCharsTotal += item.inputText.length;
        modelCostUsd += Number(rec.costUsd || 0);
        if (rec.costSource && rec.costSource !== 'none') costSources.add(rec.costSource);
        if (rec.ok) {
          callsOk += 1;
          latencies.push(rec.latencyMs);
          thinkTokTotal += Number(rec.reasoningTokens || 0);
        }
        if (rec.formatOk) formatOkCount += 1;
        if (rec.meta && rec.meta.acceptedCorrection) acceptedCorrCount += 1;

        let judgedSample = { complete: true, pass: false, failed: { format: [rec.formatReason || 'format_fail'] } };
        let entStatus = 'fail';

        if (rec.ok && rec.formatOk && rec.translation) {
          const ent = EntityCheck.checkPair({
            source: item.authoritativeSource,
            translation: rec.translation,
            targetLang: item.targetLang,
            glossary: ds.glossary || [],
          });
          entStatus = ent.status;
          entityCheckedCount += 1;
          if (ent.status === 'fail') entityFailCount += 1;
          else if (ent.status === 'warn') entityWarnCount += 1;

          const pairKey = `${item.id}__${sha256(rec.translation).slice(0, 16)}`;
          const ja = readJsonSafe(path.join(cacheDir, 'judges', 'judge-a', `${pairKey}.json`));
          const jb = readJsonSafe(path.join(cacheDir, 'judges', 'judge-b', `${pairKey}.json`));
          const rawJudges = {
            'judge-a': ja && ja.verdict ? ja.verdict : null,
            'judge-b': jb && jb.verdict ? jb.verdict : null,
          };
          judgedSample = ReproAgg.judgeSample(rawJudges);

          if (judgedSample.complete) {
            const aPass = !(judgedSample.failed && judgedSample.failed['judge-a']);
            const bPass = !(judgedSample.failed && judgedSample.failed['judge-b']);
            judgeAgreeDen += 1;
            if (aPass === bPass) judgeAgreeNum += 1;
          }
        }
        sampleVerdicts.push(judgedSample);
        repRecords.push({
          rep,
          formatOk: Boolean(rec.formatOk),
          acceptedCorrection: Boolean(rec.meta && rec.meta.acceptedCorrection),
          correctedSource: (rec.meta && rec.meta.correctedSource) || '',
          translation: rec.translation || '',
          pass: judgedSample.complete ? judgedSample.pass : null,
          failed: judgedSample.failed || {},
          entityStatus: entStatus,
          latencyMs: rec.latencyMs,
        });
      }

      const agg = ReproAgg.aggregateItem(sampleVerdicts, { minJudged: REPEATS });
      agg.itemId = item.id;
      agg.direction = item.direction;
      agg.sourceGroup = item.provenance && item.provenance.dataset.startsWith('uk-ogl') ? 'uk-ogl-v3' : 'wikipedia-cc-by-sa';
      itemAggs.push(agg);
      perItemDetails.push({
        itemId: item.id,
        direction: item.direction,
        bucket: item.bucket,
        sourceGroup: agg.sourceGroup,
        passRate: agg.passRate,
        passCount: agg.passCount,
        judged: agg.judged,
        unstable: agg.unstable,
        failedDims: agg.failedDims,
        reps: repRecords,
      });
    }

    const overall = ReproAgg.aggregateRun(itemAggs);
    const enZh = ReproAgg.aggregateRun(itemAggs.filter((x) => x.direction === 'en->zh-CN'));
    const zhEn = ReproAgg.aggregateRun(itemAggs.filter((x) => x.direction === 'zh-CN->en'));
    const oglSub = ReproAgg.aggregateRun(itemAggs.filter((x) => x.sourceGroup === 'uk-ogl-v3'));
    const wikiSub = ReproAgg.aggregateRun(itemAggs.filter((x) => x.sourceGroup === 'wikipedia-cc-by-sa'));

    const p1 = phase1ByModel.get(cand.id);
    const phase1FleursScore = p1 && p1.byContract && p1.byContract.P_CORRECT ? p1.byContract.P_CORRECT.score : null;
    const phase1FleursSe = p1 && p1.byContract && p1.byContract.P_CORRECT ? p1.byContract.P_CORRECT.se : null;
    const deltaVsFleursPp = (overall.score != null && phase1FleursScore != null)
      ? Math.round((overall.score - phase1FleursScore) * 1000) / 10
      : null;

    latencies.sort((a, b) => a - b);
    const pct = (a, b) => (b ? Math.round((a / b) * 10000) / 100 : 0);

    modelRows.push({
      id: cand.id,
      label: cand.label,
      model: cand.model,
      provider: cand.provider,
      callsTotal,
      callsOk,
      formatOkPct: pct(formatOkCount, callsTotal),
      acceptedCorrectionPct: pct(acceptedCorrCount, callsTotal),
      overall,
      byDirection: {
        'en->zh-CN': enZh,
        'zh-CN->en': zhEn,
      },
      bySourceGroup: {
        'uk-ogl-v3': oglSub,
        'wikipedia-cc-by-sa': wikiSub,
      },
      phase1Comparison: {
        fleursPcorrectScore: phase1FleursScore,
        fleursPcorrectSe: phase1FleursSe,
        nonFleursControlScore: overall.score,
        nonFleursControlSe: overall.se,
        deltaControlMinusFleursPp: deltaVsFleursPp,
      },
      entityCheck: {
        checked: entityCheckedCount,
        failCount: entityFailCount,
        warnCount: entityWarnCount,
        failRatePct: pct(entityFailCount, entityCheckedCount),
      },
      judgeAgreementPct: pct(judgeAgreeNum, judgeAgreeDen),
      latencyMs: {
        p50: Byok.percentile(latencies, 0.5),
        p90: Byok.percentile(latencies, 0.9),
      },
      thinkingTokensTotal: thinkTokTotal,
      cost: {
        totalUsd: Math.round(modelCostUsd * 1e6) / 1e6,
        usdPer10kChars: srcCharsTotal ? Math.round((modelCostUsd / srcCharsTotal) * 10000 * 1e6) / 1e6 : 0,
        costSource: [...costSources].join('+') || 'list-price-estimate',
      },
      items: perItemDetails,
    });
  }

  modelRows.sort((a, b) => (b.overall.score || 0) - (a.overall.score || 0));

  // Derive scientific hypothesis verdict cleanly from measured spreads
  const gem = modelRows.find((m) => m.id === 'openrouter-gemini-3.7-flash');
  const others = modelRows.filter((m) => m.id !== 'openrouter-gemini-3.7-flash');
  const bestOther = others.slice().sort((a, b) => (b.overall.score || 0) - (a.overall.score || 0))[0];
  const geminiLeadNonFleursPp = (gem && bestOther && gem.overall.score != null && bestOther.overall.score != null)
    ? Math.round((gem.overall.score - bestOther.overall.score) * 1000) / 10
    : null;
  const phase1LeadPp = 33.4;

  let scientificVerdict = 'inconclusive';
  if (geminiLeadNonFleursPp != null) {
    if (geminiLeadNonFleursPp >= 15) {
      scientificVerdict = 'genuine-phonetic-repair-advantage-holds';
    } else if (geminiLeadNonFleursPp <= 5) {
      scientificVerdict = 'fleurs-pretraining-overlap-strongly-implicated';
    } else {
      scientificVerdict = 'partial-phonetic-advantage-plus-fleurs-overlap-amplification';
    }
  }

  const report = {
    schema: 'belliedmonkey.bm-bench-model-mt-nonfleurs.v1',
    generatedOn: '2026-12-16',
    benchVersion: '1.0.0-phase2',
    suite: 'BM-Model',
    subSuite: 'M2b_nonFleursControl',
    tracks: ['Track-P'],
    provenance: 'self-measured',
    asrSource: 'synthetic-sa-homophone-noise',
    freeCreditSpendUsd: 0,
    semanticHumanReview: 0,
    dataset: {
      path: 'eval/bench/datasets/p-correct-nonfleurs-v1.json',
      id: ds.id,
      setVersion: ds.setVersion,
      itemsSha256: ds.itemsSha256,
      itemCount: ds.itemCount,
      fleursItemCount: ds.fleursItemCount,
      ascendItemCount: ds.ascendItemCount,
      asrSource: ds.asrSource,
    },
    protocol: {
      contract: 'P_CORRECT',
      repeatsPerItem: REPEATS,
      modelsEvaluated: modelRows.length,
      translationCalls: modelRows.reduce((a, m) => a + m.callsTotal, 0),
      judgeCalls: totalJudgeCalls,
      judges: ModelMt.JUDGE_MODELS,
      judgePromptVersion: 'unified-v1',
      judgePromptSkeletonSha256: sha256(ModelMt.buildJudgePrompt('en', '{gold}', '{candidate}')),
    },
    costLedgerUsd: {
      translationUsd: spend.translationUsd,
      judgeUsd: spend.judgeUsd,
      totalUsd: spend.totalUsd,
      capUsd: DEFAULT_CAP_USD,
      freeCreditUsd: 0,
    },
    hypothesisResult: {
      phase1FleursGeminiLeadOverRunnerUpPp: phase1LeadPp,
      nonFleursControlGeminiLeadOverRunnerUpPp: geminiLeadNonFleursPp,
      nonFleursRunnerUpModelId: bestOther ? bestOther.id : null,
      verdictCode: scientificVerdict,
      summary: gem && bestOther
        ? `On 12 non-FLEURS held-out P_CORRECT items (asrSource=synthetic-sa-homophone-noise, N=2), gemini-3.7-flash scored ${(gem.overall.score * 100).toFixed(1)}% vs runner-up ${bestOther.id} at ${(bestOther.overall.score * 100).toFixed(1)}% (lead ${geminiLeadNonFleursPp >= 0 ? '+' : ''}${geminiLeadNonFleursPp}pp vs +${phase1LeadPp}pp on FLEURS in Phase 1).`
        : 'Incomplete data.',
    },
    models: modelRows,
    limitations: [
      'asrSource=synthetic-sa-homophone-noise: All 12 items inject deterministic Apple SpeechAnalyzer-style homophone/boundary corruptions onto clean CC BY-SA 4.0 Wikipedia and UK OGL v3.0 sentences; results test phonetic-context repair vs FLEURS memorization, and are NOT conflated with real ear-checked human audio.',
      'semanticHumanReview=0: Quality verdicts use calibrated dual blind LLM judges (gpt-4.1-mini + qwen3-235b-a22b-2507, unified-v1 SHA 2fa67bbe) + deterministic entity-check.js.',
      'N=2 repeats per item over 12 items provides tight budget control (<= $0.25) with explicit binomial SE reported per model.',
    ],
  };

  if (write) {
    writeJsonAtomic(outPath, report);
  }
  return report;
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const doRun = args.includes('--run') || args.includes('--all');
  const doJudge = args.includes('--judge') || args.includes('--all');
  const doAgg = args.includes('--aggregate') || args.includes('--all');
  const capArg = args.find((a) => a.startsWith('--cap='));
  const capUsd = capArg ? Number(capArg.slice(6)) : DEFAULT_CAP_USD;
  const concArg = args.find((a) => a.startsWith('--concurrency='));
  const concurrency = concArg ? Math.max(1, Math.min(8, Number(concArg.slice(14)) || 4)) : 4;

  const ds = loadDataset();
  const errs = verifyDataset(ds);
  if (errs.length) throw new Error('Invalid M2b dataset: ' + errs.join('; '));

  if (dryRun || (!doRun && !doJudge && !doAgg)) {
    const cands = getTargetCandidates();
    console.log(`M2b Non-FLEURS dry-run OK: ${ds.itemCount} items (0 FLEURS, 0 ASCEND, asrSource=${ds.asrSource}, sha=${ds.itemsSha256.slice(0, 16)})`);
    for (const c of cands) {
      const req = ModelMt.buildCandidateRequest(c, ds.items[0], 'test-byok-key');
      console.log(`  - ${c.id} (${c.model}) -> caps=${req.caps.id} budget=${req.body.max_tokens || req.body.max_completion_tokens}`);
    }
    return;
  }

  if (doRun) {
    const r = await runTranslations(ds, { capUsd, concurrency });
    console.log(`M2b translations complete: ${r.completed} calls | spend=$${r.spend.totalUsd}`);
  }
  if (doJudge) {
    const j = await runJudges(ds, { capUsd, concurrency });
    console.log(`M2b dual judges complete: ${j.uniquePairs} unique pairs (${j.judgeTasks} judge slots) | spend=$${j.spend.totalUsd}`);
  }
  if (doAgg) {
    const rep = aggregateResults(ds, { write: true });
    console.log(`M2b Non-FLEURS Control (${path.relative(ROOT, DEFAULT_OUT)}) · total=$${rep.costLedgerUsd.totalUsd} ($0 free credit)`);
    console.log(`  Verdict [${rep.hypothesisResult.verdictCode}]: ${rep.hypothesisResult.summary}`);
    for (const m of rep.models) {
      const p1 = m.phase1Comparison.fleursPcorrectScore != null ? `${(m.phase1Comparison.fleursPcorrectScore * 100).toFixed(1)}%` : 'n/a';
      console.log(`  - ${m.id}: non-FLEURS=${(m.overall.score * 100).toFixed(1)}% ±${(m.overall.se * 100).toFixed(1)}pp (en->zh ${(m.byDirection['en->zh-CN'].score * 100).toFixed(1)}%, zh->en ${(m.byDirection['zh-CN->en'].score * 100).toFixed(1)}%, OGL ${(m.bySourceGroup['uk-ogl-v3'].score * 100).toFixed(1)}%) | Phase1 FLEURS=${p1} | fmt=${m.formatOkPct}% | entFail=${m.entityCheck.failRatePct}% | P50=${m.latencyMs.p50}ms`);
    }
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e && e.stack ? e.stack : String(e));
    process.exit(1);
  });
}

module.exports = {
  ROOT,
  DATASET_PATH,
  DEFAULT_OUT,
  TARGET_MODEL_IDS,
  loadDataset,
  verifyDataset,
  getTargetCandidates,
  aggregateResults,
};
