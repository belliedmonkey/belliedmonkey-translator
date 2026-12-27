# BEL-561 · Telegram TinyASR（INT4-g64 75 语 ASR）与 `tinylid`（3.88 MiB / 78 语 LID）Apple M2 Pro 原生 arm64 Phase 0 实测报告

- **日期**：2026-12-27
- **Linear 工单**：`BEL-561`
- **数据来源与口径**：`self-measured`（Apple M2 Pro · 8P+4E / 12 核 `arm64` · macOS，静态链接纯 Rust `libtinyasr.a` C API，上游 commit `39021c5` / Hugging Face `TelegramMessenger/TinyASR` `sha: 7a22af6e`）
- **花费与门禁标记**：
  - 现金 API 花费：**`$0.00`** · 免费额度消耗：**`$0.00`** · Colab：**`0.00 CUs`**
  - **`semanticHumanReview = 0`** · **`qualityPass = false`**（组件级客观 WER/CER、对抗回归、内存与延迟门禁，非真机音画人审）
- **原始机器读数**：[`summary.json`](summary.json)
- **阶段裁定**：**`parked`**（**技术面在非 Cohere 语种上大幅跑赢现役 `Pack B Whisper v3.1 (a25)`，但按 `BEL-561` 准入准则 ① 受限于 `TelegramMessenger` 企业组织与个人作者 `@dkaraush` 之间尚未获书面澄清的 App Store GPL-3.0 §7 版权归属，暂缓进入 Phase 1 原生选装包开发；同时 `tinylid` 明确不替代 `ECAPA-12lang-v3`，且严守 2026-12-25 核心设计红线——绝不在浏览器扩展端引入 WASM 本地模型**）。

---

## 0. 一句话裁定矩阵

| 轨道 / 维度 | 实测核心数字 | 对比现役基线 | 裁定 |
|---|---|---|---|
| **Gate 0 · 构建与合规** | `libtinyasr.a` `21.98 MiB`（静态链接基准二进制 `2.1 MiB`），`otool -L` **仅 `/usr/lib/libSystem.B.dylib`**；国区禁用词 **0 命中**；`tinyasr_load_file` 单句峰值 `phys_footprint` **`83–114 MB`**（80 句长批高水位 `142–215 MB`，零泄漏） | 体积/内存远小于 `Pack B Whisper`（`295 MB / ~600 MB RAM`）与 `SenseVoice`（`239 MB / 570–631 MiB`） | **技术全绿；法律待清**（`TelegramMessenger` vs `@dkaraush` GPL-3.0 §7 书面归属 + `YODAS v3` `CC BY 3.0` 逐源署名未完结） |
| **Track A · 12 核语 + 6 非 Cohere 语 ASR** | 冻结 `fleurs12_holdout` 12 语宏均：Clean **`7.30%`** / `vol58_pip` **`19.31%`** / `vol38_quiet` **`29.67%`** / `noise5db` **`21.42%`**；4T P-Core **`42–114× RT`**（`vi` `13.8–16.4×`），**`Pass^5` 1T≡4T `11/11` 逐比特一致** | **大幅碾压 `Pack B Whisper v3.1 (a25)`**（`all12` `-13.4 / -18.6 / -19.4 pp`，`th -46.7/-48.6/-44.7 pp`，`ar -16.4/-37.9/-37.4 pp`，`ru -10.5/-24.6/-23.1 pp`）；**但不及 `Cohere Nano ANE`**（10 共享语 `vol58 -7.9 pp`、`vol38 -14.8 pp`） | **非 Cohere 语种（`th/ru/id/vi/tr/yue/hi/uk`）极强后备选装候选**；`en/zh/ja/fr/de/es/it/pt/ar` 仍以 `Cohere Nano ANE` 为主力 |
| **Track A · 上游缺陷专项回归** | `#29` 尾静音幻觉在 `id/ms` `Session` **100%（5/5）复现 `"Terima kasih."`**，切 **`File` 模式降至 `0/5`**；`GSREval` 28 非语音 `File` 在 11/13 语 `0/28`，`id/ms` 残余 `2/28` 挂外部 Silero VAD 后清零 **`0/28`**；`#30` 流式首词丢失在 `b=1` 与 **`b=4` 均复现（最高 `13.3%`）**；`#12` 意大利语口语大数 **4/4 吞零**（`4000→400`、`20000→2000`）；`BEL-533` BPE 热词 `score=1.3` GER `14.3→42.9%` (`FOR=0`)，`score=2.5` GER `71.4%` 但触发 `FOR` 误改 | 必须复用我方现有 **Silero VAD v5 + Smart Turn v3.2 BM12** 切段喂 **`tinyasr_file`**，**禁止直接使用原生 `tinyasr_session`** | **运行层可兜底**（按轮次调用 `tinyasr_file`，禁用意大利语 `en-es-it-pt` 金额场景，热词分值硬上限 `≤1.3`） |
| **Track B · `tinylid`（3.88 MiB / 78 语）** | 延迟 **`1.7 / 2.9 / 5.5 ms`**（0.5/1/2s @ 4T），空闲 `13–19 MB`，推理峰值 `phys_footprint` **`117–121 MB`**；`clean_full` **`99.6%`**，但 `vol58_1.0s` **`54.6%`**、`quiet32_1.0s` **`57.1%`**、`noise5db_1.0s` **`32.5%`**，且 **泰语→中文（`th→zh`）误判高达 `35%–55%`** | 全面劣于现役 `ECAPA-12lang-v3`（`vol58_1.0s -17.1 pp`、`quiet32_1.0s -6.9 pp`、`noise5db_1.0s -45.9 pp`） | **不替代 `ECAPA-12lang-v3`**；仅可作非 12 语长尾语种（`tr/vi/id/hi/uk/yue`）长句（≥2s）辅检 |

