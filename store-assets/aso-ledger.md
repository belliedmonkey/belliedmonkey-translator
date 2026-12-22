# ASO 台账

规矩在 `docs/growth-spec.md` §6，发版时怎么走在 `.agents/skills/store-release/SKILL.md` §6.5。

每一条 = 平台 · 语种 · 字段 · 改前 / 改后原文 · 假设 · 基线读数 · 改后读数（过审后 7 天、14 天）· 结论。
结论只有三种：**adopted**（测过、留下）· **rejected**（测过、撤回或不再往这个方向走）· **inconclusive**
（测过、说不清 —— 通常是观察窗被下一次改动盖掉了）。还没上线的条目写 **planned**。
「测过且否定」与「从没测过」是两件事，只有台账能把它们分开（形状照 `build/perf-ledger.config.js`）。

**读数口径**：结果指标是**各地区来自 App Store 搜索的曝光**（`node scripts/asc.js sources`）与**各国首次下载**
（`node scripts/asc.js installs`；即 `1F`/`1T`/`F1`，**不含更新** —— 见下方更正）；名次（`npm run aso:rank`，iTunes Search API）只是近似、只当趋势，
取多日中位数、只记跨档（200+ → 前 100 → 前 50 → 前 10）。星级按店面读 `node scripts/store-stats.js`。
快照都在主仓库的 `.local/stats/`（在 worktree 里跑也写回主树）。**一页汇总用 `npm run digest`**
（读同一批快照；加 `--live` 会先刷新 store-stats 与 sources 再出）。

---

## 基线 · 2026-09-25（改任何东西之前）

线上版本 1.16.0；关键词 / subtitle 自 09-15（`4b8471e`）起没动过。

> ⚠️ **2026-09-27 口径更正（#476）**：下面「30 天 1596 次下载」把 Apple 报表里的**更新**
> （Product Type Identifier `7*`/`F7`）也算成了下载，虚高约 3 倍。同口径的**首次下载**
> 约 550/30 天。原始 salesReports 一个字没变 —— 是 `aggregateSales()` 的汇总错了，已修。
> 名次与星级读数不受影响（另两个数据源）。

- **获客面**：30 天 **~550 次首次下载**（修复前口径记的是 1596，含更新 —— 见上）；曝光约 99%
  来自 App Store 搜索，外部引荐 0。国际版的搜索曝光里 US 占 76%。
- **星级**：11 个主要店面（us tw ca gb it au jp tr kr sa de）+ 中国区，`userRatingCount` **全部 0**。
  评分触发点的改动（#453）随 1.17.0 上线，之后每周读一次。
- **近似名次**（`.local/stats/aso-rank-2026-09-25.json`，83 个词，40 个进前 200；单日读数）：

| 平台 · 店面 | 进前 50 | 51–200 | 200 名外（节选） |
|---|---|---|---|
| iOS · us | 品牌词 #1 | bilingual translation #96、dual subtitles #147、bilingual subtitles #150 | live subtitles、live translate、interpreter、translate webpage、全部长尾候选 |
| iOS · tw | 網頁雙語 #11、同步口譯 #21、雙語對照 #36 | 即時字幕 #76、雙語字幕 #77、網頁翻譯 #113、字幕翻譯 #142 | |
| iOS · jp | 対訳 #35 | 字幕翻訳 #125、同時通訳 #158 | |
| iOS · tr / vn / de | canlı altyazı #47、altyazı çeviri #45、phụ đề song ngữ #48 | dịch trực tiếp #71、canlı çeviri #121、phiên dịch #124、live untertitel #52 | |
| iOS · cn（中国版） | 品牌词 #1、网页双语 #13、双语对照 #35 | 实时字幕 #136、同声传译 #173 | 网页翻译 |
| Mac · us | bilingual translation #10、subtitle translator #27、webpage translator #32 | translate safari #61、live subtitles #83、translator #130、screenshot translate #131、quick translate #139 | |
| Mac · cn（中国版） | 网页翻译 #37、实时字幕 #39 | 截图翻译 #136、划词翻译 #151 | |

**读法**：零评分下，US iOS 的头部词与长尾词都排不上；排得上的是 CJK 的「双语 / 对照」一类定位词和 Mac 的
组合词。这是单日读数 —— 下面的关键词假设要等多日中位数，别拿这一天的数下结论。

---

## 实验

