#!/usr/bin/env node
'use strict';
// eval/bench/report/export-site-data.js — Deterministic Dual-Site BM-Bench Data Exporter (BEL-385)
//
// Reads machine-checked bench/results/* + build/*.config.js ledgers and emits two
// deterministic website JSON bundles:
//   1. bench/results/site/bm-bench-global.json  (complete international data for belliedmonkey.cc/benchmarks)
//   2. bench/results/site/bm-bench-china.json   (strictly China-compliant subset for belliedmonkey.com/benchmarks)
//
// Usage:
//   node eval/bench/report/export-site-data.js          # generate & write both JSON bundles
//   node eval/bench/report/export-site-data.js --check  # verify files on disk match fresh output byte-for-byte

const fs = require('fs');
const path = require('path');
const { checkTextHygiene } = require('../validate.js');
const { summarizePerfLedger } = require('./build-scorecards.js');

const ROOT = path.resolve(__dirname, '..', '..', '..');

const CHINA_FORBIDDEN_BRAND_RE = /ChatGPT|OpenAI|Claude|Anthropic|Google|Gemini|OpenRouter|api\.openai|api\.anthropic/i;
const CHINA_FORBIDDEN_HOST_RE = /\.supabase\.co|api\.x\.ai|sentry\.io|grok-stt|maas\.qwencloudapi\.com/i;

const CHINA_ALLOWED_HOSTS = new Set([
  'api.deepseek.com',
  'dashscope.aliyuncs.com',
  'open.bigmodel.cn',
  'api.moonshot.cn',
  'ark.cn-beijing.volces.com',
]);

const CHINA_ALLOWED_PROVIDERS = new Set(['deepseek', 'qwen', 'qwen_mt', 'qwen_tts', 'qianwen', 'glm', 'kimi', 'ark']);
const CHINA_ALLOWED_REJECTIONS = new Set(['hy-mt2-1.8b', 'apple-translation-lowlatency']);
const CHINA_ALLOWED_H2H = new Set(['bel91-gemba', 'bel256-human', 'bel31-apple']);

function assertChinaCompliant(serializedJson, label = 'bm-bench-china.json') {
  const brandMatch = serializedJson.match(CHINA_FORBIDDEN_BRAND_RE);
  if (brandMatch) {
    const idx = brandMatch.index || 0;
    const excerpt = serializedJson.slice(Math.max(0, idx - 40), idx + 60).replace(/\s+/g, ' ');
    throw new Error(`CHINA_COMPLIANCE_VIOLATION (${label}): forbidden foreign brand/host "${brandMatch[0]}" near "...${excerpt}..."`);
  }
  const hostMatch = serializedJson.match(CHINA_FORBIDDEN_HOST_RE);
  if (hostMatch) {
    const idx = hostMatch.index || 0;
    const excerpt = serializedJson.slice(Math.max(0, idx - 40), idx + 60).replace(/\s+/g, ' ');
    throw new Error(`CHINA_COMPLIANCE_VIOLATION (${label}): forbidden non-CN infrastructure "${hostMatch[0]}" near "...${excerpt}..."`);
  }
  const hygiene = checkTextHygiene(serializedJson, label);
  if (hygiene.length) {
    throw new Error(`HYGIENE_VIOLATION (${label}): ${hygiene.join('; ')}`);
  }
  return true;
}

function assertGlobalHygiene(serializedJson, label = 'bm-bench-global.json') {
  const hygiene = checkTextHygiene(serializedJson, label);
  if (hygiene.length) {
    throw new Error(`HYGIENE_VIOLATION (${label}): ${hygiene.join('; ')}`);
  }
  return true;
}