---

## 1. Gate 0 · 构建、二进制、真实内存与法务合规审计

### 1.1 纯 Rust 编译与零依赖验证
- 工具链：`rustc 1.100.1` / `cargo 1.100.1`（`edition = 2024`，`Cargo.toml` `[dependencies]` 为空），`cargo build --release --features c-api` 编译耗时 **`12.38 s`**。
- 静态库与链接产物：
  - `target/release/libtinyasr.a`（`arm64` 未剥离静态归档）：**`23,044,256 B`（`21.98 MiB`）**。
  - 静态链接 C 基准可执行文件 `tinyasr_bench`（完整内置 ASR + Silero VAD + `tinylid` + `tinypar`）：**`2.1 MiB`**。
  - `otool -L` 外部动态库：**仅 `/usr/lib/libSystem.B.dylib`**（零 ONNX Runtime、零 CoreML、零 C++ 运行库）。
- **国区构建禁用词扫描**（按 `build/china-gate.js` 规则扫描 `src/`、`include/`、`libtinyasr.a`、全部 13 个 `.tzf`、`tinylid.bin`、`silero_vad.onnx`）：**`0` 命中**。
- **v10 单语种硬约束实核**：`tinyasr_version() = 10`；向 `tinyasr_session_new` 传入 `NULL`、`""` 或 `"en,ru"` 均被硬拒（返回 `NULL` 并提示先跑 `tinylid_detect`）。
- **架构与 `eou_head` 核验（13 个实测 `.tzf` 包）**：
  - `Zapformer v10`（`TZF7`，`chunk_ms=320`）：`ja.tzf`、`ko.tzf`、`th-lo.tzf`、`vi.tzf`、`yue.tzf`（5 包）。
  - `Zipformer v9a`：`ar.tzf`（`TZF7`，**唯一带超软 VAD 阈值 `vad_on=0.10 / vad_off=0.06`**，其余 12 包默认 `0.50 / 0.35`）、`zh.tzf`（`TZF6`）、`hi-mr-ur.tzf`（`TZF6`）、`fr-de.tzf`（`TZF5`）、`id-ms.tzf`（`TZF4`）、`tr-az.tzf`（`TZF4`）、`en-ru-uk.tzf`（`TZF3`）、`en-es-it-pt.tzf`（`TZF3`）。
  - **`eou_head` 仅存在于 `en-ru-uk.tzf` 与 `en-es-it-pt.tzf` 两包**，其余 11 包均缺失——证实生产集成必须保留我方 `Smart Turn v3.2 BM12`。

### 1.2 真实进程内存对照：`tinyasr_load_file`（流式读盘）vs `tinyasr_load`（内存缓冲）
> 同时采 Mach `task_vm_info.phys_footprint` 与 `/usr/bin/time -l` `peak memory footprint`，诚实修正上游 `~40–46 MB RAM`（仅权重静态估算）与真实进程解码峰值的差异。

| 模型包 | 压缩 `.tzf.gz` / 解压 `.tzf` | `load_file` 空闲 `FP` | `load_file` 单句解码 `FP` (1T / 4T) | `load`（内存版）单句 `FP` (1T / 4T) | `load_file` 省内存 | 80 句连跑中位 / 峰值 `FP` (4T) |
|---|---:|---:|---:|---:|---:|---:|
| `en-ru-uk.tzf` | `31.85 / 36.49 MiB` | `59.36 MB` | **`83.08 / 86.31 MB`** | `118.50 / 124.26 MB` | `-35.4 ~ -38.0 MB` | `113.6 / 142.2 MB`（末句回落至 `103.2`） |
| `th-lo.tzf` | `35.10 / 39.28 MiB` | `56.36 MB` | **`87.08 / 103.44 MB`** | `124.78 / 140.25 MB` | `-36.8 ~ -37.7 MB` | `162.3 / 214.8 MB`（末句回落至 `141.4`） |
| `zh.tzf` | `35.52 / 47.54 MiB` | `77.28 MB` | **`100.56 / 103.31 MB`** | `143.78 / 146.42 MB` | `-43.1 ~ -43.2 MB` | `131.8 / 152.6 MB`（末句回落至 `125.0`） |
| `ar.tzf` | `29.84 / 45.52 MiB` | `78.05 MB` | **`108.73 / 114.05 MB`** | `149.19 / 156.30 MB` | `-40.5 ~ -42.3 MB` | `155.4 / 193.8 MB`（末句 `168.3`） |

