---
name: store-release
description: 把一个版本发到现行商店面（Apple iOS/macOS × 国际版/中国版、Chrome Web Store、官网；Firefox AMO 已于 2026-12-24 永久退役，Mac Direct DMG 已于 2026-12-24 暂停）。出包 → 上传 → 挂 build → 真机验证 → 素材 → 发布说明 → 提审，每一步都有可跑的命令和可读回的判据。任何一次发版都跑它；跳过任何一步的代价在下面「陷阱索引」里逐条写了。
---

# store-release —— 发布的每一步都要能读回来

## 什么时候跑

要把某个版本送到用户手上时。六个面，**依赖顺序如下**（后面的依赖前面的）：

| # | 面 | 工具 | 凭证槽位 | 分档 |
|---|---|---|---|---|
| 1 | Apple iOS · 国际版 | `build-safari.sh` + `xcodebuild` + `scripts/asc*.js` | `ascIssuerId` `ascKeyId` `ascKeyPath` | `asc-media`/`asc-submit` 默认 dry-run |
| 2 | Apple macOS · 国际版 | 同上 | 同上 | 同上 |
| 3 | Apple iOS · 中国版 | 同上（`--flavor china`） | 同上 | 同上 |
| 4 | Apple macOS · 中国版 | 同上 | 同上 | 同上 |
| 5 | Chrome Web Store | `scripts/cws-publish.js` | `cws_client_id` `cws_client_secret` `cws_refresh_token` `cws_item_id` | `--check` / `--upload` / `--publish` |
| 6 | Firefox AMO *(⛔ 已退役 2026-12-24，BEL-526)* | `scripts/amo-publish.js`（仅留档） | — | 永久退役（低流量/ROI，扩展仅发 CWS + Safari） |
| 7 | Mac DMG · 国际版直装 *(⏸️ 已暂停 2026-12-24，BEL-526)* | `scripts/build-mac-dmg.js` + `scripts/gh-release.js --dmg`（暂停待命） | Developer ID Application + ASC notarytool API Key | 已暂停（收拢至 MAS + TestFlight 公开预览；仅当独立 Web 计费成立时重启） |
| 8 | GitHub Release（ZIP + Mac DMG）+ 官网 | `scripts/gh-release.js` + `belliedmonkey.cc` | GitHub 登录态 | 默认 dry-run / 禁止 push |

凭证唯一入口是 `.local/keys.md`（gitignored）。**一个都不要回显、不要提交、不要写进
任何日志。**

`docs/release-checklist.md` 是另一半：门禁清单、设备矩阵、隐私文案同版、Gate B 的
历史论证。那些不重复在这里；这里只放**能直接敲的东西**。

## 阶段闸门：提审 / 推送 / 传扩展 / 发 Release 默认禁止（2026-10-12 用户规定）

**默认只做到「出包 + 上传 TestFlight」为止。** 下面四类动作**默认禁止**，只有用户**当次明确
授权**才能做 —— 一次授权只覆盖这一次、这个面，不继承、不推定：

- **提审**（App Store 的建提交 / 提审 / 撤审重提，§8、§9）
- **推送**（两个站点仓库的 push / 自动部署，§11；也见 `docs/release-checklist.md` §2）
- **传浏览器扩展**（两个浏览器商店的上传 / 提审，§10）
- **发 GitHub Release**（§11）

**只上传 TestFlight 不在禁止之列**，但「已在 TestFlight」这句话**只以 ASC 读回该 build 为
`VALID` 为准** —— 上传工具（名称略）返回 0、上传日志说成功、界面上看见了，都不算（判据见 §4；
当前基线 `docs/release-baseline-1.19.3.md`）。

每一步的命令与判据都保留在本技能里作为知识；**执行前先确认这一步被本次授权覆盖**，没覆盖就
到此为止、报告做了什么、等指令。

**主干先行（BEL-125）：** 已上架（含曾 `READY_FOR_SALE`）的 IA / 用户可见改动必须先合 **main**，再从 main 落条打版。打版前跑 `bash scripts/tip-user-visible-diff.sh <上一上架 tip> <本 tip>`。硬规则、checklist 与缺证即 BLOCKED 见 `docs/release-checklist.md`「主干先行」和 `docs/tip-user-visible-diff.md`。

## 一条铁律：只信回读，不信「没报错」

这一整条流程里，**每一个「成功」都可能是假的**。四个实例，都是 2026-08-22 当天撞到的：

| 表面上 | 实际上 | 怎么才知道 |
|---|---|---|
| `asc.js versions` 显示 build「未挂」 | 已上架的版本也显示未挂 —— `include=build` **不返回关系数据**，不报错 | 逐个问 `/appStoreVersions/{id}/build` |
| 资产上传返回 200 | 漏了 md5 就永远停在 `UPLOAD_COMPLETE`，商店页看不到图 | 回读 `assetDeliveryState.state === 'COMPLETE'` |
| `PATCH` 成功 | ASC 的 PATCH 返回 204 无正文，「没报错」不等于「改对了」 | 改完再 `GET` 一次 |
| `build-safari.sh` 退出码非 0 | 一切都成功了也非 0（`set -e` + 末尾交互 `read` 遇 EOF） | 看 Step 3 的输出与产物，不看退出码 |

所以下面每一步都带一条**回读判据**。判据没过，这一步就是没做完。

## 步骤

### 0. 先看有没有别人在等回话

```bash
npm run issues        # 别人提的 issue / PR，我们回过没有；有没回的就 exit 1
```

发布是这个仓库最可靠的一个「一定会被走到」的路口，所以这一步放在最前面。
2026-09-09 发 1.9.0 时才偶然发现 #149 躺了 22 天没人回，而提问的人读过 `AGENTS.md`、
按规约先开了 docs-only 的领域设计 PR（#150）等评审。**发版说明里若要写「社区反馈」，
先把欠的回话还上。**

### 0.1 先问商店，不要信仓库

build 号只有 App Store Connect 知道。仓库里没有任何地方记着「上次发到几了」。

```bash
node scripts/asc.js builds      # 各线最近的 build 与处理状态
node scripts/asc.js versions    # 各线的版本记录、状态、挂了哪个 build
```

