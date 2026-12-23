// app/device-models.config.js — 设备内置朗读（learning-design §9.6.1）的**离线模型清单**。
//
// 与 backend.config.js 同一个纪律：地址与校验和只写这一处。模型不进仓库、不进 App 包 ——
// 首次使用时由原生（speech-bridge.swift）按这张表下载、逐文件 sha256 校验、解包到
// Application Support/mt-speech/<dir>/。换模型 = 用 scripts/pack-device-models.js 重打包、改这里的
// sha256/size/url；旧包因安装戳名含 sha256 会被视为未安装、自动重下。
//
// url 分 flavor（运行时按 window.MT_FLAVOR / providers.gen.js 取）：**两个 flavor 现在都走魔搭 ModelScope**
// （2026-10-01 改；同一份 zip、同一个 sha256，只换托管）。原先 global 走 GitHub Releases ——
// 美国出口实测 13–14 MB/s，但国内直连只有 20–40 KB/s（2026-10-01 在 ZHAO的iPhone 上实测 ≈1%/分钟，
// 67 MB 要下约 1 小时）。魔搭实测：国内 6.4 MB/s、美国出口 6.4–6.9 MB/s（67 MB ≈ 10 s），
// 首字节比 GitHub 多约 1 s ⇒ 用「国外慢约一倍」换掉最坏的那一格（国际版包 + 国内网络）。
// 字节来自 cdn-lfs-cn-1.modelscope.cn（中国 CDN，没有国际节点；modelscope.com 只是 .cn 的英文入口）。
//
// 2026-10-03：**换成 Kokoro（int8 多语）**。zh 与 en 两条共用同一个包与同一个目录 ——
// 原生按 `dir` 里的安装戳判「装过没有」，所以只会下一次。为什么是一份多语模型：
// sherpa-onnx 的 kokoro 词表按**字符区间**自己分流中英（kokoro-multi-lang-lexicon.cc 的
// expr_chinese / expr_not_chinese），一个引擎就够，而 `lang` 只是给 espeak 的语言提示
// （cmn / en-us）⇒ 两条清单各带一个提示、共用一份权重。
// 装机实测（本机 Mac + Python sherpa-onnx，见 docs/learning-design.md §9.6.1）：
// int8 一个引擎峰值 RSS ≈460 MB、24 kHz、RTF 0.5–1.1；**所以原生侧只留当前语言那一个引擎**
// （切语言重装 1–2 s），两个语言同时驻留会被 iOS jetsam 杀。
// 尺寸：老 Piper 两条 67 MB×2=134 MB，新包 140 MB 一条覆盖中英 —— 下载量与原来同量级。
// 模型下载地址（2026-10-05 起对客户端不可见；BEL-433 国际/中国兜底分流）：
// 编译进包的兜底值一律走自家域名中继 —— 反编译只看到自家域名，不知道实际从哪拉的：
//   - china：严格走 MT_MODEL_RELAY（api.belliedmonkey.com/models/），不出现 api.belliedmonkey.cc
//   - global：已上国际 CF Worker 白名单并实测 302 的文件走 MT_MODEL_RELAY_GLOBAL
//     （api.belliedmonkey.cc/models/）；未上白名单的文件保留 MT_MODEL_RELAY
// 真实地址存在两处：
//   1. bt_model_sources 表（优先路，model-sources.js 运行时查询替换）
//   2. 服务端中继（CF Worker api.belliedmonkey.cc / Caddy api.belliedmonkey.com，部署侧）
// 这里的 URL 是「服务器连不上时的最后兜底」—— 不暴露真实第三方托管。
var MT_MODEL_RELAY = 'https://api.belliedmonkey.com/models/';
var MT_MODEL_RELAY_GLOBAL = 'https://api.belliedmonkey.cc/models/';
function mtModelRelayFor(flavor) {
  return flavor === 'china' ? MT_MODEL_RELAY : MT_MODEL_RELAY_GLOBAL;
}
// 2026-12-21（BEL-471 v2 Phase 2）：升级至 Kokoro K4b 精简中英包（62.4 MB，较旧包减重 55%）。
// 去除 Sherpa 旧路径冗余的 espeak-ng-data / jieba dict，改为原生零堆 mmap BML1 词典（lexicon_zh_en.bin）
// + 系统零体积 NLTokenizer 词切分 + 7 声线 voices_7spk.bin；老版本客户端安装戳含旧 sha256，升级后按需自动换新。
var MT_KOKORO_PACK = {
  path: 'kokoro-zh-en-k4b-bel471-v1.zip', size: 65464127,
  sha256: 'cb4db3d11b5a494667919c83eee493cf0ff2ee987f69e93851ed0109d475b9c3',
  url: {
    global: MT_MODEL_RELAY_GLOBAL + 'kokoro-zh-en-k4b-bel471-v1.zip',
    china: MT_MODEL_RELAY + 'kokoro-zh-en-k4b-bel471-v1.zip',
  },
  urlAlt: {
    global: MT_MODEL_RELAY_GLOBAL + 'kokoro-zh-en-k4b-bel471-v1.zip?src=other',
    china: MT_MODEL_RELAY + 'kokoro-zh-en-k4b-bel471-v1.zip?src=other',
  },
};
var MT_DEVICE_TTS_MODELS = [
  {
    // BEL-414（2026-12-18 商用干净离线泰语 TTS）：MakHam Paradee INT8（Apache-2.0 权重 + FastThaiG2P
    // Apache-2.0 62k 词典 + CC-BY-4.0 数据集署名），7.50 MB zip 替代禁商用 CC-BY-NC vits-mms-tha（100.3 MB）。
    // 原生经 app/native/ort-tts.swift 直推 onnxruntime（24 kHz、RTF 0.027–0.035、< 30 MB 内存、0 OOV）。
    lang: 'th', dir: 'paradee-thai', type: 'paradee', dataDir: '',
    model: 'model.int8.onnx', tokens: 'config.json', lexicon: 'thai-lexicon.tsv',
    files: [{
      path: 'paradee-thai-int8-bel414-v1.zip', size: 7868020,
      sha256: '4ff5f453552de4c72026b4042d6b0d9afe6c8d09c8dcbc82e42b1cc93e8e7292',
      url: {
        global: MT_MODEL_RELAY_GLOBAL + 'paradee-thai-int8-bel414-v1.zip',
        china: MT_MODEL_RELAY + 'paradee-thai-int8-bel414-v1.zip',
      },
      urlAlt: {
        global: MT_MODEL_RELAY_GLOBAL + 'paradee-thai-int8-bel414-v1.zip?src=other',
        china: MT_MODEL_RELAY + 'paradee-thai-int8-bel414-v1.zip?src=other',
      },
    }],
  },
  {
    lang: 'zh', dir: 'kokoro-zh-en', type: 'kokoro', kokoroLang: 'cmn',
    model: 'model.int8.onnx', tokens: 'tokens.txt', dataDir: '',
    voices: 'voices_7spk.bin', dictDir: '', lexicon: 'lexicon_zh_en.bin',
    files: [MT_KOKORO_PACK],
  },
  {
    lang: 'en', dir: 'kokoro-zh-en', type: 'kokoro', kokoroLang: 'en-gb',
    model: 'model.int8.onnx', tokens: 'tokens.txt', dataDir: '',
    voices: 'voices_7spk.bin', dictDir: '', lexicon: 'lexicon_zh_en.bin',
    files: [MT_KOKORO_PACK],
  },
];

