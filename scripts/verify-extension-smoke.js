#!/usr/bin/env node
// scripts/verify-extension-smoke.js — 「装进浏览器之后，它真的能翻一段吗」。
//
// 为什么这个门必须存在（2026-08-19/20，一天之内栽了三次）：
//   · 1.5.4 的回退发出去是**空转** —— 调用方开了、接收方还锁着，而所有门禁全绿。
//   · 1.5.5 的路线记忆被一次偶发失败毒化，整页后半段全挂 —— 门禁同样全绿。
//   · 1.5.8 被报「完全不可用」时，我手上没有任何一条能回答「装上去到底行不行」的证据。
//
// 已有的门各自只看一层：npm test 看模块，test:layout 用 google 通道看渲染，
// test:app 看宿主页起不起得来。**没有一条**覆盖「真实安装 × 用户那种自定义端点 ×
// 端到端出译文」。这一条补的就是它。
//
// 判据是端到端的、并且**说得出走的哪条路**：
//   1. 扩展装得上，service worker 起得来，三个扩展页面都渲染出内容且无运行期错误；
//   2. 配一个 custom_chat 的本地端点，打开网页点翻译，页面上真的出现译文；
//   3. 报告这次走的是直连还是扩展后台 —— 两条路的失败长得一样，不说出来就查不动。
//
//   node scripts/verify-extension-smoke.js [dist 目录]

'use strict';
const http = require('http');
const path = require('path');
const { launchChrome } = require('../test/layout/chrome.js');
const { CDP } = require('../test/layout/cdp.js');

const { sandboxDist } = require('./lib/dist-sandbox.js');
const { ratio } = require('./lib/contrast.js');

const DIST = process.argv[2] || path.join(__dirname, '..', 'dist');
const MARK = '【译文到达】';
// 第六幕的开关：置真之后 /v1/chat/completions 一律回 401（一把错的 key）。
const mode = { auth401: false };
// 遥测桩收到的事件（telemetry-design §8：translate_ok 真的到达，且没有 URL / 文本字段）。
const ingest = [];

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>smoke</title></head>
<body><p id="p1">Spaced repetition is an evidence-based learning technique.</p>
<p id="p2">The forgetting curve describes how memory fades over time.</p></body></html>`;
// 第六幕用的单段页：401 停机时同批在飞的请求各自也拒绝，多段页面会得到「几条」
// translate_fail 而不是「一条」—— 单段页把断言钉死成恰好一条。
const ONE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>one</title></head>
<body><p id="only">A single paragraph is enough to prove the engine stopped.</p></body></html>`;

// 端点**故意不带** Access-Control-Allow-Origin：这正是用户那个企业网关的形状。
// 直连会被浏览器挡在预检那一步，只有走扩展后台才通得过 —— 于是这个 fixture 同时
// 验证了「后台优先」这条路是真的活着，而不是只在单测里活着。
// 陷阱被打中的记录。数组而不是布尔：打中时要能说出**当时发了哪些字段**，
// 「多发了一个」和「整套乐观请求体又回来了」是两种不同的回归。
const trapHits = [];
// 第六幕里 401 端点收到的请求正文（按段落文本）—— 停机的判据是同一段不被请求第二次。
const chatSeen = [];

function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      if (req.method === 'OPTIONS') { res.writeHead(403); res.end('nope'); return; }
      // 遥测桩：内容脚本从页面 origin 直接 POST（text/plain，简单请求），端点回 ACAO:*。
      if (req.url.startsWith('/functions/v1/bt-ingest')) {
        let body = '';
        req.on('data', (d) => { body += d; });
        req.on('end', () => {
          try { for (const e of JSON.parse(body)) ingest.push(e); } catch (_) {}
          res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
          res.end(JSON.stringify({ accepted: ingest.length }));
        });
        return;
      }
      if (req.url.startsWith('/one.html')) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(ONE); return; }
      if (req.url.startsWith('/v1/chat/completions')) {
        let body = '';
        req.on('data', (d) => { body += d; });
        req.on('end', () => {
          let parsed = {};
          try { parsed = JSON.parse(body); } catch (_) {}
          if (mode.auth401) {
            chatSeen.push(((parsed.messages || []).slice(-1)[0] || {}).content || '');
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'Incorrect API key provided: bad-key', type: 'invalid_request_error', code: 'invalid_api_key' } }));
            return;
          }
          // 这条 400 是**一个永远不该被打中的陷阱**。
          //
          // 它以前是相反的意思：带 temperature 就拒，靠请求体协商让掉再发才拿得到
          // 200 —— 于是它证明的是「被拒之后能自愈」。协商已随 #159 删除，因为它取决
          // 于对方的错误信息长什么样（那条真实的三层嵌套里，字段名排在第 100 个字符，
          // 而截断上限是 300）。现在的契约强得多：127.0.0.1 不在能力表里 ⇒ 最小必要集
          // ⇒ temperature 从一开始就不会发出去。语义从「犯了错能改」变成「从一开始
          // 就没犯」，所以命中次数必须是 0，收尾处断言。
          //
          // 响应体照原样保留企业网关那三层包裹：万一哪天陷阱真的被打中，报错要长得跟
          // 真机上那条一模一样，而不是一个手写的平坦错误。
          if ('temperature' in parsed) {
            trapHits.push(Object.keys(parsed).join(','));
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ object: 'response', error: {
              code: 'MPE-001',
              message: JSON.stringify({ error: { type: 'llm_call_failed', treace_id: 'x'.repeat(30),
                message: JSON.stringify({ error: {
                  message: "Unsupported parameter: 'temperature' is not supported with this model.",
                  type: 'invalid_request_error', param: 'temperature', code: null } }) } }),
            } }));
            return;
          }
          const text = ((parsed.messages || []).slice(-1)[0] || {}).content || '';
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { content: MARK + text.slice(0, 12) } }] }));
        });
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(PAGE);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function evalIn(cdp, sessionId, expression, contextId) {
  const r = await cdp.send('Runtime.evaluate',
    Object.assign({ expression, returnByValue: true, awaitPromise: true },
      contextId ? { contextId } : {}), sessionId);
  if (r.exceptionDetails) {
    throw new Error(`eval failed: ${r.exceptionDetails.text} ${(r.exceptionDetails.exception || {}).description || ''}`);
  }
  return r.result ? r.result.value : undefined;
}

