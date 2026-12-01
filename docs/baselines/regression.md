# 回归

冻结集不因为分数不好看而改写。改集必须新 `setVersion`。检查函数在 `eval/baselines/record.js` 的 `setVersionMustChange`：条目的规范 JSON 变了而版本号没变，记录不合格。质量仍 **待测**。

## 什么能比

两次运行可以比较，当且仅当这些钉相同：

- 冻结集版本
- 路由（`conv-model-seg`、`conv-legacy-pass`、`subtitle-pass`、`page-translate`、`caption-translate`、`doc-text`、`doc-ocr` 之一）
- 提示词钉
- 听写臂（`sa` 或 `e1_b1`，以及当时的回退）
- flavor 与平台

钉变了，旧数字标成不可比，不覆盖，也不叫回归。

## 三个轴分开记

质量（通过/失败和失败方式）、延迟（分布）、成本（请求、用量或写明公式的估算）各是各的对象。`eval/baselines/record.js` 拒绝 `compositeScore`、`score`、`blendedScore`、`overall`。

建议阈值若要写，每一条必须 `suggestion: true` 且 `gate: false`，并写明样本量。没有测量时 `thresholds` 保持空数组。建议不是闸门。

## 现在的集

真实失败样本目录 `eval/baselines/samples.json` 仍是 `samples-0`，记录数 0。`eval/baselines/frozen-sets.json` 只有 `bel251-set-20261201-s0`，真实用户失败样本数是 0。它不是官方跑次，也不是质量通过。公开对照 `eval/baselines/asr/fleurs-public-v1.json` 的 `kind` 是 `public-comparison`，`notAUserFailureSet` 为 true。它不进入真实失败目录。BEL-249 未完成，这个 0 是残余，不是「已经没有失败」。

公开对照和真实失败集不共用一个版本号。
