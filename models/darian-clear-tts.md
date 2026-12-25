# Darian Clear（AustinAWay，756K MIT 纯 C++17 / 0.91 MiB WASM 英文流式 TTS）

**来源**：2026-12-25 一手仓库核验与 Apple M2 Pro 本机 Phase 0 实测（[`github.com/AustinAWay/Darian-Voice`](https://github.com/AustinAWay/Darian-Voice)，承接 `BEL-551` / `BEL-506`；第三方基准来源：`erogol.com/small_tts_bench/` Run 11）。
**任务**：TTS · 仅英语（`en-US`，24 kHz 单声道）零依赖超微流式朗读。**2026-12-25 核心设计裁定：不在浏览器扩展侧引入任何本地/WASM 推理模型，凡需本地模型的能力统一弹起原生 App 承载**——因此关闭扩展 MV3 WASM 接入路线，仅保留原生 App 极低内存旧机纯英文兜底档案（绝不替代 12 核语主力 `Pokka Mini`）。
**许可**：**MIT**（代码与权重 `clear.bin` / `pico.bin` / `nano.bin` 均 MIT）+ **CMUdict**（BSD-like，`darian/weights/CMUDICT-LICENSE`），零 `espeak-ng`、零 GPL、零 PyTorch、零 ONNX Runtime、无声音克隆；完全兼容本仓库 GPL-3.0 与双区 App Store / Chrome / Firefox 分发。
**形态**：`756,399` 参数（`724,819` 声学/韵律 + `31,580` 拼读网络），5-bit Block-64 + fp16 scale 量化 + Huffman 压缩 57,598 词词典：
- **原生 arm64 C++17 单文件二进制**（`DARIAN_DEVICE` 流式，含权重与词典，零外部库）：**`1.6 MB`**；
- **独立 `wasm32-simd128` 扩展包**（`clang++-22` + `rust-lld -flavor wasm` freestanding 直编，**无需 `emcc`、无需 `ort-wasm`**）：`engine.wasm` **`49.6 KB` raw / `14.4 KB` gz9 / `11.75 KB` br11**，`clear.bin` `503.4 KB`、`english.lex` `368.5 KB`、3 份 `.mjs` `36.7 KB`；**全量合计 `958,219 B`（`0.914 MiB`）raw / `0.853 MiB` gz9 / `0.839 MiB` br11**（比 `Chotu-TTS v0.3 + ort-wasm` `~20.1 MiB` 小 **`22×`**）。
**跑在哪**：仅考虑 **原生 iOS / macOS App**（纯 C++17，零 dylib 依赖，无需重编 ORT 或 Rust XCFramework）。`wasm32-simd128` 实测体量与速度仅作 Phase 0 技术留档，**按核心设计不接入浏览器扩展**。
**服务的面**：仅作原生 App 旧款极低内存设备（`<5 MiB` 预算）纯英文离线兜底储备；浏览器扩展侧需要本地模型朗读时统一弹起原生 App，不覆盖其余 11 门核心语种。
**实测**：**`self-measured`（Apple M2 Pro，2026-12-25，`$0.00` API / `$0.00` 免费额度，`mosHumanReview = 0`，`qualityPass = false`）**：
- **原生 `arm64-apple-amx-neon`（1 线程，`native-cpp`，`/usr/bin/time -l`）**：冷启动 **`0.048 ms`**、流式 TTFA **`6.28–18.25 ms`**、吞吐 **`168–276× RT`（中位 `251.8×`）**、Peak `phys_footprint` **`2.13 MiB`** / `nativeRssMB` **`4.08 MiB`**（比 `Chotu-TTS` `34.5 MiB` 小 `16×`，比 `Pokka Mini` `260.8 MiB` 小 `122×`）。
- **`wasm32-simd128`（1 线程，`node-wasm` Node v26.10.0）**：冷加载（含词典解压与解量化）**`116.25 ms`**、吞吐 **`129.3–170.5× RT`（中位 `165.2×`）**、句块首音 `17.12–67.56 ms`、`heapUsed` `19.64 MiB` / `harnessRssMB` `91.1 MiB`（V8 宿主开销）。
- **跨硬件对照（`third-party`，`erogol.com/small_tts_bench/`，`x86_64-avx2-fma` 1 线程）**：TTFA `18 ms`、`99× RT`、`nativeRssMB 4.8 MB` / Python `harnessRssMB 41 MB`、`UTMOS 4.32`。
- **双口径往返 WER（`Parakeet TDT 0.6B v3` / `Qwen3-ASR 0.6B`，9 句 + TN + `0.8x`）**：
  - 裸输入（当前 HEAD `words.h` 与 `language.mjs` **已实测正常展开 `$` 与 `%`**，与 erogol 历史跑分漏读不同）：`PK raw 3.13% → sem 0.66%`、`Q3 raw 28.13% → sem 0.66%`、`Clean-4 Q3 0.00%`；唯一真缺陷为元音缩写未列入 `INITIALS`（`SLA → "slay"`、`VAT → "vat"/"that"`）；
  - 前置点分缩写 TN（`S.L.A.` / `V.A.T.` / `H.T.T.P.`）3 难句：**`PK sem 0.00%` / `Q3 sem 0.00%`**；
  - 原生 `--speed 0.8` 跟读 3 句：`Q3 sem 0.00%`、`PK sem 3.92%`（仅 `uptime` 拆词为 `up time`）；全集 `clips = 0`、`jumps>0.8 = 0`。
- **孤立单词 EOS 跑飞测试（16 词含 `hi/east/Henny/Pooh/API/SLA/VAT/queue/cache/ephemeral/record`）**：**`16/16` 时长 `0.651–1.035 s`、0 跑飞**（非自回归时长预测器，结构上免疫 `BEL-538` 自回归 EOS 幻觉）；`API` 准确读作 `A-P-I`。
- **直听抽检诚实边界**：单声部清晰平稳的克制男声朗读者，韵律偏工整略干，情感与自然度低于 `af_heart`（`Chotu-TTS v0.3` / `nano-edge-tts v2.4`）；未进行人类盲测 MOS（`mosHumanReview = 0`）。
**结论**：**`parked`**（技术指标通过 `BEL-551` 体积 `≤3.5 MiB`、语义 WER `≤2.0%` 与孤立词 `0` 跑飞门槛，但 **2026-12-25 核心设计明确「不在浏览器端引入模型，需要模型的都弹 App 出来」**，扩展 MV3 WASM 路线直接关闭；原生 App 侧现已有 15 语主力 `Pokka Mini` 及 `af_heart` 音色更自然的 `Chotu-TTS v0.3` / `nano-edge-tts v2.4`，故暂不投入接入，仅在未来出现 `<5 MiB` 极低内存纯英文离线兜底刚需时再重开原生 C++17 评估，并须补人类盲听与 `SLA`/`VAT` 点分 TN）。
**治理**：不进入 `extension/manifest.json`（核心设计禁止扩展侧引入模型），暂不进入 `app/device-models.config.js`；若未来重开原生 App 路径，须先过 `docs/domain-design.md` §2.4 域审并完成人类盲听与 `verify-app` 音画实录。