⚠️ **iOS 与 macOS 的 build 号各自独立自增**，而 ASC 把两个平台放在同一个 app 下。
查询不带 `filter[preReleaseVersion.platform]` 的话，号大的平台会把另一个整个挤出
列表 —— 看上去就像「macOS 那个包没传上去」。`asc.js` 已经按平台分开问了。

新 build 号 = 该平台当前最大值 + 1。**别用「取最新那条」**，见第 4 步。

### 1. 素材过时审计

→ **`assets.md`**。不要跳过：2026-08-22 那次，国际版商店图正在展示一个已修的 bug，
另外两张印着作者的真实邮箱。

### 2. 出包

```bash
# 改版本号：**两处都要改** —— package.json 与 extension/manifest.json。
# build.js 有 version drift 门禁同时校验两者，只改一处会直接红。
node build.js                      # → dist/            + belliedmonkeytranslator.zip
node build.js --flavor china       # → dist-china/      + belliedmonkeytranslator-china.zip
node build.js firefox              # → dist-firefox/    + belliedmonkeytranslator-firefox.xpi

# Safari 工程（每个 flavor 一棵双平台树）
env -u NODE_OPTIONS bash build-safari.sh global   # 或 china
npm run app:sync                                  # ⚠️ 必须在归档前
```

四件容易翻车的事：

- **`build-safari.sh` 成功也会非 0 退出**（见上）。判据是 `safari-project*/` 下
  `*.xcodeproj` 存在**且** pbxproj 里 `path = ../../../dist*/` 指向对的 flavor。
- **`app:sync` 必须在 `xcodebuild archive` 之前**。它灌宿主 App 资源并打六个补丁；
  漏了它，出的是转换器 979 字节的模板页（macOS 1.4.1 就这么上架过三个版本）。
- **`BUILD_NUMBER=<n>` 是全局替换**，两个平台的 target 会写成同一个号。归档另一个
  平台时在 `xcodebuild` 上加 `CURRENT_PROJECT_VERSION=<n>` 覆盖。
- **本机的 `NODE_OPTIONS` 会让任何 node 先崩**（指向一个不存在的 cmux preload）。
  所有 node / 含 node 的脚本都要 `env -u NODE_OPTIONS`。
- **不要在 xcodebuild 上覆盖营销版本**，环境里也不要留同名变量。营销号只由
  `build-safari.sh` 从 `package.json` 写入 global 与 china 两棵工程。build 号覆盖仍用
  `CURRENT_PROJECT_VERSION`。

归档前先跑。非 0 就停，不要上传：

```bash
node scripts/verify-version-consistency.js
```

归档：

```bash
env -u NODE_OPTIONS -u MARKETING_VERSION xcodebuild -project "safari-project/BelliedMonkey Translator/BelliedMonkey Translator.xcodeproj" \
  -scheme "BelliedMonkey Translator (iOS)" -configuration Release \
  -destination "generic/platform=iOS" -archivePath /tmp/mt-ios.xcarchive \
  DEVELOPMENT_TEAM=X2Q85MABWK CURRENT_PROJECT_VERSION=<n> -allowProvisioningUpdates archive
```

`DEVELOPMENT_TEAM` 每次重生成工程都会丢，必须显式传。

**描述文件要新拉时（改了 capability / entitlement），加三个 API key 参数** ——
否则 `-allowProvisioningUpdates` 会去要 Xcode 里那个**会过期**的账号登录态：

```bash
  -authenticationKeyPath ~/.appstoreconnect/private_keys/AuthKey_S9UZYBNW63.p8 \
  -authenticationKeyID S9UZYBNW63 \
  -authenticationKeyIssuerID 69a6de76-b4fd-47e3-e053-5b8c7c11a4d1
```

> 2026-09-03：给 App ID 开了 Sign in with Apple 之后，归档报 `No Accounts` +
> `No profiles for … were found`。补上这三个参数后**报错换了一个** ——
> 「Your team has no devices from which to generate a provisioning profile」，
> 说明它已经在和 Apple 通话了。真因是 macOS 归档用的是**开发型**描述文件，
> 而开发型要求团队里至少有一台该平台的设备，那时三台在册的全是 iPhone。
> 注册这台 Mac 之后一次通过：
>
> ```bash
> system_profiler SPHardwareDataType | grep "Provisioning UDID"
> node scripts/asc.js devices <UDID> "开发 MacBook Pro" --mac
> ```
>
> `--mac` 是那次一并补上的：`cmdDevices` 原来把 platform 写死成 IOS，注册 Mac 会
> 静默注册成一台 iPhone，而 ASC 的报错指不到这里。

> **2026-09-19 补：App ID 要*新增* capability 的那一次（不是只拉新描述文件），这三个参数反而会坏事。** 系统翻译尖刺给 App ID 加 `DEFAULT_TRANSLATION_APP` 与 `APP_GROUPS` 时，带三参数连试 5 次都是 `Authentication failed: Make sure a bearer token was provided…`（同一把 key 走我们自己的脚本读 `/bundleIds` 是通的 —— 多半是这把 key 没有改 App ID 的权限）；去掉三参数、用 Xcode 里登录的账号一次就过。判据照旧是回读：`codesign -d --entitlements - --xml`，以及 ASC API `/bundleIds?include=bundleIdCapabilities` 里真的多了那两项。

**导出也要那三个参数**，不只是归档 —— 归档用的是**开发型**描述文件，导出重签名用的
是**分发型**，那是两张，各自都要含新 capability：

```
error: exportArchive Provisioning profile "iOS Team Store Provisioning Profile: …"
       doesn't include the Sign In with Apple capability.
```

2026-09-03 实测：归档过了、导出才红，因为只给归档加了参数。给 `-exportArchive`
也加上 `-allowProvisioningUpdates` + 三个 key 参数即可。

**entitlement 的判据是归档之后回读，不是构建没报错**：

```bash
codesign -d --entitlements :- "<archive>/Products/Applications/*.app" | plutil -convert json -o - -- -
```

期望同时读到 `applesignin` + `app-sandbox` + `audio-input`。macOS 的沙箱来自构建
设置（`ENABLE_APP_SANDBOX`），而 Sign in with Apple 只能来自 `.entitlements` 文件 ——
两者共存与否，**只有这一行回读答得了**；沙箱掉了本地一切正常，只有 App Review 会拒。

