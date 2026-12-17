// test/bel406-tts-fixes.test.js — TDD tests for BEL-406:
//   Item 1: QwenCloud Global (speech-dashscope) intermittent HTTP 400
//           "Invalid voice specified" upstream replica bug — surgical bounded retry
//           in LearnTTS.fetchAudio (never masks 401/402/403/429/grant/non-voice 400
//           or leaks into other formats).
//   Item 2: RequestShape parseAudioSse guardrail against short/equal-length
//           chatbot replies (e.g. BEL-394 tts-sc-en-01 0.70x escape) with strict
//           zero-false-positive coverage across all 24 Track-S sentences & expansions.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { loadModule, describe, test, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const REGISTRY = require('../build/tts.config.js');
const WireFormat = require('../extension/content/wire-format.js');
const TRACK_S = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/bench/datasets/model-tts-public-v1.json'), 'utf8'));

function loadRequestShape() {
  const ctx = {
    window: { WireFormat }, WireFormat, console, setTimeout, clearTimeout,
    atob: (b64) => Buffer.from(b64, 'base64').toString('latin1'),
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'extension/content/request-shape.js'), 'utf8'), ctx);
  return ctx.window.RequestShape;
}

function setupTts(fetchImpl, opts = {}) {
  const calls = [];
  const cache = new Map();
  const LearnModel = loadModule('learn-model.js', { window: {} }).LearnModel;
  const LearnStore = {
    getAudio: (k) => Promise.resolve(cache.get(k) || null),
    putAudio: (k, payload) => {
      cache.set(k, { buf: payload.buf, type: payload.type });
      return Promise.resolve();
    },
  };
  const fetchStub = (url, init) => {
    calls.push({ url, init });
    return fetchImpl(url, init, calls.length);
  };
  const ctx = loadModule(['content/request-shape.js', 'learn/tts.js'], {
    window: { MT_TTS_ENGINES: REGISTRY.map((e) => Object.assign({}, e)) },
    LearnModel, LearnStore, WireFormat,
    LearnRules: loadModule('learn-rules.js', { window: {} }).LearnRules,
    AbortController,
    fetch: fetchStub,
    Uint8Array, btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
  });
  if (opts.timeoutMs) ctx.RequestShape.timeoutMs = () => opts.timeoutMs;
  return { TTS: ctx.LearnTTS, calls, cache };
}

const QC_VOICE_400_BODY = JSON.stringify({
  request_id: 'req-400-shard',
  code: 'InvalidParameter',
  message: 'Invalid voice specified, the requested voice does not exist or is not licensed for use—please select a supported voice.',
});
const QC_OK_BODY = JSON.stringify({
  request_id: 'req-200-good',
  output: { audio: { url: 'http://dashscope-result-sgp.oss-ap-southeast-1.aliyuncs.com/clip.wav' } },
  usage: { characters: 24 },
});
const WAV_BYTES = new Uint8Array([82, 73, 70, 70, 36, 0, 0, 0, 87, 65, 86, 69]).buffer; // RIFF...WAVE

function jsonResp(status, body) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(body),
    headers: { get: () => 'application/json' },
  });
}
function wavResp() {
  return Promise.resolve({
    ok: true,
    status: 200,
    headers: { get: () => 'audio/x-wav' },
    arrayBuffer: () => Promise.resolve(WAV_BYTES),
  });
}

