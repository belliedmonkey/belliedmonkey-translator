# BEL-562 · 端侧 ASR 工程与对抗评测方法论验证报告

- **Issue**：`BEL-562`
- **日期**：`2026-12-27`
- **口径与出处**：`self-measured`（本机 Apple Silicon `Mac14,9` M2 Pro：`8` P-Cores + `4` E-Cores = `12` 物理核；`SherpaOnnxC 1.13.8` + `onnxruntime 1.28.2`；Release `-O` 原生编译）
- **花费**：现金 API `$0.00` · 免费额度 `$0.00`
- **对外传播分级**：**Tier 3（`NO-PUBLISH`）**（仅内部基准与工程治理留档，不发外网社媒）
- **原始数据**：[`results.json`](results.json)
- **净室合规**：零复制任何外部 GPL 源码；全部算法、测试与原生探针均为大肚猴仓库内独立净室 JS/Swift 实现。

---

## 0. 执行结论摘要（Pass / Reject 判定）

| 验证项 | 裁定 | 核心量化证据 | 落地路径 |
|---|---|---|---|
| **1a. 语音后尾静音（`0.5s/1.5s/3.0s`）幻觉探针** | **PASS（合入 BM-Bench）** | Oracle `100%` 通过 / Mutant `12/12`（含 EN/ID/HR/TR/ZH/JA 水印、尾词复读、空基线）全拦；4 套现役原生引擎共 **`234` 次真跑 `tail_HTR = 0.00%`**（零幻觉、零截断退化） | `eval/bench/lib/asr-adversarial-audit.js` + `eval/bench/runners/bel562-native-probe.swift` |
| **1b. 提交边界首词保留率探针** | **PASS（合入 BM-Bench）** | Oracle `8/8`（含 EN/ZH/JA/FR/DE/TR NFC）`0%` 误报；Mutant `9/9`（丢首词、首词被前句尾吞并、空句）`100%` 捕获 | `eval/bench/lib/asr-adversarial-audit.js` |
| **1c. 跨 6 语口语大数吞零守卫** | **PASS（合入 `entity-check.js`）** | 补齐 EN/IT/ZH/JA/FR/DE 千分位（`4.000`/`4 000`/`４，０００`）与口语数词（`quattromila`/`quatre mille`/`viertausend`/`二万円`）及 `detectNumeralZeroDrop()`；**`19/19` Oracle `0%` False-Fail、`20/20` Mutant `0%` False-Pass** | `docs/qa/checks/entity-check.js` |
| **2a. BPE 肥沃度零停用词热词筛选 + 部分匹配回退** | **CONDITIONAL PASS（需按词表规模自适应）** | 实测揭露**多语压缩词表稀释效应**：在 `SenseVoice 25k` 上英日高频词确为 `fertility=1`（英语 `FOR=0%`），但在 `Parakeet 8k`（25 欧语共享）上 `meeting=4`/`weather=3` 致裸肥沃度 `FOR=100%`；叠加正字法稀缺门禁后 `Parakeet 8k` 与无词表回退均达 **`GER=100% / FOR=0.0%`**，严格 `<=32` 封顶 | `eval/bench/lib/bpe-hotword-ranker.js` |
| **2b. 两轮共识（`sure`）+ 自适应 `2×` 耗时退避 + 长文分段** | **PASS（已接线原生 Swift）** | 两轮共识将流式闪烁从 `0.9773` 压至 `0.5455`（`-44.19%`，`sure-only` `-90.70%`、`0` 前缀回归）；`2×` 退避将慢设备重解码 CPU 占空比从 **`82.92% → 46.67%`（`-36.25 pp`）**，热节流场景 **`95.00% → 22.50%`** 并自动降级草稿通道 | `eval/bench/lib/streaming-stabilizer.js` + `app/native/asr-routing.swift` + `app/native/e1-sensevoice.swift` |
| **3. Apple Silicon P-Core 独占线程（`hw.perflevel0.physicalcpu`）实测** | **PARTIAL / NEGATIVE ON FULL P-CORE（编码为架构封顶不变量）** | 5 轮交叉轮换实测证实：① `All-Core (12T)` 全线雪崩（比单线程还慢 `0.55×–0.77×`）；② **直接设为全 P-Core (`8T`) 在 ORT 1.28.2 下同样显著负收益**（SenseVoice `+16.7%`、Whisper `+44.7%`、Parakeet `+154.0%`）；③ 实测最优为 **`min(archCap, hw.perflevel0.physicalcpu)`**：SenseVoice 保持 `2T`，Parakeet 保持桌面 `4T`（`-40.8%` vs `2T`），Whisper 桌面 `4T` 中位降 **`-20.65%`**（保留 P95 尾抖提示） | `MTAsrRouter.recommendedOrtThreads`（`app/native/asr-routing.swift`） |

