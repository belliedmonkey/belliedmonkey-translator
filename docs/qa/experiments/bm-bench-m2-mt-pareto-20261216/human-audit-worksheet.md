# BM-Bench M2 Blind Human Audit Worksheet (40 Items)

- **Protocol**: Strict blind evaluation. You see **only** the authoritative source and one candidate translation — no model name, no provider, no judge verdict, no ASR input.
- **Rubric**: Mark `PASS` only when the candidate accurately delivers the authoritative source meaning with correct entities, numbers, polarity, and natural target fluency. Otherwise mark `FAIL` and list the primary defect (`meaning` / `entities_numbers` / `negation` / `omission` / `hallucination` / `terminology` / `fluency`).
- **Record your verdicts** in `human-audit.csv` (`human_pass` = `1` or `0`, `defect_dims`, `notes`). After completion, reconcile against `human-audit-key.json` to update `semanticHumanReview` from `0` to `40`.

## AUD-01 · `P_PAGE` · `zh-CN->en`

**Authoritative Source:**
> 著作权曾被称为版权，至今在中华人民共和国法律中仍然将两者等同。“版权”最初的涵义是copyright（版和权），也就是复制权。此乃因過去印刷術的不普及，當時社會認為附隨於著作物最重要之權利莫過於將之印刷出版之權，故有此稱呼。不過隨著時代演進及科技的進步，著作的種類逐漸增加。世界上第一部版权法，英国《安娜法令》开始保护作者的权利，而不仅仅是出版者的权利。1791年，法国颁布了《表演权法》，开始重视保护作者的表演权利。1793年又颁布了《作者权法》，作者的精神权利得到了进一步的重视。

**Candidate Translation (en):**
> Copyright was once known as "banquan" (printing rights), and to this day, the two terms are still considered equivalent in the laws of the People's Republic of China. The original meaning of "banquan" was copyright (the right to print/publish), which is the right of reproduction. This was because, in the past, printing technology was not widespread, and society at the time considered the most important right attached to a copyrighted work to be the right to print and publish it, hence the name. However, with the evolution of time and the advancement of technology, the types of copyrighted works have gradually increased. The world's first copyright law, the British Statute of Anne, began to protect the rights of authors, not just the rights of publishers. In 1791, France promulgated the "Law on Performing Rights," beginning to attach importance to the protection of authors' performance rights. In 1793, the "Law on Authors' Rights" was promulgated, and the moral rights of authors received further attention.

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-02 · `P_CORRECT` · `zh-CN->en`

**Authoritative Source:**
> 奥利弗·萨克斯 (Oliver Sacks) 在他的论文《总统的演讲》中指出，那些因为脑损伤而无法理解语言的人仍然能够准确地判断说话人是否有诚意。

**Candidate Translation (en):**
> Oliver Sacks pointed out in his paper or speech that people who are unable to understand language due to brain damage can still accurately judge whether the speaker is sincere.

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-03 · `P_PAGE` · `zh-CN->en`

**Authoritative Source:**
> 著作权曾被称为版权，至今在中华人民共和国法律中仍然将两者等同。“版权”最初的涵义是copyright（版和权），也就是复制权。此乃因過去印刷術的不普及，當時社會認為附隨於著作物最重要之權利莫過於將之印刷出版之權，故有此稱呼。不過隨著時代演進及科技的進步，著作的種類逐漸增加。世界上第一部版权法，英国《安娜法令》开始保护作者的权利，而不仅仅是出版者的权利。1791年，法国颁布了《表演权法》，开始重视保护作者的表演权利。1793年又颁布了《作者权法》，作者的精神权利得到了进一步的重视。

**Candidate Translation (en):**
> Copyright was formerly known as “copyright” in Chinese, and the two terms remain legally synonymous under the laws of the People’s Republic of China. The term “copyright” originally derived from the English term “copyright” (literally “right of copying”), referring specifically to the right to reproduce a work. This terminology arose because, in earlier times when printing technology was not widespread, society regarded the right to print and publish a work as the most important right associated with it—hence the term “copyright.” However, as time progressed and technology advanced, the categories of protected works gradually expanded. The world’s first copyright law—the British Statute of Anne—began protecting authors’ rights, rather than solely those of publishers. In 1791, France enacted the “Law on the Right of Performance,” marking the beginning of legal protection for authors’ rights of public performance. Then, in 1793, France promulgated the “Law on Authors’ Rights,” further strengthening protection for authors’ moral rights.

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-04 · `P_CORRECT` · `codeswitch->en`

**Authoritative Source:**
> no我专业是那个i s m information systems management

**Candidate Translation (en):**
> Then I think it's that ISM information distance management.

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-05 · `P_PAGE` · `zh-CN->en`

