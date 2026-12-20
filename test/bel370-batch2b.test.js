'use strict';
// BEL-370 (Batch 2B) regression tests:
// 1. B-12: grant_speech / qwencloud_tts language-aware voice resolution + cacheKey busting
// 2. macOS Conversation SpeechTranscriber ellipsis collapse + prior-turn 2-char CJK overlap tail
// 3. iPhone Live Subtitles background PiP ECAPA LID (.cpuOnly on iOS + fallback + immediate ECAPA confirm + finish rewrites)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function loadTTSModule() {
  const engines = require(path.join(ROOT, 'build', 'tts.config.js'));
  const modelSrc = fs.readFileSync(path.join(ROOT, 'extension', 'content', 'learn-model.js'), 'utf8');
  const rulesSrc = fs.readFileSync(path.join(ROOT, 'extension', 'content', 'learn-rules.js'), 'utf8');
  const ttsSrc = fs.readFileSync(path.join(ROOT, 'extension', 'learn', 'tts.js'), 'utf8');
  const map = {};
  for (const e of engines) map[e.id] = e;
  const ctx = vm.createContext({
    window: {
      MT_TTS_ENGINES: engines,
      speechSynthesis: { getVoices: () => [] },
    },
    self: {},
    console,
    Date,
    Math,
    Promise,
    Uint8Array,
    ArrayBuffer,
    TextEncoder,
    crypto: require('node:crypto').webcrypto,
    setTimeout,
    clearTimeout,
  });
  ctx.self = ctx.window;
  const LearnModel = vm.runInContext(modelSrc + '\n;LearnModel;', ctx, { filename: 'extension/content/learn-model.js' });
  ctx.LearnModel = LearnModel;
  const LearnRules = vm.runInContext(rulesSrc + '\n;LearnRules;', ctx, { filename: 'extension/content/learn-rules.js' });
  ctx.LearnRules = LearnRules;
  const LearnTTS = vm.runInContext(ttsSrc + '\n;LearnTTS;', ctx, { filename: 'extension/learn/tts.js' });
  return { LearnTTS, engines: map };
}

test('BEL-370 B-12: grant_speech and qwencloud_tts expose native multilingual QC_FLASH_VOICES', () => {
  const engines = require(path.join(ROOT, 'build', 'tts.config.js'));
  const grant = engines.find((e) => e.id === 'grant_speech');
  const qwen = engines.find((e) => e.id === 'qwencloud_tts');
  assert.ok(grant, 'grant_speech engine exists');
  assert.ok(qwen, 'qwencloud_tts engine exists');
  assert.ok(!grant.voices.includes('aura-2-thalia-en'), 'legacy Deepgram voice removed from grant_speech');
  assert.equal(grant.voices[0], 'Jennifer', 'grant_speech defaults to native EN/multilingual Jennifer');
  assert.ok(grant.voices.includes('Cherry'), 'grant_speech includes Cherry for zh');
  assert.ok(grant.voices.includes('Ono Anna'), 'grant_speech includes Ono Anna for ja');
  assert.ok(qwen.voices.includes('Jennifer'), 'qwencloud_tts includes Jennifer for en');
  assert.ok(qwen.voices.includes('Cherry'), 'qwencloud_tts includes Cherry for zh');
});

