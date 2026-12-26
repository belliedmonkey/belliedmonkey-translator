#!/usr/bin/env node
// scripts/asc-submit.js — 把已经准备好的版本提交 App Store 审核。
//
// 用法：
//   node scripts/asc-submit.js <版本号>            # 只打印计划，什么都不动（默认）
//   node scripts/asc-submit.js <版本号> --apply    # 真的提交（**不可逆的对外动作**）
//
// 提审是 reviewSubmissions 三步，缺任何一步都得到一个「看起来建好了、其实没提交」的
// 空壳：
//   ① POST /reviewSubmissions        {platform} + app         → 建一次提交
//   ② POST /reviewSubmissionItems    + appStoreVersion        → 把版本挂进去
//   ③ PATCH /reviewSubmissions/{id}  {submitted:true}         → 真正递出去
// 只做①② 的话，ASC 网页上能看到一个待提交的草稿，而 Apple 那边什么都没收到。
//
// 提交之前这里会硬拦五件事，每一件都在这个项目里真的发生过：
//   · 版本状态必须是 PREPARE_FOR_SUBMISSION（别去动已上架/在审的）
//   · 必须挂了 build（#161 之前 asc.js 的 include=build 会把「未挂」误报成已挂）
//   · build 必须 VALID
//   · 主语言必须有截图（旧素材事故：商店页展示未完成状态、真实邮箱）
//   · **每个 (locale × 档) 的张数要和 asc-media 的 PLAN 对得上**（2026-09-24：
//     国际 Mac 配 10 张而商店 9、中国 iPhone 配 8 而商店 7 —— 两个主打功能的帧
//     从来没传上去过，而「一张都没有」那条拦不住它）
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const KEYS = path.join(ROOT, '.local', 'keys.md');
const API = 'https://api.appstoreconnect.apple.com/v1';
// 出货清单的唯一登记处是 asc-media.js 的 PLAN —— 这里只读它，不复制一份。
// （它被 require 时不连 ASC，见那边的 `require.main === module` 守卫。）
const { expectedCounts } = require('./asc-media.js');
const { assertReleaseMatrixReceipt } = require('./lib/release-gate.js');
const { fetchAppBillingState, planBillingGate, targetKey } = require('./lib/asc-billing-gate.js');
const RED = require('../test/lib/copy-redlines.js');

