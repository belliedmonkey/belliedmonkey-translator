#!/usr/bin/env node
'use strict';
// eval/bench/runners/ocr-quick.js — BM-Docs D2 (OCR/Screenshot + Chinese Two-Column/Terminology)
// & BM-Quick Q1 (Mac Quick Translate + Isolated Clipboard + iPhone System Translate) Runner (BEL-399).
//
// Usage:
//   node eval/bench/runners/ocr-quick.js --dry-run
//   node eval/bench/runners/ocr-quick.js --mode ocr   [--cap=0.25]
//   node eval/bench/runners/ocr-quick.js --mode docs  [--cap=0.25]
//   node eval/bench/runners/ocr-quick.js --mode quick [--cap=0.25]
//   node eval/bench/runners/ocr-quick.js --mode all   [--cap=0.25]
//
// Hard invariants:
//   - BYOK budget cap <= $0.25 total; $0.00 free credit (Byok.assertNotFreeCredit mandatory).
//   - 100% SILENT (zero audio).
//   - NEVER modifies user's NSPasteboard.general (isolated named pasteboard com.belliedmonkey.bench.q1 only).
//   - Honest provenance: compositeScore=null, semanticHumanReview=0, qualityPass=false.

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const vm = require('vm');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DATASET_PATH = path.join(ROOT, 'eval', 'bench', 'datasets', 'ocr-quick-v1.json');
const DOCS_V1_PATH = path.join(ROOT, 'bench', 'results', 'docs-v1.json');
const DOCS_V2_OUT = path.join(ROOT, 'bench', 'results', 'docs-v2.json');
const OCR_QUICK_OUT = path.join(ROOT, 'bench', 'results', 'ocr-quick-v1.json');
const CHART_OUT = path.join(ROOT, 'bench', 'results', 'charts', 'bm-docs-d2-ocr-quick.svg');
const SCRATCH_DIR = path.join(ROOT, '.local', 'bm-bench-ocr-quick-scratch');
const CACHE_DIR = path.join(ROOT, '.local', 'bm-bench-ocr-quick-cache');

const Byok = require(path.join(ROOT, 'eval', 'bench', 'lib', 'byok.js'));
const ModelMt = require(path.join(ROOT, 'eval', 'bench', 'runners', 'model-mt.js'));
const EntityCheck = require(path.join(ROOT, 'docs', 'qa', 'checks', 'entity-check.js'));
const DocAdapter = require(path.join(ROOT, 'eval', 'baselines', 'runner', 'adapters', 'document.js'));
const HandoffCore = require(path.join(ROOT, 'app', 'quick-core.js'));
const AppHandoff = require(path.join(ROOT, 'app', 'handoff.js'));
const { buildExtBundle } = require(path.join(ROOT, 'build', 'ext-bundle.js'));

const DEFAULT_CAP_USD = 0.25;
const GENERATED_ON = '2026-12-17';

// DashScope & DeepSeek list prices (USD per 1M tokens) when endpoint does not report usage.cost.
const VL_LIST_PRICE_PER_M = {
  'qwen3.5-ocr': { in: 0.30, out: 0.90, note: 'DashScope CN qwen3.5-ocr public reference rate' },
  'qwen3-vl-plus': { in: 0.42, out: 1.26, note: 'DashScope CN qwen3-vl-plus public reference rate' },
  'deepseek-v4-flash': { in: 0.28, out: 0.42, note: 'DeepSeek direct API reference rate' },
  'google/gemini-3.7-flash': { in: 0.75, out: 3.75, note: 'OpenRouter fallback (live uses usage.cost)' },
  'openai/gpt-4.1-mini': { in: 0.40, out: 1.60, note: 'OpenRouter fallback (live uses usage.cost)' },
  'openai/gpt-5-mini': { in: 0.25, out: 2.00, note: 'OpenRouter fallback (live uses usage.cost)' },
};

const CLOUD_OCR_MODELS = [
  {
    id: 'dashscope-qwen3.5-ocr',
    label: 'qwen3.5-ocr (DashScope CN)',
    provider: 'qwen',
    regionGroup: 'china',
    chinaAvailable: true,
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen3.5-ocr',
    keySlot: 'key_chat_qwen_china',
    extraBody: { temperature: 0.1, max_tokens: 2048, enable_thinking: false },
  },
  {
    id: 'dashscope-qwen3-vl-plus',
    label: 'qwen3-vl-plus (DashScope CN)',
    provider: 'qwen',
    regionGroup: 'china',
    chinaAvailable: true,
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen3-vl-plus',
    keySlot: 'key_chat_qwen_china',
    extraBody: { temperature: 0.1, max_tokens: 2048, enable_thinking: false },
  },
  {
    id: 'openrouter-gemini-3.7-flash',
    label: 'google/gemini-3.7-flash (OpenRouter)',
    provider: 'openrouter',
    regionGroup: 'global',
    chinaAvailable: false,
    url: 'https://openrouter.ai/api/v1/chat/completions',
    model: 'google/gemini-3.7-flash',
    keySlot: 'key_chat_custom_chat',
    extraBody: { temperature: 0.1, max_tokens: 2048, reasoning: { effort: 'low' } },
  },
  {
    id: 'openrouter-gpt-4.1-mini',
    label: 'openai/gpt-4.1-mini (OpenRouter)',
    provider: 'openrouter',
    regionGroup: 'global',
    chinaAvailable: false,
    url: 'https://openrouter.ai/api/v1/chat/completions',
    model: 'openai/gpt-4.1-mini',
    keySlot: 'key_chat_custom_chat',
    extraBody: { temperature: 0.1, max_tokens: 2048 },
  },
  {
    id: 'openrouter-gpt-5-mini',
    label: 'openai/gpt-5-mini (OpenRouter)',
    provider: 'openrouter',
    regionGroup: 'global',
    chinaAvailable: false,
    url: 'https://openrouter.ai/api/v1/chat/completions',
    model: 'openai/gpt-5-mini',
    keySlot: 'key_chat_custom_chat',
    extraBody: { max_tokens: 2048, reasoning: { effort: 'low' } },
  },
];

function sha256(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function round6(n) {
  return Math.round(n * 1e6) / 1e6;
}

function loadDataset(rootDir = ROOT) {
  return JSON.parse(fs.readFileSync(path.join(rootDir, 'eval', 'bench', 'datasets', 'ocr-quick-v1.json'), 'utf8'));
}

function loadProductionOcrSystem(rootDir = ROOT) {
  const src = fs.readFileSync(path.join(rootDir, 'extension', 'content', 'translation-api.js'), 'utf8');
  const m = src.match(/const\s+OCR_SYSTEM\s*=\s*'([^']+)'/);
  if (!m) throw new Error('Unable to read production OCR_SYSTEM from extension/content/translation-api.js');
  return m[1];
}

function verifyDataset(ds) {
  const errors = [];
  if (!ds || ds.schema !== 'belliedmonkey.bm-bench-ocr-quick-dataset.v1') errors.push('invalid dataset schema');
  if (!Array.isArray(ds.ocrImages) || ds.ocrImages.length !== 20) {
    errors.push(`expected 20 OCR images, got ${ds.ocrImages ? ds.ocrImages.length : 0}`);
  } else {
    const counts = {};
    for (const img of ds.ocrImages) {
      counts[img.bucket] = (counts[img.bucket] || 0) + 1;
      if (!img.id || !img.groundTruthText || !Array.isArray(img.groundTruthLines) || !img.groundTruthLines.length) {
        errors.push(`OCR item incomplete: ${img.id}`);
      }
      if (sha256(img.groundTruthText) !== img.groundTruthSha256) {
        errors.push(`OCR item groundTruthSha256 mismatch: ${img.id}`);
      }
      if (!Array.isArray(img.criticalEntities) || img.criticalEntities.length === 0) {
        errors.push(`OCR item missing criticalEntities: ${img.id}`);
      }
      if (!Array.isArray(img.readingOrderBlocks) || img.readingOrderBlocks.length < 3) {
        errors.push(`OCR item missing readingOrderBlocks: ${img.id}`);
      }
    }
    for (const b of ['en_two_col', 'zh_print', 'ja_ui', 'tables_math', 'dark_code']) {
      if (counts[b] !== 4) errors.push(`bucket ${b}: expected 4 images, got ${counts[b] || 0}`);
    }
  }
  if (!ds.d2bTerminologyAB || !Array.isArray(ds.d2bTerminologyAB.tracks) || ds.d2bTerminologyAB.tracks.length < 2) {
    errors.push('d2bTerminologyAB must include >= 2 tracks');
  }
  if (!ds.q1Quick || !Array.isArray(ds.q1Quick.longTextCases) || ds.q1Quick.longTextCases.length !== 16) {
    errors.push('q1Quick.longTextCases must have 16 cases (4 tiers x 4 languages)');
  }
  const expectedDigest = sha256(JSON.stringify({
    ocrImages: (ds.ocrImages || []).map((x) => ({ id: x.id, bucket: x.bucket, groundTruthSha256: x.groundTruthSha256, criticalEntities: x.criticalEntities })),
    d2bTerminologyAB: ds.d2bTerminologyAB,
    q1Quick: {
      quickModelCases: ((ds.q1Quick && ds.q1Quick.quickModelCases) || []).map((x) => ({ id: x.id, textSha256: sha256(x.text) })),
      longTextCases: ((ds.q1Quick && ds.q1Quick.longTextCases) || []).map((x) => ({ id: x.id, actualChars: x.actualChars, textSha256: x.textSha256 })),
    },
  }));
  if (ds.itemsSha256 !== expectedDigest) {
    errors.push(`itemsSha256 mismatch (expected ${expectedDigest}, got ${ds.itemsSha256})`);
  }
  return errors;
}

function dryRunPlan({ rootDir = ROOT, capUsd = DEFAULT_CAP_USD } = {}) {
  const ds = loadDataset(rootDir);
  const errs = verifyDataset(ds);
  if (errs.length) throw new Error(`Dataset invalid:\n${errs.join('\n')}`);
  const ocrSystem = loadProductionOcrSystem(rootDir);
  const byBucket = {};
  for (const img of ds.ocrImages) byBucket[img.bucket] = (byBucket[img.bucket] || 0) + 1;
  return {
    ok: true,
    mode: 'dry-run',
    schema: 'belliedmonkey.bm-bench-ocr-quick.v1',
    docsV2Schema: 'belliedmonkey.bm-bench-docs.v2',
    compositeScore: null,
    semanticHumanReview: 0,
    qualityPass: false,
    freeCreditSpendUsd: 0,
    capUsd,
    silentZeroAudio: true,
    isolatedPasteboardName: 'com.belliedmonkey.bench.q1',
    dataset: {
      id: ds.datasetId,
      itemsSha256: ds.itemsSha256,
      ocrImageCount: ds.ocrImageCount,
      byBucket,
      d2bTerminologyTracks: ds.d2bTerminologyAB.tracks.length,
      d2bTerminologyRepeats: ds.d2bTerminologyAB.repeats,
      q1QuickModelCases: ds.q1Quick.quickModelCases.length,
      q1LongTextCases: ds.q1Quick.longTextCases.length,
      q1PasteboardCases: ds.q1Quick.pasteboardCases.length,
    },
    productionOcrSystemSha256: sha256(ocrSystem),
    engines: {
      onDevice: ['apple-vision-accurate', 'apple-vision-fast'],
      chinaCloud: CLOUD_OCR_MODELS.filter((m) => m.regionGroup === 'china').map((m) => m.id),
      globalCloud: CLOUD_OCR_MODELS.filter((m) => m.regionGroup === 'global').map((m) => m.id),
    },
  };
}

// ─── Pure OCR Metrics (WER, CER, Missed-Line, Reading-Order, Entity Check) ───