// BEL-471 v2 Phase 2：6 门商用干净欧语 Piper 1.5 INT8 可选离线包（MIT / CC0 / CC-BY-4.0 / BSD，
// 零新增运行时 —— 复用既有 SherpaOnnxOfflineTts vits 管线，20–35× 实时，每包约 21 MB）。
// 标记 optional:true，绝不在默认下载路径里强制拉取，由用户按语种在设置页按需下载/删除。
var MT_DEVICE_TTS_EU_MODELS = [
  {
    lang: 'de', dir: 'piper-de-thorsten', type: 'vits', optional: true,
    model: 'model.int8.onnx', tokens: 'tokens.txt', dataDir: 'espeak-ng-data',
    files: [{
      path: 'piper-de-thorsten-int8-bel471-v1.zip', size: 22642455,
      sha256: 'f1ebe79415595c111651d666b40f1011b494a47b1c95b46efac9081926610841',
      url: {
        global: MT_MODEL_RELAY_GLOBAL + 'piper-de-thorsten-int8-bel471-v1.zip',
        china: MT_MODEL_RELAY + 'piper-de-thorsten-int8-bel471-v1.zip',
      },
      urlAlt: {
        global: MT_MODEL_RELAY_GLOBAL + 'piper-de-thorsten-int8-bel471-v1.zip?src=other',
        china: MT_MODEL_RELAY + 'piper-de-thorsten-int8-bel471-v1.zip?src=other',
      },
    }],
  },
  {
    lang: 'fr', dir: 'piper-fr-siwis', type: 'vits', optional: true,
    model: 'model.int8.onnx', tokens: 'tokens.txt', dataDir: 'espeak-ng-data',
    files: [{
      path: 'piper-fr-siwis-int8-bel471-v1.zip', size: 22274134,
      sha256: 'ca80c664b48d2a10a1085cf544363621ce47c69525b2b809fdd7ad9a2bcf3610',
      url: {
        global: MT_MODEL_RELAY_GLOBAL + 'piper-fr-siwis-int8-bel471-v1.zip',
        china: MT_MODEL_RELAY + 'piper-fr-siwis-int8-bel471-v1.zip',
      },
      urlAlt: {
        global: MT_MODEL_RELAY_GLOBAL + 'piper-fr-siwis-int8-bel471-v1.zip?src=other',
        china: MT_MODEL_RELAY + 'piper-fr-siwis-int8-bel471-v1.zip?src=other',
      },
    }],
  },
  {
    lang: 'es', dir: 'piper-es-davefx', type: 'vits', optional: true,
    model: 'model.int8.onnx', tokens: 'tokens.txt', dataDir: 'espeak-ng-data',
    files: [{
      path: 'piper-es-davefx-int8-bel471-v1.zip', size: 22580709,
      sha256: '0089186aaec19d55bbc5ff1faba3517d25eafa920ca0308b9f72d989f4bcc8f7',
      url: {
        global: MT_MODEL_RELAY_GLOBAL + 'piper-es-davefx-int8-bel471-v1.zip',
        china: MT_MODEL_RELAY + 'piper-es-davefx-int8-bel471-v1.zip',
      },
      urlAlt: {
        global: MT_MODEL_RELAY_GLOBAL + 'piper-es-davefx-int8-bel471-v1.zip?src=other',
        china: MT_MODEL_RELAY + 'piper-es-davefx-int8-bel471-v1.zip?src=other',
      },
    }],
  },
  {
    lang: 'it', dir: 'piper-it-paola', type: 'vits', optional: true,
    model: 'model.int8.onnx', tokens: 'tokens.txt', dataDir: 'espeak-ng-data',
    files: [{
      path: 'piper-it-paola-int8-bel471-v1.zip', size: 22290870,
      sha256: '06197b3c88e82dfc790c1a01ffa4a6e4313fccc480ef93a2d4016cf8a2bbea81',
      url: {
        global: MT_MODEL_RELAY_GLOBAL + 'piper-it-paola-int8-bel471-v1.zip',
        china: MT_MODEL_RELAY + 'piper-it-paola-int8-bel471-v1.zip',
      },
      urlAlt: {
        global: MT_MODEL_RELAY_GLOBAL + 'piper-it-paola-int8-bel471-v1.zip?src=other',
        china: MT_MODEL_RELAY + 'piper-it-paola-int8-bel471-v1.zip?src=other',
      },
    }],
  },
  {
    lang: 'pt', dir: 'piper-pt-faber', type: 'vits', optional: true,
    model: 'model.int8.onnx', tokens: 'tokens.txt', dataDir: 'espeak-ng-data',
    files: [{
      path: 'piper-pt-faber-int8-bel471-v1.zip', size: 22339218,
      sha256: 'be115c9b361f75e125f5bc36d1faf2b17699d48fdf34408c8a4df6abf15d20e2',
      url: {
        global: MT_MODEL_RELAY_GLOBAL + 'piper-pt-faber-int8-bel471-v1.zip',
        china: MT_MODEL_RELAY + 'piper-pt-faber-int8-bel471-v1.zip',
      },
      urlAlt: {
        global: MT_MODEL_RELAY_GLOBAL + 'piper-pt-faber-int8-bel471-v1.zip?src=other',
        china: MT_MODEL_RELAY + 'piper-pt-faber-int8-bel471-v1.zip?src=other',
      },
    }],
  },
  {
    lang: 'ru', dir: 'piper-ru-dmitri', type: 'vits', optional: true,
    model: 'model.int8.onnx', tokens: 'tokens.txt', dataDir: 'espeak-ng-data',
    files: [{
      path: 'piper-ru-dmitri-int8-bel471-v1.zip', size: 22337589,
      sha256: '927b8b3b4fe154cb098323d5ba50ffbc0a9a372177030b176f7c72e9a1006916',
      url: {
        global: MT_MODEL_RELAY_GLOBAL + 'piper-ru-dmitri-int8-bel471-v1.zip',
        china: MT_MODEL_RELAY + 'piper-ru-dmitri-int8-bel471-v1.zip',
      },
      urlAlt: {
        global: MT_MODEL_RELAY_GLOBAL + 'piper-ru-dmitri-int8-bel471-v1.zip?src=other',
        china: MT_MODEL_RELAY + 'piper-ru-dmitri-int8-bel471-v1.zip?src=other',
      },
    }],
  },
];

