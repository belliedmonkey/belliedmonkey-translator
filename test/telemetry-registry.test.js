// test/telemetry-registry.test.js — 遥测白名单的门禁（docs/telemetry-design.md §3）。
//
// 四件事（第四件 2026-09-19，§3.4：每个事件在每个宿主上真的有发送点 —— 见文件末尾）。
// 前三件：① 服务端读的 events.gen.json 与注册表一致（否则客户端发的东西服务端整条拒，
// 而两边都不报错）；② 表里**永远没有**内容/身份类字段 —— 这是规则 4 的机器判据，
// 不是文档里的一句话；③ 值类型只有那几种，别人加不出「自由文本」这一类。
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { describe, test, ok, eq } = require('./harness');
const ROOT = path.join(__dirname, '..');
const cfg = require(path.join(ROOT, 'build/telemetry.config.js'));

describe('telemetry registry — 白名单是唯一登记处', () => {
  test('events.gen.json 与 build/telemetry.config.js 一致', () => {
    let out = '';
    try { out = execFileSync('node', [path.join(ROOT, 'scripts/gen-telemetry.js'), '--check'], { encoding: 'utf8' }); }
    catch (e) { ok(false, (e.stdout || '') + (e.stderr || '')); }
    ok(/一致/.test(out), out);
  });
  test('公共字段与每个事件的属性键里，都没有内容/身份类的词', () => {
    const bad = [];
    // 按 snake_case 的词元比对，不按子串：subtitle_on 里的 title 不是 title。
    const check = (k, where) => { const toks = k.toLowerCase().split('_'); for (const w of cfg.FORBIDDEN_KEY_WORDS) if (toks.includes(w)) bad.push(`${where}.${k} 含「${w}」`); };
    for (const k of Object.keys(cfg.COMMON)) check(k, 'common');
    for (const [ev, props] of Object.entries(cfg.EVENTS)) { check(ev, 'event'); for (const k of Object.keys(props)) check(k, ev); }
    eq(bad.length, 0, bad.join('; '));
  });
  test('值类型只有 int / id / 枚举 / 公共四种 —— 没有「任意字符串」这一类', () => {
    const allowed = new Set(['int', 'id', 'uuid', 'iso', 'semver', 'lang']);
    const rules = [...Object.values(cfg.COMMON), ...Object.values(cfg.EVENTS).flatMap((p) => Object.values(p))];
    for (const r of rules) ok(Array.isArray(r) ? r.every((v) => typeof v === 'string' && v.length <= 32) : allowed.has(r), 'bad rule: ' + JSON.stringify(r));
  });
  test('flavor 允许 global 与 china —— 同一份白名单，中国版不再被 shape 层拒掉', () => {
    eq(JSON.stringify(cfg.COMMON.flavor), JSON.stringify(['global', 'china']));
  });
  test('设计文档 §3 列的 11 个事件与注册表逐一对应', () => {
    const doc = fs.readFileSync(path.join(ROOT, 'docs/telemetry-design.md'), 'utf8');
    const inDoc = new Set([...doc.matchAll(/^\| `([a-z_]+)` \|/gm)].map((m) => m[1]));
    const inCfg = new Set(Object.keys(cfg.EVENTS));
    eq([...inCfg].filter((e) => !inDoc.has(e)).join(','), '', '注册表里有、文档里没有');
    eq([...inDoc].filter((e) => !inCfg.has(e)).join(','), '', '文档里有、注册表里没有');
  });
  // BEL-290（2026-11-17 产品定稿）：事件 37→41。枚举逐字钉住 —— 少一个值客户端会
  // 整条丢（同 unknown_prop 的形状），多一个值则会把没评审的取值放进线上表。
  test('BEL-290：事件 37→41 与四个新事件的 props / 扩展枚举', () => {
    // BEL-342（2026-12-05）：+grant_receipt / +grant_companion ⇒ 41→43。BEL-290 四事件 props 钉值不变。
    // 2026-12-07：+listen_rescue_obs ⇒ 43→44（救援路径旁证；不合入前仍是提案登记）。
    // t1217u：+translate_req ⇒ 44→45。
    // BEL-446 W5.1（2026-12-18）：+vault_pull / +packs_skip ⇒ 45→47。
    // BEL-282 v2（2026-12-27）：+paywall_view / +paywall_dismiss / +purchase_start / +purchase_ok / +purchase_fail / +restore_purchase ⇒ 47→53。
    eq(Object.keys(cfg.EVENTS).length, 53);
    eq(cfg.EVENTS.setup_apply_ok.surface.join(','), 'ext_settings,app_feature,onboard');
    eq(cfg.EVENTS.setup_apply_ok.wrote.join(','), 'none,any');
    eq(cfg.EVENTS.setup_apply_ok.replaced.join(','), 'none,grant');
    eq(cfg.EVENTS.setup_apply_fail.surface.join(','), 'ext_settings,app_feature,onboard');
    eq(cfg.EVENTS.setup_apply_fail.stage.join(','), 'precheck,read,write');
    eq(cfg.EVENTS.setup_apply_fail.code.join(','), 'no_key,no_base,storage,unknown');
    eq(cfg.EVENTS.settings_open.surface.join(','), 'app_home,app_onboard,app_feature,ext_settings');
    eq(Object.keys(cfg.EVENTS.perm_denied).length, 0, 'perm_denied 必须零 props');
    eq(cfg.EVENTS.engine_test.surface.slice(-3).join(','), 'setup_quick,setup_fields,setup_onboard');
    eq(cfg.EVENTS.translate_start.kind.join(','), 'page,subtitle,doc,quick');
    eq(cfg.EVENTS.translate_start.surface.join(','), 'listen,live_caption,quick,doc,web_caption');
    // t1217u：每请求归因事件。枚举逐字钉住，防止「顺手多一个自由文本字段」。
    eq(cfg.EVENTS.translate_req.kind.join(','), 'page,subtitle,doc,quick');
    eq(cfg.EVENTS.translate_req.surface.join(','), 'listen,live_caption,quick,doc,web_caption');
    eq(cfg.EVENTS.translate_req.result.join(','), 'ok,fail');
    eq(cfg.EVENTS.translate_req.tok_src.join(','), 'provider,estimate,none');
    eq(cfg.EVENTS.translate_req.think.join(','), 'unknown,none,reported');
    eq(cfg.EVENTS.translate_req.stream.join(','), 'none,sse');
    eq(cfg.EVENTS.translate_req.fallback.join(','), 'none,route,retry');
    // 2026-11-20 t1220：`code:'http'` 被通用字符串守卫（含 http 即拒）丢掉过；必须是
    // 与 translate_fail 同一份 enum，不能退回 'id'。
    eq(cfg.EVENTS.translate_req.code.join(','), cfg.EVENTS.translate_fail.code.join(','));
    ok(cfg.EVENTS.translate_req.code.includes('http'), 'http must be an allowed code');
    eq(cfg.EVENTS.translate_req.ttft_ms, 'int');
    eq(cfg.EVENTS.translate_req.recv_ms, 'int');
  });

  test('BEL-342：grant_receipt / grant_companion 白名单 props 与枚举', () => {
    const r = cfg.EVENTS.grant_receipt;
    const c = cfg.EVENTS.grant_companion;
    eq(r.launch_id, 'id');
    eq(r.receipt_id, 'id');
    eq(r.action.join(','), 'shown,dismissed,cta,suppressed');
    eq(r.eligibility.join(','), 'eligible,gate_suppressed');
    eq(r.surface.join(','), 'listen,live_caption');
    eq(r.gate_result.join(','), cfg.EVENTS.live_gate.result.join(','));
    eq(r.os_meets_min.join(','), 'true,false');
    eq(r.home_no_live.join(','), 'true,false');
    eq(c.launch_id, 'id');
    eq(c.receipt_id, 'id');
    eq(c.action.join(','), 'started,finished,stopped_after_ok');
    eq(c.surface.join(','), 'listen,live_caption');
    eq(c.eligibility.join(','), 'eligible,gate_suppressed');
    eq(Object.keys(cfg.EVENTS.grant_claimed).length, 0);
    eq(cfg.EVENTS.live_gate.result.join(','), 'script_missing,channel_missing,os_below_min,no_transcriber,locale_unsupported,probe_timeout,ok');
    eq(cfg.EVENTS.live_gate.floor_os_major, 'int');
    eq(cfg.EVENTS.live_gate.device_os_major, 'int');
    eq(cfg.EVENTS.live_gate.os_version_source.join(','), 'ua,native,missing');
    eq(cfg.EVENTS.live_gate.probe_native_kind.join(','), 'ok,os_api,no_transcriber,ua_unreadable,timeout,locale,other');
  });

  test('listen_rescue_obs：会话级救援旁证封闭字段', () => {
    const e = cfg.EVENTS.listen_rescue_obs;
    eq(e.launch_id, 'id');
    eq(e.locale_pair, 'id');
    eq(e.surface.join(','), 'listen,live_caption');
    eq(e.lead_punct_seen.join(','), 'none,punct,unknown');
    eq(e.rescue_kind.join(','), 'none,lead,trim,nomatch,from_partial,multi');
    eq(e.attrib_catchup_seen.join(','), 'true,false');
    eq(e.rem_mismatch_seen.join(','), 'true,false');
    eq(e.punct_final_n.join(','), '0,1,2,3_plus');
    eq(e.rescue_lead_n.join(','), '0,1,2,3_plus');
  });

  test('BEL-446 W5.1：vault_pull 与 packs_skip 闭枚举白名单', () => {
    eq(Object.keys(cfg.EVENTS.vault_pull).join(','), 'result');
    eq(cfg.EVENTS.vault_pull.result.join(','), 'ok,empty,err');
    eq(Object.keys(cfg.EVENTS.packs_skip).join(','), 'reason');
    eq(cfg.EVENTS.packs_skip.reason.join(','), 'user_skip,fail_skip,os_below_min');
  });

  test('BEL-264 A2：grant_debited 新增 cost_micros / model，grant_debit_fail 不变', () => {
    eq(cfg.EVENTS.grant_debited.cost_micros, 'int');
    eq(cfg.EVENTS.grant_debited.model, 'id');
    eq(Object.keys(cfg.EVENTS.grant_debit_fail).join(','), 'surface,kind');
  });

  test('BEL-282 v2：六条国际版 App 订阅/加量付费漏斗事件与闭枚举逐字钉死', () => {
    const pv = cfg.EVENTS.paywall_view;
    eq(Object.keys(pv).join(','), 'launch_id,source,mode,plan_state,first_seen,products_loaded');
    eq(pv.launch_id, 'id');
    eq(pv.source.join(','), 'settings_home,settings_quota,safari_handoff,feature_halt');
    eq(pv.mode.join(','), 'paywall,cap_reached');
    eq(pv.plan_state.join(','), 'trial,trial_exhausted,pro_active,pro_cap_reached,unclaimed,unknown');
    eq(pv.first_seen.join(','), 'true,false');
    eq(pv.products_loaded.join(','), 'ok,empty,error');

    const pd = cfg.EVENTS.paywall_dismiss;
    eq(Object.keys(pd).join(','), 'launch_id,mode,action,selected_sku_kind,toggled_plan');
    eq(pd.launch_id, 'id');
    eq(pd.mode.join(','), 'paywall,cap_reached');
    eq(pd.action.join(','), 'close,continue_offline,manage_sub');
    eq(pd.selected_sku_kind.join(','), 'sub_yearly,sub_monthly,pack_large');
    eq(pd.toggled_plan.join(','), 'true,false');

    const ps = cfg.EVENTS.purchase_start;
    eq(Object.keys(ps).join(','), 'launch_id,sku_kind,surface');
    eq(ps.launch_id, 'id');
    eq(ps.sku_kind.join(','), 'sub_monthly,sub_yearly,pack_small,pack_large');
    eq(ps.surface.join(','), 'paywall,cap_reached');

    const po = cfg.EVENTS.purchase_ok;
    eq(Object.keys(po).join(','), 'launch_id,sku_kind,surface,idempotent,ms');
    eq(po.launch_id, 'id');
    eq(po.sku_kind.join(','), 'sub_monthly,sub_yearly,pack_small,pack_large');
    eq(po.surface.join(','), 'paywall,cap_reached,unfinished_sync');
    eq(po.idempotent.join(','), 'true,false');
    eq(po.ms, 'int');

    const pf = cfg.EVENTS.purchase_fail;
    eq(Object.keys(pf).join(','), 'launch_id,sku_kind,surface,reason,http,ms');
    eq(pf.launch_id, 'id');
    eq(pf.sku_kind.join(','), 'sub_monthly,sub_yearly,pack_small,pack_large');
    eq(pf.surface.join(','), 'paywall,cap_reached,unfinished_sync');
    eq(pf.reason.join(','), 'cancelled,pending,product_not_found,unauthenticated,owner_mismatch,network,verify_http,storekit,unknown');
    eq(pf.http, 'int');
    eq(pf.ms, 'int');

    const rp = cfg.EVENTS.restore_purchase;
    eq(Object.keys(rp).join(','), 'launch_id,result,reason,ms');
    eq(rp.launch_id, 'id');
    eq(rp.result.join(','), 'restored,empty,fail');
    eq(rp.reason.join(','), 'network,verify_http,owner_mismatch,storekit,unauthenticated,timeout,unknown');
    eq(rp.ms, 'int');
  });
});

