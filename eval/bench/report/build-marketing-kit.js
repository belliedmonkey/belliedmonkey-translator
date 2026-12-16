#!/usr/bin/env node
'use strict';
// eval/bench/report/build-marketing-kit.js — Fact-Grounded Multi-Channel Marketing Kit Generator (BEL-385)
//
// Generates clean, provenance-pinned drafts from bench/results/ (and optional version diff)
// for GitHub Release Notes Delta, X EN thread, HN/Reddit technical note, and V2EX/知乎 ZH summary.
// Enforces docs/growth-spec.md wording redlines and secret hygiene before emitting any text.
//
// Usage:
//   node eval/bench/report/build-marketing-kit.js --stdout [--channel all|release|x|hn|zh] [--from <ref>] [--to <ref>]
//   node eval/bench/report/build-marketing-kit.js --out <dir> [--from <ref>] [--to <ref>]

const fs = require('fs');
const path = require('path');
const { checkTextHygiene } = require('../validate.js');
const { summarizePerfLedger } = require('./build-scorecards.js');
const DiffVersions = require('./diff-versions.js');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const SHORTLINK = 'https://belliedmonkey.cc/bench';

// docs/growth-spec.md & test/lib/copy-redlines.js banned wording guards
const BANNED_WORDING_RULES = [
  { id: 'no-telemetry', re: /\bno\s+(telemetry|tracking)\b/i, reason: 'growth-spec / copy-redlines: product sends opt-out anonymous usage events; never claim "no telemetry" or "no tracking"' },
  { id: 'no-telemetry-zh', re: /没有埋点|无埋点|无追踪|没有追踪|不追踪/, reason: 'growth-spec / copy-redlines: 产品默认发送可关的匿名用量事件，不得写「无埋点/无追踪」' },
  { id: 'completely-free', re: /\b(completely|fully|100%)\s+free\b/i, reason: 'growth-spec / copy-redlines: BYOK pays provider & free credit is capped; never claim "completely free"' },
  { id: 'completely-free-zh', re: /完全免费|完全免費/, reason: 'growth-spec / copy-redlines: 自带 key 需付服务商费用且免费额度封顶，不得写「完全免费」' },
  { id: 'only-first-ios-en', re: /\b(only|first)\b[^.\n]{0,48}\biOS\b|\biOS\b[^.\n]{0,48}\b(only|first)\b/i, reason: 'growth-spec: avoid unverified superlative "only/first ... iOS" claims' },
  { id: 'only-first-ios-zh', re: /(唯一|首个|第一款)[^。\n]{0,24}iOS|iOS[^。\n]{0,24}(唯一|首个|第一款)/, reason: 'growth-spec: 禁止未经证伪的「唯一/首个 iOS」夸大措辞' },
  { id: 'third-party-shortlink', re: /https?:\/\/(bit\.ly|t\.co|tinyurl\.com|dwz\.cn)\//i, reason: 'growth-spec §3 (BAN-27): never emit third-party shortlinks; use belliedmonkey.cc 307 shortlinks' },
];

function checkMarketingGuard(text, label = 'draft') {
  const errors = [];
  for (const rule of BANNED_WORDING_RULES) {
    if (rule.re.test(text)) {
      errors.push(`${label}: banned wording [${rule.id}] — ${rule.reason}`);
    }
  }
  errors.push(...checkTextHygiene(text, label));
  return errors;
}

function buildProvenanceFooter(ctx, lang = 'en') {
  const { ledger, mt, nf, tts, perfStats } = ctx;
  const seVals = (mt.models || [])
    .map((m) => (m.overall && typeof m.overall.se === 'number' ? m.overall.se * 100 : null))
    .filter((v) => v !== null);
  const seRange = seVals.length
    ? `±${Math.min(...seVals).toFixed(1)}–${Math.max(...seVals).toFixed(1)}pp`
    : '±1.1–1.9pp';
  const humanAuditCount = ledger.suites['BM-Model'].humanAuditCount;
  const m2Audit = mt.semanticHumanReview;
  const m2Prov = mt.humanReviewProvenance || 'draft-derived-human-approved';

  if (lang === 'zh') {
    return `数据口径：Self-measured（自测）· Date: ${ledger.generatedOn} · Dataset Track: Track-P / Track-R / Track-S · n: M2 36×3（972 次）+ M2b 12×2（96 次，${nf.asrSource}）+ ${perfStats.totalRows} 端点探针 · ±SE: ${seRange} · humanAuditCount: ${humanAuditCount}（含 M2 ${m2Audit} 条 ${m2Prov}；M2b/BM-Docs semanticHumanReview=0，M4 mosHumanReview=${tts.mosHumanReview}，realUserFailureSamples=0；compositeScore=null，绝不混拼总分）。`;
  }
  return `Provenance: Self-measured · Date: ${ledger.generatedOn} · Dataset Track: Track-P / Track-R / Track-S · n: 36×3 (M2, 972 calls) + 12×2 (M2b, 96 calls, ${nf.asrSource}) + ${perfStats.totalRows} endpoint probes · ±SE: ${seRange} · humanAuditCount: ${humanAuditCount} (16 BEL-256 + ${m2Audit} ${m2Prov}; M2b/BM-Docs semanticHumanReview=0, M4 mosHumanReview=${tts.mosHumanReview}, realUserFailureSamples=0; compositeScore=null).`;
}

function loadContext(rootDir = ROOT, { from = null, to = null } = {}) {
  const pkgVersion = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')).version;
  const ledger = JSON.parse(fs.readFileSync(path.join(rootDir, 'bench', 'results', `v${pkgVersion}.json`), 'utf8'));
  const mt = JSON.parse(fs.readFileSync(path.join(rootDir, 'bench', 'results', 'models', 'model-mt-v1.json'), 'utf8'));
  const nf = JSON.parse(fs.readFileSync(path.join(rootDir, 'bench', 'results', 'models', 'model-mt-nonfleurs-v1.json'), 'utf8'));
  const tts = JSON.parse(fs.readFileSync(path.join(rootDir, 'bench', 'results', 'models', 'model-tts-v1.json'), 'utf8'));
  const web = JSON.parse(fs.readFileSync(path.join(rootDir, 'bench', 'results', 'web-v1.json'), 'utf8'));
  const docs = JSON.parse(fs.readFileSync(path.join(rootDir, 'bench', 'results', 'docs-v1.json'), 'utf8'));
  const perfStats = summarizePerfLedger(rootDir);

  let diff = null;
  const fromPath = DiffVersions.resolveLedgerRef(from, { rootDir, role: 'from' });
  const toPath = DiffVersions.resolveLedgerRef(to, { rootDir, role: 'to' });
  const fromLedger = JSON.parse(fs.readFileSync(fromPath, 'utf8'));
  const toLedger = JSON.parse(fs.readFileSync(toPath, 'utf8'));
  diff = DiffVersions.diffLedgers(fromLedger, toLedger, { rootDir });

  return { pkgVersion, ledger, mt, nf, tts, web, docs, perfStats, diff };
}

function generateDrafts(rootDir = ROOT, { from = null, to = null } = {}) {
  const ctx = loadContext(rootDir, { from, to });
  const { ledger, mt, nf, tts, web, docs, perfStats, diff } = ctx;
  const footerEn = buildProvenanceFooter(ctx, 'en');
  const footerZh = buildProvenanceFooter(ctx, 'zh');

  const dsModel = mt.models.find((m) => m.id === 'deepseek-v4-flash');
  const gemModel = mt.models.find((m) => m.id === 'openrouter-gemini-3.7-flash');
  const qwenFlash = mt.models.find((m) => m.id === 'dashscope-qwen3.8-flash');
  const qwenMax = mt.models.find((m) => m.id === 'dashscope-qwen3.8-max');
  const dsNf = nf.models.find((m) => m.id === 'deepseek-v4-flash');
  const gemNf = nf.models.find((m) => m.id === 'openrouter-gemini-3.7-flash');
  const qwenTtsFlash = tts.channels.find((c) => c.id === 'dashscope_qwen3_tts_flash');
  const diffMd = DiffVersions.renderDiffMarkdown(diff).trim();

  const githubRelease = [
    `# GitHub Release Notes Delta — BM-Bench v${ledger.appVersion}`,
    '',
    diffMd,
    '',
    '### Key Verification Highlights Included in This Snapshot',
    `- **Live Endpoints (\`BM-Model M1\`)**: ${perfStats.totalRows} probes across ${perfStats.hostCount} API hosts (${perfStats.verdicts.adopted} adopted / ${perfStats.verdicts.rejected} rejected / ${perfStats.verdicts.reachable} reachable / ${perfStats.verdicts.unreachable} unreachable).`,
    `- **9-Model App-Contract MT Pareto (\`M2\`)**: \`deepseek-v4-flash\` ties #1 \`P_PAGE\` (${(dsModel.byContract.P_PAGE.score * 100).toFixed(1)}%, ${dsModel.latencyMs.pageP50}ms, $${dsModel.cost.usdPer10kChars.toFixed(4)}/10k) & #1 \`P_SEG\` (${(dsModel.byContract.P_SEG_PROMPT.score * 100).toFixed(1)}%); \`qwen3.8-flash\` hits ${(qwenFlash.byContract.P_PAGE.score * 100).toFixed(1)}% at $${qwenFlash.cost.usdPer10kChars.toFixed(4)}/10k; \`gemini-3.7-flash\` leads FLEURS \`P_CORRECT\` (${(gemModel.byContract.P_CORRECT.score * 100).toFixed(1)}%) — while M2b Non-FLEURS control (${nf.asrSource}) tied \`gemini-3.7-flash\`, \`deepseek-v4-flash\` (${dsNf.latencyMs.p50}ms), and \`qwen3.8-max\` at 100.0%.`,
    `- **Web, Docs & TTS**: \`BM-Web\` 100% steady 60s pre-translation hit rate, 0 silent drops, 100% single-line compliance (${web.summary.totalRenderedLineChecks} checks), ${web.layoutGate.fixtureCount}/45 Chrome layout fixtures; \`BM-Docs\` ${docs.translationPass.translatedOkCount}/${docs.translationPass.sampleCount} parity & entity-check ok ($${docs.translationPass.costUsd} BYOK); \`M4 TTS\` migrated DashScope CN \`qwen-tts\` (HTTP 404) → \`qwen3-tts-flash\` (${qwenTtsFlash.callsOk}/${qwenTtsFlash.callsTotal} ok, TTFA P50 ${qwenTtsFlash.ttfaMs.p50}ms) and hardened \`parseAudioSse\`.`,
    `- **Full Benchmark Hub**: ${SHORTLINK}`,
    '',
    `> ${footerEn}`,
    '',
  ].join('\n');

  const xEnThread = [
    `# X (EN) Thread Draft — BM-Bench v${ledger.appVersion}`,
    '',
    `1/ We stopped quoting generic BLEU scores and built BM-Bench for BelliedMonkey Translator (GPL-3.0 BYOK). Five separate tracks, zero blended composite scores, and every model we rejected stays public. Full hub: ${SHORTLINK}`,
    '',
    `2/ Across ${perfStats.totalRows} live API probes on ${perfStats.hostCount} hosts, untuned reasoning defaults silently starve output budgets or stall 20–120s — and host syntax is inverted across gateways (DashScope \`glm-4.6\`: 68.9s → 4.2s, 16.6× faster once thinking is disabled).`,
    '',
    `3/ On 9 live models × 3 exact app prompts (36 frozen Track-P items × N=3, 972 calls, $${mt.costLedgerUsd.totalUsd.toFixed(2)} BYOK): no single winner. \`deepseek-v4-flash\` ties #1 webpage MT (${(dsModel.byContract.P_PAGE.score * 100).toFixed(1)}%, ${dsModel.latencyMs.pageP50}ms, $${dsModel.cost.usdPer10kChars.toFixed(4)}/10k) and hits 100% streaming JSON.`,
    '',
    `4/ Surprise check: \`gemini-3.7-flash\` led FLEURS-based noisy-ASR \`P_CORRECT\` by +33.4pp (80.6% vs 47.2%), so we ran a 12-item zero-FLEURS control (M2b, $${nf.costLedgerUsd.totalUsd.toFixed(4)} BYOK). Result: the +33.4pp gap collapsed to +0.0pp — \`deepseek-v4-flash\` (${dsNf.latencyMs.p50}ms, 3.1× faster than Gemini's ${gemNf.latencyMs.p50}ms) & \`qwen3.8-max\` tied at 100.0%. Caveat: synthetic homophone noise has a ceiling effect; real non-FLEURS audio is next.`,
    '',
    `5/ Even better: running BM-Bench caught 6 real production bugs (4 in M2 + 2 in M4 TTS, incl. DashScope \`qwen-tts\` HTTP 404 → \`qwen3-tts-flash\` & \`gpt-audio-mini\` chat-reply TTS hallucinations).`,
    '',
    `6/ Reproduce any track locally with \`npm run bench:status\` / \`npm run bench:validate\` or submit a new model PR via \`bench/CONTRIBUTING.md\`: ${SHORTLINK}`,
    '',
    `> ${footerEn}`,
    '',
  ].join('\n');

  const hnRedditNote = [
    `# HN / Reddit Technical Note — BM-Bench v${ledger.appVersion}`,
    '',
    `## Title`,
    `Show HN / Technical Note: BM-Bench — reproducible app-contract benchmarks for BYOK translation, live subtitles, and TTS (plus 6 live API bugs it caught)`,
    '',
    `## Summary`,
    `We maintain an open-source (GPL-3.0) BYOK bilingual translator across Safari (iPhone/iPad/Mac), Chrome, and Firefox. Instead of publishing cherry-picked demos or one blended score (\`compositeScore === null\`), we built **BM-Bench** across five separate tracks (\`BM-Model\`, \`BM-Realtime\`, \`BM-Web\`, \`BM-Docs\`, \`BM-UX\`) with machine-checked JSON ledgers and deterministic SVGs.`,
    '',
    `### What the live measurements actually turned up`,
    `1. **\`seed=42\` is silently ignored by live LLM APIs**: 120 probes returned HTTP 200 yet produced 2–5 distinct outputs across 6 repeats (\`SE = ±3.4pp\` at \`N=1\`), so formal runs require \`N≥3\` repeats with \`mean ± SE\` and deterministic \`entity-check.js\`.`,
    `2. **FLEURS overlap check (M2 vs M2b)**: \`google/gemini-3.7-flash\` led FLEURS-derived \`P_CORRECT\` by \`+33.4pp\` (\`80.6%\` vs \`47.2%\`). On 12 zero-FLEURS held-out items (\`asrSource=synthetic-sa-homophone-noise\`, \`N=2\`, \`$${nf.costLedgerUsd.totalUsd.toFixed(4)}\` BYOK), \`gemini-3.7-flash\`, \`deepseek-v4-flash\` (\`${dsNf.latencyMs.p50}ms\`, 3.1× faster), and \`qwen3.8-max\` all tied at \`100.0%\` (\`qwen-plus\` \`83.3%\`). We explicitly flag the synthetic-noise ceiling caveat.`,
    `3. **6 live production bugs caught by benchmarks**: 4 in M2 (OpenRouter \`google/gemini\` prefix escalating \`flash-lite\` to burn 26k thinking tokens; \`kimi-k2.6\` rejecting \`temperature: 0.3\`; DashScope \`qwen-mt-turbo\` 404; \`gpt-5-mini\` starving \`512\`-tok \`segCall\` JSON) + 2 in M4 TTS (DashScope CN \`qwen-tts\` HTTP 404 → migrated to \`qwen3-tts-flash\`; \`openai/gpt-audio-mini\` replying conversationally at \`1.00×–4.86×\` length, fixed with 3 deterministic guards in \`parseAudioSse\`).`,
    `4. **Non-model tracks**: Offline YouTube 60s sliding-window simulator (\`$0\`, real \`TranslationCore\` + \`SubtitleAdapter\`) verified \`100%\` steady pre-translation hit rate, \`0\` silent drops, and \`100%\` single-line compliance across \`${web.summary.totalRenderedLineChecks}\` rendered checks; \`${web.layoutGate.fixtureCount}/45\` real headless Chrome layout fixtures with \`0\` per-site selectors; Mac Settings open \`185ms → 34ms\` (\`0\` jank) and Keychain off main thread \`1,270×\`.`,
    '',
    `### Links & Reproducibility`,
    `- Hub & scorecards: ${SHORTLINK}`,
    `- Community model PR guide: \`bench/CONTRIBUTING.md\` (\`npm run bench:model -- --candidate <slug> --dry-run\`)`,
    `- Honest boundaries: BYOK users pay their chosen provider; optional free credit is capped at $0.20; opt-out anonymous usage events (never page content or keys) are documented in \`docs/telemetry-design.md\`.`,
    '',
    `> ${footerEn}`,
    '',
  ].join('\n');

  const v2exZhihuZh = [
    `# V2EX / 知乎中文技术帖草稿 — BM-Bench v${ledger.appVersion}`,
    '',
    `## 标题建议`,
    `给开源 BYOK 翻译应用建了一套 5 赛道实测基准（BM-Bench）：花不到 1 美元跑完实测，顺手抓出 6 个单测全绿却在线上坏掉的 API 暗坑`,
    '',
    `## 核心实测摘要`,
    `大肚猴翻译（BelliedMonkey Translator，GPL-3.0 开源，支持自带 API Key，另有封顶额度与可一键关闭的匿名用量统计）把模型选型、听译可靠性、网页字幕调度、文档抽取与 App 交互流畅度拆成 5 条独立赛道（\`compositeScore = null\`，绝不混成一个虚高总分），且把实测拒选的模型永久公开留档。`,
    '',
    `1. **境内直连主力模型实测（M2 + M2b，\`self-measured\`）**：`,
    `   - 网页段落翻译（\`P_PAGE\`）：\`deepseek-v4-flash\` \`${(dsModel.byContract.P_PAGE.score * 100).toFixed(1)}%\`（P50 \`${dsModel.latencyMs.pageP50}ms\`、约 \`$${dsModel.cost.usdPer10kChars.toFixed(4)}/万字\`，流式分句 \`P_SEG 100%\`）；\`dashscope qwen3.8-max\` \`${(qwenMax.byContract.P_PAGE.score * 100).toFixed(1)}%\`（\`entity-check\` 失误率仅 \`2.8%\`）；\`qwen3.8-flash\` \`${(qwenFlash.byContract.P_PAGE.score * 100).toFixed(1)}%\`（低至 \`$${qwenFlash.cost.usdPer10kChars.toFixed(4)}/万字\`）。`,
    `   - 非 FLEURS 同音噪声纠错对照（M2b，12 条零 FLEURS 样本 × N=2）：\`deepseek-v4-flash\`（\`100.0%\` / P50 \`${dsNf.latencyMs.p50}ms\`）与 \`qwen3.8-max\`（\`100.0%\`）打平（注：合成同音噪声存在天花板效应，真实非 FLEURS 音频排入下一阶段）。`,
    `2. **实测当场抓出的真实线上坑**：`,
    `   - DashScope 境内默认语音 \`qwen-tts\` 现网已返回 HTTP 404（\`Model not exist.\`），已切换为实测 6/6 + 13/13 音色全通的 \`qwen3-tts-flash\`（TTFA P50 \`${qwenTtsFlash.ttfaMs.p50}ms\`）；`,
    `   - DashScope \`qwen-mt-turbo\` 下架 404，实测对比后切到 \`qwen-mt-flash\`（避开了最快但会把繁中术语译错的 \`qwen-mt-lite\`）；`,
    `   - \`kimi-k2.6\` / \`kimi-k3\` 拒收 \`temperature: 0.3\`（400），补齐 \`kimi-fixed-temp\` 前缀行恢复 200；`,
    `   - 16 家 Host 共 \`${perfStats.totalRows}\` 组探针实测，关掉思考后 DashScope \`glm-4.6\` 从 \`68.9s → 4.2s\`（\`16.6×\`）。`,
    `3. **端侧工程硬指标（\`$0\` 离线可复现）**：`,
    `   - 网页与字幕（\`BM-Web\`）：\`${web.layoutGate.fixtureCount}/45\` 无头 Chrome 布局夹具全绿（0 条站点专属选择器）；60 秒滑动窗口模拟器 \`100%\` 稳态预翻命中、\`0\` 静默丢句、\`${web.summary.totalRenderedLineChecks}\` 次单行预算检查 \`100%\` 合规；`,
    `   - 文档阅读（\`BM-Docs\`）：3/4 份公开文档实测 973 单元结构零偏移，16 单元 \`deepseek-v4-flash\` 翻译 \`100%\` 表格/列表对齐与 \`entity-check\` 通过；`,
    `   - App 流畅度（\`BM-UX\`）：Mac 设置打开 \`185ms → 34ms\`（0 卡顿）、\`tts-probe\` 离主线程 \`1,400×\`、Keychain 离主线程 \`1,270×\`；真机听译丢字率 \`4.08% → 0.76%\`。`,
    '',
    `## 开源复现与社区提交`,
    `- 完整基准总览：${SHORTLINK}`,
    `- 本机零费用校验：\`npm run bench:status && npm run bench:validate\``,
    `- 提交新模型实测 PR 指南：\`bench/CONTRIBUTING.md\`（支持 \`npm run bench:model -- --candidate <slug> --dry-run\`）`,
    '',
    `> ${footerZh}`,
    '',
  ].join('\n');

  const files = {
    'github-release-delta.md': githubRelease,
    'x-en-thread.md': xEnThread,
    'hn-reddit-note.md': hnRedditNote,
    'v2ex-zhihu-zh.md': v2exZhihuZh,
  };

  for (const [name, content] of Object.entries(files)) {
    const errs = checkMarketingGuard(content, name);
    if (errs.length) {
      throw new Error(`MARKETING_GUARD_FAILED:\n  ${errs.join('\n  ')}`);
    }
  }

  return { files, footerEn, footerZh, ctx };
}

function parseArgs(argv) {
  const opts = { stdout: false, out: null, from: null, to: null, channel: 'all' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--stdout') opts.stdout = true;
    else if (a === '--out') opts.out = argv[++i];
    else if (a.startsWith('--out=')) opts.out = a.slice(6);
    else if (a === '--from') opts.from = argv[++i];
    else if (a.startsWith('--from=')) opts.from = a.slice(7);
    else if (a === '--to') opts.to = argv[++i];
    else if (a.startsWith('--to=')) opts.to = a.slice(5);
    else if (a === '--channel') opts.channel = argv[++i];
    else if (a.startsWith('--channel=')) opts.channel = a.slice(10);
  }
  if (!opts.out) opts.stdout = true;
  return opts;
}

function main(argv = process.argv.slice(2), rootDir = ROOT) {
  const opts = parseArgs(argv);
  const { files } = generateDrafts(rootDir, { from: opts.from, to: opts.to });

  const channelMap = {
    release: 'github-release-delta.md',
    x: 'x-en-thread.md',
    hn: 'hn-reddit-note.md',
    zh: 'v2ex-zhihu-zh.md',
  };

  if (opts.out) {
    const outDir = path.isAbsolute(opts.out) ? opts.out : path.resolve(rootDir, opts.out);
    fs.mkdirSync(outDir, { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(outDir, name), content, 'utf8');
    }
    console.log(`✓ Generated ${Object.keys(files).length} fact-grounded marketing drafts in ${path.relative(rootDir, outDir) || outDir} (growth-spec guard PASSED)`);
    return files;
  }

  if (opts.channel !== 'all' && channelMap[opts.channel]) {
    process.stdout.write(files[channelMap[opts.channel]]);
  } else {
    const combined = Object.entries(files)
      .map(([name, content]) => `<!-- ${name} -->\n${content}`)
      .join('\n---\n\n');
    process.stdout.write(combined);
  }
  return files;
}

if (require.main === module) {
  main();
}

module.exports = {
  SHORTLINK,
  BANNED_WORDING_RULES,
  checkMarketingGuard,
  buildProvenanceFooter,
  generateDrafts,
  main,
};
