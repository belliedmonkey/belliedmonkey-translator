// test/bel402-gemini-transcribe.test.js — BEL-402: gemini_transcribe dual production fix.
//
// Covers both production failures surfaced by BM-Model M3 (BEL-393):
//   1. RequestShape.build('transcribe-gemini').extract(d) returned "" on 41/41 live HTTP 200
//      Google Interactions (Api-Revision: 2026-05-20) replies because transcript text lives
//      under d.steps[].content[].text while d.output_text is "".
//   2. LearnSpeech.postAudio() only encoded audioDataUri (wantsAudioDataUri) and never encoded
//      raw audioBase64 + audioMime for base64-encoded formats (audioEncoding === 'base64'),
//      causing RequestShape.build('transcribe-gemini') to fail preflight with error='no_audio'.
'use strict';

const fs = require('fs');
const path = require('path');
const { loadModule, describe, test, ok, eq, deepEq, run } = require('./harness');
const WireFormat = require('../extension/content/wire-format.js');
const STT_CFG = require('../build/stt.config.js');

const ROOT = path.join(__dirname, '..');
const GEMINI_FIXTURE = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'asr', 'gemini-words.json'), 'utf8')
);
const GEMINI_ENGINE = STT_CFG.find((e) => e.id === 'gemini_transcribe');
const DASHSCOPE_ENGINE = STT_CFG.find((e) => e.id === 'qwen_asr');
const COMPAT_ENGINE = STT_CFG.find((e) => e.id === 'openai_transcribe');

class FakeFileReader {
  constructor() {
    this.result = null;
    this.onload = null;
    this.onerror = null;
  }
  readAsDataURL(blob) {
    FakeFileReader.reads += 1;
    Promise.resolve(blob.arrayBuffer()).then((ab) => {
      const mime = (blob && blob.type) || 'application/octet-stream';
      const b64 = Buffer.from(ab).toString('base64');
      this.result = `data:${mime};base64,${b64}`;
      if (this.onload) this.onload();
    }, (err) => {
      if (this.onerror) this.onerror(err);
    });
  }
}
FakeFileReader.reads = 0;

function loadSpeechStack(over = {}) {
  const calls = { fetch: [] };
  const fetchImpl = over.fetch || (async (url, init) => {
    calls.fetch.push({ url, init });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        id: 'v1_live_shape',
        status: 'completed',
        output_text: '',
        steps: [{
          type: 'model_output',
          content: [{ type: 'text', text: 'Spaced repetition works.' }],
        }],
      }),
    };
  });
  const sandbox = {
    window: {
      MT_STT_ENGINES: over.engines || [GEMINI_ENGINE, DASHSCOPE_ENGINE, COMPAT_ENGINE].filter(Boolean),
    },
    navigator: {},
    FormData,
    Blob,
    FileReader: FakeFileReader,
    fetch: fetchImpl,
    console,
    WireFormat,
    atob: (b64) => Buffer.from(b64, 'base64').toString('latin1'),
  };
  const ctx = loadModule(['content/request-shape.js', 'content/stt-state.js', 'learn/speech-input.js'], sandbox);
  return { RS: ctx.RequestShape, S: ctx.LearnSpeech, calls };
}

describe('BEL-402 — RequestShape transcribe-gemini extract(d)', () => {
  test('extracts full transcript from real recorded Google Interactions fixture (d.steps[].content[].text with output_text:"")', () => {
    const { RS } = loadSpeechStack();
    const req = RS.build('transcribe-gemini', {
      url: GEMINI_ENGINE.defaultEndpoint,
      apiKey: 'AIza-test-only-not-real',
      model: GEMINI_ENGINE.defaultModel,
      audioBase64: 'AAAA',
      audioMime: 'audio/wav',
    });
    eq(req.error, undefined);
    const out = req.extract(GEMINI_FIXTURE);
    ok(out.startsWith('This is a LibriVox recording.'), 'expected fixture opening, got: ' + out.slice(0, 60));
    ok(out.endsWith('in my mind without'), 'expected fixture ending, got: ' + out.slice(-40));
    ok(out.length > 10000, 'expected complete transcript from fixture, got len=' + out.length);
  });

  test('extracts multi-step English and Chinese steps[].content[].text cleanly and ignores non-text blocks', () => {
    const { RS } = loadSpeechStack();
    const req = RS.build('transcribe-gemini', {
      url: GEMINI_ENGINE.defaultEndpoint,
      apiKey: 'test-key',
      model: GEMINI_ENGINE.defaultModel,
      audioBase64: 'AAAA',
      audioMime: 'audio/wav',
    });

    const multiEn = {
      output_text: '',
      steps: [
        { content: [{ type: 'thought', text: 'hidden internal thought' }, { type: 'text', text: 'First sentence. ' }] },
        { content: [{ text: 'Second sentence.' }] },
      ],
    };
    eq(req.extract(multiEn), 'First sentence. Second sentence.');

    const multiZh = {
      output_text: '   ',
      steps: [
        { content: [{ type: 'text', text: '今天天气很好，' }] },
        { content: [{ type: 'text', text: '我们一起去散步吧。' }] },
      ],
    };
    eq(req.extract(multiZh), '今天天气很好，我们一起去散步吧。');
  });

  test('preserves backwards compatibility with d.output_text and d.output and guards empty payloads', () => {
    const { RS } = loadSpeechStack();
    const req = RS.build('transcribe-gemini', {
      url: GEMINI_ENGINE.defaultEndpoint,
      apiKey: 'test-key',
      model: GEMINI_ENGINE.defaultModel,
      audioBase64: 'AAAA',
      audioMime: 'audio/wav',
    });
    eq(req.extract({ output_text: 'Legacy flat output' }), 'Legacy flat output');
    eq(req.extract({ output: [{ text: 'Hel' }, { text: 'lo' }] }), 'Hello');
    eq(req.extract({ output_text: '', steps: [] }), '');
    eq(req.extract({ steps: [{ content: [{ type: 'audio' }] }] }), '');
    eq(req.extract(null), '');
  });
});