function readJson(absPath) {
  return JSON.parse(fs.readFileSync(absPath, 'utf8'));
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function summarizePerfRows(rows, { includeWhy = false } = {}) {
  const hosts = new Set();
  const verdicts = { adopted: 0, rejected: 0, reachable: 0, inferred: 0, unreachable: 0 };
  const thinkingWins = [];
  const entries = [];

  for (const row of rows) {
    hosts.add(row.host);
    if (Object.prototype.hasOwnProperty.call(verdicts, row.verdict)) {
      verdicts[row.verdict] += 1;
    }
    const baselineMs = row.baseline && typeof row.baseline.ms === 'number' ? row.baseline.ms : null;
    const baselineThink = row.baseline && row.baseline.thinkTokens !== undefined ? row.baseline.thinkTokens : null;
    let tunedMs = null;
    let tunedThink = null;
    let speedup = null;
    if (row.verdict === 'adopted' && Array.isArray(row.tried)) {
      const matched = row.tried.find((t) => JSON.stringify(t.params) === JSON.stringify(row.adopted))
        || row.tried.find((t) => typeof t.ms === 'number' && t.ms > 0);
      if (matched && typeof matched.ms === 'number' && matched.ms > 0) {
        tunedMs = matched.ms;
        tunedThink = matched.thinkTokens !== undefined ? matched.thinkTokens : null;
        if (baselineMs && baselineMs > 0) speedup = round2(baselineMs / tunedMs);
        if (baselineMs && baselineMs > tunedMs * 1.8) {
          thinkingWins.push({
            host: row.host,
            model: row.model,
            date: row.date,
            baselineMs,
            tunedMs,
            baselineThink,
            tunedThink,
            starved: Boolean(row.baseline && row.baseline.outChars === 0 && row.baseline.finish === 'length'),
            timeout: baselineMs >= 100000,
            speedup,
          });
        }
      }
    }
    const entry = {
      host: row.host,
      model: row.model,
      date: row.date,
      verdict: row.verdict,
      baselineMs,
      tunedMs,
      baselineThinkTokens: baselineThink,
      tunedThinkTokens: tunedThink,
      speedup,
      adoptedParams: row.adopted || null,
    };
    if (includeWhy && row.why) entry.why = row.why;
    entries.push(entry);
  }

  thinkingWins.sort((a, b) => b.baselineMs - a.baselineMs);
  return {
    totalRows: rows.length,
    hostCount: hosts.size,
    hosts: [...hosts].sort(),
    verdicts,
    thinkingWins,
    entries,
  };
}

function shapeMtModel(m) {
  return {
    id: m.id,
    label: m.label,
    provider: m.provider,
    platform: m.platform,
    model: m.model,
    role: m.role,
    flavor: m.flavor,
    format: m.format,
    capsRow: m.capsRow,
    callsTotal: m.callsTotal,
    callsOk: m.callsOk,
    formatComplianceRate: m.formatComplianceRate,
    overall: m.overall,
    byContract: m.byContract,
    latencyMs: m.latencyMs,
    cost: m.cost,
    deterministicChecks: m.deterministicChecks,
    judgeAgreement: m.judgeAgreement,
  };
}

function shapeNonFleursModel(m) {
  return {
    id: m.id,
    label: m.label,
    provider: m.provider,
    model: m.model,
    callsTotal: m.callsTotal,
    callsOk: m.callsOk,
    formatOkPct: m.formatOkPct,
    acceptedCorrectionPct: m.acceptedCorrectionPct,
    overall: m.overall,
    byDirection: m.byDirection,
    bySourceGroup: m.bySourceGroup,
    phase1Comparison: m.phase1Comparison,
    entityCheck: m.entityCheck,
    judgeAgreementPct: m.judgeAgreementPct,
    latencyMs: m.latencyMs,
    thinkingTokensTotal: m.thinkingTokensTotal,
    cost: m.cost,
  };
}

function shapeTtsChannel(c) {
  return {
    id: c.id,
    registryId: c.registryId,
    label: c.label,
    provider: c.provider,
    format: c.format,
    model: c.model,
    url: c.url,
    callsTotal: c.callsTotal,
    callsOk: c.callsOk,
    successRatePct: c.successRatePct,
    containerValidCount: c.containerValidCount,
    declaredContentTypes: c.declaredContentTypes,
    sniffedContainerTypes: c.sniffedContainerTypes,
    declaredTypeMismatchObserved: c.declaredTypeMismatchObserved,
    ttfaMs: c.ttfaMs,
    totalLatencyMs: c.totalLatencyMs,
    avgAudioBytes: c.avgAudioBytes,
    avgWavDurationSec: c.avgWavDurationSec,
    costUsd: c.costUsd,
    costSource: c.costSource,
    byLang: c.byLang,
    note: c.note,
  };
}

function shapeTtsConfigEngine(e) {
  return {
    id: e.id,
    type: e.type,
    flavors: e.flavors,
    needsKey: e.needsKey,
    defaultEndpoint: e.defaultEndpoint,
    defaultModel: e.defaultModel,
    voiceCount: Array.isArray(e.voices) ? e.voices.length : null,
    voices: Array.isArray(e.voices) ? e.voices.slice(0, 24) : null,
    returnsAudio: e.returnsAudio,
    label: e.label,
  };
}

function sanitizeChinaPickWhy(pick) {
  if (!CHINA_FORBIDDEN_BRAND_RE.test(pick.why || '') && !CHINA_FORBIDDEN_HOST_RE.test(pick.why || '')) {
    return pick.why;
  }
  if (pick.platform === 'deepseek' && pick.axis === 'fast') {
    return '对话·实时听译「修正 + 翻译」单次调用（T:/X: 两行契约）实测：Mac p50 112ms / p90 180ms，标签合规 100%，本机转写修正后 zh CER 12.7% → 6.2%（有声书）、17.8% → 10.0%（对话），en WER 2.7% → 1.9%；真机 iPhone 14 Pro 家用 Wi-Fi p50 811–941ms，快于 DashScope qwen3.8-flash（960ms）、qwen-plus（1125ms）、豆包（1842ms）与 glm-4-flash（2732ms）。';
  }
  return `${pick.model} (${pick.host}) — basis: ${pick.basis}`;
}

function loadInputs(rootDir = ROOT) {
  const pkgVersion = readJson(path.join(rootDir, 'package.json')).version;
  const ledger = readJson(path.join(rootDir, 'bench', 'results', `v${pkgVersion}.json`));
  const modelMt = readJson(path.join(rootDir, 'bench', 'results', 'models', 'model-mt-v1.json'));
  const modelNonFleurs = readJson(path.join(rootDir, 'bench', 'results', 'models', 'model-mt-nonfleurs-v1.json'));
  const modelTts = readJson(path.join(rootDir, 'bench', 'results', 'models', 'model-tts-v1.json'));
  const web = readJson(path.join(rootDir, 'bench', 'results', 'web-v1.json'));
  const docs = readJson(path.join(rootDir, 'bench', 'results', 'docs-v1.json'));
  const perfLedger = require(path.join(rootDir, 'build', 'perf-ledger.config.js'));
  const recommend = require(path.join(rootDir, 'build', 'recommend.config.js'));
  const ttsConfig = require(path.join(rootDir, 'build', 'tts.config.js'));
  const perfSummary = summarizePerfLedger(rootDir);
  return {
    pkgVersion,
    ledger,
    modelMt,
    modelNonFleurs,
    modelTts,
    web,
    docs,
    perfLedger,
    recommend,
    ttsConfig,
    perfSummary,
  };
}

function buildGlobalBundle(inputs) {
  const {
    ledger,
    modelMt,
    modelNonFleurs,
    modelTts,
    web,
    docs,
    perfLedger,
    recommend,
    ttsConfig,
  } = inputs;

  return {
    schema: 'belliedmonkey.bm-bench-site.v1',
    flavor: 'global',
    siteHost: 'belliedmonkey.cc',
    appVersion: ledger.appVersion,
    benchVersion: ledger.benchVersion,
    generatedOn: ledger.generatedOn,
    compositeScore: null,
    provenance: {
      defaultProvenance: 'self-measured',
      freeCreditSpendUsd: 0,
      m2HumanAuditCount: modelMt.semanticHumanReview,
      m2HumanReviewProvenance: modelMt.humanReviewProvenance || 'draft-derived-human-approved',
      m2HumanCalibration: modelMt.humanCalibration || null,
      m2bAsrSource: modelNonFleurs.asrSource,
      m2bSemanticHumanReview: modelNonFleurs.semanticHumanReview,
      mosHumanReview: modelTts.mosHumanReview,
      webSemanticHumanReview: web.semanticHumanReview,
      docsSemanticHumanReview: docs.semanticHumanReview,
      realUserFailureSamples: 0,
      totalHumanAuditCount: ledger.suites['BM-Model'].humanAuditCount,
    },
    tracks: ledger.tracks,
    highlights: ledger.highlights,
    suites: ledger.suites,
    perfLedger: summarizePerfRows(perfLedger, { includeWhy: true }),
    mtPareto: {
      datasetId: modelMt.datasetId,
      datasetVersion: modelMt.datasetVersion,
      datasetItemsSha256: modelMt.datasetItemsSha256,
      repeatsPerItem: modelMt.repeatsPerItem,
      judges: modelMt.judges,
      judgePromptVersion: modelMt.judgePromptVersion,
      judgePromptSkeletonSha256: modelMt.judgePromptSkeletonSha256,
      semanticHumanReview: modelMt.semanticHumanReview,
      humanReviewProvenance: modelMt.humanReviewProvenance,
      humanCalibration: modelMt.humanCalibration,
      freeCreditSpendUsd: modelMt.freeCreditSpendUsd,
      costLedgerUsd: modelMt.costLedgerUsd,
      models: modelMt.models.map(shapeMtModel),
      probedUnavailable: modelMt.probedUnavailable,
      limitations: modelMt.limitations,
    },
    nonFleursControl: {
      dataset: modelNonFleurs.dataset,
      asrSource: modelNonFleurs.asrSource,
      semanticHumanReview: modelNonFleurs.semanticHumanReview,
      freeCreditSpendUsd: modelNonFleurs.freeCreditSpendUsd,
      protocol: modelNonFleurs.protocol,
      costLedgerUsd: modelNonFleurs.costLedgerUsd,
      hypothesisResult: modelNonFleurs.hypothesisResult,
      models: modelNonFleurs.models.map(shapeNonFleursModel),
    },
    tts: {
      mosHumanReview: modelTts.mosHumanReview,
      freeCreditSpendUsd: modelTts.freeCreditSpendUsd,
      protocol: modelTts.protocol,
      costLedgerUsd: modelTts.costLedgerUsd,
      channels: modelTts.channels.map(shapeTtsChannel),
      probedUnavailable: modelTts.probedUnavailable,
      engines: ttsConfig.filter((e) => e.flavors.includes('global') && !e.grantOnly).map(shapeTtsConfigEngine),
      limitations: modelTts.limitations,
    },
    web: {
      dataset: web.dataset,
      layoutGate: web.layoutGate,
      productionConstants: web.productionConstants,
      summary: web.summary,
      costUsd: web.costUsd,
      freeCreditSpendUsd: web.freeCreditSpendUsd,
      semanticHumanReview: web.semanticHumanReview,
      limitations: web.limitations,
    },
    docs: {
      frozenSet: docs.frozenSet,
      extraction: {
        allLiveAnchorsMatch: docs.extraction.allLiveAnchorsMatch,
        allUnitCountsMatch: docs.extraction.allUnitCountsMatch,
        totalExtractedUnits: docs.extraction.totalExtractedUnits,
        documents: docs.extraction.documents.map((d) => ({
          id: d.id,
          format: d.format,
          sha256: d.sha256,
          bytes: d.bytes,
          extractMs: d.extractMs,
          anchorMatch: d.anchorMatch,
          unitCount: d.unitCount,
          unitCountParity: d.unitCountParity,
          structure: d.structure,
        })),
        sourceUnavailable: docs.extraction.sourceUnavailable,
      },
      translationPass: {
        modelId: docs.translationPass.modelId,
        provider: docs.translationPass.provider,
        contract: docs.translationPass.contract,
        targetLang: docs.translationPass.targetLang,
        sampleCount: docs.translationPass.sampleCount,
        translatedOkCount: docs.translationPass.translatedOkCount,
        unitCountParityPct: docs.translationPass.unitCountParityPct,
        zeroDroppedUnits: docs.translationPass.zeroDroppedUnits,
        tableCellTotal: docs.translationPass.tableCellTotal,
        tableCellAlignedCount: docs.translationPass.tableCellAlignedCount,
        tableCellAlignmentPct: docs.translationPass.tableCellAlignmentPct,
        listItemTotal: docs.translationPass.listItemTotal,
        listMarkerPreservedCount: docs.translationPass.listMarkerPreservedCount,
        listMarkerPreservationPct: docs.translationPass.listMarkerPreservationPct,
        entityCheckNoFailCount: docs.translationPass.entityCheckNoFailCount,
        entityCheckNoFailPct: docs.translationPass.entityCheckNoFailPct,
        entityCheckStrictOkCount: docs.translationPass.entityCheckStrictOkCount,
        entityCheckStrictOkPct: docs.translationPass.entityCheckStrictOkPct,
        latencyP50Ms: docs.translationPass.latencyP50Ms,
        latencyP90Ms: docs.translationPass.latencyP90Ms,
        costUsd: docs.translationPass.costUsd,
      },
      semanticHumanReview: docs.semanticHumanReview,
      qualityPass: docs.qualityPass,
      freeCreditSpendUsd: docs.freeCreditSpendUsd,
    },
    recommendations: {
      axes: recommend.AXES,
      picks: recommend.PICKS,
    },
    headToHeadRejections: ledger.headToHeadRejections,
    rejectedModels: ledger.rejectedModels,
  };
}

function buildChinaBundle(inputs) {
  const {
    ledger,
    modelMt,
    modelNonFleurs,
    modelTts,
    web,
    docs,
    perfLedger,
    recommend,
    ttsConfig,
  } = inputs;

  const chinaPerfRows = perfLedger.filter((r) => CHINA_ALLOWED_HOSTS.has(r.host));
  const chinaPerfSummary = summarizePerfRows(chinaPerfRows, { includeWhy: false });

  const chinaMtModels = modelMt.models
    .filter((m) => CHINA_ALLOWED_PROVIDERS.has(m.provider) && (m.flavor === 'china' || m.flavor === 'both'))
    .map(shapeMtModel);

  const chinaMtUnavailable = (modelMt.probedUnavailable || [])
    .filter((u) => CHINA_ALLOWED_PROVIDERS.has(u.provider) && CHINA_ALLOWED_HOSTS.has(new URL(u.url).hostname));

  const chinaNfModels = modelNonFleurs.models
    .filter((m) => CHINA_ALLOWED_PROVIDERS.has(m.provider))
    .map(shapeNonFleursModel);

  const chinaTtsChannels = modelTts.channels
    .filter((c) => CHINA_ALLOWED_PROVIDERS.has(c.provider) && CHINA_ALLOWED_HOSTS.has(new URL(c.url).hostname))
    .map(shapeTtsChannel);

  const chinaTtsEngines = ttsConfig
    .filter((e) => e.flavors.includes('china') && !e.grantOnly)
    .map(shapeTtsConfigEngine);

  const chinaPicks = recommend.PICKS
    .filter((p) => CHINA_ALLOWED_HOSTS.has(p.host) && CHINA_ALLOWED_PROVIDERS.has(p.platform))
    .map((p) => ({
      platform: p.platform,
      host: p.host,
      capability: p.capability,
      axis: p.axis,
      model: p.model,
      basis: p.basis,
      why: sanitizeChinaPickWhy(p),
    }));

  const chinaSuites = {
    'BM-Model': {
      title: '国内直连模型与实时端点实测',
      status: ledger.suites['BM-Model'].status,
      tracks: ledger.suites['BM-Model'].tracks,
      provenance: ledger.suites['BM-Model'].provenance,
      measuredDate: ledger.suites['BM-Model'].measuredDate,
      humanAuditCount: ledger.suites['BM-Model'].humanAuditCount,
      summary: `${chinaPerfSummary.totalRows} 组境内直连端点探针（${chinaPerfSummary.hostCount} 家境内 Host：DeepSeek / 通义百炼 DashScope / 智谱 BigModel / 月之暗面 Moonshot / 火山引擎 Ark）；M2 境内 4 款主力模型应用契约实测（deepseek-v4-flash 网页段 P_PAGE 98.1% @ 979ms、流式分句 P_SEG 100%；qwen3.8-max P_PAGE 96.3%、entity-check 失误 2.8%；qwen3.8-flash P_PAGE 96.3%、约 $0.0011/万字；qwen-plus 综合 76.9%）；M2b 非 FLEURS 同音噪声对照（deepseek-v4-flash 100.0% @ 692ms、qwen3.8-max 100.0% @ 2193ms、qwen-plus 83.3%）；M4 语音合成实测发现 DashScope 旧版 qwen-tts 返回 HTTP 404，已切换并实测验证 qwen3-tts-flash 13/13 音色 HTTP 200。`,
      limitations: [
        'M2 语义人工复核 semanticHumanReview=40（口径 draft-derived-human-approved：40 条盲评草稿经负责人终裁，双评委一致率 90.0%，配合 entity-check.js 缺陷召回率 87.5%）。',
        'M2b 非 FLEURS 对照采用合成同音噪声（asrSource=synthetic-sa-homophone-noise，semanticHumanReview=0），存在天花板效应；真实非 FLEURS 音频录测排入后续阶段。',
        'M4 语音合成实测覆盖首字延迟（TTFA）、容器解码与 13 个音色可用性，mosHumanReview=0（听感 MOS 盲听待补）。',
      ],
    },
    'BM-Realtime': {
      title: ledger.suites['BM-Realtime'].title,
      status: ledger.suites['BM-Realtime'].status,
      tracks: ledger.suites['BM-Realtime'].tracks,
      provenance: ledger.suites['BM-Realtime'].provenance,
      measuredDate: ledger.suites['BM-Realtime'].measuredDate,
      humanAuditCount: ledger.suites['BM-Realtime'].humanAuditCount,
      summary: ledger.suites['BM-Realtime'].summary,
      metrics: ledger.suites['BM-Realtime'].metrics,
      limitations: ledger.suites['BM-Realtime'].limitations,
    },
    'BM-Web': {
      title: ledger.suites['BM-Web'].title,
      status: ledger.suites['BM-Web'].status,
      tracks: ledger.suites['BM-Web'].tracks,
      provenance: ledger.suites['BM-Web'].provenance,
      measuredDate: ledger.suites['BM-Web'].measuredDate,
      humanAuditCount: ledger.suites['BM-Web'].humanAuditCount,
      summary: ledger.suites['BM-Web'].summary,
      metrics: ledger.suites['BM-Web'].metrics,
      limitations: ledger.suites['BM-Web'].limitations,
    },
    'BM-Docs': {
      title: ledger.suites['BM-Docs'].title,
      status: ledger.suites['BM-Docs'].status,
      tracks: ledger.suites['BM-Docs'].tracks,
      provenance: ledger.suites['BM-Docs'].provenance,
      measuredDate: ledger.suites['BM-Docs'].measuredDate,
      humanAuditCount: ledger.suites['BM-Docs'].humanAuditCount,
      summary: ledger.suites['BM-Docs'].summary,
      metrics: ledger.suites['BM-Docs'].metrics,
      limitations: ledger.suites['BM-Docs'].limitations,
    },
    'BM-UX': {
      title: ledger.suites['BM-UX'].title,
      status: ledger.suites['BM-UX'].status,
      tracks: ledger.suites['BM-UX'].tracks,
      provenance: ledger.suites['BM-UX'].provenance,
      measuredDate: ledger.suites['BM-UX'].measuredDate,
      humanAuditCount: ledger.suites['BM-UX'].humanAuditCount,
      summary: ledger.suites['BM-UX'].summary,
      metrics: ledger.suites['BM-UX'].metrics,
      limitations: ledger.suites['BM-UX'].limitations,
    },
  };

  return {
    schema: 'belliedmonkey.bm-bench-site.v1',
    flavor: 'china',
    siteHost: 'belliedmonkey.com',
    appVersion: ledger.appVersion,
    benchVersion: ledger.benchVersion,
    generatedOn: ledger.generatedOn,
    compositeScore: null,
    provenance: {
      defaultProvenance: 'self-measured',
      freeCreditSpendUsd: 0,
      m2HumanAuditCount: modelMt.semanticHumanReview,
      m2HumanReviewProvenance: modelMt.humanReviewProvenance || 'draft-derived-human-approved',
      m2HumanCalibrationAgreePct: modelMt.humanCalibration ? modelMt.humanCalibration.dualAgreeRatePct : null,
      m2HumanCalibrationDefectRecall: modelMt.humanCalibration ? modelMt.humanCalibration.dualOrEntityDefectTpr : null,
      m2bAsrSource: modelNonFleurs.asrSource,
      m2bSemanticHumanReview: modelNonFleurs.semanticHumanReview,
      mosHumanReview: modelTts.mosHumanReview,
      webSemanticHumanReview: web.semanticHumanReview,
      docsSemanticHumanReview: docs.semanticHumanReview,
      realUserFailureSamples: 0,
      totalHumanAuditCount: ledger.suites['BM-Model'].humanAuditCount,
    },
    tracks: ledger.tracks,
    highlights: ledger.highlights,
    suites: chinaSuites,
    perfLedger: chinaPerfSummary,
    mtPareto: {
      datasetId: modelMt.datasetId,
      datasetVersion: modelMt.datasetVersion,
      datasetItemsSha256: modelMt.datasetItemsSha256,
      repeatsPerItem: modelMt.repeatsPerItem,
      judgeProtocol: 'dual-blind-judge-calibrated-unified-v1',
      judgePromptVersion: modelMt.judgePromptVersion,
      judgePromptSkeletonSha256: modelMt.judgePromptSkeletonSha256,
      semanticHumanReview: modelMt.semanticHumanReview,
      humanReviewProvenance: modelMt.humanReviewProvenance,
      freeCreditSpendUsd: modelMt.freeCreditSpendUsd,
      models: chinaMtModels,
      probedUnavailable: chinaMtUnavailable,
      limitations: [
        '双盲评委 + 确定性 entity-check.js 经 40 条盲审标定（semanticHumanReview=40，draft-derived-human-approved：36/40 = 90.0% 一致率，配合 entity-check.js 缺陷召回率 14/16 = 87.5%）。',
        '境内直连模型（DeepSeek / DashScope 通义千问）按公开目录价结合真实 token 计数折算成本。',
        '所有延迟读数测自单台 macOS 住宅宽带主机（2026-12-16），反映实测单点网络路由而非全国多线平均。',
      ],
    },
    nonFleursControl: {
      dataset: modelNonFleurs.dataset,
      asrSource: modelNonFleurs.asrSource,
      semanticHumanReview: modelNonFleurs.semanticHumanReview,
      freeCreditSpendUsd: modelNonFleurs.freeCreditSpendUsd,
      protocol: {
        contract: modelNonFleurs.protocol.contract,
        repeatsPerItem: modelNonFleurs.protocol.repeatsPerItem,
        modelsEvaluatedChinaDirect: chinaNfModels.length,
        judgePromptVersion: modelNonFleurs.protocol.judgePromptVersion,
        judgePromptSkeletonSha256: modelNonFleurs.protocol.judgePromptSkeletonSha256,
      },
      summary: '12 条零 FLEURS/ASCEND 非公开重叠 P_CORRECT 同音噪声样本（asrSource=synthetic-sa-homophone-noise，N=2，semanticHumanReview=0）：deepseek-v4-flash（100.0%，P50 692ms）与 dashscope-qwen3.8-max（100.0%，P50 2,193ms）并列满分，qwen-plus 为 83.3%。',
      models: chinaNfModels,
    },
    tts: {
      mosHumanReview: modelTts.mosHumanReview,
      freeCreditSpendUsd: modelTts.freeCreditSpendUsd,
      protocol: modelTts.protocol,
      channels: chinaTtsChannels,
      engines: chinaTtsEngines,
      limitations: [
        'mosHumanReview=0：M4 实测覆盖连通性、首字延迟（TTFA）、总耗时与 24kHz WAV 容器解码完整性，不含人工听感 MOS 盲评。',
        'DashScope 境内原默认 qwen-tts 于 2026-12-16 实测返回 HTTP 404，已切换为 qwen3-tts-flash 并实测 13/13 音色全部 HTTP 200。',
      ],
    },
    web: {
      dataset: web.dataset,
      layoutGate: web.layoutGate,
      productionConstants: web.productionConstants,
      summary: web.summary,
      costUsd: web.costUsd,
      freeCreditSpendUsd: web.freeCreditSpendUsd,
      semanticHumanReview: web.semanticHumanReview,
      limitations: web.limitations,
    },
    docs: {
      frozenSet: docs.frozenSet,
      extraction: {
        allLiveAnchorsMatch: docs.extraction.allLiveAnchorsMatch,
        allUnitCountsMatch: docs.extraction.allUnitCountsMatch,
        totalExtractedUnits: docs.extraction.totalExtractedUnits,
        documents: docs.extraction.documents.map((d) => ({
          id: d.id,
          format: d.format,
          sha256: d.sha256,
          bytes: d.bytes,
          extractMs: d.extractMs,
          anchorMatch: d.anchorMatch,
          unitCount: d.unitCount,
          unitCountParity: d.unitCountParity,
          structure: d.structure,
        })),
        sourceUnavailable: docs.extraction.sourceUnavailable,
      },
      translationPass: {
        modelId: docs.translationPass.modelId,
        provider: docs.translationPass.provider,
        contract: docs.translationPass.contract,
        targetLang: docs.translationPass.targetLang,
        sampleCount: docs.translationPass.sampleCount,
        translatedOkCount: docs.translationPass.translatedOkCount,
        unitCountParityPct: docs.translationPass.unitCountParityPct,
        zeroDroppedUnits: docs.translationPass.zeroDroppedUnits,
        tableCellTotal: docs.translationPass.tableCellTotal,
        tableCellAlignedCount: docs.translationPass.tableCellAlignedCount,
        tableCellAlignmentPct: docs.translationPass.tableCellAlignmentPct,
        listItemTotal: docs.translationPass.listItemTotal,
        listMarkerPreservedCount: docs.translationPass.listMarkerPreservedCount,
        listMarkerPreservationPct: docs.translationPass.listMarkerPreservationPct,
        entityCheckNoFailCount: docs.translationPass.entityCheckNoFailCount,
        entityCheckNoFailPct: docs.translationPass.entityCheckNoFailPct,
        entityCheckStrictOkCount: docs.translationPass.entityCheckStrictOkCount,
        entityCheckStrictOkPct: docs.translationPass.entityCheckStrictOkPct,
        latencyP50Ms: docs.translationPass.latencyP50Ms,
        latencyP90Ms: docs.translationPass.latencyP90Ms,
        costUsd: docs.translationPass.costUsd,
      },
      semanticHumanReview: docs.semanticHumanReview,
      qualityPass: docs.qualityPass,
      freeCreditSpendUsd: docs.freeCreditSpendUsd,
    },
    recommendations: {
      axes: recommend.AXES,
      picks: chinaPicks,
    },
    headToHeadRejections: (ledger.headToHeadRejections || []).filter((h) => CHINA_ALLOWED_H2H.has(h.id)),
    rejectedModels: (ledger.rejectedModels || []).filter((r) => CHINA_ALLOWED_REJECTIONS.has(r.slug)),
  };
}

function generateSiteData(rootDir = ROOT) {
  const inputs = loadInputs(rootDir);
  const globalData = buildGlobalBundle(inputs);
  const chinaData = buildChinaBundle(inputs);
  const globalJson = JSON.stringify(globalData, null, 2) + '\n';
  const chinaJson = JSON.stringify(chinaData, null, 2) + '\n';

  assertGlobalHygiene(globalJson, 'bm-bench-global.json');
  assertChinaCompliant(chinaJson, 'bm-bench-china.json');

  return { globalData, chinaData, globalJson, chinaJson };
}

function writeSiteData(rootDir = ROOT) {
  const { globalData, chinaData, globalJson, chinaJson } = generateSiteData(rootDir);
  const outDir = path.join(rootDir, 'bench', 'results', 'site');
  fs.mkdirSync(outDir, { recursive: true });
  const globalPath = path.join(outDir, 'bm-bench-global.json');
  const chinaPath = path.join(outDir, 'bm-bench-china.json');
  fs.writeFileSync(globalPath, globalJson, 'utf8');
  fs.writeFileSync(chinaPath, chinaJson, 'utf8');
  return { globalPath, chinaPath, globalData, chinaData, globalJson, chinaJson };
}

function checkSiteData(rootDir = ROOT) {
  const { globalJson, chinaJson } = generateSiteData(rootDir);
  const outDir = path.join(rootDir, 'bench', 'results', 'site');
  const errors = [];
  for (const [name, expected] of [
    ['bm-bench-global.json', globalJson],
    ['bm-bench-china.json', chinaJson],
  ]) {
    const abs = path.join(outDir, name);
    if (!fs.existsSync(abs)) {
      errors.push(`missing site bundle: bench/results/site/${name} (run npm run bench:site-data)`);
      continue;
    }
    const actual = fs.readFileSync(abs, 'utf8');
    if (name === 'bm-bench-china.json') {
      try { assertChinaCompliant(actual, name); } catch (e) { errors.push(e.message); }
    }
    if (actual !== expected) {
      errors.push(`stale site bundle: bench/results/site/${name} (run npm run bench:site-data)`);
    }
  }
  return errors;
}

function main(argv = process.argv.slice(2), rootDir = ROOT) {
  const isCheck = argv.includes('--check');
  if (isCheck) {
    const errors = checkSiteData(rootDir);
    if (errors.length) {
      for (const e of errors) console.error('✗', e);
      process.exit(1);
    }
    console.log('✓ Site bundles fresh and China-compliant (bench/results/site/bm-bench-{global,china}.json)');
    return;
  }
  const { globalData, chinaData } = writeSiteData(rootDir);
  console.log(`✓ Exported bench/results/site/bm-bench-global.json (${globalData.mtPareto.models.length} MT models, ${globalData.perfLedger.totalRows} probes, ${globalData.tts.channels.length} TTS channels)`);
  console.log(`✓ Exported bench/results/site/bm-bench-china.json (${chinaData.mtPareto.models.length} CN-direct MT models, ${chinaData.perfLedger.totalRows} CN probes, ${chinaData.tts.channels.length} CN TTS channels · China compliance gate PASSED)`);
}

if (require.main === module) {
  main();
}

module.exports = {
  CHINA_FORBIDDEN_BRAND_RE,
  CHINA_FORBIDDEN_HOST_RE,
  CHINA_ALLOWED_HOSTS,
  assertChinaCompliant,
  assertGlobalHygiene,
  generateSiteData,
  writeSiteData,
  checkSiteData,
  main,
};