// BEL-471 v2 Phase 2：Mac 旗舰端侧神经语音（Qwen3-TTS 0.6B 8-bit MLX，Apache-2.0，10 语 9 音色，24 kHz）。
// 仅在 Apple Silicon + ≥16 GB RAM + macOS 14+ 的 Mac 上经独立加载插件 MTQwen3TTS.bundle 本地推理；
// iOS / iPadOS 不链接 MLX，也不向用户展示该卡位。标记 optional:true 与 lang:'qwen3'，绝不触发自动下载。
var MT_MAC_FLAGSHIP_TTS_MODEL = {
  lang: 'qwen3',
  langs: ['zh', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'it', 'pt', 'ru'],
  dir: 'qwen3-tts-06b',
  type: 'qwen3_mlx',
  model: 'model.safetensors',
  tokens: 'config.json',
  dataDir: 'speech_tokenizer',
  voices: ['Vivian', 'Serena', 'Uncle_Fu', 'Ryan', 'Aiden', 'Ono_Anna', 'Sohee', 'Eric', 'Dylan'],
  defaultVoice: 'Vivian',
  minTier: 'desktop_pro',
  macOnly: true,
  optional: true,
  files: [{
    path: 'qwen3-tts-06b-8bit-bel471-v1.zip', size: 1970840115,
    sha256: '37e3ef087e277d9fbd4e219ca12a6292adce70a31385f5a334c5db11aca4374f',
    url: {
      global: MT_MODEL_RELAY_GLOBAL + 'qwen3-tts-06b-8bit-bel471-v1.zip',
      china: MT_MODEL_RELAY + 'qwen3-tts-06b-8bit-bel471-v1.zip',
    },
    urlAlt: {
      global: MT_MODEL_RELAY_GLOBAL + 'qwen3-tts-06b-8bit-bel471-v1.zip?src=other',
      china: MT_MODEL_RELAY + 'qwen3-tts-06b-8bit-bel471-v1.zip?src=other',
    },
  }],
};

function mtResolveModelList(list, flavor) {
  const f = flavor === 'china' ? 'china' : 'global';
  return (list || []).map((m) => Object.assign({}, m, {
    files: m.files.map((x) => Object.assign({}, x, {
      url: typeof x.url === 'string' ? x.url : x.url[f],
      ...(x.urlAlt ? { urlAlt: typeof x.urlAlt === 'string' ? x.urlAlt : x.urlAlt[f] } : {}),
    })),
  }));
}

// 给原生的形状：核心轻量包（Paradee Thai + Kokoro K4b），不含可选大包，防默认路径误下 2+ GB。
function mtDeviceTtsModelsFor(flavor) {
  return mtResolveModelList(MT_DEVICE_TTS_MODELS, flavor);
}

function mtDeviceTtsEuModelsFor(flavor) {
  return mtResolveModelList(MT_DEVICE_TTS_EU_MODELS, flavor);
}

function mtMacFlagshipTtsFor(flavor) {
  return mtResolveModelList([MT_MAC_FLAGSHIP_TTS_MODEL], flavor)[0];
}

// 全量离线朗读包清单（核心 + 6 欧语 Piper + Mac 旗舰 Qwen3），用于探测已装体积与按包定向下载。
function mtDeviceTtsAllModelsFor(flavor) {
  return mtResolveModelList(
    MT_DEVICE_TTS_MODELS.concat(MT_DEVICE_TTS_EU_MODELS, [MT_MAC_FLAGSHIP_TTS_MODEL]),
    flavor
  );
}

// ── 语种识别（LID）模型（§9.6.1.3，2026-10-07）────────────────────────────────
// 听译里「谁在说哪门语言」由它判（sherpa-onnx 自带 SLID，whisper tiny）—— 不再用手写文字系/置信度规则。
// 一个 zip 装两个 onnx（encoder + decoder），App 解到 Application Support/mt-lid/<dir>/。
// 托管与 TTS 模型同一处（ModelScope belliedmonkey-device-models，经 api.belliedmonkey.com/models/ 中转）。
// 默认引擎 = SpeechBrain ECAPA 12-Lang 微调版（BEL-412 v3，2026-12-17 晋升替代未微调 107 类原版）。
// 为什么用 ECAPA 而不是 whisper-tiny（2026-10-08 Mac 外放→麦克风实测）：whisper-tiny 天生偏中文，
// 泰语开头易误判 `zh`；ECAPA 每场判词变更恒为 1 次、CPU 更低、Apache-2.0。
// 为什么晋升到 12-Lang v3（BEL-412 / BEL-379，2026-12-17）：原版 107 类在低音量外放与短句下易滞后或卡语种；
// v3 在 FLEURS（CC-BY-4.0）+ Common Voice 17（CC0-1.0）+ 冻结教师跨视角蒸馏微调并烘焙 T_policy=0.65，
// 双语料 16/16 全胜（vol58_1s +12.9pp / quiet32_1s +13.4pp，12 语 Clean 0 回退），iPhone 真机 4:5 PiP
// vol 38 实测修复 T2 英文丢 80%、T5「好的。」误判英文、T9 中文丢前半句。
// 产物是 .mlmodelc **目录**（包内文件名仍为 SpeechBrainECAPAVoxLingua107.mlmodelc + 12 语 labels.json，
// 零 Swift 代码改动，老客户端靠 .installed-<sha256> 升级后自动更新）⇒ 打成 zip 走与其它模型同一条下载/校验通道。
// 产物支持 BEL-454 跨系统 ONNX（ecapa_12lang_v3.onnx，iOS 16.4 / macOS 13.3 全覆盖，Apple Silicon 实测冷启 62.7 ms / 9× 快于 CoreML）
// 与历史 CoreML 包（.mlmodelc）自动双兼容；待中继上架 ONNX 压缩包后经 bt_model_sources 热切换。
// 来源（写在这里而不是字段里：清单字段会被「零硬编码文案」当文案检查）：
//   基座 speechbrain/lang-id-voxlingua107-ecapa（Apache-2.0）
//   微调语料 google/fleurs（CC-BY-4.0）+ fsicoli/common_voice_17_0（CC0-1.0）
var MT_DEVICE_LID = {
  kind: 'lid', dir: 'speechbrain-ecapa', engine: 'ecapa',
  model: 'ecapa_12lang_v3.onnx',
  files: [{
    path: 'speechbrain-ecapa-12lang-onnx-v3.zip', size: 80105855,
    sha256: '861e0db3f84f0b46a561ffd925d6c4c28f536591f9e123b4ccd9d48706830120',
    url: {
      // BEL-454：跨 OS ONNX FP32 v3（iOS 16.4 / macOS 13.3），global 走 .cc、china 走 .com。
      global: MT_MODEL_RELAY_GLOBAL + 'speechbrain-ecapa-12lang-onnx-v3.zip',
      china: MT_MODEL_RELAY + 'speechbrain-ecapa-12lang-onnx-v3.zip',
    },
    urlAlt: {
      global: MT_MODEL_RELAY_GLOBAL + 'speechbrain-ecapa-12lang-onnx-v3.zip?src=other',
      china: MT_MODEL_RELAY + 'speechbrain-ecapa-12lang-onnx-v3.zip?src=other',
    },
  }],
};