### E1 · iOS · 全部 15 个语种 · description —— 加一节「系统翻译（iPhone）」 · planned（1.17.0）

- **改前**：iOS 与 Mac 共用 `aso.md` 的描述；1.14.0 的主角「系统翻译」在 iOS 商店文案里一次都没出现过。
- **改后**：`store-assets/aso-ios.md`（= `aso.md` + `aso-ios-section.json` 的一节，`scripts/gen-aso-platforms.js` 生成）。
- **假设**：描述**不进搜索索引**，所以这一条**不是排名实验**，名次不该因此变。它修的是正确性（商店页没写主打功能），
  预期影响的是页面浏览 → 下载的转化。
- **基线**：上面 09-25 那份；转化率在 `asc.js sources`（页面浏览）+ `asc.js installs` 里按国家读。
- **改后读数**：（1.17.0 过审后 +7 天、+14 天）
- **结论**：

### E2 · 关键词第一批假设 · planned（1.17.0 备版时再定，先攒多日读数）

候选方向，按预期收益排；**每个版本、每个语种组只动一个变量，改完锁两个版本**（growth-spec §6）：

1. **中文往「网页双语 / 双语对照」定位走**：cn #13 / #35、tw #11 / #36 已经排得上，而「网页翻译」「同声传译」
   这些头部词被大户占着（沉浸式翻译 #1）。先看 CJK subtitle 剩下的 14 个字能不能放进这类词。
2. **Mac 的组合词**：bilingual translation #10、subtitle translator #27、webpage translator #32 —— Mac 的 keywords
   是单独一份，可以围绕已经进前 50 的组合词补相邻词。
3. **US iOS 暂不动关键词**：头部词和长尾候选全在 200 名外，零评分下改词大概率测不出差别。先等评分起来，
   这一格留给 E1 与评分触发点。

动之前：`npm run aso:rank` 至少再攒几天，取中位数；定下来的那一条拆成单独的 E 编号写进来。

---

### E3 · iOS & Mac · 国际版新增 `es-MX` 槽位 + 补齐 13 语种 `marketingUrl` · planned（1.25.0，BEL-492 Wave 1）

- **改前**：国际版仅配置 15 语种（含 `es-ES`、无 `es-MX`），美区 App Store 实际索引的 10 个槽位缺 `es-MX`（空置 160 字符）；除 `en-US`/`zh-Hans` 外其余 13 语种 `marketingUrl` 为空。同步清理 `zh-Hant` / `ar-SA` 描述及中国版 `promotionalText` 残留的「免费额度」措辞（Guideline 2.3.7 排雷）。
- **改后**：新增 `国际版 · es-MX`（自然墨西哥西语 `name`/`subtitle`/`description`/`promotionalText` + 原子化 US 英文 BYOK/隐私/对比/文档 `keywords` 96/100），补齐 13 语种 `marketingUrl = https://belliedmonkey.cc`；其余 9 个美区槽位本版不动，严守单变量与锁两版纪律。
- **假设**：净增美区第 10 索引槽（+160 字符，零回归风险）将扩大 BYOK / open source / privacy / parallel / webpage / docx / ocr 长尾搜索曝光，提升 US 自然搜索曝光与首次下载。
- **基线（2026-12-22 实测回读）**：
  - 近 30 天（`11/22 → 12/21`）国际版搜索曝光 `15,344`（总曝光 `16,032`），其中 **US `12,841`（83.7%）**；国际版首次下载 `388`（**US `114`**）；US 评分 `3.00★ (2)`。
  - 14 日名次中位数（`12/09 → 12/22`）：iOS US `youtube subtitle translator #52`（最新 `#24`）、`bilingual translation #69`、`bilingual pdf translator #79`（最新 `#29`）、`dual subtitles #92`、`bilingual subtitles #94`（最新 `#61`）、`safari extension translator #128`（最新 `#80`）、`youtube dual subtitles #132.5`（最新 `#71`）。
- **改后读数**：（1.25.0 过审后 +7 天、+14 天回读 `asc:sources` + `installs` + `aso:rank`，锁两版后再启 Wave 2 调 `en-US`）
- **结论**：planned

---

## 基线 · 2026-12-22（BEL-493 亚太高 ROI 实验前）

