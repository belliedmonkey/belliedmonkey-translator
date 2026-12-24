# BEL-525 · `espeak-ng` (GPL-3.0) 去毒审计与零 GPL 机械门禁收口报告

- **日期**：2026-12-24
- **基线提交**：`origin/main` (`77884ce0`，含 `BEL-518` Pokka Mini 晋升默认多语离线 TTS 与 `BEL-414` / `BEL-471 v2` 纯 ORT 后端)
- **机械门禁**：[`scripts/verify-no-gpl-deps.js`](../../scripts/verify-no-gpl-deps.js) · 单元测试：[`test/no-gpl-deps.test.js`](../../test/no-gpl-deps.test.js)

---

## 1. 结论摘要

1. **默认主干路径已零 `espeak-ng`**：自 `BEL-518` 合入 `origin/main` 后，默认 12 语离线 TTS（11 语纯 Rust CPU+AMX `Pokka Mini` + 泰语 Apache-2.0 `Paradee-Thai`）、中英回退包 `Kokoro K4b`（纯 ORT + 零堆 mmap `BML1` 词典，已移除 `espeak-ng-data` 与 `dict/`）及 Mac 旗舰 `Qwen3-TTS 0.6B`（`MLXAudioTTS`）**均不依赖 `espeak-ng` 或 `SherpaOnnxOfflineTts`**。
2. **剩余两处 GPL-3.0 风险源**：
   - **二进制层（主要阻塞项）**：`scripts/fetch-native-deps.js` 当前钉住的上游预编译 `sherpa-onnx-v1.13.8` 静态 `xcframework` 默认开启 `SHERPA_ONNX_ENABLE_TTS=ON`，静态合入了 **33 个 `espeak-ng` + `ucd-tools` 的 `.c.o` 目标文件**（GPL-3.0-or-later，每个架构切片均暴露 **68 个 / 去重 66 个 `nm -gU` 真实 `espeak` 符号**，其中 **29 个 `_espeak_ng_*` 符号**）。而 `THIRD-PARTY.md` 与 `NOTICE` 仅登记 `sherpa-onnx` 为 `Apache-2.0`，存在实际分发二进制与许可声明不一致的合规缺口。
   - **配置/代码遗留层（可平滑退役）**：`app/device-models.config.js` 的 `MT_DEVICE_TTS_EU_MODELS`（6 个可选欧语 Piper 1.5 `vits` 包：`de/fr/es/it/pt/ru`，均已被默认 `Pokka Mini` 全覆盖）仍携带 `dataDir: 'espeak-ng-data'`，并由 `app/native/speech-bridge.swift` L2376–L2409 的 `SherpaOnnxOfflineTtsWrapper` 回退分支消费。`scripts/pack-device-models.js` 已在本票清理 `espeak-ng-data` 并加装拒打守卫。
3. **现成对照基线干净**：`onnxruntime-libs` v1.28.2 全部 3 个 Apple 切片经 `verify-no-gpl-deps.js --strict-binary` 扫描为 **`0` `espeak` 符号 / `0` `espeak` 字符串（`CLEAN`）**。

---

## 2. 二进制符号实测审计（`sherpa-onnx-v1.13.8` vs `onnxruntime-v1.28.2`）

> **去误报说明**：`SherpaOnnxC` 含 `OfflineSpeakerDiarization` / `SpeakerEmbeddingExtractor` 符号（每架构 98 条），其子串 `Offline[Speak]er` 会命中朴素的 `grep -i espeak`。下表已剔除所有 `Speaker` 误报，全部为经 `nm -arch <arch> -gU` 与 `ar -tv` 核实的真实 `espeak-ng` / `piper-phonemize` 符号。