(async () => {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  // 装的是 dist/ 的副本：遥测端点指到本机桩并允许自动化 —— 线上产物永远没有这个字段。
  const RUN_DIST = sandboxDist(DIST, { telemetry: { url: `${base}/functions/v1/bt-ingest` } });
  const chrome = await launchChrome();
  const cdp = await CDP.connect(chrome.port);
  const problems = [];
  const notes = [];

  try {
    const loaded = await cdp.send('Extensions.loadUnpacked', { path: RUN_DIST });
    const extId = loaded && loaded.id;
    if (!extId) throw new Error('Extensions.loadUnpacked 没有回 id');
    // 装的到底是哪个版本 —— 一天下来「你测的是哪版」问了三次，让产物自己说。
    // 同时对照 package.json:两者不一致 = dist/ 是旧的,这条冒烟就在验一个过期的包。
    const distManifest = JSON.parse(require('fs').readFileSync(path.join(DIST, 'manifest.json'), 'utf8'));
    const pkgVersion = require(path.join(__dirname, '..', 'package.json')).version;
    notes.push(`扩展 id ${extId}`);
    notes.push(`装入版本 ${distManifest.version}（package.json 是 ${pkgVersion}，来源 ${DIST}）`);
    if (distManifest.version !== pkgVersion) {
      problems.push(`dist/ 是 ${distManifest.version}、package.json 是 ${pkgVersion} —— 这次冒烟验的是一个过期的包，先 node build.js`);
    }

    // ── 1. service worker 起得来吗（background.js 加载期是否炸掉）────────────
    let swSession = null;
    for (let i = 0; i < 60 && !swSession; i++) {
      const { targetInfos } = await cdp.send('Target.getTargets');
      const sw = targetInfos.find((t) => t.type === 'service_worker' && (t.url || '').includes(extId));
      if (sw) ({ sessionId: swSession } = await cdp.send('Target.attachToTarget', { targetId: sw.targetId, flatten: true }));
      else await sleep(150);
    }
    if (!swSession) { problems.push('service worker 未启动'); }
    notes.push(`service worker ${swSession ? '已启动' : '未启动'}`);

    // ── 2. 三个扩展页面渲染 + 运行期错误 ────────────────────────────────────
    for (const p of ['options/options.html', 'popup/popup.html', 'learn/review.html']) {
      const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      const errs = [];
      const off1 = cdp.on('Runtime.exceptionThrown', (ev, sid) => {
        if (sid === sessionId) errs.push(`EXCEPTION ${(ev.exceptionDetails || {}).text || ''}`);
      });
      await cdp.send('Runtime.enable', {}, sessionId);
      await cdp.send('Page.navigate', { url: `chrome-extension://${extId}/${p}` }, sessionId);
      await sleep(2000);
      const len = await evalIn(cdp, sessionId, 'document.body ? document.body.innerText.trim().length : -1');
      // 弹窗在**未配置**状态下是刻意折叠的（只留一个入口），所以字数会贴着这道门槛。
      // 字数本来就是「页面死没死」的粗代理；对这一页换成真判据：那唯一的入口在不在、
      // 可不可点。一个加载期炸掉的页面满足不了它，而一次正当的文案改动也不会误伤。
      if (p.includes('popup')) {
        // BEL-441 方案 B：未配置时升级为 #popup-quickstart 速启卡（主按钮 #btn-qs-grant +
        // 底部自有 Key 链 #btn-qs-key），#setup-note 退居已配置态的额度警示行。
        const qs = JSON.parse(await evalIn(cdp, sessionId, `(() => {
          const card = document.getElementById('popup-quickstart');
          const btn = document.getElementById('btn-qs-grant');
          const note = document.getElementById('setup-note');
          const cardVis = !!(card && card.getClientRects().length);
          const btnVis = !!(btn && btn.getClientRects().length);
          const noteVis = !!(note && note.getClientRects().length && note.classList.contains('clickable'));
          const vis = (cardVis && btnVis) || noteVis;
          const text = cardVis ? card.textContent.trim().length : (noteVis ? note.textContent.trim().length : 0);
          return JSON.stringify({ vis, cardVis, btnVis, noteVis, text });
        })()`));
        if (!qs.vis || qs.text < 8) {
          problems.push(`未配置时弹窗没给出可点的速启入口：${JSON.stringify(qs)}`
            + ' —— 这一页此刻只剩这一件事可做，它没了就等于什么都没有');
        }
      } else if (!(len > 60)) {
        problems.push(`${p} 几乎是空白页（可见文本 ${len}）—— 加载期就炸了`);
      }
      for (const e of errs) problems.push(`${p}: ${e}`);
      notes.push(`${p} 可见文本 ${len} 字符`);
      off1();
      await cdp.send('Target.closeTarget', { targetId });
    }

    // ── 2b. 设置页真的能用：面板展开、值存得住、重开还在 ─────────────────────
    //
    // 上面那一轮只证明页面没炸。它证明不了「改了字段 → 存储里真的有」这条路 ——
    // 1.5.4 那次事故的形状：全门禁绿着发出去，配置却是空转。写入方式换过几代
    // （旧世界 saveAll 整体覆盖、PR5 起逐字段即写），但「存得住、重开回填、改别的
    // 字段不冲掉」这三条判据对每一代都成立，所以这里只钉判据，不钉机制。
    // 打字仿真的形状跟着写入契约走：真实用户敲键盘发的是 input 事件（见下方
    // API Key 那次真机事故），这里的驱动一律派发 input，不再派发 change。
    {
      const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      await cdp.send('Runtime.enable', {}, sessionId);
      const errs = [];
      const off = cdp.on('Runtime.exceptionThrown', (ev, sid) => {
        if (sid !== sessionId) return;
        const d = ev.exceptionDetails || {};
        // 「Uncaught (in promise)」这行 text 本身不含任何信息 —— 真正的原因在
        // exception.description 里。只报 text 的话，报错等于「出错了」。
        const ex = d.exception || {};
        errs.push([d.text, ex.description || ex.value || '', d.url ? `@${d.url}:${d.lineNumber}` : '']
          .filter(Boolean).join(' | ').replace(/\s+/g, ' ').slice(0, 240));
      });
      await cdp.send('Page.navigate', { url: `chrome-extension://${extId}/options/options.html` }, sessionId);
      await sleep(2500);

      // 新引擎条目真的出现在下拉里 —— 注册表加一条却渲染不出来，是另一种全绿的空转。
      const engines = await evalIn(cdp, sessionId,
        `JSON.stringify([...document.getElementById('provider').options].map(o => o.value))`);
      if (!JSON.parse(engines).includes('qwen_mt')) {
        problems.push(`引擎下拉里没有 qwen_mt：${engines}`);
      }
      notes.push(`引擎下拉 ${JSON.parse(engines).length} 项，含 qwen_mt: ${JSON.parse(engines).includes('qwen_mt')}`);

      // 默认必须是折叠的 —— 「默认不设置」这件事，界面上的对应物就是它不占地方。
      const hidden0 = await evalIn(cdp, sessionId, `document.getElementById('advanced-config').hidden`);
      if (hidden0 !== true) problems.push('高级参数面板默认不是折叠的');

      // 点开 → 填值 → 派发 input（真实打字的形状）。数字框是 React 受控框：React
      // 给它们装了 value 跟踪器，普通 el.value=… 会把跟踪器一起更新到新值，随后的
      // input 事件被判成「没有变化」而吞掉 —— 必须走原型上的原生 setter 让跟踪器
      // 看见一次跳变（Playwright/Puppeteer 内部同款手法）。api-key 那条不受此限，
      // 它是 engine-fields 命令式孤岛，直接 addEventListener，不经跟踪器。
      // 2026-09-27 实测：先派 change（六条红），再普通赋值派 input（仍红），
      // 原生 setter + input 才落盘。
      await evalIn(cdp, sessionId, `(() => {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        document.getElementById('btn-advanced').click();
        const t = document.getElementById('adv-temperature');
        set.call(t, '0.7');
        t.dispatchEvent(new Event('input', { bubbles: true }));
        const c = document.getElementById('adv-concurrency');
        set.call(c, '3');
        c.dispatchEvent(new Event('input', { bubbles: true }));
        return 1;
      })()`);
      await sleep(1200);
      const hidden1 = await evalIn(cdp, sessionId, `document.getElementById('advanced-config').hidden`);
      if (hidden1 !== false) problems.push('点了「高级参数」面板没有展开');

      // 落到存储里没有 —— 只看输入框的值等于什么都没验。
      const stored = await evalIn(cdp, sessionId,
        `new Promise(r => chrome.storage.local.get(['reqTemperature','reqConcurrency'], v => r(JSON.stringify(v))))`);
      const sv = JSON.parse(stored);
      if (Number(sv.reqTemperature) !== 0.7) problems.push(`reqTemperature 没存住: ${stored}`);
      if (Number(sv.reqConcurrency) !== 3) problems.push(`reqConcurrency 没存住: ${stored}`);

      // ── API Key 只敲 input、**不失焦**，也必须落盘 ────────────────────────
      //
      // 2026-08-29 真机（iPhone 14 Pro / iOS 26.5）：在手机上粘好 API Key 之后直接
      // 锁屏，回到设置页输入框是空的 —— `change` 只在失焦时触发，而锁屏/切 App
      // 根本不给它这个机会。Key 被**静默丢弃**：没有报错、没有提示，用户以为填好了，
      // 看到的却是每段都「翻译失败」。把「配置没保存」伪装成「产品是坏的」。
      //
      // 这条测试当年就写在这个文件里，注释还明明白白写着「saveAll 挂在 change 上，
      // 不是 input」—— 它是**绕着这个 bug 写的**，所以从来抓不到它。现在反过来钉住：
      // 只派发 input，等过防抖，然后读存储。
      await evalIn(cdp, sessionId, `(() => {
        const k = document.getElementById('api-key');
        k.value = 'sk-input-only-no-blur';
        k.dispatchEvent(new Event('input', { bubbles: true }));
        return 1;
      })()`);
      await sleep(1500);   // 防抖 500ms + 写存储的余量
      const keyStored = await evalIn(cdp, sessionId,
        `new Promise(r => chrome.storage.local.get(['apiKey'], v => r(String((v||{}).apiKey || ''))))`);
      if (keyStored !== 'sk-input-only-no-blur') {
        problems.push(`API Key 只敲 input 不失焦时没落盘（存储里是 ${JSON.stringify(keyStored)}）`
          + ' —— 用户粘完 Key 直接锁屏就会静默丢失');
      } else {
        notes.push('API Key 只敲 input、不失焦 → 已落盘 ✓');
      }
      // 收尾：清掉这个假 Key，别污染后面的用例（清空也走 input —— 落盘契约是 input）
      await evalIn(cdp, sessionId, `(() => {
        const k = document.getElementById('api-key');
        k.value = '';
        k.dispatchEvent(new Event('input', { bubbles: true }));
        return 1;
      })()`);
      await sleep(800);

      // 重开页面 —— 回填。漏了这步，用户看到的输入框是空的，下一次改动还会把空值
      // 写回去。所以这里再改一个**别的**字段，然后回来看这两个键还在不在。
      await cdp.send('Page.navigate', { url: `chrome-extension://${extId}/options/options.html` }, sessionId);
      await sleep(2500);
      const back = await evalIn(cdp, sessionId, `document.getElementById('adv-temperature').value`);
      if (String(back) !== '0.7') problems.push(`重开后高级参数没回填（读到 ${JSON.stringify(back)}）`);
      await evalIn(cdp, sessionId, `(() => {
        const f = document.getElementById('font-size');
        f.value = f.options[f.options.length - 1].value;
        f.dispatchEvent(new Event('change', { bubbles: true }));
        return 1;
      })()`);
      await sleep(1200);
      const after = JSON.parse(await evalIn(cdp, sessionId,
        `new Promise(r => chrome.storage.local.get(['reqTemperature','reqConcurrency'], v => r(JSON.stringify(v))))`));
      if (Number(after.reqTemperature) !== 0.7 || Number(after.reqConcurrency) !== 3) {
        problems.push(`改别的字段把高级参数冲掉了: ${JSON.stringify(after)} —— 别的字段的写入路径覆盖了它们`);
      }

      // ── 一把 key 配好全部：写进去的三组，必须扛得住下一次 saveAll ──────────
      //
      // 这是这个功能唯一的高危回归，而且**只在真浏览器里成立** —— 它是 DOM 回填的
      // 问题，纯函数层测不到。组件只返回 patch，由 applyQuickSetup 先回填控件再
      // saveAll()；少回填一个控件，用户手上的表现就是「我配好了，过一分钟又没了」。
      //
      // 三条连通性测试在这里必定失败（配的是注册表里的真实 host，这台机器上打不通），
      // 无所谓 —— 写入在测试之前就已经发生，而这一幕验的正是写入活不活得下来。
      const qsHave = await evalIn(cdp, sessionId, `!!document.getElementById('qs-apply')`);
      // 2026-09-17：一键卡里没有「实时转写（可选）」那一格了 —— 实时转写固定为设备内置，这一格没有对象
      if (await evalIn(cdp, sessionId, `!!document.getElementById('qs-live')`)) problems.push('一键卡里又出现了 #qs-live（实时转写格）—— 实时转写已固定为设备内置，云端实时档已下线');
      if (!qsHave) {
        problems.push('设置页上没有「一把 key 配好全部」的按钮 —— 卡没渲染');
      } else {
        // 申请入口：注册表里的 keyUrl 要真的走到 DOM 上。这条只有真浏览器验得了 ——
        // 中间隔着 build.js 生成器的 allowlist（漏字段不会有任何测试红）与渲染器的
        // hidden 分支（没有地址就整行隐藏，看起来和「没做」一模一样）。
        const link = JSON.parse(await evalIn(cdp, sessionId, `(() => {
          const a = document.getElementById('qs-key-link');
          return JSON.stringify({ has: !!a, hidden: a ? a.hidden : null,
            href: a ? a.getAttribute('href') : '', text: a ? a.textContent.trim() : '' });
        })()`));
        if (!link.has || link.hidden || !/^https:\/\//.test(link.href || '')) {
          problems.push('一键配置里没有可用的「去申请 key」入口：' + JSON.stringify(link)
            + ' —— 注册表的 keyUrl 没走到 DOM（多半是 build.js 生成器的 allowlist 漏了）');
        }

        await evalIn(cdp, sessionId, `(() => {
          const k = document.getElementById('qs-key');
          k.value = 'sk-smoke-test';
          document.getElementById('qs-apply').click();
          return 1;
        })()`);
        await sleep(2500);
        const wrote = JSON.parse(await evalIn(cdp, sessionId,
          `new Promise(r => chrome.storage.local.get(['provider','ttsEngine','ttsMode','sttEngine'], v => r(JSON.stringify(v))))`));
        if (!wrote.ttsEngine || !wrote.sttEngine || wrote.ttsMode !== 'assist') {
          problems.push(`一键配置没把三组写进去: ${JSON.stringify(wrote)}`);
        } else {
          // 改一个完全无关的字段 —— 旧世界这会触发整体覆盖式的 saveAll()，
          // 一键配置只要少回填一个控件就被冲掉；现在逐字段写入，这一幕退守为
          // 回归钉：写入路径不许重新长出「改 A 丢 B」的形状。
          await evalIn(cdp, sessionId, `(() => {
            const f = document.getElementById('font-size');
            f.value = f.options[0].value;
            f.dispatchEvent(new Event('change', { bubbles: true }));
            return 1;
          })()`);
          await sleep(1200);
          const still = JSON.parse(await evalIn(cdp, sessionId,
            `new Promise(r => chrome.storage.local.get(['provider','ttsEngine','ttsMode','sttEngine'], v => r(JSON.stringify(v))))`));
          // 配好之后的出口。翻译那一路在这台机器上打不通（配的是真实 host），所以
          // 这里只验**它没有在失败时冒出来** —— 一个「去用吧」出现在三条红勾下面，
          // 比没有出口更糟。成功路径由 test/quick-setup.test.js 的分支断言覆盖。
          const tryState = JSON.parse(await evalIn(cdp, sessionId, `(() => {
            const b = document.getElementById('qs-try');
            return JSON.stringify({ has: !!b, hidden: b ? b.hidden : null,
              text: b ? b.textContent.trim() : '' });
          })()`));
          if (!tryState.has) {
            problems.push('设置页的一键配置里没有「去用」按钮（#qs-try）—— showTry 没接上');
          } else if (!tryState.hidden) {
            problems.push('翻译自检失败，却还是把「去用」的出口露了出来：' + JSON.stringify(tryState)
              + ' —— 那会把失败推迟到一个更难解释的地方发生');
          }

          let drift = 0;
          for (const k of ['provider', 'ttsEngine', 'ttsMode', 'sttEngine']) {
            if (still[k] !== wrote[k]) {
              drift++;
              problems.push(`改别的字段把一键配置冲掉了：${k} ${JSON.stringify(wrote[k])} → ${JSON.stringify(still[k])}`
                + ' —— applyQuickSetup 少回填了一个控件');
            }
          }
          // 打出来，否则「这一幕跑没跑」和「跑了并且通过」在输出上一模一样。
          console.log('一键配置 写入→改别的字段后仍是 ' + JSON.stringify(still)
            + (drift ? ' ✗' : ' ✓'));
        }
      }
      notes.push(`高级参数 存→重开→改别的字段后仍是 ${JSON.stringify(after)}`);

      // ── 2c 幕：一键配置与逐引擎配置永不同屏，且不许按过期快照覆盖 ────────────
      //
      // 这一整套 smoke 在此之前**一次都没点过 #mode-detail**，而这次的裁定正是一条
      // 渲染可见性的不变量。判据一律用 getClientRects —— 读 el.hidden 正是把一个
      // CSS 泄漏送上 App Store 的那种读法。
      const vis = `(el=>!!(el&&el.getClientRects().length))`;
      // 「永不同屏」说的是**一键配置卡 vs 逐引擎配置控件**，不是「快速模式下只许有
      // 一张卡」。原来这份清单里还有 learn-card（采集）和 sync-section（登录）——
      // 它们跟引擎配置毫无关系，只是当初被顺手打上了 adv-only。
      // 那个误分组的代价是实打实的：默认模式下**采集开关和登录入口都看不见**，
      // 而官网上那两个按钮（「去打开采集」「打开设置去登录」）正是往那里送人的
      // （2026-09-01 / 09-02 两次真机实测）。清单收回它真正管的那几个。
      // 2026-09-17 设置页信息架构：转写成了自己的槽卡 stt-card；「快速 / 详细」只管「引擎与密钥」一节。
      // BEL-371：朗读/转写已归属独立分栏 #sec-langpacks（与 App 对齐），不再受「一键/分项」隐藏；
      // 「一键/分项」仅互斥控制 #sec-engines 内的 #quick-setup-card 与 #engine-card。
      const ENGINE_CARDS = ['engine-card'];
      // BEL-357 / BEL-371：设置页采用 720px 5 顶侧栏单 pane 外壳；逐组切侧栏检验「快速档只收起 #sec-engines 的引擎槽卡，其余组内容始终可见」。
      const mode1 = JSON.parse(await evalIn(cdp, sessionId, `(async ()=>{const vis=${vis};
        const go=(sec)=>{const b=document.querySelector('#settings-nav [data-sec="'+sec+'"]');if(b)b.click();};
        const wait=()=>new Promise(r=>setTimeout(r,80));
        // 当前在 sec-engines（宽窗默认落点）
        const quick=vis(document.getElementById('quick-setup-card'));
        const adv=${JSON.stringify(ENGINE_CARDS)}.filter(id=>vis(document.getElementById(id)));
        go('sec-features'); await wait();
        const learn=vis(document.getElementById('learn-card'));
        const docs=vis(document.getElementById('docs-card'));
        go('sec-langpacks'); await wait();
        const review=vis(document.getElementById('review-card'));
        const ttsMode=vis(document.getElementById('tts-mode'));
        const ttsVoice=vis(document.getElementById('tts-voice'));
        const daily=vis(document.getElementById('learn-daily-new'));
        const sttInQuick=vis(document.getElementById('stt-engine'));
        go('sec-account'); await wait();
        const sync=vis(document.getElementById('sync-section'));
        const data=vis(document.getElementById('data-card'));
        const cache=vis(document.getElementById('cache-card'));
        // 切回引擎子页继续后续详细档验收
        go('sec-features'); await wait();
        const row=document.getElementById('wide-engine-keys-row')||document.getElementById('engine_keys_row');
        if(row)row.click(); await wait();
        return JSON.stringify({quick,adv,learn,sync,review,ttsMode,ttsVoice,daily,data,cache,docs,sttInQuick});})()`));
      for (const [k, label] of [['review', '复习卡 #review-card'], ['ttsMode', '语音模式 #tts-mode'], ['ttsVoice', '音色 #tts-voice'], ['daily', '每日新卡 #learn-daily-new'], ['sttInQuick', '整段转写 #stt-engine'], ['data', '学习库 #data-card'], ['cache', '缓存 #cache-card'], ['docs', '文档翻译 #docs-card']]) {
        if (!mode1[k]) problems.push(`快速视图里 ${label} 不可见 —— 2026-09-17 / BEL-371 起「快速 / 详细」只管 #sec-engines 一节，其余分栏永远可见`);
      }
      if (!mode1.quick || mode1.adv.length) {
        problems.push(`快速视图不对：一键卡 ${mode1.quick}，却露着 ${mode1.adv.join('/') || '（无）'}`);
      }
      if (!mode1.learn) {
        problems.push('快速视图里采集开关（#learn-card）不可见 —— 官网那个「去打开采集」'
          + '把人送到这里，而开关藏着');
      }
      if (!mode1.sync) {
        problems.push('快速视图里登录入口（#sync-section）不可见 —— 引导里那个'
          + '「打开设置去登录」把人送到这里，而登录框藏着');
      }
      // N24v2：一键 / 分项互切时经 LearnDialog.confirm 二次确认，确认后再验收详细档。
      await evalIn(cdp, sessionId, `(async () => {
        document.getElementById('mode-detail').click();
        await new Promise((r) => setTimeout(r, 150));
        const ok = document.querySelector('.ld-box .ld-ok');
        if (ok) ok.click();
        return 1;
      })()`);
      await sleep(400);
      const mode2 = JSON.parse(await evalIn(cdp, sessionId, `(()=>{const vis=${vis};
        // 四组 × 四个字段。id 齐全只是**必要**条件：谁把某一组重新手写回去，id 照样
        // 都在。真正要守的是「四组都由 learn/engine-fields.js 生成」，判据是它的输出
        // 标记 .ef-slot —— 手写的 markup 没有这个类。
        const need=['provider','api-key','api-base-url','api-model',
          'tts-engine','tts-api-key','tts-base-url','tts-model',
          'notes-provider','notes-api-key','notes-base-url','notes-model',
          'stt-engine','stt-api-key','stt-base-url','stt-model'];
        return JSON.stringify({quick:vis(document.getElementById('quick-setup-card')),
          engine:vis(document.getElementById('engine-card')),
          missing:need.filter(id=>!document.getElementById(id)),
          slots:document.querySelectorAll('.ef-slot').length,
          text:document.body.innerText.trim().length});})()`));
      if (mode2.quick) {
        problems.push('详细视图里一键卡还在 —— 一键配置与逐引擎配置同屏');
      } else if (!mode2.engine) {
        problems.push('详细视图里翻译引擎卡不见了');
      } else if (mode2.slots !== 4) {
        problems.push(`设置页只有 ${mode2.slots} 组由共用组件生成，期望 4（翻译/朗读/解析/转写）`
          + ' —— 有一组被重新手写了，以后加字段它不会跟着长出来');
      } else if (mode2.missing.length) {
        // 组件生成 DOM 这条新路径必须真的产出 saveAll() 要读的那些 id。少一个，
        // saveAll 会在 assertSaveFields 抛错 —— 但那要等用户去改一个字段才发生。
        problems.push('详细视图里缺少核心控件：' + mode2.missing.join(', ')
          + ' —— EngineFields 没渲染出 saveAll() 需要的 id');
      } else if (mode2.text < 60) {
        problems.push(`详细视图可见文本只有 ${mode2.text} 字符 —— 是不是加载期就炸了`);
      } else {
        console.log(`详细视图 ✓ 一键卡已隐藏，4 组均由共用组件生成、16 个核心控件齐全，可见文本 ${mode2.text} 字符`);
      }

      // ★ 过期快照：这一条在改之前的代码上是**红**的。
      // 在「详细」里敲一把 key（只发 input，不失焦），切回「快速」，用一键卡配一次。
      // 一键卡若按加载时的快照判「翻译没配过」，就会把刚敲的那把 key 覆盖掉。
      await evalIn(cdp, sessionId, `(()=>{const k=document.getElementById('api-key');
        k.value='sk-typed-by-hand'; k.dispatchEvent(new Event('input',{bubbles:true})); return 1})()`);
      await sleep(900);
      await evalIn(cdp, sessionId, `(async () => {
        document.getElementById('mode-quick').click();
        await new Promise((r) => setTimeout(r, 150));
        const ok = document.querySelector('.ld-box .ld-ok');
        if (ok) ok.click();
        return 1;
      })()`);
      await sleep(300);
      await evalIn(cdp, sessionId, `(()=>{const k=document.getElementById('qs-key');
        k.value='sk-pasted-into-card'; document.getElementById('qs-apply').click(); return 1})()`);
      await sleep(2600);
      const kept = JSON.parse(await evalIn(cdp, sessionId,
        `new Promise(r => chrome.storage.local.get(['apiKey'], v => r(JSON.stringify(v))))`));
      if (kept.apiKey !== 'sk-typed-by-hand') {
        problems.push(`一键卡按过期快照覆盖了用户刚输入的 key：期望 sk-typed-by-hand，`
          + `实际 ${JSON.stringify(kept.apiKey)} —— settings 快照没有在点击那一刻现读`);
      } else {
        console.log('过期快照 ✓ 一键卡读到了「详细」里刚敲的 key，没有覆盖它');
      }

      // ── BEL-358（选项 3D）：6 项结构化高级参数（零原始 JSON #adv-custom 输入框）──
      const hasRawCustom = await evalIn(cdp, sessionId, `!!document.getElementById('adv-custom')`);
      if (hasRawCustom) {
        problems.push('选项 3D 已下线原始 JSON 输入框，但 DOM 里仍存在 #adv-custom');
      } else {
        await evalIn(cdp, sessionId, `(() => {
          const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          const setTa = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
          if (document.getElementById('advanced-config').hidden) document.getElementById('btn-advanced').click();
          const m = document.getElementById('adv-max-tokens');
          set.call(m, '4096');
          m.dispatchEvent(new Event('input', { bubbles: true }));
          m.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
          const pr = document.getElementById('adv-translation-prompt');
          setTa.call(pr, 'Keep Ada untouched.');
          pr.dispatchEvent(new Event('input', { bubbles: true }));
          pr.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
          return 1;
        })()`);
        await sleep(900);
        const storedAdv = JSON.parse(await evalIn(cdp, sessionId,
          `new Promise(r => chrome.storage.local.get(['reqMaxTokens','reqTranslationPrompt'], v => r(JSON.stringify(v))))`));
        if (Number(storedAdv.reqMaxTokens) !== 4096 || storedAdv.reqTranslationPrompt !== 'Keep Ada untouched.') {
          problems.push(`结构化高级参数未落盘: ${JSON.stringify(storedAdv)}`);
        } else {
          notes.push('选项 3D 结构化高级参数（零 #adv-custom）落盘 ✓');
        }
        await evalIn(cdp, sessionId,
          `new Promise(r => chrome.storage.local.remove(['reqMaxTokens','reqTranslationPrompt'], () => r(1)))`);
      }

      // ── BEL-376 Class 3：扩展 options 控件 rendered 高度与深色未开开关对比度 ──
      const extBoxes = JSON.parse(await evalIn(cdp, sessionId, `(() => {
        const out = [];
        for (const el of document.querySelectorAll('.options-shell .ef-row > select, .options-shell .ef-row input:not([type="checkbox"]):not([type="range"]):not([type="hidden"]), .options-shell .adv-params-panel select, .options-shell .adv-params-panel input:not([type="checkbox"]):not([type="hidden"])')) {
          if (!el.getClientRects().length) continue;
          const r = el.getBoundingClientRect();
          out.push({ id: el.id || el.tagName, h: Math.round(r.height), w: Math.round(r.width) });
        }
        return JSON.stringify(out);
      })()`));
      if (extBoxes.length < 4 || extBoxes.some((b) => b.h < 30 || b.h > 64)) {
        problems.push(`扩展 options 表单控件渲染高度异常（防 128px 拉伸，BEL-376 Class 3）: ${JSON.stringify(extBoxes)}`);
      } else {
        notes.push(`扩展 options ${extBoxes.length} 个表单控件高度正常（${Math.min(...extBoxes.map((b) => b.h))}..${Math.max(...extBoxes.map((b) => b.h))}px）✓`);
      }
      await cdp.send('Emulation.setEmulatedMedia',
        { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, sessionId);
      await sleep(80);
      const swDark = JSON.parse(await evalIn(cdp, sessionId, `(async () => {
        const nav = document.querySelector('#settings-nav [data-sec="sec-features"]');
        if (nav) nav.click();
        await new Promise((r) => setTimeout(r, 80));
        const label = [...document.querySelectorAll('.options-shell .switch')].find((el) => el.getClientRects().length);
        if (!label) return JSON.stringify({ found: false });
        const inp = label.querySelector('input[type="checkbox"]');
        const slider = label.querySelector('.slider');
        if (!inp || !slider) return JSON.stringify({ found: false });
        const was = inp.checked;
        if (was) {
          inp.checked = false;
          slider.offsetWidth;
        }
        try { document.getAnimations().forEach((a) => { try { a.finish(); } catch (_) {} }); } catch (_) {}
        await new Promise((r) => setTimeout(r, 40));
        const cs = getComputedStyle(slider);
        const card = label.closest('.card') || label.parentElement;
        const cardCs = getComputedStyle(card);
        const out = { found: true, bg: cs.backgroundColor, cardBg: cardCs.backgroundColor };
        if (was) inp.checked = true;
        return JSON.stringify(out);
      })()`));
      await cdp.send('Emulation.setEmulatedMedia', { features: [] }, sessionId);
      if (!swDark.found) {
        problems.push('扩展 options 深色开关检查找不到可见 .switch');
      } else {
        const sr = ratio(swDark.bg, swDark.cardBg);
        if (sr < 1.8) {
          problems.push(`扩展 options 深色未开开关对比度不足（${swDark.bg} on ${swDark.cardBg} = ${sr.toFixed(2)}:1 < 1.8:1）`);
        } else {
          notes.push(`扩展 options 深色开关对比度 ${sr.toFixed(2)}:1 ✓`);
        }
      }

      for (const e of errs) problems.push(`options 交互期异常: ${e}`);
      off();
      await cdp.send('Target.closeTarget', { targetId });
      // 这一段往存储里写了东西，后面那段翻译要的是干净配置，所以清掉。
      if (swSession) {
        await evalIn(cdp, swSession,
          `new Promise(r => chrome.storage.local.remove(['reqTemperature','reqConcurrency'], () => r(1)))`);
      }
    }

    // ── 3. 配置成用户那种形状：custom_chat + 自填完整端点 ────────────────────
    // BEL-257/352：前幕一键配置写入了 apiKeyOwner='qwencloud'，切到 custom_chat 时须同步更新
    // apiKeyOwner，否则 RequestShape 会按真实安全守卫拦截 key_owner_mismatch。
    if (swSession) {
      await evalIn(cdp, swSession, `new Promise(r => chrome.storage.local.set(${JSON.stringify({
        provider: 'custom_chat', apiKey: 'smoke-key', apiKeyOwner: 'custom_chat',
        apiBaseUrl: `${base}/v1/chat/completions`, apiModel: 'smoke-model',
        targetLang: 'zh-CN', enabled: true, showFab: true,
      })}, () => r(1)))`);
    }

    // ── 4. 打开网页，点翻译，看页面上有没有真的出现译文 ──────────────────────
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const isolated = new Set();
    const offCtx = cdp.on('Runtime.executionContextCreated', (p, sid) => {
      if (sid === sessionId && p.context.auxData && p.context.auxData.type === 'isolated') isolated.add(p.context.id);
    });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send('Page.navigate', { url: `${base}/page.html` }, sessionId);

    let ctxId = null;
    for (let i = 0; i < 80 && !ctxId; i++) {
      for (const id of [...isolated].reverse()) {
        try {
          if (await evalIn(cdp, sessionId, "typeof WebpageTranslator === 'object'", id)) { ctxId = id; break; }
        } catch (_) { /* stale */ }
      }
      if (!ctxId) await sleep(150);
    }
    if (!ctxId) {
      problems.push('内容脚本从未就绪 —— WebpageTranslator 没出现（IIFE 在加载期炸了？）');
    } else {
      await evalIn(cdp, sessionId, `WebpageTranslator.enable(${JSON.stringify({
        provider: 'custom_chat', apiKey: 'smoke-key',
        apiBaseUrl: `${base}/v1/chat/completions`, apiModel: 'smoke-model',
        targetLang: 'zh-CN',
      })}); true`, ctxId);

      let got = '';
      for (let i = 0; i < 100; i++) {
        got = await evalIn(cdp, sessionId,
          `Array.from(document.querySelectorAll('.mt-translation')).map(n => n.innerText).join(' | ')`, ctxId);
        if (got && got.includes(MARK)) break;
        await sleep(200);
      }
      if (got && got.includes(MARK)) notes.push(`页面译文: ${got.slice(0, 80)}`);
      else problems.push(`页面上没有出现译文（.mt-translation = ${JSON.stringify(got)}）`);

      // 走的哪条路 —— 端点故意不给 CORS 头，通得过就只可能是后台。
      const diag = await evalIn(cdp, sessionId,
        `(async () => { const d = {}; try { await TranslationAPI.translate('Hello there.', 'zh-CN', 'custom_chat',
           'smoke-key', ${JSON.stringify(`${base}/v1/chat/completions`)}, 'smoke-model', { noCache: true, diag: d }); }
           catch (e) { d.error = String(e && e.message || e); } return JSON.stringify(d); })()`, ctxId);
      notes.push(`诊断: ${diag}`);
      const d = JSON.parse(diag || '{}');
      if (d.route !== 'proxy') {
        problems.push(`通路是 ${JSON.stringify(d.route)}，期望 proxy —— 端点没有 CORS 头，直连本就该被挡`);
      }
      // 表外的 host 只该发协议要求的最小必要字段。这一行报的是真实发出的键，
      // 所以「多发了什么」在失败时是直接可读的，不用回去翻服务端日志。
      notes.push(`请求体字段: ${JSON.stringify(d.bodyKeys)}（能力表命中: ${d.paramRow || '无 —— 走最小必要集'}）`);
      if (d.bodyKeys && d.bodyKeys.some((k) => k !== 'model' && k !== 'messages')) {
        problems.push(`表外端点收到了可选字段: ${d.bodyKeys.join(',')} —— 最小必要集只该有 model 与 messages`);
      }

      // ── 4b. 遥测真的到达了吗（telemetry-design §8 —— 这条承诺此前只写在文档里）────
      // track() 只入队，满 10 条或 60 s 才自己 flush；这里显式 flush，不等定时器。
      await evalIn(cdp, sessionId, `MTTelemetry.flush()`, ctxId);
      let okEv = null;
      for (let i = 0; i < 40 && !okEv; i++) {
        okEv = ingest.find((e) => e.name === 'translate_ok' && e.props && e.props.kind === 'page');
        if (!okEv) await sleep(200);
      }
      if (!okEv) problems.push(`遥测桩没有收到 translate_ok{kind:page}（收到的: ${ingest.map((e) => e.name).join(',') || '无'}）—— <all_urls> 那块 content_scripts 没带 learn/telemetry.js？`);
      else {
        const flat = JSON.stringify(okEv);
        if (/http|@|Spaced repetition|forgetting curve/i.test(flat.replace(okEv.install_id || '', ''))) {
          problems.push(`translate_ok 事件里带了 URL / 邮箱 / 页面文本: ${flat.slice(0, 200)}`);
        } else notes.push(`遥测: translate_ok{kind:page} 到达（host ${okEv.host}, v ${okEv.v}），无 URL / 文本字段`);
      }
    }

    // ── 5. 先翻译、**后**打开采集 —— 交接块引导的正是这条路 ────────────────
    //
    // 这一段验的是：翻完之后再把采集打开，页面上**已经有的**那些译文会不会被补
    // 登记进采集器。原来不会 —— LearnCollector.observe 只在渲染那一刻被调用，而
    // 采集关着时它直接 return。于是我们自己的交接块（「译文出来了 → 去打开采集
    // 学习材料」）把人送进去，复习页永远是「还没有学习材料 · 总计 0」，而没有
    // 任何一层会说话（2026-09-02 用户实测）。
    //
    // 判据是 chrome.storage.local 里真的多出了 outbox 条目，不是「函数被调到了」。
    if (ctxId && swSession) {
      // 采集在**全新安装**上默认就开着（2026-09-02 起）。这里先回读它 —— 断言的是
      // 「装完就是开的」，不是「我们刚把它打开」。读到没开就说明 onInstalled 那条
      // 没生效，那比后面的补登记更靠前、也更严重。
      const seeded = await evalIn(cdp, swSession,
        `new Promise(r => chrome.storage.local.get(['learnEnabled'], (o) => r(String(o && o.learnEnabled))))`);
      notes.push(`全新安装的采集开关: ${seeded}`);
      if (seeded !== 'true') {
        problems.push(`全新安装之后 learnEnabled = ${seeded}，期望 true —— `
          + '整条引导是「先翻译、后看卡」，采集不默认开着的话第一次看必然是空的');
      }
      // 再把「后开采集」那条路也走一遍（老用户、或自己关了又开的人）：先关再开，
      // 页面上已有的译文必须被补登记进来。
      await evalIn(cdp, swSession,
        `new Promise(r => chrome.storage.local.set({ learnEnabled: false }, () => r(1)))`);
      await sleep(400);
      await evalIn(cdp, swSession,
        `new Promise(r => chrome.storage.local.set({ learnEnabled: true }, () => r(1)))`);
      // onChanged 是异步送达内容脚本的；再给 dwell 一点时间累积。
      await sleep(1200);
      const before = await evalIn(cdp, sessionId,
        `(async () => { const n = await LearnCollector.flush(); return String(n); })()`, ctxId);
      let items = 0;
      for (let i = 0; i < 25 && !items; i++) {
        const raw = await evalIn(cdp, swSession,
          `new Promise(r => chrome.storage.local.get(null, (o) => r(JSON.stringify(
             Object.keys(o).filter(k => k.startsWith('lq:') && k !== 'lq:index' && k !== 'lq:dropped')
               .reduce((a, k) => a + ((o[k] && o[k].items && o[k].items.length) || 0), 0)))))`);
        items = Number(JSON.parse(raw || '0')) || 0;
        if (!items) { await sleep(400); await evalIn(cdp, sessionId, `LearnCollector.flush()`, ctxId); }
      }
      notes.push(`后开采集：flush 首次写入 ${before} 条，outbox 合计 ${items} 条`);
      if (!items) {
        problems.push('先翻译、后打开采集 → outbox 里一条都没有 —— 交接块把人送去打开采集，'
          + '回来却是「还没有学习材料」');
      }
    }
    offCtx();

    // ── 6. 一把错的 key：401 ⇒ 引擎停机、页面说「key 被拒」、点了去引擎块（第八期）────
    //
    // 起因：5 天里 308 条 translate_fail 来自同一台机器 —— 401，每段砸一次，界面上没有
    // 一个出口。判据照 verify-grant.js：停机 = 同一段不被请求第二次；文案 = 与共享的
    // haltMessage('auth') 逐字相同、且没有段落退回普通重试句；落点 = 点击打开的 URL 以
    // options.html#engine 结尾（window.open 打桩读回）；遥测 = translate_fail{auth} 恰好
    // 一条（单段页）且停机后不再增长。
    if (swSession) {
      mode.auth401 = true;
      const t6 = await cdp.send('Target.createTarget', { url: 'about:blank' });
      const s6 = (await cdp.send('Target.attachToTarget', { targetId: t6.targetId, flatten: true })).sessionId;
      const iso6 = new Set();
      const off6 = cdp.on('Runtime.executionContextCreated', (p, sid) => {
        if (sid === s6 && p.context.auxData && p.context.auxData.type === 'isolated') iso6.add(p.context.id);
      });
      await cdp.send('Page.enable', {}, s6);
      await cdp.send('Runtime.enable', {}, s6);
      await cdp.send('Page.navigate', { url: `${base}/one.html` }, s6);
      let c6 = null;
      for (let i = 0; i < 80 && !c6; i++) {
        for (const id of [...iso6].reverse()) {
          try { if (await evalIn(cdp, s6, "typeof WebpageTranslator === 'object'", id)) { c6 = id; break; } } catch (_) {}
        }
        if (!c6) await sleep(150);
      }
      if (!c6) problems.push('第六幕：内容脚本从未就绪');
      else {
        await evalIn(cdp, s6, `window.__mtOpened = ''; window.open = (u) => { window.__mtOpened = String(u); return null; }; true`, c6);
        await evalIn(cdp, s6, `WebpageTranslator.enable(${JSON.stringify({
          provider: 'custom_chat', apiKey: 'bad-key',
          apiBaseUrl: `${base}/v1/chat/completions`, apiModel: 'smoke-model', targetLang: 'zh-CN',
        })}); true`, c6);
        const want = await evalIn(cdp, s6, "((typeof FailSurface !== 'undefined' && FailSurface.row && FailSurface.row('auth')) ? FailSurface.row('auth').text : TranslationCore.haltMessage('auth'))", c6);
        const plain = await evalIn(cdp, s6, 'TranslationCore.MSG.error', c6);
        let shown = [];
        for (let i = 0; i < 60; i++) {
          shown = await evalIn(cdp, s6, `[...document.querySelectorAll('.mt-translation')].map(e => e.textContent)`, c6) || [];
          if (shown.some((x) => x === want)) break;
          await sleep(200);
        }
        // 再给引擎几拍：不停机的话这几拍里就会出现重复请求。
        await sleep(2500);
        const dup = new Map();
        for (const x of chatSeen) dup.set(x, (dup.get(x) || 0) + 1);
        const repeated = [...dup.entries()].filter(([, n]) => n > 1);
        if (!chatSeen.length) problems.push('第六幕：401 端点一次请求都没收到 —— 这一幕什么也没证明');
        else if (repeated.length) problems.push(`401 之后还在重试：${repeated.length} 段被请求了多次（最多 ${Math.max(...repeated.map(([, n]) => n))} 次）—— 引擎没停机`);
        else notes.push(`401 停机：${chatSeen.length} 次请求覆盖 ${dup.size} 段，没有任何一段被重试`);
        if (!want || want === plain) problems.push('auth 的停机文案与普通失败文案相同，或者是空的');
        if (!shown.some((x) => x === want)) problems.push(`页面上没有 auth 那一行。期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(shown.slice(0, 3))}`);
        else notes.push('页面上显示了「key 被拒」那一行，与共享文案逐字相同');
        if (shown.some((x) => x === plain)) problems.push('401 之后还有段落显示普通「翻译失败，点此重试」—— 重试同一把错 key 没有意义');
        const opened = await evalIn(cdp, s6, `(() => { const el = [...document.querySelectorAll('.mt-translation')].find(e => e.textContent === ${JSON.stringify(want)}); if (el) el.click(); return window.__mtOpened; })()`, c6);
        if (!/options\/options\.html#engine$/.test(String(opened))) problems.push(`点击停机行打开的是 ${JSON.stringify(opened)}，期望 …options/options.html#engine`);
        else notes.push('点击停机行 → options.html#engine');
        // 遥测：距上一次 flush 要 > 5 s（软锁），否则这次 flush 被推回定时器。
        await sleep(5200);
        await evalIn(cdp, s6, `MTTelemetry.flush()`, c6);
        let fails = [];
        for (let i = 0; i < 40; i++) {
          fails = ingest.filter((e) => e.name === 'translate_fail' && e.props && e.props.code === 'auth');
          if (fails.length) break;
          await sleep(200);
        }
        if (fails.length !== 1) problems.push(`translate_fail{code:auth} 收到 ${fails.length} 条，单段页期望恰好 1 条（status ${fails.map((e) => e.props.status).join(',')}）`);
        else if (fails[0].props.status !== 401) problems.push(`translate_fail{auth} 的 status 是 ${fails[0].props.status}，期望 401`);
        else notes.push('遥测: translate_fail{code:auth,status:401} 恰好一条');
        await sleep(5200);
        await evalIn(cdp, s6, `MTTelemetry.flush()`, c6);
        await sleep(600);
        const later = ingest.filter((e) => e.name === 'translate_fail' && e.props && e.props.code === 'auth').length;
        if (later !== fails.length) problems.push(`停机后 translate_fail{auth} 还在增长：${fails.length} → ${later}`);
      }
      off6();
      mode.auth401 = false;
    }

    // ── 7. 真在用之后，译文末尾出一行「今天读过的句子，去复习 →」（第八期 C 起；2026-09-25 §3.12 三轮改写）──
    //
    // 种 mtOkSessions:2 + 一个过去的日子（「真在用」= ≥3 次且 ≥2 个本地日）→ 翻一页 → 行恰好一条、
    // 在最后一段之下、今天记进 mtRowDays → 滚进视口停 1.5 s → 点 × → mtRatingAskedAt 落盘、行消失、
    // 遥测桩收到 review_nudge{shown}、{seen}、{dismiss}。`seen` 是这一幕唯一能证明「真被看见」的数：
    // 09-25 之前只有 shown，而 shown 在行被插进页面时就记了。Chrome 上这一行打开扩展复习页（开了学习才出）。
    if (swSession) {
      const t7 = await cdp.send('Target.createTarget', { url: 'about:blank' });
      const s7 = (await cdp.send('Target.attachToTarget', { targetId: t7.targetId, flatten: true })).sessionId;
      const iso7 = new Set();
      const off7 = cdp.on('Runtime.executionContextCreated', (p, sid) => {
        if (sid === s7 && p.context.auxData && p.context.auxData.type === 'isolated') iso7.add(p.context.id);
      });
      await cdp.send('Page.enable', {}, s7);
      await cdp.send('Runtime.enable', {}, s7);
      await cdp.send('Page.navigate', { url: `${base}/page.html` }, s7);
      let c7 = null;
      for (let i = 0; i < 80 && !c7; i++) {
        for (const id of [...iso7].reverse()) {
          try { if (await evalIn(cdp, s7, "typeof WebpageTranslator === 'object' && typeof MTFeedback === 'object'", id)) { c7 = id; break; } } catch (_) {}
        }
        if (!c7) await sleep(150);
      }
      if (!c7) problems.push('第七幕：内容脚本从未就绪（MTFeedback 没进 <all_urls> 那块？）');
      else {
        await evalIn(cdp, s7, `new Promise((r) => chrome.storage.local.set({ mtOkSessions: 2, mtOkDays: ['2020-01-01'] }, () => chrome.storage.local.remove(['mtRatingAskedAt', 'mtRowDays'], () => r(true))))`, c7);
        await evalIn(cdp, s7, `WebpageTranslator.enable(${JSON.stringify({
          provider: 'custom_chat', apiKey: 'smoke-key',
          apiBaseUrl: `${base}/v1/chat/completions`, apiModel: 'smoke-model', targetLang: 'zh-CN',
          learnEnabled: true,
        })}); true`, c7);
        let st = null;
        for (let i = 0; i < 60; i++) {
          st = JSON.parse(await evalIn(cdp, s7, `JSON.stringify((() => {
            const rows = [...document.querySelectorAll('.mt-rate-row')];
            const trs = [...document.querySelectorAll('.mt-translation')];
            const row = rows[0];
            return { rows: rows.length, trs: trs.length,
              afterLast: row && trs.length ? !!(row.compareDocumentPosition(trs[trs.length - 1]) & Node.DOCUMENT_POSITION_PRECEDING) : null,
              text: row ? row.querySelector('.mt-rate-text').textContent : '' };
          })())`, c7));
          if (st.rows === 1 && st.trs >= 2) break;
          await sleep(250);
        }
        if (st.rows !== 1) problems.push(`第七幕：期望恰好 1 行评分提示，实际 ${st.rows}（译文 ${st.trs} 段）`);
        else {
          if (!st.afterLast) problems.push('第七幕：评分行不在最后一段译文之后');
          if (!st.text) problems.push('第七幕：评分行文案为空');
          notes.push(`「去复习」行出现在真在用之后、最后一段译文之下：「${st.text}」`);
          const kind = await evalIn(cdp, s7, `document.querySelector('.mt-rate-row').dataset.mtRowKind`, c7);
          if (kind !== 'review') problems.push(`第七幕：Chrome 上应当是「去扩展复习页」那一种（review），实际 ${kind}`);
          const days = JSON.parse(await evalIn(cdp, s7, `new Promise((r) => chrome.storage.local.get(['mtRowDays'], (o) => r(JSON.stringify((o && o.mtRowDays) || []))))`, c7));
          if (days.length !== 1) problems.push(`第七幕：挂上之后 mtRowDays 应记下今天（1 个日子），实际 ${JSON.stringify(days)}`);
          // 滚进视口、停够 1 秒 —— seen 的判据
          await evalIn(cdp, s7, `document.querySelector('.mt-rate-row').scrollIntoView({ block: 'center' }); true`, c7);
          await sleep(1500);
          await evalIn(cdp, s7, `document.querySelector('.mt-rate-x').click(); true`, c7);
          await sleep(200);
          const after = JSON.parse(await evalIn(cdp, s7, `new Promise((r) => chrome.storage.local.get(['mtRatingAskedAt', 'mtOkSessions'], (o) => r(JSON.stringify({ asked: !!(o && o.mtRatingAskedAt), n: o && o.mtOkSessions, rows: document.querySelectorAll('.mt-rate-row').length }))))`, c7));
          if (after.rows !== 0) problems.push('第七幕：点 × 之后评分行还在');
          if (!after.asked) problems.push('第七幕：点 × 之后 mtRatingAskedAt 没落盘 —— 下一页又会问');
          if (after.n !== 3) problems.push(`第七幕：mtOkSessions 应为 3，实际 ${after.n}`);
          else notes.push('点 × → 行消失、mtRatingAskedAt 落盘、计数 3');
        }
        await sleep(5200);
        await evalIn(cdp, s7, `MTTelemetry.flush()`, c7);
        let acts = [];
        for (let i = 0; i < 40; i++) {
          acts = ingest.filter((e) => e.name === 'review_nudge').map((e) => e.props && e.props.action);
          if (ingest.some((e) => e.name === 'rate_prompt')) problems.push('第七幕：新版本不该再从网页发 rate_prompt');
          if (acts.includes('dismiss')) break;
          await sleep(200);
        }
        if (!acts.includes('shown') || !acts.includes('seen') || !acts.includes('dismiss')) problems.push(`第七幕：遥测桩应收到 review_nudge{shown}、{seen} 与 {dismiss}，实际 ${JSON.stringify(acts)}`);
        else notes.push(`遥测: review_nudge ${acts.join(' → ')}`);
        await evalIn(cdp, s7, `new Promise((r) => chrome.storage.local.remove(['mtOkSessions', 'mtOkDays', 'mtRatingAskedAt', 'mtRowDays'], () => r(true)))`, c7);
      }
      off7();
    }
  } finally {
    try { await cdp.close(); } catch (_) {}
    chrome.cleanup();
    srv.close();
    try { require('fs').rmSync(RUN_DIST, { recursive: true, force: true }); } catch (_) {}
  }

  if (trapHits.length) {
    problems.push(`带 temperature 的请求被发了 ${trapHits.length} 次（字段: ${trapHits.join(' | ')}）`
      + ' —— 127.0.0.1 不在能力表里，一个可选字段都不该发');
  }

  console.log(notes.join('\n'));
  console.log('');
  if (problems.length) {
    console.log('✗ 安装冒烟失败:');
    for (const p of problems) console.log('   ' + p);
    process.exit(1);
  }
  console.log('✓ 真实安装 → 严格 CORS 端点 → 表外走最小必要集（陷阱 0 次命中）→ 页面出译文 → 遥测到达 → 401 停机带出口 → 真在用之后出「去复习」行，全通（通路：扩展后台）');
})().catch((e) => { console.error('smoke failed:', (e && e.stack) || e); process.exit(1); });
