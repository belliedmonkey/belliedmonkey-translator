// test/bm-bench-phase3.test.js — BM-Bench v1 Phase 3 toolchain, China dual-site compliance,
// version delta 2xSE gating, marketing guard, 48h candidate runner, PNG exporter, PR kit & Post #06 (BEL-385).
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, run } = require('./harness');
const { validateLedger, checkTextHygiene } = require('../eval/bench/validate.js');
const ChinaGate = require('../build/china-gate.js');
const DiffVersions = require('../eval/bench/report/diff-versions.js');
const ExportSiteData = require('../eval/bench/report/export-site-data.js');
const MarketingKit = require('../eval/bench/report/build-marketing-kit.js');
const ExportPng = require('../eval/bench/report/export-png.js');
const CandidateModel = require('../eval/bench/runners/candidate-model.js');

const ROOT = path.join(__dirname, '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

describe('BM-Bench Phase 3 — Immutable History Baseline & Version Delta Engine (BEL-385)', () => {
  test('frozen history baseline v1.23.6.json exists, matches current v1.23.6.json & passes validation', () => {
    const histPath = path.join(ROOT, 'bench', 'results', 'history', 'v1.23.6.json');
    const curPath = path.join(ROOT, 'bench', 'results', 'v1.23.6.json');
    ok(fs.existsSync(histPath), 'missing bench/results/history/v1.23.6.json');
    const histRaw = fs.readFileSync(histPath, 'utf8');
    const curRaw = fs.readFileSync(curPath, 'utf8');
    eq(histRaw, curRaw, 'history/v1.23.6.json must match frozen bench/results/v1.23.6.json');
    const hist = JSON.parse(histRaw);
    eq(validateLedger(hist, ROOT).length, 0);
    eq(hist.compositeScore, null);
  });

  test('classifySignificance enforces |delta| > 2 * combinedSE (SIGNIFICANT vs NOISE) and DETERMINISTIC for exact counts', () => {
    // Exact count (no SE) -> DETERMINISTIC
    const det = DiffVersions.classifySignificance(-5, null, null);
    eq(det.significance, 'DETERMINISTIC');
    eq(det.combinedSe, null);

    // seFrom = 0.015, seTo = 0.015 -> combinedSE = sqrt(0.00045) ~= 0.021213, 2*SE ~= 0.042426
    const sig = DiffVersions.classifySignificance(0.05, 0.015, 0.015);
    eq(sig.significance, 'SIGNIFICANT');
    ok(Math.abs(sig.combinedSe - 0.021213) < 1e-4);

    const noise = DiffVersions.classifySignificance(0.03, 0.015, 0.015);
    eq(noise.significance, 'NOISE');

    const exactZeroNoise = DiffVersions.classifySignificance(0, 0.013, 0.013);
    eq(exactZeroNoise.significance, 'NOISE');
  });

  test('diffLedgers computes delta, speedup, 2xSE model significance, Markdown & valid dark-mode Delta SVG', () => {
    const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'history', 'v1.23.6.json'), 'utf8'));
    const next = JSON.parse(JSON.stringify(base));
    next.appVersion = '1.24.0';
    next.generatedOn = '2026-12-30';
    // Improve mac-settings-open from 34ms -> 17ms (2.0x speedup, -50%)
    next.highlights.find((h) => h.id === 'mac-settings-open').after = 17;
    // Regress live-drop-rate from 0.76% -> 1.52% (+100%)
    next.highlights.find((h) => h.id === 'live-drop-rate').after = 1.52;
    // Increase human audit count
    next.suites['BM-Model'].humanAuditCount = 96;

    const fromModels = {
      models: [
        {
          id: 'model-sig-up', label: 'Model Sig Up',
          overall: { score: 0.70, se: 0.015 },
          byContract: { P_PAGE: { score: 0.80, se: 0.01 } },
          latencyMs: { pageP50: 1000 }, cost: { usdPer10kChars: 0.01 },
        },
        {
          id: 'model-noise', label: 'Model Noise',
          overall: { score: 0.75, se: 0.02 },
          byContract: { P_PAGE: { score: 0.90, se: 0.02 } },
          latencyMs: { pageP50: 1000 }, cost: { usdPer10kChars: 0.01 },
        },
      ],
    };
    const toModels = {
      models: [
        {
          id: 'model-sig-up', label: 'Model Sig Up',
          overall: { score: 0.80, se: 0.015 }, // +10pp > 2*2.12pp -> SIGNIFICANT
          byContract: { P_PAGE: { score: 0.90, se: 0.01 } },
          latencyMs: { pageP50: 500 }, cost: { usdPer10kChars: 0.005 },
        },
        {
          id: 'model-noise', label: 'Model Noise',
          overall: { score: 0.77, se: 0.02 }, // +2pp <= 2*2.83pp -> NOISE
          byContract: { P_PAGE: { score: 0.91, se: 0.02 } },
          latencyMs: { pageP50: 980 }, cost: { usdPer10kChars: 0.01 },
        },
      ],
    };

    const diff = DiffVersions.diffLedgers(base, next, { rootDir: ROOT, fromModels, toModels });
    eq(diff.schema, 'belliedmonkey.bm-bench-diff.v1');
    eq(diff.compositeScore, null);

    const mac = diff.highlights.find((h) => h.id === 'mac-settings-open');
    eq(mac.delta, -17);
    eq(mac.relativePct, -50);
    eq(mac.speedup, 2);
    eq(mac.trend, 'improved');
    eq(mac.significance, 'DETERMINISTIC');

    const drop = diff.highlights.find((h) => h.id === 'live-drop-rate');
    eq(drop.trend, 'regressed');

    const mSig = diff.models.find((m) => m.id === 'model-sig-up');
    eq(mSig.overall.significance, 'SIGNIFICANT');
    eq(mSig.overall.trend, 'improved');
    eq(mSig.latencyMs.speedup, 2);

    const mNoise = diff.models.find((m) => m.id === 'model-noise');
    eq(mNoise.overall.significance, 'NOISE');

    const md = DiffVersions.renderDiffMarkdown(diff);
    ok(md.includes('v1.23.6 → v1.24.0'), 'Markdown must show from -> to versions');
    ok(md.includes('SIGNIFICANT') && md.includes('NOISE') && md.includes('DETERMINISTIC'));

    const svg = DiffVersions.renderDiffSvg(diff);
    ok(svg.startsWith('<svg ') && svg.trim().endsWith('</svg>'), 'Delta SVG must be valid SVG');
    ok(svg.includes('BM-BENCH DELTA') && svg.includes('SIGNIFICANT') && svg.includes('NOISE'));
    eq(checkTextHygiene(svg, 'delta.svg').length, 0);
  });
});

