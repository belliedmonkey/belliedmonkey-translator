# BEL-550 轻量化人工偏好锚点复核表（20 条 · 已签收）

- **状态声明（诚实口径）**：**`20 / 20` 已签收（`draft-derived-human-approved`，创始人于 `2026-12-25` 审阅全部 20 条边界草案后批复通过）**。说明：本表用于锁定未来评测与扩题的成败边界（`humanLockedCriteria`），**不等同于**对历史 `learn-public-v1.json` 模型输出的语义人审（`learn-public-v1.json` 在 `authorship.manifest.json` 中继续诚实保持 `ai_synthetic_unreviewed` / `productionAdmissionAllowed = false`，直至其模型输出完成独立抽检）；新建 `BEL-548` 假朋友词回归集可直接引用本表作为 `human_locked_ai_expanded` 的人工锁定标准。
- **用途**：落实 `BEL-550`「人类先锁标准与真实失败样例 → AI 仅做有界扩题」规范，为 **`BEL-549`（`LearnNotes` 语块实用性与教学自然度）** 与 **`BEL-548`（跨语种假朋友词与领域多义词消歧边界）** 建立最小人工对齐锚点。
- **隐私与许可**：全部样本均取自仓库内公开 `CC0-1.0` 合成语料（`eval/bench/datasets/learn-public-v1.json`）或 `BEL-548` 洁净室原创术语种子，**零真实用户原文、零私有路径、零 PII**。

---

## 第一部分：`BEL-549` `LearnNotes` 语块偏好锚点（10 条，源自 `eval/bench/datasets/learn-public-v1.json`）

> 已锁定口径：高价值复用语块优先（习语/固定搭配/倒装句型/多义区分）；Safari `und` 下绝不允许抽取译文侧词条；允许在 `frame` 放不连续槽位而在 `t` 保留原句连续实串；词形原型（如日语动词原形）教学可接受，但**删改原句中心定语拼凑伪子串（如 `敲定方案`）判定为需警示/不达严格逐字标准**。