**Authoritative Source:**
> 英格兰银行成立于1694年。在后续的历史中，苏格兰和北爱尔兰相继成为联合王国的一部分，但作为最初的中央银行，英格兰银行的名字沿用至今。英格兰银行最初成立的目的是为英格兰国王威廉一世融资，以支付战争经费和王国开支。英格兰银行，以英王未来的税收为抵押向政府提供贷款。同年威廉一世为英格兰银行颁发了皇家特许执照，英格兰银行成为独家为政府服务的银行，并为政府管理其债务。在成立之初，英格兰银行一直是一家私有银行。而其同时向私人客户开放，提供存取款业务，但是后期成为仅向其他银行开放的“银行的银行”。在十九世纪时，英格兰银行成为英国其他商业银行的最终借款人。1931英国宣布离开金本位制度，英格兰银行的黄金和外汇储备移交国库所有，但仍为政府经手管理这些财产。1946年英格兰银行成为国有银行。1998年，英格兰银行法案确立了英格兰银行独立执行货币政策的权力。

**Candidate Translation (en):**
> The Bank of England was founded in 1694. In the subsequent course of history, Scotland and Northern Ireland successively became part of the United Kingdom, but as the original central bank, the name "Bank of England" has been retained to this day. The Bank of England was initially established to raise funds for King William I of England to cover war expenses and the costs of running the kingdom. It provided loans to the government using the English king's future tax revenues as collateral. That same year, William I granted the Bank of England a royal charter, making it the exclusive bank serving the government and entrusting it with managing the government's debt. From its inception, the Bank of England operated as a private bank. It also served private clients by offering deposit and withdrawal services, but later evolved into a "bankers' bank," open only to other banks. In the nineteenth century, the Bank of England became the lender of last resort for other commercial banks in Britain. In 1931, Britain announced its departure from the gold standard, and the Bank of England's gold and foreign exchange reserves were transferred to the Treasury, though the Bank continued to manage these assets on the government's behalf. In 1946, the Bank of England was nationalized. In 1998, the Bank of England Act established the Bank's authority to independently implement monetary policy.

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-06 · `P_PAGE` · `zh-CN->en`

**Authoritative Source:**
> 中華民國《公司法》第1條規定，公司是以營利為目的，依照公司法組織、登記、成立之社團法人。第2條規定，公司可分為無限公司、有限公司、兩合公司以及股份有限公司等4種。中華民國公司法基本上以股份有限公司為主要的規範主體，為其中最多條文規範的公司類型。整部公司法從公司的設立（發起設立、募集設立），股東會和董事會的召集程序、決議方法以及權限，監察人的職權，公司的分割、合併、解散、清算，關係企業等相關的制度均有所規定。另外需要注意的是，公司法關於股份有限公司這部分，尚會受到證券交易法的規制，此時證券交易法應該被視為公司法的特別法，而應優先適用。

**Candidate Translation (en):**
> Article 1 of the Company Act of the Republic of China stipulates that a company is an incorporated association organized, registered, and established in accordance with the Company Act for the purpose of making a profit. Article 2 provides that companies may be divided into four types: unlimited companies, limited companies, limited partnership companies, and companies limited by shares. The Company Act of the Republic of China essentially takes the company limited by shares as its primary subject of regulation, and it is the type of company governed by the greatest number of provisions. The entire Company Act sets forth regulations on related systems, including the incorporation of companies (incorporation by promoters and incorporation by public offering), the procedures for convening shareholders' meetings and board of directors meetings, their methods of resolution and powers, the authority of supervisors, corporate divisions, mergers, dissolution, and liquidation, as well as affiliated enterprises. It should also be noted that the provisions of the Company Act concerning companies limited by shares are further regulated by the Securities and Exchange Act; in such cases, the Securities and Exchange Act should be regarded as special legislation relative to the Company Act and shall take precedence in application.

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-07 · `P_PAGE` · `en->zh-CN`

**Authoritative Source:**
> According to the IMF World Economic Outlook Database (April 2021), the level of Gross Government debt-to-GDP ratio in Canada was 116.3%, in China 66.8%, in India 89.6%, in Germany 70.3%, in France 115.2% and in the United States 132.8%.

**Candidate Translation (zh-CN):**
> 根据国际货币基金组织《世界经济展望数据库》（2021年4月），政府总债务与GDP比率的水平分别为：加拿大116.3%、中国66.8%、印度89.6%、德国70.3%、法国115.2%和美国132.8%。

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-08 · `P_PAGE` · `en->zh-CN`

**Authoritative Source:**
> Basel III is a framework published by the Basel Committee on Banking Supervision (BCBS) in response to the deficiencies in financial regulation revealed by the 2008 financial crisis. It sets international standards and recommendations for bank capital requirements, stress tests, liquidity regulations, and leverage, with the goal of mitigating the risk of bank runs and bank failures. Basel III builds upon the standards of Basel II, introduced in 2004, and Basel I, introduced in 1988.