test('BEL-370 B-12: LearnTTS.resolveVoice picks native voice per language and ignores stale Deepgram voice', () => {
  const { LearnTTS, engines } = loadTTSModule();
  const grant = engines.grant_speech;

  // Stale Deepgram voice persisted from earlier installs must be ignored
  LearnTTS.configure({ engineId: 'grant_speech', voice: 'aura-2-thalia-en' });
  assert.equal(LearnTTS.resolveVoice(grant, 'en', 'Excuse me, where is the restroom?'), 'Jennifer');
  assert.equal(LearnTTS.resolveVoice(grant, 'en-US', 'Turn left right after the elevator.'), 'Jennifer');
  assert.equal(LearnTTS.resolveVoice(grant, 'zh-CN', '电梯后面向右转。'), 'Cherry');
  assert.equal(LearnTTS.resolveVoice(grant, 'ja', 'こんにちは'), 'Ono Anna');
  assert.equal(LearnTTS.resolveVoice(grant, 'ko', '안녕하세요'), 'Sohee');

  // Empty lang falls back to script detection
  assert.equal(LearnTTS.resolveVoice(grant, '', 'Where is the restroom?'), 'Jennifer');
  assert.equal(LearnTTS.resolveVoice(grant, '', '请问洗手间在哪里？'), 'Cherry');

  // Explicit valid Qwen3 voice chosen by user is respected
  LearnTTS.configure({ engineId: 'grant_speech', voice: 'Aiden' });
  assert.equal(LearnTTS.resolveVoice(grant, 'en', 'Hello world'), 'Aiden');

  // Same for qwencloud_tts with empty voice
  const qwen = engines.qwencloud_tts;
  LearnTTS.configure({ engineId: 'qwencloud_tts', voice: '' });
  assert.equal(LearnTTS.resolveVoice(qwen, 'en', 'Good morning.'), 'Jennifer');
  assert.equal(LearnTTS.resolveVoice(qwen, 'zh', '早上好。'), 'Cherry');
});

test('BEL-370 B-12: LearnTTS cacheKey incorporates resolved voice to bust stale Mandarin-accented clips', () => {
  const { LearnTTS } = loadTTSModule();
  LearnTTS.configure({ engineId: 'grant_speech', voice: '' });
  const enKey = LearnTTS.cacheKey('Excuse me, where is the restroom?', 'en');
  const zhKey = LearnTTS.cacheKey('Excuse me, where is the restroom?', 'zh');
  assert.equal(enKey.length, 16, 'hash16 key length');
  assert.notEqual(enKey, zhKey, 'en (Jennifer) and zh (Cherry) resolved voices must not collide in cache');

  // Explicit Cherry vs default en (Jennifer) must produce distinct cache keys (auto-busting stale Mandarin clips!)
  LearnTTS.configure({ engineId: 'grant_speech', voice: 'Cherry' });
  const cherryEnKey = LearnTTS.cacheKey('Excuse me, where is the restroom?', 'en');
  assert.notEqual(enKey, cherryEnKey, 'default EN Jennifer key busts old Cherry-voiced cache key');

  // Stale legacy voice hashes identically to clean default Jennifer
  LearnTTS.configure({ engineId: 'grant_speech', voice: 'aura-2-thalia-en' });
  const staleKey = LearnTTS.cacheKey('Excuse me, where is the restroom?', 'en');
  assert.equal(staleKey, enKey, 'stale Deepgram voice resolves to identical Jennifer cacheKey');
});

test('BEL-370 Defect 1: isCjkOverlapMicroTail drops 2-char CJK suffix-overlap tail without dropping real replies', () => {
  const C = require(path.join(ROOT, 'app', 'listen-core.js'));
  assert.equal(
    C.isCjkOverlapMicroTail('请问洗手间在哪？', '哪里'),
    true,
    '2-char CJK overlap tail "哪里" after "请问洗手间在哪？" is absorbed'
  );
  assert.equal(
    C.isCjkOverlapMicroTail('请问洗手间在哪？', '好的'),
    false,
    'genuine 2-char CJK reply "好的" with no overlap is preserved'
  );
  assert.equal(
    C.isCjkOverlapMicroTail('请问洗手间在哪？', '谢谢'),
    false,
    'genuine 2-char CJK reply "谢谢" is preserved'
  );
  assert.equal(
    C.isCjkOverlapMicroTail('请问洗手间在哪？', '在哪儿'),
    false,
    '3-char CJK tail is outside the narrow 2-char micro-tail rule'
  );
  assert.equal(
    C.isCjkOverlapMicroTail('请问洗手间在哪', '哪里'),
    false,
    'unterminated sentence without final punctuation does not drop continuation'
  );
});

