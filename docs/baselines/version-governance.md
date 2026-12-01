# 基线版本治理

这里只写规则和建议。它不切换任何现网基线，也不把未测数字改成通过。质量仍 **待测**。

## 版本钉在哪

| 对象 | 现在 | 变更时 |
|---|---|---|
| 源码版本 | `package.json` 的 version，清点里的 `sourceVersion` 必须相同 | 版本号变了就改 `sourceVersion`。没重测就继续写待测 |
| 清点读数 | `readOn` 2026-12-01，`comparedTo` 为当时的 `origin/main` | 再读源码就新写 `readOn` 和 `comparedTo`。不沿用旧 SHA |
| 真实失败冻结集 | `frozen-sets.json` 空，`samples-0` | 有授权记录之后才能有 `setVersion`。改条目必须新版本，旧版本文件留下 |
| 公开对照 | `fleurs-public-asr-v1`，`kind: public-comparison` | 改入选句、顺序、参考文本或校验和，新 id（例如 v2）。不就地改 v1 |
| 一次运行 | 单独目录，钉 git、版本、flavor、平台、provider、模型、提示词、路由、集版本 | 不覆盖上一次目录 |

`eval/baselines/record.js` 要求运行记录带齐这些钉。缺一项就不算一次基线运行。音频留在 gitignore 的缓存里，用校验和指认，不提交 wav。

## 建议重跑（不自动生效）

下面的变更建议重跑相关形态，并请人评审后再决定旧数字是否保留为不可比：

- 提示词钉（`P_CORRECT`、`P_SEG_PROMPT`、`P_PAGE`、`P_OCR`）变了
- 听译路由或听写臂默认变了
- 注册表里被清点钉住的默认模型字符串变了
- 形态入口变了（清点摘录对不上，`check.js` 会红）

建议交给人工裁定。本目录不自行把旧结果标成作废，也不自行启用阈值。

## 和历史水位的关系

[`docs/benchmark-waterlevel.md`](../benchmark-waterlevel.md) 保持原表。本治理不改它的数字。未按本协议重测的数字只作历史引用。

BEL-58、BEL-91、BEL-166 的协议可以当候选。在本运行器上重测之前，它们和这里的记录不可比。