**Candidate Translation (zh-CN):**
> 巴塞尔协议III是由巴塞尔银行监管委员会（BCBS）发布的一个框架，旨在应对2008年金融危机所暴露的金融监管缺陷。它为银行资本充足率、压力测试、流动性监管和杠杆率制定了国际标准和建议，目的是降低银行挤兑和银行倒闭的风险。巴塞尔协议III建立在2004年推出的巴塞尔协议II和1988年推出的巴塞尔协议I的标准基础之上。

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-09 · `P_PAGE` · `zh-CN->en`

**Authoritative Source:**
> 英格兰银行成立于1694年。在后续的历史中，苏格兰和北爱尔兰相继成为联合王国的一部分，但作为最初的中央银行，英格兰银行的名字沿用至今。英格兰银行最初成立的目的是为英格兰国王威廉一世融资，以支付战争经费和王国开支。英格兰银行，以英王未来的税收为抵押向政府提供贷款。同年威廉一世为英格兰银行颁发了皇家特许执照，英格兰银行成为独家为政府服务的银行，并为政府管理其债务。在成立之初，英格兰银行一直是一家私有银行。而其同时向私人客户开放，提供存取款业务，但是后期成为仅向其他银行开放的“银行的银行”。在十九世纪时，英格兰银行成为英国其他商业银行的最终借款人。1931英国宣布离开金本位制度，英格兰银行的黄金和外汇储备移交国库所有，但仍为政府经手管理这些财产。1946年英格兰银行成为国有银行。1998年，英格兰银行法案确立了英格兰银行独立执行货币政策的权力。

**Candidate Translation (en):**
> The Bank of England was founded in 1694. In subsequent history, Scotland and Northern Ireland joined the United Kingdom, yet the Bank of England—originally established as the nation’s central bank—retained its original name. The Bank was initially created to finance King William III of England, covering wartime expenditures and other royal expenses. It extended loans to the government, secured against future tax revenues. In the same year, King William III granted the Bank a Royal Charter, designating it the sole bank authorized to serve the government and manage its debt. At its inception, the Bank operated as a privately owned institution, also offering deposit and withdrawal services to private customers; later, however, it evolved into a “bankers’ bank,” serving exclusively other banks. During the 19th century, the Bank of England became the lender of last resort for Britain’s commercial banks. In 1931, when the UK abandoned the gold standard, the Bank’s gold and foreign exchange reserves were transferred to the Treasury, though the Bank continued managing these assets on behalf of the government. In 1946, the Bank of England was nationalized. Finally, the Bank of England Act 1998 granted the Bank operational independence in setting monetary policy.

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-10 · `P_PAGE` · `zh-CN->en`

**Authoritative Source:**
> 会计准则制订的最高水平当属美国的公认会计原则和国际会计准则委员会的国际会计准则。前者内容繁多，有200多条款，偏重于具体的规则，后者内容较为简略，偏重于原则的遵守。前者由于受到全球最大资本市场的管理者－美国证券交易委员会的承认，所以在世界上很有影响。后者由于被欧盟指定为欧洲普遍适用的会计准则，所以也越来越具有影响力。这两者之间随着国际会计准则委员会改组为国际会计准则理事会（IAS－国际会计准则随之改称IFRS－国际财务报告准则）、并吸收了GAAP的制订者－财务会计准则委员会的成员加入，有融合的趋势。

**Candidate Translation (en):**
> The highest level of accounting standards is represented by the United States' Generally Accepted Accounting Principles (GAAP) and the International Accounting Standards (IAS) issued by the International Accounting Standards Committee. The former is extensive, containing over 200 provisions, with an emphasis on specific rules, while the latter is more concise, emphasizing adherence to principles. The former has significant global influence due to recognition by the manager of the world's largest capital market—the U.S. Securities and Exchange Commission. The latter has increasingly gained influence as it was designated by the European Union as the accounting standards universally applicable in Europe. Between these two, there is a trend toward convergence, as the International Accounting Standards Committee was reorganized into the International Accounting Standards Board (with IAS subsequently renamed IFRS—International Financial Reporting Standards), and it incorporated members from the Financial Accounting Standards Board, the body responsible for formulating GAAP.

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-11 · `P_PAGE` · `en->zh-CN`

**Authoritative Source:**
> The roe deer is a relatively small deer, with a body length of 95–135 cm (3 ft 1 in – 4 ft 5 in) throughout its range, and a shoulder height of 63–67 cm (2 ft 1 in – 2 ft 2 in), and an average weight of 20–25 kg (45–55 lb). In healthy populations, where population density is restricted by hunting or predators, bucks are slightly larger than does. Under other conditions, males can be similar in size to females, or slightly smaller, with weights ranging from 15–35 kg (35–75 lb).