// 开发开关用的旧引擎（`lidEngine = 'whisper'`）：保留但不默认。whisper 判词乱跳那条路带着
// 「开头可能落一行错语言」的已知缺口，只在需要对照时用。
var MT_DEVICE_LID_WHISPER = {
  kind: 'lid', dir: 'sherpa-onnx-whisper-tiny', engine: 'whisper',
  encoder: 'tiny-encoder.int8.onnx', decoder: 'tiny-decoder.int8.onnx',
  files: [{
    path: 'sherpa-onnx-whisper-tiny.zip', size: 60311200,
    sha256: 'ae0ba8b75d2f0d299807a41915d66a329c01cb5459832879d22a28411a684501',
    url: {
      // BEL-433：api.belliedmonkey.cc 尚未白名单放行 whisper-tiny（实测 404），global 保留 MT_MODEL_RELAY。
      global: MT_MODEL_RELAY + 'sherpa-onnx-whisper-tiny.zip',
      china: MT_MODEL_RELAY + 'sherpa-onnx-whisper-tiny.zip',
    },
  }],
};

// 给原生的形状：url 按 flavor 解开成一个字符串（同上）。
// 默认 ECAPA（`MT_DEVICE_LID`）；opts.engine === 'whisper' ⇒ 开发开关走旧引擎。
// ECAPA 另把「只比这两门」与阈值一起给原生（那条路只比用户选的两门，取 log 概率差 LLR）。
function mtDeviceLidModelsFor(flavor, opts) {
  const f = flavor === 'china' ? 'china' : 'global';
  const o = opts || {};
  const base = o.engine === 'whisper' ? MT_DEVICE_LID_WHISPER : MT_DEVICE_LID;
  const out = Object.assign({}, base, {
    engine: base.engine,
    files: base.files.map((x) => Object.assign({}, x, {
      url: typeof x.url === 'string' ? x.url : x.url[f],
      ...(x.urlAlt ? { urlAlt: typeof x.urlAlt === 'string' ? x.urlAlt : x.urlAlt[f] } : {}),
    })),
  });
  if (base.engine === 'ecapa') {
    out.langs = (o.langs || []).filter(Boolean).slice(0, 2);
    out.threshold = Number(o.threshold) > 0 ? Number(o.threshold) : 6;
    out.cpuOnly = !!o.cpuOnly;
    out.trace = !!o.trace;
    // 轻量修正开关（H2）：L-16 做「方向核实」时要能关掉对比；默认开。
    out.rewriteFix = o.rewriteFix !== false;
  }
  return out;
}

// ── 语音活动检测（VAD，2026-10-07；BEL-415 晋升 Silero VAD v5 2026-12-18）─────────
// 听译里「这一段到底是不是人在说话」由 silero VAD 判：**只有它判为语音的片段才喂 LID**
// （`MTDeviceLid`），同时与 SenseVoice / Whisper 8-Lang 共享同一份 ONNX 权重文件。
// 为什么升级到 Silero VAD v5（2.21 MB，MIT；替代原 629 KB v4）：
//   2026-12-18 Apple Silicon 原生 SherpaOnnxC 1.13.8 14 轨道实测：10 语音工况平均 F1
//   79.30% → 93.58%（+14.28pp，vol38 +15.7pp / vol28 +44.1pp / pink_5db +8.2pp /
//   babble_10db +13.4pp，静音与 -20 dB 粉噪 FAR 0.0%）；下游 12 轮 SenseVoice v4 彻底消除
//   vol58/vol38 轮次黏连（7/6 → 12/12 轮）并将 vol28 MER 腰斩（25.16% → 12.58%）。
// 文件名改用 `silero_vad_v5.onnx`（不复用 `silero_vad.onnx`），避免与 bt_model_sources 旧表行冲突；
// 老版本客户端安装戳含旧 sha256，升级后自动下载 v5；拿不到它时听译不会瘫：退回能量门（RMS）。
var MT_DEVICE_VAD = {
  kind: 'vad', dir: 'silero-vad',
  model: 'silero_vad_v5.onnx',
  files: [{
    path: 'silero_vad_v5.onnx', size: 2313101,
    sha256: '6b99cbfd39246b6706f98ec13c7c50c6b299181f2474fa05cbc8046acc274396',
    url: {
      // BEL-433/BEL-415：global 走国际中继 api.belliedmonkey.cc（实测 206）；china 留 api.belliedmonkey.com。
      global: MT_MODEL_RELAY_GLOBAL + 'silero_vad_v5.onnx',
      china: MT_MODEL_RELAY + 'silero_vad_v5.onnx',
    },
    // BEL-328/433/415：备源 = 对应 flavor 中继的 `?src=other`，与 LID 逐字同形。按 IP 选源由服务端
    // 中继做，真实托管不写在这里；客户端只认得自家中继域（global=api.belliedmonkey.cc，china=api.belliedmonkey.com）。
    urlAlt: {
      global: MT_MODEL_RELAY_GLOBAL + 'silero_vad_v5.onnx?src=other',
      china: MT_MODEL_RELAY + 'silero_vad_v5.onnx?src=other',
    },
  }],
};

// 给原生的形状：url / urlAlt 按 flavor 解开成字符串（原生不认 flavor）。
// BEL-328：VAD 之前只解了 url，与 LID 不同形；换边下载会拿到对象而不是字符串。
function mtDeviceVadFor(flavor) {
  const f = flavor === 'china' ? 'china' : 'global';
  return Object.assign({}, MT_DEVICE_VAD, {
    files: MT_DEVICE_VAD.files.map((x) => Object.assign({}, x, {
      url: typeof x.url === 'string' ? x.url : x.url[f],
      ...(x.urlAlt ? { urlAlt: typeof x.urlAlt === 'string' ? x.urlAlt : x.urlAlt[f] } : {}),
    })),
  });
}


