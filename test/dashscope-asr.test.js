// test/dashscope-asr.test.js — 通义千问语音转写这条形状的门禁。
//
// 为什么它需要一份自己的判据：这是**第五种**传输形状，也是第一种不走 OpenAI 兼容
// 协议的。它的两个特点都能安静地坏掉：
//
//   · 地址判定靠后缀 `/multimodal-generation/generation`。判错了不会报错 ——
//     会用 multipart 去打一个只收 JSON 的端点，服务端答 400，用户看到的是
//     「转写失败」，而真因是分派错了。
//   · 音频以 data URI 内联。厂商示例写的是 `{YOUR_AUDIO_URL}`，照文档实现会得出
//     「录音必须先上传到公网」的结论；实测（2026-08-30，真 key）它收 base64，
//     返回 200 与正确转写。这条判据把那次实测钉住，免得有人照文档「修」回去。
const { describe, test, ok, eq } = require('./harness');
const WF = require('../extension/content/wire-format.js');
const STT = require('../build/stt.config.js');

const ENDPOINT = 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation';

describe('通义千问语音转写 — 形状判定', () => {
  test('DashScope 的多模态端点判成 transcribe-dashscope', () => {
    eq(WF.formatFor(ENDPOINT, 'transcribe-dashscope'), 'transcribe-dashscope');
    // 后缀取最后两段，所以版本段怎么变都不影响
    eq(WF.formatFor('https://x.example/api/v9/services/aigc/multimodal-generation/generation',
      'transcribe-compat'), 'transcribe-dashscope');
  });

  test('家族封闭：它只可能在转写家族里出现', () => {
    // 转写引擎遇到一个对话形状的地址，**留在转写家族**：2026-11-10 起那条后缀
    // 在转写家族里明确落到 transcribe-chat-audio，绝不会变成 chat-compat ——
    // 那正是「厂商永不参与分派」这条的机械保证。
    eq(WF.formatFor('https://x.example/v1/chat/completions', 'transcribe-dashscope'), 'transcribe-chat-audio');
    // 反过来：多模态后缀在对话家族里不生效（那不是它的家族）
    eq(WF.formatFor(ENDPOINT, 'chat-compat'), 'chat-compat');
  });

  test('OpenAI 那条转写路不受影响', () => {
    eq(WF.formatFor('https://x.example/v1/audio/transcriptions', 'transcribe-dashscope'), 'transcribe-compat');
  });
});

describe('通义千问语音转写 — 注册表条目', () => {
  const e = STT.find((x) => x.id === 'qwen_asr');

  test('条目存在，且只登记 china（intl 那侧没验过）', () => {
    ok(e, 'stt.config.js 里没有 qwen_asr');
    eq(e.flavors.join(), 'china');
  });

  test('端点写全（我们不拼接任何东西）且模型名有默认值', () => {
    eq(e.defaultEndpoint, ENDPOINT);
    ok(/\/multimodal-generation\/generation$/.test(e.defaultEndpoint),
      '端点后缀变了，wire-format 的判定规则会跟着失效');
    ok(e.defaultModel, '没有默认模型 —— 用户不填就打不通');
  });

  test('要 Key，也允许填 Key', () => {
    ok(e.needsKey, '这个端点没有 key 一定 401');
    ok(e.supportsKey, 'needsKey 却不 supportsKey ⇒ 设置页会把输入框藏起来');
  });

  test('它的默认端点必须与 wire-format 的判定自洽', () => {
    // 这一条是两份文件之间的锁：改了任一边而没改另一边，这里红。
    eq(WF.formatFor(e.defaultEndpoint, e.type), 'transcribe-dashscope');
  });
});