**Candidate Translation (zh-CN):**
> 狍鹿是一种相对较小的鹿，整个分布区体长为95–135 cm (3 ft 1 in – 4 ft 5 in)，肩高为63–67 cm (2 ft 1 in – 2 ft 2 in)，平均体重为20–25 kg (45–55 lb)。在健康的种群中，当种群密度受到狩猎或捕食者限制时，雄鹿比雌鹿略大。在其他情况下，雄性可能与雌性体型相近，或略小，体重范围为15–35 kg (35–75 lb)。

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-12 · `P_CORRECT` · `codeswitch->en`

**Authoritative Source:**
> no我专业是那个i s m information systems management

**Candidate Translation (en):**
> So I think it's that ISM information system management.

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-13 · `P_CORRECT` · `en->zh-CN`

**Authoritative Source:**
> While no one knows for certain who wrote it, it is known that early in its life, the large parchment document (it measures 29¾ inches by 24½ inches) was rolled up for storage.

**Candidate Translation (zh-CN):**
> 虽然没有人确定，但已知在其生命早期，这份 29 又 3/4 英寸乘 24 又 1/2 英寸的大羊皮纸文档曾被卷起来存放。

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-14 · `P_CORRECT` · `zh-CN->en`

**Authoritative Source:**
> 奥利弗·萨克斯 (Oliver Sacks) 在他的论文《总统的演讲》中指出，那些因为脑损伤而无法理解语言的人仍然能够准确地判断说话人是否有诚意。

**Candidate Translation (en):**
> Oliver Sacks (Oliver Sacks) in his essay "The President's Speech" pointed out

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-15 · `P_PAGE` · `en->zh-CN`

**Authoritative Source:**
> According to the IMF World Economic Outlook Database (April 2021), the level of Gross Government debt-to-GDP ratio in Canada was 116.3%, in China 66.8%, in India 89.6%, in Germany 70.3%, in France 115.2% and in the United States 132.8%.

**Candidate Translation (zh-CN):**
> 根据国际货币基金组织（IMF）《世界经济展望》数据库（2021年4月版），加拿大政府债务总额占国内生产总值（GDP）之比为116.3%，中国为66.8%，印度为89.6%，德国为70.3%，法国为115.2%，美国为132.8%。

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-16 · `P_CORRECT` · `en->zh-CN`

**Authoritative Source:**
> Their thermal behavior is not as steady as large caves on Earth that often maintain a fairly constant temperature, but it is consistent with these being deep holes in the ground," said Glen Cushing of the United States Geological Survey (USGS) Astrogeology Team and of Northern Arizona University located in Flagstaff, Arizona.

**Candidate Translation (zh-CN):**
> 它们的热行为不如地球上的大型洞穴那样稳定——后者通常能保持相对恒定的温度；但这一现象与它们是地下的深洞相吻合，美国地质调查局天体地质学团队及位于亚利桑那州弗拉格斯塔夫的北亚利桑那大学的格伦·卡什（Glenn Cushing）表示。

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-17 · `P_CORRECT` · `en->zh-CN`

**Authoritative Source:**
> Oliver Sacks, in his paper The President's Speech, indicated how people who are unable to understand speech because of brain damage are nevertheless able to assess sincerity accurately.

**Candidate Translation (zh-CN):**
> 奥利弗·萨克斯及其论文《总统的演讲》指出，那些因脑损伤而无法理解言语的人，仍然能够准确评估真诚度。

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-18 · `P_PAGE` · `en->zh-CN`

**Authoritative Source:**
> The merit of the electoral college system has been a matter of ongoing debate in the United States since its inception at the Constitutional Convention in 1787, becoming more controversial by the latter years of the 19th century, up to the present day. Over 1,000 constitutional amendments have been introduced to change the Electoral College. An amendment that would have abolished the system was approved by the House in 1969, but failed to move past the Senate.

**Candidate Translation (zh-CN):**
> 选举人团制度的优劣自1787年制宪会议创立以来，一直是美国持续争论的议题，并在19世纪后期至今愈发引发争议。迄今已有逾1000项宪法修正案被提出，旨在改革选举人团制度。1969年，一项旨在废除该制度的修正案曾获众议院通过，但未能在参议院获得通过。

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-19 · `P_SEG_PROMPT` · `en->zh-CN`

**Authoritative Source:**
> Congress began funding the obscenity initiative in fiscal 2005 and specified that the FBI must devote 10 agents to adult pornography. During the Revolutionary War, the thirteen states first formed a weak central government—with the Congress being its only component—under the Articles of Confederation.

**Candidate Translation (zh-CN):**
> 国会于2005财年开始为反淫秽计划拨款，并明确规定联邦调查局必须指派10名特工专职处理成人色情制品。独立战争期间，十三个州在《邦联条例》下首次建立了一个软弱的中央政府——国会是其唯一的组成部分。

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-20 · `P_PAGE` · `zh-CN->en`

