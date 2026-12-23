// test/app-firstrun.test.js — App 首屏三段式（2026-10-01，#532）。
//
// 六条红线的**可机检版**；判据原文在 `design/firstrun-3step/firstrun-spec.html`。
// 这份门**故意写在实现之前**：它现在就该红，代码再追上来（仓库规矩：能变成门禁的
// 就别留在清单里）。为什么不用 DOM：`npm test` 没有 jsdom（domain-design §10），
// 所以 R1/R2/R6 打的是**结构**，R3 打的是**纯函数真值表**，R4/R5 打的是**源码与文案**。
//
// 六条红线：
//   R1 未登录首屏只有登录（无设置、无功能入口、无复习入口）
//   R2 屏序可达，且屏 2（资源包）无跳过、屏 3（引导）有跳过
//   R3 就绪判据 = 引擎 + 识别语言包 + 朗读包 + 基础组件（不含扩展），32 组布尔组合逐一断言
//   R4 两个 flavor 逐条同构（首屏模块不读 flavor）
//   R5 旧承诺防复活（App 侧文案不得再出现「不登录也能…」一类）
//   R6 每屏至多一个填色按钮
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq, loadSrc, rejects, tick } = require('./harness');
const cfg = require('../build/telemetry.config.js');
const { bootApp } = require('./lib/app-boot');

const ROOT = path.join(__dirname, '..');
const SHELL = 'src/app/AppShell.jsx';
const SETTINGS = 'src/app/settings-view.jsx';
const FIRST = 'src/app/firstrun.js';
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// 把 JSX 里 `id="x"` 所在的那个顶层 <section> … </section> 整段切出来
// （AppShell 的每屏就是一个顶层 section，内部没有嵌套 section）。
function section(src, id) {
  const i = src.indexOf(`id="${id}"`);
  if (i < 0) return null;
  const start = src.lastIndexOf('<section', i);
  if (start < 0) return null;
  let depth = 0;
  for (let j = start; j < src.length; j++) {
    if (src.startsWith('<section', j)) { depth++; j += 7; continue; }
    if (src.startsWith('</section>', j)) { depth--; j += 9; if (depth === 0) return src.slice(start, j); }
  }
  return null;
}
const buttonIds = (seg) => [...seg.matchAll(/<button[^>]*\sid="([^"]+)"/g)].map((m) => m[1]);
function classOf(seg, id) {
  const m = seg.match(new RegExp(`<button[^>]*\\sid="${id}"[^>]*className="([^"]*)"`));
  return m ? m[1] : '';
}
// 「填色按钮」= 没有 secondary / link / icon / provider 这些次要或系统样式类的按钮。
// 表内的提交按钮（邮箱/验证码那两步）不算 —— 那两步是登录流程内部，展开时才可见。
const filled = (seg) => {
  const outsideForms = seg.replace(/<form[\s\S]*?<\/form>/g, '');
  return buttonIds(outsideForms).filter((id) => !/(secondary|link|icon|provider)/.test(classOf(outsideForms, id)));
};

function listFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out;
}

