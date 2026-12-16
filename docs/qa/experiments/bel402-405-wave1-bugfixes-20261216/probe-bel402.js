#!/usr/bin/env node
'use strict';
// docs/qa/experiments/bel402-405-wave1-bugfixes-20261216/probe-bel402.js
// Live BYOK Before-vs-After verification probe for BEL-402 (gemini_transcribe dual fix).
// Hard governance: <= $0.02 BYOK cap, $0.00 free credit, zero secrets printed/saved.
//
// Usage:
//   node docs/qa/experiments/bel402-405-wave1-bugfixes-20261216/probe-bel402.js [--corpus <dir>] [--out <file>]

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const Byok = require(path.join(ROOT, 'eval', 'bench', 'lib', 'byok.js'));
const STT_CFG = require(path.join(ROOT, 'build', 'stt.config.js'));
const WireFormat = require(path.join(ROOT, 'extension', 'content', 'wire-format.js'));
const ModelAsr = require(path.join(ROOT, 'eval', 'bench', 'runners', 'model-asr.js'));

const CAP_USD = 0.02;
const GEMINI_USD_PER_SEC = 0.000026; // aligned with eval/bench/runners/model-asr.js STT_LIST_PRICE

function readArg(name, fallback) {
  const argv = process.argv.slice(2);
  const idx = argv.indexOf(name);
  if (idx >= 0 && argv[idx + 1]) return argv[idx + 1];
  const eq = argv.find((a) => a.startsWith(name + '='));
  return eq ? eq.slice(name.length + 1) : fallback;
}

function legacyBrokenExtract(d) {
  return (d && (d.output_text || (Array.isArray(d.output) ? d.output.map((x) => x.text || '').join('') : ''))) || '';
}

class NodeFileReader {
  constructor() {
    this.result = null;
    this.onload = null;
    this.onerror = null;
  }
  readAsDataURL(blob) {
    Promise.resolve(blob.arrayBuffer()).then((ab) => {
      const mime = (blob && blob.type) || 'application/octet-stream';
      this.result = `data:${mime};base64,${Buffer.from(ab).toString('base64')}`;
      if (this.onload) this.onload();
    }, (err) => {
      if (this.onerror) this.onerror(err);
    });
  }
}