// ── SenseVoice ASR（BEL-19 E1，SPEC-E1 2026-10-25；BEL-413 Wave 1.2A v4 晋升 2026-12-18）────
// A 层：Release 由 schema `zhAsrE1` 开；Debug 测试桥与设置开关写同一 schema 键。
// 只在臂 `e1_b1` 且会话 zh 路需要定稿时触发下载（对齐「仅 SV 组下」）。
// 走自家双域中继（global=api.belliedmonkey.cc，china=api.belliedmonkey.com）+ `?src=other` 备源；
// 中国版 url/urlAlt **不得**直连境外模型托管（只许中继）。
// BEL-473 Wave 3 Tier 2 v5.1（2026-12-21）：Pack A SenseVoice-Small 低音量微调晋升包（FunASR-Model-License-1.1
// 基座 + AISHELL-1 Apache-2.0 + FLEURS/LibriSpeech CC-BY-4.0 + CV17 CC0-1.0）；真机 iPhone 控变量 A/B 实测
// 室温静音 6s 零幻觉（v4 误吐 "."/"그." → v5.1 空串），中英混读修偏（"PR review" 100% 命中，v4 误识别为 "TER review"），
// 低音量 -12 dB 英文与韩语零回退。三路镜像与双域 302 中继 8/8 回读验真通过。
// 老版本客户端安装戳含旧 sha256，升级后自动后台拉取新包并原子换入。
var MT_DEVICE_SENSEVOICE = {
  kind: 'sensevoice', dir: 'sherpa-onnx-sense-voice',
  model: 'model.int8.onnx',
  tokens: 'tokens.txt',
  // VAD 臂名（与原生 MTE1VadLock.armName 同字）—— 单测钉
  vadArm: 'sil0.5_thr0.3_max8',
  vad: { minSilenceDuration: 0.5, threshold: 0.3, maxSpeechDuration: 8 },
  files: [{
    path: 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-bel473-v51.zip',
    // BEL-473 v5.1 真包标定 2026-12-21：扁平 zip（model.int8.onnx + tokens.txt + MODEL_LICENSE + NOTICE-BEL473-DATA.txt）
    size: 160284411,
    sha256: 'd4ccb57add2b548bcbadb57bacb40e0e46b8dfc13ddb84ca933030c81f04d994',
    url: {
      global: MT_MODEL_RELAY_GLOBAL + 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-bel473-v51.zip',
      china: MT_MODEL_RELAY + 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-bel473-v51.zip',
    },
    urlAlt: {
      global: MT_MODEL_RELAY_GLOBAL + 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-bel473-v51.zip?src=other',
      china: MT_MODEL_RELAY + 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-bel473-v51.zip?src=other',
    },
  }],
};

function mtDeviceSenseVoiceFor(flavor) {
  const f = flavor === 'china' ? 'china' : 'global';
  return Object.assign({}, MT_DEVICE_SENSEVOICE, {
    files: MT_DEVICE_SENSEVOICE.files.map((x) => Object.assign({}, x, {
      url: typeof x.url === 'string' ? x.url : x.url[f],
      ...(x.urlAlt ? { urlAlt: typeof x.urlAlt === 'string' ? x.urlAlt : x.urlAlt[f] } : {}),
    })),
  });
}

// ── Whisper 8-Lang ASR Pack B（BEL-413 Wave 1.2B，domain-design §2.4 Rule 9 已签字）────
// 非对称双包：与 Pack A（SenseVoice，zh/en/ja/ko/yue）互补，覆盖 th/ar/ru/fr/de/es/pt/it（含 zh/en 回放）。
// 架构为 12-decoder QUInt8（encoder + decoder + tokens），复用锁死 Silero VAD（sil0.5_thr0.3_max8），
// 与 Pack A 严格互斥驻留内存（Single-Offline-ASR-in-RAM）。
// 首发权重：v1（2026-12-18 用户拍板选定，全 8 语三档均值最佳：clean 14.31% / vol58 35.56% / vol38 47.53%
// [-16.00pp]，静音守卫 20/20 零幻觉；MIT 基座与教师 + 商用干净开源人声）。默认关闭（arm=sa），按需显式开启。
var MT_DEVICE_WHISPER = {
  kind: 'whisper', dir: 'sherpa-onnx-whisper-small-8lang',
  encoder: 'small-encoder.int8.onnx',
  decoder: 'small-decoder.int8.onnx',
  tokens: 'small-tokens.txt',
  langs: ['th', 'ar', 'ru', 'fr', 'de', 'es', 'pt', 'it'],
  vadArm: 'sil0.5_thr0.3_max8',
  vad: { minSilenceDuration: 0.5, threshold: 0.3, maxSpeechDuration: 8 },
  files: [{
    path: 'sherpa-onnx-whisper-small-12lang-bel468-v3.1.zip',
    // BEL-468 12 语 WiSE-FT v3.1（0.75*BEL-450-v3 + 0.25*v0）真包标定 2026-12-20：扁平 zip（encoder/decoder int8 + tokens + MIT + NOTICE）
    size: 195172778,
    sha256: '0233c9ce97cb45fc4866eb5a6e5941fdc5848656d9af71941ff120650f0c2569',
    url: {
      global: MT_MODEL_RELAY_GLOBAL + 'sherpa-onnx-whisper-small-12lang-bel468-v3.1.zip',
      china: MT_MODEL_RELAY + 'sherpa-onnx-whisper-small-12lang-bel468-v3.1.zip',
    },
    urlAlt: {
      global: MT_MODEL_RELAY_GLOBAL + 'sherpa-onnx-whisper-small-12lang-bel468-v3.1.zip?src=other',
      china: MT_MODEL_RELAY + 'sherpa-onnx-whisper-small-12lang-bel468-v3.1.zip?src=other',
    },
  }],
};

function mtDeviceWhisperFor(flavor) {
  const f = flavor === 'china' ? 'china' : 'global';
  return Object.assign({}, MT_DEVICE_WHISPER, {
    files: MT_DEVICE_WHISPER.files.map((x) => Object.assign({}, x, {
      url: typeof x.url === 'string' ? x.url : x.url[f],
      ...(x.urlAlt ? { urlAlt: typeof x.urlAlt === 'string' ? x.urlAlt : x.urlAlt[f] } : {}),
    })),
  });
}