describe('QwenCloud 转写 — chat/completions + input_audio（BEL-236 C4）', () => {
  const e = STT.find((x) => x.id === 'qwencloud_asr');
  const EP = 'https://maas.qwencloudapi.com/compatible-mode/v1/chat/completions';
  const DATA = 'data:audio/wav;base64,QUJD';

  test('条目存在，global-only，用新 type', () => {
    ok(e, 'stt.config.js 里没有 qwencloud_asr');
    eq(e.type, 'transcribe-chat-audio');
    eq(e.flavors.join(), 'global');
    eq(e.defaultEndpoint, EP);
    eq(e.defaultModel, 'qwen3-asr-flash');
  });

  test('★ 同一个 /chat/completions 后缀，在转写家族里落到新 type —— 不是 chat-compat', () => {
    eq(WF.formatFor(EP, 'transcribe-chat-audio'), 'transcribe-chat-audio');
    // 后缀优先于注册表 type：哪怕 entry 写的是 transcribe-compat，也判成新形状。
    eq(WF.formatFor(EP, 'transcribe-compat'), 'transcribe-chat-audio');
    // 对照：同一个地址在 chat 家族里仍是 chat-compat（家族封闭）。
    eq(WF.formatFor(EP, 'chat-compat'), 'chat-compat');
  });

  test('★ 请求体是 chat/completions 形状，音频在 messages[].input_audio.data', () => {
    const RS = loadRequestShape();
    const req = RS.build('transcribe-chat-audio', {
      url: EP, apiKey: 'k', model: 'qwen3-asr-flash', audioDataUri: DATA,
    });
    eq(req.isForm, false, '这条路不是 multipart');
    eq(req.headers['Content-Type'], 'application/json');
    eq(req.headers.Authorization, 'Bearer k');
    const body = JSON.parse(req.body);
    eq(body.model, 'qwen3-asr-flash');
    eq(body.messages.length, 1);
    eq(body.messages[0].role, 'user');
    eq(body.messages[0].content[0].type, 'input_audio');
    eq(body.messages[0].content[0].input_audio.data, DATA);
    // 回包是普通对话形状：choices[0].message.content
    eq(req.extract({ choices: [{ message: { content: 'hello world' } }] }), 'hello world');
  });

  test('没有音频 ⇒ no_audio，而不是发一个空 data URI', () => {
    const RS = loadRequestShape();
    const req = RS.build('transcribe-chat-audio', { url: EP, apiKey: 'k', model: 'm' });
    eq(req.error, 'no_audio');
    eq(req.body, null);
  });

  test('★ 编码三态：它要 data URI（与 dashscope 同一档，不是 base64 也不是 blob）', () => {
    const RS = loadRequestShape();
    eq(RS.audioEncoding('transcribe-chat-audio'), 'dataUri');
    ok(RS.wantsAudioDataUri('transcribe-chat-audio'));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
const vm = require('vm');
function loadRequestShape() {
  const fs = require('fs');
  // 真实的扩展页（options / review / content script / App 的 WKWebView）都有 atob。
  // 不给的话判据跑在一个我们并不出货的宿主上，红了也说明不了问题 —— 第一版就是
  // 这样红的，错误还是一句没有 code 的裸 ReferenceError。
  const ctx = {
    window: { WireFormat: WF }, WireFormat: WF, console, setTimeout, clearTimeout,
    atob: (b64) => Buffer.from(b64, 'base64').toString('latin1'),
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(require('path').join(__dirname, '..', 'extension/content/request-shape.js'), 'utf8'), ctx);
  return ctx.window.RequestShape;
}
const TTS = require('../build/tts.config.js');

describe('通义千问语音合成 — 同一地址，靠家族分开', () => {
  const e = TTS.find((x) => x.id === 'qwen_tts');

  test('条目存在，型号是 HTTP 实测可用的 qwen3-tts-flash（旧 qwen-tts 已 404）', () => {
    ok(e, 'tts.config.js 里没有 qwen_tts');
    // 2026-12-16（BEL-388）现网实测：旧型号 qwen-tts 返回 HTTP 404 "Model not exist."，
    // 同端点 qwen3-tts-flash 返回 HTTP 200 + 24kHz WAV；qwen-audio-3.0-tts-flash 仍为 WS 专属。
    eq(e.defaultModel, 'qwen3-tts-flash');
    eq(e.flavors.join(), 'china');
  });

  test('音色表保留旧 4 音色并包含 qwen3-tts-flash 实测多语种音色', () => {
    // 2026-12-16 在 dashscope.aliyuncs.com 逐一实测 HTTP 200 的 13 个音色：
    eq(e.voices.join(','), 'Cherry,Serena,Ethan,Chelsie,Jennifer,Ono Anna,Sohee,Emilien,Lenn,Sonrisa,Dolce,Alek,Andre');
  });

  test('同一个 URL：朗读引擎判成语音，转写引擎判成转写', () => {
    eq(WF.formatFor(e.defaultEndpoint, e.type), 'speech-dashscope');
    eq(WF.formatFor(e.defaultEndpoint, 'transcribe-dashscope'), 'transcribe-dashscope');
  });

  test('回包里的音频地址必须被升成 https —— 否则安全上下文里取不到', () => {
    const RS = loadRequestShape();
    const req = RS.build('speech-dashscope', { url: e.defaultEndpoint, apiKey: 'k', model: e.defaultModel, input: '你好', voice: 'Cherry' });
    ok(typeof req.audioUrlFrom === 'function', 'speech-dashscope 必须声明第二步');
    const got = req.audioUrlFrom({ output: { audio: { url: 'http://x.oss.example/a.wav' } } });
    eq(got, 'https://x.oss.example/a.wav',
      '服务端回的是 http://，扩展页是安全上下文 —— 不升级会被混合内容策略静默挡掉，'
      + '而这一条在 Node 里测不出来（那边没有该策略）');
    eq(req.audioUrlFrom({ output: {} }), '', '拿不到地址时要回空串，让调用方报 empty_audio');
  });
});

describe('会出声的对话模型 — 与专用 TTS 的差别要被判据看住', () => {
  const e = TTS.find((x) => x.id === 'openrouter_audio');

  test('条目存在，只发国际版（地址与型号名都带品牌）', () => {
    ok(e, 'tts.config.js 里没有 openrouter_audio');
    eq(e.flavors.join(), 'global');
  });

  test('请求体必须 stream:true 且 format 为 pcm16', () => {
    const RS = loadRequestShape();
    const req = RS.build('speech-audio-chat', { url: e.defaultEndpoint, apiKey: 'k', model: e.defaultModel, input: '你好', voice: 'alloy' });
    // 不加 stream 会被上游拒：「Audio output requires stream: true」
    eq(req.body.stream, true);
    // 流式下只接受 pcm16：「does not support 'wav' when stream=true」
    eq(req.body.audio.format, 'pcm16');
    ok(req.body.modalities.includes('audio'), '没声明 audio 模态就不会有声音');
    ok(typeof req.parseAudioStream === 'function', '这条路必须自带流解析');
  });

  test('裸 PCM 要被补成 WAV —— pcm16 没有容器，直接播是噪声', () => {
    const RS = loadRequestShape();
    const req = RS.build('speech-audio-chat', { url: e.defaultEndpoint, apiKey: 'k', model: e.defaultModel, input: 'hello world', voice: 'alloy' });
    const pcm = Buffer.alloc(4800, 1).toString('base64');       // 0.1s @24kHz
    const sse = 'data: ' + JSON.stringify({ choices: [{ delta: { audio: { data: pcm, transcript: 'hello world' } } }] }) + '\ndata: [DONE]\n';
    const got = req.parseAudioStream(sse);
    const b = Buffer.from(got.buf);
    eq(b.slice(0, 4).toString('latin1'), 'RIFF');
    eq(b.slice(8, 12).toString('latin1'), 'WAVE');
    eq(b.readUInt32LE(24), 24000, '采样率必须是 24000 —— 写错会让语速明显不对');
    eq(got.type, 'audio/wav');
  });

  test('它没照着念要报出来 —— 专用 TTS 不会有这个问题，对话模型会', () => {
    const RS = loadRequestShape();
    const req = RS.build('speech-audio-chat', { url: e.defaultEndpoint, apiKey: 'k', model: e.defaultModel,
      input: '请把这一整段很长的原文一字不差地念出来，它有很多很多字', voice: 'alloy' });
    const pcm = Buffer.alloc(2400, 1).toString('base64');
    // 模型答了句别的（拒绝/评论），而不是念原文
    const sse = 'data: ' + JSON.stringify({ choices: [{ delta: { audio: { data: pcm, transcript: '好的' } } }] }) + '\n';
    let code = '';
    try { req.parseAudioStream(sse); } catch (err) { code = err.code; }
    eq(code, 'spoken_mismatch', '念的内容与原文量级不符时必须失败，而不是播一句不相干的话');
  });

  test('BEL-388：parseAudioSse 拦截对话式扩写（1.53×–2.03×）、前导废话与等长答非所问', () => {
    const RS = loadRequestShape();
    const pcm = Buffer.alloc(2400, 1).toString('base64');
    const parse = (input, transcript) => {
      const req = RS.build('speech-audio-chat', {
        url: e.defaultEndpoint, apiKey: 'k', model: e.defaultModel, input, voice: 'alloy',
      });
      const sse = 'data: ' + JSON.stringify({ choices: [{ delta: { audio: { data: pcm, transcript } } }] }) + '\ndata: [DONE]\n';
      try {
        req.parseAudioStream(sse);
        return 'ok';
      } catch (err) {
        return err.code || err.message;
      }
    };

    // 1. 1.53×–2.03× 中英文聊天机器人回答（旧逻辑只看 <0.4×，全部漏放）
    eq(parse('大肚猴翻译支持哪些离线语音模型和浏览器扩展？',
      '大肚猴翻译支持本地离线语音朗读功能，并提供 Safari 和 Chrome 扩展。'), 'spoken_mismatch', '1.57× 中文问答必须拦截');
    eq(parse('The meeting starts at three o\'clock in room B.',
      'Got it, I will make sure everyone knows the meeting starts at three o\'clock in room B today.'), 'spoken_mismatch', '2.03× 英文扩写回复必须拦截');
    eq(parse('Where is the nearest subway station?',
      'You can find the nearest subway station two blocks north on Main Street.'), 'spoken_mismatch', '1.93× 英文指路回答必须拦截');
    eq(parse('Why did the server return 404? Can you explain?',
      'Sure! A 404 error means the server could not find the requested page.'), 'spoken_mismatch', 'Sure! 开头聊天回答必须拦截');
    // 2. 现网实录：前导客套废话 / 尾部废话
    eq(parse('今天下午三点在会议室讨论新版本的发布计划，请大家准时参加。',
      '好的，我明白了：今天下午三点在会议室讨论新版本的发布计划，请大家准时参加。'), 'spoken_mismatch', '前导「好的，我明白了」废话必须拦截');
    eq(parse('The system uses spaced repetition to help memory.',
      'Sure! Here is the text: The system uses spaced repetition to help memory.'), 'spoken_mismatch', '前导 Sure! Here is 废话必须拦截');
    eq(parse('The system uses spaced repetition to help memory.',
      'The system uses spaced repetition to help memory. Let me know if you need anything else!'), 'spoken_mismatch', '尾部助手机器人客套必须拦截');
    // 3. 现网实录：等长（1.00×）答非所问
    eq(parse('今天的会议在 Tokyo 举行，请准时参加。',
      '好的，我明白了，感谢提醒，我会确保准时参加。'), 'spoken_mismatch', '1.00× 等长答非所问必须拦截');
    eq(parse('What time?', 'It is noon.'), 'spoken_mismatch', '短英文答非所问必须拦截');
  });

  test('BEL-388：parseAudioSse 放行中英逐字朗读、短语、数字与常见缩写念法展开', () => {
    const RS = loadRequestShape();
    const pcm = Buffer.alloc(2400, 1).toString('base64');
    const parse = (input, transcript) => {
      const req = RS.build('speech-audio-chat', {
        url: e.defaultEndpoint, apiKey: 'k', model: e.defaultModel, input, voice: 'alloy',
      });
      const sse = 'data: ' + JSON.stringify({ choices: [{ delta: { audio: { data: pcm, transcript } } }] }) + '\ndata: [DONE]\n';
      return req.parseAudioStream(sse);
    };

    // 纯英文 / 纯中文 / 中英混合逐字朗读
    ok(parse('The quick brown fox jumps over the lazy dog.',
      'The quick brown fox jumps over the lazy dog.').buf.byteLength > 44);
    ok(parse('今天下午3点在会议室讨论2026年新版本的发布计划，请大家准时参加。',
      '今天下午三点在会议室讨论二零二六年新版本的发布计划，请大家准时参加。').buf.byteLength > 44);
    ok(parse('我们在 Tokyo 的 Shinjuku 站见面，时间是 14:30。',
      '我们在Tokyo的Shinjuku站见面，时间是十四点三十分。').buf.byteLength > 44);
    // 短数字 / 金额 / 科学计数法 / 缩写念法展开不得误杀
    ok(parse('10', 'ten').buf.byteLength > 44);
    ok(parse('2026', 'two thousand twenty-six').buf.byteLength > 44);
    ok(parse('$19.99', 'nineteen dollars and ninety-nine cents').buf.byteLength > 44);
    ok(parse('10⁻¹²', 'ten to the power of negative twelve').buf.byteLength > 44);
    ok(parse('Dr. Smith', 'Doctor Smith').buf.byteLength > 44);
    ok(parse('Dr. Smith met Prof. Lee at 14:30 in room 204.',
      'Doctor Smith met Professor Lee at fourteen thirty in room two hundred four.').buf.byteLength > 44);
    ok(parse('The precision reached 10⁻¹² in 2026.',
      'The precision reached ten to the power of negative twelve in two thousand twenty-six.').buf.byteLength > 44);
    // 服务端不回 transcript 字段时继续放行
    ok(parse('Any sentence here.', '').buf.byteLength > 44);
  });

  test('一片音频都没有时报 empty_audio，而不是产出一个空 WAV', () => {
    const RS = loadRequestShape();
    const req = RS.build('speech-audio-chat', { url: e.defaultEndpoint, apiKey: 'k', model: e.defaultModel, input: 'x', voice: 'alloy' });
    let code = '';
    try { req.parseAudioStream('data: {"choices":[{"delta":{"content":"hi"}}]}\n'); } catch (err) { code = err.code; }
    eq(code, 'empty_audio');
  });
});

describe('QwenCloud 语音合成 — 同一形状，另一个 host（BEL-236）', () => {
  const e = TTS.find((x) => x.id === 'qwencloud_tts');

  test('条目存在，global-only，端点在 maas 的 multimodal-generation 上', () => {
    ok(e, 'tts.config.js 里没有 qwencloud_tts');
    eq(e.flavors.join(), 'global', '中国版继续用 qwen_tts，这一条不许进中国包');
    eq(e.type, 'speech-dashscope');
    ok(/^https:\/\/maas\.qwencloudapi\.com\/api\/v1\/services\/aigc\/multimodal-generation\/generation$/.test(e.defaultEndpoint),
      '端点不是 maas 的多模态生成地址：' + e.defaultEndpoint);
  });

  test('模型与额度朗读档逐字相同（build/grant-models.config.js）', () => {
    eq(e.defaultModel, 'qwen3-tts-flash');
  });

  test('voices 是 qwen3-tts-flash 服务端报出的名字，不是 qwen-tts 那四个', () => {
    ok(e.voices.includes('Cherry'), '至少保留一个已验音色');
    ok(!(e.voices.length === 4 && e.voices.join(',') === 'Cherry,Serena,Ethan,Chelsie'),
      '照抄了 qwen-tts 的四音色表 —— 那是另一档模型');
  });

  test('请求体与 audioUrlFrom 与 qwen_tts 同形状', () => {
    const RS = loadRequestShape();
    const req = RS.build('speech-dashscope', { url: e.defaultEndpoint, apiKey: 'k', model: e.defaultModel, input: '你好', voice: 'Cherry' });
    eq(req.body.input.text, '你好');
    eq(req.body.input.voice, 'Cherry');
    eq(req.audioUrlFrom({ output: { audio: { url: 'http://x.oss.example/a.wav' } } }),
      'https://x.oss.example/a.wav');
  });
});