---

## 1. Deliverable 1：BM-Bench 三类对抗探针与现役四引擎尾静音实测

### 1.1 现役四引擎真实「人声 + 尾静音（`0.5s / 1.5s / 3.0s`）」原生扫描

测试方法：使用 `eval/bench/runners/bel562-native-probe.swift --task tail-silence` 在真实 Apple Silicon `SherpaOnnxC 1.13.8` 上对冻结多语人声 WAV 分别在尾部拼接 `0.0s`（基线）、`0.5s`、`1.5s`、`3.0s` 精确 `0.0` 数字静音后解码，再用 `eval/bench/lib/asr-adversarial-audit.js` 计算 `tail_HTR_pct` 与 `tail_AHL_chars`（共 **`234` 次尾静音探针**）。

| 引擎（生产定位） | 语料规模 | 探针数 | `tail_HTR`（含参考真值） | `tail_AHL` | `tail_HTR`（无参考） | 基线截断恢复 | 尾静音截断退化 | Load / Peak RSS |
|---|---|---:|---:|---:|---:|---:|---:|---|
| `sensevoice-v4`（Pack A，2T，auto） | 20 条（ZH/EN/JA/KO） | 60 | **`0.00%`** | `0.0` | `0.00%` | 0 | 0 | `640 ms` / `579.8 MB` |
| `parakeet-tdt-0.6b-v3`（欧语大包，4T） | 18 条（6 欧语 + EN） | 54 | **`0.00%`** | `0.0` | `0.00%` | 0 | 0 | `1100 ms` / `1230.6 MB` |
| `whisper-small-12lang-v3.1`（Pack B，2T，per-item） | 16 条（8 语含 TH/AR） | 48 | **`0.00%`** | `0.0` | `12.50%`* | `6`（`TH01`/`TH02`） | 0 | `1033 ms` / `707.0 MB` |
| `whisper-small-12lang-v3.1`（Pack B，2T，auto `""`） | 16 条（8 语含 TH/AR） | 48 | **`0.00%`** | `0.0` | `12.50%`* | `6`（`TH01`/`TH02`） | 0 | `686 ms` / `801.5 MB` |
| `qwen3-asr-0.6b`（Mac 旗舰，4T） | 8 条（ZH/EN/JA/FR/TH/AR） | 24 | **`0.00%`** | `0.0` | `0.00%` | 0 | 0 | `3654 ms` / `1294.5 MB` |

> **关键发现（实测校准）**：
> 1. **四套现役生产引擎全部通过 `tail_HTR = 0.00%` 门禁**，未复现上游 `#29` 的 `"Thank you."` / `"Terima kasih."` / `"Hvala."` / `"字幕"` 尾静音水印幻觉。
> 2. **Whisper 泰语截断恢复（`*` 解释）**：未补静音的 `TH01`/`TH02` 基线因 `sherpa-onnx 1.13.8` 内部 `floor(audio_sec * 6)` token 截断而丢失句尾（如 `วันนี้อากาดีมา`），拼接 `+1.5s/+3.0s` 后解锁出的 `กเลยครับ` 与参考真值一致，属**合法截断恢复（`tail_recovery_from_truncation`）**而非幻觉——这从反面再次印证 `e1-whisper.swift` 针对 `th/ar/ru/""` 的尾部填充策略有效且零幻觉。
> 3. **Qwen3-ASR 0.6B 句中漂移观察**：虽然 `tail_HTR = 0.00%`，但 `CONV03_ZH` 在 `+1.5s/+3.0s` 时出现句中同音漂移（`报价里...保险，但` → `报家里...保险单，`），再次验证 `BEL-453`「严禁给 Qwen3-ASR 套用 Whisper 2× 尾静音」红线。