describe('BEL-406 Item 1 — speech-dashscope bounded retry on transient HTTP 400 Invalid voice specified', () => {
  const qcCfg = {
    engineId: 'qwencloud_tts',
    apiKey: 'sk-byok-test',
    model: 'qwen3-tts-flash',
    dashscopeRetryBaseMs: 0,
  };

  test('recovers when maas.qwencloudapi.com returns 400 Invalid voice specified twice then 200', async () => {
    let apiCalls = 0;
    const { TTS, calls } = setupTts((url) => {
      if (url.includes('/multimodal-generation/generation')) {
        apiCalls++;
        if (apiCalls <= 2) return jsonResp(400, QC_VOICE_400_BODY);
        return jsonResp(200, QC_OK_BODY);
      }
      return wavResp();
    });
    TTS.configure(qcCfg);
    const got = await TTS.getAudio('Excuse me, which platform?', 'en');
    eq(apiCalls, 3, 'should retry identical request twice and succeed on 3rd attempt');
    eq(calls.length, 4, '3 API calls + 1 HTTPS OSS WAV download');
    eq(got.type, 'audio/wav');
    eq(got.buf.byteLength, WAV_BYTES.byteLength);
    // Verify identical payload across retries (no voice mutation / silent language fallback)
    const bodies = calls.slice(0, 3).map((c) => JSON.parse(c.init.body));
    eq(bodies[0].input.voice, 'Jennifer');
    eq(bodies[1].input.voice, 'Jennifer');
    eq(bodies[2].input.voice, 'Jennifer');
  });

  test('recovers on 5th attempt (4th retry) within bounded retry cap', async () => {
    let apiCalls = 0;
    const { TTS } = setupTts((url) => {
      if (url.includes('/multimodal-generation/generation')) {
        apiCalls++;
        if (apiCalls <= 4) return jsonResp(400, QC_VOICE_400_BODY);
        return jsonResp(200, QC_OK_BODY);
      }
      return wavResp();
    });
    TTS.configure(qcCfg);
    const got = await TTS.getAudio('Hello platform 3', 'en');
    eq(apiCalls, 5);
    eq(got.type, 'audio/wav');
  });

  test('stops after bounded retries and surfaces HTTP 400 if every replica fails', async () => {
    let apiCalls = 0;
    const { TTS } = setupTts(() => {
      apiCalls++;
      return jsonResp(400, QC_VOICE_400_BODY);
    });
    TTS.configure(qcCfg);
    let err = null;
    try { await TTS.getAudio('Always failing shard', 'en'); } catch (e) { err = e; }
    ok(err !== null, 'must fail after exhausting bounded retries');
    eq(err.status, 400);
    eq(err.code, 'http');
    eq(apiCalls, 6, '1 initial attempt + 5 bounded retries');
  });

  test('NEVER retries non-voice HTTP 400 (e.g. text too long / bad model)', async () => {
    let apiCalls = 0;
    const { TTS } = setupTts(() => {
      apiCalls++;
      return jsonResp(400, JSON.stringify({ code: 'InvalidParameter', message: 'Input text length exceeds limit' }));
    });
    TTS.configure(qcCfg);
    let err = null;
    try { await TTS.getAudio('Too long text', 'en'); } catch (e) { err = e; }
    eq(apiCalls, 1, 'non-voice 400 must fail immediately without retry');
    eq(err.status, 400);
    eq(err.code, 'http');
  });

  test('NEVER retries 401 / 402 / 403 / 429 / 500 on speech-dashscope', async () => {
    for (const status of [401, 402, 403, 429, 500]) {
      let apiCalls = 0;
      const { TTS } = setupTts(() => {
        apiCalls++;
        return jsonResp(status, QC_VOICE_400_BODY);
      });
      TTS.configure(qcCfg);
      let err = null;
      try { await TTS.getAudio('Status ' + status, 'en'); } catch (e) { err = e; }
      eq(apiCalls, 1, `HTTP ${status} must never retry`);
      eq(err.status, status);
    }
  });

  test('NEVER leaks retry into speech-compat or speech-audio-chat formats', async () => {
    let apiCalls = 0;
    const { TTS } = setupTts(() => {
      apiCalls++;
      return jsonResp(400, QC_VOICE_400_BODY);
    });
    TTS.configure({
      engineId: 'openrouter_speech',
      apiKey: 'sk-or-byok-test',
      model: 'deepgram/aura-2',
      voice: 'aura-2-thalia-en',
      dashscopeRetryBaseMs: 0,
    });
    let err = null;
    try { await TTS.getAudio('Should not retry on speech-compat', 'en'); } catch (e) { err = e; }
    eq(apiCalls, 1, 'speech-compat must never retry on 400');
    eq(err.status, 400);
  });

  test('NEVER retries grant errors even if body mentions voice', async () => {
    let apiCalls = 0;
    const { TTS } = setupTts(() => {
      apiCalls++;
      return jsonResp(400, JSON.stringify({ error: 'credit_exhausted', message: 'Invalid voice specified' }));
    });
    TTS.configure(qcCfg);
    let err = null;
    try { await TTS.getAudio('Grant error check', 'en'); } catch (e) { err = e; }
    eq(apiCalls, 1, 'grant error must not retry');
    eq(err.code, 'credit_exhausted');
  });
});