// ── 端侧语义轮次检测（Smart Turn v3.2 BM12，BEL-415B，domain-design §2.4 Rule 11）──
// 12 语低音量外放微调 INT8 ONNX（9.80 MB，BSD-2-Clause 基座 + FLEURS CC-BY-4.0 / CV17 CC0-1.0）。
// 叠挂在 Silero VAD v5 + MTUtteranceFinalizer 之上：250 ms 静默处判别完句（省约 350 ms 延迟）
// 或句中停顿（延窗至 1,000 ms 防误切）；缺包/卸载/内存告警时静默回退 BEL-408 标准窗，绝不阻塞听译。
var MT_DEVICE_SMART_TURN = {
  kind: 'turn', dir: 'smart-turn-bm12',
  model: 'smart-turn-v3.2-bm12.int8.onnx',
  files: [{
    path: 'smart-turn-v3.2-bm12.int8.onnx',
    // BEL-415B 2026-12-18：全 12 语微调 INT8 ONNX，FLEURS test Clean AUC 0.969 / vol38 0.924 / th 0.953
    size: 10271212,
    sha256: '1f2c5874b20fa36550dfbad48303500d4bfd2b489a55bd2f3448b767f639082d',
    url: {
      global: MT_MODEL_RELAY_GLOBAL + 'smart-turn-v3.2-bm12.int8.onnx',
      china: MT_MODEL_RELAY + 'smart-turn-v3.2-bm12.int8.onnx',
    },
    urlAlt: {
      global: MT_MODEL_RELAY_GLOBAL + 'smart-turn-v3.2-bm12.int8.onnx?src=other',
      china: MT_MODEL_RELAY + 'smart-turn-v3.2-bm12.int8.onnx?src=other',
    },
  }],
};

function mtDeviceSmartTurnFor(flavor) {
  const f = flavor === 'china' ? 'china' : 'global';
  return Object.assign({}, MT_DEVICE_SMART_TURN, {
    files: MT_DEVICE_SMART_TURN.files.map((x) => Object.assign({}, x, {
      url: typeof x.url === 'string' ? x.url : x.url[f],
      ...(x.urlAlt ? { urlAlt: typeof x.urlAlt === 'string' ? x.urlAlt : x.urlAlt[f] } : {}),
    })),
  });
}

// ── BEL-452：欧语高精大包（Parakeet TDT 0.6B v3 INT8，CC-BY-4.0）──────────────────
// 2026-12-19 Apple Silicon SherpaOnnxC 1.13.8 原生实测：fr/de/es/it/pt/ru 6 门欧语语义 WER 0.0%、
// 27×–36× 实时（avgRTF 0.0279 @ 4T）、静音守卫 6/6 全通过、phys_footprint 1.16–1.20 GB。
// 硬件准入：high_spec（≥8 GB RAM）与 desktop_pro（Mac / ≥16 GB iPad Pro）；hostedReady 随中继/bt_model_sources 上架激活。
var MT_DEVICE_PARAKEET = {
  kind: 'asr_eu',
  pack: 'parakeet_tdt_eu',
  dir: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8',
  encoder: 'encoder.int8.onnx',
  decoder: 'decoder.int8.onnx',
  joiner: 'joiner.int8.onnx',
  tokens: 'tokens.txt',
  langs: ['en', 'fr', 'de', 'es', 'pt', 'it', 'ru'],
  minTier: 'high_spec',
  hostedReady: true,
  diskBytesEst: 671725568,
  files: [{
    path: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.zip',
    size: 479321171,
    sha256: 'c63b963fdc958ff7bc55ca3e272850818f8e21fed6b7c0982ddbe71f978e7fe5',
    url: {
      global: MT_MODEL_RELAY_GLOBAL + 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.zip',
      china: MT_MODEL_RELAY + 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.zip',
    },
    urlAlt: {
      global: MT_MODEL_RELAY_GLOBAL + 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.zip?src=other',
      china: MT_MODEL_RELAY + 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.zip?src=other',
    },
  }],
};

function mtDeviceParakeetFor(flavor) {
  const f = flavor === 'china' ? 'china' : 'global';
  return Object.assign({}, MT_DEVICE_PARAKEET, {
    files: MT_DEVICE_PARAKEET.files.map((x) => Object.assign({}, x, {
      url: typeof x.url === 'string' ? x.url : x.url[f],
      ...(x.urlAlt ? { urlAlt: typeof x.urlAlt === 'string' ? x.urlAlt : x.urlAlt[f] } : {}),
    })),
  });
}

// ── BEL-453：桌面旗舰全 12 语大包（Qwen3-ASR 0.6B INT8，Apache-2.0）──────────────
// 2026-12-19 Apple Silicon SherpaOnnxC 1.13.8 原生实测：全 12 语单模型统一识别（8.2× 实时、
// 静音守卫 6/6 全通过、泰语 CER 2.8% / 阿语 WER 7.5% 且 0 复读循环、phys_footprint 1.70 GB）。
// 硬件准入：仅 desktop_pro（Apple Silicon Mac / ≥16 GB M 系 iPad Pro）；严禁套用 Whisper 2× 尾静音填充。
var MT_DEVICE_QWEN3_ASR = {
  kind: 'asr_flagship',
  pack: 'qwen3_asr',
  dir: 'sherpa-onnx-qwen3-asr-0.6B-int8',
  convFrontend: 'conv_frontend.onnx',
  encoder: 'encoder.int8.onnx',
  decoder: 'decoder.int8.onnx',
  tokenizerDir: 'tokenizer',
  langs: ['zh', 'en', 'ja', 'ko', 'th', 'ar', 'ru', 'fr', 'de', 'es', 'pt', 'it'],
  minTier: 'desktop_pro',
  hostedReady: true,
  diskBytesEst: 987013120,
  files: [{
    path: 'sherpa-onnx-qwen3-asr-0.6B-int8.zip',
    size: 844893948,
    sha256: 'a87cfa968fc8824cace4e745b660014692fa7d28b58fb61cb7c7fc0491c9bc09',
    url: {
      global: MT_MODEL_RELAY_GLOBAL + 'sherpa-onnx-qwen3-asr-0.6B-int8.zip',
      china: MT_MODEL_RELAY + 'sherpa-onnx-qwen3-asr-0.6B-int8.zip',
    },
    urlAlt: {
      global: MT_MODEL_RELAY_GLOBAL + 'sherpa-onnx-qwen3-asr-0.6B-int8.zip?src=other',
      china: MT_MODEL_RELAY + 'sherpa-onnx-qwen3-asr-0.6B-int8.zip?src=other',
    },
  }],
};

function mtDeviceQwen3AsrFor(flavor) {
  const f = flavor === 'china' ? 'china' : 'global';
  return Object.assign({}, MT_DEVICE_QWEN3_ASR, {
    files: MT_DEVICE_QWEN3_ASR.files.map((x) => Object.assign({}, x, {
      url: typeof x.url === 'string' ? x.url : x.url[f],
      ...(x.urlAlt ? { urlAlt: typeof x.urlAlt === 'string' ? x.urlAlt : x.urlAlt[f] } : {}),
    })),
  });
}