| 二进制切片 | 架构 | 大小 | `nm -gU` 真实 `espeak` 符号（总数 / 去重） | 其中 `_espeak_ng_*` 符号 | `nm` 全表引用/定义（含局部） | `strings` 真实 `espeak` 串（去重） | `espeak-ng-data` 路径串 | 状态 |
|---|---|---:|---:|---:|---:|---:|---:|---|
| `sherpa-onnx/ios/.../ios-arm64/SherpaOnnxC` | `arm64` | 20 MiB | **68 / 66** | **29** | 114（78 去重） | 44（门禁严格匹配）/ 91（宽泛） | 3 | **DIRTY** |
| `sherpa-onnx/ios/.../ios-arm64_x86_64-simulator/SherpaOnnxC` | `x86_64` | 40 MiB (fat) | **68 / 66** | **29** | 112（76 去重） | 44 / 91 | 3（fat 合计 6） | **DIRTY** |
| `sherpa-onnx/ios/.../ios-arm64_x86_64-simulator/SherpaOnnxC` | `arm64` | 40 MiB (fat) | **68 / 66** | **29** | 114（78 去重） | 44 / 91 | 3（fat 合计 6） | **DIRTY** |
| `sherpa-onnx/macos/.../macos-arm64_x86_64/SherpaOnnxC` | `x86_64` | 42 MiB (fat) | **68 / 66** | **29** | 112（76 去重） | 44 / 91 | 3（fat 合计 6） | **DIRTY** |
| `sherpa-onnx/macos/.../macos-arm64_x86_64/SherpaOnnxC` | `arm64` | 42 MiB (fat) | **68 / 66** | **29** | 114（78 去重） | 44 / 91 | 3（fat 合计 6） | **DIRTY** |
| `onnxruntime-libs`（iOS device / iOS sim / macOS 全部 3 切片） | `arm64` / `x86_64` | — | **0 / 0** | **0** | 0 | 0 | 0 | **CLEAN** |

### 2.1 `SherpaOnnxC`（`ios-arm64`）内嵌 GPL-3.0 与 TTS 目标文件构成

- 归档总计 `315` 个 `.o` 成员（`20.18 MiB`）。
- **每架构 66 个去重 `nm -gU` 真实 `espeak` 符号细分**：
  - C 公开 API `_espeak_*`：**56** 个（含 **29** 个 `_espeak_ng_*`：`espeak_ng_Initialize`、`espeak_ng_InitializePath`、`espeak_ng_Synthesize` 等，及 27 个传统 `_espeak_*`：`espeak_Initialize`、`espeak_Synth`、`espeak_TextToPhonemes` 等）。
  - C 内部同步接口 `_sync_espeak_*`：**5** 个（`speech.c.o`）。
  - C++ 桥接包装（`sherpa_onnx` / `piper`）：**5** 个去重 / 7 处定义（`InitEspeak`、`CallPhonemizeEspeak`、`KokoroMultiLangLexicon::Impl::ConvertTextToTokenIDsWithEspeak`、`piper::phonemize_eSpeak`、`piper::eSpeakPhonemeConfig::~eSpeakPhonemeConfig`）。
- **静态合入的 `espeak-ng` + `ucd-tools`（GPL-3.0-or-later）目标文件（33 个 `.c.o`，约 `623 KiB` / 单架构）**：
  - `espeak-ng`（27 个）：`common.c.o`、`compiledata.c.o`、`compiledict.c.o`、`dictionary.c.o`、`encoding.c.o`、`error.c.o`、`espeak_api.c.o`、`ieee80.c.o`、`intonation.c.o`、`langopts.c.o`、`mnemonics.c.o`、`numbers.c.o`、`phoneme.c.o`、`phonemelist.c.o`、`readclause.c.o`、`setlengths.c.o`、`soundicon.c.o`、`spect.c.o`、`speech.c.o`、`ssml.c.o`、`synthdata.c.o`、`synthesize.c.o`、`tr_languages.c.o`、`translate.c.o`、`translateword.c.o`、`voices.c.o`、`wavegen.c.o`。
  - `ucd-tools`（6 个）：`case.c.o`、`categories.c.o`、`ctype.c.o`、`proplist.c.o`、`scripts.c.o`、`tostring.c.o`。
- **随 TTS 一起合入的 `sherpa-onnx` TTS / `piper-phonemize` 目标文件（29 个 `.o`，约 `2.81 MiB` / 单架构）**：`offline-tts*.cc.o`、`kokoro-multi-lang-lexicon.cc.o`、`piper-phonemize-lexicon.cc.o`、`matcha-tts-lexicon.cc.o`、`phonemize.cpp.o`、`tashkeel-tokenizer.cc.o` 等。
- 嵌入的字符串证据：`%s/espeak-ng-data`、`/usr/share/espeak-ng-data`、`Wrong version of espeak-ng-data`。