### 3. 包体自查 —— 拆开看，不要信构建日志

归档完，直接翻 `.appex` 里的文件。iOS 资源在 bundle 根，**macOS 在
`Contents/Resources/`**（`npm run verify:ios` 对 macOS 是假阴性，它按 iOS 布局找）。

通用六项：

```
版本/build        与预期一致
bundle id         .cn 与否对得上 flavor
宿主页            Main.html 应为两万余字节，**979 字节就是转换器模板页**
本次修复的判据    grep 出这一版真正改了的东西（例：stripThink 3 处）
星号残留          grep -c '\*\*' content/i18n-messages.js  应为 0
签名              TestFlight 装回来的应是 Authority=TestFlight Beta Distribution
```

**中国版独有三项**（上次被拒就是栽在这里）：

```
sync              learn/backend.config.js 里 enabled: false
品牌词            跑 build/china-gate.js 合规扫描应命中 0 个文件
google 引擎       content/providers.gen.js 里 '"id":"google"' 应为 0 条
默认引擎          background.js 里 provider: 'deepseek'（不是 google）
```

### 4. 上传 + 挂 build

**不要用 `xcodebuild -exportArchive` 直接上传。** 那条路要 Xcode 里那个 Apple ID 的
登录态（`-allowProvisioningUpdates` 拿它去刷描述文件），而登录态会过期 —— 2026-08-29
就卡在这里：先报 `Failed to Use Accounts`，补上 API key 参数后改报 `Account credentials
have expired`。**分发证书本身是好的**，过期的是账号会话。两次失败的**退出码都是 0**。

改成两步：本地导出（不联网）+ API key 上传。这条路不依赖任何会过期的登录态。

```bash
# ① 本地导出 —— export 而不是 upload，且**不要** -allowProvisioningUpdates
cat > /tmp/export-local.plist <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>method</key><string>app-store-connect</string>
<key>destination</key><string>export</string>
<key>teamID</key><string>X2Q85MABWK</string>
<key>uploadSymbols</key><true/>
<key>signingStyle</key><string>automatic</string>
</dict></plist>
PLIST
env -u NODE_OPTIONS xcodebuild -exportArchive -archivePath /tmp/mt-ios.xcarchive \
  -exportOptionsPlist /tmp/export-local.plist -exportPath /tmp/out-ios
# 判据：EXPORT SUCCEEDED **且** /tmp/out-ios/*.ipa 真的存在

# ② API key 上传（.p8 必须叫 AuthKey_<KEYID>.p8 且放在这个目录）
KI=<ascKeyId>; II=<ascIssuerId>
mkdir -p ~/.appstoreconnect/private_keys
cp <ascKeyPath> ~/.appstoreconnect/private_keys/AuthKey_${KI}.p8
env -u NODE_OPTIONS xcrun altool --upload-app -f /tmp/out-ios/*.ipa -t ios \
  --apiKey "$KI" --apiIssuer "$II"
# 判据：出现 "No errors uploading"。**退出码不可信**，altool 失败时也返回 0。
```

⚠️ `altool` 会跑 Apple 自己的一整套校验，而它拒得比本地任何门禁都晚、都贵：归档
成功、导出成功、传到最后才拒，**而且一次只报一个 locale**。2026-08-29 撞到的是
`extension_name` 超过 **40** 字符（不是 manifest 的 45），五个 locale 同时超标 ——
照着报错改要来回五次。`build.js` 现在有 `nameLengthGate` 挡在前面了。

node scripts/asc.js builds      # 等到该 build 变 VALID（约 1–3 分钟）
node scripts/asc.js bind com.belliedmonkeytranslator IOS 1.6.4 43
```

`bind` **必须显式写 build 号**，不接受「取最新那个」：两个平台号各自独立自增，
按号排序取首条会安静地挂上另一个平台的包，而 ASC 不会拦。它 PATCH 之后会回读，
回读不符即 `exit 1`。

### 4.5 隐私政策 URL —— **趁版本还没上架，现在就核** ⚠️

```bash
node scripts/asc.js privacy          # 只读比对
node scripts/asc.js privacy --apply  # 有进行中的版本时才改得动
```

**这一步只有在这个时刻做得成。** 那个字段在 `READY_FOR_SALE` 下被 Apple 锁死
（409 · `The field 'privacyPolicyUrl' can not be modified in the current state`），
所以「事后想起来再改」是**改不了**的 —— 只能等下一次发版，然后再忘一次。

它也是最容易漏的一个：改好隐私页、推上线，**不等于**商店页的链接指向它。
那是 ASC 里一个独立字段，可以指向任何地方。2026-09-05 实测，中国版指的是一个
**脱离两个仓库管理**的 CloudBase 托管点，挂着 7-11 的版本，写着「没有后端服务器、
没有账号系统」—— 而那时中国版 App 已经在同步。App 内链接、support、marketing
早就都对了，**只有商店页那一个是孤儿**，从代码和站点两侧都看不出来。

期望值在 `scripts/asc.js` 的 `PRIVACY_URL` 表里，按 flavor 分（中国版
`belliedmonkey.com`／EdgeOne 境内备案，国际版 `belliedmonkey.cc`／Vercel）——
与 `src/app/shell-model.js`（原 `app/app.js:292`）、`extension/learn/quick-setup.js:114` 的分叉判据同源。

### 4.6 隐私标签与数据披露（Gate D，2026-09-05 起）

匿名用量事件上线之后，两处**手填**的商店披露必须跟着改，否则提审即说假话：

- **App Store 隐私标签**（ASC 网页 → App 隐私）：除「User Content」外，加
  **Usage Data → Product Interaction，Linked to you**（tracking 仍 **No**）。两个 app 记录都改：
  `bt_auth_ok` 把账号与 install id 写在同一张第一方表、`bt_grant_usage` 也带 install id，
  所以不能再填 Not linked；中国版发同一套白名单，按同一口径填。
- **Chrome Web Store 数据披露**（开发者后台 → 隐私）：勾 **User activity**；三条
  「不出售 / 不用于无关用途 / 不用于信用评估」声明保持。
- Firefox 的 `data_collection_permissions` 由 `build.js` 的 `WANT_DCP` 钉住，不用手填。

### 5. 全矩阵回归门禁与真机验证（硬门，2026-12-19 `pstack /correct`）

**在进入 §8 提审 / §10 扩展上传 / §11 正式 GitHub Release 前，必须跑完当前 tag 的全矩阵回归并生成机器收据**——四条对外脚本（`asc-submit.js`、`cws-publish.js`、`amo-publish.js`、`gh-release.js`）现在会在执行前**硬性校验**这份收据（单一真源 `scripts/lib/release-gate.js`），缺任何一行、证据为空、SHA 错位、`av-report.json` 有异常或触发 `BEL-374` 未验物理 iPhone 都会直接 `exit 1`：

```bash
# 1. 初始化当前 tag 收据（自动挂接 BEL-124 / BEL-125 扫描与 BEL-374 判定）
node scripts/release-matrix.js init --tag v<版本> --base v<上一RFS版本> [--worktree <干净发版树>]