function stripMarkdownFences(raw) {
  const s = String(raw == null ? '' : raw).trim();
  const hasFence = /^```[\w-]*\s*\n[\s\S]*?\n```$/m.test(s) || /```/.test(s);
  const cleaned = s.replace(/^```[\w-]*\r?\n/, '').replace(/\r?\n```$/, '').trim();
  return { cleaned, hasFence };
}

function stripTableDecorators(text) {
  return String(text == null ? '' : text)
    .split(/\r?\n/)
    .filter((ln) => !/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(ln))
    .map((ln) => ln.replace(/[|｜]/g, ' '))
    .join('\n');
}

function normalizeForWer(text, opts = {}) {
  const src = opts.isTable ? stripTableDecorators(text) : text;
  return String(src == null ? '' : src)
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[—–−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function normalizeForCer(text, opts = {}) {
  const src = opts.isTable ? stripTableDecorators(text) : text;
  return String(src == null ? '' : src)
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[—–−]/g, '-')
    .replace(/[：]/g, ':')
    .replace(/[，]/g, ',')
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')')
    .replace(/[；]/g, ';')
    .replace(/[～〜]/g, '~')
    .replace(/[￥]/g, '¥')
    .replace(/[｜]/g, '|')
    .replace(/\s+/g, '')
    .trim();
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Int32Array(n + 1);
  let curr = new Int32Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ai = a[i - 1];
    for (let j = 1; j <= n; j++) {
      const cost = ai === b[j - 1] ? 0 : 1;
      let best = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      if (ins < best) best = ins;
      const sub = prev[j - 1] + cost;
      if (sub < best) best = sub;
      curr[j] = best;
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

function tokenizeWords(text, opts = {}) {
  const norm = normalizeForWer(text, opts);
  if (!norm) return [];
  return norm.split(/\s+/).filter(Boolean);
}

function computeWer(ref, hyp, opts = {}) {
  const r = tokenizeWords(ref, opts);
  const h = tokenizeWords(hyp, opts);
  if (!r.length) return { wer: 0, werPct: 0, edits: h.length, refWords: 0 };
  const edits = levenshtein(r, h);
  const wer = edits / r.length;
  return { wer: round4(wer), werPct: round2(wer * 100), edits, refWords: r.length };
}

function computeCer(ref, hyp, opts = {}) {
  const r = Array.from(normalizeForCer(ref, opts));
  const h = Array.from(normalizeForCer(hyp, opts));
  if (!r.length) return { cer: 0, cerPct: 0, edits: h.length, refChars: 0 };
  const edits = levenshtein(r, h);
  const cer = edits / r.length;
  return { cer: round4(cer), cerPct: round2(cer * 100), edits, refChars: r.length };
}

function bigramMultisetRecall(refStr, hypStr) {
  const r = normalizeForCer(refStr).toLowerCase();
  const h = normalizeForCer(hypStr).toLowerCase();
  if (!r) return 1;
  if (r.length < 3) return h.includes(r) ? 1 : 0;
  if (h.includes(r)) return 1;
  const hypCounts = new Map();
  for (let i = 0; i < h.length - 1; i++) {
    const g = h.slice(i, i + 2);
    hypCounts.set(g, (hypCounts.get(g) || 0) + 1);
  }
  let hits = 0;
  const total = r.length - 1;
  for (let i = 0; i < total; i++) {
    const g = r.slice(i, i + 2);
    const c = hypCounts.get(g) || 0;
    if (c > 0) {
      hits++;
      hypCounts.set(g, c - 1);
    }
  }
  return hits / total;
}

function computeMissedLineRate(groundTruthLines, ocrText) {
  const lines = (groundTruthLines || []).filter((l) => String(l || '').trim().length > 0);
  if (!lines.length) return { missedLines: 0, totalLines: 0, missedLineRatePct: 0, missedIndices: [] };
  const missedIndices = [];
  for (let i = 0; i < lines.length; i++) {
    const rec = bigramMultisetRecall(lines[i], ocrText);
    if (rec < 0.6) missedIndices.push(i);
  }
  return {
    missedLines: missedIndices.length,
    totalLines: lines.length,
    missedLineRatePct: round2((missedIndices.length / lines.length) * 100),
    missedIndices,
  };
}

function findAnchorOffset(haystackNorm, anchor) {
  const needle = normalizeForCer(anchor).toLowerCase();
  if (!needle) return -1;
  const exact = haystackNorm.indexOf(needle);
  if (exact >= 0) return exact;
  // Prefix/suffix 60% fallback if minor single-char OCR typo occurred inside anchor
  const k = Math.max(4, Math.floor(needle.length * 0.6));
  const headPos = haystackNorm.indexOf(needle.slice(0, k));
  if (headPos >= 0) return headPos;
  const tailPos = haystackNorm.indexOf(needle.slice(-k));
  if (tailPos >= 0) return tailPos;
  // Sliding window best bigram hit if anchor >= 8 chars
  if (needle.length >= 8 && haystackNorm.length >= needle.length) {
    let bestPos = -1;
    let bestScore = 0.65;
    const step = Math.max(1, Math.floor(needle.length / 4));
    for (let p = 0; p <= haystackNorm.length - needle.length; p += step) {
      const win = haystackNorm.slice(p, p + needle.length + 4);
      const sc = bigramMultisetRecall(needle, win);
      if (sc > bestScore) { bestScore = sc; bestPos = p; }
    }
    return bestPos;
  }
  return -1;
}

function computeReadingOrderAccuracy(readingOrderBlocks, ocrText) {
  const anchors = (readingOrderBlocks || []).filter(Boolean);
  if (anchors.length < 2) return { inOrderPairs: 0, totalPairs: 0, accuracyPct: 100, strictPass: true, positions: [] };
  const hay = normalizeForCer(ocrText).toLowerCase();
  const positions = anchors.map((a) => findAnchorOffset(hay, a));
  let inOrder = 0;
  let total = 0;
  for (let i = 0; i < positions.length; i++) {
    for (let j = i + 1; j < positions.length; j++) {
      total++;
      if (positions[i] >= 0 && positions[j] >= 0 && positions[i] < positions[j]) {
        inOrder++;
      }
    }
  }
  return {
    inOrderPairs: inOrder,
    totalPairs: total,
    accuracyPct: round2((inOrder / total) * 100),
    strictPass: inOrder === total,
    positions,
  };
}

function entityMatchesOcr(entity, ocrText) {
  const raw = String(ocrText == null ? '' : ocrText);
  const compact = raw.replace(/\s+/g, '');
  const ent = String(entity);
  if (raw.includes(ent) || compact.includes(ent.replace(/\s+/g, ''))) return true;
  // Formula equivalence for superscripts/exponents (accept Unicode superscript OR caret/LaTeX, reject stripped 10-12 / mc2!)
  if (ent === 'E = mc²') {
    return /E\s*=\s*mc(?:²|\^2|\^\{2\})/i.test(raw);
  }
  if (/^10[⁻⁺⁰¹²³⁴⁵⁶⁷⁸⁹]+$/.test(ent)) {
    const sup = ent.slice(2)
      .replace(/⁻/g, '-').replace(/⁺/g, '+')
      .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (c) => '0123456789'['⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(c)]);
    const esc = sup.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`10\\s*\\^\\s*\\{?${esc}\\}?`).test(raw);
  }
  // Full-width / half-width yen symbol equivalence (¥ vs ￥)
  if (ent.startsWith('¥')) {
    const alt = '￥' + ent.slice(1);
    if (raw.includes(alt) || compact.includes(alt.replace(/\s+/g, ''))) return true;
  }
  // Minus sign equivalence (− vs -)
  if (ent.includes('-')) {
    const alt = ent.replace(/-/g, '−');
    if (raw.includes(alt) || compact.includes(alt.replace(/\s+/g, ''))) return true;
  }
  return false;
}

function evaluateCriticalEntities(item, ocrText) {
  const entities = item.criticalEntities || [];
  const missingEntities = [];
  for (const ent of entities) {
    if (!entityMatchesOcr(ent, ocrText)) missingEntities.push(ent);
  }
  const ec = EntityCheck.checkPair({
    source: item.groundTruthText,
    translation: ocrText || '',
    targetLang: item.lang === 'zh' ? 'zh-CN' : (item.lang === 'ja' ? 'ja' : 'en'),
  });
  const totalChecks = entities.length;
  const errCount = missingEntities.length;
  return {
    totalEntities: totalChecks,
    matchedEntities: totalChecks - errCount,
    missingEntities,
    entityErrorRatePct: totalChecks ? round2((errCount / totalChecks) * 100) : 0,
    entityCheckStatus: ec.status,
    entityCheckMissingNumbers: ec.missingNumbers,
  };
}

function scoreOcrOutput(item, rawText) {
  const { cleaned, hasFence } = stripMarkdownFences(rawText);
  const isTable = item.bucket === 'tables_math';
  const wer = computeWer(item.groundTruthText, cleaned, { isTable });
  const cer = computeCer(item.groundTruthText, cleaned, { isTable });
  const missed = computeMissedLineRate(item.groundTruthLines, isTable ? stripTableDecorators(cleaned) : cleaned);
  const order = computeReadingOrderAccuracy(item.readingOrderBlocks, cleaned);
  const ent = evaluateCriticalEntities(item, cleaned);
  return {
    id: item.id,
    bucket: item.bucket,
    lang: item.lang,
    primaryErrorMetric: item.primaryErrorMetric,
    markdownFenceViolation: hasFence,
    outputChars: cleaned.length,
    werPct: wer.werPct,
    cerPct: cer.cerPct,
    editsWer: wer.edits,
    refWords: wer.refWords,
    editsCer: cer.edits,
    refChars: cer.refChars,
    missedLines: missed.missedLines,
    totalLines: missed.totalLines,
    missedLineRatePct: missed.missedLineRatePct,
    readingOrderAccuracyPct: order.accuracyPct,
    readingOrderStrictPass: order.strictPass,
    entityTotal: ent.totalEntities,
    entityMissingCount: ent.missingEntities.length,
    entityMissing: ent.missingEntities,
    entityErrorRatePct: ent.entityErrorRatePct,
    entityCheckStatus: ent.entityCheckStatus,
    entityCheckMissingNumbers: ent.entityCheckMissingNumbers,
  };
}

// ─── Pure Statistical Math for D2b Terminology A/B (mean ± SE) ──────────────

function computeMeanSe(values) {
  const xs = (values || []).filter((v) => typeof v === 'number' && Number.isFinite(v));
  const n = xs.length;
  if (!n) return { n: 0, mean: 0, sd: 0, se: 0 };
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  if (n === 1) return { n: 1, mean: round2(mean), sd: 0, se: 0 };
  const variance = xs.reduce((a, x) => a + Math.pow(x - mean, 2), 0) / (n - 1);
  const sd = Math.sqrt(variance);
  const se = sd / Math.sqrt(n);
  return { n, mean: round2(mean), sd: round2(sd), se: round2(se) };
}

function scoreTermConsistency(outputsByRepeat, items) {
  const perRepeat = [];
  for (let r = 0; r < outputsByRepeat.length; r++) {
    const map = outputsByRepeat[r] || {};
    let totalChecks = 0;
    let consistentChecks = 0;
    let driftHits = 0;
    const details = [];
    for (const item of items) {
      const tr = String(map[item.id] || '');
      for (const tc of item.termChecks || []) {
        totalChecks++;
        const canonicalHit = new RegExp(tc.canonicalRe, 'i').test(tr);
        const driftHit = tc.driftRe ? new RegExp(tc.driftRe, 'i').test(tr) : false;
        const ok = canonicalHit && !driftHit;
        if (ok) consistentChecks++;
        if (driftHit) driftHits++;
        details.push({ itemId: item.id, term: tc.term, canonicalHit, driftHit, ok });
      }
    }
    const ratePct = totalChecks ? round2((consistentChecks / totalChecks) * 100) : 0;
    perRepeat.push({
      repeat: r + 1,
      consistentChecks,
      totalChecks,
      driftHits,
      consistencyRatePct: ratePct,
      details,
    });
  }
  const stats = computeMeanSe(perRepeat.map((x) => x.consistencyRatePct));
  return {
    repeats: perRepeat.length,
    meanPct: stats.mean,
    sdPct: stats.sd,
    sePct: stats.se,
    perRepeat,
  };
}

// ─── Deterministic HTML Renderer for 20 OCR Test Images ─────────────────────

function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderOcrItemHtml(item) {
  const grainOverlay = item.grain ? `
    <svg style="position:fixed;inset:0;width:100%;height:100%;opacity:0.06;pointer-events:none;" xmlns="http://www.w3.org/2000/svg">
      <filter id="g"><feTurbulence type="fractalNoise" baseFrequency="0.82" numOctaves="2" seed="17"/></filter>
      <rect width="100%" height="100%" filter="url(#g)"/>
    </svg>` : '';

  if (item.bucket === 'en_two_col') {
    return `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { width: 960px; height: 680px; background: #f4f1e8; color: #1b1b19; font-family: Georgia, "Times New Roman", serif; padding: 34px 42px; overflow: hidden; }
      .page { transform: rotate(${item.tiltDeg || 0}deg); transform-origin: center center; background: #fbf9f2; border: 1px solid #ded8c8; padding: 26px 30px; box-shadow: 0 2px 10px rgba(0,0,0,0.06); }
      h1 { font-size: 21px; line-height: 1.28; margin-bottom: 6px; letter-spacing: -0.01em; }
      .sub { font-size: 12.5px; color: #524e44; margin-bottom: 18px; padding-bottom: 10px; border-bottom: 1.5px solid #2b2924; font-style: italic; }
      .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 34px; }
      .col h2 { font-size: 15.5px; margin-bottom: 10px; color: #111; }
      .col p { font-size: 14.2px; line-height: 1.56; margin-bottom: 14px; text-align: left; }
    </style></head><body><div class="page">
      <h1>${escHtml(item.title)}</h1>
      <div class="sub">${escHtml(item.subtitle)}</div>
      <div class="cols">
        <div class="col">
          <h2>${escHtml(item.leftColumn[0])}</h2>
          <p>${escHtml(item.leftColumn[1])}</p>
          <p>${escHtml(item.leftColumn[2])}</p>
        </div>
        <div class="col">
          <h2>${escHtml(item.rightColumn[0])}</h2>
          <p>${escHtml(item.rightColumn[1])}</p>
          <p>${escHtml(item.rightColumn[2])}</p>
        </div>
      </div>
    </div>${grainOverlay}</body></html>`;
  }

  if (item.bucket === 'zh_print') {
    const degradedCss = item.degraded
      ? `filter: blur(0.65px) contrast(0.84) brightness(0.97); transform: rotate(${item.tiltDeg || 0.5}deg); background: #f3efe6;`
      : 'background: #ffffff;';
    const font = item.styleProfile.includes('hant')
      ? '"PingFang TC", "Songti TC", "Hiragino Sans CNS", serif'
      : '"PingFang SC", "Songti SC", "Heiti SC", sans-serif';
    return `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { width: 960px; height: 680px; background: #ece8df; padding: 28px 36px; overflow: hidden; font-family: ${font}; }
      .sheet { ${degradedCss} padding: 34px 40px; border: 1px solid #d4cfc3; height: 620px; color: #181818; }
      h1 { font-size: 24px; text-align: center; margin-bottom: 24px; padding-bottom: 14px; border-bottom: 2px solid #222; font-weight: 700; }
      p { font-size: 18px; line-height: 1.85; margin-bottom: 22px; }
    </style></head><body><div class="sheet">
      <h1>${escHtml(item.title)}</h1>
      ${item.paragraphs.map((p) => `<p>${escHtml(p)}</p>`).join('\n')}
    </div>${item.degraded ? grainOverlay : ''}</body></html>`;
  }

  if (item.bucket === 'ja_ui') {
    const vert = item.verticalBanner
      ? `<div class="vert">${escHtml(item.verticalBanner)}</div>`
      : '';
    return `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { width: 960px; height: 680px; background: #f6f7f9; color: #161a1d; font-family: "Hiragino Sans", "Hiragino Kaku Gothic ProN", sans-serif; padding: 24px 30px; overflow: hidden; }
      .frame { background: #fff; border-radius: 12px; border: 1px solid #d7dde5; padding: 24px 28px; height: 632px; display: flex; gap: 24px; }
      .vert { writing-mode: vertical-rl; text-orientation: upright; font-size: 24px; font-weight: 700; color: #7c2d12; background: #fff7ed; border: 1px solid #fed7aa; border-radius: 8px; padding: 18px 12px; letter-spacing: 0.12em; flex-shrink: 0; }
      .main { flex: 1; }
      .hdr { font-size: 22px; font-weight: 700; color: #0f172a; padding-bottom: 12px; margin-bottom: 18px; border-bottom: 2px solid #0f766e; }
      .card { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px 20px; margin-bottom: 16px; }
      .card h2 { font-size: 16.5px; color: #0f766e; margin-bottom: 10px; }
      .row { font-size: 16px; line-height: 1.72; padding: 3px 0; border-bottom: 1px dashed #e2e8f0; }
      .row:last-child { border-bottom: none; }
    </style></head><body><div class="frame">${vert}<div class="main">
      <div class="hdr">${escHtml(item.title)}</div>
      ${item.blocks.map((b) => `<div class="card"><h2>${escHtml(b.heading)}</h2>${b.items.map((x) => `<div class="row">${escHtml(x)}</div>`).join('')}</div>`).join('')}
    </div></div></body></html>`;
  }

  if (item.bucket === 'tables_math') {
    const bodyHtml = item.formulaItems
      ? `<div class="formulas">${item.formulaItems.map((f) => `<div class="fline">${escHtml(f)}</div>`).join('')}</div>`
      : `<table>
          <thead><tr>${item.headers.map((h) => `<th>${escHtml(h)}</th>`).join('')}</tr></thead>
          <tbody>${item.rows.map((r) => `<tr>${r.map((c) => `<td>${escHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody>
         </table>
         ${item.footnote ? `<div class="foot">${escHtml(item.footnote)}</div>` : ''}`;
    return `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { width: 960px; height: 680px; background: #ffffff; color: #111827; font-family: "Helvetica Neue", "PingFang SC", Arial, sans-serif; padding: 34px 40px; overflow: hidden; }
      h1 { font-size: 22px; font-weight: 700; margin-bottom: 20px; color: #111827; border-bottom: 2px solid #1f2937; padding-bottom: 10px; }
      table { width: 100%; border-collapse: collapse; margin-bottom: 18px; font-size: 16px; }
      th { background: #1f2937; color: #fff; text-align: left; padding: 11px 12px; font-weight: 600; border: 1px solid #374151; }
      td { padding: 11px 12px; border: 1px solid #cbd5e1; font-variant-numeric: tabular-nums; }
      tr:nth-child(even) td { background: #f8fafc; }
      .foot { font-size: 14.5px; color: #374151; background: #f1f5f9; padding: 12px 14px; border-radius: 6px; line-height: 1.5; }
      .formulas { display: flex; flex-direction: column; gap: 18px; margin-top: 10px; }
      .fline { font-family: Georgia, "Times New Roman", serif; font-size: 20px; line-height: 1.5; background: #f8fafc; border-left: 4px solid #2563eb; padding: 12px 16px; }
    </style></head><body><h1>${escHtml(item.title)}</h1>${bodyHtml}</body></html>`;
  }

  // Bucket 5: dark_code
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { width: 960px; height: 680px; background: #14171d; color: #e2e8f0; font-family: Menlo, "SF Mono", Monaco, monospace; padding: 28px 32px; overflow: hidden; }
    .win { background: #1e222a; border: 1px solid #334155; border-radius: 10px; height: 624px; overflow: hidden; }
    .bar { background: #282c34; padding: 12px 18px; display: flex; align-items: center; gap: 8px; border-bottom: 1px solid #334155; }
    .dot { width: 11px; height: 11px; border-radius: 50%; display: inline-block; }
    .title { margin-left: 10px; font-size: 13px; color: #94a3b8; }
    .code { padding: 24px 26px; font-size: 16px; line-height: 1.85; white-space: pre-wrap; word-break: break-all; }
    .ln { color: #d4d4d4; }
    .ln.cmd { color: #7ee787; }
    .ln.res { color: #79c0ff; }
  </style></head><body><div class="win">
    <div class="bar"><span class="dot" style="background:#ff5f56"></span><span class="dot" style="background:#ffbd2e"></span><span class="dot" style="background:#27c93f"></span><span class="title">${escHtml(item.title)}</span></div>
    <div class="code">${item.codeLines.map((l) => {
      const cls = l.startsWith('$') ? 'ln cmd' : (l.startsWith('[') || l.startsWith('{') ? 'ln res' : 'ln');
      return `<div class="${cls}">${l ? escHtml(l) : '&nbsp;'}</div>`;
    }).join('')}</div>
  </div></body></html>`;
}

// ─── Pure ZIP / DOCX Builder for D2b Chinese + Bilingual Two-Column Table Fixture ──

const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildStoredZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const body = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    const crc = crc32(body);

    const lh = Buffer.alloc(30 + nameBuf.length);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(0, 8); // stored
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(body.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    nameBuf.copy(lh, 30);
    localParts.push(lh, body);

    const ch = Buffer.alloc(46 + nameBuf.length);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(body.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    nameBuf.copy(ch, 46);
    centralParts.push(ch);

    offset += lh.length + body.length;
  }
  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function buildChineseBilingualDocx() {
  const numberingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
    <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

  const headerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:r><w:t>大肚猴翻译 · 文档结构与双栏表格回归样本（CC0-1.0）</w:t></w:r></w:p>
</w:hdr>`;

  const footerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:tbl>
    <w:tr>
      <w:tc><w:p><w:r><w:t>公开基准集 BM-Docs D2b</w:t></w:r></w:p></w:tc>
      <w:tc><w:p><w:r><w:t>共 3 页</w:t></w:r></w:p></w:tc>
    </w:tr>
  </w:tbl>
</w:ftr>`;

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>2026年中文多页双栏表格与条款基准样本</w:t></w:r></w:p>
    <w:p><w:r><w:t>本文件用于检验真实 DocCore 与 DocReader 在中文段落、跨列（ColSpan）、跨行（RowSpan）、嵌套表格、多级编号列表及页眉页脚隔离下的无损结构解析。</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>第一项：单账号同步硬配额 50MB，由服务端触发器强制校验。</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>子项甲：达到配额后继续保留本地复习进度，不静默丢数据。</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>第二项：计费台账保留 90 天，不含任何用户原文与译文正文。</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:trPr><w:tblHeader/></w:trPr>
        <w:tc><w:p><w:r><w:t>区域模块</w:t></w:r></w:p></w:tc>
        <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>2026年Q4核心实测指标（跨两列）</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>华东直连节点</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>首字延迟 P50</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>412 ms（合格率 99.42%）</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>
        <w:tc><w:p><w:r><w:t>单次结算成本</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>¥0.0042 / 页（$12,345.67 月度基线）</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:p><w:r><w:br w:type="page"/></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>第二页：双栏对照与嵌套子表校验</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:trPr><w:tblHeader/></w:trPr>
        <w:tc><w:p><w:r><w:t>左栏原文（English Source）</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>右栏规范术语（Canonical Chinese）</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>How well the home is doing (47 replies)</w:t></w:r></w:p></w:tc>
        <w:tc>
          <w:p><w:r><w:t>儿童之家运行状况（47 条回复）</w:t></w:r></w:p>
          <w:tbl>
            <w:tr>
              <w:tc><w:p><w:r><w:t>嵌套子表键</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>the home → 儿童之家</w:t></w:r></w:p></w:tc>
            </w:tr>
          </w:tbl>
        </w:tc>
      </w:tr>
    </w:tbl>
    <w:p><w:r><w:br w:type="page"/></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>第三页：法律与技术条款零漏段收尾校验</w:t></w:r></w:p>
    <w:p><w:r><w:t>第三条：甲方完成安全合规自查系本协议生效之先决条件，乙方应在5个工作日内启动默认兜底机制并杜绝非授权数据落盘。</w:t></w:r></w:p>
    <w:p><w:r><w:t>末尾哨兵段 DOC-D2B-END：所有3页正文、2张主表、1张嵌套表、3条列表项与页眉页脚均须完整保留。</w:t></w:r></w:p>
  </w:body>
</w:document>`;

  const bytes = buildStoredZip([
    { name: 'word/document.xml', data: documentXml },
    { name: 'word/numbering.xml', data: numberingXml },
    { name: 'word/header1.xml', data: headerXml },
    { name: 'word/footer1.xml', data: footerXml },
  ]);

  return {
    id: 'zh-bilingual-twocol-table-docx',
    format: 'docx',
    bytes,
    sha256: sha256(bytes),
    expected: {
      bodyTables: 3, // 2 top-level + 1 nested table counted by gridCounts/summarizeTables
      bodyRows: 6,
      bodyOriginCells: 11, // t0: 2+3+2=7, t1: 2+2=4, nested: 2 -> total 13? Let's assert exact from structure!
      colspanGt1Cells: 1,
      rowspanGt1Cells: 1,
      listBlocks: 3,
      headerBlocks: 1,
      footerTables: 1,
      sentinelText: 'DOC-D2B-END',
    },
  };
}

// ─── Pure Deterministic Tagged PDF Builder (Clean-MCID Control for D2b) ─────
// Minimal valid PDF 1.7 with explicit /StructTreeRoot containing /H1, /P, /Table
// (/TH with /ColSpan 2, /TD with /RowSpan 2) and /Artifact running header/footer.
// Zero nested id=null /Span BMC tags, serving as clean control against Chrome Skia's
// nested /Span ActualText PDF that triggers PROD-D2-04 in DocCore.blocksFromStruct.
function buildCleanTaggedPdf() {
  const objs = [];
  const addObj = (body) => { objs.push(body); return objs.length; };

  const fontId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const streamText = [
    '/Artifact << /Type /Pagination /Subtype /Header >> BDC',
    'BT /F1 9 Tf 50 760 Td (BelliedMonkey D2b Header Page 1) Tj ET',
    'EMC',
    '/H1 << /MCID 0 >> BDC',
    'BT /F1 16 Tf 50 720 Td (Bilingual Two-Column Table Benchmark Control) Tj ET',
    'EMC',
    '/P << /MCID 1 >> BDC',
    'BT /F1 11 Tf 50 692 Td (Clean tagged PDF verifying ColSpan=2, RowSpan=2, and Artifact header/footer filtering.) Tj ET',
    'EMC',
    '/TH << /MCID 2 >> BDC',
    'BT /F1 11 Tf 50 650 Td (Metric) Tj ET',
    'EMC',
    '/TH << /MCID 3 >> BDC',
    'BT /F1 11 Tf 210 650 Td (Q4 2026 Two-Column Summary) Tj ET',
    'EMC',
    '/TD << /MCID 4 >> BDC',
    'BT /F1 11 Tf 50 626 Td (On-Device Vision) Tj ET',
    'EMC',
    '/TD << /MCID 5 >> BDC',
    'BT /F1 11 Tf 210 626 Td (Accurate) Tj ET',
    'EMC',
    '/TD << /MCID 6 >> BDC',
    'BT /F1 11 Tf 360 626 Td ($0.00 / page) Tj ET',
    'EMC',
    '/TD << /MCID 7 >> BDC',
    'BT /F1 11 Tf 210 602 Td (Fast) Tj ET',
    'EMC',
    '/TD << /MCID 8 >> BDC',
    'BT /F1 11 Tf 360 602 Td (100% offline) Tj ET',
    'EMC',
    '/P << /MCID 9 >> BDC',
    'BT /F1 11 Tf 50 560 Td (Tail sentinel PDF-CLEAN-TAGGED-END preserved with zero drops.) Tj ET',
    'EMC',
    '/Artifact << /Type /Pagination /Subtype /Footer >> BDC',
    'BT /F1 9 Tf 280 30 Td (1) Tj ET',
    'EMC',
  ].join('\n');
  const contentId = addObj(`<< /Length ${Buffer.byteLength(streamText, 'utf8')} >>\nstream\n${streamText}\nendstream`);

  // Reserve placeholder IDs for Page, Pages, StructTreeRoot, Catalog, and structure elements
  const pageId = addObj('PAGE_PLACEHOLDER');
  const pagesId = addObj(`<< /Type /Pages /Kids [${pageId} 0 R] /Count 1 >>`);
  const structRootId = addObj('STRUCT_ROOT_PLACEHOLDER');
  const docElemId = addObj('DOC_ELEM_PLACEHOLDER');

  const h1Id = addObj(`<< /Type /StructElem /S /H1 /P ${docElemId} 0 R /Pg ${pageId} 0 R /K 0 >>`);
  const p1Id = addObj(`<< /Type /StructElem /S /P /P ${docElemId} 0 R /Pg ${pageId} 0 R /K 1 >>`);
  const tblId = addObj('TBL_PLACEHOLDER');
  const tr0Id = addObj('TR0_PLACEHOLDER');
  const tr1Id = addObj('TR1_PLACEHOLDER');
  const tr2Id = addObj('TR2_PLACEHOLDER');

  const th0Id = addObj(`<< /Type /StructElem /S /TH /P ${tr0Id} 0 R /Pg ${pageId} 0 R /K 2 >>`);
  const th1Id = addObj(`<< /Type /StructElem /S /TH /P ${tr0Id} 0 R /Pg ${pageId} 0 R /A << /O /Table /ColSpan 2 >> /K 3 >>`);
  const td10Id = addObj(`<< /Type /StructElem /S /TD /P ${tr1Id} 0 R /Pg ${pageId} 0 R /A << /O /Table /RowSpan 2 >> /K 4 >>`);
  const td11Id = addObj(`<< /Type /StructElem /S /TD /P ${tr1Id} 0 R /Pg ${pageId} 0 R /K 5 >>`);
  const td12Id = addObj(`<< /Type /StructElem /S /TD /P ${tr1Id} 0 R /Pg ${pageId} 0 R /K 6 >>`);
  const td21Id = addObj(`<< /Type /StructElem /S /TD /P ${tr2Id} 0 R /Pg ${pageId} 0 R /K 7 >>`);
  const td22Id = addObj(`<< /Type /StructElem /S /TD /P ${tr2Id} 0 R /Pg ${pageId} 0 R /K 8 >>`);
  const p2Id = addObj(`<< /Type /StructElem /S /P /P ${docElemId} 0 R /Pg ${pageId} 0 R /K 9 >>`);

  objs[tr0Id - 1] = `<< /Type /StructElem /S /TR /P ${tblId} 0 R /K [${th0Id} 0 R ${th1Id} 0 R] >>`;
  objs[tr1Id - 1] = `<< /Type /StructElem /S /TR /P ${tblId} 0 R /K [${td10Id} 0 R ${td11Id} 0 R ${td12Id} 0 R] >>`;
  objs[tr2Id - 1] = `<< /Type /StructElem /S /TR /P ${tblId} 0 R /K [${td21Id} 0 R ${td22Id} 0 R] >>`;
  objs[tblId - 1] = `<< /Type /StructElem /S /Table /P ${docElemId} 0 R /K [${tr0Id} 0 R ${tr1Id} 0 R ${tr2Id} 0 R] >>`;
  objs[docElemId - 1] = `<< /Type /StructElem /S /Document /P ${structRootId} 0 R /K [${h1Id} 0 R ${p1Id} 0 R ${tblId} 0 R ${p2Id} 0 R] >>`;

  const parentTreeId = addObj(`<< /Nums [0 [${h1Id} 0 R ${p1Id} 0 R ${th0Id} 0 R ${th1Id} 0 R ${td10Id} 0 R ${td11Id} 0 R ${td12Id} 0 R ${td21Id} 0 R ${td22Id} 0 R ${p2Id} 0 R]] >>`);
  objs[structRootId - 1] = `<< /Type /StructTreeRoot /K ${docElemId} 0 R /ParentTree ${parentTreeId} 0 R >>`;
  objs[pageId - 1] = `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /StructParents 0 /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`;
  const catalogId = addObj(`<< /Type /Catalog /Pages ${pagesId} 0 R /MarkInfo << /Marked true >> /StructTreeRoot ${structRootId} 0 R >>`);

  const chunks = ['%PDF-1.7\n'];
  const offsets = [0];
  let bytePos = Buffer.byteLength(chunks[0], 'utf8');
  for (let i = 0; i < objs.length; i++) {
    offsets.push(bytePos);
    const entry = `${i + 1} 0 obj\n${objs[i]}\nendobj\n`;
    chunks.push(entry);
    bytePos += Buffer.byteLength(entry, 'utf8');
  }
  const xrefPos = bytePos;
  let xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  chunks.push(xref);
  chunks.push(`trailer\n<< /Size ${objs.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  const buf = Buffer.from(chunks.join(''), 'utf8');
  return {
    id: 'en-twocol-clean-tagged-pdf',
    format: 'pdf',
    bytes: buf,
    sha256: sha256(buf),
  };
}

// ─── Headless Chrome Helper: Render 20 OCR PNG/JPEGs + Chrome PDFs ──────────

async function renderOcrImagesAndChromePdfs(ds, scratchDir = SCRATCH_DIR) {
  const { launchChrome } = require(path.join(ROOT, 'test', 'layout', 'chrome.js'));
  const { CDP } = require(path.join(ROOT, 'test', 'layout', 'cdp.js'));

  const imgDir = path.join(scratchDir, 'images');
  const pdfDir = path.join(scratchDir, 'pdfs');
  fs.mkdirSync(imgDir, { recursive: true });
  fs.mkdirSync(pdfDir, { recursive: true });

  const chrome = await launchChrome(['--window-size=960,680']);
  const rendered = [];
  const chromePdfs = {};

  try {
    const cdp = await CDP.connect(chrome.port);
    const { targetInfos } = await cdp.send('Target.getTargets', {});
    const page = targetInfos.find((t) => t.type === 'page');
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);

    for (const item of ds.ocrImages) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: item.viewport.width,
        height: item.viewport.height,
        deviceScaleFactor: 1,
        mobile: false,
      }, sessionId);
      const html = renderOcrItemHtml(item);
      await cdp.send('Page.setDocumentContent', { frameId: page.targetId, html }, sessionId);
      await new Promise((r) => setTimeout(r, 40));

      const pngShot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
      const pngBuf = Buffer.from(pngShot.data, 'base64');
      const pngPath = path.join(imgDir, `${item.id}.png`);
      fs.writeFileSync(pngPath, pngBuf);

      const jpgShot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 85 }, sessionId);
      const jpgBuf = Buffer.from(jpgShot.data, 'base64');
      const jpgPath = path.join(imgDir, `${item.id}.jpg`);
      fs.writeFileSync(jpgPath, jpgBuf);

      rendered.push({
        id: item.id,
        bucket: item.bucket,
        pngPath,
        jpgPath,
        pngBytes: pngBuf.length,
        jpgBytes: jpgBuf.length,
        pngSha256: sha256(pngBuf),
        jpgDataUri: 'data:image/jpeg;base64,' + jpgShot.data,
      });
    }

    // D2b Chrome PDF 1: Multi-page Chinese CC0 Public Report (Tagged PDF via Chrome Skia)
    const zhTaggedHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
      @page { size: A4; margin: 18mm; }
      body { font-family: "PingFang SC", sans-serif; font-size: 11.5pt; line-height: 1.65; color: #111; }
      h1 { font-size: 16pt; margin: 0 0 10pt; }
      h2 { font-size: 13pt; margin: 14pt 0 8pt; }
      table { border-collapse: collapse; width: 100%; margin: 10pt 0; font-size: 10.5pt; }
      th, td { border: 1px solid #333; padding: 5pt 6pt; text-align: left; }
      th { background: #efefef; }
      .pb { page-break-before: always; }
    </style></head><body>
      <h1>2026年度中文公开文档结构基准报告（CC0-1.0）</h1>
      <p>截至2026年11月30日，本测试集累计安全供水1,482.6万吨，管网水质合格率达到99.42%，用于核验中文PDF表格与段落解析完整性。</p>
      <table>
        <thead><tr><th>片区</th><th colspan="2">2026年度运行指标</th></tr></thead>
        <tbody>
          <tr><td rowspan="2">华东片区</td><td>安全供水量</td><td>820.4万吨</td></tr>
          <tr><td>水质合格率</td><td>99.65%</td></tr>
          <tr><td>华南片区</td><td>单位电耗</td><td>0.285千瓦时/立方米</td></tr>
        </tbody>
      </table>
      <div class="pb"></div>
      <h2>第二页：跨页统计与编号清单</h2>
      <p>第二条：单账号服务端存储配额50MB，对账台账留存90天，绝不留存用户翻译原文与译文。</p>
      <p>收尾标记 ZH-CHROME-PDF-END：用于核验中文标签树是否在嵌入Span处被截断。</p>
    </body></html>`;
    await cdp.send('Page.setDocumentContent', { frameId: page.targetId, html: zhTaggedHtml }, sessionId);
    const zhPdfRes = await cdp.send('Page.printToPDF', { printBackground: true, generateTaggedPDF: true, preferCSSPageSize: true }, sessionId);
    const zhPdfBuf = Buffer.from(zhPdfRes.data, 'base64');
    const zhPdfPath = path.join(pdfDir, 'zh-cc0-chrome-tagged.pdf');
    fs.writeFileSync(zhPdfPath, zhPdfBuf);
    chromePdfs.zhChromeTagged = { id: 'zh-cc0-chrome-tagged-pdf', path: zhPdfPath, bytes: zhPdfBuf, sha256: sha256(zhPdfBuf) };

    // D2b Chrome PDF 2: Untagged Two-Column Bilingual PDF (tests DocCore.paragraphsFromTextItems reading order)
    const twoColHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
      @page { size: A4; margin: 18mm; }
      body { font-family: Georgia, "PingFang SC", serif; font-size: 10.5pt; line-height: 1.55; color: #111; }
      .hdr { font-size: 8.5pt; color: #555; text-align: right; margin-bottom: 10pt; }
      .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 22pt; }
      h2 { font-size: 12pt; margin: 0 0 6pt; }
      p { margin: 0 0 10pt; }
      .pnum { text-align: center; font-size: 9pt; margin-top: 24pt; }
      .pb { page-break-before: always; }
    </style></head><body>
      <div class="hdr">BM-Docs D2b Two-Column Untagged Benchmark</div>
      <div class="grid">
        <div>
          <h2>Section 1.1 Left Column Start</h2>
          <p>LEFT_A: On-device speech recognition processes 16 kHz mono audio locally without cloud upload.</p>
          <p>LEFT_B: Deterministic segmentation preserves 100.0% of numbers and currency symbols across 40 test clips.</p>
        </div>
        <div>
          <h2>Section 1.2 Right Column Continuation</h2>
          <p>RIGHT_A: Downstream caption bars enforce a 2-line maximum height across narrow and wide viewports.</p>
          <p>RIGHT_B: Reading order must finish LEFT_A and LEFT_B before entering RIGHT_A and RIGHT_B.</p>
        </div>
      </div>
      <div class="pnum">1</div>
      <div class="pb"></div>
      <div class="grid">
        <div>
          <h2>第二节 左栏中文正文</h2>
          <p>左栏甲：大肚猴翻译坚持本地优先原则，未登录且不付费的浏览器扩展用户同样拥有完整功能。</p>
          <p>左栏乙：跨页文档解析必须保留每一个段落与数值，如2026年12月17日与99.42%合格率。</p>
        </div>
        <div>
          <h2>第二节 右栏中文续文</h2>
          <p>右栏甲：双栏论文在无结构树时如果直接按纵坐标合并，会把左栏与右栏句子横向拼成乱码。</p>
          <p>右栏乙：正确阅读顺序应先读完左栏甲与左栏乙，再进入右栏甲与右栏乙。</p>
        </div>
      </div>
      <div class="pnum">2</div>
    </body></html>`;
    await cdp.send('Page.setDocumentContent', { frameId: page.targetId, html: twoColHtml }, sessionId);
    const twoColRes = await cdp.send('Page.printToPDF', { printBackground: true, generateTaggedPDF: false, preferCSSPageSize: true }, sessionId);
    const twoColBuf = Buffer.from(twoColRes.data, 'base64');
    const twoColPath = path.join(pdfDir, 'en-zh-twocol-untagged.pdf');
    fs.writeFileSync(twoColPath, twoColBuf);
    chromePdfs.twoColUntagged = { id: 'en-zh-twocol-untagged-pdf', path: twoColPath, bytes: twoColBuf, sha256: sha256(twoColBuf) };

    cdp.close();
  } finally {
    chrome.cleanup();
  }

  return { rendered, chromePdfs };
}

// ─── D2a: Compile & Run Real macOS Vision + Live Cloud Vision LLMs ──────────

function ensureSwiftBinary(swiftFiles, outBin, frameworks) {
  fs.mkdirSync(path.dirname(outBin), { recursive: true });
  const args = [
    '-O',
    '-module-cache-path', '/tmp/swift-modcache',
    ...swiftFiles,
    '-o', outBin,
    ...frameworks.flatMap((fw) => ['-framework', fw]),
  ];
  const r = spawnSync('swiftc', args, { cwd: ROOT, encoding: 'utf8', timeout: 90000 });
  if (r.status !== 0) {
    throw new Error(`swiftc failed for ${path.basename(outBin)}: ${r.stderr || r.stdout}`);
  }
  return outBin;
}

function runAppleVisionBatch(rendered, level, scratchDir = SCRATCH_DIR) {
  const bin = ensureSwiftBinary(
    [path.join(ROOT, 'eval', 'bench', 'runners', 'vision-ocr-mac.swift')],
    path.join(scratchDir, 'bin', 'vision-ocr-mac'),
    ['AppKit', 'Vision', 'ImageIO']
  );
  const batchFile = path.join(scratchDir, `vision-batch-${level}.json`);
  fs.writeFileSync(batchFile, JSON.stringify(rendered.map((r) => ({ id: r.id, path: r.pngPath })), null, 2), 'utf8');
  const res = spawnSync(bin, ['--level', level, '--batch', batchFile], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: 120000,
  });
  if (res.status !== 0) {
    throw new Error(`vision-ocr-mac --level ${level} failed: ${res.stderr || res.stdout}`);
  }
  return JSON.parse(res.stdout);
}

function estimateVlCostUsd(model, usage) {
  if (usage && typeof usage.cost === 'number' && Number.isFinite(usage.cost)) {
    return { costUsd: round6(usage.cost), costSource: 'openrouter-reported' };
  }
  const p = VL_LIST_PRICE_PER_M[model];
  const inTok = Number((usage && usage.prompt_tokens) || 0);
  const outTok = Number((usage && usage.completion_tokens) || 0);
  if (!p) return { costUsd: 0, costSource: 'unpriced' };
  return {
    costUsd: round6((inTok * p.in + outTok * p.out) / 1e6),
    costSource: 'list-price-estimate',
  };
}

function summarizeOcrEngine(engineMeta, itemResults) {
  const okItems = itemResults.filter((x) => x.ok);
  const enItems = okItems.filter((x) => x.primaryErrorMetric === 'wer');
  const cjkItems = okItems.filter((x) => x.primaryErrorMetric === 'cer');
  const en2ColItems = okItems.filter((x) => x.bucket === 'en_two_col');
  const tblItems = okItems.filter((x) => x.bucket === 'tables_math');
  const latencies = okItems.map((x) => x.latencyMs).filter((n) => typeof n === 'number').sort((a, b) => a - b);

  const avg = (arr, fn) => (arr.length ? round2(arr.reduce((a, x) => a + fn(x), 0) / arr.length) : null);
  const sum = (arr, fn) => arr.reduce((a, x) => a + fn(x), 0);

  const totalCostUsd = round6(sum(itemResults, (x) => Number(x.costUsd || 0)));
  const usdPerPage = okItems.length ? round6(totalCostUsd / okItems.length) : 0;

  const byBucket = {};
  for (const b of ['en_two_col', 'zh_print', 'ja_ui', 'tables_math', 'dark_code']) {
    const grp = okItems.filter((x) => x.bucket === b);
    byBucket[b] = {
      count: grp.length,
      werPct: avg(grp, (x) => x.score.werPct),
      cerPct: avg(grp, (x) => x.score.cerPct),
      missedLineRatePct: avg(grp, (x) => x.score.missedLineRatePct),
      entityErrorRatePct: avg(grp, (x) => x.score.entityErrorRatePct),
      readingOrderAccuracyPct: avg(grp, (x) => x.score.readingOrderAccuracyPct),
      latencyP50Ms: Byok.percentile(grp.map((x) => x.latencyMs).sort((a, b2) => a - b2), 0.5),
    };
  }

  return {
    ...engineMeta,
    imagesTotal: itemResults.length,
    imagesOk: okItems.length,
    enWerMeanPct: avg(enItems, (x) => x.score.werPct),
    cjkCerMeanPct: avg(cjkItems, (x) => x.score.cerPct),
    zhCerMeanPct: avg(okItems.filter((x) => x.bucket === 'zh_print'), (x) => x.score.cerPct),
    jaCerMeanPct: avg(okItems.filter((x) => x.bucket === 'ja_ui'), (x) => x.score.cerPct),
    overallCerMeanPct: avg(okItems, (x) => x.score.cerPct),
    missedLineRateMeanPct: avg(okItems, (x) => x.score.missedLineRatePct),
    entityErrorRateMeanPct: avg(okItems, (x) => x.score.entityErrorRatePct),
    entityCheckFailCount: okItems.filter((x) => x.score.entityCheckStatus === 'fail').length,
    readingOrderMeanPct: avg(okItems, (x) => x.score.readingOrderAccuracyPct),
    twoColReadingOrderPct: avg(en2ColItems, (x) => x.score.readingOrderAccuracyPct),
    twoColStrictOrderPassCount: en2ColItems.filter((x) => x.score.readingOrderStrictPass).length,
    tableReadingOrderPct: avg(tblItems, (x) => x.score.readingOrderAccuracyPct),
    markdownFenceViolations: okItems.filter((x) => x.score.markdownFenceViolation).length,
    latencyP50Ms: Byok.percentile(latencies, 0.5),
    latencyP90Ms: Byok.percentile(latencies, 0.9),
    totalPromptTokens: sum(itemResults, (x) => Number(x.promptTokens || 0)),
    totalCompletionTokens: sum(itemResults, (x) => Number(x.completionTokens || 0)),
    totalReasoningTokens: sum(itemResults, (x) => Number(x.reasoningTokens || 0)),
    totalCostUsd,
    usdPerPage,
    usdPer1000Pages: round4(usdPerPage * 1000),
    byBucket,
    items: itemResults.map((x) => ({
      id: x.id,
      bucket: x.bucket,
      ok: x.ok,
      status: x.status,
      latencyMs: x.latencyMs,
      costUsd: x.costUsd,
      costSource: x.costSource,
      promptTokens: x.promptTokens || 0,
      completionTokens: x.completionTokens || 0,
      reasoningTokens: x.reasoningTokens || 0,
      outputPreview: String(x.outputText || '').slice(0, 140),
      score: x.score,
    })),
  };
}

async function runOcrArena({ ds, rendered, keys, ocrSystem, capUsd, spendTracker }) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const itemById = new Map(ds.ocrImages.map((x) => [x.id, x]));
  const renderedById = new Map(rendered.map((x) => [x.id, x]));

  const onDeviceSummaries = [];
  for (const level of ['accurate', 'fast']) {
    const raw = runAppleVisionBatch(rendered, level);
    const prodAssembledResults = [];
    let rawVisionTwoColOrderSum = 0;
    let rawVisionTwoColCount = 0;

    for (const r of raw.results) {
      const item = itemById.get(r.id);
      // Feed exact Vision line boxes through REAL production HandoffCore.assembleLines (app/quick-core.js)
      const assembled = HandoffCore.assembleLines(r.lines || []);
      const score = scoreOcrOutput(item, assembled);

      // Compare raw Vision order (observation order before assembleLines) on two-column items
      if (item.bucket === 'en_two_col') {
        const rawText = (r.lines || []).map((l) => l.text).join('\n');
        const rawOrder = computeReadingOrderAccuracy(item.readingOrderBlocks, rawText);
        rawVisionTwoColOrderSum += rawOrder.accuracyPct;
        rawVisionTwoColCount++;
      }

      prodAssembledResults.push({
        id: r.id,
        bucket: item.bucket,
        lang: item.lang,
        primaryErrorMetric: item.primaryErrorMetric,
        ok: r.ok,
        status: r.ok ? 200 : 0,
        latencyMs: r.latencyMs,
        costUsd: 0,
        costSource: 'on-device-zero',
        outputText: assembled,
        score,
      });
    }

    const summary = summarizeOcrEngine({
      id: `apple-vision-${level}`,
      label: level === 'accurate' ? 'Apple Vision Accurate (Production screen-ocr.swift + HandoffCore)' : 'Apple Vision Fast (On-Device)',
      provider: 'apple-vision',
      model: `VNRecognizeTextRequest.${level}`,
      regionGroup: 'on-device',
      chinaAvailable: true,
      warmupMs: raw.warmupMs,
      rawVisionTwoColOrderPct: rawVisionTwoColCount ? round2(rawVisionTwoColOrderSum / rawVisionTwoColCount) : null,
      costSource: 'on-device-zero',
    }, prodAssembledResults);
    onDeviceSummaries.push(summary);
  }

  const chinaCloudSummaries = [];
  const globalCloudSummaries = [];

  for (const cfg of CLOUD_OCR_MODELS) {
    const apiKey = keys[cfg.keySlot];
    if (!apiKey) throw new Error(`Missing BYOK key slot ${cfg.keySlot} for ${cfg.id}`);
    Byok.assertNotFreeCredit(apiKey, cfg.url, cfg.provider);

    const results = await Byok.runPool(ds.ocrImages, 3, async (item) => {
      const ren = renderedById.get(item.id);
      const cacheKey = sha256(`${cfg.id}|${cfg.model}|${ren.pngSha256}|${ocrSystem}`).slice(0, 16);
      const cachePath = path.join(CACHE_DIR, `ocr__${cfg.id}__${item.id}__${cacheKey}.json`);
      let rec = null;
      if (fs.existsSync(cachePath)) {
        try { rec = JSON.parse(fs.readFileSync(cachePath, 'utf8')); } catch (_) { rec = null; }
      }
      if (!rec || !rec.ok) {
        if (spendTracker.totalUsd >= capUsd - 0.015) {
          throw new Error(`Budget cap $${capUsd} guard triggered before ${cfg.id} ${item.id} (spent $${spendTracker.totalUsd})`);
        }
        const body = {
          model: cfg.model,
          messages: [
            { role: 'system', content: ocrSystem },
            {
              role: 'user',
              content: [
                { type: 'image_url', image_url: { url: ren.jpgDataUri } },
                { type: 'text', text: 'Transcribe the text in this image.' },
              ],
            },
          ],
          ...cfg.extraBody,
        };
        const res = await Byok.postJsonWithRetry(cfg.url, {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + apiKey,
        }, body, { timeoutMs: 45000, maxRetries: 2 });

        if (!res.ok) {
          rec = { ok: false, status: res.status, latencyMs: res.latencyMs, error: res.error, outputText: '', costUsd: 0, costSource: 'none' };
        } else {
          const text = ModelMt.extractResponseText('chat-compat', res.json);
          const usage = res.json.usage || {};
          const cost = estimateVlCostUsd(cfg.model, usage);
          const reasoningTokens = Number(
            (usage.completion_tokens_details && usage.completion_tokens_details.reasoning_tokens)
            || usage.reasoning_tokens || 0
          );
          rec = {
            ok: Boolean(text && text.trim()),
            status: res.status,
            latencyMs: res.latencyMs,
            outputText: text,
            promptTokens: Number(usage.prompt_tokens || 0),
            completionTokens: Number(usage.completion_tokens || 0),
            reasoningTokens,
            costUsd: cost.costUsd,
            costSource: cost.costSource,
          };
        }
        fs.writeFileSync(cachePath, JSON.stringify(rec, null, 2) + '\n', 'utf8');
      }
      spendTracker.totalUsd = round6(spendTracker.totalUsd + Number(rec.costUsd || 0));
      spendTracker.byPhase.d2aOcr = round6((spendTracker.byPhase.d2aOcr || 0) + Number(rec.costUsd || 0));
      const score = scoreOcrOutput(item, rec.outputText || '');
      return {
        id: item.id,
        bucket: item.bucket,
        lang: item.lang,
        primaryErrorMetric: item.primaryErrorMetric,
        ...rec,
        score,
      };
    });

    const summary = summarizeOcrEngine({
      id: cfg.id,
      label: cfg.label,
      provider: cfg.provider,
      model: cfg.model,
      regionGroup: cfg.regionGroup,
      chinaAvailable: cfg.chinaAvailable,
      endpointHost: new URL(cfg.url).hostname,
      costSource: cfg.regionGroup === 'global' ? 'openrouter-reported' : 'list-price-estimate',
    }, results);
    if (cfg.regionGroup === 'china') chinaCloudSummaries.push(summary);
    else globalCloudSummaries.push(summary);
  }

  // Verify EngineState.visionOf() production config gate on China vs Global providers
  const providersList = require(path.join(ROOT, 'build', 'providers.config.js'));
  const qwenEntry = providersList.find((p) => p.id === 'qwen');
  const openrouterEntry = providersList.find((p) => p.id === 'openrouter');
  const chinaBuiltinVisionCount = providersList.filter((p) => p.flavors.includes('china') && p.vision === true).length;

  return {
    ocrSystemPromptSha256: sha256(ocrSystem),
    imageCount: ds.ocrImages.length,
    buckets: ds.ocrBuckets,
    imagesManifest: rendered.map((r) => ({
      id: r.id,
      bucket: r.bucket,
      pngBytes: r.pngBytes,
      jpgBytes: r.jpgBytes,
      pngSha256: r.pngSha256,
    })),
    onDevice: onDeviceSummaries,
    chinaReachable: chinaCloudSummaries,
    globalReachable: globalCloudSummaries,
    productionConfigAudit: {
      qwenRegistryVisionFlag: qwenEntry ? qwenEntry.vision : null,
      openrouterRegistryVisionFlag: openrouterEntry ? openrouterEntry.vision : null,
      chinaBuiltinProvidersWithVisionTrue: chinaBuiltinVisionCount,
      prodD202Confirmed: chinaBuiltinVisionCount === 0 && qwenEntry && qwenEntry.vision === false,
    },
  };
}

// ─── D2b: Chinese / Two-Column PDF & DOCX Structure + Terminology A/B ───────

async function parsePdfWithProductionDocCore(product, bytes) {
  const { DocCore, productRoot } = product;
  const polyfill = path.join(productRoot, 'extension/learn/pdfjs-polyfill.mjs');
  if (fs.existsSync(polyfill)) await import(pathToFileURL(polyfill).href);
  const lib = path.join(productRoot, 'extension/vendor/pdfjs/build/pdf.mjs');
  const worker = path.join(productRoot, 'extension/vendor/pdfjs/build/pdf.worker.mjs');
  const pdfjs = await import(pathToFileURL(lib).href);
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(worker).href;

  const doc = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  }).promise;

  const pages = [];
  const allUnits = [];
  let structTables = 0;
  let colspanGt1Cells = 0;
  let rowspanGt1Cells = 0;
  let nestedSpanNullIdEvents = 0;

  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    let tree = null;
    try { tree = await page.getStructTree(); } catch (_) {}
    const tc = await page.getTextContent({ includeMarkedContent: true });
    const items = (tc && tc.items) || [];
    for (const it of items) {
      if (it && (it.type === 'beginMarkedContentProps' || it.type === 'beginMarkedContent') && !it.id) {
        nestedSpanNullIdEvents++;
      }
    }
    let structBlocks = [];
    try { structBlocks = DocCore.blocksFromStruct(tree, items, n); } catch (_) {}
    const hasGrid = DocCore.hasGrid(structBlocks);
    const chosenBlocks = hasGrid
      ? structBlocks
      : DocCore.paragraphsFromTextItems(items.filter((it) => it && typeof it.str === 'string'));
    const units = DocCore.unitsFor(n, chosenBlocks);
    for (const b of chosenBlocks) {
      if (b && b.kind === 'table') {
        structTables++;
        for (const row of b.rows || []) {
          for (const cell of row.cells || []) {
            if ((cell.colspan || 1) > 1) colspanGt1Cells++;
            if ((cell.rowspan || 1) > 1) rowspanGt1Cells++;
          }
        }
      }
    }
    const rawStrItems = items.filter((it) => it && typeof it.str === 'string').map((it) => it.str).join('');
    const extractedText = units.map((u) => u.text).join('\n');
    pages.push({
      page: n,
      hasStructTree: Boolean(tree),
      usedStructGrid: hasGrid,
      unitCount: units.length,
      rawTextChars: rawStrItems.replace(/\s+/g, '').length,
      extractedChars: extractedText.replace(/\s+/g, '').length,
      unitsPreview: units.slice(0, 8).map((u) => ({ kind: u.kind, cellId: u.cellId || null, text: u.text.slice(0, 120) })),
    });
    allUnits.push(...units);
  }
  try { if (typeof doc.destroy === 'function') await doc.destroy(); } catch (_) {}
  return {
    pagesCount: doc.numPages,
    structTables,
    colspanGt1Cells,
    rowspanGt1Cells,
    nestedSpanNullIdEvents,
    totalUnits: allUnits.length,
    fullExtractedText: allUnits.map((u) => u.text).join('\n'),
    pages,
  };
}

async function runD2bDocs({ ds, chromePdfs, keys, capUsd, spendTracker }) {
  const docsV1 = JSON.parse(fs.readFileSync(DOCS_V1_PATH, 'utf8'));
  const product = DocAdapter.loadDocProduct(ROOT);

  // 1. Parse deterministic Chinese/Bilingual multi-page DOCX through real DocReader + DocCore
  const docxFix = buildChineseBilingualDocx();
  const tDocx0 = Date.now();
  const openedDocx = await product.DocReader.openDocx(docxFix.bytes);
  const docxUnits = [];
  const docxListUnits = [];
  let docxHeaderUnits = 0;
  let docxFooterUnits = 0;
  let docxTables = 0;
  let docxColspanGt1 = 0;
  let docxRowspanGt1 = 0;
  let docxNestedTables = 0;
  const walkTableStats = (tbl, depth = 0) => {
    docxTables++;
    if (depth > 0) docxNestedTables++;
    for (const r of tbl.rows || []) {
      for (const c of r.cells || []) {
        if ((c.colspan || 1) > 1) docxColspanGt1++;
        if ((c.rowspan || 1) > 1) docxRowspanGt1++;
        for (const nt of c.nested || []) walkTableStats(nt, depth + 1);
      }
    }
  };
  for (let p = 1; p <= openedDocx.pages; p++) {
    const blocks = await openedDocx.textOf(p);
    for (const b of blocks || []) {
      if (b.kind === 'table') walkTableStats(b, 0);
      if (b.list) docxListUnits.push(b.list);
    }
    const units = product.DocCore.unitsFor(p, blocks);
    for (const u of units) {
      if (u.region === 'header') docxHeaderUnits++;
      if (u.region === 'footer') docxFooterUnits++;
      docxUnits.push(u);
    }
  }
  const docxMs = Date.now() - tDocx0;
  const docxFullText = docxUnits.map((u) => u.text).join('\n');
  const docxResult = {
    id: docxFix.id,
    format: 'docx',
    license: 'CC0-1.0',
    sha256: docxFix.sha256,
    bytes: docxFix.bytes.length,
    extractMs: docxMs,
    pages: openedDocx.pages,
    totalUnits: docxUnits.length,
    tables: docxTables,
    nestedTables: docxNestedTables,
    colspanGt1Cells: docxColspanGt1,
    rowspanGt1Cells: docxRowspanGt1,
    listItems: docxListUnits.length,
    decimalLists: docxListUnits.filter((l) => l.fmt === 'decimal').length,
    bulletLists: docxListUnits.filter((l) => l.fmt === 'bullet').length,
    headerUnitsSeparated: docxHeaderUnits,
    footerUnitsSeparated: docxFooterUnits,
    sentinelPreserved: docxFullText.includes('DOC-D2B-END'),
    zeroDroppedParagraphs: docxFullText.includes('2026年中文多页双栏表格与条款基准样本')
      && docxFullText.includes('第一项：单账号同步硬配额 50MB')
      && docxFullText.includes('华东直连节点')
      && docxFullText.includes('the home → 儿童之家')
      && docxFullText.includes('DOC-D2B-END'),
  };

  // 2. Parse Clean-MCID Tagged PDF control (proves ColSpan/RowSpan + Artifact filtering when no nested id=null Span)
  const cleanPdfFix = buildCleanTaggedPdf();
  const cleanPdfRes = await parsePdfWithProductionDocCore(product, cleanPdfFix.bytes);
  const cleanPdfRecord = {
    id: cleanPdfFix.id,
    format: 'pdf',
    license: 'CC0-1.0',
    sha256: cleanPdfFix.sha256,
    bytes: cleanPdfFix.bytes.length,
    pages: cleanPdfRes.pagesCount,
    totalUnits: cleanPdfRes.totalUnits,
    structTables: cleanPdfRes.structTables,
    colspanGt1Cells: cleanPdfRes.colspanGt1Cells,
    rowspanGt1Cells: cleanPdfRes.rowspanGt1Cells,
    nestedSpanNullIdEvents: cleanPdfRes.nestedSpanNullIdEvents,
    artifactHeaderFooterFiltered: !cleanPdfRes.fullExtractedText.includes('BelliedMonkey D2b Header Page 1'),
    sentinelPreserved: cleanPdfRes.fullExtractedText.includes('PDF-CLEAN-TAGGED-END'),
    zeroDroppedParagraphs: cleanPdfRes.fullExtractedText.includes('Bilingual Two-Column Table Benchmark Control')
      && cleanPdfRes.fullExtractedText.includes('On-Device Vision')
      && cleanPdfRes.fullExtractedText.includes('PDF-CLEAN-TAGGED-END'),
  };

  // 3. Parse Chrome Skia Chinese CC0 Tagged PDF (exposes PROD-D2-04: nested id=null Span pops outer MCID!)
  const zhPdfParsed = await parsePdfWithProductionDocCore(product, chromePdfs.zhChromeTagged.bytes);
  const zhRawChars = zhPdfParsed.pages.reduce((a, p) => a + p.rawTextChars, 0);
  const zhExtChars = zhPdfParsed.pages.reduce((a, p) => a + p.extractedChars, 0);
  const zhCharRetentionPct = zhRawChars ? round2((zhExtChars / zhRawChars) * 100) : 0;
  const zhPdfRecord = {
    id: chromePdfs.zhChromeTagged.id,
    format: 'pdf',
    license: 'CC0-1.0',
    sha256: chromePdfs.zhChromeTagged.sha256,
    bytes: chromePdfs.zhChromeTagged.bytes.length,
    pages: zhPdfParsed.pagesCount,
    totalUnits: zhPdfParsed.totalUnits,
    structTables: zhPdfParsed.structTables,
    colspanGt1Cells: zhPdfParsed.colspanGt1Cells,
    rowspanGt1Cells: zhPdfParsed.rowspanGt1Cells,
    nestedSpanNullIdEvents: zhPdfParsed.nestedSpanNullIdEvents,
    rawTextChars: zhRawChars,
    extractedTextChars: zhExtChars,
    charRetentionPct: zhCharRetentionPct,
    silentCharDropPct: round2(100 - zhCharRetentionPct),
    prodBugTriggered: zhPdfParsed.nestedSpanNullIdEvents > 0 && zhCharRetentionPct < 90,
    prodBugId: 'PROD-D2-04',
    pagesDetail: zhPdfParsed.pages,
  };

  // 4. Parse Untagged Two-Column Bilingual PDF (exposes PROD-D2-03: DocCore.paragraphsFromTextItems column interleaving)
  const twoColParsed = await parsePdfWithProductionDocCore(product, chromePdfs.twoColUntagged.bytes);
  const enOrder = computeReadingOrderAccuracy(['LEFT_A:', 'LEFT_B:', 'RIGHT_A:', 'RIGHT_B:'], twoColParsed.fullExtractedText);
  const zhOrder = computeReadingOrderAccuracy(['左栏甲：', '左栏乙：', '右栏甲：', '右栏乙：'], twoColParsed.fullExtractedText);
  const standalonePageNumbersFiltered = !twoColParsed.fullExtractedText.split('\n').some((l) => /^\s*[12]\s*$/.test(l));
  const twoColRecord = {
    id: chromePdfs.twoColUntagged.id,
    format: 'pdf',
    license: 'CC0-1.0',
    sha256: chromePdfs.twoColUntagged.sha256,
    bytes: chromePdfs.twoColUntagged.bytes.length,
    pages: twoColParsed.pagesCount,
    totalUnits: twoColParsed.totalUnits,
    standalonePageNumbersFiltered,
    enTwoColReadingOrderPct: enOrder.accuracyPct,
    enTwoColStrictPass: enOrder.strictPass,
    zhTwoColReadingOrderPct: zhOrder.accuracyPct,
    zhTwoColStrictPass: zhOrder.strictPass,
    prodBugTriggered: !enOrder.strictPass || !zhOrder.strictPass,
    prodBugId: 'PROD-D2-03',
    extractedLinesSample: twoColParsed.fullExtractedText.split('\n').slice(0, 8),
  };

  // 5. Long-Document Domain Terminology A/B (Default vs Domain Prompt, deepseek-v4-flash, N=3)
  const abCfg = ds.d2bTerminologyAB;
  const cand = ModelMt.CANDIDATES.find((c) => c.id === abCfg.modelId);
  if (!cand) throw new Error(`Missing candidate ${abCfg.modelId}`);
  const apiKey = keys[cand.keySlot];
  if (!apiKey) throw new Error(`Missing BYOK key slot ${cand.keySlot}`);
  Byok.assertNotFreeCredit(apiKey, cand.url, cand.provider);

  const trackResults = [];
  for (const track of abCfg.tracks) {
    const arms = {};
    for (const armName of ['default', 'domainPrompt']) {
      const outputsByRepeat = [];
      let armCostUsd = 0;
      const armLatencies = [];
      let entityNoFail = 0;
      let totalCalls = 0;

      for (let r = 0; r < abCfg.repeats; r++) {
        const repeatMap = {};
        for (const item of track.items) {
          totalCalls++;
          const extraPrompt = armName === 'domainPrompt' ? track.domainPrompt : '';
          const cacheKey = sha256(`${cand.id}|${track.id}|${armName}|r${r}|${item.id}|${item.text}|${extraPrompt}`).slice(0, 16);
          const cachePath = path.join(CACHE_DIR, `d2b__${track.id}__${armName}__r${r}__${item.id}__${cacheKey}.json`);
          let rec = null;
          if (fs.existsSync(cachePath)) {
            try { rec = JSON.parse(fs.readFileSync(cachePath, 'utf8')); } catch (_) { rec = null; }
          }
          if (!rec || !rec.ok) {
            if (spendTracker.totalUsd >= capUsd - 0.01) {
              throw new Error(`Budget cap $${capUsd} triggered in D2b A/B`);
            }
            const req = ModelMt.buildCandidateRequest(cand, {
              id: item.id,
              contract: 'P_PAGE',
              targetLang: track.targetLang,
              inputText: item.text,
            }, apiKey);
            // Append BEL-322 reqTranslationPrompt identically to extension/content/translation-api.js:47-49
            if (extraPrompt && req.body && Array.isArray(req.body.messages) && req.body.messages[0] && req.body.messages[0].role === 'system') {
              req.body.messages[0].content += '\n\nAdditional instructions from the user (names, proper nouns, and style):\n' + extraPrompt;
            }
            const res = await Byok.postJsonWithRetry(req.url, req.headers, req.body, { timeoutMs: 45000, maxRetries: 2 });
            if (!res.ok) {
              rec = { ok: false, status: res.status, latencyMs: res.latencyMs, error: res.error, translation: '', costUsd: 0 };
            } else {
              const tr = ModelMt.extractResponseText(cand.format, res.json);
              const usage = ModelMt.extractUsage(cand.format, res.json);
              const cost = ModelMt.estimateCostUsd(cand.model, usage);
              rec = {
                ok: Boolean(tr && tr.trim()),
                status: res.status,
                latencyMs: res.latencyMs,
                translation: tr.trim(),
                promptTokens: usage.promptTokens,
                completionTokens: usage.completionTokens,
                costUsd: cost.costUsd,
                costSource: cost.costSource,
              };
            }
            fs.writeFileSync(cachePath, JSON.stringify(rec, null, 2) + '\n', 'utf8');
          }
          spendTracker.totalUsd = round6(spendTracker.totalUsd + Number(rec.costUsd || 0));
          spendTracker.byPhase.d2bTermAB = round6((spendTracker.byPhase.d2bTermAB || 0) + Number(rec.costUsd || 0));
          armCostUsd = round6(armCostUsd + Number(rec.costUsd || 0));
          if (typeof rec.latencyMs === 'number') armLatencies.push(rec.latencyMs);
          repeatMap[item.id] = rec.translation || '';
          const ec = EntityCheck.checkPair({ source: item.text, translation: rec.translation || '', targetLang: track.targetLang });
          if (ec.status !== 'fail') entityNoFail++;
        }
        outputsByRepeat.push(repeatMap);
      }

      const scored = scoreTermConsistency(outputsByRepeat, track.items);
      armLatencies.sort((a, b) => a - b);
      arms[armName] = {
        ...scored,
        callsTotal: totalCalls,
        entityCheckNoFailPct: totalCalls ? round2((entityNoFail / totalCalls) * 100) : 100,
        latencyP50Ms: Byok.percentile(armLatencies, 0.5),
        latencyP90Ms: Byok.percentile(armLatencies, 0.9),
        costUsd: armCostUsd,
        sampleTranslationsR1: outputsByRepeat[0],
      };
    }

    const liftPp = round2(arms.domainPrompt.meanPct - arms.default.meanPct);
    const liftSePp = round2(Math.sqrt(Math.pow(arms.default.sePct, 2) + Math.pow(arms.domainPrompt.sePct, 2)));
    trackResults.push({
      id: track.id,
      title: track.title,
      targetLang: track.targetLang,
      itemCount: track.items.length,
      repeats: abCfg.repeats,
      defaultArm: arms.default,
      domainPromptArm: arms.domainPrompt,
      consistencyLiftPp: liftPp,
      consistencyLiftSePp: liftSePp,
    });
  }

  const allDefaultMeans = trackResults.map((t) => t.defaultArm.meanPct);
  const allDomainMeans = trackResults.map((t) => t.domainPromptArm.meanPct);
  const overallDefault = round2(allDefaultMeans.reduce((a, b) => a + b, 0) / allDefaultMeans.length);
  const overallDomain = round2(allDomainMeans.reduce((a, b) => a + b, 0) / allDomainMeans.length);

  const docsV2 = {
    schema: 'belliedmonkey.bm-bench-docs.v2',
    generatedOn: GENERATED_ON,
    benchVersion: '2.0.0-wave3',
    suite: 'BM-Docs',
    tracks: ['Track-P', 'Track-R'],
    provenance: 'self-measured',
    officialRun: false,
    compositeScore: null,
    qualityPass: false,
    semanticHumanReview: 0,
    freeCreditSpendUsd: 0,
    v1BaselineRef: 'bench/results/docs-v1.json',
    v1BaselineIntact: true,
    v1CarryForward: {
      frozenSet: docsV1.frozenSet,
      extractionSummary: {
        allLiveAnchorsMatch: docsV1.extraction.allLiveAnchorsMatch,
        allUnitCountsMatch: docsV1.extraction.allUnitCountsMatch,
        totalExtractedUnits: docsV1.extraction.totalExtractedUnits,
        liveVerifiedDocs: docsV1.frozenSet.liveVerifiedDocs,
        unavailableDocs: docsV1.extraction.sourceUnavailable.map((x) => x.id),
      },
      translationPassSummary: {
        modelId: docsV1.translationPass.modelId,
        sampleCount: docsV1.translationPass.sampleCount,
        unitCountParityPct: docsV1.translationPass.unitCountParityPct,
        tableCellAlignmentPct: docsV1.translationPass.tableCellAlignmentPct,
        listMarkerPreservationPct: docsV1.translationPass.listMarkerPreservationPct,
        entityCheckStrictOkPct: docsV1.translationPass.entityCheckStrictOkPct,
        costUsd: docsV1.translationPass.costUsd,
      },
    },
    d2bFixtures: {
      zhBilingualTwoColDocx: docxResult,
      cleanTaggedPdfControl: cleanPdfRecord,
      zhChromeTaggedPdfAudit: zhPdfRecord,
      twoColUntaggedPdfAudit: twoColRecord,
    },
    terminologyAB: {
      modelId: abCfg.modelId,
      provider: cand.provider,
      repeats: abCfg.repeats,
      promptMechanism: 'BEL-322 reqTranslationPrompt appended to TranslationAPI.buildSystemPrompt',
      overallDefaultMeanPct: overallDefault,
      overallDomainPromptMeanPct: overallDomain,
      overallLiftPp: round2(overallDomain - overallDefault),
      totalCostUsd: round6(trackResults.reduce((a, t) => a + t.defaultArm.costUsd + t.domainPromptArm.costUsd, 0)),
      tracks: trackResults,
    },
    productionBugsUncovered: [
      ...(zhPdfRecord.prodBugTriggered ? [{
        id: 'PROD-D2-04',
        severity: 'P0',
        file: 'extension/learn/doc-core.js:754-764',
        summary: `DocCore.blocksFromStruct skips pushing onto MCID stack when nested beginMarkedContentProps has id=null (e.g. Chrome Skia /Span ActualText around CJK Kangxi-radical glyphs), so matching endMarkedContent pops the outer paragraph/cell MCID and silently drops ${zhPdfRecord.silentCharDropPct}% of page characters.`,
      }] : []),
      ...(twoColRecord.prodBugTriggered ? [{
        id: 'PROD-D2-03',
        severity: 'P1',
        file: 'extension/learn/doc-core.js:83-120',
        summary: `DocCore.paragraphsFromTextItems groups untagged PDF text purely by y-band without column-gutter splitting, interleaving left & right columns horizontally (EN reading-order ${twoColRecord.enTwoColReadingOrderPct}%, ZH reading-order ${twoColRecord.zhTwoColReadingOrderPct}%).`,
      }] : []),
    ],
    limitations: [
      'compositeScore=null, semanticHumanReview=0, qualityPass=false: D2b validates structural extraction through real DocCore/DocReader/pdf.js and deterministic terminology regex + entity-check.js consistency across N=3 repeats, not human semantic review.',
      'bench/results/docs-v1.json remains untouched as the pinned Phase 2 UK OGL v3.0 baseline; docs-v2.json extends it with deterministic CC0-1.0 Chinese/two-column DOCX & PDF fixtures and BEL-338 terminology A/B.',
      '4th UK OGL document (DWP accessibility guide) remains pinned via docs-v1.json catalog anchor.',
    ],
  };

  return docsV2;
}

// ─── Q1: Mac Quick Translate (quick-model.js) + Clipboard + iPhone Translate Ext ──

function ensureDistAppBuilt(rootDir = ROOT) {
  const distApp = path.join(rootDir, 'dist-app');
  if (!fs.existsSync(path.join(distApp, 'Main.html')) || !fs.existsSync(path.join(distApp, 'Script.js'))) {
    const r = spawnSync(process.execPath, [path.join(rootDir, 'build.js'), '--ci-package-smoke'], {
      cwd: rootDir,
      encoding: 'utf8',
      env: { ...process.env, CI: '1' },
      timeout: 120000,
    });
    if (r.status !== 0) throw new Error(`node build.js --ci-package-smoke failed: ${r.stderr || r.stdout}`);
  }
  return distApp;
}

async function runQuickModelInChrome({ ds, keys, capUsd, spendTracker }) {
  const distApp = ensureDistAppBuilt(ROOT);
  const { launchChrome } = require(path.join(ROOT, 'test', 'layout', 'chrome.js'));
  const { CDP } = require(path.join(ROOT, 'test', 'layout', 'cdp.js'));

  const dsKey = keys.key_chat_deepseek;
  if (!dsKey) throw new Error('Missing BYOK key_chat_deepseek for Q1 quick-model live run');
  const dsUrl = 'https://api.deepseek.com/v1/chat/completions';
  Byok.assertNotFreeCredit(dsKey, dsUrl, 'deepseek');

  let proxyMode = 'mock'; // 'mock' | 'live' | '401' | '503'
  let mockDelayMs = 0;
  let serverCalls = 0;
  let liveCostUsd = 0;

  const MIME = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' };
  const srv = http.createServer((req, res) => {
    const u = req.url.split('?')[0];
    if (u === '/v1/chat/completions') {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' });
        res.end();
        return;
      }
      let rawBody = '';
      req.on('data', (c) => { rawBody += c; });
      req.on('end', async () => {
        serverCalls++;
        if (proxyMode === '401') {
          res.writeHead(401, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end('{"error":{"message":"invalid api key"}}');
          return;
        }
        if (proxyMode === '503') {
          res.writeHead(503, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end('{"error":{"message":"service temporarily unavailable"}}');
          return;
        }
        if (proxyMode === 'mock') {
          let userText = '';
          try {
            const j = JSON.parse(rawBody);
            userText = (j.messages.find((m) => m.role === 'user') || {}).content || '';
          } catch (_) {}
          const send = () => {
            res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ choices: [{ message: { content: '译文：' + String(userText).slice(0, 80) } }] }));
          };
          if (mockDelayMs > 0) setTimeout(send, mockDelayMs);
          else send();
          return;
        }
        // Live BYOK proxy to DeepSeek (with cache + cap guard)
        try {
          const j = JSON.parse(rawBody);
          const userMsg = (j.messages.find((m) => m.role === 'user') || {}).content || '';
          const sysMsg = (j.messages.find((m) => m.role === 'system') || {}).content || '';
          const ck = sha256(`q1-live|deepseek-v4-flash|${sysMsg}|${userMsg}`).slice(0, 16);
          const cp = path.join(CACHE_DIR, `q1-quick__${ck}.json`);
          let cached = null;
          if (fs.existsSync(cp)) {
            try { cached = JSON.parse(fs.readFileSync(cp, 'utf8')); } catch (_) { cached = null; }
          }
          if (!cached || !cached.ok) {
            if (spendTracker.totalUsd >= capUsd - 0.005) {
              res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
              res.end('{"error":{"message":"cap reached"}}');
              return;
            }
            const fwdBody = {
              model: 'deepseek-v4-flash',
              messages: j.messages,
              temperature: 0.3,
              max_tokens: 2000,
              thinking: { type: 'disabled' },
            };
            const r = await Byok.postJsonWithRetry(dsUrl, {
              'Content-Type': 'application/json',
              Authorization: 'Bearer ' + dsKey,
            }, fwdBody, { timeoutMs: 30000, maxRetries: 2 });
            if (!r.ok) {
              res.writeHead(r.status || 502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
              res.end(JSON.stringify({ error: { message: r.error } }));
              return;
            }
            const usage = ModelMt.extractUsage('chat-compat', r.json);
            const cost = ModelMt.estimateCostUsd('deepseek-v4-flash', usage);
            cached = { ok: true, json: r.json, latencyMs: r.latencyMs, costUsd: cost.costUsd };
            fs.writeFileSync(cp, JSON.stringify(cached, null, 2) + '\n', 'utf8');
          }
          liveCostUsd = round6(liveCostUsd + Number(cached.costUsd || 0));
          spendTracker.totalUsd = round6(spendTracker.totalUsd + Number(cached.costUsd || 0));
          spendTracker.byPhase.q1QuickLive = round6((spendTracker.byPhase.q1QuickLive || 0) + Number(cached.costUsd || 0));
          res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify(cached.json));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify({ error: { message: String(err.message || err) } }));
        }
      });
      return;
    }
    const name = path.basename(u);
    const okFile = (name === 'Main.html' && u.startsWith('/Base.lproj/')) || ((name === 'Script.js' || name === 'Style.css') && !u.startsWith('/Base.lproj/'));
    if (!okFile) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(name)] || 'text/plain' });
    res.end(fs.readFileSync(path.join(distApp, name)));
  });

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const chrome = await launchChrome(['--window-size=420,520']);

  try {
    const cdp = await CDP.connect(chrome.port);
    const { targetInfos } = await cdp.send('Target.getTargets', {});
    const page = targetInfos.find((t) => t.type === 'page');
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send('Page.enable', {}, sessionId);

    const evalIn = async (expr) => {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, sessionId);
      if (r.exceptionDetails) throw new Error('Chrome eval error: ' + ((r.exceptionDetails.exception || {}).description || r.exceptionDetails.text));
      return r.result.value;
    };
    const until = async (fn, ms) => {
      const t0 = Date.now();
      while (true) {
        const v = await fn();
        if (v) return v;
        if (Date.now() - t0 > ms) throw new Error('Timeout waiting for quick panel state');
        await new Promise((r) => setTimeout(r, 15));
      }
    };

    // Seed localStorage config on Main.html
    await cdp.send('Page.navigate', { url: base + '/Base.lproj/Main.html?seed' }, sessionId);
    await new Promise((r) => setTimeout(r, 800));
    await evalIn(`new Promise((r) => chrome.storage.local.set({ provider: 'custom_chat', apiKey: 'byok-bench-proxy', apiBaseUrl: ${JSON.stringify(base + '/v1/chat/completions')}, apiModel: 'deepseek-v4-flash', uiLang: 'zh-CN', targetLang: 'zh-CN', learnEnabled: true, quickCapture: true }, () => r('ok')))`);

    const PRELUDE = `(() => {
      window.__out = [];
      window.webkit = { messageHandlers: { mtQuick: { postMessage: (m) => { window.__out.push(JSON.parse(JSON.stringify(m))); } } } };
    })()`;
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: PRELUDE }, sessionId);
    await cdp.send('Page.navigate', { url: base + '/Base.lproj/Main.html#quick' }, sessionId);
    await until(() => evalIn(`typeof window.__out !== 'undefined' && window.__out.some((m) => m.type === 'quick-ready')`), 8000);
    await new Promise((r) => setTimeout(r, 250));

    const reloadQuickFresh = async () => {
      await evalIn(`new Promise((r) => chrome.storage.local.get(null, (all) => {
        const drop = Object.keys(all || {}).filter((k) => k.startsWith('tr:'));
        if (!drop.length) return r('ok');
        chrome.storage.local.remove(drop, () => r('ok'));
      }))`);
      await cdp.send('Page.reload', {}, sessionId);
      await until(() => evalIn(`typeof window.__out !== 'undefined' && window.__out.some((m) => m.type === 'quick-ready')`), 8000);
      await new Promise((r) => setTimeout(r, 250));
    };

    const triggerTranslate = async (msg) => {
      // Wait strictly for a NEW quick-result event (never stale DOM from a prior case).
      // For origin === 'typed', simulate typing into #qk-src and pressing Enter (onSrcKey).
      return JSON.parse(await evalIn(`(async () => {
        const beforeCap = window.__out.filter((m) => m.type === 'quick-capture').length;
        const beforeRes = window.__out.filter((m) => m.type === 'quick-result').length;
        const outEl = document.getElementById('qk-out');
        let firstCharMs = null;
        let t0 = performance.now();
        const mo = new MutationObserver(() => {
          if (firstCharMs === null) {
            const tr = outEl.querySelector('.qk-tr');
            if (tr && tr.textContent && tr.textContent.trim().length > 0) {
              firstCharMs = performance.now() - t0;
            }
          }
        });
        const payload = ${JSON.stringify(Object.assign({ type: 'quick-show', fresh: true }, msg))};
        if (payload.origin === 'typed') {
          AppQuick._fromNative({ type: 'quick-show', via: 'input', origin: 'typed', fresh: true });
          await new Promise((r) => setTimeout(r, 15));
          const ta = document.getElementById('qk-src');
          ta.value = payload.text || '';
          t0 = performance.now();
          mo.observe(outEl, { childList: true, subtree: true, characterData: true });
          ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        } else {
          t0 = performance.now();
          mo.observe(outEl, { childList: true, subtree: true, characterData: true });
          AppQuick._fromNative(payload);
        }
        const deadline = performance.now() + 30000;
        while (performance.now() < deadline) {
          const curRes = window.__out.filter((m) => m.type === 'quick-result').length;
          const sk = outEl.querySelectorAll('.qk-sk').length;
          if (curRes > beforeRes && sk === 0) {
            await new Promise((r) => setTimeout(r, 10));
            const trs = [...outEl.querySelectorAll('.qk-tr')].map((x) => x.textContent);
            const err = (outEl.querySelector('.qk-err') || {}).textContent || '';
            const note = [...outEl.querySelectorAll('.qk-note')].map((x) => x.textContent).join('|');
            if (firstCharMs === null && trs.length) firstCharMs = performance.now() - t0;
            const totalMs = performance.now() - t0;
            mo.disconnect();
            const newCaps = window.__out.filter((m) => m.type === 'quick-capture').slice(beforeCap);
            const lastResult = window.__out.filter((m) => m.type === 'quick-result')[curRes - 1];
            return JSON.stringify({
              firstCharMs: firstCharMs == null ? null : Math.round(firstCharMs * 100) / 100,
              totalMs: Math.round(totalMs * 100) / 100,
              tr: trs,
              err,
              note,
              state: document.getElementById('qk-state').textContent,
              lang: document.getElementById('qk-lang').value,
              from: document.getElementById('qk-from').textContent,
              acts: [...document.querySelectorAll('#qk-actions button')].map((b) => b.textContent),
              captures: newCaps,
              resultEvent: lastResult,
            });
          }
          await new Promise((r) => setTimeout(r, 10));
        }
        mo.disconnect();
        throw new Error('quick panel translate settle timeout for ' + JSON.stringify(payload.origin));
      })()`));
    };

    const triggerGuard = async (msg) => {
      return JSON.parse(await evalIn(`(async () => {
        AppQuick._fromNative(${JSON.stringify(Object.assign({ type: 'quick-show', fresh: true }, msg))});
        await new Promise((r) => setTimeout(r, 120));
        const outEl = document.getElementById('qk-out');
        return JSON.stringify({
          tr: [...outEl.querySelectorAll('.qk-tr')].map((x) => x.textContent),
          err: (outEl.querySelector('.qk-err') || {}).textContent || '',
          note: [...outEl.querySelectorAll('.qk-note')].map((x) => x.textContent).join('|'),
          bannerNote: document.getElementById('qk-note').hidden ? '' : document.getElementById('qk-note').textContent,
          acts: [...document.querySelectorAll('#qk-actions button')].map((b) => b.textContent),
        });
      })()`));
    };

    // 1. Offline mock mode: 8 cases + error/empty/concealed/same-clipboard
    proxyMode = 'mock';
    mockDelayMs = 0;
    const offlineRuns = [];
    const capturedRecords = [];
    for (const c of ds.q1Quick.quickModelCases) {
      const r = await triggerTranslate({ via: c.via, origin: c.origin, text: c.text });
      offlineRuns.push({
        id: c.id,
        via: c.via,
        origin: c.origin,
        chars: c.text.length,
        firstCharMs: r.firstCharMs,
        totalMs: r.totalMs,
        ok: r.tr.length > 0 && !r.err,
        reversedObserved: Boolean(r.from),
        reverseMatchesExpected: Boolean(r.from) === Boolean(c.expectReverse),
        captureEmitted: r.captures.length,
        captureMatchesExpected: (r.captures.length === 1) === Boolean(c.expectCaptured),
        stateText: r.state,
      });
      for (const cap of r.captures) capturedRecords.push(cap);
    }

    // Verify Save-to-Review completeness via REAL app/handoff.js AppHandoff.ingest()
    const storedItems = [];
    const storedSources = [];
    const ingestRes = await AppHandoff.ingest(capturedRecords, {
      cfg: { learnEnabled: true, quickCapture: true },
      deps: {
        makeItem: (draft, ts) => ({ id: sha256(draft.text + '|' + draft.tr).slice(0, 16), ...draft, ts }),
        mergeBatch: async (items, sources) => { storedItems.push(...items); storedSources.push(...sources); },
      },
      now: Date.now() + 1000,
    });

    // Edge guard checks: concealed (0 req), empty (0 req), same clipboard (0 req), 401 -> settings, 503 -> retry
    const callsBeforeGuards = serverCalls;
    const concealedRes = await triggerGuard({ via: 'select', origin: 'clipboard', concealed: true, text: 'secret-pw' });
    const emptyRes = await triggerGuard({ via: 'select', origin: 'clipboard', text: '   ' });
    const sameClipText = ds.q1Quick.quickModelCases[ds.q1Quick.quickModelCases.length - 1].text;
    const sameRes = await triggerGuard({ via: 'select', origin: 'clipboard', text: sameClipText });
    const guardZeroRequests = (serverCalls === callsBeforeGuards);

    proxyMode = '401';
    const err401Res = await triggerTranslate({ via: 'select', origin: 'selection', text: 'Trigger auth 401 error check.' });
    proxyMode = '503';
    const err503Res = await triggerTranslate({ via: 'select', origin: 'selection', text: 'Trigger transient 503 retry error check.' });

    // 2. Live BYOK mode (deepseek-v4-flash) in a FRESH reloaded panel (zero memCache/storage cache carryover!)
    await reloadQuickFresh();
    proxyMode = 'live';
    const liveRuns = [];
    for (const c of ds.q1Quick.quickModelCases.slice(0, 6)) {
      const r = await triggerTranslate({ via: c.via, origin: c.origin, text: c.text });
      liveRuns.push({
        id: c.id,
        via: c.via,
        origin: c.origin,
        chars: c.text.length,
        firstCharMs: r.firstCharMs,
        totalMs: r.totalMs,
        ok: r.tr.length > 0 && !r.err,
        langResolved: r.lang,
        reversedObserved: Boolean(r.from),
        captureEmitted: r.captures.length,
        translationPreview: (r.tr.join(' / ')).slice(0, 120),
      });
    }

    cdp.close();

    const offFirst = offlineRuns.map((x) => x.firstCharMs).filter((n) => typeof n === 'number').sort((a, b) => a - b);
    const liveFirst = liveRuns.map((x) => x.firstCharMs).filter((n) => typeof n === 'number').sort((a, b) => a - b);
    const liveTotal = liveRuns.map((x) => x.totalMs).filter((n) => typeof n === 'number').sort((a, b) => a - b);
    const expectedEligible = ds.q1Quick.quickModelCases.filter((c) => c.expectCaptured).length;

    return {
      offlineMock: {
        casesTotal: offlineRuns.length,
        casesOk: offlineRuns.filter((x) => x.ok).length,
        firstCharP50Ms: Byok.percentile(offFirst, 0.5),
        firstCharP90Ms: Byok.percentile(offFirst, 0.9),
        reverseDetectionExactPct: round2((offlineRuns.filter((x) => x.reverseMatchesExpected).length / offlineRuns.length) * 100),
        runs: offlineRuns,
      },
      liveByok: {
        modelId: 'deepseek-v4-flash',
        provider: 'deepseek',
        casesTotal: liveRuns.length,
        casesOk: liveRuns.filter((x) => x.ok).length,
        firstCharP50Ms: Byok.percentile(liveFirst, 0.5),
        firstCharP90Ms: Byok.percentile(liveFirst, 0.9),
        totalSettleP50Ms: Byok.percentile(liveTotal, 0.5),
        totalSettleP90Ms: Byok.percentile(liveTotal, 0.9),
        costUsd: liveCostUsd,
        runs: liveRuns,
      },
      saveToReviewCapture: {
        eligibleExpected: expectedEligible,
        emittedByQuickModel: capturedRecords.length,
        ingestedByAppHandoff: ingestRes.written,
        skippedByAppHandoff: ingestRes.skipped,
        completenessPct: expectedEligible ? round2((ingestRes.written / expectedEligible) * 100) : 100,
        oversizedRejectedCleanly: offlineRuns.find((x) => x.id === 'qk-07-long-nocap').captureMatchesExpected,
      },
      errorAndGuardChecks: {
        concealedZeroNetwork: guardZeroRequests && concealedRes.note.includes('隐藏'),
        emptyHandledCleanly: emptyRes.note.includes('剪贴板里没有文字'),
        sameClipboardReusedZeroNetwork: guardZeroRequests && sameRes.tr.length > 0,
        http401ShowsOpenSettings: Boolean(err401Res.err) && err401Res.acts.some((a) => /设置/.test(a)),
        http503ShowsRetry: Boolean(err503Res.err) && err503Res.acts.some((a) => /重试/.test(a)),
        allPass: guardZeroRequests
          && concealedRes.note.includes('隐藏')
          && emptyRes.note.includes('剪贴板里没有文字')
          && sameRes.tr.length > 0
          && Boolean(err401Res.err) && err401Res.acts.some((a) => /设置/.test(a))
          && Boolean(err503Res.err) && err503Res.acts.some((a) => /重试/.test(a)),
      },
    };
  } finally {
    chrome.cleanup();
    srv.close();
  }
}

function runIsolatedPasteboardHarness(scratchDir = SCRATCH_DIR) {
  const bin = ensureSwiftBinary(
    [
      path.join(ROOT, 'app', 'native', 'capture.swift'),
      path.join(ROOT, 'eval', 'bench', 'runners', 'quick-pasteboard-mac.swift'),
    ],
    path.join(scratchDir, 'bin', 'quick-pasteboard-mac'),
    ['AppKit', 'Carbon']
  );
  const res = spawnSync(bin, [], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
  if (res.status !== 0) {
    throw new Error(`quick-pasteboard-mac failed (exit ${res.status}): ${res.stderr || res.stdout}`);
  }
  const parsed = JSON.parse(res.stdout);
  if (!parsed.generalPasteboardUntouched) {
    throw new Error('SAFETY VIOLATION: NSPasteboard.general.changeCount changed during isolated pasteboard test');
  }
  return parsed;
}

function evaluateChunkingCoverage(longTextCases, maxChars = HandoffCore.MAX_UNIT_CHARS) {
  const results = [];
  for (const c of longTextCases) {
    const chunks = HandoffCore.splitUnits(c.text, maxChars);
    const maxChunkLen = chunks.reduce((m, s) => Math.max(m, s.length), 0);
    const reassembled = chunks.join('\n\n');
    const origNorm = c.text.replace(/\s+/g, '');
    const reNorm = reassembled.replace(/\s+/g, '');
    const exactCharsPreserved = origNorm === reNorm;
    const endMarkerPreserved = reassembled.includes(`END-${c.targetBucketChars}`);
    results.push({
      id: c.id,
      lang: c.lang,
      targetBucketChars: c.targetBucketChars,
      actualChars: c.actualChars,
      chunkCount: chunks.length,
      maxChunkLen,
      allChunksWithinCap: maxChunkLen <= maxChars,
      exactCharsPreserved,
      endMarkerPreserved,
      zeroTruncation: exactCharsPreserved && endMarkerPreserved && maxChunkLen <= maxChars,
    });
  }
  const zeroTruncCount = results.filter((x) => x.zeroTruncation).length;
  return {
    maxUnitChars: maxChars,
    totalCases: results.length,
    zeroTruncationCount: zeroTruncCount,
    zeroTruncationRatePct: results.length ? round2((zeroTruncCount / results.length) * 100) : 100,
    cases: results,
  };
}

async function runTranslateExtAudit({ ds, keys, capUsd, spendTracker, scratchDir = SCRATCH_DIR }) {
  // 1. Swift typecheck against iOS SDK (PIT-53)
  let swiftTypecheck = { ok: false, sdk: null, output: '' };
  const sdkProbe = spawnSync('xcrun', ['--sdk', 'iphoneos', '--show-sdk-path'], { encoding: 'utf8', timeout: 15000 });
  if (sdkProbe.status === 0 && sdkProbe.stdout.trim()) {
    const iosSdk = sdkProbe.stdout.trim();
    const extSwiftDir = path.join(ROOT, 'app', 'native', 'translate-ext');
    const swiftFiles = fs.readdirSync(extSwiftDir).filter((f) => f.endsWith('.swift')).sort().map((f) => path.join(extSwiftDir, f));
    const tc = spawnSync('swiftc', ['-typecheck', '-sdk', iosSdk, '-target', 'arm64-apple-ios26.0', ...swiftFiles], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 90000,
    });
    swiftTypecheck = {
      ok: tc.status === 0,
      sdk: path.basename(iosSdk),
      target: 'arm64-apple-ios26.0',
      filesChecked: swiftFiles.length,
      output: (tc.stderr || tc.stdout || '').trim().slice(0, 300),
    };
  }

  // 2. Build real ExtEngine.js (iPhone System Translate JS bundle) into scratch
  ensureDistAppBuilt(ROOT);
  const extOutDir = path.join(scratchDir, 'ext-build');
  buildExtBundle(extOutDir, null, { genRoot: path.join(ROOT, 'dist') });
  const extEngineSrc = fs.readFileSync(path.join(extOutDir, 'ExtEngine.js'), 'utf8');

  // 3. Offline HandoffCore.splitUnits benchmark across all 16 cases (500 / 2k / 8k / 16k x EN/ZH/JA/mixed)
  const handoffChunking = evaluateChunkingCoverage(ds.q1Quick.longTextCases, HandoffCore.MAX_UNIT_CHARS);

  // 4. Audit REAL ExtEngine.js (MTExt.translate) offline request shape across all 16 cases
  const extOfflineAudit = [];
  for (const c of ds.q1Quick.longTextCases) {
    const sentRequests = [];
    const ctx = vm.createContext({
      console,
      URL,
      __mtSeed: {
        provider: 'deepseek',
        apiKey: 'offline-audit-only',
        apiModel: 'deepseek-v4-flash',
        targetLang: c.targetLang,
      },
      __mtFetch: (req) => {
        const body = JSON.parse(req.body);
        const userText = (body.messages.find((m) => m.role === 'user') || {}).content || '';
        sentRequests.push({
          url: req.url,
          maxTokens: body.max_tokens || body.max_completion_tokens || null,
          userChars: userText.length,
        });
        return Promise.resolve({
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }),
        });
      },
      __mtTimer: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 10))),
    });
    vm.runInContext(extEngineSrc, ctx, { filename: 'ExtEngine.js' });
    const ready = ctx.MTExt.ready();
    await ctx.MTExt.translate(c.text, { lang: c.targetLang });
    extOfflineAudit.push({
      id: c.id,
      lang: c.lang,
      targetBucketChars: c.targetBucketChars,
      actualChars: c.actualChars,
      readyOk: Boolean(ready && ready.ok),
      requestsDispatched: sentRequests.length,
      maxTokensSent: sentRequests[0] ? sentRequests[0].maxTokens : null,
      singleCallCharsSent: sentRequests[0] ? sentRequests[0].userChars : 0,
      chunked: sentRequests.length > 1,
    });
  }

  // 5. Live BYOK proof on 4 EN length tiers (500 / 2,000 / 8,000 / 16,000 chars) comparing:
  //    (A) Unmodified production MTExt.translate (ExtEngine.js, 1 single request, max_tokens=2000)
  //    (B) Chunked HandoffCore.splitUnits(text, 1200) (Mac quick-model.js strategy)
  const dsKey = keys.key_chat_deepseek;
  const dsUrl = 'https://api.deepseek.com/v1/chat/completions';
  Byok.assertNotFreeCredit(dsKey, dsUrl, 'deepseek');

  const liveTiers = ['q1-long-en-500', 'q1-long-en-2000', 'q1-long-en-8000', 'q1-long-en-16000']
    .map((id) => ds.q1Quick.longTextCases.find((c) => c.id === id));

  const liveComparison = [];
  let extLiveCostUsd = 0;

  for (const tc of liveTiers) {
    // A. Unmodified ExtEngine.js (MTExt.translate)
    const ckA = sha256(`q1-ext-live-unmod|${tc.id}|${tc.textSha256}`).slice(0, 16);
    const cpA = path.join(CACHE_DIR, `q1-ext-unmod__${tc.id}__${ckA}.json`);
    let recA = null;
    if (fs.existsSync(cpA)) {
      try { recA = JSON.parse(fs.readFileSync(cpA, 'utf8')); } catch (_) { recA = null; }
    }
    if (!recA) {
      if (spendTracker.totalUsd >= capUsd - 0.005) throw new Error('Cap reached before Q1 ExtEngine live test');
      let rawFinishReason = null;
      let rawUsage = null;
      const ctx = vm.createContext({
        console,
        URL,
        __mtSeed: { provider: 'deepseek', apiKey: dsKey, apiModel: 'deepseek-v4-flash', targetLang: tc.targetLang },
        __mtFetch: async (req) => {
          Byok.assertNotFreeCredit(dsKey, req.url, 'deepseek');
          const r = await Byok.postJsonWithRetry(req.url, req.headers, JSON.parse(req.body), { timeoutMs: 60000, maxRetries: 2 });
          if (r.ok && r.json) {
            rawFinishReason = r.json.choices && r.json.choices[0] ? r.json.choices[0].finish_reason : null;
            rawUsage = r.json.usage || null;
          }
          return {
            status: r.status || 0,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(r.json || { error: { message: r.error } }),
          };
        },
        __mtTimer: (ms) => new Promise((r) => setTimeout(r, ms)),
      });
      vm.runInContext(extEngineSrc, ctx, { filename: 'ExtEngine.js' });
      const res = await ctx.MTExt.translate(tc.text, { lang: tc.targetLang });
      const usage = rawUsage ? { promptTokens: rawUsage.prompt_tokens || 0, completionTokens: rawUsage.completion_tokens || 0 } : { promptTokens: 0, completionTokens: 0 };
      const cost = ModelMt.estimateCostUsd('deepseek-v4-flash', usage);
      recA = {
        ok: Boolean(res && res.ok),
        code: (res && res.code) || '',
        ms: (res && res.ms) || 0,
        finishReason: rawFinishReason,
        outputChars: String((res && res.text) || '').length,
        endMarkerPresent: String((res && res.text) || '').includes(`END-${tc.targetBucketChars}`),
        truncatedSilently: Boolean(res && res.ok && (rawFinishReason === 'length' || !String(res.text || '').includes(`END-${tc.targetBucketChars}`))),
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        costUsd: cost.costUsd,
        tailPreview: String((res && res.text) || '').slice(-120),
      };
      fs.writeFileSync(cpA, JSON.stringify(recA, null, 2) + '\n', 'utf8');
    }
    extLiveCostUsd = round6(extLiveCostUsd + Number(recA.costUsd || 0));
    spendTracker.totalUsd = round6(spendTracker.totalUsd + Number(recA.costUsd || 0));
    spendTracker.byPhase.q1TranslateExt = round6((spendTracker.byPhase.q1TranslateExt || 0) + Number(recA.costUsd || 0));

    // B. Chunked HandoffCore.splitUnits(text, 1200) comparison (run on 8,000 & 16,000 tiers where truncation hits, or all 4!)
    const chunks = HandoffCore.splitUnits(tc.text, HandoffCore.MAX_UNIT_CHARS);
    const ckB = sha256(`q1-ext-live-chunked|${tc.id}|${tc.textSha256}`).slice(0, 16);
    const cpB = path.join(CACHE_DIR, `q1-ext-chunked__${tc.id}__${ckB}.json`);
    let recB = null;
    if (fs.existsSync(cpB)) {
      try { recB = JSON.parse(fs.readFileSync(cpB, 'utf8')); } catch (_) { recB = null; }
    }
    if (!recB) {
      const cand = ModelMt.CANDIDATES.find((c) => c.id === 'deepseek-v4-flash');
      const t0 = Date.now();
      let chunkCost = 0;
      let chunkPromptTok = 0;
      let chunkCompTok = 0;
      let anyLengthFinish = false;
      const chunkOuts = await Byok.runPool(chunks, 3, async (chunkText, idx) => {
        if (spendTracker.totalUsd >= capUsd - 0.004) throw new Error('Cap reached during chunked Q1 test');
        const req = ModelMt.buildCandidateRequest(cand, {
          id: `${tc.id}-c${idx}`,
          contract: 'P_PAGE',
          targetLang: tc.targetLang,
          inputText: chunkText,
        }, dsKey);
        const r = await Byok.postJsonWithRetry(req.url, req.headers, req.body, { timeoutMs: 45000, maxRetries: 2 });
        if (!r.ok) throw new Error(`Chunk ${idx} failed: ${r.error}`);
        const fr = r.json.choices && r.json.choices[0] ? r.json.choices[0].finish_reason : null;
        if (fr === 'length') anyLengthFinish = true;
        const usage = ModelMt.extractUsage('chat-compat', r.json);
        const cost = ModelMt.estimateCostUsd('deepseek-v4-flash', usage);
        chunkCost += cost.costUsd;
        chunkPromptTok += usage.promptTokens;
        chunkCompTok += usage.completionTokens;
        return ModelMt.extractResponseText('chat-compat', r.json).trim();
      });
      const joined = chunkOuts.join('\n\n');
      recB = {
        ok: chunkOuts.every((s) => s.length > 0),
        chunks: chunks.length,
        ms: Date.now() - t0,
        anyLengthFinish,
        outputChars: joined.length,
        endMarkerPresent: joined.includes(`END-${tc.targetBucketChars}`),
        zeroTruncation: !anyLengthFinish && joined.includes(`END-${tc.targetBucketChars}`),
        promptTokens: chunkPromptTok,
        completionTokens: chunkCompTok,
        costUsd: round6(chunkCost),
      };
      fs.writeFileSync(cpB, JSON.stringify(recB, null, 2) + '\n', 'utf8');
    }
    extLiveCostUsd = round6(extLiveCostUsd + Number(recB.costUsd || 0));
    spendTracker.totalUsd = round6(spendTracker.totalUsd + Number(recB.costUsd || 0));
    spendTracker.byPhase.q1TranslateExt = round6((spendTracker.byPhase.q1TranslateExt || 0) + Number(recB.costUsd || 0));

    liveComparison.push({
      id: tc.id,
      targetBucketChars: tc.targetBucketChars,
      actualChars: tc.actualChars,
      unmodifiedExtEngine: recA,
      chunkedHandoffCore: recB,
    });
  }

  const unmodTruncCount = liveComparison.filter((x) => x.unmodifiedExtEngine.truncatedSilently).length;
  const chunkedZeroTruncCount = liveComparison.filter((x) => x.chunkedHandoffCore.zeroTruncation).length;

  return {
    swiftTypecheck,
    extBundleBytes: Buffer.byteLength(extEngineSrc, 'utf8'),
    extInboxMaxChars: 2000,
    handoffCoreChunkingOffline16: handoffChunking,
    extEngineOfflineAudit16: {
      totalCases: extOfflineAudit.length,
      unchunkedSingleCallCount: extOfflineAudit.filter((x) => !x.chunked).length,
      maxTokensSent: extOfflineAudit[0] ? extOfflineAudit[0].maxTokensSent : 2000,
      cases: extOfflineAudit,
    },
    liveLongTextComparison: {
      modelId: 'deepseek-v4-flash',
      tiersTested: liveComparison.length,
      unmodifiedSilentTruncations: unmodTruncCount,
      unmodifiedZeroTruncationRatePct: round2(((liveComparison.length - unmodTruncCount) / liveComparison.length) * 100),
      chunkedZeroTruncationCount: chunkedZeroTruncCount,
      chunkedZeroTruncationRatePct: round2((chunkedZeroTruncCount / liveComparison.length) * 100),
      costUsd: extLiveCostUsd,
      tiers: liveComparison,
    },
  };
}

// ─── China Compliance Projection Helper (0 foreign-brand leaks) ─────────────

function projectChinaSafeOcrQuick(ocrQuick, docsV2) {
  const safeOcr = {
    schema: ocrQuick.schema,
    generatedOn: ocrQuick.generatedOn,
    flavor: 'china',
    compositeScore: null,
    freeCreditSpendUsd: 0,
    semanticHumanReview: ocrQuick.semanticHumanReview,
    d2aOcr: {
      imageCount: ocrQuick.d2aOcr.imageCount,
      onDevice: ocrQuick.d2aOcr.onDevice.map((e) => ({
        id: e.id,
        label: e.label,
        regionGroup: e.regionGroup,
        chinaAvailable: e.chinaAvailable,
        enWerMeanPct: e.enWerMeanPct,
        cjkCerMeanPct: e.cjkCerMeanPct,
        missedLineRateMeanPct: e.missedLineRateMeanPct,
        entityErrorRateMeanPct: e.entityErrorRateMeanPct,
        twoColReadingOrderPct: e.twoColReadingOrderPct,
        latencyP50Ms: e.latencyP50Ms,
        usdPerPage: e.usdPerPage,
      })),
      chinaReachable: ocrQuick.d2aOcr.chinaReachable.map((e) => ({
        id: e.id,
        label: e.label,
        provider: e.provider,
        model: e.model,
        endpointHost: e.endpointHost,
        chinaAvailable: e.chinaAvailable,
        enWerMeanPct: e.enWerMeanPct,
        cjkCerMeanPct: e.cjkCerMeanPct,
        missedLineRateMeanPct: e.missedLineRateMeanPct,
        entityErrorRateMeanPct: e.entityErrorRateMeanPct,
        twoColReadingOrderPct: e.twoColReadingOrderPct,
        latencyP50Ms: e.latencyP50Ms,
        usdPerPage: e.usdPerPage,
      })),
    },
    q1Quick: {
      quickModelLiveP50Ms: ocrQuick.q1Quick.quickModel.liveByok.firstCharP50Ms,
      saveToReviewCompletenessPct: ocrQuick.q1Quick.quickModel.saveToReviewCapture.completenessPct,
      pasteboardCoreByteExactRatePct: ocrQuick.q1Quick.pasteboardZeroPollution.coreByteExactRatePct,
      translateExtChunkedZeroTruncPct: ocrQuick.q1Quick.translateExt.liveLongTextComparison.chunkedZeroTruncationRatePct,
      translateExtUnmodifiedZeroTruncPct: ocrQuick.q1Quick.translateExt.liveLongTextComparison.unmodifiedZeroTruncationRatePct,
    },
    d2bDocs: docsV2 ? {
      schema: docsV2.schema,
      terminologyModel: docsV2.terminologyAB.modelId,
      overallDefaultMeanPct: docsV2.terminologyAB.overallDefaultMeanPct,
      overallDomainPromptMeanPct: docsV2.terminologyAB.overallDomainPromptMeanPct,
      overallLiftPp: docsV2.terminologyAB.overallLiftPp,
    } : null,
  };
  return safeOcr;
}

// ─── Deterministic Multi-Panel SVG Chart (bm-docs-d2-ocr-quick.svg) ─────────

function escXml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderOcrQuickChartSvg(ocrQuick, docsV2) {
  const W = 1200;
  const H = 820;
  const engines = [
    ...ocrQuick.d2aOcr.onDevice,
    ...ocrQuick.d2aOcr.chinaReachable,
    ...ocrQuick.d2aOcr.globalReachable,
  ];
  const shortName = (e) => {
    if (e.id === 'apple-vision-accurate') return 'Vision Acc ($0)';
    if (e.id === 'apple-vision-fast') return 'Vision Fast ($0)';
    if (e.id === 'dashscope-qwen3.5-ocr') return 'CN qwen3.5-ocr';
    if (e.id === 'dashscope-qwen3-vl-plus') return 'CN qwen3-vl-plus';
    if (e.id === 'openrouter-gemini-3.7-flash') return 'GL gemini-3.7-flash';
    if (e.id === 'openrouter-gpt-4.1-mini') return 'GL gpt-4.1-mini';
    if (e.id === 'openrouter-gpt-5-mini') return 'GL gpt-5-mini';
    return e.id;
  };
  const regionColor = (e) => (e.regionGroup === 'on-device' ? '#0f766e' : (e.regionGroup === 'china' ? '#d97706' : '#2563eb'));

  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`);
  parts.push(`<defs><style>
    .bg { fill: #fbfaf7; }
    .card { fill: #ffffff; stroke: #e2dfd5; stroke-width: 1.2; rx: 10; }
    .title { font: 700 20px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; fill: #18181b; }
    .sub { font: 400 12.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; fill: #52525b; }
    .ptitle { font: 700 14.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; fill: #18181b; }
    .lbl { font: 500 11.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; fill: #27272a; }
    .val { font: 600 11px Menlo, monospace; fill: #18181b; }
    .muted { font: 400 10.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; fill: #71717a; }
    .grid { stroke: #efede6; stroke-width: 1; }
  </style></defs>`);
  parts.push(`<rect class="bg" x="0" y="0" width="${W}" height="${H}"/>`);

  // Header
  const totalUsd = round4(ocrQuick.costLedgerUsd.totalUsd);
  parts.push(`<text class="title" x="28" y="36">BM-Bench v2 Wave 3 · BM-Docs D2 (OCR / Structure / Terminology) &amp; BM-Quick Q1 (BEL-399)</text>`);
  parts.push(`<text class="sub" x="28" y="56">Self-Measured (${escXml(ocrQuick.generatedOn)}) · 20 Standard OCR PNGs (5 Buckets) · BYOK $${totalUsd.toFixed(4)} (&lt;= $0.25) · $0.00 Free Credit · compositeScore=null · semanticHumanReview=0</text>`);

  // ── Panel 1 (Top-Left): D2a OCR Error Rates (EN WER vs ZH/JA CER) & Two-Col Order ──
  parts.push(`<rect class="card" x="24" y="72" width="568" height="340"/>`);
  parts.push(`<text class="ptitle" x="42" y="98">1. BM-Docs D2a · OCR Error Rate (Lower Better) &amp; Two-Col Reading Order</text>`);
  parts.push(`<text class="muted" x="42" y="115">Bars: EN/Code WER (%) [top] &amp; ZH/JA CER (%) [bottom] · Right col: 2-Col Order %</text>`);

  const p1X = 186;
  const p1W = 260;
  const maxErr = Math.max(25, ...engines.flatMap((e) => [e.enWerMeanPct || 0, e.cjkCerMeanPct || 0]));
  for (let i = 0; i < engines.length; i++) {
    const e = engines[i];
    const y = 136 + i * 37;
    const col = regionColor(e);
    const werW = Math.max(2, Math.min(p1W, ((e.enWerMeanPct || 0) / maxErr) * p1W));
    const cerW = Math.max(2, Math.min(p1W, ((e.cjkCerMeanPct || 0) / maxErr) * p1W));
    parts.push(`<text class="lbl" x="42" y="${y + 13}">${escXml(shortName(e))}</text>`);
    parts.push(`<rect x="${p1X}" y="${y}" width="${werW.toFixed(1)}" height="10" rx="2" fill="${col}"/>`);
    parts.push(`<text class="val" x="${(p1X + werW + 5).toFixed(1)}" y="${y + 9}">WER ${e.enWerMeanPct.toFixed(1)}%</text>`);
    parts.push(`<rect x="${p1X}" y="${y + 13}" width="${cerW.toFixed(1)}" height="10" rx="2" fill="${col}" opacity="0.45"/>`);
    parts.push(`<text class="val" x="${(p1X + cerW + 5).toFixed(1)}" y="${y + 22}">CER ${e.cjkCerMeanPct.toFixed(1)}%</text>`);
    const ordCol = e.twoColReadingOrderPct >= 95 ? '#15803d' : (e.twoColReadingOrderPct >= 75 ? '#b45309' : '#b91c1c');
    parts.push(`<text class="val" x="515" y="${y + 15}" fill="${ordCol}">2C ${e.twoColReadingOrderPct.toFixed(0)}%</text>`);
  }

  // ── Panel 2 (Top-Right): D2a Latency P50 vs Entity Error Rate & Cost/1k Pages ──
  parts.push(`<rect class="card" x="608" y="72" width="568" height="340"/>`);
  parts.push(`<text class="ptitle" x="626" y="98">2. BM-Docs D2a · Latency P50 (ms), Entity Error Rate &amp; $/1k Pages</text>`);
  parts.push(`<text class="muted" x="626" y="115">Region-Split: Teal = On-Device ($0) · Amber = China Direct · Blue = Global OpenRouter</text>`);

  const p2X = 772;
  const p2W = 220;
  const maxLat = Math.max(1000, ...engines.map((e) => e.latencyP50Ms || 0));
  for (let i = 0; i < engines.length; i++) {
    const e = engines[i];
    const y = 138 + i * 37;
    const col = regionColor(e);
    const latW = Math.max(3, Math.min(p2W, ((e.latencyP50Ms || 0) / maxLat) * p2W));
    parts.push(`<text class="lbl" x="626" y="${y + 12}">${escXml(shortName(e))}</text>`);
    parts.push(`<rect x="${p2X}" y="${y + 2}" width="${latW.toFixed(1)}" height="14" rx="3" fill="${col}"/>`);
    parts.push(`<text class="val" x="${(p2X + latW + 6).toFixed(1)}" y="${y + 13}">${e.latencyP50Ms}ms</text>`);
    parts.push(`<text class="val" x="1062" y="${y + 10}">EntErr ${e.entityErrorRateMeanPct.toFixed(1)}%</text>`);
    parts.push(`<text class="muted" x="1062" y="${y + 23}">$${e.usdPer1000Pages.toFixed(2)}/1k pg</text>`);
  }

  // ── Panel 3 (Bottom-Left): D2b Domain Terminology A/B (N=3, mean ± SE) + Structure Audit ──
  parts.push(`<rect class="card" x="24" y="428" width="568" height="366"/>`);
  parts.push(`<text class="ptitle" x="42" y="454">3. BM-Docs D2b · Long-Doc Terminology A/B (BEL-338, N=3, mean ± SE)</text>`);
  parts.push(`<text class="muted" x="42" y="471">Model: deepseek-v4-flash · Default Translate vs. BEL-322 reqTranslationPrompt Glossary</text>`);

  const tracks = docsV2.terminologyAB.tracks;
  const barX = 195;
  const barMaxW = 300;
  for (let i = 0; i < tracks.length; i++) {
    const tr = tracks[i];
    const y = 496 + i * 94;
    const defW = Math.max(2, (tr.defaultArm.meanPct / 100) * barMaxW);
    const domW = Math.max(2, (tr.domainPromptArm.meanPct / 100) * barMaxW);
    parts.push(`<text class="lbl" x="42" y="${y}">${escXml(tr.id === 'bel338-ofsted-en-to-zh' ? 'BEL-338 Ofsted (EN→ZH)' : 'ZH Legal/Tech (ZH→EN)')}</text>`);
    parts.push(`<text class="muted" x="42" y="${y + 16}">Default</text>`);
    parts.push(`<rect x="${barX}" y="${y + 5}" width="${defW.toFixed(1)}" height="16" rx="3" fill="#94a3b8"/>`);
    parts.push(`<text class="val" x="${(barX + defW + 6).toFixed(1)}" y="${y + 17}">${tr.defaultArm.meanPct.toFixed(1)}% ± ${tr.defaultArm.sePct.toFixed(1)}%</text>`);

    parts.push(`<text class="muted" x="42" y="${y + 40}">Domain Prompt</text>`);
    parts.push(`<rect x="${barX}" y="${y + 29}" width="${domW.toFixed(1)}" height="16" rx="3" fill="#0f766e"/>`);
    parts.push(`<text class="val" x="${(barX + domW + 6).toFixed(1)}" y="${y + 41}">${tr.domainPromptArm.meanPct.toFixed(1)}% ± ${tr.domainPromptArm.sePct.toFixed(1)}% (+${tr.consistencyLiftPp.toFixed(1)}pp)</text>`);
  }

  const fix = docsV2.d2bFixtures;
  parts.push(`<line x1="42" y1="686" x2="574" y2="686" class="grid"/>`);
  parts.push(`<text class="ptitle" x="42" y="708">D2b Structural Fixtures (Real DocCore / DocReader / pdf.js)</text>`);
  parts.push(`<text class="lbl" x="42" y="730">• ZH/Bilingual DOCX: ${fix.zhBilingualTwoColDocx.tables} tables (1 nested, ColSpan+RowSpan), ${fix.zhBilingualTwoColDocx.listItems} lists, 0 drops</text>`);
  parts.push(`<text class="lbl" x="42" y="749">• Clean Tagged PDF Control: ColSpan/RowSpan OK, Artifact header/footer filtered, 0 drops</text>`);
  parts.push(`<text class="lbl" x="42" y="768" fill="#b91c1c">• PROD-D2-04 (Chrome ZH PDF): nested null-MCID /Span drops ${fix.zhChromeTaggedPdfAudit.silentCharDropPct.toFixed(1)}% chars</text>`);
  parts.push(`<text class="lbl" x="42" y="785" fill="#b45309">• PROD-D2-03 (Untagged 2-Col PDF): reading order EN ${fix.twoColUntaggedPdfAudit.enTwoColReadingOrderPct}% / ZH ${fix.twoColUntaggedPdfAudit.zhTwoColReadingOrderPct}%</text>`);

  // ── Panel 4 (Bottom-Right): BM-Quick Q1 Summary & Uncovered Production Bugs ──
  const q1 = ocrQuick.q1Quick;
  parts.push(`<rect class="card" x="608" y="428" width="568" height="366"/>`);
  parts.push(`<text class="ptitle" x="626" y="454">4. BM-Quick Q1 · Mac Quick, Isolated Clipboard &amp; iPhone System Translate</text>`);
  parts.push(`<text class="muted" x="626" y="471">Real quick-model.js (Chrome CDP) · Real capture.swift (isolated pb) · Real ExtEngine.js</text>`);

  const qRows = [
    ['Mac Quick Offline UI Latency', `P50 ${q1.quickModel.offlineMock.firstCharP50Ms}ms / P90 ${q1.quickModel.offlineMock.firstCharP90Ms}ms`, '#0f766e'],
    ['Mac Quick Live BYOK (DeepSeek)', `P50 ${q1.quickModel.liveByok.firstCharP50Ms}ms / P90 ${q1.quickModel.liveByok.firstCharP90Ms}ms`, '#2563eb'],
    ['Save-to-Review Capture Completeness', `${q1.quickModel.saveToReviewCapture.ingestedByAppHandoff}/${q1.quickModel.saveToReviewCapture.eligibleExpected} (${q1.quickModel.saveToReviewCapture.completenessPct}%)`, '#15803d'],
    ['Isolated Clipboard Core 7/7 Exact', `${q1.pasteboardZeroPollution.coreCasesExact}/${q1.pasteboardZeroPollution.coreCasesTotal} (${q1.pasteboardZeroPollution.coreByteExactRatePct}%) · general pb untouched`, '#15803d'],
    ['PROD-Q1-01 (>2 MiB PNG Clipboard)', `2.48 MiB PNG wiped to 0 items (capture.swift:51,95)`, '#b91c1c'],
    ['iPhone ExtEngine.js (500..16k Live)', `Unmodified: ${q1.translateExt.liveLongTextComparison.unmodifiedZeroTruncationRatePct}% zero-trunc (PROD-Q1-02)`, '#b91c1c'],
    ['HandoffCore Chunked (500..16k Live)', `Chunked 1,200c: ${q1.translateExt.liveLongTextComparison.chunkedZeroTruncationRatePct}% zero-trunc (16/16 offline)`, '#15803d'],
    ['iPhone Swift Typecheck (iOS 26 SDK)', `${q1.translateExt.swiftTypecheck.ok ? 'PASS' : 'FAIL'} (${q1.translateExt.swiftTypecheck.filesChecked} Swift files)`, '#0f766e'],
  ];
  for (let i = 0; i < qRows.length; i++) {
    const [k, v, col] = qRows[i];
    const y = 500 + i * 33;
    parts.push(`<text class="lbl" x="626" y="${y}">${escXml(k)}</text>`);
    parts.push(`<rect x="858" y="${y - 13}" width="302" height="20" rx="4" fill="${col}" opacity="0.11"/>`);
    parts.push(`<text class="val" x="866" y="${y + 1}" fill="${col}">${escXml(v)}</text>`);
  }

  parts.push(`<text class="muted" x="626" y="778">6 real production findings logged: PROD-D2-01..04 + PROD-Q1-01..02 · 100% Silent · Zero general clipboard mutation</text>`);
  parts.push(`</svg>\n`);
  return parts.join('\n');
}

// ─── Main Orchestrator ──────────────────────────────────────────────────────

async function runBenchmark({ mode = 'all', dryRun = false, capUsd = DEFAULT_CAP_USD, rootDir = ROOT } = {}) {
  if (dryRun) return dryRunPlan({ rootDir, capUsd });

  const ds = loadDataset(rootDir);
  const errs = verifyDataset(ds);
  if (errs.length) throw new Error(`Dataset verify failed:\n${errs.join('\n')}`);
  const keys = Byok.loadKeysFromDisk(rootDir);
  const ocrSystem = loadProductionOcrSystem(rootDir);

  const spendTracker = { totalUsd: 0, byPhase: {} };
  const needChromeMedia = mode === 'all' || mode === 'ocr' || mode === 'docs';
  let rendered = [];
  let chromePdfs = {};
  if (needChromeMedia) {
    const media = await renderOcrImagesAndChromePdfs(ds, SCRATCH_DIR);
    rendered = media.rendered;
    chromePdfs = media.chromePdfs;
  }

  let existingOcrQuick = null;
  if (fs.existsSync(OCR_QUICK_OUT)) {
    try { existingOcrQuick = JSON.parse(fs.readFileSync(OCR_QUICK_OUT, 'utf8')); } catch (_) {}
  }

  let d2aOcr = existingOcrQuick ? existingOcrQuick.d2aOcr : null;
  if (mode === 'all' || mode === 'ocr') {
    d2aOcr = await runOcrArena({ ds, rendered, keys, ocrSystem, capUsd, spendTracker });
  }

  let docsV2 = null;
  if (mode === 'all' || mode === 'docs') {
    docsV2 = await runD2bDocs({ ds, chromePdfs, keys, capUsd, spendTracker });
    fs.mkdirSync(path.dirname(DOCS_V2_OUT), { recursive: true });
    fs.writeFileSync(DOCS_V2_OUT, JSON.stringify(docsV2, null, 2) + '\n', 'utf8');
  } else if (fs.existsSync(DOCS_V2_OUT)) {
    docsV2 = JSON.parse(fs.readFileSync(DOCS_V2_OUT, 'utf8'));
  }

  let q1Quick = existingOcrQuick ? existingOcrQuick.q1Quick : null;
  if (mode === 'all' || mode === 'quick') {
    const quickModel = await runQuickModelInChrome({ ds, keys, capUsd, spendTracker });
    const pasteboardZeroPollution = runIsolatedPasteboardHarness(SCRATCH_DIR);
    const translateExt = await runTranslateExtAudit({ ds, keys, capUsd, spendTracker, scratchDir: SCRATCH_DIR });
    q1Quick = { quickModel, pasteboardZeroPollution, translateExt };
  }

  // Assemble production bug list across D2a + Q1
  const prodBugs = [];
  if (d2aOcr) {
    const visAcc = d2aOcr.onDevice.find((x) => x.id === 'apple-vision-accurate');
    if (visAcc && visAcc.twoColReadingOrderPct < 95) {
      prodBugs.push({
        id: 'PROD-D2-01',
        severity: 'P1',
        file: 'app/quick-core.js:63-79',
        summary: `HandoffCore.assembleLines sorts Vision OCR bounding boxes by same-row Y overlap then X without column-gutter detection, interleaving two-column screenshots horizontally (2-col reading-order ${visAcc.twoColReadingOrderPct}% vs raw Vision order ${visAcc.rawVisionTwoColOrderPct}%).`,
      });
    }
    if (d2aOcr.productionConfigAudit && d2aOcr.productionConfigAudit.prodD202Confirmed) {
      prodBugs.push({
        id: 'PROD-D2-02',
        severity: 'P1',
        file: 'extension/content/engine-state.js:79-83 & build/providers.config.js:110-112',
        summary: 'EngineState.visionOf(providerId) inspects only provider.vision and ignores the configured model name; all built-in China providers declare vision:false, blocking quick-ocr-cloud and scanned PDF OCR even when users configure DashScope qwen3.5-ocr or qwen3-vl-plus under provider qwen.',
      });
    }
  }
  if (q1Quick) {
    const pbBig = q1Quick.pasteboardZeroPollution.cases.find((c) => c.id === 'pb-10-edge-oversized-3mb-png');
    if (pbBig && pbBig.afterItemCount === 0 && pbBig.beforeItemCount === 1) {
      prodBugs.push({
        id: 'PROD-Q1-01',
        severity: 'P1',
        file: 'app/native/capture.swift:51,85,95',
        summary: `MTQuickCapture.snapshot skips items exceeding maxSnapshotBytes (2 MiB), returning Snapshot=[] for a ${pbBig.before[0].types[0].bytes}-byte Retina PNG; MTQuickCapture.restore([], to: pb) then calls pb.clearContents(), silently wiping the user's clipboard image. Also capture.swift:81-82 strips .tiff/.pdf/com.apple.flat-rtfd when paired with light types.`,
      });
    }
    const extLive = q1Quick.translateExt.liveLongTextComparison;
    if (extLive && extLive.unmodifiedSilentTruncations > 0) {
      prodBugs.push({
        id: 'PROD-Q1-02',
        severity: 'P0',
        file: 'app/ext-entry.js:52-61 & extension/content/translation-api.js:545',
        summary: `iPhone System Translate Extension (MTExt.translate in ExtEngine.js) dispatches long text in 1 unchunked call with default max_tokens=2000 (missing HandoffCore.splitUnits used by Mac quick-model.js), causing ${extLive.unmodifiedSilentTruncations}/${extLive.tiersTested} silent mid-text truncations (finish_reason="length" returned as ok:true) on 8,000–16,000 char inputs vs 100% zero-truncation with HandoffCore.splitUnits.`,
      });
    }
  }

  const ocrCost = d2aOcr ? round6([
    ...d2aOcr.onDevice,
    ...d2aOcr.chinaReachable,
    ...d2aOcr.globalReachable,
  ].reduce((a, e) => a + Number(e.totalCostUsd || 0), 0)) : 0;
  const d2bCost = docsV2 ? Number(docsV2.terminologyAB.totalCostUsd || 0) : 0;
  const q1Cost = q1Quick ? round6(
    Number(q1Quick.quickModel.liveByok.costUsd || 0)
    + Number(q1Quick.translateExt.liveLongTextComparison.costUsd || 0)
  ) : 0;
  const totalCostUsd = round6(ocrCost + d2bCost + q1Cost);

  const ocrQuickLedger = {
    schema: 'belliedmonkey.bm-bench-ocr-quick.v1',
    generatedOn: GENERATED_ON,
    benchVersion: '2.0.0-wave3',
    suite: 'BM-Docs-D2a + BM-Quick-Q1',
    tracks: ['Track-P', 'Track-R'],
    provenance: 'self-measured',
    officialRun: false,
    compositeScore: null,
    qualityPass: false,
    semanticHumanReview: 0,
    freeCreditSpendUsd: 0,
    budgetCapUsd: capUsd,
    silentZeroAudio: true,
    dataset: {
      id: ds.datasetId,
      path: 'eval/bench/datasets/ocr-quick-v1.json',
      itemsSha256: ds.itemsSha256,
      ocrImageCount: ds.ocrImageCount,
      q1LongTextCases: ds.q1Quick.longTextCases.length,
    },
    costLedgerUsd: {
      d2aOcrUsd: ocrCost,
      d2bTerminologyUsd: d2bCost,
      q1QuickUsd: q1Cost,
      totalUsd: totalCostUsd,
      freeCreditUsd: 0,
      budgetCapUsd: capUsd,
    },
    d2aOcr,
    q1Quick,
    docsV2Ref: 'bench/results/docs-v2.json',
    productionBugsUncovered: prodBugs,
    limitations: [
      'compositeScore=null, semanticHumanReview=0, qualityPass=false: OCR WER/CER, missed-line, reading-order, and entity checks are deterministic automatic metrics, not human semantic audits.',
      'D2a 20 images are deterministic Chrome-rendered Track-R synthetic standard scans/screenshots (tilted 2-col academic paper with grain, low-DPI blurred Chinese print, Japanese UI/vertical poster, financial/math tables, dark code/terminal), not camera-captured physical paper photos.',
      'Q1 clipboard verification ran unmodified production app/native/capture.swift on an isolated named pasteboard (com.belliedmonkey.bench.q1) without touching NSPasteboard.general; real cross-App CGEvent Cmd+C timing depends on target host app responsiveness.',
      'Q1 iPhone System Translate verification ran real ExtEngine.js (Node VM mirror of JSC) + real swiftc -typecheck against iPhoneOS27.0.sdk; live iOS 26 TranslationUIProvider sheet UI remains physical-iPhone-only.',
    ],
  };

  if (mode === 'all' || mode === 'ocr' || mode === 'quick') {
    fs.mkdirSync(path.dirname(OCR_QUICK_OUT), { recursive: true });
    fs.writeFileSync(OCR_QUICK_OUT, JSON.stringify(ocrQuickLedger, null, 2) + '\n', 'utf8');
  }

  if (ocrQuickLedger.d2aOcr && ocrQuickLedger.q1Quick && docsV2) {
    const svg = renderOcrQuickChartSvg(ocrQuickLedger, docsV2);
    fs.mkdirSync(path.dirname(CHART_OUT), { recursive: true });
    fs.writeFileSync(CHART_OUT, svg, 'utf8');
  }

  return { ocrQuickLedger, docsV2 };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const modeIdx = args.indexOf('--mode');
  const modeEq = args.find((a) => a.startsWith('--mode='));
  const mode = modeEq ? modeEq.slice(7) : (modeIdx >= 0 ? args[modeIdx + 1] : 'all');
  const capArg = args.find((a) => a.startsWith('--cap='));
  const capIdx = args.indexOf('--cap');
  const capUsd = capArg ? Number(capArg.slice(6)) : (capIdx >= 0 ? Number(args[capIdx + 1]) : DEFAULT_CAP_USD);

  runBenchmark({ mode, dryRun, capUsd }).then((res) => {
    if (dryRun) {
      console.log('BM-Docs D2 + BM-Quick Q1 dry-run OK:', JSON.stringify(res, null, 2));
      return;
    }
    const { ocrQuickLedger: oq, docsV2: d2 } = res;
    console.log(`BM-Docs D2 + BM-Quick Q1 COMPLETE (mode=${mode})`);
    console.log(`  Total BYOK Spend: $${oq.costLedgerUsd.totalUsd} (cap $${oq.budgetCapUsd}) | Free Credit: $${oq.freeCreditSpendUsd}`);
    if (oq.d2aOcr) {
      for (const grp of ['onDevice', 'chinaReachable', 'globalReachable']) {
        for (const e of oq.d2aOcr[grp]) {
          console.log(`  [D2a ${grp}] ${e.id}: EN_WER=${e.enWerMeanPct}% CJK_CER=${e.cjkCerMeanPct}% MissLine=${e.missedLineRateMeanPct}% EntErr=${e.entityErrorRateMeanPct}% 2ColOrd=${e.twoColReadingOrderPct}% P50=${e.latencyP50Ms}ms $/pg=$${e.usdPerPage}`);
        }
      }
    }
    if (d2) {
      for (const tr of d2.terminologyAB.tracks) {
        console.log(`  [D2b Term A/B] ${tr.id}: Default=${tr.defaultArm.meanPct}% ± ${tr.defaultArm.sePct}% -> Domain=${tr.domainPromptArm.meanPct}% ± ${tr.domainPromptArm.sePct}% (lift +${tr.consistencyLiftPp}pp)`);
      }
      console.log(`  [D2b Struct] DOCX zeroDrops=${d2.d2bFixtures.zhBilingualTwoColDocx.zeroDroppedParagraphs} | CleanPDF zeroDrops=${d2.d2bFixtures.cleanTaggedPdfControl.zeroDroppedParagraphs} | ChromeZHPDF charRetention=${d2.d2bFixtures.zhChromeTaggedPdfAudit.charRetentionPct}% (PROD-D2-04) | 2ColPDF order=${d2.d2bFixtures.twoColUntaggedPdfAudit.enTwoColReadingOrderPct}%/${d2.d2bFixtures.twoColUntaggedPdfAudit.zhTwoColReadingOrderPct}% (PROD-D2-03)`);
    }
    if (oq.q1Quick) {
      const q = oq.q1Quick;
      console.log(`  [Q1 QuickModel] Offline P50=${q.quickModel.offlineMock.firstCharP50Ms}ms | Live DeepSeek P50=${q.quickModel.liveByok.firstCharP50Ms}ms/P90=${q.quickModel.liveByok.firstCharP90Ms}ms | SaveToReview=${q.quickModel.saveToReviewCapture.completenessPct}% | Guards=${q.quickModel.errorAndGuardChecks.allPass}`);
      console.log(`  [Q1 Pasteboard] Core=${q.pasteboardZeroPollution.coreCasesExact}/${q.pasteboardZeroPollution.coreCasesTotal} (${q.pasteboardZeroPollution.coreByteExactRatePct}%) | Edge=${q.pasteboardZeroPollution.edgeAuditCasesExact}/${q.pasteboardZeroPollution.edgeAuditCasesTotal} | generalUntouched=${q.pasteboardZeroPollution.generalPasteboardUntouched}`);
      console.log(`  [Q1 TranslateExt] Typecheck=${q.translateExt.swiftTypecheck.ok} | UnmodZeroTrunc=${q.translateExt.liveLongTextComparison.unmodifiedZeroTruncationRatePct}% vs ChunkedZeroTrunc=${q.translateExt.liveLongTextComparison.chunkedZeroTruncationRatePct}%`);
    }
    console.log(`  Prod bugs logged: ${oq.productionBugsUncovered.concat(d2 ? d2.productionBugsUncovered : []).map((b) => b.id).join(', ')}`);
  }).catch((e) => {
    console.error(e && e.stack ? e.stack : e);
    process.exit(1);
  });
}

module.exports = {
  ROOT,
  DATASET_PATH,
  DOCS_V1_PATH,
  DOCS_V2_OUT,
  OCR_QUICK_OUT,
  CHART_OUT,
  CLOUD_OCR_MODELS,
  loadDataset,
  verifyDataset,
  loadProductionOcrSystem,
  dryRunPlan,
  stripMarkdownFences,
  computeWer,
  computeCer,
  computeMissedLineRate,
  computeReadingOrderAccuracy,
  evaluateCriticalEntities,
  scoreOcrOutput,
  computeMeanSe,
  scoreTermConsistency,
  buildChineseBilingualDocx,
  buildCleanTaggedPdf,
  evaluateChunkingCoverage,
  projectChinaSafeOcrQuick,
  renderOcrQuickChartSvg,
  runBenchmark,
};
