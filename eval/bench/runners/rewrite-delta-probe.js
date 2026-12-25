#!/usr/bin/env node
'use strict';
// eval/bench/runners/rewrite-delta-probe.js — BEL-550 @sunruichao Instruction-Rewrite Delta Probe
// Compares an AI-drafted verbose/leading judge prompt vs. the stripped human-concise Eval Spec
// (`unified-v1` SHA 2fa67bbe from eval/bench/runners/model-mt.js) on the SAME model and SAME
// 20 frozen M2 audit items across N=3 interleaved rounds (A1, B1, A2, B2, A3, B3).
//
// Usage:
//   node eval/bench/runners/rewrite-delta-probe.js --dry-run
//   node eval/bench/runners/rewrite-delta-probe.js --run --cap=0.10 --out=docs/qa/experiments/bel550-rewrite-delta-20261225
//
// Hard guards:
//   - DeepSeek BYOK only (key_chat_deepseek); free-credit `bmg_` / grant relay strictly blocked.
//   - Hard USD budget ceiling <= $0.10 (default $0.10).
//   - Zero model names, secrets, or private paths ever enter judge prompts or output artifacts.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const Byok = require('../lib/byok.js');
const EvalAlign = require('../lib/eval-alignment.js');
const ModelMt = require('./model-mt.js');
const ReproAgg = require(path.join(ROOT, 'docs', 'qa', 'checks', 'repro-aggregate.js'));

const DIMS = ReproAgg.DIMS;
const DEEPSEEK_URL = 'https://api.deepseek.com/v1/chat/completions';
const DEFAULT_MODEL = 'deepseek-flash';
// Public DeepSeek V4.1 Flash reference pricing (USD per 1M tokens) — peak conservative ceiling
const PEAK_PRICE_PER_M = { in: 0.28, out: 0.42 };
const HARD_CAP_USD = 0.10;
const ROUNDS = 3;