---

## 3. Swift 原生调用点矩阵（`app/native/*.swift`）

### 3.1 仍依赖 `SherpaOnnx` / `SherpaOnnxC` 的调用点（6 个文件，按能力分组）

| 分组 | 文件与行号 | 使用的 `SherpaOnnx` API | 是否依赖 `espeak-ng` | 去毒路径 |
|---|---|---|---|---|
| **TTS（仅遗留/可选回退）** | `app/native/speech-bridge.swift` L1810, L1944, L2046, L2234, L2376–L2409 | `SherpaOnnxOfflineTtsWrapper`, `sherpaOnnxOfflineTtsKokoroModelConfig`, `sherpaOnnxOfflineTtsVitsModelConfig`, `sherpaOnnxOfflineTtsConfig` | **是**（6 门可选欧语 Piper 1.5 `vits` 传 `espeak-ng-data`；老版 Kokoro zip 回退分支） | **退役移除**：6 门欧语已由默认 `Pokka Mini` 全覆盖；先将 `MTDeviceSpeech.probe()`/`speak()` 解耦出 `#if canImport(SherpaOnnx)`，随 UI 下线可选欧语 Piper 折叠区后删除整个 `SherpaOnnxOfflineTtsWrapper` 分支 |
| **VAD（Silero VAD v5）** | `app/native/speech-bridge.swift` L3435–L3644 (`MTDeviceVad`) | `SherpaOnnxCreateVoiceActivityDetector`, `Destroy`, `Reset`, `AcceptWaveform`, `Empty`, `Front`, `Pop`, `Detected`, `DestroySpeechSegment` | **否** | `-DSHERPA_ONNX_ENABLE_TTS=OFF` 原样保留；长期可用 ~150 行 Swift 直推 `onnxruntime` |
| **ASR（4 套离线识别包）** | `app/native/e1-sensevoice.swift` L45–L225<br>`app/native/e1-whisper.swift` L38–L235<br>`app/native/e1-bigpacks.swift` L23–L490 | `SherpaOnnxCreateOfflineRecognizer` / `SherpaOnnxOfflineRecognizer`（SenseVoice v5.1、Whisper-small v3.1、Parakeet TDT 0.6B v3、Qwen3-ASR 0.6B） | **否** | `-DSHERPA_ONNX_ENABLE_TTS=OFF` 原样保留（四包均纯 ONNX/kaldi-native-fbank，零 espeak） |
| **LID（仅开发开关回退）** | `app/native/speech-bridge.swift` L3073–L3269 (`MTDeviceLid`) | `SherpaOnnxSpokenLanguageIdentificationWrapper`（仅当 `lidEngine === 'whisper'`） | **否** | `-DSHERPA_ONNX_ENABLE_TTS=OFF` 原样保留；默认 LID 已走纯 ORT/CoreML `lid-ecapa.swift` |
| **降噪（GTCRN-2x v2）** | `app/native/denoise-gtcrn.swift` L22–L355 | `SherpaOnnxCreateOnlineSpeechDenoiser`, `Run`, `Destroy`, `DestroyDenoisedAudio` | **否** | `-DSHERPA_ONNX_ENABLE_TTS=OFF` 原样保留 |
| **说话人声纹（CAM++ v2）** | `app/native/speaker-sv.swift` L20–L830 | `SherpaOnnxSpeakerEmbeddingExtractorWrapper` | **否** | `-DSHERPA_ONNX_ENABLE_TTS=OFF` 原样保留 |

### 3.2 已完全脱离 `SherpaOnnx` 的原生推理模块（8 个文件，零 `espeak-ng`）