// 去掉注释再扫源码：注释里写着「不看 flavor」这类说明，把说明当成违规会误伤
// （src-boundaries.test.js 同样先 stripComments 再判）。
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('App 首屏三段式 —— 六条红线（#532）', () => {
  const shell = read(SHELL);
  const signedOut = section(shell, 'signed-out');
  const packs = section(shell, 'firstrun-packs');

  test('R1 · 未登录首屏只有登录', () => {
    ok(signedOut, '找不到 #signed-out 段 —— 屏 1 的容器没了？');
    eq([...signedOut.matchAll(/className="mode"/g)].length, 0,
      '未登录首屏出现了功能入口（.mode）—— 这一屏只许有登录');
    ok(!/id="gear2"/.test(signedOut), '未登录首屏出现了「设置」入口（gear2）');
    ok(!/id="signed-out-review"/.test(signedOut), '未登录首屏出现了复习入口');
    // 允许的只有**登录这一件事**的元素：Apple / Google / 邮箱那一步，以及邮箱表单
    // 展开后的两步（验证码、密码），它们都是登录流程内部。
    const allowed = new Set(['btn-apple', 'btn-google', 'btn-signin', 'xb-check',
      'send', 'verify', 'resend', 'back', 'app-pw-login', 'app-pw-back', 'app-use-pw',
      // BEL-272：Apple 原生失败卡上的两个出口，仍是登录流程内部（默认 hidden）。
      'btn-apple-retry', 'btn-apple-other']);
    const extra = buttonIds(signedOut).filter((x) => !allowed.has(x));
    deepEq(extra, [], '未登录首屏出现了登录以外的可点元素');
  });

  test('R2 · 屏序可达；屏 2 常态无跳过，BEL-269 只在失败态给备用出口；屏 3 有跳过', () => {
    ok(packs, '找不到 #firstrun-packs 段 —— 屏 2（资源包）还没实现');
    // BEL-269：失败态多一个「稍后补包，先进入」。它必须是默认隐藏的 link（不是填色
    // 按钮），且屏 2 仍不许有别的跳过/稍后出口 —— 硬门只在「两次都失败」后放行。
    const skipBtn = (packs.match(/<button[^>]*\sid="packs-skip"[^>]*>/) || [''])[0];
    ok(skipBtn, '屏 2 缺 BEL-269 的 #packs-skip 备用出口');
    ok(/\bhidden\b/.test(skipBtn), '#packs-skip 默认必须 hidden —— 成功路径不许有跳过');
    ok(/className="link"/.test(skipBtn), '#packs-skip 必须是 link —— 屏 2 仍只能有一个填色按钮');
    ok(!/(先跳过|稍后再说|先用着|稍后再下)/i.test(packs),
      '屏 2 出现常态跳过/稍后一类出口 —— 它仍是硬门（BEL-269 只允许失败态 #packs-skip）');
    ok(!/id="(?!packs-skip")[^"]*skip/i.test(packs), '屏 2 出现其他带 skip 的控件 id');
    ok(/id="ob-skip"/.test(shell), '屏 3（引导）没有跳过出口 —— 它是软门，必须能跳');
  });

  test('R3 · 就绪判据 = 引擎 + 识别包 + 朗读包 + 基础组件（不含扩展）', () => {
    ok(fs.existsSync(path.join(ROOT, FIRST)), `${FIRST} 还不存在 —— 这一步就是它要红的理由`);
    const src = read(FIRST);
    ok(/export function readyInputs/.test(src), 'firstrun.js 缺 readyInputs()');
    ok(/export function isReady/.test(src), 'firstrun.js 缺 isReady()');
    ok(/export function step/.test(src), 'firstrun.js 缺 step()');
    ok(!/extBanner|EXT_DONE|browserSideOk|extState|extObSeen/.test(stripComments(src)),
      'firstrun.js 读了扩展状态 —— 就绪判据不含扩展（#485 口径）');
    const FR = loadSrc(FIRST, 'FirstRun').FirstRun;
    deepEq(FR.readyInputs().slice().sort(), ['asrPack', 'basePack', 'engine', 'loggedIn', 'ttsPack'].sort(),
      '就绪判据的可观测输入不是那五个（2026-10-11 改稿 F 起含基础组件）');
    let n = 0;
    for (const a of [false, true]) for (const b of [false, true]) for (const c of [false, true]) for (const d of [false, true]) for (const e of [false, true]) {
      const s = { loggedIn: a, engine: b, asrPack: c, ttsPack: d, basePack: e };
      eq(FR.isReady(s), a && b && c && d && e, `组合判错：${JSON.stringify(s)}`);
      n++;
    }
    eq(n, 32, '断言的组合数不是 32');
  });

  test('R3b · step() 的判定顺序', () => {
    const FR = loadSrc(FIRST, 'FirstRun').FirstRun;
    const base = { loggedIn: true, engine: true, asrPack: true, ttsPack: true, basePack: true, onboardingSeen: true };
    eq(FR.step({ ...base, loggedIn: false }), 'login', '未登录 ⇒ 屏 1');
    eq(FR.step({ ...base, engine: false }), 'home', '引擎可解析**不参与屏序** —— 包齐 ⇒ 首页（引擎在那里用「设置」修）');
    eq(FR.step({ ...base, engine: false, asrPack: false }), 'packs',
      '引擎不可解析也不许跳过屏 2 的硬门（2026-10-01 模拟器实测的死角：判到屏 1 时实际露出首页，两个包一个没下）');
    eq(FR.step({ ...base, asrPack: false }), 'packs', '缺识别包 ⇒ 屏 2');
    eq(FR.step({ ...base, ttsPack: false }), 'packs', '缺朗读包 ⇒ 屏 2');
    eq(FR.step({ ...base, basePack: false }), 'packs', '缺基础组件（语种识别 + 人声检测）⇒ 屏 2');
    eq(FR.step({ ...base, onboardingSeen: false }), 'home',
      '2026-10-03 裁定：引导屏撤了 —— 就绪就落首页（那不是「跳过」，是这一档没了）');
    eq(FR.step(base), 'home', '全就绪 ⇒ 直进首页');
  });

  test('R2c · 领取额度与首屏判定**并行**：判定前启动、状态行前 await（2026-10-02 改序）', () => {
    // 2026-10-01 原判据：`await autoClaimGrant()` 排在 `await paintFirstRun(session)` 之前 ——
    // 理由是「额度令牌晚一步落地 ⇒ 引擎那格 false」。2026-10-02 真机反馈推翻了那个形状：
    // 那次网络往返把**揭屏**拖住了 1–2 秒，首页当了替身（现象见 R2d）。
    // 而理由本身已经被接走：`step()` 不看引擎（R3b），`isReady()` 全仓没有生产调用方，
    // 首页状态由 `paintEngineStatus()` 在领取落地后重画（test/home-engine.test.js）。
    // 改序后要守的是**两件事**，缺一不可：
    //   ① 领取在判定之前**启动**（不能挪到判定之后 —— 冷启动那一帧里它得跑得到）；
    //   ② 引擎状态行在领取**落地之后**画（否则「登录后仍显示翻译引擎未配置」从另一边回来）。
    const model = stripComments(read('src/app/shell-model.js'));
    const show = model.slice(model.indexOf('async function show('));
    const claim = show.indexOf('autoClaimGrant()');
    const paint = show.indexOf('await paintFirstRun(session)');
    const status = show.indexOf('await paintEngineStatus()');
    ok(claim > -1, 'show() 里找不到 autoClaimGrant() —— 领取不在登录汇合点上了');
    ok(paint > -1 && status > -1, 'show() 里找不到首屏判定或引擎状态行');
    ok(claim < paint, '领取没有排在首屏判定**之前启动** —— 它会挡揭屏，或被冷启动那一帧漏掉');
    ok(paint < status, '引擎状态行排在首屏判定之前 —— 顺序乱了');
    ok(/await claimP\b/.test(show.slice(paint, status)),
      '引擎状态行之前没有 await 领取的落地 —— 令牌晚一步落地，状态会读成「引擎不通」');
  });

  test('R2d · 判定期间不许先露出首页（2026-10-02 真机：登录后先闪一下首页，1–2 秒后才跳屏 2）', () => {
    // 真机现象：登录后第一个画面不是屏 2（资源包），而是**首页**停了 1–2 秒，然后才跳过去。
    // 根因是揭屏顺序 —— 旧代码在判定之前就 `$('signed-in').hidden = !session`（露首页），
    // 判定要等两个设备包探完 + 那次额度领取的网络往返。这一条钉住「判定之前两个内容面都不露」。
    const model = stripComments(read('src/app/shell-model.js'));
    const show = model.slice(model.indexOf('async function show('));
    const paint = show.indexOf('await paintFirstRun(session)');
    ok(paint > -1, 'show() 里找不到 `await paintFirstRun(session)`');
    const before = show.slice(0, paint);
    ok(/hideAllSections\(document\)/.test(before) || /\$\('signed-in'\)\.hidden = true/.test(before),
      '首屏判定之前没有把 #signed-in 藏起来 —— 登录后先看到首页，1–2 秒后才跳屏 2');
    ok(!/\$\('signed-in'\)\.hidden = false|showOnlySection\([^)]*'signed-in'/.test(before),
      '首屏判定之前就把首页露出来了 —— 那 1–2 秒的替身就是它');
    const after = show.slice(paint);
    ok(/showOnlySection\(document,\s*'signed-in'\)|\$\('signed-in'\)\.hidden = false/.test(after),
      '判定完成后没有把首页露出来（非 packs 时）—— 判定完就没人露首页了');
    ok(/firstRunScreen !== 'packs'/.test(after),
      '露首页没有以「判定结果不是 packs」为条件 —— 会把屏 2 盖掉');
  });

  test('R2e · 每次判定都从「还没定」开始（firstRunScreen 先清空）', () => {
    // show() 靠 `firstRunScreen !== 'packs'` 决定判完之后露不露首页。留上一次的 'packs'
    // 会在这次判定失败（元素不在 / 提前 return）时把首页一直藏着 —— 那是「空白一屏」的病。
    const model = stripComments(read('src/app/shell-model.js'));
    const fn = model.slice(model.indexOf('async function paintFirstRun'));
    ok(/firstRunScreen = ''/.test(fn.slice(0, 500)),
      'paintFirstRun 没把 firstRunScreen 清空 —— 上一次的 packs 会让首页一直藏着');
  });

  test('R2g · 包屏是多选语言列表（改稿 F，2026-10-11；build 78 的空框不再走下拉）', () => {
    // 2026-10-04 build 78：`paintFirstRun` 里 `firstRunLocales(s)` 的 `s` 不在作用域，
    // ReferenceError 被吞掉，两个下拉只剩空框。2026-10-11 改稿 F 把那一对下拉换成多选，
    // 这条守住的是同一类事故的新形状：判定函数本身不许再裸传 `s`，默认勾选必须读到系统语言。
    const model = stripComments(read('src/app/shell-model.js'));
    const fn = model.slice(model.indexOf('async function paintFirstRun'),
                           model.indexOf('async function loadPackSelection'));
    ok(fn.length > 200, '切不出 paintFirstRun 的函数体 —— 函数名变了？');
    ok(!/firstRunLocales\(\s*s\s*\)/.test(fn),
      'paintFirstRun 里 firstRunLocales 又传了未声明的 s —— ReferenceError 会被静默吞掉（build 78）');
    ok(!/defaults\[0\]/.test(fn) && !/defaults\[1\]/.test(fn),
      'paintFirstRun 又把集合当 [我的,对方的] 槽位默认（#564）');
    ok(/getUILanguage\(\)/.test(fn),
      '默认勾选没有读系统语言（getUILanguage）');
    ok(/defaultLangSelection\(/.test(model), '多选默认没有走 defaultLangSelection');
    ok(/data-pack-lang/.test(model), '语言行没有 data-pack-lang —— 多选画不出来');
    ok(/kind: 'base'/.test(model), '没有基础组件那一行');
    ok(/needsCellularConfirm\(/.test(model), '蜂窝网络没有先问再下');
    const shellSrc = read(SHELL);
    ok(/id="packs-body"/.test(shellSrc), 'AppShell 里缺 #packs-body');
    ok(/id="packs-go"/.test(shellSrc), 'AppShell 里缺 #packs-go');
    ok(/id="packs-cellular"/.test(shellSrc), 'AppShell 里缺蜂窝确认层');
    ok(/id="packs-cell-wait"/.test(shellSrc) && /id="packs-cell-go"/.test(shellSrc),
      '蜂窝确认缺「等连上 Wi-Fi」或「用蜂窝下载」');
    ok(/type="hidden" id="packs-my-lang"/.test(shellSrc), '听译那一对的隐藏镜像没了');
    ok(!/<select[^>]*\sid="packs-my-lang"/.test(shellSrc), '包屏又变回「我的语言」下拉');
  });

  // N24v2 D-02：下载中总进度结构（用户 TF「看不到下载进度」）
  test('D-02 · 下载中总进度：细条宿主 + CTA 百分比 + 下载态藏限额 + 进度详情', () => {
    const model = stripComments(read('src/app/shell-model.js'));
    const shellSrc = read(SHELL);
    ok(/id="packs-dl-progress"/.test(shellSrc), 'AppShell 缺 #packs-dl-progress 总进度宿主');
    ok(/function paintDlProgress\(/.test(model), '缺 paintDlProgress');
    ok(/function dlAggregate\(/.test(model) || /aggregatePackProgress\(/.test(model),
      '缺总进度聚合（dlAggregate / aggregatePackProgress）');
    ok(/firstrun_packs_busy_pct/.test(model) && /下载中 \{n\}%/.test(model),
      'CTA 下载中未带 {n}%（D-02 文案）');
    ok(/firstrun_packs_progress_pct/.test(model), '总进度缺 xx% · 约 MB 文案键');
    ok(/firstrun_packs_details_progress/.test(model) && /进度详情/.test(model),
      '下载态详情未改「进度详情」');
    ok(!/packs-quota-mini/.test(model) && !/packs-quota-mini/.test(shellSrc),
      'BEL-451 去 Apple SA 后不再展示 5 语系统名额条（packs-quota-mini）');
    ok(/firstrun_packs_retry/.test(model) && /重试/.test(model),
      '失败后 CTA 没有「重试」口径');
    ok(/packPhase === 'downloading'/.test(model) && /disabled: locked/.test(model),
      '下载中锁勾选丢了');
    ok(/firstrun_packs_dl_title/.test(model) && /正在下载/.test(model), '下载标题锁文丢了');
    ok(/firstrun_packs_dl_lede/.test(model) && /可以切到后台，下完再回来/.test(model),
      '下载 lede 锁文丢了');
  });

  // N24v2 D-03：下载齐态自动进首页/回来源
  test('D-03 · 齐态自动 dismiss：首启→首页；设置→closePackManager；无进入实时听译挡路', () => {
    const model = stripComments(read('src/app/shell-model.js'));
    ok(/async function dismissPacksAfterDone\(/.test(model), '缺 dismissPacksAfterDone');
    const i = model.indexOf('async function runFirstRunPacks');
    ok(i > 0, '找不到 runFirstRunPacks');
    const run = model.slice(i, model.indexOf('async function enterListen', i));
    ok(/await dismissPacksAfterDone\(\)/.test(run), '成功路径未调 dismissPacksAfterDone');
    ok(!/AppListen\.open/.test(run), '成功路径不应 AppListen.open');
    ok(/writePacksDone\(\)/.test(run), '成功路径仍须 writePacksDone');
    const d = model.slice(model.indexOf('async function dismissPacksAfterDone'), model.indexOf('async function runFirstRunPacks'));
    ok(/packsManage/.test(d) && /closePackManager\(\)/.test(d), 'packsManage 路径未走 closePackManager');
    ok(!/AppListen\.open/.test(d), 'dismiss 不得开听译');
    ok(!/trackIntent\('listen'\)/.test(d), '自动进首页不得 trackIntent(listen)');
    const paint = model.slice(model.indexOf('function paintPackChrome'), model.indexOf('function statusText'));
    ok(/packPhase === 'done'[\s\S]{0,160}go\.hidden\s*=\s*true/.test(paint),
      '齐态未隐藏 #packs-go');
    ok(!/firstrun_packs_enter/.test(paint), 'paint 齐态仍引用 firstrun_packs_enter');
    ok(!/进入实时听译/.test(paint), 'paint 齐态仍设「进入实时听译」主 CTA');
    const goFn = model.slice(model.indexOf('async function onPacksGo'), model.indexOf('function onCellWait'));
    ok(/packPhase === 'done'[\s\S]{0,120}dismissPacksAfterDone/.test(goFn),
      'onPacksGo 齐态未走 dismissPacksAfterDone');
    ok(!/packPhase === 'done'[\s\S]{0,80}enterListen/.test(goFn),
      'onPacksGo 齐态不得 enterListen');
    ok(/下载中 \{n\}%/.test(model), 'D-02 CTA 锁「下载中 {n}%」丢了');
  });

  test('R2h · 语言对不再对调：默认按槽位算 + 「下载并继续」把当前一对落盘（#564）', () => {
    // 2026-10-04 晚真机（15 Pro / 82）：用户选「我=中文、对方=ไทย」，点下载后跳成「我=ไทย、
    // 对方=English」。两个成因：① 选「默认值」不触发 change ⇒ listenMyLang 一直空；
    // ② 重画把集合 firstRunLocales() 的 ['th'] 当 defaults[0] 填进「我的」。
    // R2g 已钉住 ① 之后的槽位默认；这条钉 ② 之外的另一半 —— 下载时必须把显示的一对落盘，
    // 显示/存储/下载三者锁死，重画不可能再跳。
    const model = stripComments(read('src/app/shell-model.js'));
    const i = model.indexOf('async function runFirstRunPacks');
    ok(i > 0, '找不到 runFirstRunPacks');
    const fn = model.slice(i, model.indexOf('\n  }', i));
    const persist = fn.slice(0, fn.indexOf('paintFirstRun'));   // 必须在重画**之前**落盘
    ok(/listenMyLang:\s*langPair\[0\]/.test(persist) && /listenOtherLang:\s*langPair\[1\]/.test(persist),
      '「下载并继续」没有先把 langPair 落到 listenMyLang/listenOtherLang —— 重画会按「未设置」重算，语言对会跳（#564）');
  });

  test('R2f · 首屏不再给选项；默认「听」；网页翻译入口只在设置页（#547，2026-10-02 用户裁定）', () => {
    const shell = read(SHELL);
    for (const id of ['ob-webonly', 'ob-webonly-text', 'ob-intent-listen', 'ob-intent-both', 'ob-engines']) {
      ok(!new RegExp(`id="${id}"`).test(shell), `AppShell 里还有 #${id} —— 首屏不该再给选项/模型清单`);
    }
    const model = stripComments(read('src/app/shell-model.js'));
    for (const id of ['ob-webonly', 'ob-intent-listen', 'ob-intent-both', 'ob-engines']) {
      ok(!new RegExp(`\\$\\('${id}'\\)`).test(model), `shell-model 还在引 #${id}`);
    }
    ok(/obIntentRecorded[\s\S]{0,80}trackIntent\('listen'\)/.test(model),
      '落首页时没有记默认意图 listen —— 首页的扩展横幅就不会让路');
    ok(!/\.concat\(\['firstuse', 'ext'\]\)/.test(model),
      "OB 里还有 'ext' —— 网页翻译配置引导应只在设置页");
    ok(!/obEngineChips/.test(model), 'obEngineChips 还留着 —— 首屏不再有模型清单');
    ok(/id="webext-setup"/.test(read(SETTINGS)), '设置页没有 #webext-setup —— 网页翻译配置入口不见了');
    ok(/webext-setup'\)\.addEventListener\('click', \(\) => openExternal\(withUtm\(setupPageUrl\(\), 'webext_setup'\)\)\)/.test(model),
      '设置页那个入口没接到 setupPageUrl+UTM —— 点了不会打开设置页');
  });

  test('R1c · 系统翻译横幅在首页永不出现（2026-10-01 裁定：引导只放设置页）', () => {
    // 原来这条钉的是「屏 1 / 屏 2 在场上时横幅让位」；裁定之后更强：**首页根本不出现**。
    // 设置页那一块（settings-view.jsx 的 #g-systrans）不受影响 —— 判据只针对首页横幅。
    const banner = stripComments(read('app/sys-banner.js'));
    ok(/async function decide\(opts\)/.test(banner), 'sys-banner.js 里找不到 decide()');
    const body = banner.slice(banner.indexOf('async function decide(opts)'));
    ok(/return 'none'/.test(body.slice(0, 600)), "decide() 不再无条件返回 'none' —— 首页横幅会回来");
  });

  test('R3d · 屏 2 的下载：引擎要显式传、系统包要有上限', () => {
    // 2026-10-01 实测两个坑（P2 卡住 15 分钟、无错误、容器里没有 mt-speech）：
    //  ① 只靠 configure() 不把引擎传进 ensureDeviceReady ⇒ deviceStatus 判 device=false ⇒
    //     它以 `{ok:true, skipped:true}` **立刻返回**，看着像成功、其实一个字节都没下；
    //  ② 系统语音包 NativeSpeech.ensureAssets('stt') 只等原生事件、**没有上限** ⇒ 系统那边
    //     不回来就永远挂住（模拟器下不完系统识别包）。
    const model = stripComments(read('src/app/shell-model.js'));
    ok(/ensureDeviceReady\(\s*onProg\s*,\s*DEVICE_TTS_ENGINE\b/.test(model),
      'ensureDeviceReady 没显式传引擎 —— 设置页与听译都传，只靠 configure() 会让它 skipped 返回');
    const i = model.indexOf("ensureAssets('stt'");
    ok(i > -1, "shell-model.js 里找不到 NativeSpeech.ensureAssets('stt'");
    ok(/Promise\.race/.test(model.slice(Math.max(0, i - 700), i + 300)),
      '系统语音包下载没有 Promise.race 上限 —— 原生不回来就永远挂住');
    // ③ 返回值必须看：设置页那条链一直有 `if (!r.ok) … '离线模型下载失败'`，把返回值丢掉就变成
    //    静默失败（容器里没 mt-speech、屏上一句话也没有，然后还接着走下一条）。
    ok(/const r = await LearnTTS\.ensureDeviceReady\(/.test(model),
      'ensureDeviceReady 的返回值没接住 —— 失败会静默');
    ok(/mtTtsFailed/.test(model) && /tts_pack_failed/.test(model),
      'ensureDeviceReady 返回 ok:false 时没有具名失败（该用设置页同一条 tts_pack_failed）');
    // ④ 两个设备包按**设备引擎**探与下（2026-10-01 裁定：实时字幕/听译要用它 ⇒ 必选），
    //    不看当前默认选的是哪个引擎 —— 否则「登录即领额度」把 TTS 引擎写成 grant_speech 之后，
    //    deviceStatus 判 not_device、下载 skipped，而硬门仍要求设备包 ⇒ 屏 2 永远过不去。
    ok(/deviceStatus\(\s*DEVICE_TTS_ENGINE\b/.test(model),
      'probePacks 没把探测钉在设备引擎上 —— 额度到账后设备包会被判「不适用」，硬门永远过不去');
    // ⑤ 进度要画在那一行上（硬门 + 国内先失败再换备用 ⇒ 那几分钟不能静默）
    ok(/tts_pack_downloading/.test(model) && /tts_pack_fallback/.test(model),
      '朗读包下载没把进度/换地址画到行上 —— 硬门下用户只能看着「正在下载…」等');
  });

  test('R3c · 降级只开一个口（该语种不支持识别 ⇒ 只下朗读包）', () => {
    const FR = loadSrc(FIRST, 'FirstRun').FirstRun;
    ok(typeof FR.degradeAllowed === 'function', 'firstrun.js 缺 degradeAllowed(reason)');
    eq(FR.degradeAllowed('asrUnsupported'), true, '该语种不支持识别时应当允许降级');
    for (const r of ['offline', 'cellular', 'noSpace', 'unknown', '']) {
      eq(FR.degradeAllowed(r), false, `「${r}」不该被允许绕过屏 2`);
    }
  });

  test('R4 · 两 flavor 逐条同构（首屏模块不读 flavor）', () => {
    const src = stripComments(read(FIRST));
    ok(!/\bflavor\b/i.test(src), 'firstrun.js 里出现 flavor 分支 —— 两版必须逐条同构');
    ok(!/Registry/.test(src), 'firstrun.js 引了 Registry —— 首屏判定应当是纯函数');
  });

  test('R5 · 旧承诺防复活（App 侧文案）', () => {
    // 两条一起用：
    //  ① 语言无关的那条 —— `app_local_note` 这个键存在的唯一理由就是那句「不登录也能完整
    //     使用」，所以它必须整条消失（12 语种一起）。按**键**判，不看语言，漏不掉。
    //  ② 中/英措辞扫描 —— 防的是「换个键把同一句话写回来」。局限如实写在这里：另 10 个
    //     语种的措辞它认不出来，所以 ① 才是主判据。
    const FORBIDDEN = [/不登[录入]也能完整/, /不登[录入]也能一直用/, /不登[录入]也(?:能|可)用/,
      /without signing in/i, /no account (?:is )?required/i];
    const keys = new Set();
    for (const f of listFiles(path.join(ROOT, 'src', 'app'))) {
      if (!/\.(js|jsx)$/.test(f)) continue;
      for (const m of read(path.relative(ROOT, f)).matchAll(/\b[tT]\('([a-z0-9_]+)'/g)) keys.add(m[1]);
    }
    ok(keys.size > 10, `只从 src/app 收集到 ${keys.size} 个文案键 —— 解析写错了？`);
    const offenders = [];
    const stillHasKey = [];
    for (const loc of fs.readdirSync(path.join(ROOT, 'extension', '_locales'))) {
      const m = JSON.parse(read(`extension/_locales/${loc}/messages.json`));
      if (m.app_local_note) stillHasKey.push(loc);
      for (const k of keys) {
        const v = (m[k] || {}).message || '';
        for (const re of FORBIDDEN) if (re.test(v)) offenders.push(`${loc}/${k}: ${v.slice(0, 50)}`);
      }
    }
    deepEq(stillHasKey, [], 'app_local_note 还在 —— 那个键存在的唯一理由就是「不登录也能完整使用」这句旧承诺');
    deepEq(offenders, [], 'App 侧文案里仍有「不登录也能…」一类旧承诺（该改的是这些键，不是删这句门）');
  });

  test('R1b · 首屏不许被别的 section 占满（Safari 横幅在屏 1/屏 2 让位）', () => {
    // 2026-10-01 模拟器实测抓到：全新安装的第一屏是「Safari 扩展还没打开」那张横幅
    // （三步教程 + 插图占满一屏），登录卡被挤到屏幕外。R1 当时只查了 #signed-out
    // **里面**，所以没拦住 —— 这一条把判据扩到「屏幕上」。
    ok(/const firstRunActive = !currentSession \|\| firstRunScreen === 'packs'/.test(read('src/app/shell-model.js')),
      'paintExtBanner 没有在首屏让位（未登录 / 屏 2 期间）—— 首屏会被那张横幅占满');
  });

  test('R2b · 出场顺序：冷启动先进屏 1（登录）；引导屏已撤（2026-10-03）', () => {
    // 2026-10-01 Release 实测抓到：全新安装出来的是**引导欢迎屏**，不是屏 1 ——
    // 启动路径里有一段「首次运行且未登录 ⇒ 直接显示 #onboard 并 return」的老捷径。
    // R2 只查了「段存在 / 屏 2 无跳过 / 屏 3 有跳过」，**没查顺序**，所以它漏了。
    //
    // 2026-10-03（用户裁定）：那一屏**整个撤了** —— 它只剩「开始设置 / 以后再设置」两个键、
    // 下面没有任何可设的东西（引擎随登录到账、两个包刚下完），登录屏那一版还会再问一次
    // 「登录，顺手领一份免费额度」+「扩展里也要登录一次」（用户已经登录过了）。
    // 所以这条现在的判据是：**谁都不许把 firstRunScreen 置成 onboarding、也不许开 #onboard**。
    const model = read('src/app/shell-model.js');
    ok(!/if \(!session && !seen && !obResume\)/.test(model),
      '启动路径里还有「首次运行未登录 ⇒ 直接显示引导」的老捷径 —— 屏 3 会抢在屏 1 前面');
    ok(!/firstRunScreen = 'onboarding'/.test(model),
      '还有一处把 firstRunScreen 置成 onboarding —— 引导屏应当已经撤了');
    ok(!/\$\('onboard'\)\.hidden = false/.test(model),
      '还有一处在开 #onboard —— 引导屏应当已经撤了');
  });

  test('R6 · 每屏至多一个填色按钮', () => {
    for (const [id, seg] of [['signed-out', signedOut], ['firstrun-packs', packs]]) {
      if (!seg) continue;
      const f = filled(seg);
      ok(f.length <= 1, `#${id} 有 ${f.length} 个填色按钮（${f.join(', ')}）`);
    }
  });

  // R7（2026-10-03 实测加）：降级的判据词表**必须与它真正读到的那一层一致**。
  //
  // 背景：`firstrun.js` 只允许一种绕过屏 2 的情形 —— 「这台设备的识别器不支持这个语种」
  // （「只下朗读包，继续」）。这条判据跨**三层**、词表各不同：
  //   桥 `app/native/speech-bridge.swift` 发 `stt-state {state:'unsupported', reason:'locale'|'os'}`
  //   → 包装器 `app/native-speech.js` 吃掉 state，规范化成 `{ok:false, reason, assets, locales}`
  //   → `shell-model.js` 只能读 `{ok, reason}`。
  // 当时的实现读 `r.reason === 'unsupported'`：桥不发、包装器也不给 ⇒ 恒 false，
  // 这条降级**一次都没触发过**（模拟器与「语种不支持」的设备永远卡在屏 2）。
  // 判据盯**三层各自的词表**，任何一层换词、或实现读错层，都会红。
  test('R7 · 降级判据读的是它真正拿到的那一层（不支持这个语种必须能触发）', () => {
    const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
    const model = strip(fs.readFileSync(path.join(ROOT, 'src/app/shell-model.js'), 'utf8'));
    const wrap = strip(fs.readFileSync(path.join(ROOT, 'app/native-speech.js'), 'utf8'));
    const bridge = strip(fs.readFileSync(path.join(ROOT, 'app/native/speech-bridge.swift'), 'utf8'));
    // 第一层：桥发 state + reason
    ok(/state": "unsupported"/.test(bridge) && /reason": "locale"/.test(bridge),
      '桥的词表变了（不再发 state:"unsupported" / reason:"locale"）—— 下面两层要跟着改');
    // 第二层：包装器把它规范化成 {ok:false, reason}
    ok(/ok: false, reason: msg\.reason/.test(wrap),
      '包装器不再把 state:"unsupported" 规范化成 {ok:false, reason} —— 判据要跟着改');
    // 第三层：实现只能读 {ok, reason}，且必须认 'locale'
    ok(/r\.ok === false && r\.reason === 'locale'/.test(model),
      "probePacks 没有按 {ok:false, reason:'locale'} 判降级 —— 这条路径会永远不触发（2026-10-03 真踩）");
    ok(!/reason === 'unsupported'/.test(model),
      "probePacks 在读 reason === 'unsupported' —— 桥与包装器都不发这个值");
    ok(!/r\.state === 'unsupported'/.test(model),
      'probePacks 在读 r.state —— 包装器把 state 吃掉了，这里读不到');
  });
});

describe('改稿 F / 改稿 G · 多选语言包与听译准备中（2026-10-11）', () => {
  const FR = loadSrc(FIRST, 'FirstRun').FirstRun;

  test('默认勾选 = 系统语言 + English（英文系统仅选 en，不再对非中文设备强塞中文包，BEL-439）', () => {
    deepEq(FR.defaultLangSelection('zh'), ['zh', 'en']);
    deepEq(FR.defaultLangSelection('zh-CN'), ['zh', 'en']);
    deepEq(FR.defaultLangSelection('zh-TW'), ['zh', 'en']);
    deepEq(FR.defaultLangSelection('th'), ['th', 'en']);
    deepEq(FR.defaultLangSelection('en'), ['en']);
    deepEq(FR.defaultLangSelection('en-US'), ['en']);
    deepEq(FR.defaultLangSelection('ja'), ['ja', 'en']);
    deepEq(FR.defaultLangSelection('de-DE'), ['de', 'en']);
  });

  test('BEL-471 v2：首启默认 0 MB 强制朗读包（苹果系统语音开箱即用）；仅用户显式勾选才带上 Kokoro / 泰语离线包', () => {
    eq(FR.kokoroChecked(['zh'], undefined), false, '默认不强制勾选 Kokoro 离线朗读包');
    eq(FR.kokoroChecked(['en'], undefined), false, '默认不强制勾选 Kokoro 离线朗读包');
    eq(FR.kokoroChecked(['zh'], true), true, '用户显式勾选且选中 zh 时带上 Kokoro');
    eq(FR.kokoroChecked(['en'], true), true, '用户显式勾选且选中 en 时带上 Kokoro');
    eq(FR.kokoroChecked(['th'], true), false, '未选 zh/en 时不带 Kokoro');
    eq(FR.kokoroChecked(['zh'], false), false, '用户明确关掉共用包时不带');
    deepEq(FR.ttsLangsFor(['th', 'zh'], false, undefined), []);
    deepEq(FR.ttsLangsFor(['th', 'zh'], false, true), ['zh']);
    deepEq(FR.ttsLangsFor(['th'], true, undefined), ['th']);
    deepEq(FR.ttsLangsFor(['zh', 'en'], false, true), ['zh', 'en']);
  });

  // BEL-226 / BEL-518：默认多语离线包（Pokka Mini）覆盖 11 门核心语种 + 泰语 Paradee-Thai；
  // 其余无设备包的语言（如 vi/hi/tr）仍不产出，有包语言才保留，防止以后有人加 catch-all。
  test('TTS 语言覆盖：没有设备包的语言不产出朗读包（vi/hi/tr，即便开了泰语/多语离线朗读）', () => {
    deepEq(FR.ttsLangsFor(['vi', 'hi', 'tr'], true, true), []);
  });

  test('TTS 语言覆盖：11 核语（含 ja/fr/de/ko）在显式勾选多语离线朗读时产出，未覆盖语言被滤除', () => {
    deepEq(FR.ttsLangsFor(['ja', 'zh', 'vi'], true, true), ['ja', 'zh']);
    deepEq(FR.ttsLangsFor(['ja', 'fr', 'de', 'ko'], false, true), ['ja', 'fr', 'de', 'ko']);
  });

  test('就绪含基础组件：语种识别和人声检测都要在；说话键不看朗读包', () => {
    const need = FR.firstRunNeed(['zh', 'en'], { thaiTts: false });
    eq(need.base, true);
    const missingBase = FR.readiness({ asr: { zh: true, en: true }, tts: { zh: true, en: true }, lid: true, vad: false }, need);
    eq(missingBase.basePack, false);
    eq(missingBase.ready, false);
    const ready = FR.readiness({ asr: { zh: true, en: true }, tts: { zh: true, en: true }, lid: true, vad: true }, need);
    eq(ready.ready, true);
    eq(ready.basePack, true);
    const side = FR.readiness({ asr: { zh: true }, tts: {}, lid: true, vad: true }, FR.sideNeed('zh'));
    eq(side.ready, true, '朗读包没下也不该拦住这一侧的说话键');
    const sideNoBase = FR.readiness({ asr: { zh: true }, tts: { zh: true }, lid: false, vad: true }, FR.sideNeed('zh'));
    eq(sideNoBase.ready, false, '基础组件缺一，这一侧就不能开口');
  });

  test('没就绪时不显示正在听 / 正在录，下完也不自动开始', () => {
    const blocked = FR.talkChrome({ sideReady: false, recording: true, phase: 'listening' });
    eq(blocked.showsListening, false);
    eq(blocked.showsRecording, false);
    eq(blocked.hint, 'preparing');
    eq(blocked.card, 'not-ready');
    eq(blocked.disabled, true);
    eq(blocked.autoStart, false);
    const live = FR.talkChrome({ sideReady: true, recording: true, phase: 'listening' });
    eq(live.showsListening, true);
    eq(live.showsRecording, true);
    eq(live.autoStart, false);
    const just = FR.talkChrome({ sideReady: true, recording: false, phase: 'idle', justReady: true });
    eq(just.card, 'ready-tap');
    eq(just.hint, 'tap');
    eq(just.showsListening, false);
    eq(just.autoStart, false);
  });

  test('只有明确的蜂窝网络才先问；等 Wi-Fi 不现在下', () => {
    eq(FR.needsCellularConfirm('cellular'), true);
    eq(FR.needsCellularConfirm('wifi'), false);
    eq(FR.needsCellularConfirm('unknown'), false);
    eq(FR.needsCellularConfirm(''), false);
    eq(FR.needsCellularConfirm(undefined), false);
    deepEq(FR.cellularPlan('cellular'), { download: true, waitWifi: false });
    deepEq(FR.cellularPlan('wait'), { download: false, waitWifi: true });
  });

  test('进度回调必须带得出名字；体积按设计稿收成约 N MB', () => {
    let threw = false;
    try { FR.nameProgress({}, ''); } catch (e) { threw = e && e.code === 'progress-name-required'; }
    eq(threw, true);
    eq(FR.nameProgress({ fraction: 0.4 }, '中文').name, '中文');
    eq(FR.nameProgress({ locale: 'th', fraction: 1 }, '基础组件').name, 'th');
    eq(FR.displayMb(146767700), 140);
    eq(FR.displayMb(105167496), 105);
    eq(FR.displayMb(40258386), 40);
  });

  test('固定四门展开，系统语言不在其中时插到最前', () => {
    const catalog = ['en', 'ja', 'ko', 'zh', 'fr', 'de', 'es', 'pt', 'it', 'ru', 'ar', 'th'];
    deepEq(FR.visibleLangs(catalog, 'zh').pinned, ['zh', 'en', 'th', 'ja']);
    deepEq(FR.visibleLangs(catalog, 'th').pinned, ['zh', 'en', 'th', 'ja']);
    deepEq(FR.visibleLangs(catalog, 'ko').pinned, ['ko', 'zh', 'en', 'th', 'ja']);
    eq(FR.visibleLangs(catalog, 'zh').rest.indexOf('ko') >= 0, true);
  });

  test('听译页：灰键在开麦之前返回，补包不自己 start', () => {
    const model = stripComments(read('src/app/listen-model.js'));
    const toggle = model.slice(model.indexOf('function pttToggle'), model.indexOf('function pttStop'));
    const guard = toggle.indexOf('if (!talkSideReady(side))');
    const already = toggle.indexOf('if (ptt) {');
    ok(guard > -1 && already > guard, '没就绪的拦截必须排在「已经在收音」之前，否则一点就进正在录');
    const warm = model.slice(model.indexOf('async function warmPacks'), model.indexOf('function pttToggle'));
    ok(!/\bstart\(/.test(warm) && !/pttBegin\(/.test(warm), '进页补包自己开了麦或自己开始收音');
    ok(/prep\.readyUntil = Date\.now\(\) \+ 4000/.test(warm), '下完没有「已就绪」那几秒');
    const now = model.slice(model.indexOf('function nowLabel'), model.indexOf('function ephemeralView'));
    ok(now.indexOf('pageChrome') >= 0 && now.indexOf('listen_not_ready') < now.indexOf("t('listen_listening'"),
      '状态卡在问过就绪之前就可能写出「正在听…」');
    ok(/if \(\(prep\.dlGen \|\| 0\) !== beforeGen\) \{\s*pttAbort\(\);/.test(model),
      '改语言若刚下完包，仍会自动回到收音');
    ok(/FirstRun\.talkChrome\(/.test(model), '听译页没有走首启那同一个 talkChrome');
  });

  test('识别包只认 assets===installed；ready:true 不算装好', () => {
    eq(FR.asrInstalled(null), false);
    eq(FR.asrInstalled({ ok: false, assets: 'installed' }), false);
    eq(FR.asrInstalled({ ok: true, assets: 'missing' }), false);
    eq(FR.asrInstalled({ ok: true, ready: true, assets: 'missing' }), false);
    eq(FR.asrInstalled({ ok: true, assets: 'installed' }), true);
    const one = FR.readiness(
      { asr: { ja: FR.asrInstalled({ ok: true, ready: true, assets: 'missing' }), zh: true }, tts: {}, lid: true, vad: true },
      { asrLangs: ['ja'], ttsLangs: [], base: false },
    );
    eq(one.asrPack, false, '日本語不该因为 ready:true 或中文已装好就被当成已就绪');
  });

  test('G1–G6：就绪侧单独开麦、没就绪不开麦、进页有胶囊、键跟收音', () => {
    const model = stripComments(read('src/app/listen-model.js'));
    const view = read('src/app/listen-view.jsx');
    const shell = stripComments(read('src/app/shell-model.js'));
    const pipe = model.slice(model.indexOf('async function beginPipeline'), model.indexOf('let startedAt'));
    // BEL-188 Q7：开麦前 return 只留给「这一轮下过包且这一侧没就绪」；side ready 必须继续开麦。
    const ready = pipe.search(/const sideReady = ptt \? talkSideReady\(ptt\.side\) : false;/);
    const guard = pipe.search(/if \(\(prep\.dlGen \|\| 0\) !== beforeGen && !sideReady\) \{\s*pttAbort\(\);\s*phase = 'idle';/);
    const open = pipe.indexOf('openSocket()');
    ok(ready > -1 && guard > ready, 'G4：beginPipeline 没有在 ensurePacksForPair 之后按 side ready 收窄开麦前的 return');
    ok(open > guard, 'G4：下过包且没就绪时 beginPipeline 仍会 openSocket');
    ok(!/micStart\(/.test(pipe.slice(guard, open > guard ? open : guard)), 'G4：下完到开麦之间还有 micStart');
    ok(/function sessionLocales\(\)/.test(model) && /const locales = sessionLocales\(\)/.test(model),
      'G1：openDevice 仍把两门语言都交给识别器');
    const sess = model.slice(model.indexOf('function sessionLocales'), model.indexOf('function openDevice'));
    ok(/prep\.assets\.asr\[code\]/.test(sess), 'G1：开麦的 locale 没有按这一门是否已装过滤');
    ok(/String\(why \|\| ''\) === 'assets'\) \{ halt\('socket', why\); return; \}/.test(model),
      'G1：assets 失败仍会排自动重连');
    const pill = model.slice(model.indexOf('function pillView'), model.indexOf('function paint()'));
    ok(/if \(!session\) return early;/.test(pill), 'G5：没开会话时右上角胶囊不读补包进度');
    ok(/prep\.readyUntil > Date\.now\(\)/.test(model.slice(model.indexOf('function prepPill'), model.indexOf('function pillView'))),
      'G5：下完没有「✓ 已就绪」');
    const granted = model.slice(model.indexOf("state === 'granted'"), model.indexOf('async function micStart'));
    ok(/!ptt && resumeSide/.test(granted) && /pttBegin\(s\)/.test(granted),
      'G6：麦克风 granted 时没有把收音侧补回去');
    ok(/id="app-listen-prep-retry"/.test(view), '超时后卡片没有重试键');
    ok(/function fillPrepDetail\(/.test(model), '进度句没有在拉丁本名和汉字之间加空格');
    ok(!/r\.ready === true/.test(shell), '包屏仍把探针的 ready:true 当成已安装');
    ok(/FirstRun\.asrInstalled\(r\)/.test(shell) && /packAsrByLang/.test(shell),
      '包屏没有按语言经 asrInstalled 记就绪');
    ok(/asrLangReady\(id\.slice\(4\)\)/.test(shell), '包屏一行的「已就绪」仍看全局开关');
    const bytes = shell.slice(shell.indexOf('function selectedBytes'), shell.indexOf('function selectedSizeLabel'));
    ok(/!\(packLidReady && packVadReady\)/.test(bytes), '页脚仍把已经下好的基础组件算进总量');
  });
});

// BEL-269（P0）：首启包下载失败不能只剩「重试」。下面的判据是**行为**：
// 自动重试一次（带退避）→ 仍失败时「重试」与「稍后补包，先进入」都可达 →
// 跳过把 listenPacksDone 落盘并进首页，下次冷启动 app_open 直接 app_home。
// 成功路径保持 1 次尝试、无退避、无失败出口；两次失败时 pack_download_start/fail
// 各 2 条，不出现 ok / packs_ready。
describe('BEL-269 · 首启包失败：自动重试一次 + 可继续进入', () => {
  const MODEL = 'src/app/shell-model.js';
  const Shell = loadSrc(MODEL, 'ShellModel', {
    window: {},
    document: {},
    chrome: { storage: { local: { get() {}, set() {} }, onChanged: { addListener() {} } } },
    navigator: {},
    localStorage: {},
  }).ShellModel;
  const FR = loadSrc(FIRST, 'FirstRun').FirstRun;

  function loadTelemetry(store) {
    const events = [];
    const local = {
      get(keys, cb) {
        const out = {};
        const list = Array.isArray(keys) ? keys : (typeof keys === 'string' ? [keys] : Object.keys(keys || {}));
        for (const k of list) if (k in store) out[k] = store[k];
        cb && cb(out);
      },
      set(obj, cb) { Object.assign(store, obj); cb && cb(); },
      remove(keys, cb) {
        for (const k of (Array.isArray(keys) ? keys : [keys])) delete store[k];
        cb && cb();
      },
    };
    const sandbox = {
      window: { MT_TELEMETRY: {
        url: 'https://ingest.test/functions/v1/bt-ingest',
        spec: { common: cfg.COMMON, events: cfg.EVENTS, limits: cfg.LIMITS },
      } },
      chrome: { storage: { local } },
      fetch: async () => ({ ok: true, status: 200 }),
      MTTelemetry: {
        enabled: async () => true,
        track(name, props) { events.push({ name, props }); },
        installId: async () => ({ id: '11111111-1111-4111-8111-111111111111' }),
      },
      LearnAuth: { currentStable: async () => ({ userId: 'u' }), lastLoadError: () => '' },
    };
    return { TS: loadSrc('src/app/telemetry-session.js', 'TelemetrySession', sandbox).TelemetrySession, events };
  }

  test('A1 · 首次失败 ⇒ 自动重试一次（共 2 次）且两次之间有退避', async () => {
    const sleeps = [];
    let attempts = 0;
    const e = await rejects(Shell.runPackAttempts(async () => {
      attempts++;
      throw new Error('ensureAssets: offline');
    }, { sleep: async (ms) => { sleeps.push(ms); } }), /offline/);
    ok(e, '两次都失败必须把错误抛给失败态');
    eq(attempts, 2, '自动重试不是「恰好再一次」—— 多了会循环，少了用户没有第二次机会');
    eq(sleeps.length, 1, '两次尝试之间必须等一次退避，且只等一次');
    ok(sleeps[0] >= 1000, '退避时间太短（<1s）—— 等于立刻重试');
    const model = stripComments(read(MODEL));
    const run = model.slice(model.indexOf('async function runFirstRunPacks'), model.indexOf('async function enterListen'));
    ok(/runPackAttempts\(/.test(run) && /PACK_AUTO_RETRY_ATTEMPTS/.test(run),
      'runFirstRunPacks 没有接自动重试（PACK_AUTO_RETRY_ATTEMPTS）');
    ok(/PACK_AUTO_RETRY_DELAY_MS/.test(run), 'runFirstRunPacks 没把退避时间传给重试');
  });

  test('A2 · 两次失败后重试与跳过都可达（落盘/冷启由 B5–B7 真跑）', () => {
    deepEq(Shell.packsFailureActions({ failed: true, busy: false, manage: false, phase: 'pick' }),
      { retry: true, skip: true }, '第二次失败后两个出口必须同时可达');
    for (const s of [
      { failed: true, busy: true, phase: 'downloading' },
      { failed: true, manage: true, phase: 'pick' },
      { failed: true, phase: 'done' },
      { failed: false, phase: 'pick' },
    ]) {
      deepEq(Shell.packsFailureActions(s), { retry: false, skip: false },
        `这些状态不许露失败出口：${JSON.stringify(s)}`);
    }
    // 这里以前用假的 persist 自证「会落盘」，再 grep 源码补一层形状。两者在
    // `writePacksDone` 的 storage.set 被删掉时都还是绿的（2026-11-15 质量变异）。
    // 真实点击 #packs-skip、真实冷启分流写在 B5–B7；A2 只保留出口可达性。
  });

  test('A3 · 成功路径不变：1 次尝试、不退避、不露失败出口', async () => {
    let calls = 0;
    let sleeps = 0;
    const out = await Shell.runPackAttempts(async () => { calls++; return 'done'; }, {
      sleep: async () => { sleeps++; },
    });
    eq(out, 'done');
    eq(calls, 1, '成功路径跑了不止一次 —— 改变了成功行为');
    eq(sleeps, 0, '成功路径不应退避');
    deepEq(Shell.packsFailureActions({ failed: false, busy: false, manage: false, phase: 'pick' }),
      { retry: false, skip: false }, '成功路径不应露失败出口');
    const model = stripComments(read(MODEL));
    const paint = model.slice(model.indexOf('function paintPackChrome'), model.indexOf('function statusText'));
    ok(/firstrun_packs_retry/.test(paint) && /重试/.test(paint), '手动「重试」被改掉了');
    ok(/firstrun_packs_skip/.test(paint) && /稍后补包，先进入/.test(paint),
      '失败态缺「稍后补包，先进入」文案');
  });

  test('A4 · 两次都失败 ⇒ pack_download_start/fail 各 2，无 false ok / packs_ready', async () => {
    const events = [];
    const tel = {
      packStart: async () => { events.push('start'); return { id: 'unit' }; },
      packOk: async () => { events.push('ok'); },
      packFail: async () => { events.push('fail'); },
      packsReady: async () => { events.push('packs_ready'); },
    };
    await rejects(Shell.runPackAttempts(async () => {
      await Shell.reportPackUnit(tel, { pack_kind: 'asr', pack_id: 'asr_zh' }, async () => {
        events.push('ensureAssets');
        throw new Error('offline');
      }, () => 'download');
    }, { sleep: async () => {} }), /offline/);
    deepEq(events, ['start', 'ensureAssets', 'fail', 'start', 'ensureAssets', 'fail'],
      'start/fail 没有与两次尝试一一对应');
    eq(events.filter((x) => x === 'start').length, 2);
    eq(events.filter((x) => x === 'fail').length, 2);
    eq(events.indexOf('ok'), -1, '失败路径发了 pack_download_ok');
    eq(events.indexOf('packs_ready'), -1, '失败路径发了 packs_ready');
    const model = stripComments(read(MODEL));
    const run = model.slice(model.indexOf('async function runFirstRunPacks'), model.indexOf('async function enterListen'));
    const catchAt = run.indexOf('} catch (e) {');
    const ret = run.indexOf('return;', catchAt);
    ok(catchAt > -1 && ret > catchAt, '切不出 runFirstRunPacks 的失败分支');
    ok(!/probePacks\(\)/.test(run.slice(catchAt, ret)),
      '失败分支仍 probePacks —— 会发 packs_ready');
  });
});


// BEL-269 产品约束（同一分支的第二个 commit）：跳过包屏之后的**首页**行为。
// 前一个 commit 只回答了「失败后能不能进去」；这里补三件用户真的会撞到的事：
//   ① 包没齐这件事在首页要一直看得见，并给得回包页/设置两条路；
//   ② 听译 / 实时字幕 / 设备朗读不能假装可用，也不能空转；
//   ③ 心跳/重绘既不能把人拉回包屏，也不能再起一轮下载。
// 遥测仍只用既有事件与枚举值；「没包也进来」用 app_open.surface='packs' 观测。
describe('BEL-269 延伸 · 首页不假装包已就绪 + 路由/重试去重', () => {
  const Shell = loadSrc('src/app/shell-model.js', 'ShellModel', {
    window: {},
    document: {},
    chrome: { storage: { local: { get() {}, set() {} }, onChanged: { addListener() {} } } },
    navigator: {},
    localStorage: {},
  }).ShellModel;
  const FIRST = 'src/app/firstrun.js';
  const FR = loadSrc(FIRST, 'FirstRun').FirstRun;

  test('B1 · 跳过后首页横幅常驻；心跳/重绘再多次仍停在首页', async () => {
    const afterSkip = {
      session: true, packsDone: true, skipped: true,
      asrPack: false, ttsPack: false, basePack: false,
      packPhase: 'pick', packsManage: false,
    };
    // 路由：包没齐但 done=true ⇒ home，而且重复判定（心跳/重绘）不会翻转。
    eq(Shell.firstRunScreenFor(afterSkip), 'home', '跳过后第一次判定不在首页');
    for (let i = 0; i < 5; i++) {
      await tick();
      eq(Shell.firstRunScreenFor(afterSkip), 'home',
        `第 ${i + 1} 次心跳/重绘把路由改回了包屏 —— 用户会被反复拉走`);
    }
    // 横幅：同一组输入每次都露；三样包齐了才收。
    const banner = Shell.packsBannerView({ session: true, skipped: true, ready: false, screen: 'home' });
    eq(banner.show, true, '跳过后首页横幅没露 —— 用户在假装包已就绪的首页上');
    for (let i = 0; i < 5; i++) {
      await tick();
      eq(Shell.packsBannerView({ session: true, skipped: true, ready: false, screen: 'home' }).show, true,
        '重绘一次横幅就消失了 —— 它不是常驻横幅');
    }
    eq(Shell.packsBannerView({ session: true, skipped: true, ready: true, screen: 'home' }).show, false,
      '包真的齐了横幅还挂着');
    eq(Shell.packsBannerView({ session: true, skipped: true, ready: false, screen: 'packs' }).show, false,
      '包屏上还叠着首页横幅，会挡住下载按钮');
    eq(FR.step({ loggedIn: true, packsDone: true, asrPack: false, ttsPack: false, basePack: false }), 'home',
      'FirstRun.step 不认 skip 的 done —— 冷启还是会被拉回包屏');

    // 两个入口都接在同一个 openPackManager 上；设置页原来的「管理」没有被替换。
    const model = stripComments(read('src/app/shell-model.js'));
    const shellSrc = read(SHELL);
    for (const id of ['packs-pending', 'packs-pending-title', 'packs-pending-body',
      'packs-pending-go', 'packs-pending-why', 'packs-pending-tts']) {
      ok(shellSrc.includes(`id="${id}"`), `AppShell 缺 #${id}`);
    }
    ok(/\$\('set-pack-manage'\)\.addEventListener\('click', \(\) => \{ openPackManager\(\); \}\)/.test(model),
      '设置页的「管理」没接包流程');
    ok(/function paintPacksPending\(\)/.test(model), '没有画横幅的函数');
    // 「去下载语言包」的接线、skip 的落盘、横幅的重画都由 B5–B7 真跑一遍，
    // 这里不再 grep 调用形状（删掉 storage.set 时那些断言仍是绿的）。
  });

  test('B2 · 听译/实时字幕入口在包未就绪时明确不可用并给原因（不是静默/空转）', async () => {
    // 复用 listen-model 的入口状态：探针说 ok（设备支持），但包没下完 ⇒ 仍必须挡住。
    const gate = loadSrc('src/app/pack-pending.js', 'PackPending').PackPending;
    deepEq(gate.packsEntryGate(true, true), { available: false, reasonKey: 'packs_pending_why', reason: 'packs' },
      '探针 ok 时包未就绪仍被当成可用 —— 用户会点进一个空转的听译页');
    eq(gate.packsEntryGate(false, true).available, true, '包齐了反而把入口挡了');
    eq(gate.packsEntryGate(false, false).available, false, '探针失败时入口必须不可用');

    const C = require('../app/listen-core.js');
    const mkEl = () => ({ hidden: false, disabled: false, textContent: '', value: '', style: {},
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      addEventListener() {}, setAttribute() {}, removeAttribute() {}, appendChild() {},
      querySelector() { return mkEl(); }, querySelectorAll() { return []; }, getAttribute() { return ''; } });
    function bootEntry(store) {
      const tracked = [];
      const sb = {
        window: { addEventListener() {}, removeEventListener() {},
          MT_TELEMETRY: { spec: { common: cfg.COMMON, events: cfg.EVENTS, limits: cfg.LIMITS } } },
        document: { getElementById: () => mkEl(), querySelector: () => mkEl(), querySelectorAll: () => [],
          addEventListener() {}, createElement: () => mkEl(), body: mkEl(), documentElement: mkEl(),
          hidden: false, visibilityState: 'visible' },
        navigator: { platform: 'MacIntel', maxTouchPoints: 0, language: 'zh-CN', userAgent: 'test' },
        btoa: (x) => Buffer.from(x, 'binary').toString('base64'),
        atob: (x) => Buffer.from(x, 'base64').toString('binary'),
        chrome: { storage: { local: {
          get: (k, cb) => {
            const out = Object.assign({
              listenOtherLang: 'en', listenMyLang: 'zh', listenAutoSpeak: false,
              listenCapture: false, provider: 'deepseek', apiKey: 'k',
            }, store);
            if (typeof k === 'function') { k(out); return; }
            cb && cb(out);
          },
          set: (_o, cb) => { if (cb) cb(); },
          remove: (_k, cb) => { if (cb) cb(); },
        }, onChanged: { addListener() {} } }, runtime: { getURL: (u) => u } },
        ListenCore: C,
        NativeAudio: { available: () => true, audioCaps: () => ({ system: 'ok' }), capsProbe: async () => ({ system: 'ok' }),
          onEvent() {}, onTick() {} },
        NativeSpeech: { available: () => true, probeResult: () => ({ ok: true, assets: 'missing' }),
          probe: async () => ({ ok: true, assets: 'missing' }), quota: () => ({ max: 5, reserved: [] }) },
        DiagLog: { push() {} },
        MTTelemetry: { track: (n, p) => tracked.push([n, p || {}]), once() {} },
        MTFeedback: {},
        LearnNotes: { resolveConfig: () => ({}), shouldCapture: () => false, langAllowed: () => true },
        LearnRules: { dominantScript: () => 'Han', langAllowed: () => true },
        LearnDialog: { confirm: async () => true },
        TranslationAPI: { resolveProvider: (id) => id, listenPass: async () => '{}', translate: async () => '' },
        EngineState: { byId: () => ({ id: 'deepseek', type: 'chat-compat' }) },
        WireFormat: { formatFor: () => 'chat-compat', resolveEndpoint: () => 'https://x', translationModelName: () => false },
        Date: { now: () => 1700000000000 },
        console, URL,
      };
      const ctx = loadSrc('src/app/listen-model.js', 'AppListen', sb);
      return { A: ctx.AppListen, tracked };
    }

    const pending = bootEntry({ listenPacksSkipped: 1 });
    await pending.A.refreshEntry();
    const pe = pending.A.entryView('');
    eq(pe.listen.disabled, true, '包未就绪时听译入口仍可点');
    eq(pe.listen.needShown, true, '听译入口灰了但没给原因');
    ok(/语言包未就绪/.test(pe.listen.why), '听译入口的原因不是「语言包未就绪」');
    ok(/语言包未就绪/.test(pe.listen.hint), '听译卡说明位没写包未就绪');
    eq(pe.subs.disabled, true, '包未就绪时实时字幕入口仍可点');
    eq(pe.subs.needShown, true, '实时字幕灰了但没给原因');
    ok(/语言包未就绪/.test(pe.subs.needWhy), '实时字幕的原因不是「语言包未就绪」');
    // 「没包也进来」的第二个既有口子：asr_entry{app_home,no_live}（与灰卡同一条语义）。
    ok(pending.tracked.some(([n, p]) => n === 'asr_entry'
      && p.surface === 'app_home' && p.result === 'no_live'),
    '包未就绪时没有用既有 asr_entry/no_live 记下「听译入口不可用」');

    const ready = bootEntry({});
    await ready.A.refreshEntry();
    eq(ready.A.entryView('').listen.disabled, false, '没跳过时探针 ok 的入口被误伤');
    eq(ready.A.entryView('').subs.disabled, false, '没跳过时实时字幕被误伤');

    // 设备朗读（TTS）：播客入口与设置页状态行都用同一句原因，不能写「已就绪」。
    const driving = read('src/app/driving-model.js');
    ok(/PackPending\.readPacksPending\(\)/.test(driving) && /showNeedSpeech\(true, 'packs'\)/.test(driving),
      '设备朗读入口没按包未就绪门控');
    ok(/packs_pending_tts/.test(driving), '设备朗读入口没给「语言包未就绪」原因');
    const settingsView = read('src/app/settings-view.jsx');
    ok(/PackPending\.packsPendingSync\(\)/.test(settingsView) && /packs_pending_tts/.test(settingsView),
      '设置页设备朗读状态行仍会写「已就绪」');
    const listenSrc = read('src/app/listen-model.js');
    ok(/if \(PackPending\.packsPendingSync\(\)\) return;/.test(listenSrc),
      'listen-model 的 warmPacks 还会在跳过之后后台自动补包');
  });

  test('B3 · 自动重试恰好一次且被去重：心跳/重绘起不了第二轮', async () => {
    // 来源闸：只有用户手势 / 网络恢复能开始下载；后台重入一律 false。
    eq(Shell.packAttemptAllowed({ busy: false, skipped: false, source: 'user' }), true);
    eq(Shell.packAttemptAllowed({ busy: false, skipped: false, source: 'resume' }), true);
    eq(Shell.packAttemptAllowed({ busy: false, skipped: false, source: 'heartbeat' }), false,
      '心跳能开始一轮真实下载');
    eq(Shell.packAttemptAllowed({ busy: false, skipped: false, source: 'repaint' }), false,
      '重绘能开始一轮真实下载');
    eq(Shell.packAttemptAllowed({ busy: true, skipped: false, source: 'user' }), false,
      '下载中重复点击又起了一轮');
    eq(Shell.packAttemptAllowed({ busy: false, skipped: true, source: 'heartbeat' }), false,
      '跳过之后后台还能再试');
    eq(Shell.packAttemptAllowed({ busy: false, skipped: true, source: 'user' }), true,
      '跳过后用户主动去设置重试也被挡了');

    // 一轮被作废时，第二次尝试连退避都不该发生。
    let attempts = 0;
    let sleeps = 0;
    const e = await rejects(Shell.runPackAttempts(async () => {
      attempts++;
      throw new Error('offline');
    }, { sleep: async () => { sleeps++; }, shouldContinue: () => false }), /offline/);
    ok(e, '错误必须抛回失败态');
    eq(attempts, 1, '心跳/重绘把自动重试又续了一轮');
    eq(sleeps, 0, '这一轮已作废却还等了一次退避');

    // 正常的自动重试仍是恰好一次（A1 的同一判据，这里再钉一遍 shouldContinue 不改变它）。
    let normal = 0;
    await rejects(Shell.runPackAttempts(async () => { normal++; throw new Error('offline'); },
      { sleep: async () => {}, shouldContinue: () => true }), /offline/);
    eq(normal, 2, '正常自动重试不是恰好再一次');

    const model = stripComments(read('src/app/shell-model.js'));
    const run = model.slice(model.indexOf('async function runFirstRunPacks'), model.indexOf('async function enterListen'));
    ok(/packAttemptAllowed\(\{ busy: packsBusy, skipped: packsSkippedMem, source \}\)/.test(run),
      'runFirstRunPacks 没接来源闸');
    ok(/shouldContinue: \(\) => packRunSeq === runId && packsBusy/.test(run),
      '自动重试没绑当前轮次 —— 心跳能续跑旧轮');
    ok(!/runFirstRunPacks\('(?:heartbeat|repaint)'\)/.test(model), '代码里有心跳/重绘触发的下载');
    const paint = model.slice(model.indexOf('function paintFirstRun'), model.indexOf('async function loadPackSelection'));
    ok(!/runFirstRunPacks\(/.test(paint), 'paintFirstRun（每次重绘都跑）里直接起下载');
  });

  test('B4 · 「没包也进来」可观测（既有 app_open/packs），且 start/fail 与真实尝试一一对应', async () => {
    function loadTelemetry(store) {
      const events = [];
      const local = {
        get(keys, cb) {
          const out = {};
          const list = Array.isArray(keys) ? keys : (typeof keys === 'string' ? [keys] : Object.keys(keys || {}));
          for (const k of list) if (k in store) out[k] = store[k];
          cb && cb(out);
        },
        set(obj, cb) { Object.assign(store, obj); cb && cb(); },
        remove(keys, cb) {
          for (const k of (Array.isArray(keys) ? keys : [keys])) delete store[k];
          cb && cb();
        },
      };
      const sandbox = {
        window: { MT_TELEMETRY: {
          url: 'https://ingest.test/functions/v1/bt-ingest',
          spec: { common: cfg.COMMON, events: cfg.EVENTS, limits: cfg.LIMITS },
        } },
        chrome: { storage: { local } },
        fetch: async () => ({ ok: true, status: 200 }),
        MTTelemetry: {
          enabled: async () => true,
          track(name, props) { events.push({ name, props }); },
          installId: async () => ({ id: '11111111-1111-4111-8111-111111111111' }),
        },
        LearnAuth: { currentStable: async () => ({ userId: 'u' }), lastLoadError: () => '' },
      };
      return { TS: loadSrc('src/app/telemetry-session.js', 'TelemetrySession', sandbox).TelemetrySession, events };
    }
    // 口子选择：app_open.surface 的既有值 `packs` = 这次冷启时包门没过。
    // 不新增事件、不新增枚举值；路由仍由 done 决定（B1 已钉住停在首页）。
    ok(cfg.EVENTS.app_open.surface.includes('packs'), '前提：app_open 的既有枚举里没有 packs');
    const store = { [Shell.PACKS_DONE_KEY]: 1, [Shell.PACKS_SKIPPED_KEY]: 1 };
    const tel = loadTelemetry(store);
    await tel.TS.appOpen();
    eq(tel.events.length, 1, '跳过的冷启 app_open 不是一条');
    eq(tel.events[0].name, 'app_open');
    eq(tel.events[0].props.surface, 'packs',
      '「没包也进来」在数据里看不见 —— app_open 仍说 app_home');
    // 探包快照已经三样都齐（系统后来自己下好了）⇒ 仍报 app_home，不拿历史跳过当现状。
    const telReady = loadTelemetry({
      [Shell.PACKS_DONE_KEY]: 1, [Shell.PACKS_SKIPPED_KEY]: 1,
      'tm:packsReady': { kinds: { asr: true, tts: true, base: true } },
    });
    await telReady.TS.appOpen();
    eq(telReady.events[0].props.surface, 'app_home', '包已经齐了却还在报 packs');
    // 对照：正常完成包屏的冷启仍是 app_home（旧行为不被改写）。
    const doneOnly = { [Shell.PACKS_DONE_KEY]: 1 };
    const tel2 = loadTelemetry(doneOnly);
    await tel2.TS.appOpen();
    eq(tel2.events[0].props.surface, 'app_home', '正常完成包屏的 app_open 被改成了 packs');

    // 第一次失败、第二次成功：2 start / 1 fail / 1 ok，没有 packs_ready；
    // 数字等于真实尝试次数，而不是「重试了一次就再记一条 ok」。
    const events = [];
    const t = {
      packStart: async () => { events.push('start'); return { id: 'u' }; },
      packOk: async () => { events.push('ok'); },
      packFail: async () => { events.push('fail'); },
      packsReady: async () => { events.push('packs_ready'); },
    };
    let n = 0;
    await Shell.runPackAttempts(async () => {
      n++;
      await Shell.reportPackUnit(t, { pack_kind: 'asr', pack_id: 'asr_zh' }, async () => {
        events.push('ensureAssets');
        if (n === 1) throw new Error('offline');
      }, () => 'download');
    }, { sleep: async () => {} });
    deepEq(events, ['start', 'ensureAssets', 'fail', 'start', 'ensureAssets', 'ok'],
      'start/ok/fail 没有与两次真实尝试一一对应');
    eq(events.filter((x) => x === 'start').length, 2, 'start 条数不等于尝试次数');
    eq(events.filter((x) => x === 'fail').length, 1, 'fail 条数不等于失败次数');
    eq(events.filter((x) => x === 'ok').length, 1, 'ok 条数不等于成功次数');
    eq(events.indexOf('packs_ready'), -1, '单语言成功被记成了 packs_ready');
  });

  // ── BEL-269 行为门（2026-11-15）：真 boot + 真 chrome.storage + 真点击 ─────────
  // 这一组不喂假 persist、不 grep writePacksDone 的调用形状。启动的是生产
  // bootShell()，点的是它接的 #packs-skip，下一次冷启读的是这一次真的写下的字节。
  // 质量变异：删掉 writePacksDone 里的 chrome.storage.local.set，B5 起必红。

  // 一次真实的「冷启落在包屏 → 点击 #packs-skip」。返回点击后的 storage 与 DOM。
  async function realSkip() {
    const app = bootApp({ store: { onboardSeen: 1 }, ready: false });
    app.boot();
    const onPacks = await app.waitForScreen('packs');
    // 等 boot 把包屏画完（#packs-skip 的 click 处理器在 boot 同步段就接好了）。
    await tick(20);
    app.el('packs-skip').click();
    const wrote = await app.waitFor(() => (
      app.store[Shell.PACKS_DONE_KEY] === 1 && app.store[Shell.PACKS_SKIPPED_KEY] === 1
    ), 500);
    await app.waitForScreen('home');
    return { app, store: app.store, onPacks, wrote };
  }

  test('B5 · 真实 #packs-skip 点击把 listenPacksDone/listenPacksSkipped 落成 1', async () => {
    const { app, store, onPacks, wrote } = await realSkip();
    ok(onPacks, `冷启没落到包屏（实际 ${app.screen()}）—— 没有可点的跳过出口`);
    ok(wrote, '点击 #packs-skip 后存储里没有 listenPacksDone=1 / listenPacksSkipped=1'
      + `（实际 ${JSON.stringify({ done: store[Shell.PACKS_DONE_KEY], skipped: store[Shell.PACKS_SKIPPED_KEY] })}）`);
    // 键名不发明：就是 App 的 listenPacksDone / listenPacksSkipped 两个导出常量，
    // 值与成功路径/冷启读取同形（数字 1，不是 true / 字符串）。
    eq(Shell.PACKS_DONE_KEY, 'listenPacksDone', '跳过的 done 键不再是 App 读的那个');
    eq(Shell.PACKS_SKIPPED_KEY, 'listenPacksSkipped', '跳过的 skipped 键不再是 App 读的那个');
    eq(store[Shell.PACKS_DONE_KEY], 1, '真实 skip 没把 listenPacksDone=1 落盘');
    eq(store[Shell.PACKS_SKIPPED_KEY], 1, '真实 skip 没把 listenPacksSkipped=1 落盘');
    eq(typeof store[Shell.PACKS_DONE_KEY], 'number', 'listenPacksDone 不是数字 1 的形状');
    eq(typeof store[Shell.PACKS_SKIPPED_KEY], 'number', 'listenPacksSkipped 不是数字 1 的形状');
    // 同一帧里已经进首页，且包未齐的横幅真的画出来了。
    eq(app.el('firstrun-packs').hidden, true, '跳过之后包屏还露着');
    eq(app.el('signed-in').hidden, false, '跳过之后首页没露');
    eq(app.el('packs-pending').hidden, false, '跳过进首页后「语言包未就绪」横幅没露');
    eq(app.el('packs-pending-title').textContent, '语言包未就绪', '横幅标题不是产品文案');
  });

  test('B6 · 下次冷启只按落盘的 skip 键分流：有 skip → home+横幅；无 skip → 包屏', async () => {
    const { store: skippedStore, onPacks, wrote } = await realSkip();
    ok(onPacks && wrote, '准备阶段：真实 skip 没有落盘，无法比较下一次冷启');
    // 两个 case 的存储只差 skip 写下的那两个键；包探针、会话、其它字节完全相同。
    const withSkip = Object.assign({}, skippedStore);
    const withoutSkip = Object.assign({}, skippedStore);
    delete withoutSkip[Shell.PACKS_DONE_KEY];
    delete withoutSkip[Shell.PACKS_SKIPPED_KEY];

    const homeApp = bootApp({ store: withSkip, ready: false });
    homeApp.boot();
    ok(await homeApp.waitForScreen('home'),
      `有 skip 的下一次冷启没进首页（实际 ${homeApp.screen()}）—— 用户会被按回包屏`);
    eq(homeApp.el('firstrun-packs').hidden, true, '有 skip 的冷启仍露着包屏');
    eq(homeApp.el('packs-pending').hidden, false, '有 skip 的冷启首页没挂「语言包未就绪」横幅');
    eq(homeApp.el('packs-pending-title').textContent, '语言包未就绪', '冷启横幅标题不是产品文案');

    const packsApp = bootApp({ store: withoutSkip, ready: false });
    packsApp.boot();
    ok(await packsApp.waitForScreen('packs'),
      `同样的包缺失、只是没有 skip 键，冷启却没回包屏（实际 ${packsApp.screen()}）—— skip 键没被读`);
    eq(packsApp.el('firstrun-packs').hidden, false, '没有 skip 的冷启包屏没露');
    eq(packsApp.el('signed-in').hidden, true, '没有 skip 的冷启把首页也露出来了 —— 硬门被绕开');
    eq(packsApp.el('packs-pending').hidden, true, '没有 skip 的冷启却挂了首页横幅');
  });

  test('B7 · 探针三样齐了横幅自动收起', async () => {
    const { store: skippedStore, onPacks, wrote } = await realSkip();
    ok(onPacks && wrote, '准备阶段：真实 skip 没有落盘，无法验证就绪后收横幅');

    // 冷启时探针已经全齐：同一个 skip 存储，横幅不该出现。
    const readyApp = bootApp({ store: Object.assign({}, skippedStore), ready: true });
    readyApp.boot();
    ok(await readyApp.waitForScreen('home'), `三样都齐的冷启没进首页（实际 ${readyApp.screen()}）`);
    eq(readyApp.el('packs-pending').hidden, true, '探针三样都齐了，横幅还挂着');

    // 运行中由探针「缺 → 齐」：走 App 自己的回包页再返回，paintFirstRun 会重探；
    // 齐了之后 skip 旗收回、横幅消失，不需要重启。
    const app = bootApp({ store: Object.assign({}, skippedStore), ready: false });
    app.boot();
    ok(await app.waitForScreen('home'), `skip 后的冷启没进首页（实际 ${app.screen()}）`);
    eq(app.el('packs-pending').hidden, false, '准备阶段：包未齐时横幅没露');
    app.probe.ready = true;                      // 系统把三样包自己下齐了
    app.el('packs-pending-go').click();          // 生产路径：重探包
    ok(await app.waitFor(() => app.el('firstrun-packs').hidden === false, 600),
      '重探包之后没有回到包页（无法验证收横幅）');
    ok(await app.waitFor(() => app.store[Shell.PACKS_SKIPPED_KEY] === 0, 500),
      '三样包齐了，listenPacksSkipped 没有收回 0');
    app.el('packs-manage-back').click();         // 生产路径：从包页返回首页
    ok(await app.waitFor(() => app.el('packs-pending').hidden === true, 500),
      '包齐了之后横幅还挂着 —— 用户看到的是过期的「未就绪」');
    eq(app.el('firstrun-packs').hidden, true, '收横幅后包屏还露着');
  });
});

// BEL-268：pack_download_fail 以前只读 e.code，而 NativeSpeech.ensureAssets 只 reject
// {reason}（没有 code），所以 116 行全是 code=download。这里钉住两件事：
//   ① 失败阶段只编码进既有 code（download_asr 等），不新增 stage 属性；
//   ② reason 六值仍由 TelemetrySession.packFailReason 从 e.reason 映射。
describe('BEL-268 pack_download_fail 的 reason / 阶段后缀', () => {
  // packFailCode 已抽到 pack-unit.js（listen-model 的 VAD 单元共用）；npm test 没有
  // DOM，所以像本文件其它用例一样从源码里取出这个纯函数按真值表跑（不是复制实现）。
  function packFailCodeFn() {
    const src = stripComments(read('src/app/pack-unit.js'));
    const start = src.indexOf('function packFailCode(');
    ok(start >= 0, 'pack-unit.js 里找不到 packFailCode()');
    let depth = 0;
    for (let i = src.indexOf('{', start); i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') {
        depth--;
        if (depth === 0) {
          const body = src.slice(start, i + 1);
          return new Function(body + '; return packFailCode;')();
        }
      }
    }
    throw new Error('packFailCode() 源码括号不配对');
  }

  test('阶段编码进 code 后缀；未知阶段退回 download；旧 code 不被改写', () => {
    const packFailCode = packFailCodeFn();
    const cases = [
      // 原生 ensureAssets reject 的形状：只有 reason，阶段由 runPackUnit 的第三个参数给。
      [{ reason: 'hash', stage: 'asr' }, undefined, 'download_asr'],
      [{ reason: 'network' }, undefined, 'download'],
      [{ reason: 'hash' }, 'asr', 'download_asr'],
      [{ reason: 'network' }, 'base', 'download_base'],
      [{ reason: 'disk' }, 'tts', 'download_tts'],
      [{ reason: 'unsupported' }, 'vad', 'download_vad'],
      // e.stage 显式且合法时优先；不合法时退回调用方阶段。
      [{ reason: 'hash', stage: 'tts' }, 'asr', 'download_tts'],
      [{ reason: 'hash', stage: 'wat' }, 'asr', 'download_asr'],
      [{ reason: 'hash' }, 'wat', 'download'],
      // 旧路径与既有优先级：普通 Error / 超时 / TTS / base。
      [new Error('download failed'), undefined, 'download'],
      [{ mtSttTimeout: true, reason: 'timeout' }, 'asr', 'timeout'],
      [{ mtTtsFailed: true, reason: 'network' }, 'tts', 'tts_failed'],
      [{ mtBaseFailed: true, reason: 'disk' }, 'base', 'base_failed'],
      // 旧的自定义 id 原样保留，不让这次增强改变既有看板口径。
      [{ code: 'econnreset' }, 'asr', 'econnreset'],
      [{ code: 'download' }, 'asr', 'download_asr'],
    ];
    for (const [err, stage, want] of cases) {
      eq(packFailCode(err, stage), want, JSON.stringify(err) + ' / stage=' + stage);
    }
  });

  test('runPackUnit 把阶段传到 packFailCode；四个下载单元各自标注', () => {
    const src = stripComments(read('src/app/shell-model.js'));
    const unit = stripComments(read('src/app/pack-unit.js'));
    // BEL-269 之后 runPackUnit 只是 reportPackUnit 的薄包装；268 的 stage 必须闭包
    // 进 failCode 回调，由 269 的 reportPackUnit 在唯一失败出口交给 packFail。
    ok(/function runPackUnit\(info, fn, stage\)/.test(src),
      'runPackUnit 没有接 stage —— 失败时不知道断在哪一阶段');
    ok(/reportPackUnit\(TelemetrySession, info, fn, \(e\) => packFailCode\(e, stage\)\)/.test(src),
      'runPackUnit 没把 stage 经 reportPackUnit 交给 packFailCode');
    ok(/packFail\(token, e, failCode\(e\)\)/.test(unit),
      'reportPackUnit 没把 failCode 的结果交给 packFail');
    const segments = [
      ['vad', /ModelSources\.run\(\[vad\][\s\S]{0,260}?NativeSpeech\.ensureVad\(spec\[0\], onProg\)[\s\S]{0,600}?\}, 'vad'\);/],
      ['base', /}, 'base'\);/],
      ['tts', /}, 'tts'\);/],
      ['asr', /}, 'asr'\);/],
    ];
    for (const [name, re] of segments) {
      ok(re.test(src), name + ' 下载单元没把阶段交给 runPackUnit');
    }
    // 事件字段不允许出现 stage（白名单没有这个键）。
    ok(!/packFields[\s\S]{0,800}\bstage\s*:/.test(src),
      'pack_download_fail 的字段里出现了 stage —— 未知属性会让 bt-ingest 整条拒收');
  });
});

// BEL-327：VAD 建检测器失败（reason=load）必须上报，且手动重试只有一次「删候选再下」。
// 结构门在首启这一屏也钉一遍：失败不能被静默吞成能量门兜底；预算不能被连点成无限重载。
describe('BEL-327 · VAD load 失败与一次删候选', () => {
  test('检测器失败 reason=load；首启手动重试消费一次删候选预算', () => {
    const swift = read('app/native/speech-bridge.swift');
    const vad = swift.slice(swift.indexOf('final class MTDeviceVad'));
    ok(/"vad-state", "state": "failed", "reason": "load"/.test(vad),
      'VAD 建检测器失败没有发 vad-state failed reason=load');
    ok(/vad-reset/.test(vad) && /vad-reset-done/.test(vad), '缺手动删候选的请求/回执');
    const shell = stripComments(read('src/app/shell-model.js'));
    ok(/vadRepairBudget\.take\(lastVadFailReason\)/.test(shell),
      '首启包屏的「重试」没有接一次删候选预算');
    const Unit = loadSrc('src/app/pack-unit.js', 'PackUnit').PackUnit;
    const b = Unit.createVadRepairBudget();
    eq(b.take('load'), true, 'load 第一次应允许删候选');
    eq(b.take('load'), false, 'load 第二次不该再删候选（防连点无限重载）');
  });
});