- **关键结论**：① 生产必须调用 `tinyasr_load_file`（节省 `35–43 MB` 峰值 `phys_footprint`）；② 连续 80 句（含最长 15 s 音频）无持续内存增长/泄漏，末句 `phys_footprint` 随音频时长自然回落，但 4T 长句瞬态峰值可达 **`142–215 MB`**（仍远低于 `Pack B Whisper` `~600 MB` 与 `SenseVoice` `570–631 MiB`）。

### 1.3 版权主体与许可证风险审计（Gate 0 阻断项）
1. **协议一致性**：源码、`models/*.tzf.gz`、`tinylid.bin.gz`、`tinypar.tpar.gz` 均为 `GPL-3.0-or-later`，与大肚猴客户端 GPL-3.0 协议体系兼容；内置 VAD 为 MIT `Silero VAD`。
2. **版权归属未澄清（阻塞 App Store 分发）**：GitHub 仓库 `dkaraush/tinyasr` 归属个人账号 `dkaraush`（87 次提交，另有 3 名外部贡献者：`bigbruno` 2、`morethanwords` 1、`miletskiy` 1），而权重托管于企业组织 **`TelegramMessenger/TinyASR`**，仓库内未设 CLA 或版权归属声明。`@dkaraush` 在 Issue #14 / #28 的口头/单字回复 `"yes"` **不构成 `TelegramMessenger` 企业法人及全部贡献者出具的正式 GPL-3.0 §7 App Store Additional Permission**。
3. **训练语料署名要求**：README 声明权重主要基于 `espnet/yodas3`（`CC BY 3.0`）训练并要求按数据集卡片履行逐源署名，若未来晋升分发须同步随附合规 `NOTICE`。

---

## 2. Track A · 18 语 × 4 工况原生 arm64 ASR 精度、速度与抗噪实测

### 2.1 评测口径与语料
- **核心 12 语（`th/ar/ru/en/zh/ja/ko/fr/de/es/pt/it`）**：直接复用 `BEL-450` / `BEL-532` 冻结 `fleurs12_holdout` 真实人声（每语 20 句 = 240 句 × `clean / vol58_pip / vol38_quiet`，另以 `eval/colab/sensevoice_asr/augmentations.py` 同种子生成 240 句 `noise5db_babble`），与 `Pack B Whisper v3.1 (a25)` 和 `Cohere Nano ANE` 逐句同源对照。
- **6 门扩展非 Cohere / 方言语种（`uk/tr/vi/id/hi/yue`）**：从 `google/fleurs` `test` 实时流式提取每语 20 条真实人声（共 120 句 × 4 工况 = 480 句），合计 **`1,440` 条真实人类测试语音**。
- **计分规范（Locale-aware NFC）**：全部文本在折叠前后执行 Unicode `NFC` 归一化；土耳其语（`tr`）执行 `tr-TR` 区域折叠（`İ → i`、`I → ı`，保留 `API'nin` 撇号后缀，严禁裸 ASCII `.lower()`）；阿拉伯语剥离音符/拉长符；`th/zh/yue/ja/ko` 计 CER，其余语种计 WER（`hi` 使用 `hi-Deva` 天城文标签）。

### 2.2 全 18 语 × 4 工况实测误差率（`tinyasr_file`, 4T, `beam=4`）及同集基线对比