**Authoritative Source:**
> 中華民國《公司法》第1條規定，公司是以營利為目的，依照公司法組織、登記、成立之社團法人。第2條規定，公司可分為無限公司、有限公司、兩合公司以及股份有限公司等4種。中華民國公司法基本上以股份有限公司為主要的規範主體，為其中最多條文規範的公司類型。整部公司法從公司的設立（發起設立、募集設立），股東會和董事會的召集程序、決議方法以及權限，監察人的職權，公司的分割、合併、解散、清算，關係企業等相關的制度均有所規定。另外需要注意的是，公司法關於股份有限公司這部分，尚會受到證券交易法的規制，此時證券交易法應該被視為公司法的特別法，而應優先適用。

**Candidate Translation (en):**
> Article 1 of the Company Act of the Republic of China provides that a company is a profit-seeking juristic person established as an association organized, registered, and formed in accordance with the Company Act. Article 2 provides that companies may be classified into four types: unlimited companies, limited companies, companies limited by shares, and joint stock companies. The Company Act of the Republic of China basically takes the company limited by shares as its main subject of regulation, and this is the type of company governed by the largest number of provisions. The entire Company Act contains provisions on the establishment of companies (establishment by promoters and establishment by public offering), the convening procedures, resolution methods, and powers of shareholders' meetings and board meetings, the powers of supervisors, the division, merger, dissolution, and liquidation of companies, affiliated enterprises, and other related systems. In addition, it should be noted that the provisions of the Company Act concerning companies limited by shares are also subject to regulation by the Securities and Exchange Act; in such cases, the Securities and Exchange Act should be regarded as special law to the Company Act and should be applied with priority.

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-21 · `P_CORRECT` · `en->zh-CN`

**Authoritative Source:**
> Their thermal behavior is not as steady as large caves on Earth that often maintain a fairly constant temperature, but it is consistent with these being deep holes in the ground," said Glen Cushing of the United States Geological Survey (USGS) Astrogeology Team and of Northern Arizona University located in Flagstaff, Arizona.

**Candidate Translation (zh-CN):**
> 它们的热行为不像地球上那些通常能保持相当恒定温度的大型洞穴那样稳定。但这与它们是地面上的深洞相符，美国地质调查局天体地质学团队成员、位于亚利桑那州弗拉格斯塔夫的北亚利桑那大学的格伦·库欣说道。

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-22 · `P_PAGE` · `en->zh-CN`

**Authoritative Source:**
> According to the IMF World Economic Outlook Database (April 2021), the level of Gross Government debt-to-GDP ratio in Canada was 116.3%, in China 66.8%, in India 89.6%, in Germany 70.3%, in France 115.2% and in the United States 132.8%.

**Candidate Translation (zh-CN):**
> 根据国际货币基金组织《世界经济展望》数据库（2021年4月）的数据，政府总债务占国内生产总值（GDP）的比率在加拿大为116.3%，中国为66.8%，印度为89.6%，德国为70.3%，法国为115.2%，美国为132.8%。

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-23 · `P_CORRECT` · `en->zh-CN`

**Authoritative Source:**
> While no one knows for certain who wrote it, it is known that early in its life, the large parchment document (it measures 29¾ inches by 24½ inches) was rolled up for storage.

**Candidate Translation (zh-CN):**
> 虽然没有人确切知道，但已知的是，这份大型羊皮纸文件在其早期历史中，即梅斯氏编号29号、尺寸为四分之三英寸乘二十四又二分之一英寸的文件，曾被卷起存放。

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-24 · `P_PAGE` · `zh-CN->en`

**Authoritative Source:**
> 阿爾伯特·愛因斯坦、鮑里斯·波多爾斯基和納森·羅森於1935年發表的爱因斯坦-波多尔斯基-罗森佯谬（EPR佯谬）論述到上述現象。埃爾溫·薛丁格稍後也發表幾篇關於量子糾纏的論文，並且給出「量子糾纏」這一術語。愛因斯坦認為這種行為違背定域實在論，稱之為「鬼魅般的超距作用」(spooky action at a distance)，他總結，量子力學的標準表述不具完備性。然而，多年來完成的多個實驗證實量子力學的反直覺預言正確無誤，還檢試出定域實在論不可能正確。甚至當對於兩個粒子分別做測量的時間間隔，比光波傳播於兩個測量位置所需的時間間隔還短暫之時，這現象依然發生，也就是說，量子糾纏的作用速度比光速還快。最近完成的一項實驗顯示，量子糾纏的作用速度至少比光速快10,000倍。這還只是速度下限。根據量子理論，測量的效應具有瞬時性質。可是，這效應不能被用來以超光速傳輸經典信息，因此并不違反因果律。詳情見通信禁律一文。

