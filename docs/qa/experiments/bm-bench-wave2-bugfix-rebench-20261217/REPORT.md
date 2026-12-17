# BM-Bench v2 Wave 2 缺陷修复 Before vs. After 复测报告（BEL-407 / BEL-408 / BEL-409）

- **日期**：`2026-12-17`
- **关联工单**：`BEL-407`（`PROD-R2-01/02/04/05/06` + `PROD-LISTEN-02`）、`BEL-408`（`PROD-R2-03` Swift `MTUtteranceFinalizer`）、`BEL-409`（`PROD-LISTEN-01` / `BEL-366` 泰语无空格边界重叠根因）；父级：`BEL-392`（原发基线：`BEL-396`、`BEL-397`）
- **实测口径与成本**：100% 静默离线 PCM 注入 + 真实端侧 Apple `SpeechAnalyzer`（1.0× 实时 `--stream-bridge --pace-ms 100 --trail-silence-ms 500`）+ 真实未改写生产 JS `src/app/listen-model.js` + 真实 BYOK `deepseek-v4-flash` + 校准双盲 LLM 裁判（`unified-v1`）。**本次复测总开销：`$0.012497` BYOK，`$0.00` 免费额度**，`compositeScore: null`，`semanticHumanReview: 0`，`qualityPass: false`。
- **历史基线保护**：Wave 2 原始冻结基线 `bench/results/realtime-subtitles-v1.json` 与 `bench/results/realtime-listen-v1.json`（PR `#834` / `17175640`）逐字节保留不动；本目录归档修复后完整 Before vs. After 对照证明。

---

## 1. 核心战绩总表（Before `17175640` vs. After `BEL-407/408/409`）

### 1.1 `BM-Realtime R2` 实时字幕全栈（20 条 Clean / 15 dB / 8 dB + 915.88s 耐久）

| 条件 / 指标 | Before (`17175640`) | Bare SA Batch 对照 | **After (`BEL-407/408`)** | 变化（Delta） |
|---|---:|---:|---:|---:|
| **总体 E2E 双盲评委通过率（20 条）** | `10.0%` (`2/20`) | — | **`85.0%` (`17/20`)** | **`+75.0pp`** |
| **Clean (`n=10`) E2E 双盲评委通过率** | `20.0%` (`2/10`) | — | **`100.0%` (`10/10`)** | **`+80.0pp`** |
| **SNR 15 dB (`n=5`) E2E 双盲评委通过率** | `0.0%` (`0/5`) | — | **`80.0%` (`4/5`)** | **`+80.0pp`** |
| **SNR 8 dB (`n=5`) E2E 双盲评委通过率** | `0.0%` (`0/5`) | — | **`60.0%` (`3/5`)** | **`+60.0pp`** |
| **Entity-Check 零错率（Clean / 15 dB / 8 dB）** | `100% / 80% / 80%` | — | **`100% / 100% / 100%`** | 噪声档 **`+20pp`** |
| **Clean EN WER / ZH CER / JA CER** | `18.07% / 8.40% / 15.79%` | `4.82% / 3.05% / 7.02%` | **`4.82% / 3.05% / 7.02%`** | **`-13.25 / -5.35 / -8.77pp`（追平 Batch）** |
| **SNR 15 dB EN WER / ZH CER / JA CER** | `26.83% / 10.14% / 11.11%` | `7.32% / 4.35% / 11.11%` | **`7.32% / 4.35% / 11.11%`** | **`-19.51 / -5.79 / 0.00pp`（追平 Batch）** |
| **SNR 8 dB EN WER / ZH CER / JA CER** | `29.27% / 23.19% / 11.11%` | `9.76% / 17.39% / 11.11%` | **`9.76% / 18.84% / 11.11%`** | **`-19.51 / -4.35 / 0.00pp`** |
| **强制斩断比例（Clean / 15 dB / 8 dB）** | `42.86% / 100.0% / 100.0%` | `0%` | **`0.0% / 0.0% / 0.0%`** | **`-42.86 / -100 / -100pp`** |
| **字幕栏空白闪烁（20 条短测 / 15m 耐久）** | `79 / 284` | — | **`0 / 0`** | **`-100%`** |
| **乱序终稿回退（`outOfOrderRegressions`）** | `1` | — | **`0`** | **`-100%`** |
| **15 分钟耐久强制斩断（`915.88s`）** | `80` 次 | — | **`0` 次** (`hardCap=0`) | **`-100%`** |
| **15 分钟耐久 SA RTF / 峰值 RSS / 静默丢句** | `0.0259 / 60.41 MB / 0` | — | **`0.0237 / 59.56 MB / 0`** | 更低 RTF & RSS |