| 语种 | 模型包 | 指标 | TinyASR Clean | TinyASR `vol58_pip` | TinyASR `vol38_quiet` | TinyASR `noise5db` | Pack B `a25` (`Clean / v58 / v38`) | Cohere Nano ANE (`Clean / v58 / v38`) |
|---|---|---|---:|---:|---:|---:|---:|---:|
| **`th`** ★ | `th-lo.tzf` | CER | **`5.96%`** | **`11.46%`** | **`19.86%`** *(+AGC `15.43%`)* | `22.79%` | `52.69 / 60.08 / 64.52%` | 不支持 |
| **`ar`** | `ar.tzf` | WER | `6.37%` | `12.47%` | `19.63%` | **`10.34%`** | `22.81 / 50.40 / 57.03%` | **`3.98 / 9.62 / 8.65%`** |
| **`ru`** ★ | `en-ru-uk.tzf` | WER | **`7.81%`** | **`27.63%`** | **`43.54%`** | `27.63%` | `18.32 / 52.25 / 66.67%` | 不支持 |
| **`ko`** | `ko.tzf` | CER | **`1.82%`** | `6.10%` | **`8.69%`** | `10.25%` | `23.74 / 30.09 / 38.65%` | `2.33 /` **`3.92`** `/ 9.31%` |
| `en` | `en-ru-uk.tzf` | WER | `7.13%` | `19.48%` | `34.44%` | `29.22%` | `10.93 / 21.14 / 36.10%` | **`5.70 / 5.83 / 13.59%`** |
| `zh` | `zh.tzf` | CER | `12.84%` | `26.42%` | `32.29%` | `27.52%` | `38.35 / 48.07 / 53.03%` | `15.23 /` **`20.15 / 24.63%`** |
| `ja` | `ja.tzf` | CER | `13.43%` | `28.98%` | `41.70%` | `24.26%` | `24.62 / 34.28 / 38.87%` | **`5.89 / 13.81 / 9.62%`** |
| `fr` | `fr-de.tzf` | WER | `11.15%` | `29.94%` | `42.86%` | `31.12%` | `18.38 / 50.87 / 65.96%` | **`9.48 / 28.45 / 31.90%`** |
| `de` | `fr-de.tzf` | WER | `7.20%` | `25.31%` | `37.47%` | `23.08%` | `11.91 / 37.97 / 63.03%` | **`4.71 / 7.14 / 11.61%`** |
| `es` | `en-es-it-pt.tzf` | WER | `4.35%` | `14.57%` | `34.35%` | `16.74%` | `6.52 / 22.39 / 38.48%` | **`2.39 / 7.77 / 13.59%`** |
| `pt` | `en-es-it-pt.tzf` | WER | `5.07%` | `17.05%` | `24.19%` | `24.19%` | `9.45 / 24.42 / 32.72%` | `6.45 /` **`15.00 / 15.83%`** |
| `it` | `en-es-it-pt.tzf` | WER | `4.44%` | `12.35%` | `17.04%` | `9.88%` | `10.37 / 23.46 / 33.33%` | **`2.47 / 1.90 / 4.76%`** |
| **`id`** ★ | `id-ms.tzf` | WER | **`6.18%`** | **`8.53%`** | **`10.59%`** | `16.76%` | 未覆盖 | 不支持 |
| **`vi`** ★ | `vi.tzf` | WER | **`4.81%`** | **`9.07%`** | **`16.48%`** | `20.00%` | 未覆盖 | 不支持 |
| **`tr`** ★ | `tr-az.tzf` | WER | **`6.33%`** | **`14.00%`** | **`25.67%`** | `20.00%` | 未覆盖 | 不支持 |
| **`yue`** ★ | `yue.tzf` | CER | **`10.31%`** | **`17.03%`** | **`21.09%`** | `25.78%` | 未覆盖 | 不支持 |
| **`hi`** ★ | `hi-mr-ur.tzf` | WER | **`7.57%`** | `22.09%` | `41.51%` *(+AGC `39.88%`)* | `21.06%` | 未覆盖 | 不支持 |
| **`uk`** ★ | `en-ru-uk.tzf` | WER | **`6.55%`** | `36.75%` | `59.83%` | `33.33%` | 未覆盖 | 不支持 |
| **聚合 `all12_core`** | — | 宏均 | **`7.30%`** | **`19.31%`** | **`29.67%`** | `21.42%` | `20.67 / 37.95 / 49.03%` | — |
| **聚合 `missing8`** | — | 宏均 | **`6.54%`** | **`18.85%`** | **`29.87%`** | `20.72%` | `18.81 / 40.23 / 52.72%` | — |
| **聚合 `non_cohere8`** ★ | — | 宏均 | **`6.94%`** | **`18.32%`** | **`29.82%`** | `23.42%` | — | 不支持 |
| **聚合 `all18`** | — | 宏均 | **`7.18%`** | **`18.85%`** | **`29.51%`** | `21.89%` | — | — |

> 注：★ 标记为 Cohere Transcribe 2 Nano 不支持的 8 门非 Cohere 语种（`th/ru/uk/tr/vi/id/hi/yue`）。Cohere `vol58/vol38` 基线为同批前 5 句/语（50 句）口径。

### 2.3 `enable-musan=0` vs Silero VAD 音量门限根因消融（`vol38_quiet` + Gated AGC）
初始读数中发现 `ar.tzf`（唯一配置 `vad_on=0.10/vad_off=0.06`）在 `vol38_quiet` 上 `emptyHyps = 0`（`del=8`），而默认 `vad_on=0.50` 的 `hi (e=5)`、`uk (e=4)`、`ru (e=3)`、`en (e=2)`、`ja (e=2)`、`th (e=1)` 出现明显漏检/删词。为剥离「低音量被 VAD 掐断」与「`enable-musan=0` 抗混响/抗噪不足」两类根因，对 `vol38_quiet` 施加零成本受控 Gated AGC（active RMS `> -48 dBFS` 时抬升至 `-15 dBFS`，上限 `+24 dB`）：