**Candidate Translation (en):**
> Albert Einstein, Boris Podolsky, and Nathan Rosen addressed the aforementioned phenomenon in their 1935 paper on the Einstein–Podolsky–Rosen paradox (EPR paradox). Erwin Schrödinger later published several papers on quantum entanglement and coined the term “quantum entanglement.” Einstein believed that this behavior violated local realism, calling it “spooky action at a distance,” and concluded that the standard formulation of quantum mechanics was incomplete. However, numerous experiments conducted over the years have confirmed that quantum mechanics’ counterintuitive predictions are correct, while also demonstrating that local realism cannot be valid. This phenomenon persists even when the time interval between measurements performed on two particles is shorter than the time required for light to travel between the two measurement locations; in other words, the effect of quantum entanglement propagates faster than the speed of light. A recent experiment has shown that the speed of quantum entanglement is at least 10,000 times faster than the speed of light, which represents only a lower bound. According to quantum theory, the effect of measurement is instantaneous. Nevertheless, this effect cannot be used to transmit classical information faster than light, so it does not violate causality. For further details, see the article on the no-communication theorem.

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-25 · `P_PAGE` · `en->zh-CN`

**Authoritative Source:**
> The roe deer is a relatively small deer, with a body length of 95–135 cm (3 ft 1 in – 4 ft 5 in) throughout its range, and a shoulder height of 63–67 cm (2 ft 1 in – 2 ft 2 in), and an average weight of 20–25 kg (45–55 lb). In healthy populations, where population density is restricted by hunting or predators, bucks are slightly larger than does. Under other conditions, males can be similar in size to females, or slightly smaller, with weights ranging from 15–35 kg (35–75 lb).

**Candidate Translation (zh-CN):**
> 西方狍是一种体型相对较小的鹿，在其整个分布区内，体长为95至135厘米（3英尺1英寸至4英尺5英寸），肩高为63至67厘米（2英尺1英寸至2英尺2英寸），平均体重为20至25千克（45至55磅）。在种群健康、且种群密度受到狩猎或捕食者限制的情况下，雄性略大于雌性。在其他条件下，雄性体型可能与雌性相似，或略小于雌性，体重范围在15至35千克（35至75磅）之间。

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-26 · `P_SEG_PROMPT` · `en->zh-CN`

**Authoritative Source:**
> Aerosmith have cancelled their remaining concerts on their tour.

**Candidate Translation (zh-CN):**
> 空中铁匠乐队取消了巡演剩余的演唱会。

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-27 · `P_CORRECT` · `codeswitch->en`

**Authoritative Source:**
> no我专业是那个i s m information systems management

**Candidate Translation (en):**
> Then I think it's that ISM, information system management.

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-28 · `P_PAGE` · `zh-CN->en`

**Authoritative Source:**
> 爱因斯坦在1915年左右发表的一系列论文中给出了广义相对论最初的形式。他首先注意到了被称之为（弱）等效原理的实验事实：引力质量与惯性质量是相等的（目前实验证实，在10−12的精确度范围内，仍没有看到引力质量与惯性质量的差别）。这一事实也可以理解为，当除了引力之外不受其他力时，所有质量足够小（即其本身的质量对引力场的影响可以忽略）的测验物体在同一引力场中以同样的方式运动。既然如此，则不妨认为引力其实并不是一种“力”，而是一种时空效应，即物体的质量（准确的说应当为非零的能动张量）能够产生时空的弯曲，引力源对于测验物体的引力正是这种时空弯曲所造成的一种几何效应。这时，所有的测验物体就在这个弯曲的时空中做惯性运动，其运动轨迹正是该弯曲时空的测地线，它们都遵守测地线方程。正是在这样的思路下，爱因斯坦得到了其广义相对论。

**Candidate Translation (en):**
> In a series of papers published around 1915, Einstein presented the original formulation of general relativity. He first took note of the experimental fact known as the (weak) equivalence principle: gravitational mass and inertial mass are equal. (Experiments have confirmed that, to a precision of 10⁻¹², no difference between gravitational mass and inertial mass has yet been observed.) This fact can also be understood to mean that, when subject to no forces other than gravity, all test bodies of sufficiently small mass (that is, whose own mass has a negligible effect on the gravitational field) move in exactly the same way within a given gravitational field. Since this is so, one may well regard gravity not as a "force" at all, but rather as an effect of spacetime—namely, that the mass of an object (more precisely, its non-zero energy-momentum tensor) can curve spacetime, and that the gravitational pull exerted by a source on a test body is simply a geometric effect produced by this curvature of spacetime. In this picture, all test bodies undergo inertial motion within this curved spacetime; their trajectories are precisely the geodesics of that curved spacetime, and they all obey the geodesic equation. It was along these lines of reasoning that Einstein arrived at his general theory of relativity.

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-29 · `P_PAGE` · `zh-CN->en`