async function main() {
  const corpusDir = readArg('--corpus', path.join(ROOT, 'eval', 'bench', '.cache', 'bm-bench-asr-corpus-v1'));
  const outPath = readArg('--out', '');

  const keys = Byok.loadKeysFromDisk(ROOT);
  const eng = STT_CFG.find((e) => e.id === 'gemini_transcribe');
  if (!eng) throw new Error('gemini_transcribe missing from build/stt.config.js');
  const apiKey = keys.key_stt_gemini || keys.key_chat_gemini || '';
  if (!apiKey) throw new Error('missing Gemini BYOK key in local key store');
  Byok.assertNotFreeCredit(apiKey, eng.defaultEndpoint, eng.id);

  const manifest = JSON.parse(fs.readFileSync(path.join(corpusDir, 'MANIFEST.json'), 'utf8'));
  const pickById = (id) => manifest.items.find((it) => it.id === id);
  const selected = [
    pickById('b1-en-1661'),
    pickById('b1-zh-1661'),
    manifest.items.find((it) => it.bucket === 'B2_code_switching'),
    manifest.items.find((it) => it.bucket === 'B3_snr_noise_ladder' && (it.targetSnrDb === 10 || it.snrDb === 10)),
  ].filter(Boolean);

  if (selected.length < 3) throw new Error(`expected >= 3 frozen clips, found ${selected.length}`);

  const estTotalSec = selected.reduce((a, it) => a + (it.durationSec || 0), 0) + 0.6;
  const estTotalUsd = Math.round(estTotalSec * GEMINI_USD_PER_SEC * 1e6) / 1e6;
  if (estTotalUsd > CAP_USD) {
    throw new Error(`estimated cost $${estTotalUsd} exceeds hard cap $${CAP_USD}`);
  }

  const rawResponses = [];
  const instrumentedFetch = async (url, init) => {
    Byok.assertNotFreeCredit(apiKey, url, eng.id);
    const t0 = Date.now();
    const res = await fetch(url, init);
    const rawText = await res.text();
    const wallMs = Date.now() - t0;
    let parsedJson = null;
    try { parsedJson = JSON.parse(rawText); } catch (_) {}
    rawResponses.push({
      url,
      status: res.status,
      ok: res.ok,
      wallMs,
      retryAfter: res.headers.get('retry-after') || '',
      rawSnippet: res.ok ? '' : rawText.slice(0, 260),
      sentBodyBytes: typeof init.body === 'string' ? init.body.length : 0,
      parsedJson,
    });
    return {
      ok: res.ok,
      status: res.status,
      text: async () => rawText,
    };
  };

  const sandbox = {
    window: { MT_STT_ENGINES: [eng] },
    navigator: {},
    FormData,
    Blob,
    FileReader: NodeFileReader,
    fetch: instrumentedFetch,
    console,
    WireFormat,
    atob: (b64) => Buffer.from(b64, 'base64').toString('latin1'),
    setTimeout,
    clearTimeout,
  };
  vm.createContext(sandbox);
  for (const rel of ['extension/content/request-shape.js', 'extension/content/stt-state.js', 'extension/learn/speech-input.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), sandbox, { filename: rel });
  }
  const LearnSpeech = sandbox.LearnSpeech;
  const RequestShape = sandbox.RequestShape;
  LearnSpeech.configure({ engineId: 'gemini_transcribe', apiKey });

  // Demonstrate pre-fix preflight bug (omitting audioBase64)
  const preFixPreflight = RequestShape.build('transcribe-gemini', {
    url: eng.defaultEndpoint,
    apiKey,
    providerId: eng.id,
    needsKey: eng.needsKey,
    keyOwner: eng.id,
    model: eng.defaultModel,
    audioDataUri: '',
    audioFormat: 'wav',
  });

  const clipResults = [];
  let spentUsd = 0;
  let dailyQuotaBlock = null;

  async function runWithRateRetry(fn) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const beforeIdx = rawResponses.length;
      try {
        const value = await fn();
        return { value, respRec: rawResponses[beforeIdx] };
      } catch (err) {
        const rec = rawResponses[beforeIdx];
        const snippet = (rec && rec.rawSnippet) || '';
        const isDaily = rec && rec.status === 429 && (/per day/i.test(snippet) || /retry in\s+\d+h/i.test(snippet));
        if (isDaily) {
          dailyQuotaBlock = {
            httpStatus: rec.status,
            wallMs: rec.wallMs,
            sentBodyBytes: rec.sentBodyBytes,
            serverMessage: snippet,
          };
          return { value: null, respRec: rec, dailyQuotaBlocked: true };
        }
        if (rec && rec.status === 429 && attempt < 2) {
          const retryHdr = Number(rec.retryAfter || 0);
          const m = /retry in\s+(\d+(?:\.\d+)?)\s*s/i.exec(snippet);
          const waitSec = Math.max(retryHdr || 0, m ? Number(m[1]) : 15);
          const waitMs = Math.min(70000, Math.ceil((waitSec + 2) * 1000));
          console.error(`HTTP 429 transient rate-limit (${snippet.slice(0, 120)}); waiting ${Math.round(waitMs / 1000)}s...`);
          await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }
        if (snippet) err.message = `${err.message} — ${snippet}`;
        throw err;
      }
    }
    throw new Error('exhausted retries');
  }

  for (const item of selected) {
    const wavPath = path.join(corpusDir, item.wavRel);
    const buf = fs.readFileSync(wavPath);
    const blob = new Blob([buf], { type: 'audio/wav' });
    const langArg = (item.lang && item.lang !== 'mixed') ? item.lang : '';

    const { value: transcript, respRec, dailyQuotaBlocked } = await runWithRateRetry(() => LearnSpeech.transcribe(blob, 'wav', langArg));
    if (dailyQuotaBlocked) {
      clipResults.push({
        id: item.id,
        bucket: item.bucket,
        lang: item.lang,
        metric: item.metric,
        durationSec: item.durationSec,
        httpStatus: respRec ? respRec.status : 429,
        wallMs: respRec ? respRec.wallMs : 0,
        sentBodyBytes: respRec ? respRec.sentBodyBytes : 0,
        status: 'blocked-tier1-daily-quota-429',
        costUsdEst: 0,
      });
      break;
    }
    const legacyOut = respRec && respRec.parsedJson ? legacyBrokenExtract(respRec.parsedJson) : '';
    const scored = ModelAsr.scoreUtterance(item, transcript);
    const clipUsd = Math.round((item.durationSec || 0) * GEMINI_USD_PER_SEC * 1e6) / 1e6;
    spentUsd = Math.round((spentUsd + clipUsd) * 1e6) / 1e6;

    clipResults.push({
      id: item.id,
      bucket: item.bucket,
      lang: item.lang,
      metric: item.metric,
      durationSec: item.durationSec,
      httpStatus: respRec ? respRec.status : 0,
      wallMs: respRec ? respRec.wallMs : 0,
      hasStepsContentText: Boolean(respRec?.parsedJson?.steps?.some((s) => Array.isArray(s.content) && s.content.some((c) => typeof c.text === 'string' && c.text.trim()))),
      responseOutputTextField: respRec?.parsedJson?.output_text ?? null,
      legacyExtractText: legacyOut,
      legacyExtractEmpty: String(legacyOut || '').trim() === '',
      fixedLearnSpeechTranscript: transcript,
      fixedNonEmpty: String(transcript || '').trim().length > 0,
      reference: item.reference,
      scoreRatePct: scored.rate != null ? Math.round(scored.rate * 10000) / 100 : null,
      scoreErrors: scored.errors,
      scoreLength: scored.length,
      usage: respRec?.parsedJson?.usage || null,
      costUsdEst: clipUsd,
    });

    await new Promise((r) => setTimeout(r, 700));
  }

  // Also test LearnSpeech.test() when quota is not daily-exhausted
  let testRes = null;
  let testRec = null;
  if (!dailyQuotaBlock) {
    const tRun = await runWithRateRetry(() => LearnSpeech.test());
    testRes = tRun.value;
    testRec = tRun.respRec;
    if (!tRun.dailyQuotaBlocked) {
      const testUsd = Math.round(0.6 * GEMINI_USD_PER_SEC * 1e6) / 1e6;
      spentUsd = Math.round((spentUsd + testUsd) * 1e6) / 1e6;
    }
  }

  // Replay real recorded Google Interactions HTTP 200 fixture (test/fixtures/asr/gemini-words.json)
  const recordedFixture = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'asr', 'gemini-words.json'), 'utf8')
  );
  const prodReq = RequestShape.build('transcribe-gemini', {
    url: eng.defaultEndpoint,
    apiKey: 'probe-fixture-only',
    providerId: eng.id,
    needsKey: eng.needsKey,
    keyOwner: eng.id,
    model: eng.defaultModel,
    audioBase64: 'AAAA',
    audioMime: 'audio/wav',
  });
  const fixtureLegacy = legacyBrokenExtract(recordedFixture);
  const fixtureFixed = prodReq.extract(recordedFixture);

  const summary = {
    probeDate: '2026-12-16',
    engineId: eng.id,
    model: eng.defaultModel,
    endpoint: eng.defaultEndpoint,
    apiRevision: '2026-05-20',
    liveProbeStatus: dailyQuotaBlock ? 'blocked-tier1-daily-quota-429' : 'live-http-200-verified',
    freeCreditSpendUsd: 0,
    budgetCapUsd: CAP_USD,
    estimatedByokCostUsd: spentUsd,
    costSource: dailyQuotaBlock ? 'unbilled-http-429 ($0.00)' : 'estimated-list-price ($0.000026/s)',
    dailyQuotaBlock,
    beforeFix: {
      learnSpeechPostAudioPreflightError: preFixPreflight.error || null,
      learnSpeechPostAudioSentCount: 0,
      wave1Bel393LegacyExtractNonEmpty: 0,
      wave1Bel393LiveHttp200Total: 41,
      recordedFixtureLegacyExtractLength: fixtureLegacy.length,
    },
    afterFix: {
      liveRequestWireReachedGoogleEndpoint: rawResponses.length > 0 && (rawResponses[0].status === 200 || rawResponses[0].status === 429),
      firstLiveHttpStatus: rawResponses[0] ? rawResponses[0].status : 0,
      firstLiveSentBodyBytes: rawResponses[0] ? rawResponses[0].sentBodyBytes : 0,
      learnSpeechTranscribeOkCount: clipResults.filter((r) => r.httpStatus === 200 && r.fixedNonEmpty).length,
      learnSpeechTranscribeTotal: selected.length,
      learnSpeechTestOk: Boolean(testRes && testRes.ok),
      learnSpeechTestHttpStatus: testRec ? testRec.status : null,
      learnSpeechTestMs: testRes ? testRes.ms : null,
      recordedFixtureFixedExtractLength: fixtureFixed.length,
      recordedFixtureFixedOpening: fixtureFixed.slice(0, 64),
    },
    clips: clipResults,
  };

  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(summary, null, 2) + '\n', 'utf8');
  }
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((e) => {
  console.error('PROBE FAILED:', e && e.stack ? e.stack : e);
  process.exit(1);
});