| 语种 | Clean | `vol38` 原始（`empty / del`） | `vol38` + Gated AGC（`empty / del`） | Δ AGC | 根因归类 |
|---|---:|---:|---:|---:|---|
| **`th`** | `5.96%` | `19.86%` (`e=1, del=201`) | **`15.43%`** (`e=0, del=114`) | **`-4.43 pp`** | **VAD 音量门限为主**（AGC 显著救回） |
| **`hi`** | `7.57%` | `41.51%` (`e=5, del=130`) | `39.88%` (`e=4, del=116`) | `-1.63 pp` | VAD + `enable-musan=0` 混合 |
| `en` | `7.13%` | `34.44%` (`e=2, del=50`) | `33.97%` (`e=2, del=42`) | `-0.47 pp` | **`enable-musan=0` 声学失真为主** |
| `ru` | `7.81%` | `43.54%` (`e=3, del=96`) | `44.44%` (`e=1, del=74`) | `+0.90 pp` | **`enable-musan=0` 声学失真为主**（空转减但替换增） |
| `uk` | `6.55%` | `59.83%` (`e=4, del=145`) | `60.68%` (`e=4, del=145`) | `+0.85 pp` | **`enable-musan=0` 强敏感** |
| `ja` | `13.43%` | `41.70%` (`e=2, del=229`) | `48.88%` (`e=3, del=280`) | **`+7.18 pp`** | **AGC 放大 HVAC 底噪导致倒退** |
| `ar` | `6.37%` | `19.63%` (`e=0, del=8`) | `19.89%` (`e=0, del=9`) | `+0.26 pp` | 自带 `vad_on=0.10`，无需 AGC |

### 2.4 5 轮交错速度与 `Pass^5` 逐比特确定性（Apple M2 Pro，1T vs 4T P-Core，`beam=4`）

| 模型包 | 架构 | 1T 中位速度 (`RTF` [min–max]) | 4T 中位速度 (`RTF` [min–max]) | 冷加载中位 | 峰值 `FP` (1T / 4T) | `Pass^5` 1T≡4T |
|---|---|---:|---:|---:|---:|:---:|
| `en-ru-uk.tzf` | Zipformer | `69.3×` (`0.0144` [`0.0138–0.0189`]) | **`113.6×`** (`0.0088` [`0.0079–0.0121`]) | `118.2 ms` | `110.5 / 106.2 MB` | **100% 逐比特一致** |
| `tr-az.tzf` | Zipformer | `43.5×` (`0.0230`) | **`90.2×`** (`0.0111`) | `110.6 ms` | `133.9 / 132.1 MB` | **100% 逐比特一致** |
| `zh.tzf` | Zipformer | `46.5×` (`0.0215`) | **`86.1×`** (`0.0116`) | `122.9 ms` | `135.2 / 149.6 MB` | **100% 逐比特一致** |
| `hi-mr-ur.tzf` | Zipformer | `34.2×` (`0.0292`) | **`72.7×`** (`0.0138`) | `113.2 ms` | `160.9 / 183.3 MB` | **100% 逐比特一致** |
| `id-ms.tzf` | Zipformer | `35.4×` (`0.0283`) | **`62.4×`** (`0.0160`) | `117.7 ms` | `141.1 / 141.9 MB` | **100% 逐比特一致** |
| `ja.tzf` | Zapformer | `28.5×` (`0.0351`) | **`56.7×`** (`0.0176`) | `116.9 ms` | `135.3 / 171.3 MB` | **100% 逐比特一致** |
| `ko.tzf` | Zapformer | `25.0×` (`0.0400`) | **`54.0×`** (`0.0185`) | `113.6 ms` | `116.6 / 163.3 MB` | **100% 逐比特一致** |
| `ar.tzf` | Zipformer | `25.3×` (`0.0396`) | **`51.2×`** (`0.0196`) | `172.0 ms` | `164.6 / 182.5 MB` | **100% 逐比特一致** |
| `yue.tzf` | Zapformer | `22.1×` (`0.0452`) | **`50.2×`** (`0.0199`) | `114.4 ms` | `114.2 / 155.4 MB` | **100% 逐比特一致** |
| `th-lo.tzf` | Zapformer | `22.8×` (`0.0440`) | **`42.4×`** (`0.0236`) | `126.7 ms` | `124.7 / 158.5 MB` | **100% 逐比特一致** |
| `vi.tzf` | Zapformer | `16.4×` (`0.0612`) | `13.8×` (`0.0727`) *(4T 线程争用)* | `197.8 ms` | `117.8 / 154.8 MB` | **100% 逐比特一致** |

- 跨包冷切换耗时（`zh ↔ en-ru-uk ↔ th-lo` 5 轮 15 次）：中位 **`111.9 ms`**（范围 `[104.6–165.2 ms]`），比 `Pack B Whisper`（`659–747 ms`）快 **`6×`**。

---

## 3. Track A · 已知上游缺陷与产品对抗专项回归