# 2. 跑齐 A0 自动化浏览器与 App 包门禁（7 条命令全绿才落盘）
node scripts/release-matrix.js run-auto --tag v<版本> [--worktree <干净发版树>]

# 3. 逐行补齐 R1..R10 真机/实录证据（每行必须指向真实非空日志/截图/av-report.json）
node scripts/release-matrix.js record --tag v<版本> --row <ROW_ID> --status verified-live --evidence <路径1,路径2> [--bel374-checked] --notes "<实测摘要>"

# 4. 终审收据（全绿才允许进入阶段二；A0 严禁写 na；Row 5 Firefox AMO 已于 2026-12-24 退役，Row 8 Windows 11 已于 2026-12-19 退役；确需特批须用户当次确认并显式加 --allow-matrix-waiver）
node scripts/release-matrix.js check --tag v<版本> [--worktree <干净发版树>]
```

**§2.0：一台机器同一时刻只能装一份。** 不是「先关掉另一个」，是**卸载**。
关掉的那份仍在扩展列表里、仍参与 LaunchServices 的注册竞争，于是「跑的是哪一份」
没有确定答案，而验证的全部价值建立在这个答案上。

```bash
# macOS —— 认的是哪一份，只信这一行的版本号，不是「App 起来了」
pluginkit -m -v -p com.apple.Safari.web-extension | grep -i belliedmonkey
# 期望：恰好一行，且路径在 /Applications 下

