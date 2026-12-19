# BEL-416：契约专精小 LLM（Qwen3 0.6B / 1.7B）SFT + GRPO (RLVR) 试点与 Apple Silicon MLX 实测报告

> **Linear**：`BEL-416`（母票 `BEL-410` Wave 2）｜**日期**：`2026-12-19`｜**口径**：`self-measured`（研究 Spike，未合入出货注册表）
> **硬件与花费**：Colab Ultra `NVIDIA L4 (22.03 GB)` 双轨共实耗 **`11.81 CUs`**（停机核销 `Active assignments: 0`、`Usage rate: 0.00/hr`）｜**`$0.00` 现金 API**｜**`$0.00` 免费额度**｜本机复测：`Apple M2 Pro (16 GB)`
> **合规与诚实边界**：全链路 Apache-2.0（`Qwen3-0.6B/1.7B/8B`、`MetricX-24-Large-QE`）+ `CC-BY-4.0 / CC0-1.0` 公开语料，**零 Gemini / 闭源 API 蒸馏**，两份许可门禁清单均 PASS `check_license.py`；**`semanticHumanReview = 0`、`qualityPass = false`、`compositeScore = null`**。

---

## 0. 一句话核心结论

我们在两个**确定性可验证**的大肚猴生产契约上跑通了完整闭环（Colab L4 LoRA SFT → GRPO RLVR → 生产 JS 解析器 100% 对等核验 → Apple M2 Pro MLX 合并量化实测 → iPhone 内存共存评估）：

1. **Track A（`P_SEG_PROMPT` 实时听译流式断句+翻译，`Qwen3-0.6B`）**：
   - 冻结 `BM-Bench M2 P_SEG_PROMPT`（`N=3`, 18 次）契约通过率从零样本 **`0.0% (0/18)` → `100.0% (18/18)`**（追平 `deepseek-v4-flash` `100%`，结构契约反超 `qwen3.8-max`/`qwen3.7-plus` `72.2%`）；留出 60 条硬例 `P_SEG-Stress-60` 从 **`15.0%` → `98.33%` (59/60)**，真 JS `app/listen-core.js` 100% 对等一致，`entity-check` 失败率腰斩（`26.1% → 12.5%`）。
   - GRPO Arm B（叠挂在卡 `MetricX-24-Large-QE`）在两套评测均拿下最低翻译误差（`Stress-60 MX 2.848 → 2.639`、`M2 N=3 3.163 → 3.002`），优于纯确定性 Arm A（`M2 N=3` 漂移至 `3.358`）。
   - **诚实上限**：`0.6B` 虽吃透了流式断句与 JSON 契约，但**联合翻译质量碰到 0.6B 容量天花板**（`MX 2.64–3.00`，`joint(MX<3.55)=70%`，例如将 `Wild Card` 译作「野种卡/野猫卡」，不及云端主力 `1.8–2.1`）。
2. **Track B（`L1.2` 外语学习 AI 句子解析，`Qwen3-0.6B` & `Qwen3-1.7B`）**：
   - 用开源 Apache-2.0 `Qwen3-8B` 生成并严格过滤 `891/1080`（`82.5%`）100% 原句落地金标卡（零闭源蒸馏），SFT + GRPO 后：
     - **`Qwen3-0.6B` GRPO (BF16)**：冻结 `BM-Bench L1.2`（24 句含 6 条 Safari `lang="und"` 陷阱）从 **`50.0% (12/24)` → SFT `91.7% (22/24)` → GRPO `95.83% (23/24)`**（`100%` JSON、`100%` schema、`99.3%` 词条、`0/6` Safari `und` 错侧），**单靠 0.6B 参数全面反超 `BM-Bench L1.2` 全榜云端模型**（`qwen3.8-max` `87.5%`、`deepseek-v4-flash` `75.0%`、`qwen3.7-plus` `66.7%`、CN 默认 `qwen-plus` `45.8%`）。
     - **`Qwen3-1.7B` SFT (4-bit MLX 本机)**：在 Apple M2 Pro 上跑出 **`24/24 (100.0%)` 严格原句落地 + `100.0%` 词条命中 + `0/6` 错侧**，`E2E P50 1,360 ms`（快于全部云端模型，`4.9×` 快于 CN 默认 `qwen-plus` `6,637 ms`），`$0` 成本。