### 3.1 `GSREval` 纯非语音与静音幻觉（28 条 × 13 语）
语料：8 条 `halluc_wav16`（纯零/键盘/音乐/`-55 dB`/`-45 dB`）+ 20 条 `bel450_exact_sil20`。
- **9/13 语全模式零幻觉（`0/28 = 0.0% HTR`）**：`th / ru / en / ar / tr / vi / yue / zh / ko`。
- **4 门语种暴露模式差异**：
  - **`id` & `ms`（`id-ms.tzf`）**：`Session (b=1 / b=4)` **`28/28 (100% HTR)`** 全吐 `"Terima kasih."`；`File (b=4)` 降至 `2/28 (7.1%)`（仅 `gsr_jianpan` 与 `BSIL_16` 渗漏）；**前置外部 Silero VAD 门控（`speech_s > 0`）后 `0/28 (0.0% HTR)` 彻底清零**。
  - **`ja`（`ja.tzf`）**：`File (b=4)` **`0/28 (0.0%)`**，但 `Session (b=4)` 暴增至 **`16/28 (57.1% HTR)`**（吐 `"はい。"`），`Session (b=1)` `1/28`。
  - **`hi`（`hi-mr-ur.tzf`）**：`File (b=4)` 与 `Session (b=4)` 均为 **`0/28`**，`Session (b=1)` `2/28 (7.1%)`（吐 `"और यह एक बहुत ही"`）。

### 3.2 Issue #29 尾静音幻觉（有效人声 + `0.0 / 0.5 / 1.5 / 3.0 s` 数字静音 + 纯 1s/3s 零音频）
- **`id` / `ms` 100% 复现**：`Session (b=1 & b=4)` 对纯零音频与 **5/5（100%）** 人声+3.0s 尾静音均追加 `"Terima kasih."`；**`File (b=4)` 模式下纯零与人声+3.0s 尾静音全部 `0/5 (0.0%)`**。
- **`hi`**：`Session (b=1)` `1/5`（`FL_HI_05` 追加 `"और यह एक बहुत ब"`）；`Session (b=4)` 与 `File (b=4)` 均 `0/5`。
- 其余 10 语（`th/zh/en/ru/ar/tr/vi/yue/ja/ko`）：全模式 `0/5`。

### 3.3 Issue #30 流式 `Session` 提交后下句首词丢失（`beam=1` vs `beam=4`）
- 源码根因已于 `src/session.rs:384` 实锤（当前上游 `39021c5` 仍未修复）：`let o0 = self.open0 as f64 / SR as f64 - 0.02; all.into_iter().filter(|w| w.t >= o0)` 会裁掉被左上下文重定时到 `o0` 之前的句首词。
- 实测结果：
  - **1.8 s 停顿（7 语 × 5 串 = 101 句界）**：`Session (b=1)` 丢 `2/101 (2.0%)`，`Session (b=4)` 丢 **`3/101 (3.0%)`**（`en`: 丢 `"20th"`；`zh`: 丢 `"巴黎"`；`id`: 丢 `"segredasi"`）。
  - **0.5 s 短停顿触发句点提交路径（`de/en/ru` 45 句界）**：`de (b=1)` **`1/15 (6.7%)`**（丢 `"ganze"`），`en (b=1)` `1/15 (6.7%)`，**`en (b=4)` `2/15 (13.3%)`**（丢 `"all"`）。
- **结论**：**提高到 `beam=4` 无法清零 `#30`**；生产路线严禁使用连续 `tinyasr_session`，必须由我方 Silero VAD v5 + Smart Turn v3.2 切出完整语段后逐段调用 `tinyasr_file`。

### 3.4 Issue #12 口语大数吞零
| 样本 | 原文口语金额 | TinyASR 实测输出 | 是否吞零 |
|---|---|---|:---:|
| `it_4000` (`en-es-it-pt.tzf`) | `quattromila euro` (`4000`) | `Il prezzo totale è 400 €.` | **YES（吞零！）** |
| `it_20000` (`en-es-it-pt.tzf`) | `ventimila euro` (`20000`) | `Abbiamo speso 2000 € per il progetto.` | **YES（吞零！）** |
| `it_40000` (`en-es-it-pt.tzf`) | `quarantamila persone` (`40000`) | `Ci sono 4000 persone nello stadio.` | **YES（吞零！）** |
| `it_3000_5000` (`en-es-it-pt.tzf`) | `tremila euro e cinquemila dollari` | `Il budget è 300 € e 5000 $.` | **YES（`3000→300`！）** |
| `en_4000_20000` (`en-ru-uk.tzf`) | `four thousand / twenty thousand / six hundred` | `The contract is 4,000, not 20,000, and the deposit is 600 dollars.` | NO（准确） |
| `ru_4000_20000` (`en-ru-uk.tzf`) | `четыре тысячи / двадцать тысяч` | `Сумма составляет 4000 евро, а не 20 тысяч евро.` | NO（准确） |
| `zh_4000_20000` (`zh.tzf`) | `四千元 / 两万元 / 六百美元` | `这次预算4000元，不是2万元，定金600美元。` | NO（准确） |
| `cs_ver_guard` (`zh.tzf`) | `600美元 / 500美元` | `这次升级从 V 两到 V 三月度涨到600美元，注意不是500美元，也不是 DeepC。` | NO（金额准确） |

- **结论**：意大利语 `en-es-it-pt.tzf` **4/4 稳定复现吞零**（构成金融/商务翻译高危硬伤），`en / ru / zh` 未复现。