// ── BEL-470：端侧双分支流式语音降噪（GTCRN-2x C=32 v2，607 KB MIT）─────────────────
// 仅喂 Silero VAD v5 与 Smart Turn BM12（OA alpha=0.75，0-sample lag）；Branch A 原始 PCM 原样喂 ASR 与 ECAPA LID。
// 缺包 / 加载失败 / iOS 内存告警驱逐时零开销透传 Branch A Raw，绝不阻塞听译启动。
var MT_DEVICE_DENOISE = {
  kind: 'denoise',
  dir: 'gtcrn-se',
  model: 'gtcrn_clean_c32_v2.onnx',
  oaAlpha: 0.75,
  files: [{
    path: 'gtcrn_clean_c32_v2.onnx',
    size: 607417,
    sha256: 'fabf638ac064f036181a77c596e1e90874a5ac7d83a8d69959a6e594e17ccc27',
    url: {
      global: MT_MODEL_RELAY_GLOBAL + 'gtcrn_clean_c32_v2.onnx',
      china: MT_MODEL_RELAY + 'gtcrn_clean_c32_v2.onnx',
    },
    urlAlt: {
      global: MT_MODEL_RELAY_GLOBAL + 'gtcrn_clean_c32_v2.onnx?src=other',
      china: MT_MODEL_RELAY + 'gtcrn_clean_c32_v2.onnx?src=other',
    },
  }],
};

function mtDeviceDenoiseFor(flavor) {
  const f = flavor === 'china' ? 'china' : 'global';
  return Object.assign({}, MT_DEVICE_DENOISE, {
    files: MT_DEVICE_DENOISE.files.map((x) => Object.assign({}, x, {
      url: typeof x.url === 'string' ? x.url : x.url[f],
      ...(x.urlAlt ? { urlAlt: typeof x.urlAlt === 'string' ? x.urlAlt : x.urlAlt[f] } : {}),
    })),
  });
}

// ── BEL-469：端侧文档与截图版面分析（Docling Egret-Medium CoreML W8A16 + XY-Cut++）──
// 仅宿主 App 离线运行（CPU_AND_GPU、零像素出设备、零落盘）；缺包或浏览器扩展侧静默回退既有 1D 行序。
var MT_DEVICE_DOCLAYOUT = {
  kind: 'doclayout',
  dir: 'doclayout-egret-medium',
  model: 'egret_medium_w8a16_linear.mlmodelc',
  labels: 'labels.json',
  inputSize: 640,
  headerFooterMargin: 0.115,
  files: [{
    path: 'doclayout-egret-medium-w8a16-bel469-v1.zip',
    size: 17153228,
    sha256: 'ec973f320c1390b9c3a7383b36a7b44a6da2061f93e9d8af0f4cab175aa95b11',
    url: {
      global: MT_MODEL_RELAY_GLOBAL + 'doclayout-egret-medium-w8a16-bel469-v1.zip',
      china: MT_MODEL_RELAY + 'doclayout-egret-medium-w8a16-bel469-v1.zip',
    },
    urlAlt: {
      global: MT_MODEL_RELAY_GLOBAL + 'doclayout-egret-medium-w8a16-bel469-v1.zip?src=other',
      china: MT_MODEL_RELAY + 'doclayout-egret-medium-w8a16-bel469-v1.zip?src=other',
    },
  }],
};

function mtDeviceDocLayoutFor(flavor) {
  const f = flavor === 'china' ? 'china' : 'global';
  return Object.assign({}, MT_DEVICE_DOCLAYOUT, {
    files: MT_DEVICE_DOCLAYOUT.files.map((x) => Object.assign({}, x, {
      url: typeof x.url === 'string' ? x.url : x.url[f],
      ...(x.urlAlt ? { urlAlt: typeof x.urlAlt === 'string' ? x.urlAlt : x.urlAlt[f] } : {}),
    })),
  });
}

// ── BEL-472：端侧 12+1 语流式标点与边界切分器 v2（domain-design §2.4 Rule 15 + §2.9 Rule 5）──
// 纯本机离线（$0，文字不离开设备；MIT 6L-H384 INT8 ONNX + 42k vocab.tsv，零字符改写硬不变量）。
// D2 硬件分档：high_spec (≥8 GB) / desktop_pro 默认启用，standard (6 GB) 留开关且内存告警立即逐出回落 streamCutter。
// 三路镜像（GitHub Releases / HuggingFace / ModelScope）与双域 302 中继已上线并通过 8/8 回读验真（2026-12-21）。
var MT_DEVICE_PUNCT = {
  kind: 'punct',
  dir: 'punct-12lang-v2',
  model: 'punct_12lang_6l_v2_int8.onnx',
  vocab: 'vocab.tsv',
  tauHold: 0.26,
  hostedReady: true,
  defaultTiers: ['high_spec', 'desktop_pro'],
  files: [{
    path: 'punct-12lang-6l-v2-int8-bel472.zip',
    size: 23063395,
    sha256: 'a819db02a701a50fbef9e941e1c90830f408264e9775847a50afc5d7b7b332d9',
    url: {
      global: MT_MODEL_RELAY_GLOBAL + 'punct-12lang-6l-v2-int8-bel472.zip',
      china: MT_MODEL_RELAY + 'punct-12lang-6l-v2-int8-bel472.zip',
    },
    urlAlt: {
      global: MT_MODEL_RELAY_GLOBAL + 'punct-12lang-6l-v2-int8-bel472.zip?src=other',
      china: MT_MODEL_RELAY + 'punct-12lang-6l-v2-int8-bel472.zip?src=other',
    },
  }],
};

function mtDevicePunctFor(flavor) {
  const f = flavor === 'china' ? 'china' : 'global';
  return Object.assign({}, MT_DEVICE_PUNCT, {
    files: MT_DEVICE_PUNCT.files.map((x) => Object.assign({}, x, {
      url: typeof x.url === 'string' ? x.url : x.url[f],
      ...(x.urlAlt ? { urlAlt: typeof x.urlAlt === 'string' ? x.urlAlt : x.urlAlt[f] } : {}),
    })),
  });
}

// ── BEL-474：端侧低音量说话人声纹分离与本机自声抑制（CAM++ v2 · domain-design §2.4 Rule 16）──
// 纯本机离线（$0，音频与声纹永不离开设备；Apache-2.0 + CC-BY-4.0 / CC0-1.0 / MIT，int8_sel_w8a32 单体产物）。
// 默认关闭（optIn: true）；在线聚类向量仅存易失 RAM、会话结束立即清零；自声参考声纹仅存本地沙盒且排除 iCloud 同步、一键可删。
// 三路镜像（GitHub Releases / HuggingFace / ModelScope）与双域 302 中继已上线并通过 4/4 回读验真（2026-12-21）。
var MT_DEVICE_SPEAKER = {
  kind: 'speaker',
  dir: 'campplus-v2',
  model: 'campplus_zh_en_lowvol_v2.int8_sel_w8a32.onnx',
  dim: 192,
  minWindowSec: 2.5,
  enrollMinSec: 3.0,
  tauJoin: 0.35,
  tauSelf: 0.45,
  optIn: true,
  hostedReady: true,
  files: [{
    path: 'campplus-zh-en-lowvol-v2-int8-bel474.zip',
    size: 7288846,
    sha256: '3459d36d4a366bf7a035da058bdf9422a87b6209b38827f15e187419568b2c11',
    url: {
      global: MT_MODEL_RELAY_GLOBAL + 'campplus-zh-en-lowvol-v2-int8-bel474.zip',
      china: MT_MODEL_RELAY + 'campplus-zh-en-lowvol-v2-int8-bel474.zip',
    },
    urlAlt: {
      global: MT_MODEL_RELAY_GLOBAL + 'campplus-zh-en-lowvol-v2-int8-bel474.zip?src=other',
      china: MT_MODEL_RELAY + 'campplus-zh-en-lowvol-v2-int8-bel474.zip?src=other',
    },
  }],
};