describe('BEL-402 — LearnSpeech.postAudio() end-to-end for gemini_transcribe', () => {
  test('encodes raw audioBase64 + audioMime (no data URI prefix) and returns extracted transcript', async () => {
    const { S, calls } = loadSpeechStack();
    S.configure({ engineId: 'gemini_transcribe', apiKey: 'test-key-123' });
    const rawBytes = Buffer.from('RIFFtest-wav-bytes');
    const wavBlob = new Blob([rawBytes], { type: 'audio/wav' });

    const text = await S.transcribe(wavBlob, 'wav', 'en-US');
    eq(text, 'Spaced repetition works.');
    eq(calls.fetch.length, 1);
    eq(calls.fetch[0].url, GEMINI_ENGINE.defaultEndpoint);
    eq(calls.fetch[0].init.headers['x-goog-api-key'], 'test-key-123');
    eq(calls.fetch[0].init.headers['Api-Revision'], '2026-05-20');
    eq(calls.fetch[0].init.headers['Content-Type'], 'application/json');

    const sent = JSON.parse(calls.fetch[0].init.body);
    eq(sent.model, GEMINI_ENGINE.defaultModel);
    eq(sent.input.length, 1);
    eq(sent.input[0].type, 'audio');
    eq(sent.input[0].data, rawBytes.toString('base64'), 'must send raw base64 without data: prefix');
    ok(!sent.input[0].data.startsWith('data:'), 'must never leak data URI prefix into audioBase64');
    eq(sent.input[0].mime_type, 'audio/wav');
    deepEq(sent.generation_config.transcription_config.language_codes, ['en']);
  });

  test('normalizes codec-qualified MIME (audio/webm;codecs=opus -> audio/webm) and untyped blobs via ext', async () => {
    const { S, calls } = loadSpeechStack();
    S.configure({ engineId: 'gemini_transcribe', apiKey: 'test-key-456' });

    await S.transcribe(new Blob(['opus-payload'], { type: 'audio/webm;codecs=opus' }), 'webm', 'und');
    const body1 = JSON.parse(calls.fetch[0].init.body);
    eq(body1.input[0].mime_type, 'audio/webm', 'codec parameter must be stripped for Google Interactions');
    ok(!('language_codes' in body1.generation_config.transcription_config), 'und must not assert language_codes');

    await S.transcribe(new Blob(['mp3-payload']), 'mp3', '');
    const body2 = JSON.parse(calls.fetch[1].init.body);
    eq(body2.input[0].mime_type, 'audio/mp3', 'untyped blob should infer audio/mp3 from extension');
  });

  test('LearnSpeech.test() succeeds on gemini_transcribe and populates sample from steps[].content[].text', async () => {
    const { S, calls } = loadSpeechStack();
    S.configure({ engineId: 'gemini_transcribe', apiKey: 'test-key-789' });
    const res = await S.test();
    eq(res.ok, true);
    eq(res.sample, 'Spaced repetition works.');
    eq(calls.fetch.length, 1);
    const body = JSON.parse(calls.fetch[0].init.body);
    eq(body.input[0].mime_type, 'audio/wav');
    ok(body.input[0].data.length > 100, 'toneWav should be base64-encoded');
  });

  test('regression: transcribe-dashscope still sends full data URI and transcribe-compat skips FileReader', async () => {
    const { S, calls } = loadSpeechStack({
      fetch: async (url, init) => {
        calls.fetch.push({ url, init });
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ text: 'compat ok', output: { text: 'dashscope ok' } }),
        };
      },
    });

    FakeFileReader.reads = 0;
    S.configure({ engineId: 'openai_transcribe', apiKey: 'sk-test' });
    eq(await S.transcribe(new Blob(['wav'], { type: 'audio/wav' }), 'wav', 'en'), 'compat ok');
    eq(FakeFileReader.reads, 0, 'multipart transcribe-compat must not invoke FileReader');
    ok(calls.fetch[0].init.body instanceof FormData, 'transcribe-compat must still send FormData');

    S.configure({ engineId: 'qwen_asr', apiKey: 'sk-dash' });
    eq(await S.transcribe(new Blob(['wav'], { type: 'audio/wav' }), 'wav', 'zh'), 'dashscope ok');
    eq(FakeFileReader.reads, 1);
    const dashBody = JSON.parse(calls.fetch[1].init.body);
    ok(dashBody.input.messages[0].content[0].input_audio.data.startsWith('data:audio/wav;base64,'));
  });
});

if (require.main === module) {
  run().then((pass) => process.exit(pass ? 0 : 1));
}