### 1.2 `BM-Realtime R1` 听译诊断与 JS 引擎专项（`$0.00` 离线）

| 诊断项 | 缺陷编号 | Before (`17175640`) | **After (`BEL-407/409`)** |
|---|---|---:|---:|
| `BEL-366` 泰语无空格重叠剥除（`BEL-20/350` round-4） | `PROD-LISTEN-01` (`BEL-409`) | **`0/2`**（`normDupText` 剥 `\p{M}`） | **`2/2`**（`"สามโมงนะครับ"`, `"3 โมงที่ห้องประชุม"`，`normStrippedThaiCombiningMarks: false`） |
| 英文重叠对照组（`at 5 p.m.`） | 回归对照 | `1/1` | **`1/1`**（`"with the contract."`） |
| 15 分钟耐久 `end()` 后 +4s / `leave()` 后 +1s 残留定时器 | `PROD-LISTEN-02` (`BEL-407`) | `5 / 4`（峰值 `8`） | **`0 / 0`**（峰值 **`3`**） |
| `R2 --offline` 增量译文上屏 / 被清空丢弃 | `PROD-R2-01` (`BEL-407`) | `0 / 1` | **`2 / 0`** |
| `R2 --offline` 下载提示语种（EN→ZH） | `PROD-R2-05` (`BEL-407`) | `"正在下载中文识别资产 · {pct}%"` | **`"正在下载English识别资产 · {pct}%"`** |
| `makeStreamCutter` 缩写保护（`Dr.` / `Mr.` / `p.m.`） | `PROD-R2-06` (`BEL-407`) | 误断句 | `SEG_ABBR` 保护通过 |

---

## 2. 诚实工程权衡披露（Trade-Offs & Limitations）

1. **终稿首译时间与整句完整性的自然权衡**：修复 `PROD-R2-03` 后，20 条样本不再在 5 秒处被硬刀切成 47 条碎段（`utteranceRowsEmitted: 47 → 22`，平均每条录音 1.1 句完整句），因此等待自然停顿或 `7s` 软上限子句停顿才触发终稿翻译，使 `firstTranslated` P50 从 `5,577ms` 升至 `8,181ms`（首字可见 `firstVisible` P50 保持 `1,300ms` 不变，`lat.pass` P50 反而略降至 `428ms`）。在启用增量翻译（`inc`）的真实交互路径中，已修复的 `PROD-R2-01` 保障了长句中途的增量译文不再被清空丢弃。
2. **每句修订次数分母变化**：`overallRevisionChurn` 均值从 `17.2×` 变为 `39.03×`，系因分母（句子数）减半（`47 → 22`），而总可见更新次数基本持平（`750 → 825`）且闪烁空白从 `79` 归零至 `0`。
3. **非人工语义审计**：本次 `R2` 端到端通过率由校准双盲 LLM 裁判（`unified-v1`）+ `entity-check.js` 给出，`semanticHumanReview = 0`、`qualityPass = false`。
4. **Silero VAD vs 自适应底噪兜底**：`sa-batch-mac.swift` 离线基准走的是 `MTUtteranceFinalizer` 的无 Silero 自适应底噪兜底路径；生产 App 在下载 Silero VAD 模型后进一步优先使用 `MTDeviceVad.shared.lastSileroSignal` 主判（双向覆盖已由 `scripts/test-utterance-finalizer-bel408.swift` 54/54 单测锁死）。

---

## 3. 门禁与验证汇总

- **JS TDD (`test/bel407-409-listen-subtitles-fixes.test.js`)**：修复前 `3 passed / 15 failed` → 修复后 **`18 passed / 0 failed`**
- **Swift `PIT-53` `swiftc -typecheck`**：macOS global / macOS `-D CHINA` / iOS global / iOS `-D CHINA` **4/4 PASS**
- **Swift 单测**：`scripts/test-emit-gate-bel20.swift` **`187/187 PASS`**、`scripts/test-utterance-finalizer-bel408.swift` **`54/54 PASS`**、`npm run test:lid` **`18/18 PASS`**、`test/utterance-finalizer-bel408.test.js` 锁死 `speech-bridge.swift ≡ sa-batch-mac.swift` 逐字节同步
- **真实 Chrome E2E (`npm run test:listen`)**：PASS
- **全量回归与安全门**：`CI=1 npm test`、`npm run boundary`、`npm run bench:validate`、`gitleaks` 0 leaks