# iPhone —— 设置 → App → Safari浏览器 → 扩展，期望「大肚猴翻译」恰好一条
```

出现两条 ⇒ 先卸载多余那份，**这一轮此前的观测全部作废**。

两个 App 在主屏上**同名同图标、图标文件字节相同**，分不出来。能分辨的地方是
**设置 → 通用 → iPhone 储存空间**：在用的那份有几十 MB「文稿与数据」，没用过的
只有包体大小。

验什么：翻一整段长正文，读 `document.querySelectorAll('.mt-translation').length`
而不是看截图。macOS 上用 AppleScript 驱动 Safari 最稳（地址栏输入那条路走不通）：

```bash
osascript -e 'tell application "Safari" to open location "https://en.wikipedia.org/wiki/Coffee"'
osascript -e 'tell application "Safari" to do JavaScript "document.querySelectorAll(\".mt-translation\").length" in front document'
```

⚠️ **换包时 Safari 会弹一个模态框**「无法使用扩展，因为该扩展不再有效」，它会
**阻塞一切 AppleScript**。先关掉它再继续；页面刷新后扩展会自行恢复。

### 6. 素材上传

```bash
node scripts/asc-media.js                        # 只打印计划
node scripts/asc-media.js --apply --only cn-mac  # 先探一条
node scripts/asc-media.js --apply                # 其余
```

版本号取自 `package.json`，`--version` 可覆盖。

**先探一条、回读 COMPLETE、再推其余。** ASC 的资产上传是三步（预留 → 按
`uploadOperations` 逐段 PUT → 提交 md5），漏了校验和会永远停在 `UPLOAD_COMPLETE`，
商店页看不到图，**而 API 全程不报错**。

### 6.5 商店文案（ASO）—— 每一版过一遍台账，不是每一版都改

**关键词、副标题、描述只能在版本记录还是 `PREPARE_FOR_SUBMISSION` 时改**，提审之后就锁到下一版。所以这一步
必须在提审**之前**做，而且要先看台账再动手 —— 规矩在 `docs/growth-spec.md` §6。

```bash
node scripts/gen-aso-platforms.js --check   # 两份平台文件与底稿 aso.md 一致
node scripts/asc.js aso --audit             # 商店上现有文案的体检（只读）
npm run asc:sources                         # 基线：各地区来自搜索的曝光（也给分析报表请求续命）
npm run aso:rank                            # 基线：关键词近似名次（约 5 分钟）
# 看 store-assets/aso-ledger.md：这一版有没有排好的实验？关键词是不是还在「锁两版」的观察期里？
node scripts/asc.js aso com.belliedmonkeytranslator    IOS    <版本> store-assets/aso-ios.md         # 干运行，看差异
node scripts/asc.js aso com.belliedmonkeytranslator    MAC_OS <版本> store-assets/aso-mac.md
node scripts/asc.js aso com.belliedmonkeytranslator.cn IOS    <版本> store-assets/aso-ios.md
node scripts/asc.js aso com.belliedmonkeytranslator.cn MAC_OS <版本> store-assets/aso-mac.md
# 确认无误后各加 --apply；它每写一处都会回读
```

- **iOS 传 `aso-ios.md`，macOS 传 `aso-mac.md`**，`aso.md` 是底稿、不直接上传。`asc.js` 会拦传错的 ——
  传错了不会报错，商店页只是悄悄少一节主打功能（「系统翻译」因此在 iOS 文案里缺席过三个版本）。
- 名称 / 副标题是 app 级的（`asc.js appinfo`），两个平台共用；也只能随新版本改。
- **动了什么，当场记进台账**：改前 / 改后原文、假设、这一次的基线读数。过审后 7 天与 14 天各回读一次
  `asc:sources` + `installs` + `aso:rank`，把结论补进同一条。

### 7. 发布说明 —— 空了会让整轮提审失败，而 Apple 不告诉你

写 `store-assets/release-notes-<版本>.md`，再 PATCH 进每个本地化的 `whatsNew`。

> 2026-08-22，四条线全部在 `POST /reviewSubmissionItems` 被挡：
> `appStoreVersions … is not in valid state. please check associated errors`。
> 版本状态、build、截图、审核联系信息全部正常。**真因是 `whatsNew` 六处本地化
> 一处都没填** —— 而 API 里并没有它让你去看的 associated errors。

国际版与中国版的文案**不该相同**：中国版有它独有的修复，国际版没有那个 bug，
写进去就是假的。

### 7.5 提审前 6 项 App Review 自动预检清单（BEL-492）

在进入 §8 提审之前，以下 6 项由 `npm test` + `scripts/asc.js` + `scripts/asc-submit.js` 机械兜底，任一未过禁止提交：

1. **元数据字数 / 格式 / 红线 / 禁提「免费额度」（Guideline 2.3.7）**：`test/aso-copy.test.js` 与 `asc-submit.js` 同时校验全语种 `name≤30 / subtitle≤30 / keywords≤100 / promo≤170 / desc≤4000`、逗号两侧无空格、无竞品商标词，且全语种正则 `RED.FREE_CREDIT` 为 0 命中（免费额度只做 App 内首次体验，不进商店文案）。
2. **截图集完整性 & 异步交付态全绿 & 防残缺高屏集覆盖**：`asc-submit.js` 逐 locale 校验所有截图 `assetDeliveryState.state === 'COMPLETE'`，并与 `asc-media.js` 清单对账；同时拦截未登记的残缺 `APP_IPHONE_67` / `APP_IPHONE_69` 集（如 2 张实验图盖掉 `APP_IPHONE_65` 9 张全套图）。
3. **`whatsNew` / `privacyPolicyUrl` / `marketingUrl` / 隐私标签一致**：`asc-submit.js` 拦截任意空 `whatsNew` 与空 `keywords`/`description`，并检查 `marketingUrl`；`node scripts/asc.js privacy` 核对商店隐私政策 URL（国际 `.cc` / 中国 `.com`）；人工确认 ASC 隐私标签与 Gate D 一致。
4. **权限弹窗 `<lproj>/InfoPlist.strings` 与系统版本诚实声明（Guideline 4 / 2.3）**：解包 `.xcarchive` 确认多语种 `lproj` 齐全（`REL-27`）；`test/review-prompt-compliance.test.js` 守卫含 Live Subtitles / System Translation 的商店文案均写明 `iOS 26 / macOS 26` 与 `iOS 18.4`。
5. **评分弹窗合规守卫（Guideline 5.6.1）**：`test/review-prompt-compliance.test.js` 静态断言 `SKStoreReviewController.requestReview` 仅存在于 `review-bridge.swift`（Mac 直装跳过）、仅经 `MTFeedback.noteValueMoment` 在 First Win 之后触发（`≥3` 次、跨 `≥2` 天、`90` 天冷却）、且浏览器扩展无自定义评分弹窗。
6. **双区合规、`bundleId` 精确匹配与不重置评分**：中国版 `build/china-gate.js` 0 命中；所有按 bundle id 筛选均精确相等（避免 `com.belliedmonkeytranslator` 前缀误命中 `.cn`）；`asc-submit.js` 显式提醒切勿勾选 `Reset iOS Summary Rating`。

### 8. 提审

> ⚠️ **默认禁止提审**（见本文件开头「阶段闸门」，2026-10-12）。只有用户当次明确授权才能做这一步；
> 未授权时到此为止，把已完成的出包 / 上传 / 回读结果报告出来。

> **提审时不要勾「重置评分摘要」**（App Store Connect 的 *Reset iOS Summary Rating*）。评分本来就是 0，
> 以后攒起来的每一颗星都是搜索排序的权重；重置一次就清零（2026-09-25 评分画布，telemetry-design §3.12）。

```bash
node scripts/asc-submit.js 1.6.4            # 干运行，五道前置全查
node scripts/asc-submit.js 1.6.4 --apply
```

五道前置：状态可提交 / 挂了 build / build 是 VALID / 有截图 / **每个本地化有更新说明**。

三步提交（建提交 → 挂版本 → `submitted:true`），只做前两步的话 ASC 网页上能看到一个
待提交草稿，而 Apple 那边什么都没收到。脚本做完会回读 state。

### 9. 撤审重提

> ⚠️ **默认禁止提审 / 撤审**（见本文件开头「阶段闸门」）。撤审不可逆、会清零排队位置，只有用户
> 当次明确授权才能做。

```bash
node scripts/asc-submit.js 1.6.4 --cancel com.belliedmonkeytranslator --apply
```

**只对明确点名的 bundle id 生效**，不接受「撤全部」——排队位置会清零，中国版上次
首提排了 40 天。

两个命名陷阱：

- 撤审后的状态是 **`DEVELOPER_REJECTED`** —— 那是「开发者自己撤回」，**不是**「被审核拒了」。
  两个脚本的状态判据都必须认它，否则撤完就走不回去。
- `reviewSubmissions` **不允许 DELETE**（只有 CREATE/GET/UPDATE）。所以「建提交成功、
  挂版本失败」会留下一个永久的空壳；重试前先找同 app+platform 下**没有条目**的空壳复用。

**在审期间能改什么**：`whatsNew`、描述这类文本可以改；**新建截图集不行** ——
`POST /appScreenshotSets` 会被 409 `Can't Create Screenshot Set while In Review` 拒。
好消息是它**拒得很干净**，状态不受影响 —— 所以那是安全的死路，可以先试再决定要不要撤。

### 10. 扩展商店：Chrome Web Store（Firefox AMO 已于 2026-12-24 永久退役，BEL-526）

> **渠道裁定（2026-12-24，BEL-526）**：**Firefox AMO 已永久退役**（低流量 / 低 ROI）；浏览器扩展正式发版仅面向 **Chrome Web Store + Safari**（Safari 随 App Store 出货）。下方 AMO 命令仅作历史留档，发版时**不再执行**。

