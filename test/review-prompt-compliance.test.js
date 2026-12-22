// test/review-prompt-compliance.test.js — BEL-492 App Review 6 项自动预检中的机械守卫：
//   · Guideline 5.6.1：系统评分弹窗仅经 MTFeedback.noteValueMoment 在 First Win 后触发，
//     浏览器扩展禁自定义评分提示，Mac 直装 DMG 跳过 SKStoreReviewController；
//   · Guideline 2.3 / 2.3.7：商店文案写明系统版本要求（iOS 26 / macOS 26、iOS 18.4）且无免费额度泄漏；
//   · 提审脚本 asc-submit.js 守卫截图 COMPLETE 状态、残缺 6.7"/6.9" 覆盖集、FREE_CREDIT 与 Reset Summary Rating 提醒。
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function walkFiles(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'vendor' || ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(p, exts, out);
    else if (exts.some((e) => ent.name.endsWith(e))) out.push(p);
  }
  return out;
}

describe('App Review 预检守卫（BEL-492 · Guideline 5.6.1 / 2.3 / 2.3.7）', () => {
  test('SKStoreReviewController 仅存在于 app/native/review-bridge.swift，且 Mac 直装版跳过', () => {
    const swiftFiles = walkFiles(path.join(ROOT, 'app'), ['.swift'])
      .concat(walkFiles(path.join(ROOT, 'src'), ['.swift']));
    const hits = swiftFiles
      .filter((f) => /SKStoreReviewController/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(ROOT, f));
    eq(hits.join(','), 'app/native/review-bridge.swift', 'SKStoreReviewController 不应散落到多处');
    const bridge = read('app/native/review-bridge.swift');
    ok(/MTDistributionChannel.*direct.*return/s.test(bridge), 'Mac 直装 DMG 必须跳过系统评分弹窗');
  });

  test('JS 侧 request-review 仅存在于 extension/learn/feedback.js 的 noteValueMoment，且门槛 ≥3 次 / ≥2 天 / ≥90 天冷却', () => {
    const jsFiles = [
      ...walkFiles(path.join(ROOT, 'extension'), ['.js']),
      ...walkFiles(path.join(ROOT, 'app'), ['.js']),
      ...walkFiles(path.join(ROOT, 'src'), ['.js']),
    ];
    const postHits = jsFiles
      .filter((f) => /postMessage\(['"]request-review['"]\)/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(ROOT, f));
    eq(postHits.join(','), 'extension/learn/feedback.js', 'request-review 只能经 MTFeedback.noteValueMoment 发出');

    const fb = require(path.join(ROOT, 'extension/learn/feedback.js'));
    ok(fb.RATING_MIN_DONE >= 3, 'First Win 门槛须 ≥3 次成功收获');
    ok(fb.MIN_DAYS >= 2, 'First Win 门槛须跨 ≥2 个不同本地日');
    ok(fb.RATING_COOLDOWN_MS >= 90 * 24 * 3600 * 1000, '评分冷却须 ≥90 天');
  });

  test('四个收获时刻调用方均在成功/完成路径内触发，不在按钮点击或空白打开时抢弹', () => {
    const reviewSrc = read('src/shared/review.js');
    ok(/wasOpen && [\s\S]*doneThisRun >= MTFeedback\.RATING_MIN_DONE[\s\S]*noteValueMoment\('review'\)/.test(reviewSrc),
      'review.js 清空路径必须要求 wasOpen 且 doneThisRun >= RATING_MIN_DONE');
    const listenSrc = read('src/app/listen-model.js');
    ok(/Number\(s\.them\) > 0 && session\.tmOk && !failUp[\s\S]*noteValueMoment\('listen'\)/.test(listenSrc),
      'listen-model.js 必须要求有成功译文且无错误面');
    const handoffSrc = read('app/handoff.js');
    ok(/if \(m\.ok === true\)[\s\S]*noteValueMoment\('quick'\)/.test(handoffSrc),
      'handoff.js 只能在 m.ok === true 时计次');
    const mirrorSrc = read('app/vault-mirror.js');
    ok(/if \(out\.written > 0\)[\s\S]*noteValueMoment\('systrans'\)/.test(mirrorSrc),
      'vault-mirror.js 只能在 out.written > 0 时计次');
  });

  test('asc-submit.js 具备 6 项预检的核心机械拦网（COMPLETE 态、残缺 6.7"/6.9" 集、FREE_CREDIT、Reset Rating 提醒）', () => {
    const src = read('scripts/asc-submit.js');
    ok(/assetDeliveryState/.test(src) && /!== 'COMPLETE'/.test(src), 'asc-submit.js 必须校验截图 COMPLETE 状态');
    ok(/APP_IPHONE_6\[79\]/.test(src), 'asc-submit.js 必须拦截残缺高屏截图集覆盖 6.5" 全套图');
    ok(/RED\.FREE_CREDIT/.test(src), 'asc-submit.js 必须在线拦 Guideline 2.3.7 FREE_CREDIT 红线');
    ok(/Reset iOS Summary Rating/.test(src), 'asc-submit.js 必须打印不重置评分摘要提醒');
  });

  test('asc.js 支持 marketingUrl 自动对齐（含国际 .cc 与中国 .com）', () => {
    const src = read('scripts/asc.js');
    ok(/MARKETING_URL/.test(src) && /https:\/\/belliedmonkey\.cc/.test(src) && /https:\/\/belliedmonkey\.com/.test(src),
      'asc.js 必须登记双区 MARKETING_URL 并同步 marketingUrl');
  });

  test('商店文案诚实声明系统版本（全语种 iOS 26 / macOS 26，iOS 专属段含 18.4）', () => {
    const asoIos = read('store-assets/aso-ios.md');
    const descs = [...asoIos.matchAll(/^##\s+(国际版|中国版)\s*·\s*([A-Za-z-]+)\s*·\s*description\s*\n\n```\n([\s\S]*?)\n```/gm)];
    ok(descs.length >= 17, `应含 17 组（含新增 es-MX），实得 ${descs.length}`);
    for (const m of descs) {
      ok(/iOS 26/.test(m[3]) && /macOS 26/.test(m[3]), `${m[1]}·${m[2]} 缺 iOS 26 / macOS 26 声明`);
      ok(/18\.4/.test(m[3]), `${m[1]}·${m[2]} 缺 iOS 18.4 声明`);
    }
  });
});