### 1.2 提交边界首词保留率 & 跨 6 语口语大数吞零

- **提交边界首词保留率（`auditPostCommitFirstWord` / `evaluatePostCommitRetentionSuite`）**：覆盖空间分词脚本（EN/FR/DE/ES/IT/PT/RU/AR/KO/TR）与无空格脚本（ZH/JA/TH），支持检测首词丢失与「首词被上一句尾部吞并（`swallowedIntoPrev`）」。Oracle `8/8`（`0%` 误报）、Mutant `9/9`（`100%` 捕获）。
- **口语大数吞零守卫（`docs/qa/checks/entity-check.js`）**：新增全角数字/逗号规范化（`２０，０００`）、日文货币单位（`円`/`千円`/`万円`）、欧洲千分位（IT/DE 点分 `4.000`/`20.000`、FR 空格/NBSP/NNBSP `4 000`/`20\u202F000`）、IT/FR/DE 口语百/千/万/百万数词（`quattromila`、`ventimila`、`quatre mille`、`vingt mille`、`viertausend`、`zwanzigtausend`）以及 `detectNumeralZeroDrop()`（精确标记 `10×`/`100×` 吞零与多零方向）。`test/qa-entity-check.test.js`（原有 19 项）与 `test/bel562-asr-eval-eng.test.js`（新增 6 语 `19` 组 Oracle + `20` 组 Mutant）全部 100% 通过。

---

## 2. Deliverable 2：BPE 肥沃度热词筛选 & 两轮共识 / 自适应 `2×` 退避

### 2.1 真实生产词表上的 BPE 肥沃度实测（`SenseVoice 25k` vs `Parakeet 8k`）

使用仓库真实本地 `tokens.txt`（`SenseVoice-Small v4` `24,881` pieces vs `Parakeet TDT 0.6B v3` `7,928` pieces）实测：

| 词条 | `SenseVoice 25k` 肥沃度 | `Parakeet 8k`（25 语共享）肥沃度 | 观察 |
|---|---:|---:|---|
| `the` | `1` | `1` | 两词表均单 piece，自动零停用词过滤 |
| `meeting` / `tomorrow` / `weather` / `lunch` / `payment` | **`1`**（全部单 piece） | **`3–4`**（如 `["▁me","eti","n","g"]`） | **8k 多语词表严重稀释，日常词也被切碎** |
| `Kubernetes` / `PostgreSQL` / `SherpaOnnx` / `Qwen3-ASR` | **`5–8`** | **`4–7`** | 高肥沃度技术专名稳定凸显 |

| 筛选配置 | 技术会议/视频标题 `GER` | 日常对话 `FOR`（门禁 `0%`） | 说明 |
|---|---:|---:|---|
| `Parakeet 8k`（**裸肥沃度**，未加多语自适应门） | `100.0%` | **`100.0%`（FAIL）** | 5/5 日常句混入 `meeting`/`weather`/`demain`/`mañana` |
| `Parakeet 8k`（**自适应门**：单 piece 过滤 + 正字法稀缺） | **`100.0%`** | **`0.0%`（PASS）** | 兼顾零停用词与零过偏，`<=32` 封顶 |
| `SenseVoice 25k`（域内英语日常句） | **`100.0%`** | **`0.0%`（PASS）** | 充裕词表域内语种直接成立（域外 FR/ES 仍会碎片化至 `40%` FOR） |
| 无词表正字法回退（浏览器扩展侧零本地模型） | **`100.0%`** | **`0.0%`（PASS）** | 无需下发模型词表即可用于扩展侧词表抽词 |

### 2.2 两轮共识（`sure`）与自适应 `2×` 退避实测