describe('BM-Bench Phase 3 — Deterministic Dual-Site Exporter & China Compliance Gate (BEL-385)', () => {
  test('export-site-data --check passes byte-for-byte on bench/results/site/bm-bench-{global,china}.json', () => {
    const errs = ExportSiteData.checkSiteData(ROOT);
    eq(errs.length, 0, errs.join('\n'));
  });

  test('bm-bench-global.json & bm-bench-china.json preserve schema, honest provenance & zero compositeScore', () => {
    const g = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'site', 'bm-bench-global.json'), 'utf8'));
    const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'bench', 'results', 'site', 'bm-bench-china.json'), 'utf8'));

    for (const [label, b] of [['global', g], ['china', c]]) {
      eq(b.schema, 'belliedmonkey.bm-bench-site.v1', `${label} schema`);
      eq(b.compositeScore, null, `${label} compositeScore must be null`);
      eq(b.provenance.defaultProvenance, 'self-measured', `${label} provenance`);
      eq(b.provenance.m2HumanReviewProvenance, 'draft-derived-human-approved', `${label} M2 review provenance`);
      eq(b.provenance.m2bAsrSource, 'synthetic-sa-homophone-noise', `${label} M2b asrSource`);
      eq(b.provenance.mosHumanReview, 0, `${label} mosHumanReview`);
      eq(b.provenance.realUserFailureSamples, 0, `${label} realUserFailureSamples`);
      eq(b.provenance.freeCreditSpendUsd, 0, `${label} freeCreditSpendUsd`);
    }

    eq(g.flavor, 'global');
    eq(g.mtPareto.models.length, 10);
    eq(g.perfLedger.hostCount, 16);
    eq(g.rejectedModels.length, 5);

    eq(c.flavor, 'china');
    eq(c.mtPareto.models.length, 4);
    for (const host of c.perfLedger.hosts) {
      ok(ExportSiteData.CHINA_ALLOWED_HOSTS.has(host), `unexpected non-CN host in bm-bench-china.json: ${host}`);
    }
    ok(c.mtPareto.models.some((m) => m.model === 'deepseek-v4-flash'));
    ok(c.mtPareto.models.some((m) => m.model === 'qwen3.8-flash'));
    ok(c.mtPareto.models.some((m) => m.model === 'qwen3.8-max'));
    ok(c.mtPareto.models.some((m) => m.model === 'qwen-plus'));
    ok(c.recommendations.picks.some((p) => p.model === 'qwen-mt-flash'));
    ok(c.recommendations.picks.some((p) => p.model === 'qwen3-tts-flash'));
    ok(c.rejectedModels.some((r) => r.slug === 'hy-mt2-1.8b'));
    ok(c.suites['BM-UX'] && c.suites['BM-Realtime'] && c.suites['BM-Web'] && c.suites['BM-Docs']);
  });

  test('bm-bench-china.json has ZERO foreign brand leaks and passes both built-in regex and build/china-gate.js', () => {
    const raw = fs.readFileSync(path.join(ROOT, 'bench', 'results', 'site', 'bm-bench-china.json'), 'utf8');
    eq(ExportSiteData.CHINA_FORBIDDEN_BRAND_RE.test(raw), false, 'bm-bench-china.json leaked forbidden brand');
    eq(ExportSiteData.CHINA_FORBIDDEN_HOST_RE.test(raw), false, 'bm-bench-china.json leaked forbidden host');
    eq(ChinaGate.scan([{ name: 'bm-bench-china.json', text: raw }]).length, 0, 'build/china-gate.js flagged bm-bench-china.json');

    // Falsification: assertChinaCompliant MUST reject every forbidden token
    for (const bad of ['OpenAI', 'ChatGPT', 'Claude', 'Anthropic', 'Google', 'Gemini', 'OpenRouter', 'api.openai.com', 'api.anthropic.com', 'abc.supabase.co']) {
      let threw = false;
      try { ExportSiteData.assertChinaCompliant(`{"note":"${bad}"}`, 'falsify.json'); }
      catch (e) { threw = String(e.message).includes('CHINA_COMPLIANCE_VIOLATION'); }
      ok(threw, `assertChinaCompliant failed to reject forbidden token: ${bad}`);
    }
  });
});