3. **本机量化实测抓出两处关键工程边界（不跑量化复测就会踩坑）**：
   - **量化塌陷边界**：`Qwen3-0.6B` 的 `L1.2` 权重做朴素 4-bit MLX PTQ（`331 MB`）会出现 JSON 闭合花括号损坏/重复循环（`jsonOk 100% → 66.7%`、`strict 95.8% → 54.2%`），必须用 **8-bit MLX（`615 MB`，`91.7%` / `873 ms`）** 或换 **`1.7B` 4-bit MLX（`934 MB`，`100.0%` / `1,360 ms`）**。
   - **语义抽检边界**：对 `1.7B` 4-bit `note-zh-*`（`explainLang=en`）抽检抓出 `3/8` 语法说明漂移成中文，且 `note-zh-01` 把「本身」误解为「被动语态」（`0.6B` 8-bit 漂移为 `0/8`）——验证「自动结构分 ≠ 语义人审」，后续迭代须在 `l12_reward.py` 增加 `explainLang` 语种一致项并过人工抽检。

---

## 1. Track A：`P_SEG_PROMPT`（Qwen3-0.6B）全阶段实测

### 1.1 数据防泄漏与双模契约
- **训练语料**：`google/fleurs` `train` (`1,415` 对) / `dev` (`145` 对，严格按句 ID 与规范化文本双排除全部 36 条 `model-mt-public-v1.json` 句对与 `FLEURS test`）+ CC0-1.0 缩写/数字/从句逗号/轻微 ASR 同音错字陷阱，覆盖 **EN + CN 两套真实生产提示词**（`app/listen-core.js:1882` & `src/app/listen-model.js:1335`）与 6 类流式边界（`multi_force_true`, `complete_plus_tail_false`, `all_incomplete_false`, `abbr_num_comma_trap`, `ctx_non_repeat`, `mild_asr_typo`）。
- **单测校验**：`eval/colab/bel416/test_rewards.py`（11/11 PASS）；全部 Colab 输出已二次喂入真实生产 `app/listen-core.js:parseSegReply` + `docs/qa/checks/entity-check.js`（`eval_production_parity.js`），与 Python 奖励器 100% 一致。

### 1.2 Colab L4（BF16）四阶段对照（vs 现网云端基线）

| 阶段 / 对照 | `M2 P_SEG` Greedy (`n=6`) | `M2 P_SEG` `N=3` (`n=18`) | `Stress-60` 契约 (真 JS) | `Stress-60` MX ↓ | `Stress-60` 联合 (`pass ∧ MX<3.55`) | `Stress-60` `entityFail` ↓ |
|---|---:|---:|---:|---:|---:|---:|
| **`Qwen3-0.6B` Zero-Shot** | `0.0%` (`0/6`) | `0.0%` (`0/18`) | `15.0%` (`18.3%`) | `5.387` | `8.3%` | `26.09%` (`6/23`) |
| **`Stage 1` LoRA SFT (`r=32`, 2ep, `751s`)** | **`100.0%`** (`MX 2.634` / 联合 `83.3%`) | **`100.0%`** (`MX 3.163`) | **`98.33%`** (`59/60`) | `2.848` | **`70.0%`** | **`12.50%`** (`7/56`) |
| **`Stage 2 Arm A` GRPO (纯确定性 RLVR, 80步)** | **`100.0%`** (`MX 2.512` / 联合 **`100%`**) | **`100.0%`** (`MX 3.358`) | `96.67%` (`58/60`) | `2.673` | `66.7%` | `12.73%` (`7/55`) |
| **`Stage 2 Arm B` GRPO (RLVR + `MetricX-24`, 80步)** | **`100.0%`** (`MX 3.201` / 联合 `66.7%`) | **`100.0%`** (**`MX 3.002`**) | **`98.33%`** (Python `96.7%`, JS `59/60`) | **`2.639`** | **`70.0%`** | **`12.50%`** (`7/56`) |
| *参考：现网云端 `deepseek-v4-flash` (`M2`)* | — | `100.0%`（含云端翻译） | — | *~2.1* | — | — |
| *参考：现网云端 `qwen3.8-max` / `qwen3.7-plus` (`M2`)* | — | `72.2%`（`force=false` 抢发） | — | *~1.8* | — | — |

- **6 类 `Stress-60` 细分（SFT / Arm B）**：`abbr_num_comma_trap` `100% / 92.9%`（`MX 1.76–1.81`）、`all_incomplete_false` **`100%`**、`complete_plus_tail_false` **`95.45%`**、`ctx_non_repeat` **`100%`**（`MX 0.82–0.96`）、`mild_asr_typo` **`100%`**（Arm B `MX 2.40`）、`multi_force_true` **`100%`**（无标点长段是 `0.6B` 翻译短板 `MX 3.82–4.24`）。
- **逐条复查**：冻结 `M2` 中最难的两条 `force=false` 未完句陷阱（`seg-en-03` 留尾 `'Today, the only insects that cannot fold'`、`seg-zh-03` 留尾 `'在某些地区，水煮一分钟就足够了，在其他地区则'`），微调后的 `0.6B` 全部逐字精准命中；但 `seg-en-01` 把 `Wild Card` 译作「野种卡/野猫卡」、`seg-zh-03` 把「天铁乐队」译作 `Sky Workshop`，印证 `0.6B` 更适合**纯断句前置器**或升级 `1.7B` 做联合断句翻译。

---

## 2. Track B：`BM-Learn L1.2` AI 句子解析（Qwen3-0.6B & 1.7B）全阶段实测

### 2.1 商用干净教师流水线与防泄漏
- **开源教师**：Apache-2.0 `Qwen/Qwen3-8B`（`enable_thinking=False`）对 `1,080` 条零泄漏 `FLEURS train` 三语（`en→zh`、`ja→zh`、`zh→en`）生成候选卡，经 `l12_reward.py` 程序强滤出 **`891` 张 100% 严格原句落地 + Schema 完整金标（收率 `82.5%`）**；冻结 `learn-public-v1.json` 全部 24 句严格排除出训练集，且模型选择只看留出 `dev90`（严禁在冻结 24 句上挑 ckpt）。

### 2.2 Colab L4（BF16）全阶段实测（经真 JS `extension/learn/notes.js` 100% 核验）

| 模型 / 阶段 | 冻结 `L1.2-24` JSON / Schema | 冻结 `L1.2-24` 严格原句卡 ↑ | 冻结 `L1.2-24` 词条命中 ↑ | Safari `und` 错侧 ↓ | 留出 `Dev90` 严格卡 ↑ |
|---|---:|---:|---:|---:|---:|
| `Qwen3-0.6B` Zero-Shot | `91.7%` / `50.0%` | `12/24` (`50.0%`) | `85.64%` | `1/6` | `43/90` (`47.78%`) |
| `Qwen3-0.6B` LoRA SFT (3ep) | `100.0%` / `100.0%` | `22/24` (`91.67%`) | `98.70%` | `0/6` | `77/90` (`85.56%`) |
| **`Qwen3-0.6B` GRPO (80步, dev选定)** | **`100.0%` / `100.0%`** | **`23/24` (`95.83%`)** | **`99.30%`** | **`0/6`** | `77/90` (`85.56%`, JSON `100%`) |
| `Qwen3-1.7B` Zero-Shot | `87.5%` / `8.3%` | `20/24` (`83.33%`) | `99.31%` | `0/6` | `76/90` (`84.44%`) |
| **`Qwen3-1.7B` LoRA SFT (3ep, dev选定)** | **`100.0%` / `100.0%`** | **`23/24` (`95.83%`)** | **`99.34%`** | **`0/6`** | **`80/90` (`88.89%`)** |
| `Qwen3-1.7B` GRPO (80步) | `100.0%` / `100.0%` | `23/24` (`95.83%`) | `99.29%` | `0/6` | `79/90` (`87.78%`) |
| *对比：云端冠军 `qwen3.8-max` (`BEL-398`)* | `100.0%` / — | `21/24` (`87.50%`) | `98.0%` | `0/6` | — |
| *对比：云端 `deepseek-v4-flash` (`BEL-398`)* | `100.0%` / — | `18/24` (`75.00%`) | — | `0/6` | `1,682 ms` / `$0.164/1k` |
| *对比：云端 `qwen3.7-plus` (`BEL-398`)* | `100.0%` / — | `16/24` (`66.67%`) | — | `0/6` | `4,280 ms` |
| *对比：CN 默认 `qwen-plus` (`BEL-398`)* | `100.0%` / — | `11/24` (`45.83%`) | — | `0/6` | `6,637 ms` |

- **仅失分 1 张卡原因**：BF16 下 `0.6B GRPO` 仅失 `note-en-06`（把句中 `stalled` 词形还原成 `stall`），`1.7B SFT` 仅失 `note-en-04`（1 条词形还原，全集 149/150 词条精确命中）。

---

## 3. Apple M2 Pro (16 GB) 本机 MLX 合并量化实测与后量化精度保持

使用 `eval/colab/bel416/merge_and_quantize_mlx.py` + `bench_mac_mlx_gguf.py`（`mlx-lm 0.32.2`，greedy `temp=0`）并全部经 `eval_production_parity.js` 二次核验：

| 模型（量化形态） | 磁盘占用 | 冷加载 | TTFT P50 | E2E P50 / P90 | 吞吐 (tok/s) | MLX 峰值 / 进程 RSS | 任务实测指标（真 JS 核验） | 相对 BF16 变化 / 结论 |
|---|---:|---:|---:|---:|---:|---:|---|---|
| `P_SEG` 零样本 `0.6B-4bit` | `330.9 MB` | `784 ms` | `81.8 ms` | `502 / — ms` | `268.6` | `710 / 777 MB` | `M2`: fmt `66.7%`, contract `50.0%` | 零样本不可用 |
| **`P_SEG` 微调 `0.6B-4bit`** | `330.9 MB` | `634–732 ms` | `81.9–91.1 ms` | **`506–530`** / `691–735 ms` | **`257–266`** | **`718–737`** / `790–866 MB` | `M2` **`100% (6/6)`** (`entity 1/6`)；`Stress-60` **`95.0% (57/60)`** | `M2 0pp` / `Stress -3.3pp` |
| **`P_SEG` 微调 `0.6B-8bit`** | `615.1 MB` | `658–721 ms` | `80.6–91.4 ms` | `693–731` / `862–1,080 ms` | `181–189` | `991–1,029` / `1,148–1,150 MB` | `M2` **`100% (6/6, 0 entity fail)`**；`Stress-60` **`96.67% (58/60)`** | `M2 0pp` / `Stress -1.7pp`（数字最稳） |
| `L1.2` 零样本 `0.6B-4bit` | `330.9 MB` | `784 ms` | `81.8 ms` | `794 ms` | `268.6` | `710 / 777 MB` | `L1.2-24`: json `79.2%`, strict `11/24 (45.8%)` | 零样本不可用 |
| `L1.2` 零样本 `1.7B-4bit` | `934.2 MB` | `560 ms` | `207.0 ms` | `1,482 ms` | `138.0` | `1,378 / 1,467 MB` | `L1.2-24`: json `95.8%`, schema `54.2%`, strict `20/24 (83.3%)` | 缺 schema 约束 |
| `L1.2` 微调 `0.6B-4bit` (**PTQ 塌陷**) | `330.9 MB` | `1,026 ms` | `85.6 ms` | `710 / 1,138 ms` | `252.5` | `729 / 868 MB` | `L1.2-24`: json **`66.7%`**, strict **`13/24 (54.2%)`** | **-41.7pp 塌陷**：`8/24` 花括号/grammar 死循环，**禁直接用 4-bit PTQ** |
| **`L1.2` 微调 `0.6B-8bit`** | `615.1 MB` | `649 ms` | `86.1 ms` | **`873`** / `1,331 ms` | `180.1` | `1,017 / 1,150 MB` | `L1.2-24`: **`100%` JSON/Schema**, **`22/24 (91.67%)`**, `und 0/6`, **`explainLang` 漂移 `0/8`** | `-4.2pp` 但仍赢全云端且 **`7.6×` 快于 CN 默认** |
| **`L1.2` 微调 `1.7B-4bit`** | `934.2 MB` | `687 ms` | `219.8 ms` | **`1,360`** / `1,622 ms` | `129.3` | `1,385 / 1,470 MB` | `L1.2-24`: **`100%` JSON/Schema**, **`24/24 (100.0%)`**, **`100%` 词条**, `und 0/6`（诚实记录 `explainLang` 漂移 `3/8`） | **+4.2pp 无损 4-bit**，Mac 端综合最强 |

- **零改客户端的自托管接线路径**：上述任意量化模型可直接通过 `mlx_lm.server --model <dir> --port 8080`（或转换 GGUF 经 `ollama` / `llama-server`）暴露标准 OpenAI `/v1/chat/completions`，由大肚猴现网 `custom_chat` 零改动直连验证（遵守 `AGENTS.md` 规则 2：本地优先、不经我方服务端）。

---

## 4. iPhone / iPad / Mac 端侧内存共存台账（对照 `v1.24.0` 现网端侧栈）

基于 `app/device-models.config.js`（`v1.24.0`）与 `BEL-400`/`BEL-412`–`BEL-415` 实测峰值 RSS：

| 现网已常驻 / 互斥端侧组件（`v1.24.0`） | 磁盘（解包/zip） | 实测运行时峰值 RSS | 备注 |
|---|---:|---:|---|
| App 壳 + WKWebView + 音频管线 | — | `~220 MB` | 含界面与音频缓冲 |
| `ECAPA-TDNN 12-Lang v3` (CoreML LID) | `40.8 MB` | `~70 MB` | 听译常驻 |
| `Silero VAD v5` + `Smart Turn BM12` | `2.2 + 9.8 MB` | `~15 + 30 MB` | 听译常驻 |
| 端侧 ASR（二选一互斥，`SYS-4`） | `239 MB` (SV v4) / `295 MB` (Whisper v1) | `~360 MB` / `~500 MB` | Apple SA 路仅 `~20 MB` |
| 端侧 TTS（二选一互斥，`SYS-4`） | `140 MB` (Kokoro) / `7.5 MB` (Paradee) | **`~490 MB`** / `<30 MB` | 听译朗读按需加载 |
| **现网实时听译总内存基线** | `~430–500 MB` | **`~725–1,325 MB`** | Apple SA+Paradee 最低；Whisper+Kokoro 最高 |

| 叠加候选端侧 LLM | 增量磁盘 | 实测 MLX 峰值 / RSS | Mac `≥16 GB` | iPhone / iPad `8 GB+`（iPhone 15 Pro / 16+ / M 系列 iPad） | iPhone `4–6 GB`（iPhone 13/14 Pro 等） |
|---|---:|---:|---|---|---|
| `Qwen3-0.6B` 4-bit（仅 `P_SEG` 可用） | `+331 MB` | `+737 / +868 MB` | **轻松共存** | **有条件可行**（须与 Kokoro+Whisper 互斥，总内存控在 `<2.0 GB`） | **NO-GO**（与听译同驻 Jetsam 高危） |
| `Qwen3-0.6B` 8-bit（`P_SEG` + `L1.2` 均可） | `+615 MB` | `+1,029 / +1,150 MB` | **轻松共存** | **仅复习态独享可行**（非听译态 `220 + 1,150 ≈ 1.37 GB`） | **NO-GO**（Jetsam 风险高） |
| `Qwen3-1.7B` 4-bit（`L1.2` 最佳） | `+934 MB` | `+1,393 / +1,470 MB` | **轻松共存**（`1.36s` E2E） | **仅复习态严格按需卸载**（`~1.7 GB`，热压/后台易被杀） | **NO-GO** |

---

## 5. 诚实缺陷、局限与后续演进建议

1. **`semanticHumanReview = 0`，`qualityPass = false`**：所有结论均基于自动确定性规则、真实 JS 解析器与 `MetricX-24-Large-QE`，尚未经过人工双语盲审。
2. **`0.6B` `P_SEG` 翻译天花板**：结构断句达 `98.3%–100%`，但联合翻译仍有专名/长段错误（`MX 2.64–3.00`）。若后续真要上端侧 `P_SEG`，建议二选一：① 测试 `Qwen3-1.7B` 联合断句翻译；② 将 `0.6B` 拆为纯断句前置器（不翻译），译文仍交云端或 `Hy-MT2`/更大模型。
3. **`L1.2` 两个立即可修项**：
   - 补强 `l12_reward.py` 增加 `explainLang` 语种一致性校验，根治 `1.7B` 在 `zh→en` 卡上的 `3/8` 语法说明中英漂移及事实性语法误解（如 `note-zh-01`）；
   - 如需 `0.6B` 压到 4-bit 跑 `L1.2`，必须上 QAT 或 AWQ 校准量化（严禁朴素 PTQ）。
4. **产品裁定（2026-12-19 用户拍板，`rejected`）**：**外语句子学习解析与翻译本身不应以静态本地模型替代**——新词、流行语与前沿术语需要持续大规模训练更新的云端模型及时跟进，而非锁死在端侧静态权重里。端侧本地化投入明确聚焦非翻译/非词义解析类的其他模型（已落地的 `Silero VAD v5`、`ECAPA 12-Lang v3`、`Smart Turn v3.2 BM12`、`SenseVoice v4` / `Whisper 8-Lang v1`、`MakHam Paradee` / `Kokoro` 等声学、信号与边界检测模型）。本报告与 `models/qwen3-contract-rlvr.md` 以 `rejected` 永久留档，不修改 `app/device-models.config.js` 或 `build/providers.config.js`。