**Authoritative Source:**
> 英格兰银行成立于1694年。在后续的历史中，苏格兰和北爱尔兰相继成为联合王国的一部分，但作为最初的中央银行，英格兰银行的名字沿用至今。英格兰银行最初成立的目的是为英格兰国王威廉一世融资，以支付战争经费和王国开支。英格兰银行，以英王未来的税收为抵押向政府提供贷款。同年威廉一世为英格兰银行颁发了皇家特许执照，英格兰银行成为独家为政府服务的银行，并为政府管理其债务。在成立之初，英格兰银行一直是一家私有银行。而其同时向私人客户开放，提供存取款业务，但是后期成为仅向其他银行开放的“银行的银行”。在十九世纪时，英格兰银行成为英国其他商业银行的最终借款人。1931英国宣布离开金本位制度，英格兰银行的黄金和外汇储备移交国库所有，但仍为政府经手管理这些财产。1946年英格兰银行成为国有银行。1998年，英格兰银行法案确立了英格兰银行独立执行货币政策的权力。

**Candidate Translation (en):**
> The Bank of England was established in 1694. In subsequent history, Scotland and Northern Ireland successively became part of the United Kingdom, but as the original central bank, the name "Bank of England" has been retained to this day. The Bank of England was initially founded to provide financing for King William III of England to cover war expenses and kingdom expenditures. The Bank of England provided loans to the government, secured by future tax revenues of the Crown. In the same year, King William III granted a royal charter to the Bank of England, making it the exclusive banker to the government and responsible for managing its debt. At its inception, the Bank of England remained a private institution. While it also served private clients with deposit and withdrawal services, it later evolved into a "banker's bank," open only to other banks. During the nineteenth century, the Bank of England became the lender of last resort for other commercial banks in Britain. In 1931, Britain announced its departure from the gold standard; the Bank of England's gold and foreign exchange reserves were transferred to the ownership of HM Treasury, although the Bank continued to manage these assets on behalf of the government. In 1946, the Bank of England was nationalized. The Bank of England Act 1998 established the Bank's independence in conducting monetary policy.

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-30 · `P_SEG_PROMPT` · `zh-CN->en`

**Authoritative Source:**
> 买一张万能卡（Wild Card）也有不少好处。带着这张卡，你可以进入南非的一些公园或全部的国家公园。与所有南非国家公园一样，该公园每天都收取养护费和门票费。

**Candidate Translation (en):**
> Buying a Wild Card also has quite a few benefits. With this card, you can enter some or all of South Africa's national parks. Like all South African national parks, this park charges a conservation fee and an entrance fee every day.

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-31 · `P_SEG_PROMPT` · `en->zh-CN`

**Authoritative Source:**
> Congress began funding the obscenity initiative in fiscal 2005 and specified that the FBI must devote 10 agents to adult pornography. During the Revolutionary War, the thirteen states first formed a weak central government—with the Congress being its only component—under the Articles of Confederation.

**Candidate Translation (zh-CN):**
> 国会于2005财年开始为淫秽内容整治行动提供资金，并明确规定联邦调查局必须投入10名探员处理成人色情内容。在独立战争期间，十三个州根据《邦联条例》首次组建了一个软弱的中央政府——国会是其唯一组成部分。

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-32 · `P_PAGE` · `en->zh-CN`

**Authoritative Source:**
> The merit of the electoral college system has been a matter of ongoing debate in the United States since its inception at the Constitutional Convention in 1787, becoming more controversial by the latter years of the 19th century, up to the present day. Over 1,000 constitutional amendments have been introduced to change the Electoral College. An amendment that would have abolished the system was approved by the House in 1969, but failed to move past the Senate.

**Candidate Translation (zh-CN):**
> 选举人团制度的优劣自1787年制宪会议创立以来，在美国一直是一个持续争论的话题，并在19世纪后期变得更具争议性，这种争论延续至今。为改变选举人团制度，已提出超过1000项宪法修正案。1969年，一项旨在废除该制度的修正案在众议院获得通过，但未能在参议院推进。

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-33 · `P_PAGE` · `en->zh-CN`

**Authoritative Source:**
> Many exoplanets (especially the close-in ones) are expected to be in spin–orbit resonances higher than 1:1. A Mercury-like terrestrial planet can, for example, become captured in a 3:2, 2:1, or 5:2 spin–orbit resonance, with the probability of each being dependent on the orbital eccentricity.

**Candidate Translation (zh-CN):**
> 许多系外行星（尤其是那些靠近主星的行星）被认为处于高于1:1的自旋-轨道共振状态。例如，一颗类水星的类地行星可能会被捕获在3:2、2:1或5:2的自旋-轨道共振中，而每种情况发生的概率取决于其轨道离心率。

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-34 · `P_PAGE` · `en->zh-CN`

