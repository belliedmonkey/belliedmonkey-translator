# Codex · 本机 stdio

Remote MCP is published at https://mcp.belliedmonkey.com/mcp/v1 (OAuth). Local stdio is still the daily entry point. 不要把本进程说成已上架云 MCP。

登录大肚猴账号即可使用官方托管额度与订阅。CLI / Agent / MCP 仅使用已登录大肚猴账号的官方托管额度与订阅，不读取任何第三方环境变量密钥或宿主订阅令牌。

Codex 读仓库根的 `.codex/config.toml`。那张表的 `command` 是 `node`，`args` 是 `agent/hosts/codex/stdio.js`。该文件只加载 W2 内核 `agent/mcp-stdio.js`。工具名与内核的七个动作 ID 相同，含 `ready.check`。没有第二份名字 `ready_check`。

在仓库根、需要写进本机用户配置时：

```bash
codex mcp add belliedmonkey -- node "$PWD/agent/hosts/codex/stdio.js"
```

不要加 `--url`。本包装是 stdio，不写 Remote 地址；产品的 Remote 已发布（OAuth）。也没有 Grok 或 Muse 的本地插件。

`codex mcp list` 应看到服务器 `belliedmonkey`。

`ready.check` · `open_setup` · `start_live_subtitles` · `translate_page` · `translate_video_captions` · `capture_to_study` · `explain_or_drill`
