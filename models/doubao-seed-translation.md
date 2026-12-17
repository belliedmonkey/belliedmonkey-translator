# Doubao Seed Translation (`doubao-seed-translation-250915`)

**来源**：Volcengine Ark（火山方舟 `ark.cn-beijing.volces.com/api/v3/responses`）专用翻译模型 `doubao-seed-translation-250915`（2026-12-17 经 `BM-Bench v2 Wave 3 · BM-Model M5` / [BEL-395](https://linear.app/belliedmonkey/issue/BEL-395) 冻结 24 句 6 语对实测与协议探针完成评估）
**任务**：专用文本机器翻译（Dedicated Text MT；不支持系统提示词、自定义术语提示、ASR 错词纠偏或流式分句）
**许可**：**专有**（字节跳动 / 火山方舟托管 API，无开放权重，不可自托管；中国大陆直连可达）
**形态**：仅支持 Volcengine Ark `/api/v3/responses` 私有翻译方言（`input[].content[].translation_options.target_language`）；裸别名 `doubao-seed-translation` 返回 `HTTP 404`（必须写带日期 ID `doubao-seed-translation-250915`），`/api/v3/chat/completions` 返回 `HTTP 400`（`does not support this api`），且 `target_language: "zh-TW"` 返回 `HTTP 400`（仅接受 `zh-Hant`）。公开参考单价约 `$0.17 / $0.50` per 1M token（实测合 `$0.0032 / 10k chars`）
**跑在哪**：**火山方舟云端**（用户自带 Ark Key；免费路径无法依赖本机或免登录直连）
**服务的面**：网页双语翻译候选（对照现行 `deepseek-v4-flash`、中国版 `qwen-plus` 与已出货专用翻译 `qwen-mt-flash`）
**实测**：**我们已于 2026-12-17 在 `BEL-395`（`BM-Model M5a`）完成 24 句 6 语对（`en↔zh-CN`、`en→zh-TW`、`ja/ko/de/fr→zh-CN`）同输入活测对照**（`bench/results/models/model-simul-v1.json`，`docs/qa/experiments/bm-bench-m5-simul-20261217/REPORT.md`；保留 `qualityPass=false`、`semanticHumanReview=0`）：
- **综合质量与速度垫底**：双盲 LLM 评委（`unified-v1-multilang`）通过率 **`79.17%`（19/24）**、`entity-check.js` 严格通过 **`79.17%`**、`P50 / P90 = 1,105 / 1,192 ms`（比同机实测的 `qwen-mt-flash` `335 ms` 慢 **3.3×**、比 `deepseek-v4-flash` `362 ms` 慢 **3.1×**，而二者分别达到 `91.67%` 与 `95.83%`）。
- **`en→zh-TW` 繁体纯度门 0/4 全军覆没（致命缺陷）**：使用其唯一接受的繁体码 `zh-Hant` 时，**4/4 句全部在繁体句中混入大陆简体字**（共检出 14 个纯简体字：`业`、`软`、`溃`、`纤`、`络`、`输`、`迟`、`应`、`写`、`级`、`帧`、`体`、`换`、`办`，例如 `"企业软件在台北伺服器…而崩溃了"`、`"辦公室里的激光打印機"`），同时泄露大陆词汇 `操作系統`/`文件`/`打印機`，台湾惯用词命中仅 **`37.5%`（6/16）**（对照 `qwen-mt-flash`、`qwen-mt-plus`、`deepseek-v4-flash`、`qwen3.7-plus` 全部 **`4/4 = 100%`** 纯净命中）。
- **严重数值与事实错译**：`ko→zh-CN`（`m5-ko-zhcn-01`）将 `4,200억 원` 错译为 `420 亿韩元`（少一位、10× 数值错误）；`fr→zh-CN`（`m5-fr-zhcn-01`）将 `450 trajets quotidiens`（每日 450 班次）臆译为 `至今已安全运行 450 天`（双盲评委一致判错）。
**结论**：**`rejected`**（2026-12-17，基于 `BEL-395` M5a 实测）—— **不引入 `doubao-seed-translation-250915` 作为专用翻译引擎，也不为此扩展新的 `responses` 翻译请求方言**。理由四条：① 繁体输出出现 4/4 系统性简繁混杂与大陆用词泄露；② 韩/法语对出现 10× 数值丢失与语义臆造；③ 速度（`1,105 ms`）远逊已出货 `qwen-mt-flash`（`335 ms`、`4/4` 繁中纯净）与 `deepseek-v4-flash`（`362 ms`、`95.83%` 且支持全契约）；④ 强依赖私有 `/api/v3/responses` `translation_options` 形状与带日期模型名，接入成本高而收益为负。后续仅当火山方舟推出标准 `chat-compat`/`translate-compat` 兼容且通过 `model-simul-v1` 24 句与 `zh-TW` 4/4 纯净门禁的新版时再重评。
**治理**：接入 `ark-responses-translation` 方言属于 `docs/domain-design.md` §7「新增请求格式」领域设计变更（需人工评审）。本条以 `rejected` 永久留档，防止后续重复立项对接该私有翻译方言。