// ── 发送点（telemetry-design §3.4）──────────────────────────────────────────────
//
// 上面四条守的是「发了不该发的」。这一组守另一半：**该发的有人发**。
//
// 核法是静态的：去掉注释之后，file 里有 track/once('<事件>'（telemetry.js 内部直发的
// telemetry_off 是 name: '<事件>' 这个形状）。**先去注释再比**，因为这个仓库的注释里到处是
// 事件名 —— 一句「grant_claimed 由 claim() 自己记」不能算一个发送点（同「负向断言被自己的
// 注释绊倒」那个坑的正向版）。静态核对证明「有调用」，证明不了「走得到」；走得到由
// test:listen 与 verify-onboard 里读 tm:queue 的行为断言守。
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
const HOSTS = ['ext', 'app'];
function checkSeams(events, seams, read, modules) {
  const bad = [];
  for (const ev of Object.keys(events)) {
    const list = seams[ev];
    if (!Array.isArray(list) || !list.length) { bad.push(`${ev}: 没有登记 seams`); continue; }
    for (const h of HOSTS) {
      if (!list.some((x) => x.host === h && (x.file || (x.none && !x.surface)))) bad.push(`${ev}: 宿主 ${h} 既没有发送点也没有 none 理由`);
    }
    for (const x of list) {
      if (!HOSTS.includes(x.host)) { bad.push(`${ev}: host 只能是 ext / app，得到 ${x.host}`); continue; }
      if (x.none != null) { if (typeof x.none !== 'string' || x.none.trim().length < 6) bad.push(`${ev}/${x.host}: none 要写一句理由`); continue; }
      // BEL-290 拍 A/B 拆分：发送点属于下一拍时用 pending。它仍要有目标文件与理由，
      // 但门禁**跳过**「文件里真的有调用」；下一拍接上后必须删掉 pending（集合见下方测试）。
      if (x.pending != null) {
        if (typeof x.pending !== 'string' || x.pending.trim().length < 6) bad.push(`${ev}/${x.host}: pending 要写一句理由`);
        if (!x.file) bad.push(`${ev}/${x.host}: pending 必须登记目标 file`);
        continue;
      }
      const src = read(x.file);
      if (src == null) { bad.push(`${ev}/${x.host}: ${x.file} 不存在`); continue; }
      const code = stripComments(src);
      const called = new RegExp(`(?:track|once)\\(\\s*['"]${ev}['"]`).test(code) || new RegExp(`name:\\s*['"]${ev}['"]`).test(code);
      if (!called) bad.push(`${ev}/${x.host}: ${x.file} 里没有 track/once('${ev}'`);
      if (x.match && !code.includes(x.match)) bad.push(`${ev}/${x.host}: ${x.file} 里没有 ${x.match}`);
      if (x.host === 'app' && x.file.startsWith('extension/') && !modules.includes(x.file)) bad.push(`${ev}/app: ${x.file} 不在 App 包的 MODULES 里`);
    }
  }
  for (const ev of Object.keys(seams)) if (!events[ev]) bad.push(`${ev}: seams 里有、EVENTS 里没有`);
  return bad;
}