describe('BM-Bench Phase 3 — Fact-Grounded Marketing Kit & growth-spec Guard (BEL-385)', () => {
  test('generateDrafts emits 4 clean multi-channel drafts with provenance footer and belliedmonkey.cc/bench shortlink', () => {
    const { files } = MarketingKit.generateDrafts(ROOT);
    const expectedFiles = ['github-release-delta.md', 'x-en-thread.md', 'hn-reddit-note.md', 'v2ex-zhihu-zh.md'];
    for (const f of expectedFiles) {
      const txt = files[f];
      ok(typeof txt === 'string' && txt.length > 200, `missing or empty draft: ${f}`);
      eq(MarketingKit.checkMarketingGuard(txt, f).length, 0, `${f} failed marketing guard`);
      ok(txt.includes('https://belliedmonkey.cc/bench'), `${f} missing 307 shortlink`);
      ok(txt.includes('Self-measured') && txt.includes('humanAuditCount') && txt.includes('mosHumanReview=0') && txt.includes('realUserFailureSamples=0'),
        `${f} missing mandatory provenance footer`);
    }
  });

  test('checkMarketingGuard hard-blocks growth-spec banned wording and secret leaks', () => {
    const forbiddenSamples = [
      'BelliedMonkey has no telemetry at all.',
      'We have no tracking anywhere.',
      '大肚猴翻译无埋点零统计。',
      'Our translator is completely free forever.',
      '完全免费的 AI 翻译器。',
      'The only bilingual translator on iOS Safari.',
      'The first iOS subtitle app ever built.',
      'Check https://bit.ly/3xyz123 for details.',
      'Loaded from /workspace/private-dir/results.json',
    ];
    for (const sample of forbiddenSamples) {
      const errs = MarketingKit.checkMarketingGuard(sample, 'red-sample');
      ok(errs.length > 0, `marketing guard failed to reject: ${sample}`);
    }
  });
});

