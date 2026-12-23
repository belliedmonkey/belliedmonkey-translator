# Chotu-TTS v0.3（KingNish）：1.25 MB Apache-2.0 英文流式 ONNX（BEL-506 实测）

**来源**：2026-12-23 一手仓库核验与本机实测（[`KingNish/Chotu-TTS-v0.3`](https://huggingface.co/KingNish/Chotu-TTS-v0.3)、[`github.com/KingNish24/chotu-tts`](https://github.com/KingNish24/chotu-tts)）；由 Apache-2.0 `Kokoro-82M` 蒸馏而来。
**任务**：TTS · 仅英语（`en-US`/`en-GB`，24 kHz 单声道）超微流式朗读（token-in / audio-out），定位为**未下载多语大包前的开箱/低内存旧机英文兜底**及**浏览器扩展可选英文离线朗读候选**（不替代多语主力 `Pokka Mini`）
**许可**：**Apache-2.0**（代码、权重及教师模型均 Apache-2.0，兼容本仓库 GPL-3.0；8 款内置音色向量每条 `896 B`，零声音克隆）。离线前端依赖 `uccharan 1.2.2`（核心及 `en-us`/`kokoro-en-us` 为 Apache-2.0 / BSD-2-Clause cmudict；**严禁捆绑其可选 `CC BY-SA 4.0` 词典包**如 `stress-ru`/`wikipron-*`/`xlit-*`）。
**形态**：`792K–806K` 参数，ONNX Opset-17 + 内置 14 KB Cooley-Tukey FFT 声码器（零外部 DSP 依赖）：`chotu_tts_v0_3_int8_mm.onnx` **`1.25 MB`**（推荐）、`int8_all` **`0.99 MB`**、`fp32` `3.69 MB`。**真实全离线英文包体量纠偏**：叠加 `uccharan` 核心（`~2.34 MB`）+ `kokoro-en-us.ucd`（`1.83 MB`）+ `en-us.ucd`（`0.69 MB`）合计约 **`~6.1 MB`**（仍比 `Kokoro-zh-en` 小 `23×`）。
**跑在哪**：① **原生 iOS/macOS**：已直连验证大肚猴现役随包 `onnxruntime 1.28.2` XCFramework（已核对 macOS/iOS slice 同为 `1.28.2`），**`ORT_LOAD_OK` 零缺算子**；② **浏览器扩展 MV3**：`onnxruntime-web@1.31.1` 的 `ort-wasm-simd-threaded.wasm` 为 **`14.16 MiB`**（总增量 `~20.1 MiB`，建议按需下载），且 `extension/manifest.json` 须补 `content_security_policy` `'wasm-unsafe-eval'` 并在扩展页/offscreen doc 中执行。
**服务的面**：英语网页划词/语块点击发音、低内存旧机与首次安装未下多语包时的零等待英文兜底；不覆盖其余 11 门核心语种。
**实测**：**`self-measured`（Apple M2 Pro，2026-12-23，`$0.00` API / `$0.00` 免费额度，直听 4 段 WAV 抽检，`mosHumanReview = 0`，`qualityPass = false`）**：
- **现役 `ORT 1.28.2` 原生 C++ `/usr/bin/time -l`**：`int8_mm`（`1.25 MB`）冷加载 `275.0 ms`、流式 TTFA **`2.39–3.69 ms`**、吞吐 **`165–210× RT`**、Peak `phys_footprint` **`34.5 MiB`**（比现役 `Kokoro-zh-en` `391.1 MiB` 小 `11.3×`，比 `Pokka Mini` CPU `260.8 MiB` 小 `7.6×`）；`int8_all`（`0.99 MB`）TTFA `2.40–3.55 ms`、`176–208× RT`、`phys_footprint` **`37.3 MiB`**。
- **冻结英文 `Track-S` 6 句 + 3 句边界压测（Round-Trip ASR：`Parakeet TDT 0.6B` / `Qwen3-ASR 0.6B`）**：`af_heart` 在 `int8_mm`/`int8_all`/`fp32` 上 Clean-4 **Qwen3 均 `0.00%`**（优于 `Pokka Mini` `1.14%`）；数字/货币句 `$29.99→$19.99 / 2026 / 33.3% / 99.95%` **Parakeet `0.00%`**；3 句边界压测 `0.0%/0.0%`（`diff>0.8` 为 `0`，0 可闻爆音/削波）；`0.8x` 慢速跟读（`atempo=0.8`，因模型无原生 `speed` 张量）3/3 **Parakeet `0.00%`** 且无电子味。
- **已知小缺陷**：`uccharan` 把 `HTTP 404` 展开为 `"four hundred four"`（与 Pokka 同款 TN 习惯）；`tts-sc-en-02` Parakeet 将 `"seven thirty"` 写作 `"7.30"`（语义 100% 正确）；`bf_emma` 英音略柔（`uptime→uptone`），默认推荐美音 `af_heart`。
**结论**：**`candidate`**（`strong candidate`，`BEL-506` 实测通过；用于扩展可选英文微引擎与旧机/未下大包开箱英文兜底，绝不替代多语主线 `Pokka Mini`）。下一步待授权后过 `docs/domain-design.md` §2.4 域审并补实体 iPhone 与人类盲听 MOS。
**治理**：暂不进入 `app/device-models.config.js` 或 `build/tts.config.js`；正式接入须先更新 `docs/domain-design.md` §2.4 并完成实体 iPhone 与 `verify-app` 音画实录验证（`BEL-506`）。严禁启用未来版本的任意声音克隆。