线上版本 `1.23.6`；数据源 `asc.js sources 30`（2026-11-22 → 2026-12-21）+ `asc.js installs 30`（首次下载，已排除更新 1,179 次与重下 67 次）+ `.local/stats/aso-rank-2026-12-09..22.json`（14 天中位数）。

| 地区 | 30d 搜索曝光 | 30d 首次下载 | 曝光→下载粗比 | 实时评分 | 现状 |
|---|---:|---:|---:|---:|---|
| US（对照） | 12,841 | 114 | 0.89% | 2 (3.00★) | 曝光占国际版 83.7%，转化最低 |
| JP | 977 | 21 | 2.15%（US 的 2.4x） | 0 | `対訳` #57、`同時通訳` #85、`英語字幕` #93、`ポッドキャスト 英語` #130 |
| TW | 289 | 8 | 2.77%（US 的 3.1x） | 0 | `同步口譯` #10、`網頁雙語` #18、`youtube 雙語字幕` #27 |
| KR | 116 | 8 | 6.90%（US 的 7.7x） | 0 | 原未进词表监控，本批补入 `aso-keywords.json` |
| VN | < 42 | 12 | 极高 | 0 | `phụ đề song ngữ` #91.5；与 BEL-492 共用美区索引，先对齐 |
| TH | < 42 | 7 | 高 | 0 | 缺泰语商店页（客户端与泰语 STT 已就绪） |

### E-TH1 · iOS & Mac · 国际版 `th` · 新增泰语商店页 · planned（BEL-493）

- **改前**：`store-assets/aso.md` 无 `th` 语种；泰国用户看到英文商店页，30 天已有 7 次自然首次下载。
- **改后**：新增 `国际版 · th` 全部 5 字段（`subtitle` = `ซับสองภาษาสด ล่าม แปลเว็บ`，`keywords` 96/100 字符，覆盖 `ซับไทย / แปลซับ / ซับไตเติ้ล / youtube / พอดแคสต์ / เรียนภาษาอังกฤษ / ฝึกฟัง / ถอดเสียง / pdf / วิดีโอ / คำศัพท์ / แปลสด`），截图沿用英文线（`scripts/asc-media.js`）。
- **假设**：补齐泰语原生索引（且不与 `BEL-492` 美区 10 槽位冲突）后，泰国区 `แปล youtube`（竞品 n=42）、`ซับสองภาษา`（n=47）、`แปลเว็บ`（n=77）等低竞争蓝海词进入前 50，推动搜索曝光与首次下载翻倍。
- **基线**：2026-12-22 泰国 30d 曝光 < 42（未进前 12）、首次下载 7 次、评分数 0。
- **改后读数**：（过审后 +7 天、+14 天补填；锁定 2 个版本）
- **结论**：planned

### E-JA1 · iOS & Mac · 国际版 `ja` · `keywords` 单变量实验 · planned（BEL-493）

- **改前**（96 字）：`英語,韓国語,中国語,語学,単語帳,忘却曲線,間隔反復,多読,洋書,ニュース,論文,音読,発音,オープンソース,英語学習,精読,文字起こし,ピクチャインピクチャ,同時通訳,PDF,ポッドキャスト`
- **改后**（97 字，仅改 `keywords`，不动 `name`/`subtitle`/`description`）：`英語,韓国語,中国語,youtube,バイリンガル,二か国語,シャドーイング,リスニング,動画,英語学習,文字起こし,同時通訳,ポッドキャスト,ディクテーション,単語帳,発音,PDF,論文,語学`
- **假设**：砍掉长字符低效词（`ピクチャインピクチャ` 10 字、`オープンソース` 7 字等），注入实测低竞争学习词（`バイリンガル字幕` 全店仅 n=44、`二か国語字幕` n=47）及 YouTube/跟读词，在不伤及现有 `対訳`/`同時通訳`/`英語字幕` 的前提下，14 天内将日本搜索曝光提升 ≥ 50% 或首次下载相对 30d 基线翻倍（≥ 42/30d）。
- **基线**：2026-12-22 日本 30d 搜索曝光 977、首次下载 21 次、评分数 0；14d 中位数 `対訳` #57、`同時通訳` #85、`英語字幕` #93、`ポッドキャスト 英語` #130；`バイリンガル字幕` / `二か国語字幕` / `youtube 字幕` / `シャドーイング` 均 200 名外。
- **改后读数**：（过审后 +7 天、+14 天补填；锁定 2 个版本）
- **结论**：planned