describe('BM-Bench Phase 3 — 48h Candidate Model Runner (--dry-run & BYOK Guard) (BEL-385)', () => {
  test('dry-run resolves real providers, wire formats, param rules, and exact call plans offline at $0', () => {
    const dsPlan = CandidateModel.buildDryRunPlan({ candidate: 'deepseek-v4-flash', budgetUsd: 0.50 }, ROOT);
    eq(dsPlan.mode, 'dry-run');
    eq(dsPlan.freeCreditSpendUsd, 0);
    eq(dsPlan.spec.providerId, 'deepseek');
    eq(dsPlan.spec.wireFormat, 'chat-compat');
    eq(dsPlan.spec.paramRule.id, 'deepseek');
    eq(dsPlan.callPlan.m2TranslationCalls, 108);
    eq(dsPlan.callPlan.m2bNonFleursCalls, 24);
    ok(dsPlan.budget.withinBudget, 'deepseek dry-run should be well within $0.50 budget');

    const qmtPlan = CandidateModel.buildDryRunPlan({ candidate: 'qwen-mt-flash', flavor: 'china' }, ROOT);
    eq(qmtPlan.spec.providerId, 'qwen_mt');
    eq(qmtPlan.spec.wireFormat, 'translate-compat');
    eq(qmtPlan.spec.contractsSupported.length, 1);
    eq(qmtPlan.spec.contractsSupported[0], 'P_PAGE');
    eq(qmtPlan.callPlan.m2TranslationCalls, 54);
    eq(qmtPlan.callPlan.m2bNonFleursCalls, 0);

    const gemPlan = CandidateModel.buildDryRunPlan({ candidate: 'google/gemini-3.7-flash', provider: 'openrouter' }, ROOT);
    eq(gemPlan.spec.providerId, 'openrouter');
    eq(gemPlan.spec.paramRule.id, 'openrouter-thinking');

    const claudePlan = CandidateModel.buildDryRunPlan({ candidate: 'claude-haiku-4-5-20251001' }, ROOT);
    eq(claudePlan.spec.providerId, 'claude');
    eq(claudePlan.spec.wireFormat, 'messages-compat');
    eq(claudePlan.spec.paramRule.id, 'anthropic');

    const customPlan = CandidateModel.buildDryRunPlan({
      candidate: 'new-lab-model-v1',
      provider: 'custom_chat',
      endpoint: 'https://custom-endpoint.invalid/v2/chat/completions',
    }, ROOT);
    eq(customPlan.spec.endpoint, 'https://custom-endpoint.invalid/v2/chat/completions');
    eq(customPlan.spec.paramStrategy, 'minimal-set-fallback');
  });

  test('candidate runner hard-refuses grant provider, bt-relay URL, and bmg_ tokens', () => {
    const blockedCases = [
      { candidate: 'deepseek-v4-flash', provider: 'grant' },
      { candidate: 'deepseek-v4-flash', apiKey: 'bmg_free_credit_token_123' },
      { candidate: 'new-model', provider: 'custom_chat', endpoint: 'https://api.example.invalid/functions/v1/bt-relay/chat/completions' },
      { candidate: 'bmg_grant_target' },
    ];
    for (const c of blockedCases) {
      let blocked = false;
      try { CandidateModel.resolveCandidateSpec(c); }
      catch (e) { blocked = String(e.message).includes('FREE_CREDIT_FORBIDDEN'); }
      ok(blocked, `candidate runner failed to block free-credit case: ${JSON.stringify(c)}`);
    }
  });
});