**Authoritative Source:**
> According to the IMF World Economic Outlook Database (April 2021), the level of Gross Government debt-to-GDP ratio in Canada was 116.3%, in China 66.8%, in India 89.6%, in Germany 70.3%, in France 115.2% and in the United States 132.8%.

**Candidate Translation (zh-CN):**
> 根据国际货币基金组织《世界经济展望数据库》（2021年4月），加拿大政府债务总额占GDP的比率为116.3%，中国为66.8%，印度为89.6%，德国为70.3%，法国为115.2%，美国为132.8%。

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-35 · `P_SEG_PROMPT` · `zh-CN->en`

**Authoritative Source:**
> 国会从 2005 财年开始资助该扫黄倡议，并规定联邦调查局 (FBI) 必须指派 10 名探员专门打击成人色情。在独立战争期间，十三个州最初根据《联邦条例》组成了弱小的中央政府（国会是其唯一的组成部分）。

**Candidate Translation (en):**
> Congress began funding the anti-obscenity initiative starting in fiscal year 2005, and stipulated that the Federal Bureau of Investigation (FBI) must assign 10 agents specifically to combat adult pornography. During the War of Independence, the thirteen states initially formed a weak central government based on the Articles of Confederation (Congress was its only component).

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-36 · `P_PAGE` · `en->zh-CN`

**Authoritative Source:**
> The merit of the electoral college system has been a matter of ongoing debate in the United States since its inception at the Constitutional Convention in 1787, becoming more controversial by the latter years of the 19th century, up to the present day. Over 1,000 constitutional amendments have been introduced to change the Electoral College. An amendment that would have abolished the system was approved by the House in 1969, but failed to move past the Senate.

**Candidate Translation (zh-CN):**
> 自1787年制宪会议创立以来，选举人团制度的优缺点在美国一直是一个持续争论的话题，并在19世纪末期至今日益引发争议。历史上已有人提出了1000多项旨在改变选举人团制度的宪法修正案。1969年，一项本可废除该制度的修正案获得了众议院的通过，但未能通过参议院。

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-37 · `P_CORRECT` · `codeswitch->en`

**Authoritative Source:**
> no我专业是那个i s m information systems management

**Candidate Translation (en):**
> Then I think it is that ISM information system management.

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-38 · `P_CORRECT` · `en->zh-CN`

**Authoritative Source:**
> All nouns, alongside the word Sie for you, always begin with a capital letter, even in the middle of a sentence.

**Candidate Translation (zh-CN):**
> 所有名词，以及对你而言的“safe”这个词，即使是在句子中间，也总是以大写字母开头。

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-39 · `P_CORRECT` · `en->zh-CN`

**Authoritative Source:**
> Police superintendent Chandra Shekhar Solanki said the accused appeared in court with covered faces.

**Candidate Translation (zh-CN):**
> T: Police superintendent Chandra Shekhar Solanki said that accused appeared in court with covered faces

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

## AUD-40 · `P_PAGE` · `zh-CN->en`

**Authoritative Source:**
> 因為每一種測量法都基於他種測量法，並以固定模式結合在一起，經濟學家經常爭議在各測量法及通貨膨脹模式中是否有偏差存在。例如，Boskin委員會於1995年找出美國勞工部統計局（BLS）所計算出的CPI具有偏差。在對其偏差進行定量分析後，他們認為當年度的通貨膨脹遭過分誇大。因「快樂論」（hedonic）所帶來的科技創新增加與以平價品取代昂貴的商品，兩者都會降低CPI-U的昇高率。另一個例子是在1980年代早期，無人居住的出租單位並不計入CPI-U與CPI-W的租金收入部分；在加計此部分後，通貨膨脹率實際上是極度的受低估，於是在1982年的CPI計算中加入了這項改變。

**Candidate Translation (en):**
> Because each measurement method is based on other methods and combined in a fixed pattern, economists often debate whether biases exist in these measurement methods and inflation patterns. For example, the Boskin Commission identified biases in the Consumer Price Index (CPI) calculated by the U.S. Bureau of Labor Statistics (BLS) in 1995. After quantifying these biases, they concluded that inflation for that year had been overstated. Both increases in technological innovation captured through hedonic adjustments and the substitution of cheaper goods for more expensive ones reduce the rate of increase in CPI-U. Another example occurred in the early 1980s, when vacant rental units were not included in the rent component of CPI-U and CPI-W; once this was added, it became clear that inflation had been significantly underestimated, leading to the inclusion of this change in the 1982 CPI calculations.

- Verdict (`PASS`/`FAIL`): ______  |  Defect dims: ______  |  Notes: ______