| 模块 | 文件 | 运行时后端 | 许可 |
|---|---|---|---|
| 默认 11 语离线 TTS（`Pokka Mini`） | `app/native/pokka-tts.swift` | `PokkaCore`（纯 Rust CPU+AMX，零 Metal） | Apache-2.0 / MIT / BSD-3 (`ja.ucd`) |
| 泰语离线 TTS（`Paradee`）+ `Kokoro K4b` 回退 | `app/native/ort-tts.swift` | 纯 `onnxruntime` + `NaturalLanguage` + 零堆 mmap `BML1` | Apache-2.0 / MIT |
| Mac 旗舰离线 TTS（`Qwen3-TTS 0.6B`） | `app/native/qwen3-tts-plugin/MTQwen3TtsPlugin.swift` | `MLXAudioTTS`（独立插件 `MTQwen3TTS.bundle`） | Apache-2.0 / MIT |
| 默认 12 语 LID（`ECAPA 12-Lang v3`） | `app/native/lid-ecapa.swift` | 纯 `onnxruntime` + `CoreML` | Apache-2.0 / MIT |
| 语义轮次检测（`Smart Turn v3.2 BM12`） | `app/native/smart-turn.swift` | 纯 `onnxruntime` | BSD-2-Clause / MIT |
| 流式标点切分（`12+1 语 v2`） | `app/native/punct-seg.swift` | 纯 `onnxruntime` | MIT |
| 截图/文档版面分析（`Egret-Medium`） | `app/native/doc-layout.swift` | `CoreML` + `Vision` | Apache-2.0 |
| 截屏文字识别 | `app/native/screen-ocr.swift` | Apple `Vision` | Apple SDK |

---

## 4. 零 `espeak-ng` `sherpa-onnx` XCFramework 编译配方（推荐路线 A）

由于 ASR（4 包）、Silero VAD v5、GTCRN 降噪与 CAM++ 声纹均**不依赖 TTS/espeak**，最快、最小回归面的工程收口方式是：**基于上游 `sherpa-onnx v1.13.8` 关闭 TTS 编译自托管无 GPL `xcframework`**（预计单架构体积可再省 **~3.4 MiB**，同时彻底清除 33 个 GPL-3.0 `.c.o` 与 29 个 TTS `.o`）。

### 4.1 关键 CMake 开关（保留 ASR + VAD + Denoise + Speaker Embedding + SLID，彻底剥离 TTS / `espeak-ng` / `ucd-tools` / `piper-phonemize`）

```bash
# 1. 检出与 scripts/fetch-native-deps.js 钉死版本一致的上游源码
git clone --depth 1 --branch v1.13.8 https://github.com/k2-fsa/sherpa-onnx.git /tmp/sherpa-onnx-no-tts
cd /tmp/sherpa-onnx-no-tts

# 2. 在 build-ios-no-tts.sh / build-macos-no-tts.sh（或直接修改上游 build-ios.sh / build-macos.sh）
#    传入以下核心 CMake 开关（关键项：SHERPA_ONNX_ENABLE_TTS=OFF）：
#
#   -DSHERPA_ONNX_ENABLE_TTS=OFF                # 彻底关闭 OfflineTts、espeak-ng、ucd-tools、piper-phonemize、cppjieba
#   -DSHERPA_ONNX_ENABLE_SPEAKER_DIARIZATION=ON # 保留 CAM++ 说话人嵌入（speaker-sv.swift）
#   -DSHERPA_ONNX_ENABLE_C_API=ON               # 保留 SherpaOnnxC.framework 头文件与静态库
#   -DSHERPA_ONNX_ENABLE_BINARY=OFF             # 不编译 CLI 可执行文件
#   -DSHERPA_ONNX_ENABLE_TESTS=OFF
#   -DSHERPA_ONNX_ENABLE_PYTHON=OFF
#   -DSHERPA_ONNX_ENABLE_PORTAUDIO=OFF
#   -DSHERPA_ONNX_ENABLE_WEBSOCKET=OFF
#   -DBUILD_SHARED_LIBS=OFF                     # 静态库，保持与现有 SwiftPM binaryTarget 同形
#
#   iOS 切片（arm64 真机 + arm64/x86_64 模拟器）：
#     基于上游 ./build-ios.sh，将其中的 -DSHERPA_ONNX_ENABLE_TTS=ON 改为 OFF，
#     并将 -DCMAKE_OSX_DEPLOYMENT_TARGET / IPHONEOS_DEPLOYMENT_TARGET 设为 16.4。
#
#   macOS 切片（arm64 + x86_64 通用静态库）：
#     基于上游 ./build-macos.sh（或 cmake -DCMAKE_OSX_ARCHITECTURES="arm64;x86_64"），
#     将其中的 -DSHERPA_ONNX_ENABLE_TTS=ON 改为 OFF，deployment target 设为 13.3。
```

### 4.2 同步清理清单（与自编译 `no-tts` xcframework 同步合入）