describe('BM-Bench Phase 3 — PNG Exporter, Community PR Kit, Post #06 & CLI Scripts (BEL-385)', () => {
  test('PNG exporter parses all SVG chart dimensions, validates PNG headers, and .gitignore excludes bench/results/charts/png/', () => {
    const chartDir = path.join(ROOT, 'bench', 'results', 'charts');
    const svgs = fs.readdirSync(chartDir).filter((f) => f.endsWith('.svg')).sort();
    ok(svgs.length >= 4, `expected at least 4 SVG charts, got ${svgs.length}`);
    for (const f of svgs) {
      const dims = ExportPng.parseSvgDimensions(fs.readFileSync(path.join(chartDir, f), 'utf8'), f);
      ok(dims.width >= 860 && dims.height >= 400, `unexpected dimensions for ${f}: ${JSON.stringify(dims)}`);
    }

    // Synthetic valid PNG header check
    const fakePng = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(fakePng, 0);
    fakePng.writeUInt32BE(1720, 16);
    fakePng.writeUInt32BE(892, 20);
    const parsed = ExportPng.readPngDimensions(fakePng);
    eq(parsed.width, 1720);
    eq(parsed.height, 892);

    let rejectedBad = false;
    try { ExportPng.readPngDimensions(Buffer.from('not-a-png')); } catch (_) { rejectedBad = true; }
    ok(rejectedBad, 'readPngDimensions must reject non-PNG bytes');

    const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
    ok(gitignore.includes('bench/results/charts/png/'), '.gitignore must exclude exported binary PNGs');
  });

  test('Community Model PR Kit (bench/CONTRIBUTING.md + PR template) & docs references exist and pass hygiene', () => {
    const contribPath = path.join(ROOT, 'bench', 'CONTRIBUTING.md');
    const prTplPath = path.join(ROOT, '.github', 'PULL_REQUEST_TEMPLATE', 'model-benchmark.md');
    ok(fs.existsSync(contribPath), 'missing bench/CONTRIBUTING.md');
    ok(fs.existsSync(prTplPath), 'missing .github/PULL_REQUEST_TEMPLATE/model-benchmark.md');

    const contrib = fs.readFileSync(contribPath, 'utf8');
    const prTpl = fs.readFileSync(prTplPath, 'utf8');
    eq(checkTextHygiene(contrib, 'bench/CONTRIBUTING.md').length, 0);
    eq(checkTextHygiene(prTpl, 'model-benchmark.md').length, 0);

    for (const token of ['MANIFEST.json', 'SHA256SUMS', 'N ≥ 3', 'entity-check.js', 'freeCreditSpendUsd', 'bench:model', 'Quarterly Human Audit']) {
      ok(contrib.includes(token), `bench/CONTRIBUTING.md missing required topic: ${token}`);
    }
    for (const token of ['MANIFEST.json', 'SHA256SUMS', 'entity-check.js', 'freeCreditSpendUsd === 0']) {
      ok(prTpl.includes(token), `PR template missing required check: ${token}`);
    }

    for (const rel of ['docs/benchmarks.md', 'README.md', 'README.zh-CN.md']) {
      const txt = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      ok(txt.includes('bench/CONTRIBUTING.md'), `${rel} must reference bench/CONTRIBUTING.md`);
    }
  });

  test('Launch Kit Post #06 & Launch Kit README cover M2b + M4 TTS fixes, 307 shortlinks & pass marketing guard', () => {
    const post06Path = path.join(ROOT, 'docs', 'growth', 'bench-launch-kit', '06-nonfleurs-control-and-tts-prod-bugs.md');
    const kitReadmePath = path.join(ROOT, 'docs', 'growth', 'bench-launch-kit', 'README.md');
    ok(fs.existsSync(post06Path), 'missing Launch Post #06');
    const post06 = fs.readFileSync(post06Path, 'utf8');
    const kitReadme = fs.readFileSync(kitReadmePath, 'utf8');

    eq(MarketingKit.checkMarketingGuard(post06, '06-nonfleurs-control-and-tts-prod-bugs.md').length, 0);
    for (const token of ['+33.4pp', '+0.0pp', '692', 'synthetic-sa-homophone-noise', 'qwen-tts', 'qwen3-tts-flash', '13/13', 'gpt-audio-mini', 'parseAudioSse', '0.0086', 'mosHumanReview']) {
      ok(post06.includes(token), `Post #06 missing required measured fact: ${token}`);
    }

    ok(kitReadme.includes('06-nonfleurs-control-and-tts-prod-bugs.md'), 'Launch Kit README must index Post #06');
    ok(kitReadme.includes('bench:export-png'), 'Launch Kit README must document npm run bench:export-png');
    for (const n of ['01', '02', '03', '04', '05', '06']) {
      ok(kitReadme.includes(`https://belliedmonkey.cc/bench-${n}`), `Launch Kit README missing 307 shortlink /bench-${n}`);
    }
  });

  test('package.json registers all Phase 3 bench:* scripts', () => {
    const requiredScripts = [
      'bench:build', 'bench:validate', 'bench:status',
      'bench:diff', 'bench:site-data', 'bench:marketing', 'bench:model', 'bench:export-png',
      'bench:web', 'bench:docs', 'bench:tts', 'bench:nonfleurs',
    ];
    for (const s of requiredScripts) {
      ok(typeof PKG.scripts[s] === 'string' && PKG.scripts[s].length > 0, `package.json missing script: ${s}`);
    }
  });
});

if (require.main === module) {
  run().then((pass) => process.exit(pass ? 0 : 1));
}