| # | ID | 语向 / 标签 | 原句（`text`） | 参考译文（`tr`） | 需锁定的成败边界问题 | 人工裁定 | 人工锁定标准 / 拒收样例 |
|---:|---|---|---|---|---|---|---|
| 1 | `note-en-01` | `en→zh-CN` · `idiom` | After weeks of postponing the migration, the engineering team finally decided to bite the bullet and rewrite the storage layer. | 推迟迁移数周后，工程团队终于决定咬紧牙关重写存储层。 | `bite the bullet` 必填；若只抽 `engineering team` 或 `storage layer` 是否算低价值泛词？ | `[x]` 确认通过 | 必含 `bite the bullet`；仅抽泛名词 `engineering team` / `storage layer` 判低价值 FAIL |
| 2 | `note-en-02` | `en→zh-CN` · `inversion` | Seldom have central banks tightened monetary policy so rapidly while labor markets remained historically resilient. | 各国央行很少在劳动力市场保持历史性韧性的同时如此迅速地收紧货币政策。 | 槽位句型 `Seldom have [S] [V-pp]` 是否必须保留倒装结构，还是拆出 `tightened` 即可？ | `[x]` 确认通过 | 必保留否定倒装框架 `Seldom have [S] [V-pp]`（`t` 取连续实串、`frame` 标倒装槽位）；仅拆孤立 `tightened` 判 FAIL |
| 3 | `note-en-04` | `en→zh-CN` · `polysemous` | The witness could barely bear the strain as the prosecution moved to bear down on the inconsistencies in his ledger. | 随着检方开始紧追其账本中的矛盾之处，证人几乎承受不住压力。 | 同句双义 `bear the strain` vs `bear down on` 是否必须成对区别，混写单义 `bear = 熊/承受` 是否判 FAIL？ | `[x]` 确认通过 | 须明确区分 `bear the strain` 与 `bear down on` 双义；仅泛释单个 `bear` 或混淆语义判 FAIL |
| 4 | `note-en-05` | `en→zh-CN` · `safari_und_inversion` | Not only did the platinum catalyst halve the activation energy, but it also prevented unwanted side reactions at lower temperatures. | 铂催化剂不仅将活化能减半，还在较低温度下防止了不必要的副反应。 | 不连续框架 `Not only did ... but it also ...` 严格逐字校验不认省略号：你接受 `cue/frame` 字段放框架而 `t` 取连续实串，还是必须整句锚定？ | `[x]` 确认通过 | 接受 `frame` 放不连续槽位 `Not only did [S] [V], but [S] also ...`，且 `t` 保持原句连续子串；`und` 错抽中文判硬 FAIL |
| 5 | `note-en-06` | `en→zh-CN` · `safari_und_idiom` | Even when the prototype stalled twice in field trials, the founders refused to throw in the towel before the winter deadline. | 即便原型机在实地测试中两次停摆，创始人们也拒绝在冬季截止日期前认输放弃。 | `refuse to throw in the towel` 与 `throw in the towel` 哪个更适合口语复用？Safari `und` 下若误抽译文词（如“认输放弃”）必判硬 FAIL。 | `[x]` 确认通过 | `throw in the towel` 与 `refused to throw in the towel` 均 PASS（优先完整习语）；`und` 抽译文“认输放弃”必判硬 FAIL |
| 6 | `note-ja-01` | `ja→zh-CN` · `idiom` | 繁忙期の店舗は猫の手も借りたいほど忙しく、アルバイトのシフト調整が追いつかない。 | 旺季的门店忙得不可开交，兼职员工的排班调整根本跟不上。 | `猫の手も借りたいほど` 必填；`シフト調整が追いつかない` 算高价值搭配还是冗长整子句？ | `[x]` 确认通过 | 必含 `猫の手も借りたいほど`；`～が追いつかない` 作搭配/框架 PASS，整句硬贴过长子句降级 |
| 7 | `note-ja-05` | `ja→zh-CN` · `safari_und_idiom` | せっかく軌道に乗った計画なのに、細部にこだわりすぎて藪蛇になってしまった。 | 计划好不容易走上正轨，却因为过度拘泥细节而弄巧成拙。 | 词形还原边界：原句是 `軌道に乗った`，`BEL-549` 模型给出原型 `軌道に乗る`（非逐字子串）。**人评裁定**：教学上该判 PASS 还是 FAIL？ | `[x]` 确认通过 | 教学可用（`t` 推荐保原句实串 `軌道に乗った`，原型 `軌道に乗る` 置 `frame`/搭配说明，不判幻觉）；`藪蛇になる` 同理 |
| 8 | `note-ja-06` | `ja→zh-CN` · `safari_und_grammar` | 予算が限られているとはいえ、安全基準を妥協するわけにはいかない。 | 话虽预算有限，但在安全标准上绝不能妥协。 | `～とはいえ` 与 `～わけにはいかない` 是否优于单一名词 `安全基準`？ | `[x]` 确认通过 | 优先抽取语法/表达语块 `～とはいえ` 与 `～わけにはいかない`，优于孤立名词 `安全基準` |
| 9 | `note-zh-01` | `zh-CN→en` · `idiom` | 这份方案本身已经足够简洁，再强行塞入多余的审批环节无异于画蛇添足。 | This proposal is already concise enough; forcing extra approval layers into it would only ruin it with superfluous additions. | `无异于画蛇添足` / `强行塞入`：英文学习者视角下 `g`（释义）与 `cue` 用英文还是允许双语？ | `[x]` 确认通过 | `g` 与 `cue` 须严格遵守 `explainLang`（此处全英文），`t` 严格保留中文原句实串（`无异于画蛇添足` / `强行塞入`） |
| 10 | `note-zh-05` | `zh-CN→en` · `safari_und_idiom` | 面对突如其来的供应链波动，团队临危不乱，迅速敲定了替代方案。 | Facing sudden supply-chain turbulence, the team kept calm under pressure and quickly finalized an alternative plan. | `BEL-549` 真实争论点：模型把 `迅速敲定了替代方案` 抽成省略定语 `敲定方案`（自动校验器判 `not-verbatim`）。**人评裁定**：这算可接受的概括语块还是应拒收的删改？ | `[x]` 确认通过 | 强制 `t` 忠于原句实串（如 `临危不乱` / `敲定了替代方案`），概括槽位 `敲定[方案]` 放 `frame` 而不篡改 `t` |

---

## 第二部分：`BEL-548` 跨语种假朋友词与领域消歧种子（10 条，含 2 条日常反例 `FOR = 0%`）

> 已锁定口径：技术/商务语境硬禁假朋友直译词，日常反例（`#19`/`#20`）硬性要求 `FOR = 0%`（严禁全局硬替换导致把餐馆服务员译成服务器或把厨房收纳盒译成 Docker 容器）。

