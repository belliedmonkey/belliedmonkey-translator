# 证据指针

这些是指针。它们不是质量通过，不是场景覆盖，也不是 1.23.5 的逐格复跑。端到端仍 **待测**。语义人审完成数是 0。

## 2026-12-01 国际版 App 实时字幕

国际版 App 1.23.4（191）有一次 Live Subtitles 全链：8 对，免费额度增加 $0.001485，语义人审 0。RESULT sha256 `34b31e4fe409c00b0b505beb43e87d7a87380cb6268fe42f4491adaa7236ef05`。

这一次只映射到 `realtime-subtitles`。它不是对话听译 `realtime-listen`。Qwen 的实时音频对话助手也不是听译。

## 仍站得住的源码限制

对照 `a6e1de92ad53b90ecc46ece697ea4c35f7d218b4`：

- 文档表格：`extension/learn/doc-core.js` 仍写「双栏 / 表格不做特判」。开放的 [PR #755](https://github.com/belliedmonkey/belliedmonkey-translator/pull/755)（head `b25468ca`）未合并，不是已出货的表格网格。
- 播客叠层：`extension/content/content-main.js` 的 `isTextOnlyPodcast` 仍排除 Apple Podcasts 与小宇宙。这两处不走播客字幕叠层。
- YouTube：预制字幕仍是叠层路径；没有逐词退路。端到端未按本协议重测。开放 PR 不写成现网修复。

科学家 2026-12-01 的刷新把网页单页、文档表格、播客和 YouTube 称作既有负结果。研究树不在这台机器上，那些负结果的原始跑次没有抄进本仓库。上面三条是当前 main 上仍能指到的源码事实。

## 公开对照与真实失败

FLEURS 公开 16 句在 [`eval/baselines/asr/fleurs-public-v1.json`](../../eval/baselines/asr/fleurs-public-v1.json)，`kind` 为 `public-comparison`。音频在 gitignore 的缓存里。它不是真实用户失败集。

真实失败样本仍是 0（BEL-249 未完成）。`eval/baselines/samples.json` 的 `records` 为空。

## 未合并、不得写成已出货

- [PR #754](https://github.com/belliedmonkey/belliedmonkey-translator/pull/754) cascade 分句契约，head `485cbfc1`
- [PR #755](https://github.com/belliedmonkey/belliedmonkey-translator/pull/755) 文档表格网格，head `b25468ca`
- [PR #663](https://github.com/belliedmonkey/belliedmonkey-translator/pull/663) 已于 2026-11-19 关闭且未合并。本树的 `eval/baselines/` 是对照那个分支重放到当前 main 上的评测入口，不是合并那个 PR，也不是把它的评委复验从 FAIL 改成通过。