> ⚠️ **默认禁止传浏览器扩展 / 提审**（见本文件开头「阶段闸门」，2026-10-12）。只有用户当次明确
> 授权才能上传或提审；下面的命令只作知识保留。

```bash
npm run cws:check                                   # 体检
node scripts/cws-publish.js --upload                # 传 zip，不提审
node scripts/cws-publish.js --upload --publish      # 传 + 提审

npm run amo:check
node scripts/amo-publish.js --upload                # 传 xpi 并等异步校验
node scripts/amo-publish.js --upload --publish
```

**HEAD 往前走了就走 worktree，不要补 `-storeN` tag、更不要 `--allow-dirty`。**
三条路现在都接 `--worktree <目录>` + `--zip/--xpi <路径>`：

```bash
git worktree add /tmp/mt-1713 v1.7.13 && (cd /tmp/mt-1713 && node build.js)
node scripts/cws-publish.js --upload --publish \
  --zip /tmp/mt-1713/belliedmonkeytranslator.zip --tag v1.7.13 --worktree /tmp/mt-1713
```

门禁去那棵树里验 HEAD —— **是通过检查，不是跳过**。2026-09-03 之前只有 gh-release
有这两个参数，于是另外两条路每往前一个提交就要补一个新 tag，tag 变成一次性用品。

**CWS：上一版在审时，什么都做不了。**

```
✗ 上传失败 HTTP 200
  The item cannot be updated now because it is in pending review, ready to publish, or deleted status.
```

这句话把三种状态混在一起说，而三种的处理完全不同。分辨的办法只有一个 ——
`POST /items/{id}/publish`，它的错误文案会点名：

```
"You may not edit or publish an item that is in review."   ← 在审：只能等
```

- **CWS 的 API 读不到审核状态。** 只有 `?projection=DRAFT`（`PUBLISHED` 直接 400 让你
  改回 DRAFT），而那份数据里没有审核状态。`uploadState: NOT_FOUND` 说的是「草稿里
  没有待传的包」，**不是**「找不到这个扩展」。
- **没有撤回提交的 API，但开发者后台有。** 2026-09-03 实测：脚本这边只能等，而人进
  开发者后台点一下 cancel review，下一次 `--upload --publish` 立刻就过了。所以撞到
  「in review」时**先请用户去后台撤审**，不要默认只能等 —— 我第一反应挂了个每 10
  分钟重试的循环，而正确答案是一句话请用户点一下。
  （Apple 那边相反：API 能撤，代价是排队位置清零。）
- 一天里发两版的话，第二版要么合并进第一版，要么走后台撤审这条路。

**AMO：`--check` 看不见刚提交的那一版。** `线上版本` 是**已通过审核**的那个，新提交
的在 `/versions/` 里而且默认被过滤掉了。要看它得显式带上过滤器：

```bash
GET /api/v5/addons/addon/<id>/versions/?filter=all_with_unlisted
# 期望看到  1.7.13  file.status=unreviewed  channel=listed
```

不带 `filter` 会以为版本根本没提交上去。

### 11. GitHub Release + 官网

> ⚠️ **默认禁止发 GitHub Release / 推送官网**（见本文件开头「阶段闸门」，2026-10-12）。只有用户
> 当次明确授权才能执行下面的发布与 push；未授权时命令只作知识保留。

```bash
npm run gh:check                                   # 只打印计划
node scripts/gh-release.js --apply                 # 真的发
node scripts/gh-release.js --apply --clobber       # 替换已存在的同名资产
```

**GitHub Release 是一个真正的发布面**，和 CWS / AMO 平级 —— 官网首页的下载按钮
直链 `releases/latest/download/belliedmonkey-translator-chrome.zip`，国际官网 `/download/mac`
（307 临时重定向）指向 `releases/latest/download/belliedmonkey-translator-macos.dmg`。资产名是
**契约**，改名等于把下载按钮变成 404，所以脚本把它钉成了常量。

#### 11.1 国际版 Mac DMG 直装（⏸️ 已于 2026-12-24 暂停，BEL-526）

> **渠道裁定（2026-12-24，BEL-526）**：国际版 Mac Direct DMG 渠道**已暂停**，macOS 分发统一收拢至 **Mac App Store + TestFlight 公开预览**；仅当未来引入独立 Web 计费且具备明确 ROI 时重启。以下脚本与校验门禁保留待命。

仅出**国际版**（`com.belliedmonkeytranslator`，Universal `arm64 + x86_64`，`MAC_APP_DIRECT` Developer ID 签名 + Apple 公证装订）；**不出中国版 DMG**。

```bash
# ① 出包 + Developer ID 签名 + Apple 公证 + 装订 + .sha256 + 14 项 release-gate 门禁
#    脚本在 finally 中自动清理临时 DerivedData 的 pluginkit/lsregister 条目，并把 safari-project 恢复回 MAS 模式
env -u NODE_OPTIONS -u MARKETING_VERSION node scripts/build-mac-dmg.js --tag v<版本> --notarize --out dist-dmg

# ② 干运行检查版本完整性 / 后端注入 / DMG 门禁 / SHA-256（与 Chrome ZIP 同发，或加 --dmg-only 只补 DMG）
env -u NODE_OPTIONS node scripts/gh-release.js --dmg dist-dmg/belliedmonkey-translator-macos.dmg
env -u NODE_OPTIONS node scripts/gh-release.js --dmg dist-dmg/belliedmonkey-translator-macos.dmg --apply --clobber  # 需当次明确授权
```

**跨仓顺序与回读判据（严禁颠倒）：**

1. **先发 GitHub Release，后推国际官网**（未见 `releases/latest/download/belliedmonkey-translator-macos.dmg` HTTP 200 前禁止推站）。
2. `gh-release.js --apply` 会自动回读 `isDraft === false`、远端资产字节数与本地一致、以及 `curl -sIL` HTTP 200 + `Content-Length`。
3. 推送国际官网上线后，从官网短链真机回读整条链路：