function slot(name) {
  const m = new RegExp('^' + name + '[^\\S\\n]*=[^\\S\\n]*(\\S+)', 'm').exec(fs.readFileSync(KEYS, 'utf8'));
  return m ? m[1] : null;
}
function jwt() {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = b64({ alg: 'ES256', kid: slot('ascKeyId'), typ: 'JWT' });
  const body = b64({ iss: slot('ascIssuerId'), iat: now, exp: now + 900, aud: 'appstoreconnect-v1' });
  const key = fs.readFileSync(slot('ascKeyPath').replace(/^~/, process.env.HOME));
  return `${head}.${body}.`
    + crypto.sign('sha256', Buffer.from(`${head}.${body}`), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
}
async function api(method, url, body) {
  const r = await fetch(url.startsWith('http') ? url : API + url, {
    method,
    headers: Object.assign({ Authorization: 'Bearer ' + jwt() }, body ? { 'Content-Type': 'application/json' } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 204) return null;
  const text = await r.text();
  let d = null;
  try { d = JSON.parse(text); } catch (_) { /* 非 JSON 也要留住原文 */ }
  if (!r.ok) {
    const detail = d && d.errors ? d.errors.map((e) => `${e.title}: ${e.detail}`).join('; ') : String(text).slice(0, 500);
    throw new Error(`HTTP ${r.status} ${method} ${url} — ${detail}`);
  }
  return d;
}

// 撤审。**排队位置会清零**（中国版上次首提排了 40 天），所以只对明确点名的
// bundle id 生效 —— 不接受「撤全部」，那种批量操作在这里只会是误操作。
async function cancelReview(version, bundleIds, apply) {
  const apps = (await api('GET', '/apps?limit=200')).data.filter((a) => bundleIds.includes(a.attributes.bundleId));
  if (apps.length !== bundleIds.length) throw new Error('有 bundle id 找不到对应 app');
  for (const app of apps) {
    const subs = (await api('GET', `/apps/${app.id}/reviewSubmissions?limit=25`
      + '&fields[reviewSubmissions]=state,platform,submittedDate')).data
      .filter((r) => ['WAITING_FOR_REVIEW', 'IN_REVIEW'].includes(r.attributes.state));
    for (const sub of subs) {
      const items = await api('GET', `/reviewSubmissions/${sub.id}/items?limit=25&include=appStoreVersion`);
      const vers = (items.included || []).filter((x) => x.type === 'appStoreVersions'
        && x.attributes.versionString === version);
      if (!vers.length) { console.log(`  跳过 ${app.attributes.name} [${sub.attributes.platform}]：不含 ${version}`); continue; }
      const itemCount = (items.data || []).length;
      console.log(`  ${apply ? '撤回' : '将撤回'} ${app.attributes.name} [${sub.attributes.platform}] ${version}`
        + `  (${sub.attributes.state}, items=${itemCount}, 提交于 ${String(sub.attributes.submittedDate).slice(0, 16)})`);
      if (itemCount > 1) {
        console.log(`    \x1b[33m⚠ 该提交包含 ${itemCount} 项（含首提内购/订阅），撤回后对应 SKU 将退回 READY_TO_SUBMIT，重提时务必加 --attach-pending-iaps。\x1b[0m`);
      }
      if (!apply) continue;
      await api('PATCH', `/reviewSubmissions/${sub.id}`, {
        data: { type: 'reviewSubmissions', id: sub.id, attributes: { canceled: true } },
      });
      const back = await api('GET', `/reviewSubmissions/${sub.id}?fields[reviewSubmissions]=state`);
      console.log(`    → ${back.data.attributes.state}`);
    }
  }
}

(async () => {
  const argv = process.argv.slice(2);
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
  const version = argv.find((a) => /^\d+\.\d+\.\d+$/.test(a));
  const apply = argv.includes('--apply');
  const cancelIdx = argv.indexOf('--cancel');
  if (cancelIdx >= 0) {
    const ids = argv.slice(cancelIdx + 1).filter((a) => a.startsWith('com.'));
    if (!version || !ids.length) {
      console.log('用法: node scripts/asc-submit.js <版本号> --cancel <bundleId> [<bundleId>…] [--apply]');
      process.exit(1);
    }
    console.log(apply ? '\x1b[1m模式：真的撤审（排队位置会清零）\x1b[0m' : '模式：只打印计划');
    await cancelReview(version, ids, apply);
    if (!apply) console.log('\n（只是计划。确认无误后加 --apply）');
    return;
  }
  if (!version) {
    console.log('用法: node scripts/asc-submit.js <版本号> [--only <bundleId>]… [--attach-pending-iaps | --allow-unattached-iaps] [--tag <tag>] [--worktree <目录>] [--receipt <路径>] [--allow-matrix-waiver] [--apply]');
    process.exit(1);
  }
  const attachPendingIaps = argv.includes('--attach-pending-iaps');
  const allowUnattachedIaps = argv.includes('--allow-unattached-iaps');
  if (attachPendingIaps && allowUnattachedIaps) {
    throw new Error('--attach-pending-iaps 与 --allow-unattached-iaps 互斥，不能同时传入');
  }
  console.log(apply ? '\x1b[1m模式：真的提交审核（不可逆）\x1b[0m' : '模式：只打印计划（加 --apply 才提交）');

  // `--only <bundleId>`（可重复）：只提点名的那条线。默认是全提 —— 而「全提」在发布
  // 途中是危险的默认值：本轮国际版 iOS 已就绪、中国版两个包却正要重出，一次 --apply
  // 会把还要重传的包一起送进审核，而撤审的代价是排队位置清零。
  const only = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === '--only' && argv[i + 1]) only.push(argv[i + 1]);
  const apps = (await api('GET', '/apps?limit=200')).data
    .filter((a) => a.attributes.bundleId.startsWith('com.belliedmonkeytranslator'))
    .filter((a) => !only.length || only.includes(a.attributes.bundleId));
  if (only.length && !apps.length) throw new Error(`--only 点名的 bundle id 一个都没匹配上: ${only.join(', ')}`);

  const targets = [];
  for (const app of apps) {
    const vs = await api('GET', `/apps/${app.id}/appStoreVersions?limit=10`
      + '&fields[appStoreVersions]=versionString,appStoreState,platform');
    for (const v of vs.data.filter((x) => x.attributes.versionString === version)) {
      const plat = v.attributes.platform;
      const label = `${app.attributes.name} [${plat}] ${version}`;

      // 可提交的三种状态：还没提交过；开发者自己撤回过；被 App Review 拒了。
      // DEVELOPER_REJECTED 是**撤审后 Apple 给的状态**，不是「被审核拒了」——
      // 撤审重提正是要从这里走回去。REJECTED 才是被拒（2026-09-18 1.12.1 国际 iOS，
      // Guideline 4）：修完换 build 重提，此时那次提交还挂着（UNRESOLVED_ISSUES），
      // 不能再 POST 一个新提交，要复用它 —— 见下面 ①。在审中的一律跳过（不去动别人的排队）。
      // READY_FOR_REVIEW：版本已挂在一个**还没递出去**的提交里（被拒条目标 resolved 之后就是这个状态，
      // 或上一次跑到 ③ 之前断了）—— 只差最后一步 PATCH submitted:true。
      const SUBMITTABLE = ['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED', 'READY_FOR_REVIEW'];
      if (!SUBMITTABLE.includes(v.attributes.appStoreState)) {
        console.log(`  跳过 ${label}: 状态 ${v.attributes.appStoreState}`);
        continue;
      }
      const b = await api('GET', `/appStoreVersions/${v.id}/build?fields[builds]=version,processingState`);
      if (!b.data) throw new Error(`${label}: 没有挂 build`);
      if (b.data.attributes.processingState !== 'VALID') {
        throw new Error(`${label}: build ${b.data.attributes.version} 状态 ${b.data.attributes.processingState}`);
      }
      const locs = await api('GET', `/appStoreVersions/${v.id}/appStoreVersionLocalizations?limit=25`
        + '&fields[appStoreVersionLocalizations]=locale');
      // 截图：**不只看有没有，还要看够不够**。
      //
      // 2026-09-24 查出两处缺口：`ORDER_MAC` 配 10 张而国际 Mac 商店上只有 9（缺帧 11
      // 快速翻译，1.13.1 的主角）、`ORDER_CN_IPHONE` 配 8 而中国 iPhone 上只有 7（缺帧 8
      // 系统翻译，1.14.0 的主角）。那两帧渲染出来了、进了仓库、写进了 asc-media 的 PLAN，
      // **却从来没传上去过** —— `asc-media.js` 碰到在审的版本会跳过，而唯一能传的窗口是
      // 「上一版过审之后、下一版提交之前」，恰恰是没人在想截图的时候。每发一版顺手跳一次，
      // 两个主打功能就一直没有配图，而且**没有任何东西会因此变红**：
      // 原来这里只拦「一张都没有」，9 张和 10 张在它眼里一样好。
      //
      // 素材那一步的判据也不够：它问的是「有没有过时的图」，不是「配置里的每一帧是不是
      // 都真的在商店里」。两个问题不一样，只有后者能发现「从来没传上去过」。
      const expect = new Map();
      for (const e of expectedCounts()) {
        if (e.bundleId === app.attributes.bundleId && e.platform === plat) expect.set(`${e.locale}|${e.displayType}`, e.count);
      }
      let shots = 0;
      const gaps = [];
      const badStates = [];
      for (const L of locs.data) {
        const loc = L.attributes.locale;
        const sets = await api('GET', `/appStoreVersionLocalizations/${L.id}/appScreenshotSets?limit=20`
          + '&fields[appScreenshotSets]=screenshotDisplayType');
        const want65 = expect.get(`${loc}|APP_IPHONE_65`);
        for (const s of sets.data) {
          const dt = s.attributes.screenshotDisplayType;
          const imgs = await api('GET', `/appScreenshotSets/${s.id}/appScreenshots?limit=20&fields[appScreenshots]=fileName,assetDeliveryState`);
          shots += imgs.data.length;
          for (const img of imgs.data) {
            const ds = img.attributes && img.attributes.assetDeliveryState;
            const st = ds && ds.state;
            if (st && st !== 'COMPLETE') badStates.push(`${loc} ${dt} ${img.attributes.fileName}: ${st}`);
          }
          const want = expect.get(`${loc}|${dt}`);
          if (want != null && imgs.data.length !== want) {
            gaps.push(`${loc} ${dt}: 商店 ${imgs.data.length} 张，清单要 ${want} 张`);
          } else if (want == null && /^APP_IPHONE_6[79]$/.test(dt) && want65 != null && imgs.data.length > 0 && imgs.data.length < want65) {
            // BEL-492：2026-12-22 实抓到 en-US 的 APP_IPHONE_67 残留 2 张实验图，大屏 iPhone 会优先展示它而遮掉 APP_IPHONE_65 的 9 张完整截图。
            gaps.push(`${loc} ${dt}: 存在未登记的残缺高屏集（${imgs.data.length} 张 < APP_IPHONE_65 的 ${want65} 张），会覆盖 6.5" 全套图`);
          }
        }
        // 清单里有、商店上整组不存在 —— 比数量对不上更严重。
        const have = new Set(sets.data.map((s) => `${loc}|${s.attributes.screenshotDisplayType}`));
        for (const [k, want] of expect) {
          if (k.startsWith(loc + '|') && !have.has(k)) gaps.push(`${k.replace('|', ' ')}: 商店上整组没有，清单要 ${want} 张`);
        }
      }
      if (!shots) throw new Error(`${label}: 一张截图都没有`);
      if (badStates.length) {
        throw new Error(`${label}: 有截图未完成异步校验（非 COMPLETE）：\n`
          + badStates.map((g) => '      · ' + g).join('\n'));
      }
      if (gaps.length) {
        throw new Error(`${label}: 截图与 asc-media 的清单对不上 —— 先跑 \`node scripts/asc-media.js --apply\` 再提审\n`
          + gaps.map((g) => '      · ' + g).join('\n'));
      }

      // 「本次更新内容」为空 ⇒ Apple 在 ② 那一步报「appStoreVersions … is not in valid
      // state」，**完全不提是哪一项缺了**。2026-08-22 四条线全卡在这里，靠逐项对比
      // 本地化字段才找出来。所以这条必须在本地先拦。
      const noNotes = [];
      for (const L of locs.data) {
        const full = await api('GET', `/appStoreVersionLocalizations/${L.id}`
          + '?fields[appStoreVersionLocalizations]=locale,whatsNew');
        if (!String(full.data.attributes.whatsNew || '').trim()) noNotes.push(L.attributes.locale);
      }
      if (noNotes.length) throw new Error(`${label}: 这些本地化没有「本次更新内容」：${noNotes.join(', ')}`);

      // ── 2026-08-30 追加的三道：商店文案 ────────────────────────────────────
      //
      // 上面那道（whatsNew 为空）拦的是「Apple 拒了但不说为什么」。这三道拦的是更坏的
      // 一类：**Apple 不会拒，但那个市场的搜索量归零**。
      //
      // 实例：国际版 iOS 的 zh-Hans keywords 与 description 整份是英文（macOS 同一个
      // locale 是中文的），从 1.0 一路带到 1.6.7 —— 十个版本，没有任何一环报过错。
      // iOS 是用户最多的一条线。
      //
      // 代价对比也决定了这几道的优先级：extension_name 超限是 altool 上传时被拒，
      // 分钟级、重传即可；这几个字段是提审后数天被 App Review 拒，代价是**排队位置清零**
      // （中国版首提排过 40 天）。
      const emptyMeta = [];
      const wrongLang = [];
      const redlineHits = [];
      const emptyMarketing = [];
      for (const L of locs.data) {
        const full = await api('GET', `/appStoreVersionLocalizations/${L.id}`
          + '?fields[appStoreVersionLocalizations]=locale,keywords,description,promotionalText,marketingUrl');
        const a = full.data.attributes;
        for (const f of ['keywords', 'description']) {
          if (!String(a[f] || '').trim()) emptyMeta.push(`${a.locale}/${f}`);
        }
        if (!String(a.marketingUrl || '').trim()) emptyMarketing.push(a.locale);
        for (const f of ['description', 'promotionalText']) {
          const fc = RED.firstHit(RED.FREE_CREDIT, String(a[f] || ''));
          if (fc) redlineHits.push(`${a.locale}/${f} 命中 FREE_CREDIT (${fc})`);
        }
        // zh-* 的文案写成英文 —— 不报错、不被拒，只是安静地把一个市场清零。
        if (/^zh/.test(a.locale)) {
          for (const f of ['keywords', 'description']) {
            const v2 = String(a[f] || '');
            const letters = [...v2].filter((c) => /[A-Za-z\u4e00-\u9fff]/.test(c));
            if (!letters.length) continue;
            const ascii = letters.filter((c) => /[A-Za-z]/.test(c)).length / letters.length;
            if (ascii >= 0.8) wrongLang.push(`${a.locale}/${f}（ASCII ${Math.round(ascii * 100)}%）`);
          }
        }
      }
      if (emptyMeta.length) throw new Error(`${label}: 这些商店文案是空的：${emptyMeta.join(', ')}`);
      if (wrongLang.length) {
        throw new Error(`${label}: 中文 locale 下的文案写成了英文：${wrongLang.join(', ')}`
          + ' —— Apple 不会拒，但中文用户搜不到这条线');
      }
      if (redlineHits.length) {
        throw new Error(`${label}: 商店文案命中 Guideline 2.3.7 免费额度红线：${redlineHits.join('; ')}`);
      }
      if (emptyMarketing.length) {
        console.log(`  ⚠ ${label}: 这些 locale 的 marketingUrl 为空（建议跑 asc.js aso 补齐）：${emptyMarketing.join(', ')}`);
      }

      // subtitle 是 app 级的（appInfo，不分平台），30 字符、权重仅次于 name。
      // 中国版曾经一直空着 —— 空着不报错，只是白扔一个高权重索引位。
      const infos = await api('GET', `/apps/${app.id}/appInfos?limit=10&fields[appInfos]=appStoreState`);
      const editable = (infos.data || []).filter((x) => x.attributes.appStoreState !== 'READY_FOR_SALE');
      const noSub = [];
      for (const inf of editable) {
        const iLocs = await api('GET', `/appInfos/${inf.id}/appInfoLocalizations?limit=20`
          + '&fields[appInfoLocalizations]=locale,subtitle');
        for (const L of iLocs.data) {
          if (!String(L.attributes.subtitle || '').trim()) noSub.push(L.attributes.locale);
        }
      }
      if (noSub.length) throw new Error(`${label}: 这些 locale 的副标题是空的：${noSub.join(', ')}`);

      console.log(`  ${label} · build ${b.data.attributes.version} · 截图 ${shots} 张`);
      targets.push({ appId: app.id, appName: app.attributes.name, versionId: v.id, platform: plat, label });
    }
  }

  // 首次内购/订阅漏挂门禁（BEL-519 / BEL-522，2026-12-26）：
  // 任何待提审 app 若仍有 READY_TO_SUBMIT 的首次 IAP/订阅，默认直接阻断裸提，
  // 除非加 --attach-pending-iaps 自动附带挂载或显式 --allow-unattached-iaps 豁免。
  const billingByAppId = new Map();
  for (const appId of new Set(targets.map((t) => t.appId))) {
    billingByAppId.set(appId, await fetchAppBillingState(api, appId));
  }
  const { attachmentsByTargetKey, warnings: billingWarnings } = planBillingGate({
    targets,
    billingByAppId,
    attachPendingIaps,
    allowUnattachedIaps,
  });
  for (const w of billingWarnings) console.log(`\x1b[33m  ${w}\x1b[0m`);
  for (const t of targets) {
    const extra = attachmentsByTargetKey.get(targetKey(t)) || [];
    if (extra.length) {
      console.log(`  + ${t.label} 将附带挂载 ${extra.length} 项内购/订阅：${extra.map((x) => `${x.kind}:${x.label}`).join(', ')}`);
    }
  }

  // 发版全矩阵回归门禁（pstack /correct，2026-12-19）：四条对外入口共享同一份收据校验。
  assertReleaseMatrixReceipt({
    version,
    tag: opt('--tag') || `v${version}`,
    receiptPath: opt('--receipt'),
    cwd: opt('--worktree') || ROOT,
    allowWaiver: argv.includes('--allow-matrix-waiver'),
    dryRun: !apply,
    what: 'App Store 提审',
  });

  console.log('\n  [预检提醒] 提审切勿勾选 Reset iOS Summary Rating（避免清零已积累评分权重）。');
  if (!apply) { console.log(`\n共 ${targets.length} 条线待提交。确认无误后加 --apply`); return; }

  for (const t of targets) {
    // ① 建提交 —— 但先找有没有现成的空壳可以复用。
    //
    // reviewSubmissions **不允许 DELETE**（只有 CREATE/GET/UPDATE）。所以一旦②失败，
    // 那个 READY_FOR_REVIEW 的空提交就永久留在账号里；再跑一次又新建一个，越堆越多。
    const subsAll = (await api('GET', `/apps/${t.appId}/reviewSubmissions?limit=20`
      + '&fields[reviewSubmissions]=state,platform')).data
      .filter((r) => r.attributes.platform === t.platform);
    const open = subsAll.filter((r) => r.attributes.state === 'READY_FOR_REVIEW');
    let sub = null;
    let attached = false;
    // ①' 被拒后的重提（2026-09-18）：那次提交还在 UNRESOLVED_ISSUES，版本已经挂在它的条目里。
    // 这时 POST 新提交会被拒（同平台只能有一个开着的），正确动作是复用它、跳过②、直接 ③ 递出去。
    for (const cand of subsAll.filter((r) => ['UNRESOLVED_ISSUES', 'READY_FOR_REVIEW'].includes(r.attributes.state))) {
      const items = await api('GET', `/reviewSubmissions/${cand.id}/items?limit=10&include=appStoreVersion`);
      const hit = (items.data || []).some((it) => it.relationships && it.relationships.appStoreVersion
        && it.relationships.appStoreVersion.data && it.relationships.appStoreVersion.data.id === t.versionId);
      if (hit) {
        sub = cand; attached = true;
        console.log(`    （复用${cand.attributes.state === 'UNRESOLVED_ISSUES' ? '被拒的' : '还没递出去的'}那次提交 ${cand.id.slice(0, 8)}，版本已在其条目里）`);
        // 被拒的条目要先标 resolved，否则 ③ 回 409「appStoreVersions … is not in valid state」——
        // 与 whatsNew 为空时同一句话，但这次的真因是条目还是 REJECTED（2026-09-18 当场撞到）。
        for (const it of items.data) {
          if (it.attributes && it.attributes.state === 'REJECTED' && it.relationships.appStoreVersion.data.id === t.versionId) {
            await api('PATCH', `/reviewSubmissionItems/${it.id}`, {
              data: { type: 'reviewSubmissionItems', id: it.id, attributes: { resolved: true } },
            });
            // reviewSubmissionItems 不允许 GET_INSTANCE（只有 CREATE/DELETE/UPDATE）—— 回读走提交的 items 列表。
            // fields 里不能带 resolved（2026-09-28 实测：PARAMETER_ERROR「'resolved' is not a valid
            // field name」），PATCH 明明成功了、回读却 400 把整次提审打死 —— 只回读 state。
            const again = await api('GET', `/reviewSubmissions/${cand.id}/items?limit=10&fields[reviewSubmissionItems]=state`);
            const me = (again.data || []).find((x) => x.id === it.id);
            console.log(`    （条目标 resolved → state=${me && me.attributes.state}）`);
          }
        }
        break;
      }
    }
    for (const cand of sub ? [] : open) {
      const items = await api('GET', `/reviewSubmissions/${cand.id}/items?limit=5`);
      if (!items.data.length) { sub = cand; console.log(`    （复用空提交 ${cand.id.slice(0, 8)}）`); break; }
    }
    if (!sub) {
      sub = (await api('POST', '/reviewSubmissions', {
        data: { type: 'reviewSubmissions', attributes: { platform: t.platform },
          relationships: { app: { data: { type: 'apps', id: t.appId } } } },
      })).data;
    }
    // ② 挂版本（被拒重提时已经挂着，跳过）
    if (!attached) await api('POST', '/reviewSubmissionItems', {
      data: { type: 'reviewSubmissionItems',
        relationships: { reviewSubmission: { data: { type: 'reviewSubmissions', id: sub.id } },
          appStoreVersion: { data: { type: 'appStoreVersions', id: t.versionId } } } },
    });
    // ②' 附带挂载首次内购/订阅与订阅组（幂等跳过已在当前提交中的 version ID）
    const extraItems = attachmentsByTargetKey.get(targetKey(t)) || [];
    if (extraItems.length) {
      const existing = await api('GET', `/reviewSubmissions/${sub.id}/items?limit=50&include=inAppPurchaseVersion,subscriptionVersion,subscriptionGroupVersion`);
      const alreadyIds = new Set((existing.included || []).map((x) => x.id));
      for (const bi of extraItems) {
        if (alreadyIds.has(bi.id)) continue;
        await api('POST', '/reviewSubmissionItems', {
          data: {
            type: 'reviewSubmissionItems',
            relationships: {
              reviewSubmission: { data: { type: 'reviewSubmissions', id: sub.id } },
              [bi.rel]: { data: { type: bi.type, id: bi.id } },
            },
          },
        });
        console.log(`    + 已挂载 ${bi.kind} ${bi.label} (${bi.id})`);
      }
    }
    // ③ 递出去
    await api('PATCH', `/reviewSubmissions/${sub.id}`, {
      data: { type: 'reviewSubmissions', id: sub.id, attributes: { submitted: true } },
    });
    // 回读。PATCH 成功不等于状态到位 —— 同 asc.js bind 那条规矩。
    const back = await api('GET', `/reviewSubmissions/${sub.id}?fields[reviewSubmissions]=state,submittedDate`);
    const backItems = await api('GET', `/reviewSubmissions/${sub.id}/items?limit=50&fields[reviewSubmissionItems]=state`);
    const gotItems = (backItems.data || []).filter((it) => !it.attributes || it.attributes.state !== 'REMOVED').length;
    const expectedMinItems = 1 + extraItems.length;
    if (gotItems < expectedMinItems) {
      throw new Error(`${t.label}: 提审回读条目数不足（实际 ${gotItems} < 预期 ${expectedMinItems}）`);
    }
    console.log(`  ✓ ${t.label} → ${back.data.attributes.state} (items=${gotItems})`);
  }
})().catch((e) => { console.error('\n✗ ' + ((e && e.message) || e)); process.exit(1); });