1. **打包与替换二进制**：
   - 将产出打包为 `sherpa-onnx-v1.13.8-no-tts-ios-static.xcframework.zip` 与 `sherpa-onnx-v1.13.8-no-tts-macos-static.xcframework.zip`，上传至仓库 GitHub Releases（如 `native-deps-v1.13.8-no-tts`）。
   - 更新 `scripts/fetch-native-deps.js` 中的 `ARTIFACTS` URL 与 SHA-256；若 `SherpaOnnx.swift` 中含 `SherpaOnnxOfflineTts*` 声明（当 `SHERPA_ONNX_ENABLE_TTS=OFF` 时 C 头文件会条件隐藏 TTS 符号），同步使用不引用 TTS 符号的 `SherpaOnnx.swift` 裁剪版并更新 `SHERPA_SWIFT.sha256`。
2. **退役遗留可选欧语 Piper 与 `SherpaOnnxOfflineTts` 回退**：
   - 将 `app/native/speech-bridge.swift` 中 `MTDeviceSpeech.probe()` / `speak()` 的 `Pokka` / `Paradee` / `Kokoro-ORT` / `Qwen3-MLX` 路径移出 `#if canImport(SherpaOnnx)` 守卫，并删除 `SherpaOnnxOfflineTtsWrapper` 分支（L1810、L2376–L2409）。
   - 移除 `app/device-models.config.js` 的 `MT_DEVICE_TTS_EU_MODELS`（6 个可选欧语 Piper 1.5 包，已由默认 `Pokka Mini` 全覆盖）及设置页 `#tts-eu-packs-block`，同步更新 `docs/interaction-spec.md`、`test/bel471-v2-p2-tts.test.js`、`test/registry.test.js`、`test/app-listen.test.js`。
3. **更新许可文档**：
   - 在 `THIRD-PARTY.md` 与 `NOTICE` 补录现行已上线组件（`Pokka Mini` / `Paradee-Thai` / `SenseVoice` / `Whisper` / `Smart Turn` / `GTCRN` / `CAM++` / `Punct` / `Egret-Medium`），并明确标注 `sherpa-onnx` 使用 `-DSHERPA_ONNX_ENABLE_TTS=OFF` 无 GPL 构建。

### 4.3 长期替代路线 B（备选：完全移除 `sherpa-onnx`）

若未来需要彻底去掉 `SherpaOnnxC.framework` 这一整个静态依赖，可按工作量从小到大逐步迁至已静态链接的 `onnxruntime.framework`（纯 MIT，已实测 `0` `espeak` 符号）：
1. `MTDeviceVad`（Silero VAD v5，~150 LOC Swift ORT）；
2. `MTDeviceSpeechEnhancer`（GTCRN-2x v2，~200 LOC Swift ORT + Accelerate vDSP STFT）；
3. `MTDeviceSpeaker`（CAM++ v2，复用 `lid-ecapa.swift` 既有 fbank + ORT，~200 LOC）；
4. 四套离线 ASR（SenseVoice / Whisper / Parakeet TDT / Qwen3-ASR，需自实现解算器与特征提取，工作量最大 —— 因此**当前推荐优先走路线 A**，以最小风险立刻达成零 GPL 二进制目标）。

---

## 5. 机械验收命令（发版前硬门禁）

```bash
# 1. 默认源码 + 许可文档门禁（当前主干应 0 error；输出遗留 6 个可选欧语 Piper 债务清单）
node scripts/verify-no-gpl-deps.js

# 2. 对编译出的自定义 no-tts xcframework 或最终 .app 执行严格二进制零 espeak 门禁（必须 0 符号、0 字符串、退出码 0）
node scripts/verify-no-gpl-deps.js --binary /path/to/sherpa-onnx.xcframework --strict-binary
node scripts/verify-no-gpl-deps.js --binary "/path/to/BelliedMonkey Translator.app" --strict-binary

# 3. 退役遗留可选欧语 Piper 与 SherpaOnnxOfflineTts 后，全量最严门禁（源码 + 许可 + 二进制全零）
node scripts/verify-no-gpl-deps.js --strict --binary app/native/vendor/sherpa-onnx

# 4. 单元测试与仓库边界门禁
npm test
node scripts/check-boundary.js
```