```bash
curl -sIL "https://belliedmonkey.cc/download/mac" | grep -iE '^(HTTP/|location:|content-length:)'
# 期望：307 → 302 → 200，且 Content-Length 与本地 DMG 字节一致
curl -sL -o /tmp/check.dmg "https://belliedmonkey.cc/download/mac"
curl -sL -o /tmp/check.dmg.sha256 "https://github.com/belliedmonkey/belliedmonkey-translator/releases/latest/download/belliedmonkey-translator-macos.dmg.sha256"
xcrun stapler validate /tmp/check.dmg
```

## 三条路共用一道版本完整性门禁

`scripts/lib/release-gate.js`：包内版本必须有同名 tag、HEAD 必须就在那个 tag 上、
`extension/ build/ build.js` 必须干净。`--allow-dirty` 是唯一逃生口，用了会明说
「对应关系不再有保证」。

> **它原来只有两份，抄在 CWS 与 AMO 里，而第三条路没抄。** 2026-08-21 的代价：
> Release 从 `v1.6.4` tag（13:45）出，markdown 星号修复 19:05 才合进来，商店
> build 43 是修复之后出的。于是官网那句「与提交商店的源码完全一致」变成假话，
> **而没有任何人做错一步** —— 那条路上就是没有闸门。
>
> 现在只有一份实现，三条路都调它。**抄第四份的那天，就是它再次失效的那天。**

### 要重发一个历史版本的正确产物时

有时 tag 描述的**不是**真正出货的内容（v1.6.4 就是：星号修复在打完 tag 之后才合进来，
而商店 build 是修复之后出的）。这时**不要用 `--allow-dirty` 绕过去** —— 那等于把
溯源丢掉。正确做法是把事实说出来并验证它：

```bash
git tag -a v1.6.4-store -m "真正出货的那个提交" <sha> && git push origin v1.6.4-store
git worktree add /tmp/build v1.6.4-store && (cd /tmp/build && node build.js)
node scripts/gh-release.js --zip /tmp/build/belliedmonkeytranslator.zip \
  --tag v1.6.4-store --worktree /tmp/build --apply --clobber
git worktree remove /tmp/build
```

门禁会去那棵 worktree 里验 HEAD 确实在该 tag 上、且干净 —— **是通过检查，不是跳过**。
不移动已发布的 tag（同中国版 `v1.6.4-china-2` / `-china-3` 的做法）。

验收看的不是脚本有没有报错，而是**从官网那条直链重新下载**：

```bash
curl -sL -o /tmp/v.zip "https://github.com/belliedmonkey/belliedmonkey-translator/releases/latest/download/belliedmonkey-translator-chrome.zip"
unzip -p /tmp/v.zip content/i18n-messages.js | grep -c '\*\*'   # 期望 0
```

官网是**独立仓库** `~/belliedmonkey-cc`（Vercel 部署）。发版要改的是 8 份 i18n
里的两个键：

```
i18n/{ar,en,es,fr,hi,pt,ru,zh-CN}.json
  home.installSub   正文里的「当前为 v1.6.4」
  home.installDl    按钮文案「下载 Chrome 安装包 — v1.6.4（ZIP）」
```

**改过任何一份 `i18n/*.json` 之后，必须重新生成 11 套语言页**，否则搜索引擎索引到的是旧文案
（根页面是运行时替换的，看着是新的；`/zh-CN/` 等 44 个预渲染页是静态的）。2026-09-05 改了
隐私 §5 没跑，两天里搜索引擎能看到的 11 套隐私页还写着「无遥测」：

```bash
node scripts/gen-site-langs.js           # 生成到 ~/belliedmonkey-cc
node scripts/gen-site-langs.js --check   # 门禁：与字典不一致就红
npm run changelog                        # 从 store-assets/release-notes-*.md 重出 CHANGELOG.md + 官网 changelog.html
                                         # （唯一会随发版自动刷新的新鲜度信号；--check 是门禁）
npm run site:audit                       # 门禁：两站的 SEO/GEO 底子（title/canonical/og/alt/JSON-LD 版本/
                                         # 口径黑名单/sitemap↔noindex/llms.txt）—— 判据见 docs/seo-geo-checklist.md
```

`site:audit` 是 2026-09-10 加的：那天审计发现 JSON-LD 的 `softwareVersion` 停在 1.7.18 而站已跟到
1.9.0、站上同时有「No telemetry」（假）与「匿名用量事件」（真）两种口径 —— 都是发版时没人看的地方。

`llms.txt` 也是给爬虫和模型看的一份文案，不在字典里 —— Gate D 那类改口要单独改它。

官网还有**它自己的一套会过时的素材**：`media/shot-*.png`、`media/demo-macos-*.mp4`、
`media/demo-poster.jpg`。审计时别漏（见 `assets.md`）。

## 想知道用户是谁：`node scripts/asc.js installs [天数]`

免费 app 的 Units 就是下载次数，按 app / 设备 / 国家三个维度打印。

```bash
node scripts/asc.js installs 45
```

想知道「商店把我们展示给了谁、在哪里被看见」（搜索 / 浏览 / 引荐，按地区），用 `npm run asc:sources`
—— 那一条读的是 analyticsReports 的 ONGOING 请求。

下载量这一条走的是 **salesReports**，不是 analyticsReports —— 后者要先 POST 一个请求再等 Apple
异步生成实例（一次性快照通常要等一天上下），前者是现成的，且每行自带 Country Code
与 Device。凭证是 `.local/keys.md` 里的 `ascVendorNumber`，那个号 **API 查不到**，
只能去网页上抄一次：「付款和财务报告」页左上角的灰色小字
（https://appstoreconnect.apple.com/itc/payments_and_financial_reports/#/）。

三个实测出来的坑（都由 test/build-scripts.test.js 钉住）：

| 现象 | 真因 |
|---|---|
| 拉 40 天在某一天炸掉 | 没有下载的那天返回 **404**，不是空报表 —— 要当成「那天安静」 |
| JSON.parse 失败 | 返回的是 **gzip 的 TSV**，不能走 `api()`；Accept 要 `application/a-gzip` |
| 设备分布 100% 是「iOS and macOS」 | 读错了列。`Supported Platforms` 是包支持什么，`Device` 才是用户用什么 |

## 陷阱索引