test('BEL-370 Defect 1: JS listen-model rescues single-word ellipsis collapse even after 7s silence finalize', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'app', 'listen-model.js'), 'utf8');
  assert.match(src, /ELLIPSIS_COLLAPSE_TTL_MS\s*=\s*12000/, '12s ellipsis collapse TTL defined');
  assert.match(src, /function isSingleWordEllipsisCollapse\(/, 'isSingleWordEllipsisCollapse defined');
  assert.match(src, /const ellipsisCollapse = isSingleWordEllipsisCollapse\(text, p\.text\);/, 'partialWorthRescue checks ellipsisCollapse');
  // Also check review.js forwards ttsKeyOwner
  const reviewSrc = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'review.js'), 'utf8');
  assert.match(reviewSrc, /keyOwner:\s*settings\.ttsKeyOwner/, 'review.js forwards keyOwner into LearnTTS.configure');
});

test('BEL-370 Defect 2: iOS ECAPA forces .cpuOnly + do/catch fallback, MTDeviceLid preserves partialCount rewrites, and audio/PiP reset utterance', () => {
  const ecapaSrc = fs.readFileSync(path.join(ROOT, 'app', 'native', 'lid-ecapa.swift'), 'utf8');
  assert.match(ecapaSrc, /#if os\(iOS\)[\s\S]*?cpuOnly = true/, 'iOS forces .cpuOnly to survive background PiP');
  assert.match(ecapaSrc, /func resetPendingUtterance\(\)/, 'MTEcapaLid exposes resetPendingUtterance');
  assert.match(ecapaSrc, /self\.bgFallbackCount \+= 1/, 'CoreML prediction catch swaps to .cpuOnly in-place');

  const speechSrc = fs.readFileSync(path.join(ROOT, 'app', 'native', 'speech-bridge.swift'), 'utf8');
  assert.match(speechSrc, /let counts = self\.partialCount[\s\S]*?self\.partialCount = \[:\]/, 'MTDeviceLid.finish snapshots partialCount before clearing');
  assert.match(speechSrc, /func resetUtterance\(\)[\s\S]*?self\.ecapa\?\.resetPendingUtterance\(\)/, 'MTDeviceLid.resetUtterance resets ECAPA pending utterance');
  assert.match(speechSrc, /func setLockedLang\(/, 'MTDeviceEmitGate exposes setLockedLang for PTT active-side protection');
  const e1Src = fs.readFileSync(path.join(ROOT, 'app', 'native', 'e1-sensevoice.swift'), 'utf8');
  assert.match(e1Src, /func cut\(\)[\s\S]*?emitGate\?\.flush/, 'MTSelfHostedTranscriber.cut flushes pending emitGate rescues before pause closes socket');

  const nsSrc = fs.readFileSync(path.join(ROOT, 'app', 'native-speech.js'), 'utf8');
  assert.match(nsSrc, /function lidPause\(on, lang\)/, 'NativeSpeech.lidPause forwards active PTT lang to native');

  const audioSrc = fs.readFileSync(path.join(ROOT, 'app', 'native', 'audio-bridge.swift'), 'utf8');
  assert.match(audioSrc, /MTDeviceLid\.shared\.resetUtterance\(\)/, 'audio route change resets pending LID utterance');

  const pipSrc = fs.readFileSync(path.join(ROOT, 'app', 'native', 'subtitle-pip.swift'), 'utf8');
  assert.match(pipSrc, /MTDeviceLid\.shared\.resetUtterance\(\)/, 'PiP activation resets pending LID utterance');

  const modelSrc = fs.readFileSync(path.join(ROOT, 'src', 'app', 'listen-model.js'), 'utf8');
  assert.match(modelSrc, /lidLangAt = \(r && r\.engine === 'ecapa'\) \? \(Date\.now\(\) - LID_CONFIRM_MS\) : Date\.now\(\);/, 'ECAPA LID confirms immediately without stacking 500ms wait');
});