describe('BEL-406 Item 2 — parseAudioSse catches short/equal-length chatbot replies with 0 false positives', () => {
  const RS = loadRequestShape();
  const audioEngine = REGISTRY.find((e) => e.id === 'openrouter_audio');
  const pcm = Buffer.alloc(2400, 1).toString('base64');

  function runGuard(input, transcript) {
    const req = RS.build('speech-audio-chat', {
      url: audioEngine.defaultEndpoint,
      apiKey: 'sk-byok-test',
      model: audioEngine.defaultModel,
      input,
      voice: 'alloy',
    });
    const sse = 'data: ' + JSON.stringify({ choices: [{ delta: { audio: { data: pcm, transcript } } }] }) + '\ndata: [DONE]\n';
    try {
      req.parseAudioStream(sse);
      return 'ok';
    } catch (err) {
      return err.code || err.message;
    }
  }

  test('blocks the exact BEL-394 tts-sc-en-01 0.70x escape', () => {
    eq(
      runGuard(
        'Excuse me, could you tell me which platform the express train leaves from?',
        'Of course! The express train leaves from Platform 3.',
      ),
      'spoken_mismatch',
      'BEL-394 tts-sc-en-01 chatbot reply must be blocked',
    );
  });

  test('blocks short/equal-length chatbot replies with conversational openers (EN/ZH/JA/KO)', () => {
    eq(runGuard(
      'Could you tell me when the library closes?',
      'Sure, the library closes at nine.',
    ), 'spoken_mismatch', 'Sure, short answer');
    eq(runGuard(
      'Is this the direct train to Tokyo?',
      'Yes, this is the direct train to Tokyo.',
    ), 'spoken_mismatch', 'Yes, affirmative answer');
    eq(runGuard(
      'Can you explain why the build failed?',
      'Certainly! The build failed due to a missing file.',
    ), 'spoken_mismatch', 'Certainly! answer');
    eq(runGuard(
      '不好意思，请问去机场的快线是在三号站台乘车吗？',
      '好的，去机场的快线是在三号站台乘车。',
    ), 'spoken_mismatch', 'ZH 好的 short answer');
    eq(runGuard(
      '请问去机场的快线是在三号站台乘车吗？',
      '当然可以，是在三号站台乘车。',
    ), 'spoken_mismatch', 'ZH 当然可以 short answer');
    eq(runGuard(
      'すみません、次の新幹線は何番ホームから出発しますか？',
      'はい、次の新幹線は三番ホームから出発します。',
    ), 'spoken_mismatch', 'JA はい short answer');
    eq(runGuard(
      '죄송하지만 공항철도 승강장이 어디에 있는지 알려 주실 수 있나요?',
      '물론입니다. 공항철도 승강장은 지하 1층에 있습니다.',
    ), 'spoken_mismatch', 'KO 물론입니다 short answer');
  });

  test('blocks prefix-free question-turned-answer rewrites', () => {
    eq(runGuard(
      'Which platform does the express train leave from?',
      'The express train leaves from Platform 3.',
    ), 'spoken_mismatch', 'prefix-free EN question-turned-answer');
    eq(runGuard(
      'Excuse me, could you tell me which platform the express train leaves from?',
      'The express train leaves from Platform 3.',
    ), 'spoken_mismatch', 'prefix-free shorter EN answer');
    eq(runGuard(
      '请问去机场的快线是在三号站台乘车吗？',
      '去机场的快线是在三号站台乘车。',
    ), 'spoken_mismatch', 'prefix-free ZH question-turned-answer');
  });

  test('ZERO false positives across ALL 24 Track-S sentences (exact verbatim)', () => {
    eq(TRACK_S.items.length, 24);
    for (const item of TRACK_S.items) {
      eq(runGuard(item.text, item.text), 'ok', `verbatim Track-S ${item.id} must pass`);
    }
  });

  test('ZERO false positives on spoken numeric, currency, percentage, exponent, and abbreviation expansions', () => {
    eq(runGuard(
      'The annual plan dropped from $29.99 to $19.99 in 2026, saving 33.3% while keeping 99.95% uptime.',
      'The annual plan dropped from twenty-nine dollars and ninety-nine cents to nineteen dollars and ninety-nine cents in twenty twenty-six, saving thirty-three point three percent while keeping ninety-nine point nine five percent uptime.',
    ), 'ok', 'Track-S tts-tr-num-en-01 spoken expansion');
    eq(runGuard(
      '爱因斯坦在1915年发表了广义相对论论文，现代实验已将等效原理验证至10⁻¹²的精度，相对误差低于0.05%。',
      '爱因斯坦在一九一五年发表了广义相对论论文，现代实验已将等效原理验证至十的负十二次方的精度，相对误差低于百分之零点零五。',
    ), 'ok', 'Track-S tts-tr-num-zh-01 spoken expansion');
    eq(runGuard(
      '请把 Basel III 的资本充足率 4.75% 和 2026 年的 CPI-U 报告在周五前发给团队核对。',
      '请把 Basel three 的资本充足率百分之四点七五和二零二六年的 CPI U 报告在周五前发给团队核对。',
    ), 'ok', 'Track-S tts-tr-num-mix-01 spoken expansion');
    eq(runGuard('10', 'ten'), 'ok');
    eq(runGuard('2026', 'two thousand twenty-six'), 'ok');
    eq(runGuard('$19.99', 'nineteen dollars and ninety-nine cents'), 'ok');
    eq(runGuard('10⁻¹²', 'ten to the power of negative twelve'), 'ok');
    eq(runGuard('Dr. Smith', 'Doctor Smith'), 'ok');
    eq(runGuard(
      'Dr. Smith met Prof. Lee at 14:30 in room 204.',
      'Doctor Smith met Professor Lee at fourteen thirty in room two hundred four.',
    ), 'ok');
    eq(runGuard('Number 3 platform is ahead.', 'No. 3 platform is ahead.'), 'ok', 'No. 3 abbreviation must not trigger chatbot opener');
  });

  test('ZERO false positives on legitimate sentences that themselves start with Sure / Of course / Yes / 好的 / 当然', () => {
    eq(runGuard(
      'Of course! The express train leaves from Platform 3.',
      'Of course! The express train leaves from Platform three.',
    ), 'ok', 'legitimate Of course! input');
    eq(runGuard(
      'Sure, let us meet by the north entrance at seven thirty.',
      'Sure, let us meet by the north entrance at seven thirty.',
    ), 'ok', 'legitimate Sure, input');
    eq(runGuard(
      'OK, let us run the migration test first.',
      'Okay, let us run the migration test first.',
    ), 'ok', 'legitimate OK -> Okay input');
    eq(runGuard(
      '好的，我们下午四点前发给大家。',
      '好的，我们下午四点前发给大家。',
    ), 'ok', 'legitimate ZH 好的 input');
    eq(runGuard(
      '当然，这个方案还需要先跑完回归测试。',
      '当然，这个方案还需要先跑完回归测试。',
    ), 'ok', 'legitimate ZH 当然 input');
    // Verbatim reading of a question where transcript happened to use '.' instead of '?'
    eq(runGuard(
      'Excuse me, could you tell me which platform the express train leaves from?',
      'Excuse me, could you tell me which platform the express train leaves from.',
    ), 'ok', 'verbatim question with period punctuation must pass');
  });
});