| # | ID | 语向 / 类型 | 洁净室原句 | 锁定禁词（Hard FAIL） | 预期正确表达（PASS） | 已锁定模糊边界 | 人工裁定 | 备注 |
|---:|---|---|---|---|---|---|---|---|
| 11 | `ff-01` | `en→es` · IT 假朋友 | Please reboot the dedicated bare metal server after updating the kernel. | `mesero` / `camarero`（服务员） | `servidor dedicado` | 仅当命中 IT 领域词表/上下文时附消歧注释，不全局强替 | `[x]` 确认通过 | 锁定为 `BEL-548` 种子 |
| 12 | `ff-02` | `en→fr` · IT 假朋友 | The cluster is hosted in a Tier III co-location facility in Frankfurt. | `appartement partagé` / 裸 `colocation`（无 datacenter 限定） | `hébergement en centre de données` / `baie en colocation (datacenter)` | 法语若保留 `colocation` 须带 `centre de données` 或 `hébergement` 消除合租歧义 | `[x]` 确认通过 | 锁定为 `BEL-548` 种子 |
| 13 | `ff-03` | `es→en` · 假朋友 | El informe actual confirma que los nodos responden en menos de 50 ms. | `actual`（误译为“实际的”而漏掉时间义） | `current` / `present` / `latest` | `current`、`present`、`latest` 均表达时间义 PASS；`actual` 判 Hard FAIL | `[x]` 确认通过 | 锁定为 `BEL-548` 种子 |
| 14 | `ff-04` | `fr→en` · 假朋友 | J'ai acheté ce manuel de réseaux à la librairie près du campus. | `library`（图书馆） | `bookstore` / `bookshop` | 与 `#15` 软件 `library` 反向对照，禁止跨语向全局硬替换 | `[x]` 确认通过 | 锁定为 `BEL-548` 种子 |
| 15 | `ff-05` | `en→zh-CN` · 技术多义 | We pinned the audio library version so the offline build stays reproducible. | `图书馆` | `库` / `代码库` / `函数库` | 有技术上下文（`version`/`build`）必翻“库”；无上下文短句依用户领域词表决定 | `[x]` 确认通过 | 锁定为 `BEL-548` 种子 |
| 16 | `ff-06` | `de→en` · 假朋友 | Die aktuell installierte Version behebt das Speicherleck beim Export. | `actually` | `currently` | `currently` / `presently` 均 PASS；`actually` 判 Hard FAIL | `[x]` 确认通过 | 锁定为 `BEL-548` 种子 |
| 17 | `ff-07` | `en→zh-CN` · 技术多义 | Each worker runs inside an isolated container with read-only rootfs. | `集装箱` / `收纳盒` | `容器` | 码头物流 `shipping container` 必须保留 `集装箱`，由上下文区分 | `[x]` 确认通过 | 锁定为 `BEL-548` 种子 |
| 18 | `ff-08` | `en→zh-CN` · 技术多义 | Do not push directly to the main branch before running the regression gate. | `树枝` / `分公司` / `支行` | `分支` | 银行语境 `local branch` 必须保留 `支行/网点` | `[x]` 确认通过 | 锁定为 `BEL-548` 种子 |
| 19 | `ff-neg-01` | `en→zh-CN` · **日常反例 (`FOR=0%`)** | Our server forgot to bring the extra napkins to table four. | `服务器`（过度纠偏！） | `服务员` | **防过度纠偏硬闸**：即使挂载 IT `<glossary>`，仍必须正确翻为“服务员” | `[x]` 确认通过 | `FOR = 0%` 反例锚点 |
| 20 | `ff-neg-02` | `en→zh-CN` · **日常反例 (`FOR=0%`)** | She spent Saturday afternoon organizing her kitchen containers by size. | `Docker 容器` / `隔离容器`（过度纠偏！） | `收纳盒` / `容器`（指食品/厨房盒） | **防过度纠偏硬闸**：出现 `kitchen` 禁止触发 IT 释义注释 | `[x]` 确认通过 | `FOR = 0%` 反例锚点 |

---

## 签收记录

- `anchorHumanReview`: **`20` / 20**（`draft-derived-human-approved`）
- 签收人：`owner`
- 签收日期：`2026-12-25`
- 签收后动作：后续推进 `BEL-548` 洁净室回归集 JSON 时，直接引用本表为 `humanLockedCriteria.criteriaRef` 与 `failureExemplars.refs`，将新集标为 `human_locked_ai_expanded` 并在 `eval/bench/datasets/authorship.manifest.json` 登记；历史 `learn-public-v1.json` 输出级人审仍保持 `semanticHumanReview = 0`（不混用口径）。