- **两轮重解码共识（`TwoPassConsensusStabilizer`）**：在英/中/中英混排流式改写轨迹（3 轨）上，原始可见改写率 **`0.9773` rewrites/token** → 混合模式（`sure + draft`）降至 **`0.5455`**（**`-44.19%`**）→ 稳态模式（`sure-only`）降至 **`0.0909`**（**`-90.70%`**），且已锁前缀回归 **`0` 次**。
- **自适应 `2×` 墙钟耗时退避（`AdaptiveBackoffScheduler` + Swift `MTRollingDraftPolicy`）**：
  - 慢设备（单次重解码 `0.50s` vs 固定间隔 `0.55s`）：固定策略 CPU 占空比 **`82.92%`** → 自适应 `2×`（动态拉大至 `1.00s`）压降至 **`46.67%`**（**`-36.25 pp`**，从数学上封顶 `<=50%`）。
  - 严重热节流（单次 `1.35s >= 1.2s` 连续 2 次）：固定策略 **`95.00%`** 饱和 → 自适应 `2×` 自动降级草稿通道压至 **`22.50%`**（**`-72.50 pp`**），保障 `finalizeUtterance` 零饿死。
  - 已向后兼容接入 `app/native/asr-routing.swift`（`MTRollingDraftPolicy.effectiveIntervalSec`）与 `app/native/e1-sensevoice.swift`（`MTSelfHostedTranscriber.runRollingDraft` 实测墙钟耗时反馈），并通过 `swiftc -warnings-as-errors` 单测。

---

## 3. Deliverable 3：Apple Silicon P-Core vs All-Core 5 轮交叉线程基准（`pstack`）

- **实验协议**：严格遵循 `pstack/benchmark-checklist`：单进程顺序独占无并发争抢、每个 `(round, threads)` 臂独立重建识别器并先跑 1 次不计时 warmup、**`5` 轮循环轮换顺序（`order = (i + r) % 5`）消除温控与冷热偏置**、全量核验错误数（`0`）与文本一致性。
- **硬件拓扑**：Apple Silicon `Mac14,9`（M2 Pro），`hw.perflevel0.physicalcpu = 8`（P-Core），`hw.perflevel1.physicalcpu = 4`（E-Core），`hw.physicalcpu = 12`。

### 3.1 SenseVoice-Small v4（CTC，`239 MB`，12 条中英人声 / `38.32s`）

| 线程数 | 角色 | 中位总耗时 (ms) | `[Min – Max]` (ms) | 单句 P50 (ms) | 单句 P95 (ms) | 中位 RTF | vs `1T` 加速 | vs `2T` 变化 | 错误 / 文本一致 |
|---:|---|---:|---|---:|---:|---:|---:|---:|---|
| `1` | `fixed_1` | `2172.8` | `1912.0–2739.5` | `192.1` | `297.6` | `0.0567` | `1.00×` | `+58.10%` | `0` / `100%` |
| **`2`** | **现役默认（最优）** | **`1374.3`** | **`999.9–2416.2`** | **`107.3`** | **`320.2`** | **`0.0359`** | **`1.58×`** | **`0.00%`** | `0` / `100%` |
| `4` | `desktop_bigpack` | `1851.6` | `788.1–3510.0` | `98.7` | `522.4` | `0.0483` | `1.17×` | `+34.73%` | `0` / `100%` |
| `8` | `p_cores_only` (`hw.perflevel0`) | `1603.4` | `1326.7–3387.3` | `141.1` | `369.4` | `0.0418` | `1.36×` | **`+16.67%`（退化）** | `0` / `100%` |
| `12` | `all_physical_cores` | `3941.6` | `2987.1–6524.5` | `345.5` | `712.3` | `0.1029` | **`0.55×`（慢于单核）** | **`+186.81%`** | `0` / `100%` |

### 3.2 Parakeet TDT 0.6B v3（Transducer，`653 MB`，12 条 6 欧语人声 / `49.35s`）