| 现象 | 真因 | 判据 |
|---|---|---|
| 「macOS 那个包没传上去」 | 查 build 没按平台过滤，被号大的 iOS 挤出列表 | `filter[preReleaseVersion.platform]` |
| 已上架版本也显示「未挂 build」 | `include=build` 不返回关系数据，且不报错 | 逐个问 `/build` 关系端点 |
| 商店页看不到刚传的图 | 漏 md5 校验和，停在 `UPLOAD_COMPLETE` | 回读 `assetDeliveryState` |
| 提审报「version is not in valid state」 | `whatsNew` 为空（Apple 不说） | `asc-submit.js` 干运行 |
| 撤审后走不回去 | 状态是 `DEVELOPER_REJECTED`，脚本判据没认 | 把它加进可提交集合 |
| 账号里堆一堆空提交 | `reviewSubmissions` 不允许 DELETE | 复用无条目的空壳 |
| 构建脚本「失败」 | `set -e` + 末尾交互 `read` 遇 EOF | 看产物，不看退出码 |
| 宿主 App 是空白页 | 漏了 `app:sync`，装的是 979 字节模板页 | 量 `Main.html` 字节数 |
| Safari 认的还是旧版本 | 同 bundle id 时 LaunchServices 认 `/Applications` 那份 | `pluginkit -m -p …` 的版本号 |
| 扩展列表里有幽灵条目 | `xcodebuild archive` 的中间产物被 LaunchServices 注册了 | `lsregister -dump` 找路径，`-u` 定点注销 |
| 任何 node 脚本一跑就崩 | 本机 `NODE_OPTIONS` 指向不存在的 preload | `env -u NODE_OPTIONS` |
| 官网 ZIP 与商店版本内容不同 | 那条路当时没有版本完整性门禁 | `npm run gh:check` |
| CWS 传包报 `HTTP 200` 失败 | 上一版还在审 | `POST …/publish` 点名状态；**请用户去后台 cancel review**，API 没这个端点 |
| CWS 体检显示 `NOT_FOUND` | 那是「草稿里没有待传的包」，不是找不到条目 | 审核状态这个 API 根本读不到 |
| AMO 传完 `--check` 还是旧版本 | `线上版本` 只算审核通过的 | `/versions/?filter=all_with_unlisted` |
| 门禁说 HEAD 不在 tag 上 | HEAD 往前走了（哪怕只动 scripts/） | `--worktree` 从干净树出货，别 `--allow-dirty` |
| 官网 beta 直链 404，而发布脚本每步 ✓ | 移 tag（删远端再重打）把已发布 Release 降成 **Draft**，脚本「已存在只换资产」看不见 | 移 tag 前先 `gh release delete`；`gh-release.js` 回读现在查 isDraft + 直链 HTTP 200 |
| CWS 报 `Violation: Red Titanium / FZSL` 拒审 | 第三方库 `legacy/build` 携带 `core-js` IE6/IE8 垫片（`ActiveXObject("htmlfile")`、`scriptTag`、`"java"+u+":"`），或混入未登记/混淆/压缩单行脚本 | `extension/vendor/` 用官方未改现代构建 + `VERSION` SHA-256 + `LICENSE`；`npm test` 与 `build.js` 同跑 `build/cws-readability-gate.js`（`test/vendor.test.js` + `test/cws-readability-gate.test.js`） |
| patch 升版后 `bench:validate` / `npm test` 报缺 `v${pkgVersion}.json` | 升版只改 `package.json`，但未重跑模型基准；校验器强绑 `v${pkgVersion}.json` 会卡死补丁发版 | `eval/bench/validate.js` 用 `resolveActiveLedgerPath` 回落最近冻结台账 `v* <= pkgVersion`；`npm run bench:validate` + `test/bm-bench.test.js` |
| Mac 直装 DMG 点 Sign in with Apple 报 `error 1000` | Apple 从 `MAC_APP_DIRECT` 描述文件剥离 `com.apple.developer.applesignin` 权限，原生 `ASAuthorizationController` 必失败 | 直装 DMG 用 `macos-app-direct.entitlements` + `MTDistributionChannel=direct` 注入 `window.__mtDistributionChannel='direct'`，走 `MTWebAuth`（Apple Web OAuth + PKCE）；MAS/iOS 仍走原生 |
| 官网 `/download/mac` 返回 404 | GitHub Release 尚未上线 DMG 资产（或移动 tag 把 Release 降为 Draft）就先推了官网 | 严守「先 `gh-release.js --dmg --apply` 回读 200，再推官网」，并用 `curl -sIL https://belliedmonkey.cc/download/mac` 回读 `307 → 200` |

## 判断口径

- **「没报错」不是判据，回读才是。** 每一步都要能说出「我读到了什么，所以它成了」。
- **build 号问商店，不问仓库。** 仓库不知道上次发到几；两个平台还各自计数。
- **一台机器只装一份。** 出现两条就作废这一轮的全部观测，不要「凑合着测」。
- **素材过时看内容，不看日期。** 08-15 拍的 `f2` 完全没过时；08-11 拍的 `f5` 印着 bug。
- **不确定能不能改，就先试。** Apple 的 409 拒得很干净；撤审却不可逆。**先试安全的那条。**
- **撤审只撤点名的那条线。** 排队位置没法回滚，而它可能值 40 天。
- **文档说的和实现不一样时，以实现为准，然后把文档改对。** 这次就修了三处。

## 相关

- `assets.md` —— 素材过时审计 + 截图/视频的完整配方（同目录）
- `docs/release-checklist.md` —— 门禁清单、设备矩阵、隐私文案同版、Gate B 历史、主干先行（BEL-125）
- `docs/tip-user-visible-diff.md` —— 上一上架 tip ↔ 本 tip 的用户可见 diff 收据
- `docs/verification-spec.md` §2.0 —— 一台机器只装一份（含执行判据）
- `store-assets/README.md` · `screenshots-cn/README.md` —— 两条截图管线各自的重做流程
- `scripts/asc.js` · `asc-media.js` · `asc-submit.js` —— ASC 三件套
- `scripts/cws-publish.js` · `cws-auth.js` · `amo-publish.js` —— 扩展两店
- `.agents/skills/perf-tune/SKILL.md` —— 新增引擎时的实测流程（发版前的上游）