### 3.5 `BEL-533` BPE 上下文热词（`tinyasr_file_set_context`）与单语混说退化
- **热词 `GER / FOR`（`zh.tzf` 测 14 术语 `cs_dev_1..3` + 反例 `cs_ver_guard`）**：
  - `noctx`：**GER = `2/14 (14.3%)`**，`FOR = False`（`"DeepSea" → "DeepC"`）。
  - `score = 1.3`（默认）：**GER = `6/14 (42.9%, +28.6 pp)`**，**`FOR = False`**（未误改为 `DeepSeek`，保留安全边界）。
  - `score = 2.5`：**GER = `10/14 (71.4%, +57.1 pp)`**，但 **`FOR = True`**（把 `"DeepSea"` 误改写为 `"DeepSeek"`！）。
- **单语强约束与中英混说实测（`conv12` 12 轮双语交替 + `en_open_mix`）**：
  - 意外利好：**`zh.tzf`（`zh-Hans`）原生具备完整中英混说能力**——`conv12` 强制锁 `zh-Hans` 识英文轮次 **WER 仅 `6.35%`**（追平 `en-ru-uk.tzf` 英文轮次 `6.35%`），`en_open_mix` 英文开场 + 中文正文完整出字；
  - 反向惨跌：`en-ru-uk.tzf` 强制锁 `en` 识中文轮次 **CER `100.0%`**（整句吐空串 `""`），`cs_dev_1` 亦全空——证明**一旦选错非中文单语包会彻底丢字，高度依赖上游高精度低音量 LID**。

---

## 4. Track B · `tinylid`（3.88 MiB / 78 语）vs 现役 `ECAPA-12lang-v3`

### 4.1 内存与 5 轮推理延迟（Apple M2 Pro）
- **体积与加载**：`tinylid.bin.gz` `3.70 MiB`（`3.88 MB`）/ 解压 `4.2 MiB`；冷加载 **`17.16 ms`**（无 VAD）/ **`22.05 ms`**（挂 Silero VAD），含 **79 类**（78 语 + `nospeech`）。
- **真实进程内存（`/usr/bin/time -l`）**：空闲加载 `phys_footprint` 仅 `12.95 MB`（无 VAD）/ `19.36 MB`（挂 VAD），但 **`exact=1`（30s Whisper-tiny 编码器补零）推理峰值 `phys_footprint` 达 `117.38–121.33 MB`**（近上游 `~31 MB` 空闲宣称的 4×）。
- **5 轮中位延迟（`detect` = VAD + `exact=1` / `raw` = `exact=0`）**：
  - `0.5s`：`1T 2.5 ms` / **`4T 1.7 ms`**（`exact=0`: `1.2 ms`）
  - `1.0s`：`1T 5.0 ms` / **`4T 2.9 ms`**（`exact=0`: `2.0 ms`）
  - `2.0s`：`1T 10.2 ms` / **`4T 5.5 ms`**（`exact=0`: `3.9 ms`）
  - `full`（~8–10s）：`1T 45.2 ms` / **`4T 23.8 ms`**
  - 速度比 `ECAPA-12lang-v3` CoreML（`7.1 / 11.4 / 20.2 / 37.0 ms`）快 `3–4×`，比 ONNX（`15.3 / 26.3 / 47.2 / 90.0 ms`）快 `8–9×`。

### 4.2 FLEURS 12 语准确率与泰语→中文偏置实测（240 句对照 `BEL-412` `ECAPA-12lang-v3`）

| 测试工况 | `ECAPA-12lang-v3` (`BEL-412`) | `tinylid` (`detect` VAD ON) | `tinylid` (`raw e1` 无 VAD) | `tinylid` 78 语无约束 | 差值 (`tinylid` vs `ECAPA v3`) | `tinylid` 泰语准确率 & **`th→zh` 误判数** |
|---|---:|---:|---:|---:|---:|---|
| `clean_0.5s` | **`69.1%`** | `63.8%` (`ns=1`) | `65.4%` (`e0: 63.8%`) | `51.7%` | **`-5.3 pp`** | `th 50.0%` (**`th→zh`: 6/20 = 30%**) |
| `clean_1.0s` | **`88.7%`** | `87.1%` (`ns=1`) | `87.1%` (`e0: 86.7%`) | `74.2%` | **`-1.6 pp`** | `th 80.0%` (`th→zh`: 3/20 = 15%) |
| `clean_2.0s` | **`96.8%`** | `94.6%` (`ns=0`) | `94.6%` | `88.3%` | **`-2.2 pp`** | `th 90.0%` (`th→zh`: 0/20) |
| `clean_full` (~8–10s) | — | **`99.6%`** (`ns=0`) | **`99.6%`** | **`99.6%`** | — | `th 100.0%` (`th→zh`: 0/20) |
| **`vol58_pip_1.0s`** | **`71.7%`** | `54.6%` (`ns=3`) | `56.2%` (`e0: 55.0%`) | `39.6%` | **`-17.1 pp`!!** | `th 45.0%` (**`th→zh`: 7–8/20 = 35–40%!!**) |
| **`vol58_pip_2.0s`** | **`91.0%`** | `75.0%` (`ns=0`) | `76.2%` | `59.6%` | **`-16.0 pp`!!** | `th 50.0%` (**`th→zh`: 8/20 = 40%!!**) |
| `vol58_pip_full` | — | `95.0%` (`ns=0`) | `95.4%` | `91.7%` | — | `th 85.0%` (`th→zh`: 3/20) |
| **`quiet32_1.0s` (-32 dBFS)** | **`64.0%`** | `57.1%` (`ns=5`) | `55.4%` (`e0: 55.8%`) | `38.8%` | **`-6.9 pp`** | `th 40.0%` (**`th→zh`: 8/20 = 40%!!**) |
| `vol38_quiet_1.0s` | — | `43.3%` (`ns=7`) | `46.2%` | `29.6%` | — | `th 35.0%` (**`th→zh`: 7–9/20 = 35–45%!!**) |
| `vol38_quiet_full` | — | `89.6%` (`ns=1`) | `90.0%` | `81.7%` | — | `th 70.0%` (**`th→zh`: 6/20 = 30%!!**) |
| **`noise5db_1.0s`** | **`78.4%`** | `32.5%` (`ns=2`) | `30.4%` | `22.5%` | **`-45.9 pp`!!** | `th 25.0%` (**`th→zh`: 10–11/20 = 50–55%!!**) |
| `noise5db_full` | — | `66.2%` (`ns=1`) | `62.1%` | `48.8%` | — | `th 45.0%` (**`th→zh`: 7/20 = 35%!!**) |