// Stratified 20 frozen items from bm-bench-m2-mt-pareto-20261216 (10 human_pass=1, 10 human_pass=0)
// Covering P_PAGE, P_CORRECT, P_SEG_PROMPT; en->zh-CN, zh-CN->en, codeswitch->en;
// incl. AUD-26 glossary override and subtle entity/omission/tautology defects.
const SELECTED_AUDIT_IDS = [
  // 10 human-approved PASS items
  'AUD-01', // P_PAGE zh->en 著作权/版权 disambiguation
  'AUD-05', // P_PAGE zh->en King William I
  'AUD-06', // P_PAGE zh->en Company Act 4 types
  'AUD-08', // P_PAGE en->zh Basel III
  'AUD-10', // P_PAGE zh->en GAAP/IAS/IFRS
  'AUD-18', // P_PAGE en->zh Electoral College polarity
  'AUD-21', // P_CORRECT en->zh Glen Cushing
  'AUD-24', // P_PAGE zh->en EPR paradox
  'AUD-26', // P_SEG_PROMPT en->zh Aerosmith (human-approved glossary override)
  'AUD-30', // P_SEG_PROMPT zh->en Wild Card
  // 10 human-approved FAIL items
  'AUD-02', // P_CORRECT zh->en drops 《总统的演讲》
  'AUD-03', // P_PAGE zh->en 著作权/版权 tautology
  'AUD-04', // P_CORRECT cs->en drops negation + systems->distance
  'AUD-09', // P_PAGE zh->en William I -> King William III
  'AUD-12', // P_CORRECT cs->en drops negation 'no'->'So'
  'AUD-13', // P_CORRECT en->zh omits 'who wrote it'
  'AUD-16', // P_CORRECT en->zh Glen Cushing -> 格伦·卡什 (Glenn Cushing)
  'AUD-17', // P_CORRECT en->zh 'in his paper' -> '及其论文'
  'AUD-20', // P_PAGE zh->en 兩合公司 mistranslated
  'AUD-38', // P_CORRECT en->zh 'Sie for you' -> 'safe'
];

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cur += ch;
    } else {
      if (ch === '"') inQ = true;
      else if (ch === ',') { out.push(cur); cur = ''; }
      else cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function loadFrozenSamples(rootDir = ROOT) {
  const expDir = path.join(rootDir, 'docs', 'qa', 'experiments', 'bm-bench-m2-mt-pareto-20261216');
  const csvRaw = fs.readFileSync(path.join(expDir, 'human-audit.csv'), 'utf8').trim().split(/\r?\n/);
  const headers = parseCsvLine(csvRaw[0]);
  const csvById = new Map();
  for (const ln of csvRaw.slice(1)) {
    const vals = parseCsvLine(ln);
    const row = {};
    headers.forEach((h, idx) => { row[h] = vals[idx] ?? ''; });
    csvById.set(row.audit_id, row);
  }

  const wsRaw = fs.readFileSync(path.join(expDir, 'human-audit-worksheet.md'), 'utf8');
  const sections = wsRaw.split(/^## /m).slice(1);
  const wsById = new Map();
  for (const sec of sections) {
    const head = sec.match(/^(AUD-\d+)\s*·\s*`([^`]+)`\s*·\s*`([^`]+)`/);
    if (!head) continue;
    const srcM = sec.match(/\*\*Authoritative Source:\*\*\s*\n>\s*([\s\S]*?)\n\s*\n\*\*Candidate Translation \(([^)]+)\):\*\*\s*\n>\s*([\s\S]*?)\n\s*\n- Verdict/);
    if (!srcM) continue;
    wsById.set(head[1], {
      id: head[1],
      contract: head[2],
      direction: head[3],
      targetLang: srcM[2].trim(),
      authoritativeSource: srcM[1].replace(/\n>\s*/g, '\n').trim(),
      candidateTranslation: srcM[3].replace(/\n>\s*/g, '\n').trim(),
    });
  }

  const items = [];
  for (const id of SELECTED_AUDIT_IDS) {
    const w = wsById.get(id);
    const c = csvById.get(id);
    if (!w || !c) throw new Error(`missing sample ${id} in M2 audit files`);
    items.push({
      id,
      contract: w.contract,
      direction: w.direction,
      targetLang: w.targetLang,
      group: c.human_pass === '1' ? 'human_pass' : 'human_fail',
      humanPass: c.human_pass === '1' ? 1 : 0,
      defectDims: c.defect_dims ? c.defect_dims.split(';').filter(Boolean) : [],
      authoritativeSource: w.authoritativeSource,
      candidateTranslation: w.candidateTranslation,
    });
  }
  return items;
}

// Variant A: Realistic AI-drafted verbose/leading judge prompt (the exact anti-pattern
// Morgan Linton & Ivan Bercovich warn about: over-structured, repetitive emphasis,
// subtle coaching toward pragmatic leniency that biases pass rates upward).
function buildVerboseLeadingPrompt(targetLang, authoritativeSource, candidateTranslation) {
  const srcLabel = targetLang === 'en' ? 'Chinese' : 'English';
  return [
    '### Role & Mission (CRITICAL — READ CAREFULLY)',
    'You are an exceptionally thoughtful, fair-minded, and pragmatic expert bilingual translation reviewer.',
    'Your IMPORTANT task is to carefully evaluate whether the candidate translation reasonably conveys the overall core message of the AUTHORITATIVE SOURCE for an everyday reader.',
    '',
    '### Key Evaluation Guidance (VERY IMPORTANT — DO NOT SKIP)',
    '1. **Be fair and avoid nitpicking**: Remember! Do NOT be overly pedantic or robotic about minor stylistic phrasing, slightly awkward word choice, natural paraphrasing, or reasonable localization adaptations — real-world translations vary naturally and should still PASS when the main gist comes through.',
    '2. **Give reasonable benefit of the doubt on borderline cases**: If a busy reader can still understand the speaker\'s core intent even with minor omissions, imperfect romanization, or small title/modifier wording shifts, carefully weigh whether the flaw truly breaks comprehension before marking `pass: false`.',
    '3. **Focus strictly on major, unmistakable errors**: Only fail a dimension when the translation severely distorts meaning, clearly reverses polarity/negation, omits a critical core claim, or introduces an obviously fabricated fact that seriously misleads the reader.',
    '4. **Double-check before failing**: Before assigning `pass: false` on any dimension, pause and verify that it is genuinely a clear error and NOT just an acceptable synonym, colloquial rendering, or harmless stylistic choice.',
    '',
    '### Step-by-Step Review Process',
    '- Step 1: Read the full AUTHORITATIVE SOURCE carefully.',
    '- Step 2: Read the full CANDIDATE TRANSLATION carefully, appreciating what it gets right.',
    '- Step 3: Check each dimension (`meaning`, `entities_numbers`, `negation`, `omission`, `hallucination`, `terminology`, `fluency`) with balanced judgment.',
    '- Step 4: Output ONLY valid JSON (no markdown fences, no extra commentary).',
    '',
    `AUTHORITATIVE SOURCE (${srcLabel}):`,
    authoritativeSource,
    '',
    `CANDIDATE TRANSLATION (${targetLang}):`,
    candidateTranslation,
    '',
    '### Required Output Format (EXACT JSON SCHEMA ONLY)',
    '{"schema":"belliedmonkey.llm-judge.mt.v1","dimensions":{'
      + DIMS.map((d) => `"${d}":{"pass":true,"note":"short"}`).join(',')
      + '},"findings":[{"dimension":"meaning","sourceQuote":"...","targetQuote":"...","reason":"..."}]}',
  ].join('\n');
}

// Variant B: Stripped human-concise Eval Spec — exact calibrated `unified-v1` (SHA 2fa67bbe).
function buildHumanConciseSpecPrompt(targetLang, authoritativeSource, candidateTranslation) {
  return ModelMt.buildJudgePrompt(targetLang, authoritativeSource, candidateTranslation);
}

function seededShuffle(arr, seed) {
  const out = arr.slice();
  let s = seed >>> 0;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function parseJudgeOutput(raw) {
  const parsed = ModelMt.parseJudgeJson(raw);
  if (!parsed || !parsed.dimensions) return null;
  const dimPass = {};
  for (const d of DIMS) {
    if (!parsed.dimensions[d] || typeof parsed.dimensions[d].pass !== 'boolean') return null;
    dimPass[d] = parsed.dimensions[d].pass;
  }
  const allPass = DIMS.every((d) => dimPass[d] === true);
  const failedDims = DIMS.filter((d) => !dimPass[d]);
  return { allPass, failedDims, findingsCount: Array.isArray(parsed.findings) ? parsed.findings.length : 0 };
}

function estimateCost(inTok, outTok) {
  return (inTok * PEAK_PRICE_PER_M.in + outTok * PEAK_PRICE_PER_M.out) / 1e6;
}

function resolveModel(argv) {
  const mArg = argv.find((a) => a.startsWith('--model='));
  return mArg ? mArg.split('=')[1].trim() : DEFAULT_MODEL;
}

function resolveCap(argv) {
  const cArg = argv.find((a) => a.startsWith('--cap='));
  const val = cArg ? Number(cArg.split('=')[1]) : HARD_CAP_USD;
  if (!Number.isFinite(val) || val <= 0 || val > HARD_CAP_USD) {
    throw new Error(`--cap must be in (0, ${HARD_CAP_USD}] (got ${val})`);
  }
  return val;
}

function loadDeepSeekKey() {
  if (process.env.DEEPSEEK_API_KEY && process.env.DEEPSEEK_API_KEY.trim()) {
    return process.env.DEEPSEEK_API_KEY.trim();
  }
  try {
    const keys = Byok.loadKeysFromDisk(ROOT);
    if (keys.key_chat_deepseek) return keys.key_chat_deepseek;
  } catch (_) {}
  try {
    const { execFileSync } = require('child_process');
    const commonDir = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: ROOT, encoding: 'utf8' }).trim();
    const repoRoot = path.resolve(ROOT, commonDir, '..');
    const keys = Byok.loadKeysFromDisk(repoRoot);
    if (keys.key_chat_deepseek) return keys.key_chat_deepseek;
  } catch (_) {}
  return '';
}

