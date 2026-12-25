# BEL-550 轻量化人工偏好锚点复核表（20 条 · 约 15 分钟）

- **状态声明（诚实口径）**：**`semanticHumanReview = 0`（待创始人 15 分钟人工确认）**。本表**不包含**任何伪造或 AI 预填的人工签收结果；确认前 `eval/bench/datasets/learn-public-v1.json` 及后续 `BEL-548` 假朋友词回归集继续保持 `ai_synthetic_unreviewed` / `productionAdmissionAllowed = false`。
- **用途**：落实 `BEL-550`「人类先锁标准与真实失败样例 → AI 仅做有界扩题」规范，为 **`BEL-549`（`LearnNotes` 语块实用性与教学自然度）** 与 **`BEL-548`（跨语种假朋友词与领域多义词消歧边界）** 建立最小人工对齐锚点。
- **复核方式**：仅看原文与边界问题，填写 `PASS / FAIL / 修订意见`（`[ ]` 保持空白等待人工勾选）；完成签收后，再由 AI 在锁定边界内扩写受控变体。
- **隐私与许可**：全部样本均取自仓库内公开 `CC0-1.0` 合成语料（`eval/bench/datasets/learn-public-v1.json`）或 `BEL-548` 洁净室原创术语种子，**零真实用户原文、零私有路径、零 PII**。

---

## 第一部分：`BEL-549` `LearnNotes` 语块偏好锚点（10 条，源自 `eval/bench/datasets/learn-public-v1.json`）

> 复核问题（每条回答 1 句）：这条句子里**真正值得学习者记住的 1–2 个复用语块（`chunks.t`）**是什么？**哪些抽法算“废卡/过碎/错边”**（用于锁死 `humanLockedCriteria`）？

| # | ID | 语向 / 标签 | 原句（`text`） | 参考译文（`tr`） | 需锁定的成败边界问题 | 人工裁定（待填） | 人工锁死语块 / 拒收样例 |
|---:|---|---|---|---|---|---|---|
| 1 | `note-en-01` | `en→zh-CN` · `idiom` | After weeks of postponing the migration, the engineering team finally decided to bite the bullet and rewrite the storage layer. | 推迟迁移数周后，工程团队终于决定咬紧牙关重写存储层。 | `bite the bullet` 必填；若只抽 `engineering team` 或 `storage layer` 是否算低价值泛词？ | `[ ]` 确认 | `____` |
| 2 | `note-en-02` | `en→zh-CN` · `inversion` | Seldom have central banks tightened monetary policy so rapidly while labor markets remained historically resilient. | 各国央行很少在劳动力市场保持历史性韧性的同时如此迅速地收紧货币政策。 | 槽位句型 `Seldom have [S] [V-pp]` 是否必须保留倒装结构，还是拆出 `tightened` 即可？ | `[ ]` 确认 | `____` |
| 3 | `note-en-04` | `en→zh-CN` · `polysemous` | The witness could barely bear the strain as the prosecution moved to bear down on the inconsistencies in his ledger. | 随着检方开始紧追其账本中的矛盾之处，证人几乎承受不住压力。 | 同句双义 `bear the strain` vs `bear down on` 是否必须成对区别，混写单义 `bear = 熊/承受` 是否判 FAIL？ | `[ ]` 确认 | `____` |
| 4 | `note-en-05` | `en→zh-CN` · `safari_und_inversion` | Not only did the platinum catalyst halve the activation energy, but it also prevented unwanted side reactions at lower temperatures. | 铂催化剂不仅将活化能减半，还在较低温度下防止了不必要的副反应。 | 不连续框架 `Not only did ... but it also ...` 严格逐字校验不认省略号：你接受 `cue/frame` 字段放框架而 `t` 取连续实串，还是必须整句锚定？ | `[ ]` 确认 | `____` |
| 5 | `note-en-06` | `en→zh-CN` · `safari_und_idiom` | Even when the prototype stalled twice in field trials, the founders refused to throw in the towel before the winter deadline. | 即便原型机在实地测试中两次停摆，创始人们也拒绝在冬季截止日期前认输放弃。 | `refuse to throw in the towel` 与 `throw in the towel` 哪个更适合口语复用？Safari `und` 下若误抽译文词（如“认输放弃”）必判硬 FAIL。 | `[ ]` 确认 | `____` |
| 6 | `note-ja-01` | `ja→zh-CN` · `idiom` | 繁忙期の店舗は猫の手も借りたいほど忙しく、アルバイトのシフト調整が追いつかない。 | 旺季的门店忙得不可开交，兼职员工的排班调整根本跟不上。 | `猫の手も借りたいほど` 必填；`シフト調整が追いつかない` 算高价值搭配还是冗长整子句？ | `[ ]` 确认 | `____` |
| 7 | `note-ja-05` | `ja→zh-CN` · `safari_und_idiom` | せっかく軌道に乗った計画なのに、細部にこだわりすぎて藪蛇になってしまった。 | 计划好不容易走上正轨，却因为过度拘泥细节而弄巧成拙。 | 词形还原边界：原句是 `軌道に乗った`，`BEL-549` 模型给出原型 `軌道に乗る`（非逐字子串）。**人评裁定**：教学上该判 PASS 还是 FAIL？ | `[ ]` 确认 | `____` |
| 8 | `note-ja-06` | `ja→zh-CN` · `safari_und_grammar` | 予算が限られているとはいえ、安全基準を妥協するわけにはいかない。 | 话虽预算有限，但在安全标准上绝不能妥协。 | `～とはいえ` 与 `～わけにはいかない` 是否优于单一名词 `安全基準`？ | `[ ]` 确认 | `____` |
| 9 | `note-zh-01` | `zh-CN→en` · `idiom` | 这份方案本身已经足够简洁，再强行塞入多余的审批环节无异于画蛇添足。 | This proposal is already concise enough; forcing extra approval layers into it would only ruin it with superfluous additions. | `无异于画蛇添足` / `强行塞入`：英文学习者视角下 `g`（释义）与 `cue` 用英文还是允许双语？ | `[ ]` 确认 | `____` |
| 10 | `note-zh-05` | `zh-CN→en` · `safari_und_idiom` | 面对突如其来的供应链波动，团队临危不乱，迅速敲定了替代方案。 | Facing sudden supply-chain turbulence, the team kept calm under pressure and quickly finalized an alternative plan. | `BEL-549` 真实争论点：模型把 `迅速敲定了替代方案` 抽成省略定语 `敲定方案`（自动校验器判 `not-verbatim`）。**人评裁定**：这算可接受的概括语块还是应拒收的删改？ | `[ ]` 确认 | `____` |