- **6 门扩展语种（`uk/tr/vi/id/hi/yue`，120 句）**：`clean_full` 达 **`98.3%`**（`uk/tr/vi/id/hi` 全 **`100%`**，`yue` `90%` [18/20 `yue`、1 `zh`、1 `th`]）；但 1.0s 低音量下急跌至 `vol58_1.0s 45.8%`、`vol38_1.0s 35.0%`（无约束 78 语仅 `15.8%`）。
- **`conv12` 双语交替（`zh,en`）**：`clean` `12/12`、`vol58_pip` `12/12`、`vol38_quiet` `11/12`（0.45s Turn 6 `"Sure."` 误判 `zh`）。
- **非语音拦截（`halluc_wav16` 8 条）**：挂 Silero VAD 后 **`8/8 (100%)`** 正确返回 `nospeech`（`det_rc=0`）；**不挂 VAD 时 `0/8`**，证实 VAD 不可省略。
- **Track B 结论**：**`tinylid` 明确不替代现役 `ECAPA-12lang-v3`**——Whisper-tiny 编码器在低音量/强噪短窗下不仅总体大跌 `-17 ~ -46 pp`，还**严重复现历史 Whisper-tiny 对泰语偏向中文（`th→zh` 35%–55%）的致命误判**（直接导致 `zh↔th` 听译切错语言）。仅可在未来扩展至第 13+ 门长尾语种且语段 `≥ 2 s` 干净语音时，作为 `ECAPA-12lang-v3` 之外的二级兜底。

---

## 5. 最终裁定（`parked`）与解封进入 Phase 1 条件

1. **台账状态**：`models/telegram-tinyasr.md` 记为 **`parked`**（非 `rejected`——因其在非 Cohere 语种 `th/ru/id/vi/tr/yue/hi/uk` 上较现役 `Pack B Whisper v3.1` 存在 `-10 ~ -49 pp` 精度代差与 `30–75×` 速度优势；亦非 `candidate`——因 Gate 0 法律红线尚未闭环）。
2. **解封进入 Phase 1 原生选装包的 4 条硬前置条件**：
   - **法务解封（核心阻塞项）**：就 `TelegramMessenger` 组织与 `@dkaraush` + 外部贡献者的版权主体归属取得明确书面 **GPL-3.0 §7 App Store Additional Permission** 留证，并补齐 `espnet/yodas3`（`CC BY 3.0`）`NOTICE` 署名清单。
   - **架构定位锁定**：仅用于 **iOS / macOS 原生 App**（严守 2026-12-25 红线，绝不进浏览器扩展 WASM），专门替代/扩容 **非 Cohere 语种选装包（`th/ru/id/vi/tr/yue`，辅以 `ko` / 无 ANE 旧机兜底）**；`en/zh/ja/fr/de/es/it/pt/ar` 维持 `Cohere Nano ANE` 主力地位，**禁用 `en-es-it-pt` 意大利语金额场景（`#12`）**。
   - **运行层强制约束**：接入我方现有 **Silero VAD v5 + Smart Turn v3.2 BM12 + `ECAPA-12lang-v3`**，按语段调用 **`tinyasr_load_file` + `tinyasr_file`**（禁用连续 `tinyasr_session`，规避 `#29`、`#30` 与 `ja` `57%` 非语音幻觉）；对 `th` 按需开启受控 Gated AGC（`-4.43 pp`），热词 `score ≤ 1.3` 守 `FOR = 0`。
   - **对外传播定级**：当前保持 **Tier 3（`NO-PUBLISH`）**，不产社媒草稿。