function mtDeviceSpeakerFor(flavor) {
  const f = flavor === 'china' ? 'china' : 'global';
  return Object.assign({}, MT_DEVICE_SPEAKER, {
    files: MT_DEVICE_SPEAKER.files.map((x) => Object.assign({}, x, {
      url: typeof x.url === 'string' ? x.url : x.url[f],
      ...(x.urlAlt ? { urlAlt: typeof x.urlAlt === 'string' ? x.urlAlt : x.urlAlt[f] } : {}),
    })),
  });
}

// ── BEL-505 Phase 2：纯 Rust CPU+AMX 多语流式端侧 TTS（Pokka Mini 137 MiB + 按需 8.1 MB ja.ucd · §2.4 规则 17）──
// 11 门核心语种共用一份无 Mimi 编码器的 pokka-mini-web（零声音克隆）；泰语（th）硬保留 7.50 MiB Paradee-Thai。
// optIn（optional:true）且三路镜像（GH Release device-models-3 / HF / ModelScope）与双域 302 中继已现网回读 200（hostedReady=true）；
// 期间默认 MT_DEVICE_TTS_MODELS（Kokoro + Paradee）保持原样零破坏，待真机浸泡与 verify-app 音画实录后再议切默认。
var MT_POKKA_CORE_LANGS = ['zh', 'en', 'ja', 'ko', 'es', 'fr', 'de', 'it', 'pt', 'ru', 'ar'];
var MT_POKKA_FORBIDDEN_PACK_PREFIXES = ['stress-ru', 'stress-uk', 'wikipron-', 'xlit-'];
var MT_POKKA_MINI_PACK = {
  path: 'pokka-mini-web-bel505-v1.zip',
  size: 135163535,
  sha256: '4fc0c94b793fcd582a7992d9b1ddbc989ac3f17684e562c7adb4da5efcad3564',
  url: {
    global: MT_MODEL_RELAY_GLOBAL + 'pokka-mini-web-bel505-v1.zip',
    china: MT_MODEL_RELAY + 'pokka-mini-web-bel505-v1.zip',
  },
  urlAlt: {
    global: MT_MODEL_RELAY_GLOBAL + 'pokka-mini-web-bel505-v1.zip?src=other',
    china: MT_MODEL_RELAY + 'pokka-mini-web-bel505-v1.zip?src=other',
  },
};
// 单文件非 zip 落盘为 pokka-mini-web/ja.ucd，避免第二次 commitStagingDir 清空主包目录。
var MT_POKKA_JA_DICT_PACK = {
  path: 'ja.ucd',
  size: 8446227,
  sha256: '5f37d145cdd39bbaf6515a262755305074f3b8aca3035fcc0b637edf963d7a06',
  url: {
    global: MT_MODEL_RELAY_GLOBAL + 'pokka-ja-ucd-bsd3-bel505-v1.ucd',
    china: MT_MODEL_RELAY + 'pokka-ja-ucd-bsd3-bel505-v1.ucd',
  },
  urlAlt: {
    global: MT_MODEL_RELAY_GLOBAL + 'pokka-ja-ucd-bsd3-bel505-v1.ucd?src=other',
    china: MT_MODEL_RELAY + 'pokka-ja-ucd-bsd3-bel505-v1.ucd?src=other',
  },
};
var MT_DEVICE_TTS_POKKA_MODELS = [
  MT_DEVICE_TTS_MODELS.find((m) => m.lang === 'th'),
  ...MT_POKKA_CORE_LANGS.map((lang) => ({
    lang,
    dir: 'pokka-mini-web',
    type: 'pokka',
    model: 'model.safetensors',
    tokens: 'tokenizer-v5.json',
    dataDir: 'voices',
    optional: true,
    hostedReady: true,
    files: lang === 'ja' ? [MT_POKKA_MINI_PACK, MT_POKKA_JA_DICT_PACK] : [MT_POKKA_MINI_PACK],
  })),
];

function mtDeviceTtsPokkaModelsFor(flavor) {
  const f = flavor === 'china' ? 'china' : 'global';
  return MT_DEVICE_TTS_POKKA_MODELS.map((m) => Object.assign({}, m, {
    files: m.files.map((x) => Object.assign({}, x, {
      url: typeof x.url === 'string' ? x.url : x.url[f],
      ...(x.urlAlt ? { urlAlt: typeof x.urlAlt === 'string' ? x.urlAlt : x.urlAlt[f] } : {}),
    })),
  }));
}

if (typeof module !== 'undefined' && module.exports) module.exports = { MT_MODEL_RELAY, MT_MODEL_RELAY_GLOBAL, mtModelRelayFor, MT_KOKORO_PACK, MT_DEVICE_TTS_MODELS, MT_DEVICE_TTS_EU_MODELS, MT_MAC_FLAGSHIP_TTS_MODEL, MT_POKKA_CORE_LANGS, MT_POKKA_FORBIDDEN_PACK_PREFIXES, MT_POKKA_MINI_PACK, MT_POKKA_JA_DICT_PACK, MT_DEVICE_TTS_POKKA_MODELS, mtDeviceTtsModelsFor, mtDeviceTtsEuModelsFor, mtMacFlagshipTtsFor, mtDeviceTtsAllModelsFor, mtDeviceTtsPokkaModelsFor, MT_DEVICE_LID, mtDeviceLidModelsFor, MT_DEVICE_VAD, mtDeviceVadFor, MT_DEVICE_SENSEVOICE, mtDeviceSenseVoiceFor, MT_DEVICE_WHISPER, mtDeviceWhisperFor, MT_DEVICE_SMART_TURN, mtDeviceSmartTurnFor, MT_DEVICE_PARAKEET, mtDeviceParakeetFor, MT_DEVICE_QWEN3_ASR, mtDeviceQwen3AsrFor, MT_DEVICE_DENOISE, mtDeviceDenoiseFor, MT_DEVICE_DOCLAYOUT, mtDeviceDocLayoutFor, MT_DEVICE_PUNCT, mtDevicePunctFor, MT_DEVICE_SPEAKER, mtDeviceSpeakerFor };