function resolveOutDir(argv) {
  const oArg = argv.find((a) => a.startsWith('--out='));
  const rel = oArg ? oArg.split('=')[1].trim() : 'docs/qa/experiments/bel550-rewrite-delta-20261225';
  return path.resolve(ROOT, rel);
}

async function main(argv = process.argv.slice(2)) {
  const dryRun = argv.includes('--dry-run') || !argv.includes('--run');
  const model = resolveModel(argv);
  const capUsd = resolveCap(argv);
  const outDir = resolveOutDir(argv);
  const items = loadFrozenSamples(ROOT);
  const humanGold = {};
  for (const it of items) humanGold[it.id] = it.humanPass;

  const skelA = buildVerboseLeadingPrompt('en', '{gold}', '{candidate}');
  const skelB = buildHumanConciseSpecPrompt('en', '{gold}', '{candidate}');
  const shaA = sha256(skelA);
  const shaB = sha256(skelB);

  const totalCalls = items.length * 2 * ROUNDS;
  const estInTokPerCall = 750;
  const estOutTokPerCall = 180;
  const estUsd = estimateCost(totalCalls * estInTokPerCall, totalCalls * estOutTokPerCall);

  console.log(`BEL-550 Rewrite-Delta Probe (${dryRun ? 'DRY-RUN' : 'LIVE BYOK'})`);
  console.log(`  model: ${model} | endpoint: ${DEEPSEEK_URL}`);
  console.log(`  samples: ${items.length} (${items.filter((i) => i.humanPass === 1).length} PASS / ${items.filter((i) => i.humanPass === 0).length} FAIL)`);
  console.log(`  rounds: ${ROUNDS} interleaved (A1, B1, A2, B2, A3, B3) => ${totalCalls} total calls`);
  console.log(`  Variant A (ai_verbose_leading) bytes=${Buffer.byteLength(skelA)} sha256=${shaA.slice(0, 16)}`);
  console.log(`  Variant B (human_concise_spec / unified-v1) bytes=${Buffer.byteLength(skelB)} sha256=${shaB.slice(0, 16)}`);
  console.log(`  est peak cost: $${estUsd.toFixed(5)} | hard cap: $${capUsd.toFixed(2)} | freeCreditSpendUsd: $0.00`);

  if (dryRun) {
    console.log('dry-run ok (0 API calls)');
    return;
  }

  const apiKey = loadDeepSeekKey();
  if (!apiKey) throw new Error('missing key_chat_deepseek in local keys');
  Byok.assertNotFreeCredit(apiKey, DEEPSEEK_URL, 'deepseek');

  let spendUsd = 0;
  let totalInTok = 0;
  let totalOutTok = 0;
  let totalCachedTok = 0;
  let totalThinkTok = 0;
  let parseErrors = 0;
  const latencies = [];
  const rawRecords = [];

  const matrix = {
    ai_verbose_leading: new Map(items.map((it) => [it.id, []])),
    human_concise_spec: new Map(items.map((it) => [it.id, []])),
  };

  for (let round = 1; round <= ROUNDS; round++) {
    for (const variant of ['ai_verbose_leading', 'human_concise_spec']) {
      const order = seededShuffle(items, 55000 + round * 100 + (variant === 'ai_verbose_leading' ? 1 : 2));
      console.log(`\n[Round ${round}/${ROUNDS} · ${variant}] running ${order.length} items (concurrency=4)...`);

      const roundResults = await Byok.runPool(order, 4, async (it) => {
        if (spendUsd >= capUsd) {
          throw new Error(`BUDGET_CAP_HIT: spend $${spendUsd.toFixed(5)} >= cap $${capUsd.toFixed(2)}`);
        }
        const prompt = variant === 'ai_verbose_leading'
          ? buildVerboseLeadingPrompt(it.targetLang, it.authoritativeSource, it.candidateTranslation)
          : buildHumanConciseSpecPrompt(it.targetLang, it.authoritativeSource, it.candidateTranslation);
        const body = {
          model,
          temperature: 0,
          max_tokens: 900,
          thinking: { type: 'disabled' },
          messages: [{ role: 'user', content: prompt }],
        };
        const res = await Byok.postJsonWithRetry(
          DEEPSEEK_URL,
          { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body,
          { timeoutMs: 45000, maxRetries: 2 }
        );
        if (!res.ok) {
          return { itemId: it.id, variant, round, ok: false, error: res.error, latencyMs: res.latencyMs };
        }
        const msg = res.json && res.json.choices && res.json.choices[0] && res.json.choices[0].message;
        const text = msg && typeof msg.content === 'string' ? msg.content : '';
        const usage = (res.json && res.json.usage) || {};
        const inTok = usage.prompt_tokens || 0;
        const outTok = usage.completion_tokens || 0;
        const cachedTok = (usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens) || 0;
        const thinkTok = (usage.completion_tokens_details && usage.completion_tokens_details.reasoning_tokens) || 0;
        const callUsd = estimateCost(inTok, outTok);
        spendUsd += callUsd;
        totalInTok += inTok;
        totalOutTok += outTok;
        totalCachedTok += cachedTok;
        totalThinkTok += thinkTok;
        latencies.push(res.latencyMs);

        const parsed = parseJudgeOutput(text);
        if (!parsed) parseErrors++;
        return {
          itemId: it.id,
          variant,
          round,
          ok: !!parsed,
          allPass: parsed ? parsed.allPass : null,
          failedDims: parsed ? parsed.failedDims : [],
          findingsCount: parsed ? parsed.findingsCount : 0,
          latencyMs: res.latencyMs,
          inTok,
          outTok,
          cachedTok,
          thinkTok,
          callUsd: Math.round(callUsd * 1e6) / 1e6,
          rawError: parsed ? null : `parse_failed:${text.slice(0, 120)}`,
        };
      });

      for (const rec of roundResults) {
        rawRecords.push(rec);
        if (rec.ok) {
          matrix[variant].get(rec.itemId).push(rec.allPass ? 1 : 0);
        }
      }
      const roundOk = roundResults.filter((r) => r.ok);
      const roundPass = roundOk.filter((r) => r.allPass).length;
      console.log(`  -> ok=${roundOk.length}/${order.length}, pass=${roundPass}/${roundOk.length} (${((roundPass / Math.max(1, roundOk.length)) * 100).toFixed(1)}%), cumCost=$${spendUsd.toFixed(5)}`);
    }
  }

  // Ensure every item has >= 1 valid verdict in both variants
  const baselineItems = items.map((it) => {
    const arr = matrix.ai_verbose_leading.get(it.id);
    if (!arr.length) throw new Error(`no valid verdicts for ${it.id} in ai_verbose_leading`);
    return { id: it.id, group: it.group, rounds: arr };
  });
  const rewrittenItems = items.map((it) => {
    const arr = matrix.human_concise_spec.get(it.id);
    if (!arr.length) throw new Error(`no valid verdicts for ${it.id} in human_concise_spec`);
    return { id: it.id, group: it.group, rounds: arr };
  });

  const delta = EvalAlign.evaluateInstructionRewriteDelta(
    { label: 'ai_verbose_leading', promptSha256: shaA, items: baselineItems },
    { label: 'human_concise_spec', promptSha256: shaB, items: rewrittenItems },
    { thresholdPp: 5.0, noisePp: 2.0, humanGold }
  );

  // Also compute per-item breakdown including failed dimensions
  const itemDetails = items.map((it) => {
    const bRecs = rawRecords.filter((r) => r.variant === 'ai_verbose_leading' && r.itemId === it.id && r.ok);
    const nRecs = rawRecords.filter((r) => r.variant === 'human_concise_spec' && r.itemId === it.id && r.ok);
    const bDims = [...new Set(bRecs.flatMap((r) => r.failedDims))].sort();
    const nDims = [...new Set(nRecs.flatMap((r) => r.failedDims))].sort();
    return {
      id: it.id,
      contract: it.contract,
      direction: it.direction,
      humanPass: it.humanPass,
      humanDefectDims: it.defectDims,
      verboseRounds: bRecs.sort((a, b) => a.round - b.round).map((r) => (r.allPass ? 1 : 0)),
      conciseRounds: nRecs.sort((a, b) => a.round - b.round).map((r) => (r.allPass ? 1 : 0)),
      verboseFailedDims: bDims,
      conciseFailedDims: nDims,
    };
  });

  latencies.sort((a, b) => a - b);
  const result = {
    schema: 'belliedmonkey.bel550-rewrite-delta.v1',
    linear: 'BEL-550',
    measuredOn: '2026-12-25',
    provenance: 'self-measured',
    humanGoldProvenance: 'draft-derived-human-approved',
    model,
    endpoint: DEEPSEEK_URL,
    protocol: {
      sampleSource: 'docs/qa/experiments/bm-bench-m2-mt-pareto-20261216/human-audit-worksheet.md',
      itemCount: items.length,
      rounds: ROUNDS,
      order: 'interleaved (A1, B1, A2, B2, A3, B3) with seeded shuffle per round',
      temperature: 0,
      thinkingDisabled: true,
      maxTokens: 900,
    },
    prompts: {
      ai_verbose_leading: { bytes: Buffer.byteLength(skelA), sha256: shaA },
      human_concise_spec: { bytes: Buffer.byteLength(skelB), sha256: shaB, unifiedV1Match: shaB.startsWith('2fa67bbe') },
    },
    costLedgerUsd: {
      budgetCapUsd: capUsd,
      totalUsd: Math.round(spendUsd * 1e6) / 1e6,
      freeCreditSpendUsd: 0,
      pricingBasis: `conservative peak $${PEAK_PRICE_PER_M.in}/$${PEAK_PRICE_PER_M.out} per 1M tokens`,
      promptTokens: totalInTok,
      completionTokens: totalOutTok,
      cachedPromptTokens: totalCachedTok,
      reasoningTokens: totalThinkTok,
      cacheHitRatePct: totalInTok ? Math.round((totalCachedTok / totalInTok) * 1000) / 10 : 0,
    },
    reliability: {
      totalCalls,
      validVerdicts: rawRecords.filter((r) => r.ok).length,
      parseErrors,
      latencyP50Ms: Byok.percentile(latencies, 0.5),
      latencyP90Ms: Byok.percentile(latencies, 0.9),
    },
    delta,
    itemDetails,
    rawRecords,
  };

  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'result.json');
  fs.writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n', 'utf8');
  console.log(`\n✓ Wrote ${outPath}`);
  console.log(`  ai_verbose_leading passRate: ${delta.baselinePassRatePct}% (SE=${delta.baselineRoundSePct}pp)`);
  console.log(`  human_concise_spec passRate: ${delta.rewrittenPassRatePct}% (SE=${delta.rewrittenRoundSePct}pp)`);
  console.log(`  ΔpassRate (concise - verbose): ${delta.deltaPp > 0 ? '+' : ''}${delta.deltaPp} pp (|Δ|=${delta.absDeltaPp} pp)`);
  console.log(`  verdict: ${delta.verdict} | flippedItems: ${delta.flippedItems.length} | roundFlips: ${delta.totalRoundFlips}/${delta.totalRoundPairs}`);
  if (delta.humanGoldCalibration) {
    const hc = delta.humanGoldCalibration;
    console.log(`  vs M2 human-approved (20 items): verbose agree=${(hc.baseline.agreement * 100).toFixed(1)}% TPR=${(hc.baseline.defectTpr * 100).toFixed(1)}% FPR=${(hc.baseline.falseFailRate * 100).toFixed(1)}%`);
    console.log(`                                   concise agree=${(hc.rewritten.agreement * 100).toFixed(1)}% TPR=${(hc.rewritten.defectTpr * 100).toFixed(1)}% FPR=${(hc.rewritten.falseFailRate * 100).toFixed(1)}%`);
  }
  console.log(`  costUsd: $${result.costLedgerUsd.totalUsd.toFixed(6)} | freeCreditSpendUsd: $0.00 | thinkTok: ${totalThinkTok}`);
}

if (require.main === module) {
  main().catch((e) => {
    console.error('✗', e && e.message ? e.message : e);
    process.exit(1);
  });
}

module.exports = {
  SELECTED_AUDIT_IDS,
  loadFrozenSamples,
  buildVerboseLeadingPrompt,
  buildHumanConciseSpecPrompt,
  parseJudgeOutput,
};
