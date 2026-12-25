# nano-edge-tts-standalone v2.4（drmhse，3.27M Apache-2.0 英文 ONNX，剥离 espeak 表）

**来源**：2026-12-25 Hugging Face `main` 一手核验（[`drmhse/nano-edge-tts-standalone`](https://huggingface.co/drmhse/nano-edge-tts-standalone) commit `4a13cf6c24be11412108a1f31d63da86137ca815`）与 Apple M2 Pro 本机 Phase 0 实测（承接 `BEL-551`；第三方基准：`erogol.com/small_tts_bench/` 推荐 `v2.3`）。
**任务**：TTS · 仅英语（`en-US`/`en-GB`，24 kHz 单声道，28 款 Kokoro 音色）高自然度轻量离线朗读，定位为**桌面/可选高音质英文包候选**（绝不替代 12 核语主力 `Pokka Mini`）。
**许可**：**Apache-2.0**（代码、权重 `nano-tts.safetensors` / `onnx/`、教师 `Kokoro-82M` 与音色表均 Apache-2.0）。**合规硬边界**：仓库 `frontend/espeak-us.tsv.gz` 与 `espeak-gb.tsv.gz` 为 GPL-3.0 `espeak-ng` 预计算输出——本评估及未来任何集成**严禁下载、加载或随包打包 `espeak-*.tsv.gz`**；Phase 0 全程改用纯 Apache-2.0 `uccharan 1.2.2`（`en-us` + `kokoro-en-us`，`OOV = 0`；**禁带 `uccharan` 可选 `CC BY-SA 4.0` 词典**）。`frontend/tagger.safetensors` 为 spaCy MIT，但实测全零 `tags=0` 亦可达成 `0.00%` 语义 WER。
**形态**：`3,272,339` 参数（文本侧 `1.52M` + 80 fps mapper `0.96M` + 160 fps 双 ISTFT renderer `0.79M` + 513 参数 `f0_bend`），**无任何音频率神经网络**，原生支持 `speed` 输入张量。**真实 ONNX 部署体量纠偏**（README `13 MB` 仅指 PyTorch `nano-tts.safetensors`）：3 图 ONNX（`decoder` `10.74 MiB` + `text_encoder` `5.92 MiB` + `text_frames` `0.37 MiB`）= **`17.03 MiB`** + 单音色 `af_heart` `0.50 MiB`（全 28 音色 `13.95 MiB`）+ `uccharan` `en-us`/`kokoro-en-us` `2.52 MiB`（+ 核心 C 库 `~2.34 MiB`）= **`~22.39 MiB`**（不含已随包的 ORT）。
**跑在哪**：设备本机现役随包 **`onnxruntime 1.28.2` XCFramework**（macOS / iOS slice 一致，**零新 dylib**），**`ORT_LOAD_OK` 零缺算子**。
**服务的面**：桌面端 / 高品质英文可选下载包（弥补 `Chotu-TTS v0.3` 音质上限与 `Pokka Mini` 英文短句 `UTMOS 3.51`）；不覆盖其余 11 门核心语种。
**实测**：**`self-measured`（Apple M2 Pro，2026-12-25，`native-c-ort` `1.28.2` 1 线程，`$0.00` API / `$0.00` 免费额度，ZERO `espeak-*.tsv.gz`，`mosHumanReview = 0`，`qualityPass = false`）**：
- **加载与速度**：冷加载 **`91.0–136.7 ms`**（比 `Chotu-TTS` `275 ms` 快 `2×`）；整句合成 `61.5–190.6 ms`、吞吐 **`70–78× RT`**；分块 `chunk=8`（~200ms）/ `chunk=24`（~600ms）首音 TTFA **`15.2–39.3 ms` / `19.1–43.8 ms`**（吞吐 `29–35×` / `45–59× RT`）。
- **原生 C-ORT 真实内存（纠偏 README `0.60 GB` Python-ORT）**：整句因 `decoder.onnx` 单次 STFT/ISTFT 随音频长度线性增长——4.75s `71.5 MiB` `phys_footprint`（RSS `90.9 MiB`）、14.3s `165.8 MiB`、17.8s `0.8x` **`203.1 MiB`**（RSS `220.4 MiB`）；分块 **`chunk=8` = `64.2 MiB` `phys_footprint`**（RSS `78.7 MiB`）、**`chunk=24` = `73.0 MiB` `phys_footprint`**（RSS `85.2 MiB`），较 Python-ORT 低 **`8×–9.3×`**。
- **跨硬件对照（`vendor-reported` / `third-party`）**：Open TTS 1,741 句（`v2.4` `1t`）`WER 0.68% / UTMOS 4.487 / 175.8× RT`（近乎追平 Kokoro-82M `0.66% / 4.51`）；erogol `v2.3`（`x86_64-avx2-fma` `1t`）TTFA `81 ms / 28× RT / python harnessRssMB 536 MB / UTMOS 4.43`。
- **双口径往返 WER（`Parakeet TDT 0.6B v3` / `Qwen3-ASR 0.6B`，9 句 + `0.8x`）**：
  - 整句 `simple` tags（`<sp>`/`.`/`NN`）与 `pad=0` tags **两组均达 `PK sem 0.00%` 且 `Q3 sem 0.00%`（9/9 全零误读、`Clean-4 Q3 0.00%`、`clips = 0`、`j08 = 0`）**；
  - 原生 `speed = 0.8` 跟读 3 句：**`PK sem 0.00%` / `Q3 sem 0.00%`**；`uccharan` 原生读准 `SLA`（`ˌɛsˌɛlˈA`），仅裸 `VAT` 读作 `"that"`（加点 `V.A.T.` 恢复 `V AT`）。
- **两处实测边界缺陷**：① 无状态 `decoder.onnx` 在朴素 `ctx=6` 硬切分块（无 OLA 交叉淡入/连续噪声相位）下暴露边界伪影（`chunk8` `"cloud calls → cloud cause"`、`chunk24` `clips=6` 与 `"2020. Six"`），工程接入须按分句/子句切分（`<6 s` 控制在 `<90 MiB`）或补 10–20 ms 余弦交叉淡入；② 裸孤立词无句号时 `hi/east/bank` 发生起音偏移（PK `"Tight."`/`"Thank you."`），**词尾补 `"."` 后 3/3 恢复清晰（`"Hi."`/`"East."`/`"Bank."`）**；全 21 词时长 `0.60–1.38 s`、`0` EOS 跑飞。
- **直听抽检诚实边界**：整句 `af_heart` 清晰温润、韵律与停顿自然度明显优于 `Darian Clear`；未做人类盲测 MOS（`mosHumanReview = 0`）。
**结论**：**`candidate`**（高品质英文可选包候选，整句与分句模式满足零 `espeak`、`0.00%` 语义 WER、`~64–85 MiB` 分块 `phys_footprint` 与 `0` 缺算子；但暂不替代 `Chotu-TTS v0.3` 的原生有状态极微流式位置，也不替代 `Pokka Mini` 多语主力）。
**治理**：暂不进入 `app/device-models.config.js` 或 `build/tts.config.js`；正式接入前须 ① 补写干净分句/OLA 流式桥与词尾补句号规则；② 严守零 `espeak-*.tsv.gz` 许可门禁；③ 过 `docs/domain-design.md` §2.4 域审并完成实体 iPhone 与人类盲听 MOS。
**可借鉴配方（洁净室）**：零音频率神经层（80/160 fps mapper+renderer 双 ISTFT）+ 513 参数 62 ms 平滑 `f0_bend` 微基频弯折，可供未来自研/蒸馏超微单语专家包复用。
