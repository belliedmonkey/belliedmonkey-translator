# BEL-328 · 中继 VAD handle 间歇 TLS 断开（只读排查）

- 排查时间：2026-11-30 15:06–15:13 Asia/Shanghai
- 机器：杭州 Mac（`e223ea06-b095-46bd-82fd-4bc961a21408`）
- 动作：只读 `curl` / `openssl s_client` / DNS；**未改生产中继、未重载 Caddy、未改生产文件、未切流量**。
- 结论先说：**本轮没有定因，也没有复现。** 不能写成「国际链路坏了」，也不能写成「中继 VAD TLS 配置有错」。

## 1. 2026-11-27 的原始观察（背景，不是本轮结论）

只在**国际向出口的小样本**里看到：VAD 的 HEAD 约 2/6 次 TLS 中途断开，外加一次 GET；重试后成功。
同一时段杭州 5 次 HEAD 和一次 GET 均正常。样本小，且没有留下失败时的 `curl -v` / `openssl` 输出，
因此只能作为工程排查项，不能当根因。

## 2. 本轮实测（2026-11-30）

### 2.1 网络路径说明（影响结论边界）

本机默认路由经本地 TUN；`api.belliedmonkey.com` 实际连到生产 IP `49.233.0.7`（国内方向直连），
而不是走国际出口。对外 IP 查询显示本机普通国际流量从东京出口，但这**不等于**打 `api.` 时也走东京。
尝试显式经本地代理打 `api.` 时连接被重置（`CONNECT` / SOCKS5 均失败），本轮没有改网络配置去强行走国际出口。
所以：**本轮样本是杭州方向直连，不能替代 2026-11-27 的国际向出口样本。**

### 2.2 结果

| 请求 | 次数 | 结果 | TLS / 协议 |
|---|---:|---|---|
| VAD `HEAD /models/silero_vad.onnx` | 20 | 20× 302，0 失败 | TLS 1.3，证书校验 OK，HTTP/2 |
| VAD `GET Range: bytes=0-1023` | 10 | 10× 302，0 失败 | 同上 |
| VAD `HEAD ...?src=other` | 10 | 10× 302，0 失败；仍到国内源 | 同上 |
| LID `HEAD /models/speechbrain-ecapa-voxlingua107.zip` | 20 | 20× 302，0 失败 | TLS 1.3，证书 OK，HTTP/2 |
| LID `GET Range: bytes=0-1023` | 10 | 10× 302，0 失败 | 同上 |
| LID `HEAD ...?src=other` | 10 | 10× 302，0 失败；换到国际源 | 同上 |
| 首次握手（VAD 10 次） | 10 | 全部成功；`time_appconnect` 0.078–0.104 s | TLS 1.3 |
| 首次握手（LID 10 次） | 10 | 全部成功；`time_appconnect` 0.084–1.098 s（1 次 1.1 s 慢尾，未断） | TLS 1.3 |

`openssl s_client` 连续 5 次均 `CONNECTION ESTABLISHED`、`TLSv1.3`、`TLS_AES_128_GCM_SHA256`、`Verification: OK`。
从杭州直连方向看，VAD 与 LID 的 TLS 终止在同一主机、同一证书、同一 TLS 版本上，**没有路径相关的 TLS 差异**。

### 2.3 同一时段的响应差异（可确定的部分）

- VAD：302；`Location` 固定指向国内源；**无** `cache-control: no-store`，**无** `via`；
  `?src=other` 仍指向国内源（固定跳转，换边不生效）。
- LID：302；`cache-control: no-store`，`via: 1.1`；按对端 IP 选源，`?src=other` 换到对侧。
- 这不是 TLS 层差异，而是 Caddy 路由差异：VAD 是静态 `redir`，LID 是 `reverse_proxy bt-models`。
  现网回读与 2026-11-27 的描述一致。

## 3. 能确定与不能确定的

**能确定：**

1. 现网 VAD 与 LID 共用同一 TLS 入口（同主机、同证书、TLS 1.3），杭州方向 30 次 HEAD + 10 次 GET 无断开。
2. 两条路径的**响应产生方式**不同：VAD 固定 `redir` 到国内 CDN，LID 由 `bt-models` 按 IP 选源后 302。
3. 现网 VAD 的 `?src=other` 不换边；客户端即使带了这个参数，也不会因此改变现网第一跳。

**不能确定（缺口）：**

1. 2026-11-27 的失败发生在**第一跳 `api.` 的 TLS 握手**，还是**跟随 302 后目标 CDN 的 TLS**，
   现有记录没有区分。若是后者，根因不在 `api.` 的 TLS 终止，而在国际向访问国内 CDN 的链路上。
2. 失败是握手阶段重置、还是已建立连接后的中途 RST，没有抓包 / `curl -v` / `openssl` 逐次输出可判。
3. 没有失败客户端的出口 IP、DNS 解析、IPv4/IPv6、是否经过代理/运营商中间盒等现场信息。
4. 本轮无法从国际出口复测 `api.`（见 §2.1），因此不能证伪也不能证实「只在国际向出现」。

## 4. 下一步（另令/发布许可后才做，不在本 PR）

1. 让复现方在失败时保留 `curl -v --http2` 或 `openssl s_client -connect api.belliedmonkey.com:443 -servername api.belliedmonkey.com` 的完整输出，
   并在跟随 302 后对目标再做一次同样记录 —— 先分清第一跳还是目标 CDN。
2. 同时记录 `%{remote_ip}`、`%{time_appconnect}`、HTTP 版本、证书链、是否 IPv6；失败与成功各 6 次以上。
3. 若确认在目标 CDN，再评估国际向备用源/换边（这属于分发配置变更，需发布许可）；若确认在 `api.` 第一跳，
   再看 Caddy / 运营商 / 代理链路，仍不要在排查令里改生产配置。
4. 本轮不把「国际链路坏了」「Caddy TLS 配置坏了」写成结论；也不把 2/6 的小样本当根因。
