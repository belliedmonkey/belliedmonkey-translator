# 模型中继选源（BEL-328，仓库目标稿）

本目录只放**公开可见的选源策略**：中继 handle、按 flavor 的默认/换边关系、响应形态。
真实上游地址与 `bt-models` / Caddy 的完整实现留在私有 `hosted` / `compliance` 仓
（`BOUNDARY.md` §2：公仓denylist 包含 `deploy/china/` 与 `supabase/functions/bt-models/`）。
因此这里**不是**一份可直接部署的生产副本，也没有复制生产文件里的上游 URL。

## 现网 2026-11-30 只读回读（事实）

- `GET/HEAD https://api.belliedmonkey.com/models/silero_vad.onnx`
  - 302；`Location` 指向国内源；**没有** `cache-control: no-store`，**没有** `via`。
  - 带 `?src=other` 仍 302 到同一个国内源 —— 现网 VAD 是固定跳转，换边不生效。
- `GET/HEAD https://api.belliedmonkey.com/models/speechbrain-ecapa-voxlingua107.zip`
  - 302；`cache-control: no-store`，`via: 1.1`。
  - 国际出口默认到国际源；`?src=other` 换到国内源。杭州/国内出口方向相反。
- 生产 Caddyfile 里，LID 是 `reverse_proxy bt-models:8000` + `header_up X-Real-IP`；
  VAD 是一条独立的固定 `redir`。生产 `functions/bt-models/models.json` 只登记了 LID，
  没有 VAD。

## 目标形态（本目录的 `sources.json` / `Caddyfile.target`）

- VAD 与 LID 同一张清单、同一条选源规则：国内默认国内源、国外默认国际源，
  `?src=other` 换到对侧。
- 两个 handle 都由 `bt-models` 按 `X-Real-IP` 选源；Caddy 只覆盖写入真实对端 IP。
- 客户端清单（`app/device-models.config.js`）两个 flavor 的 `url` / `urlAlt` 都只写
  `api.belliedmonkey.com` 中继，不写上游域名。

## 与现网分发的剩余差距（发布许可前不要写成已生效）

1. 现网 VAD 仍是固定 302 到国内源，`?src=other` 仍不会换边。
2. 生产 `bt-models/models.json` 仍没有 VAD 条目；`Caddyfile.target` 只是目标片段。
3. 国际源仓库里是否已有与锚点一致的 VAD 对象，本 PR 不宣称；上传与验收要等发布许可后的另令。
4. 本 PR 不部署、不重载 Caddy、不改生产地址表、不切流量。

发布许可到来后，顺序应是：先补齐上游对象 → 再把 VAD 登记进 hosted `models.json` →
替换现网固定 `redir` 为 `reverse_proxy` → 重载并逐条回读两个 flavor 的默认/换边与哈希。