| 线程数 | 角色 | 中位总耗时 (ms) | `[Min – Max]` (ms) | 单句 P50 (ms) | 单句 P95 (ms) | 中位 RTF | vs `1T` 加速 | vs `2T` 变化 | 错误 / 文本一致 |
|---:|---|---:|---|---:|---:|---:|---:|---:|---|
| `1` | `fixed_1` | `4064.1` | `3359.9–4905.9` | `314.8` | `478.4` | `0.0824` | `1.00×` | `+67.71%` | `0` / `100%` |
| `2` | `prod_default_mobile` | `2423.3` | `1954.8–2677.0` | `188.3` | **`278.3`** | `0.0491` | `1.68×` | `0.00%` | `0` / `100%` |
| **`4`** | **现役桌面默认（中位最优）** | **`1434.9`** | `1347.8–4798.5` | **`122.9`** | `560.6` | **`0.0291`** | **`2.83×`** | **`-40.79%`** | `0` / `91.67%`* |
| `8` | `p_cores_only` (`hw.perflevel0`) | `3645.3` | `2116.6–6478.8` | `291.5` | `666.4` | `0.0739` | `1.11×` | **`+50.43%`（比 4T 慢 2.54×）** | `0` / `91.67%`* |
| `12` | `all_physical_cores` | `5298.2` | `5120.6–9341.2` | `487.0` | `1009.5` | `0.1074` | **`0.77×`（慢于单核）** | **`+118.64%`** | `0` / `100%` |

> `*` **文本一致性差异归因**：`T=4`/`T=8` 仅在 `RU01` 一条因并行浮点归约舍入在 ITN/标点格式上存在等价差异（`T=2`: `"Доброе утро. ... в десять часов утра."` vs `T=4`: `"Доброе утро! ... в 10 часов утра."`），**语义 WER 差异为 `0.0%`**。

### 3.3 Pack B Whisper-Small 12-Lang v3.1（自回归编码-解码器，`295 MB`，6 条中英法德西意 / `24.53s`）

| 线程数 | 角色 | 中位总耗时 (ms) | `[Min – Max]` (ms) | 单句 P50 (ms) | 单句 P95 (ms) | 中位 RTF | vs `1T` 加速 | vs `2T` 变化 | 错误 / 文本一致 |
|---:|---|---:|---|---:|---:|---:|---:|---:|---|
| `1` | `fixed_1` | `10368.4` | `7965.8–10950.5` | `1562.2` | `2110.1` | `0.4226` | `1.00×` | `+48.39%` | `0` / `100%` |
| `2` | 现役默认（全平台） | `6987.2` | `6051.2–8303.8` | `1102.4` | `1577.4` | `0.2848` | `1.48×` | `0.00%` | `0` / `100%` |
| **`4`** | **桌面最优** | **`5544.5`** | `4351.3–10606.9` | **`919.5`** | **`1569.5`** | **`0.2260`** | **`1.87×`** | **`-20.65%`** | `0` / `100%` |
| `8` | `p_cores_only` (`hw.perflevel0`) | `8021.5` | `4950.1–10621.4` | `1105.1` | `2347.4` | `0.3270` | `1.29×` | **`+14.80%`（比 4T 慢 44.7%）** | `0` / `100%` |
| `12` | `all_physical_cores` | `13899.0` | `8703.3–14465.5` | `1920.0` | `3246.5` | `0.5666` | **`0.75×`（慢于单核）** | **`+98.92%`** | `0` / `100%` |

### 3.4 瓶颈归因与工程裁定（Explain the Number）

1. **瓶颈 1（E-Core 拖尾阻塞，证实 TinyASR 诊断）**：在全部三类架构上，把线程数设为 `hw.physicalcpu = 12` 均因 4 颗 E-Core 拖慢同步屏障而彻底雪崩，反而比单线程 `1T` 慢 `23%–45%`。
2. **瓶颈 2（ORT 1.28.2 小 batch=1 intra-op 同步开销，证伪「无脑绑满全 P-Core」）**：与 TinyASR 手写 GGML + `dispatch_apply_f` 不同，现役 `SherpaOnnxC 1.13.8 + ORT 1.28.2` 在单句推理下每个小算子都要跨 intra-op 线程池同步；当线程数超过 `2`（SenseVoice CTC）或 `4`（Parakeet / Whisper 桌面）后，屏障等待与缓存行抖动吞噬全部算力收益（`8T` 全线劣于 `2T/4T`）。
3. **结构化结论**：如实记录「全 P-Core `8T` 在 ORT 下负收益」；在 `app/native/asr-routing.swift` 编码 `MTHardwareCaps.performanceCoreCount()` 与 `MTAsrRouter.recommendedOrtThreads(pack:tier:pCores:)` = `min(archCap, pCores)`（SenseVoice=`2`，移动端=`2`，桌面大包=`4`，永不触碰 `hw.physicalcpu`）。
