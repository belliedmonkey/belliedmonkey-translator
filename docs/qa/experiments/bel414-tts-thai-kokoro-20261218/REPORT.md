# BEL-414: 端侧商用干净泰语 TTS（MakHam Paradee 7.5 MB）+ Kokoro-zh-en M4 实测基线与四项生产缺陷定位

- **日期**：2026-12-18
- **Linear**：[BEL-414](https://linear.app/belliedmonkey/issue/BEL-414)
- **分支 / 工作树**：`feat/bel414-tts-thai-kokoro`（基于 `origin/main` `0786fc1d`）
- **算力与现金消耗**：Colab GPU **`0.00 CUs`** · 现金 API **`$0.00`** · 免费额度 **`$0.00`**（全量在本机 Apple Silicon 原生 `SherpaOnnxC.framework 1.13.8` + `onnxruntime.framework` 上完成编译实测与听感审计）
- **口径声明**：`qualityPass = false` · `mosHumanReview = 0`（本研究已完成本机自动 Round-Trip ASR 可懂度测试 + 关键样本直接音频听检，尚未完成双盲人工 MOS 与实体 iPhone 真机集成实测）

---

## 0. 执行摘要（为什么本次 0 CUs 即拿到超预期收益）

本次调研分 **Track A（商用干净离线泰语 TTS 替代 `CC-BY-NC` `vits-mms-tha`）** 与 **Track B（`Kokoro-zh-en` 全量 `BM-Bench M4` 基线 + 零依赖前端 TN + 中英混读诊断）** 两条线并行推进，得出两项确定性工程结论：

1. **Track A 胜出方案：`pythainlp/MakHamTTS` `Paradee` (`paradee_thai_int8.onnx`, 8.1 MB, Apache-2.0) + `awslabs/FastThaiG2P`（Apache-2.0, DP Viterbi 词切分 + 零依赖泰语数字/货币/时间/百分比正则规范化）**：
   - **压缩交付包仅 `7.50 MB`**（含 `model.int8.onnx` + 62,112 词条 `thai-lexicon.tsv` + `config.json` + `LICENSE-Apache-2.0.txt`），比旧 `CC-BY-NC` `vits-mms-tha.zip`（`100.3 MB`）缩小 **`13.4×`**。
   - **100% 商用合规**：模型权重 `Apache-2.0`，训练语料 `MakHamTTS-dataset` 为 `CC-BY-4.0`（源自 `Apache-2.0` `OmniVoice` 合成人声，零非商用约束、零真人肖像/声音权属风险），G2P 词典 `Apache-2.0`，中国合规关键词扫描 **`0` 命中**。
   - **性能与质量碾压同家族 79 MB 大模型**：Apple Silicon 单线程冷加载 `235–270 ms`，单句推理 **`50.5–154.2 ms`（`RTF = 0.028–0.035`，30–35× 实时）**，峰值内存 `< 30 MB`；12 句测试 Round-Trip `Whisper-small v1` CER **`10.99%`**（优于 `makham_female_thai_int8.onnx` 79 MB 的 `12.11%`，且小 10×、快 14×）；20 句高难数字/货币/时间/五声调最小对立词压力集 **0 OOV**、Round-Trip CER **`15.27%`**（`3,500 บาท / 7%` `4.4%`、`ชั้น 12 ห้อง 1208` `3.4%`、`25.5% / ฿1,200 / ฿894` `6.2%`）；直接音频听检为自然清晰的 24 kHz 泰语女声，五声调（`มา/ม้า/หมา`、`ใครขายไข่ไก่ใกล้ๆ`）分辨清晰。
   - **结论**：无需消耗 Colab GPU 从零训练，预训练 `Paradee` 已在体积、速度、内存、音质与许可上全面越过验收门槛。

2. **Track B 重大生产缺陷定位：`Kokoro-zh-en`（现网 140 MB `kokoro-zh-en.zip`）存在四处确定性代码/运行时缺陷，零权重改动即可将 M4 Round-Trip MER 从 `34.95%` 压至 `9.29%`（`-25.66 pp`），中英混读从 `59.72%` 压至 `12.50%`（`-47.22 pp`）**：
   - **缺陷 1（`app/native/speech-bridge.swift:2259`）**：对全部语言硬编码 `sid: 0`（在 `kokoro-v1.1-zh` 103 人音色表中，`0 = af_maple` 为美式英语女声，`3 = zf_001` 才是首个中文女声），导致现网离线中文朗读长期带有严重洋腔口音与吞字。
   - **缺陷 2（`app/native/speech-bridge.swift:2237`）**：`kokoro-zh-en.zip` 内已随包携带 `phone-zh.fst`、`date-zh.fst`、`number-zh.fst`，但 Swift 侧构造 `SherpaOnnxOfflineTtsConfig` 时传入空 `ruleFsts`，导致 `1694年` 被整段吞掉、`1915年` 乱读、`0.05%` 乱读。
   - **缺陷 3（vendored `SherpaOnnxC 1.13.8` `kokoro-multi-lang-lexicon.cc` 短块切分缺陷）**：当中英混读句以 1–3 个汉字开头后紧跟较长英文短语（如 `请把 WebSocket...`、`我们在 CoreML...`）时，`sherpa-onnx` 将开头的 2–3 个汉字拆成独立 `6–9` token 微句单独送入 Kokoro，导致声学模型塌缩为 `0.8s` 电流噪/静音，开头汉字彻底丢失。
   - **缺陷 4（`SherpaOnnxC 1.13.8` 绕过 `lexicon-us-en.txt` 走 `espeak-ng` 丢 `\U+025a` `ɚ`）**：英文配置 `kokoroLang = "en-us"` 下 `espeak-ng` 输出卷舌央元音 `ɚ`（`\U+025a`），但 `kokoro-v1.1-zh/tokens.txt` 不含该音素被静默丢弃，导致 `dollars → dolls`、`percent → cent`；而包内已有的 `lexicon-us-en.txt`（178,401 词条）全部采用合法 `ə ɹ` 音素，含 `0` 条 `\U+025a`。
   - **零权重直推验证（`M4_direct_morph`）**：直接用已链接的 `onnxruntime.framework` 加载现网同一份 `kokoro-zh-en.zip`（`model.int8.onnx` + `voices.bin` + `lexicon-us-en.txt` + `lexicon-zh.txt`），单句不拆段 + 正确 `sid`（中文/混读 `3 = zf_001`、纯英文 `0 = af_maple`）+ 零依赖前端 TN（科学计数法 `10⁻¹²`、中文年份/百分比 `百分之零点零五`、英文 `$29.99` / `33.3%`、罗马数字、缩写字母与驼峰拆分、简单英语词形变化回退）后：
     - **全部 19 条 MER**：**`34.95% → 9.29%`（`-25.66 pp`，错误率降 3.8×）**
     - **中英混读 8 条 MER**：**`59.72% → 12.50%`（`-47.22 pp`，错误率降 4.8×）**
     - **纯中文 5 条 MER**：**`21.18% → 7.06%`（`-14.12 pp`）**
     - **纯英文 6 条 MER**：**`7.34% → 6.42%`（`-0.92 pp`，其中 `$29.99/$19.99/33.3%/99.95%` 陷阱句 `20.0% → 0.0%` 全对）**
     - **数字/反幻觉陷阱 6 条 MER**：**`39.10% → 10.26%`（`-28.84 pp`）**
   - **结论**：无需消耗 Colab GPU 微调 Kokoro 82M 权重，且一套轻量原生直推 `OrtSession` 引擎可**同时服务 `Paradee` 泰语（7.5 MB）与单句修复版 `Kokoro-zh-en`（零新增下载体积）**。

---

## 1. Track A 详细实测：商用干净泰语离线 TTS

### 1.1 许可证与合规核验

| 组件 | 上游来源 | 许可证 | 商用/分发合规结论 | 中国合规关键词扫描 |
|---|---|---|---|---|
| 声学+声码器权重 | `pythainlp/MakHamTTS` (`paradee_thai_int8.onnx`, 8.1 MB) | **Apache-2.0** | 允许商用、修改与随 App 按需分发 | 0 命中 |
| 训练语料 | `pythainlp/MakHamTTS-dataset`（100h 男女声，基于 `Apache-2.0` `OmniVoice` 合成） | **CC-BY-4.0** | 允许商用（须在 NOTICE 署名）；零真人肖像/声音权属风险 | 0 命中 |
| 泰语词典与规范化规则 | `awslabs/FastThaiG2P`（62,112 词条 `dict.txt` + `ipa.json` + `normalizer.py` + `kokoro.py`） | **Apache-2.0** | 允许商用与移植至 Swift/JS，零 Python 运行时依赖 | 0 命中（不含 `README.md`） |
| 拟打包交付物 | `model.int8.onnx` + `thai-lexicon.tsv` (2.97 MB) + `config.json` + `LICENSE-Apache-2.0.txt` | **Apache-2.0 + CC-BY-4.0 (数据)** | 压缩 zip 总计 **`7,867,500 B`（`7.50 MB`）** | `thai-lexicon.tsv` / `config.json` 均 **0 命中** |

### 1.2 候选权重同集对比（12 句通用泰语，Apple Silicon 原生 `onnxruntime.framework`）

> 注：核验发现上游 HF 仓库中两个子目录的 `samples/` 音频 MD5 完全一致，因此本次完全忽略上游样例，使用本机编译的 C++17 `onnxruntime.framework` 程序直接从两份 INT8 ONNX 权重重新合成全部测试音频，并用 `BEL-413` 的本地 `Whisper-small 8-lang v1`（含 `2×` 尾部零填充修复）做同口径 Round-Trip CER 评测。

| 模型 | 权重大小 | 线程 | 冷加载 (ms) | 单句耗时 (ms) | RTF | 12 句 Round-Trip CER | 剔除 `3,500` 格式差 CER | 结论 |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| **`paradee_thai_int8.onnx`** | **8.1 MB**（包 `7.50 MB`） | 1 | **235 ms** | **71–115 ms** | **0.028**（35× 实时） | **10.99%** | **~6.7%** | **首选胜出**（小 10×、快 14×、CER 更优） |
| `makham_female_thai_int8.onnx` | 79.0 MB | 2 | 378 ms | 954–1,564 ms | 0.380 | 12.11% | — | 体积与耗时均劣于 Paradee，淘汰 |
| 旧 `vits-mms-tha`（历史对照） | 100.3 MB zip | — | — | — | — | — | — | **`CC-BY-NC 4.0` 禁商用，已摘除** |

### 1.3 20 句高难泰语压力集与 G2P 消融（数字 / 货币 / 百分比 / 时间 / 五声调最小对立词）

在 20 句覆盖千分位数字（`3,500`）、泰铢/美元货币（`฿1,200`、`฿894`、`$29.99`）、小数百分比（`7%`、`25.5%`、`12.8%`、`36.5`）、时刻（`14:30`、`09:15`）、叠词符 `ๆ` 与声调最小对立词（`มา/ม้า/หมา`、`ใกล้/ไกล`、`ใครขายไข่ไก่`）的压力集上：

| 前端配置 | 总 OOV 字符 | 单句耗时 (ms) | 平均 RTF | 20 句 Round-Trip CER | 关键句实测 |
|---|---:|---:|---:|---:|---|
| 贪心左向右最长匹配 + 无词间空格（v1 误配） | 2 (`เติบโต`) | 50.5–154.2 | 0.029 | 20.51% | `st-17 (09:15)` `47.5%`，`st-11` `48.0%` |
| **最小词数 DP Viterbi 切分 + 词间空格（v2，对齐 `kokoro.py`）** | **0 / 1,146** | **50.5–154.2** | **0.030** | **15.27%**（`-5.24 pp`） | `st-16 (ชั้น 12 ห้อง 1208)` **`3.4%`** · `st-03 (3,500 บาท / 7%)` **`4.4%`** · `st-02` **`4.7%`** · `st-14` **`5.1%`** · `st-09 (25.5% / ฿1,200 / ฿894)` **`6.2%`** · `st-19 (12.8%)` **`8.9%`** · `st-17` `47.5% → 14.8%` |

直接音频听检（`st-03.wav`、`st-07.wav`、`st-09.wav`、`st-11.wav`、`st-17.wav`）：24 kHz 泰语女声自然流畅、无机械抖动、五声调（中/低/降/高/升）与泰语数字货币时间读法均准确（部分句子的 15% Round-Trip CER 反映的是 8 语 `Whisper-small` 本身约 10–13% 的泰语底噪，人耳听检清晰无误）。

---

## 2. Track B 详细实测：`Kokoro-zh-en` `BM-Bench M4` 5 路消融

### 2.1 数据集与口径

- **语料**：冻结公开集 `eval/bench/datasets/model-tts-public-v1.json`（`BEL-394`）中 `Kokoro-zh-en` 覆盖的全部 **19 条**（`5` 纯中文 + `6` 纯英文 + `8` 中英技术混读；其余 `ja/ko/fr/de/es` 5 条不在 `kokoro-zh-en` 语种范围内）。
- **评判口径**：统一用本地 `BEL-413` `SenseVoice-Small v4`（`use_itn=1`）做跨引擎 Round-Trip 混合词/字错误率（MER：每个汉字计 1 token，每个英文单词/数字计 1 token），并辅以直接音频听检核验。

### 2.2 5 路递进消融结果（现网 `M0` → 单句直推 `M4_direct_morph`）

| 消融档位 | 改动内容 | ALL (19) | ZH (5) | EN (6) | MIXED (8) | NUM/TRAP (6) | 备注 |
|---|---|---:|---:|---:|---:|---:|---|
| **`M0_shipped_sid0`** | 现网 `speech-bridge.swift` 原貌（`sid=0 af_maple` + `ruleFsts=""`） | **34.95%** | **21.18%** | 7.34% | **59.72%** | **39.10%** | `1694年` 整段吞失、`1915年`/`10⁻¹²` 错乱、中文重洋腔、`请把/我们在` 丢失 |
| `M1_sid3_raw` | 仅修 `sid=3 (zf_001)` 用于 `zh/mixed`（`en` 仍 `sid=0`） | 19.80% (`-15.15pp`) | 12.94% | 7.34% | 31.48% (`-28.24pp`) | 20.51% | 单改一个整数参数即砍半错误率 |
| `M2_sid3_fst` | 补挂包内既有 `phone-zh.fst,date-zh.fst,number-zh.fst` | 14.95% (`-20.00pp`) | **7.06%** (`-14.12pp`) | 7.34% | 25.00% (`-34.72pp`) | 12.18% (`-26.92pp`) | 修复年份/数字/电话，但 `10⁻¹²` 仍吞失且 `0.05%` 读 `percent` |
| `M3_sid3_fst_tn` | 叠加前端正则 TN（仍经 `sherpa-onnx 1.13.8`） | 14.34% (`-20.61pp`) | 7.65% | 9.17% | 22.22% (`-37.50pp`) | 14.10% | 暴露 `sherpa-onnx` 两处 C++ 缺陷：短中文开头噪吞 + `espeak` 丢 `\U+025a` |
| `M4_direct_single` | 绕过 `sherpa-onnx` 拆句，直调 `onnxruntime` + 既有 `lexicon-us-en/zh` + TN | 10.10% (`-24.85pp`) | **7.06%** | 10.09% | **12.50%** (`-47.22pp`) | **10.26%** (`-28.84pp`) | 消除 `请把/我们在` 丢失与 `dolls/cent`，仅剩英文屈折词 OOV |
| **`M4_direct_morph`** | 补 4 行英文屈折回退（`-es/-s/-ed/-ing` + 复合词拆拼） | **9.29%** (**`-25.66pp`**) | **7.06%** (**`-14.12pp`**) | **6.42%** (**`-0.92pp`**) | **12.50%** (**`-47.22pp`**) | **10.26%** (**`-28.84pp`**) | **`tts-lp-en-01` `0.0%`、`tts-tr-num-en-01` `0.0%`、`tts-tr-chat-zh-01` `0.0%`** |

### 2.3 代表性逐条改善（`M0` 现网 → `M4_direct_morph`）

- **`tts-cs-mix-01`**（`请把 WebSocket 的 heartbeat 超时时间从 15 秒调整到 30 秒，并重新跑一次 CI 流水线。`）：MER **`74.1% → 11.1%`**（音频实听：`请把`、WebSocket、heartbeat、15 秒、30 秒、CI 流水线全部自然清晰，彻底消除开头 0.8s 电流噪）。
- **`tts-cs-mix-03`**（`如果 Safari 扩展里的 Service Worker 进入休眠...`）：MER **`88.5% → 11.5%`**（`-77.0 pp`）。
- **`tts-cs-mix-06`**（`前端通过 AbortController 设定 20 秒超时...`）：MER **`100.0% → 7.7%`**（`-92.3 pp`）。
- **`tts-tr-num-en-01`**（`$29.99 to $19.99 in 2026, saving 33.3% while keeping 99.95% uptime`）：MER **`20.0% → 0.0%`**（`dollars` 与 `percent` 彻底告别 `dolls / cent`）。
- **`tts-tr-num-zh-01`**（`1915年 ... 10⁻¹² ... 0.05%`）：MER **`69.8% → 18.6%`**（`M0` 整句只剩 12 字残片；`M4` 实听完整念出「一九一五年」「十的负十二次方」「百分之零点零五」）。
- **`tts-tr-num-mix-01`**（`Basel III ... 4.75% ... 2026 年 ... CPI-U`）：MER **`60.0% → 13.3%`**（实听完整念出「巴塞尔三」「百分之四点七五」「二零二六年」「CPIU」）。

---

## 3. 局限性与晋升治理

1. **尚未完成的验证项**：
   - `mosHumanReview = 0`：本报告未执行人工盲听 MOS，也未在实体 iPhone 上集成新引擎测峰值 RSS / TTFA / 锁屏播放。
   - `M4_direct_morph` 中英文纯词典 OOV 兜底目前仅测了形态屈折 + 复合词拆拼 + 字母拼读；上线前须保留 `espeak`（或将 `ɚ` 替换为 `ə ɹ`）作为罕见英文专名（如医学/地名生僻词）的最后兜底。
2. **推荐落地顺序（待用户审批后启动）**：
   - **立即可修（零架构改动、最小热修）**：在 `app/native/speech-bridge.swift` 中为 `kokoro-zh-en` 修复 `sid`（中文 `3` / 英文 `0`）并挂载 `phone-zh.fst,date-zh.fst,number-zh.fst` + `en` 侧传 `en-gb` 规避 `\U+025a`，立省 `-20 pp` MER。
   - **完整收官（需先审 `docs/domain-design.md`）**：在 `app/native/` 新增轻量原生直推 `OrtSession` TTS 后端，统一承载 **`Paradee` 泰语（`7.50 MB` zip，上传三源镜像与双域中继并写入 `app/device-models.config.js`）** 与 **单句无拆段 `Kokoro-zh-en`（零新增模型下载，含通用前端 TN）**，完成 Mac + 实体 iPhone `verify-app` 音画实录与双端合规门禁。

---

## 4. 生产 Swift 实装与原生复测收口（2026-12-18 用户审批后落地）

在 `docs/domain-design.md` §2.4 Rule 10 签字落地后，已完成 `app/native/ort-tts.swift` 纯 Swift 直推 `onnxruntime.framework`（零新二进制、零 C 垫片）实装、`app/native/speech-bridge.swift` 接线（坚守 `SYS-4` 单 Kokoro 驱逐不变量并同步热修 `SherpaOnnx` 回退路径）、`app/device-models.config.js` 切换商用干净 `paradee-thai-int8-bel414-v1.zip`（`7,868,020 B`），并在 Apple Silicon 本机用生产 Swift 代码直接编译推理复测：

- **生产 Swift `Paradee` 泰语实测**（Apple Silicon 单线程）：`th_tones` `88.4 ms`（`3.23 s`，`RTF = 0.027`）、`th_time` `140.6 ms`（`5.17 s`，`RTF = 0.027`）、`th_disc` `167.2 ms`（`5.90 s`，`RTF = 0.028`）；直接音频听检 `th_price.wav`（`ราคาทั้งหมด 3,500 บาท รวมภาษีมูลค่าเพิ่ม 7% แล้วครับ`）全句逐字清晰自然。
- **生产 Swift `Kokoro-zh-en` 全量 M4 19 句实测**（同一 `SenseVoice v4` 口径，优于原型 `9.29%`）：
  - **ALL (19)**：**`8.69%`**（`43/495`，较现网 `M0 34.95%` **`-26.26 pp`**）
  - **ZH (5)**：**`5.88%`**（`10/170`，较现网 `21.18%` **`-15.30 pp`**）
  - **EN (6)**：**`2.75%`**（`3/109`，较现网 `7.34%` **`-4.59 pp`**；`tts-lp-en-01` / `tts-sc-en-01` / `tts-tr-chat-en-01` / `tts-tr-num-en-01` 4/6 条 **`0.0%`**）
  - **MIXED (8)**：**`13.89%`**（`30/216`，较现网 `59.72%` **`-45.83 pp`**）
  - **NUM/TRAP (6)**：**`7.05%`**（`11/156`，较现网 `39.10%` **`-32.05 pp`**）
- **跨平台编译与分发门禁**：`swiftc -typecheck` 双端通过（`iPhoneOS27.0.sdk` / `arm64-apple-ios16.4` + `MacOSX27.0.sdk` / `arm64-apple-macos13.3`）、`verify-model-urls --range` **24/24 PASS**、单测 **344 passed, 0 failed**、`check-boundary.js` **PASS**。