describe('telemetry seams — 每个事件在每个宿主上真的有发送点（§3.4）', () => {
  const { MODULES } = require(path.join(ROOT, 'build/app-bundle.js'));
  const read = (f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch (_) { return null; } };

  test('注册表的 SEAMS 与代码逐项对得上', () => {
    const bad = checkSeams(cfg.EVENTS, cfg.SEAMS, read, MODULES);
    eq(bad.length, 0, '\n  ' + bad.join('\n  '));
  });
  // pending 是拍 A/B 拆分的临时形状。BEL-290 拍 B 已把八个发送点都接上，所以
  // 这里翻面：SEAMS 里不许再留 pending —— 留一个就等于门禁对那一条永远放行。
  test('BEL-290 拍 B 接上后 SEAMS 里不再有 pending', () => {
    const got = [];
    for (const [ev, list] of Object.entries(cfg.SEAMS)) {
      for (const x of list) if (x.pending) got.push(`${ev}/${x.host}`);
    }
    eq(got.sort().join(','), '', '还有未落码的 pending 发送点');
  });
  // §3.9 提案 A：dwell 的「开始计时」那一半没有任何门禁能自己发现 —— 少打一处，
  // 事件照发、值照样合法（只是算成了「从启动到现在」），表上看不出来。所以单独钉住。
  test('dwell 的「开始计时」：引导屏已撤（2026-10-03）⇒ App 侧不再有进场路', () => {
    // §3.9 提案 A 当年钉的是「App 有两条进场路（首次运行、从『继续设置』卡点进来），
    // 少打一处就会被算成从启动到现在」。2026-10-03 用户裁定把引导屏整个撤掉（它只剩
    // 两个没有内容的键），于是 App 侧**不再产生** onboarding_done{dwell}。
    // 这条随之翻面：不再要求两处，而是不许再出现**新的**进场路。
    const app = stripComments(read('src/app/shell-model.js'));
    ok(!/\$\('onboard'\)\.hidden = false/.test(app),
      '引导屏又被打开了 —— 2026-10-03 裁定：就绪直接落首页');
    ok(!/firstRunScreen = 'onboarding'/.test(app),
      '还有一处把 firstRunScreen 置成 onboarding');
    const starts = (app.match(/obShownAt\s*=\s*Date\.now\(\)/g) || []).length;
    ok(starts <= 1, `App 出现了 ${starts} 处 obShownAt —— 引导屏撤了，不该再有新的进场路`);
  });
  test('SEAMS 不出注册表：不进 events.gen.json', () => {
    const gen = fs.readFileSync(path.join(ROOT, 'supabase/functions/bt-ingest/events.gen.json'), 'utf8');
    // 按**键**判，不按裸词：BEL-290 的 wrote/replaced 枚举里合法地出现值 "none"。
    ok(!/"(seams|file|pending|match|none)"\s*:/i.test(gen), 'events.gen.json 里出现了发送点元数据');
  });

  test('auth_fail.stage：客户端归一化的白名单必须 ⊇ 注册表枚举（差一个就把真值变成 unknown）', () => {
    // 2026-10-02：auth.js 的 authFail() 先把 stage 归一化（不在白名单里就落 unknown）再发。
    // 客户端白名单与注册表枚举是两份手抄的清单 —— 只加一边，线上那一列会**静默**变成 unknown，
    // 而事件照发、表照样合法（§3.4 那条教训的枚举版）。这里把两边钉在一起。
    const auth = stripComments(read('extension/learn/auth.js'));
    const m = /const AUTH_STAGES = \[([^\]]+)\]/.exec(auth);
    ok(m, 'auth.js 里找不到 AUTH_STAGES');
    const client = new Set([...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]));
    const missing = cfg.EVENTS.auth_fail.stage.filter((s) => !client.has(s));
    eq(missing.join(','), '', '注册表允许、但客户端会归一化成 unknown 的 stage：' + missing.join(','));
    const extra = [...client].filter((s) => !cfg.EVENTS.auth_fail.stage.includes(s));
    eq(extra.join(','), '', '客户端白名单里有注册表不允许的 stage（服务端会整条拒）：' + extra.join(','));
  });

  // 门禁自己要能红。下面四种都是真发生过的形状（§3.3 / §3.4），不是想象出来的。
  const one = (ev, list, files, modules) => checkSeams({ [ev]: {} }, { [ev]: list }, (f) => (f in files ? files[f] : null), modules || []);
  test('红：发送点挂在调用方、共用模块里没有（09-19 的 grant_claimed）', () => {
    const bad = one('grant_claimed', [{ host: 'ext', file: 'g.js' }, { host: 'app', file: 'app/s.js' }],
      { 'g.js': "MTTelemetry.track('grant_claimed', {});", 'app/s.js': "say(t('grant_claimed_toast'));" });
    eq(bad.length, 1); ok(/app\/s\.js 里没有/.test(bad[0]), bad[0]);
  });
  test('红：只在注释里提到事件名不算发送点', () => {
    const bad = one('grant_claimed', [{ host: 'ext', file: 'g.js' }, { host: 'app', none: '这个宿主没有领取入口' }],
      { 'g.js': "// 此前这里是 MTTelemetry.track('grant_claimed', {})\n/* track('grant_claimed') */\nfoo();" });
    eq(bad.length, 1);
  });
  test('红：同名事件接了别的表面，裁定的那个表面没接（09-19 的 App translate_ok{subtitle}）', () => {
    const bad = one('translate_ok', [{ host: 'ext', file: 'a.js' }, { host: 'app', file: 'app/l.js', match: "kind: 'subtitle'" }],
      { 'a.js': "track('translate_ok', { kind: 'page' })", 'app/l.js': "track('translate_ok', { kind: 'doc' })" });
    eq(bad.length, 1); ok(/kind: 'subtitle'/.test(bad[0]), bad[0]);
  });
  test('红：某个宿主整个没登记（09-16 的 App 侧全黑）；共用模块没进 App 包；none 不写理由', () => {
    ok(one('engine_set', [{ host: 'ext', file: 'a.js' }], { 'a.js': "track('engine_set', {})" }).some((b) => /宿主 app/.test(b)));
    ok(one('sync_on', [{ host: 'ext', file: 'extension/x.js' }, { host: 'app', file: 'extension/x.js' }],
      { 'extension/x.js': "once('sync_on')" }, []).some((b) => /MODULES/.test(b)));
    ok(one('rate_prompt', [{ host: 'ext', file: 'a.js' }, { host: 'app', none: '' }], { 'a.js': "track('rate_prompt', {})" }).some((b) => /理由/.test(b)));
  });
  test('红：零发送点的事件（09-08 起的 grant_exhausted）', () => {
    eq(checkSeams({ grant_exhausted: {} }, {}, () => null, []).length, 1);
  });
});