---

## 第二部分：`BEL-548` 跨语种假朋友词与领域消歧种子（10 条，含 2 条日常反例 `FOR = 0%`）

> 复核问题：在 `<glossary>` 附带轻量领域消歧注释前，先由人工锁定**禁词（绝不能翻成的假朋友错词）**、**可接受译法**与**日常语境防过度纠偏边界**（禁止后续 AI 同回合自编正负样本自证）。

| # | ID | 语向 / 类型 | 洁净室原句 | 拟锁定禁词（Hard FAIL） | 预期正确表达（PASS） | 需人工锁定的模糊边界 | 人工裁定（待填） | 备注 / 修订 |
|---:|---|---|---|---|---|---|---|---|
| 11 | `ff-01` | `en→es` · IT 假朋友 | Please reboot the dedicated bare metal server after updating the kernel. | `mesero` / `camarero`（服务员） | `servidor dedicado` | 单独出现 `server` 无 `bare metal` 时是否也需领域注释？ | `[ ]` 确认 | `____` |
| 12 | `ff-02` | `en→fr` · IT 假朋友 | The cluster is hosted in a Tier III co-location facility in Frankfurt. | `colocation`（无上下文易被读作合租公寓） / `appartement partagé` | `hébergement en centre de données` / `baie en colocation (datacenter)` | 法语 IT 圈也偶借用 `colocation`，是否要求必带 `centre de données`/`hébergement` 才算不歧义？ | `[ ]` 确认 | `____` |
| 13 | `ff-03` | `es→en` · 假朋友 | El informe actual confirma que los nodos responden en menos de 50 ms. | `actual`（误译为“实际的”而漏掉时间义） | `current` / `present` | 某些句子 `current` 与 `latest` 都通顺，后者算 PASS 吗？ | `[ ]` 确认 | `____` |
| 14 | `ff-04` | `fr→en` · 假朋友 | J'ai acheté ce manuel de réseaux à la librairie près du campus. | `library`（图书馆） | `bookstore` / `bookshop` | 与下一条软件 `library` 形成对比：切勿全局硬替换词表 | `[ ]` 确认 | `____` |
| 15 | `ff-05` | `en→zh-CN` · 技术多义 | We pinned the audio library version so the offline build stays reproducible. | `图书馆` | `库` / `代码库` / `函数库` | 日常/技术切换时，无上下文短句 `Check the library.` 应如何默认？ | `[ ]` 确认 | `____` |
| 16 | `ff-06` | `de→en` · 假朋友 | Die aktuell installierte Version behebt das Speicherleck beim Export. | `actually` | `currently` | 若出现 `derzeit` 混用，是否等价 PASS？ | `[ ]` 确认 | `____` |
| 17 | `ff-07` | `en→zh-CN` · 技术多义 | Each worker runs inside an isolated container with read-only rootfs. | `集装箱` / `收纳盒` | `容器` | 码头物流新闻中出现 `shipping container` 必须保留 `集装箱` | `[ ]` 确认 | `____` |
| 18 | `ff-08` | `en→zh-CN` · 技术多义 | Do not push directly to the main branch before running the regression gate. | `树枝` / `分公司` / `支行` | `分支` | 银行语境 `local branch` 必须保留 `支行/网点` | `[ ]` 确认 | `____` |
| 19 | `ff-neg-01` | `en→zh-CN` · **日常反例 (`FOR=0%`)** | Our server forgot to bring the extra napkins to table four. | `服务器`（过度纠偏！） | `服务员` | **防过度纠偏测试**：挂载 IT `<glossary>` 时仍必须正确翻为服务员 | `[ ]` 确认 | `____` |
| 20 | `ff-neg-02` | `en→zh-CN` · **日常反例 (`FOR=0%`)** | She spent Saturday afternoon organizing her kitchen containers by size. | `Docker 容器` / `隔离容器`（过度纠偏！） | `收纳盒` / `容器`（指食品/厨房盒） | **防过度纠偏测试**：出现 `kitchen` 时禁止触发 IT 释义注释 | `[ ]` 确认 | `____` |

---

## 签收记录（人工填写前保持 `0`）

- `semanticHumanReview`: **`0` / 20**
- 签收人：`________`（待填）
- 签收日期：`____-__-__`（待填）
- 签收后动作：依据上述 20 条人工锁死口径，新建 `BEL-548` 洁净室回归集 JSON（内嵌 `authorship: "human_locked_ai_expanded"`、`humanLockedCriteria.locked: true` 与 `failureExemplars` 引用本表路径），并同步在 `authorship.manifest.json` 登记。
