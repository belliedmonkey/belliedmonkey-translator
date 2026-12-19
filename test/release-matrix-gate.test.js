// test/release-matrix-gate.test.js — 发版全矩阵回归硬门禁单测（pstack /correct，2026-12-19）。
//
// 复现 2026-12-19 v1.24.0 备版事故：仅做过单特性 Mac/iPhone 验证就准备提审，
// 漏掉 A0 自动化门禁、Safari/Chrome/Firefox、Windows 11、中国版、Direct DMG 与 BEL-374，
// 旧发布脚本全程不报错。本单测证明：
//   1) 同样残缺的收据会被门禁精准拦红并列出每一条缺失行；
//   2) 过期/旧 SHA/空证据/失败 av-report/非法 na/未核 BEL-374/未批准 waiver 一律拦红；
//   3) 四条对外发布脚本（asc-submit / cws-publish / amo-publish / gh-release）全部在
//      对外写操作前调用共享断言 assertReleaseMatrixReceipt。
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { describe, test, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const RG = require('../scripts/lib/release-gate.js');

const SHA_RELEASE = '42eaa951256c4f92000000000000000000000001';
const SHA_FEATURE = '5e7ae5d611111111111111111111111111111112';

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mt-matrix-gate-test-'));
}

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  return filePath;
}

function makeHealthyFixtures(dir) {
  const bel124 = writeFile(
    path.join(dir, 'scans', 'tip-diff.md'),
    '# User-visible tip diff\nCounts: PRESENT 22 · MISSING 0 · NEW 0 · ABSENT 0\n',
  );
  const bel125 = writeFile(
    path.join(dir, 'scans', 'main-first.md'),
    '# Main-first scan\nCounts: PRESENT 22 · MISSING 0 · NEW 0 · ABSENT 0\n',
  );
  const logEv = writeFile(path.join(dir, 'evidence', 'check.log'), 'PASS 2026-12-19\n');
  const avPass = writeFile(
    path.join(dir, 'evidence', 'av-report.json'),
    JSON.stringify({ ok: true, flags: [], duration_sec: 12.4 }),
  );
  return { bel124, bel125, logEv, avPass };
}

function makeFullReceipt(dir, fx, overrides = {}) {
  const rows = {};
  for (const def of RG.RELEASE_MATRIX_ROWS) {
    if (def.id === 'R11_cli') {
      rows[def.id] = { status: 'na', notes: 'CLI 宿主尚未对外出货' };
    } else if (def.id === 'R6_ios_host_app') {
      rows[def.id] = {
        status: 'verified-live',
        evidence: [fx.avPass, fx.logEv],
        bel374Checked: true,
        notes: 'iPhone 14 Pro 国际+中国+BEL-374 实测通过',
      };
    } else {
      rows[def.id] = {
        status: 'verified-live',
        evidence: [fx.logEv],
        notes: 'verified',
      };
    }
  }
  return Object.assign({
    schema: RG.RELEASE_MATRIX_SCHEMA,
    version: '1.24.0',
    tag: 'v1.24.0',
    tagSha: SHA_RELEASE,
    baseRfsTag: 'v1.23.6',
    baseRfsSha: '6bc8974200000000000000000000000000000000',
    bel374Required: true,
    gates: {
      bel124TipDiff: fx.bel124,
      bel125MainFirst: fx.bel125,
    },
    rows,
  }, overrides);
}

describe('发版全矩阵回归门禁（release-matrix gate）', () => {
  test('复现 2026-12-19 漏跑事故：仅含部分 Mac/iPhone 记录时必须精准拦红并列出所有缺口', () => {
    const dir = tmpdir();
    try {
      const fx = makeHealthyFixtures(dir);
      const receipt = path.join(dir, 'partial.json');
      // 模拟当天只跑了单特性 Mac + iPhone、缺 A0 / Safari / Chrome / Firefox / Win11 / R9 / R10 且未核 BEL-374
      writeFile(receipt, JSON.stringify({
        schema: RG.RELEASE_MATRIX_SCHEMA,
        version: '1.24.0',
        tag: 'v1.24.0',
        tagSha: SHA_RELEASE,
        bel374Required: true,
        gates: { bel124TipDiff: fx.bel124, bel125MainFirst: fx.bel125 },
        rows: {
          R6_ios_host_app: { status: 'verified-live', evidence: [fx.avPass] },
          R7_macos_host_app: { status: 'verified-live', evidence: [fx.avPass] },
        },
      }));

      const res = RG.checkReleaseMatrixReceipt({
        version: '1.24.0',
        tag: 'v1.24.0',
        tagSha: SHA_RELEASE,
        receiptPath: receipt,
        cwd: dir,
        nowDate: '2026-12-19',
      });
      ok(!res.ok, '残缺收据竟然放行了');
      for (const mustMiss of [
        'A0_auto_browser_gates',
        'R1_iphone_safari',
        'R2_ipad_safari',
        'R3_macos_safari',
        'R4_macos_chrome',
        'R5_macos_firefox',
        'R8_windows11_browsers',
        'R9_ios_translate_ext',
        'R10_macos_quick_translate',
      ]) {
        ok(res.missingRows.includes(mustMiss), `未报缺失行 ${mustMiss}`);
      }
      ok(res.errors.some((e) => e.includes('BEL-374')), '未拦 R6 缺少 bel374Checked');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('完整合规收据 → 全绿放行，无报错无豁免警告', () => {
    const dir = tmpdir();
    try {
      const fx = makeHealthyFixtures(dir);
      const receipt = path.join(dir, 'full.json');
      writeFile(receipt, JSON.stringify(makeFullReceipt(dir, fx)));

      const res = RG.checkReleaseMatrixReceipt({
        version: '1.24.0',
        tag: 'v1.24.0',
        tagSha: SHA_RELEASE,
        receiptPath: receipt,
        cwd: dir,
        nowDate: '2026-12-19',
      });
      ok(res.ok, `完整收据应通过，实际报错：${res.errors.join(' | ')}`);
      eq(res.errors.length, 0);
      eq(res.waivedRows.length, 0);
      eq(res.missingRows.length, 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('缺失收据 / 版本号不匹配 / tagSha 不匹配（防旧提交或特性分支冒充）一律拦红', () => {
    const dir = tmpdir();
    try {
      const fx = makeHealthyFixtures(dir);
      // 1. 缺文件
      const missing = RG.checkReleaseMatrixReceipt({
        version: '1.24.0',
        tag: 'v1.24.0',
        tagSha: SHA_RELEASE,
        receiptPath: path.join(dir, 'nope.json'),
        cwd: dir,
      });
      ok(!missing.ok);
      ok(missing.errors[0].includes('缺少全矩阵回归收据'));

      // 2. 旧版本收据顶替
      const staleVer = path.join(dir, 'stale-ver.json');
      writeFile(staleVer, JSON.stringify(makeFullReceipt(dir, fx, { version: '1.23.10', tag: 'v1.23.10' })));
      const rVer = RG.checkReleaseMatrixReceipt({
        version: '1.24.0',
        tag: 'v1.24.0',
        tagSha: SHA_RELEASE,
        receiptPath: staleVer,
        cwd: dir,
      });
      ok(!rVer.ok);
      ok(rVer.errors.some((e) => e.includes('收据版本不匹配')));

      // 3. 特性分支 SHA 冒充正式 tag SHA
      const staleSha = path.join(dir, 'stale-sha.json');
      writeFile(staleSha, JSON.stringify(makeFullReceipt(dir, fx, { tagSha: SHA_FEATURE })));
      const rSha = RG.checkReleaseMatrixReceipt({
        version: '1.24.0',
        tag: 'v1.24.0',
        tagSha: SHA_RELEASE,
        receiptPath: staleSha,
        cwd: dir,
      });
      ok(!rSha.ok);
      ok(rSha.errors.some((e) => e.includes('tagSha=')));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('证据校验：空数组 / 缺文件 / 0字节文件 / 空目录 / 失败 av-report.json / BEL-124 MISSING 一律拦红', () => {
    const dir = tmpdir();
    try {
      const fx = makeHealthyFixtures(dir);
      const emptyFile = writeFile(path.join(dir, 'evidence', 'empty.log'), '');
      const emptyDir = path.join(dir, 'evidence', 'empty-dir');
      fs.mkdirSync(emptyDir, { recursive: true });
      const badAvOk = writeFile(path.join(dir, 'evidence', 'bad-ok', 'av-report.json'), JSON.stringify({ ok: false, flags: [] }));
      const badAvFlag = writeFile(path.join(dir, 'evidence', 'bad-flag', 'av-report.json'), JSON.stringify({ ok: true, flags: ['audio_clipped'] }));
      const badBel124 = writeFile(path.join(dir, 'scans', 'bad-tip.md'), 'Counts: PRESENT 20 · MISSING 2 · NEW 0 · ABSENT 0\n');

      const doc = makeFullReceipt(dir, fx);
      doc.gates.bel124TipDiff = badBel124;
      doc.rows.R1_iphone_safari = { status: 'verified-live', evidence: [] };
      doc.rows.R2_ipad_safari = { status: 'verified-live', evidence: [path.join(dir, 'ghost.png')] };
      doc.rows.R3_macos_safari = { status: 'verified-live', evidence: [emptyFile] };
      doc.rows.R4_macos_chrome = { status: 'verified-live', evidence: [emptyDir] };
      doc.rows.R5_macos_firefox = { status: 'verified-live', evidence: [badAvOk] };
      doc.rows.R7_macos_host_app = { status: 'verified-live', evidence: [badAvFlag] };

      const receipt = path.join(dir, 'bad-ev.json');
      writeFile(receipt, JSON.stringify(doc));

      const res = RG.checkReleaseMatrixReceipt({
        version: '1.24.0',
        tag: 'v1.24.0',
        tagSha: SHA_RELEASE,
        receiptPath: receipt,
        cwd: dir,
      });
      ok(!res.ok);
      ok(res.errors.some((e) => e.includes('MISSING 2')), '未拦 BEL-124 MISSING');
      ok(res.errors.some((e) => e.includes('R1_iphone_safari') && e.includes('evidence 为空')));
      ok(res.errors.some((e) => e.includes('R2_ipad_safari') && e.includes('不存在')));
      ok(res.errors.some((e) => e.includes('R3_macos_safari') && e.includes('为空')));
      ok(res.errors.some((e) => e.includes('R4_macos_chrome') && e.includes('目录为空')));
      ok(res.errors.some((e) => e.includes('R5_macos_firefox') && e.includes('ok=false')));
      ok(res.errors.some((e) => e.includes('R7_macos_host_app') && e.includes('audio_clipped')));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('禁止 na 的核心行（A0、R8 Windows 11）写 na 必红；豁免行须未过期且显式 --allow-matrix-waiver', () => {
    const dir = tmpdir();
    try {
      const fx = makeHealthyFixtures(dir);
      // 1. A0 和 R8 写 na → 必红
      const badNa = makeFullReceipt(dir, fx);
      badNa.rows.A0_auto_browser_gates = { status: 'na', notes: '想跳过' };
      badNa.rows.R8_windows11_browsers = { status: 'na', notes: '没开机' };
      const pNa = writeFile(path.join(dir, 'bad-na.json'), JSON.stringify(badNa));
      const rNa = RG.checkReleaseMatrixReceipt({
        version: '1.24.0',
        tag: 'v1.24.0',
        tagSha: SHA_RELEASE,
        receiptPath: pNa,
        cwd: dir,
      });
      ok(!rNa.ok);
      ok(rNa.errors.some((e) => e.includes('A0_auto_browser_gates') && e.includes('禁止写 status=na')));
      ok(rNa.errors.some((e) => e.includes('R8_windows11_browsers') && e.includes('禁止写 status=na')));

      // 2. 过期 waiver → 即使 allowWaiver:true 也必红
      const expDoc = makeFullReceipt(dir, fx);
      expDoc.rows.R8_windows11_browsers = {
        status: 'waived',
        waiver: { reason: 'Omarchy VM 离线', expiresOn: '2026-12-18', approvedBy: 'user' },
      };
      const pExp = writeFile(path.join(dir, 'exp-waiver.json'), JSON.stringify(expDoc));
      const rExp = RG.checkReleaseMatrixReceipt({
        version: '1.24.0',
        tag: 'v1.24.0',
        tagSha: SHA_RELEASE,
        receiptPath: pExp,
        cwd: dir,
        allowWaiver: true,
        nowDate: '2026-12-19',
      });
      ok(!rExp.ok);
      ok(rExp.errors.some((e) => e.includes('已过期')));

      // 3. 有效未过期 waiver：不带 allowWaiver 必红；带 allowWaiver 才放行并带响亮警告
      const okWDoc = makeFullReceipt(dir, fx);
      okWDoc.rows.R8_windows11_browsers = {
        status: 'waived',
        waiver: { reason: 'Omarchy VM 离线，用户当次特批延后', expiresOn: '2026-12-22', approvedBy: 'user' },
      };
      const pOkW = writeFile(path.join(dir, 'ok-waiver.json'), JSON.stringify(okWDoc));

      const rDeny = RG.checkReleaseMatrixReceipt({
        version: '1.24.0',
        tag: 'v1.24.0',
        tagSha: SHA_RELEASE,
        receiptPath: pOkW,
        cwd: dir,
        allowWaiver: false,
        nowDate: '2026-12-19',
      });
      ok(!rDeny.ok);
      ok(rDeny.errors.some((e) => e.includes('--allow-matrix-waiver')));

      const rAllow = RG.checkReleaseMatrixReceipt({
        version: '1.24.0',
        tag: 'v1.24.0',
        tagSha: SHA_RELEASE,
        receiptPath: pOkW,
        cwd: dir,
        allowWaiver: true,
        nowDate: '2026-12-19',
      });
      ok(rAllow.ok, rAllow.errors.join(' | '));
      eq(rAllow.waivedRows.length, 1);
      eq(rAllow.waivedRows[0].id, 'R8_windows11_browsers');
      ok(rAllow.warnings.some((w) => w.includes('R8_windows11_browsers WAIVED')));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('结构门禁：四条对外发布/提审入口全部在写操作前调用共享 assertReleaseMatrixReceipt', () => {
    const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
    const rg = read('scripts/lib/release-gate.js');
    ok(/function checkReleaseMatrixReceipt/.test(rg), 'release-gate.js 缺少 checkReleaseMatrixReceipt');
    ok(/function assertReleaseMatrixReceipt/.test(rg), 'release-gate.js 缺少 assertReleaseMatrixReceipt');

    const asc = read('scripts/asc-submit.js');
    const ascGate = asc.indexOf('assertReleaseMatrixReceipt(');
    const ascPost = asc.indexOf("api('POST', '/reviewSubmissions'");
    ok(ascGate > 0 && ascPost > ascGate, 'asc-submit.js 未在提审前调用 assertReleaseMatrixReceipt');

    const cws = read('scripts/cws-publish.js');
    const cwsBe = cws.indexOf('assertBackendInjected(');
    const cwsGate = cws.indexOf('assertReleaseMatrixReceipt(');
    const cwsUp = cws.indexOf("api(token, 'PUT'");
    ok(cwsBe > 0 && cwsGate > cwsBe && cwsUp > cwsGate, 'cws-publish.js 门禁顺序不对');

    const amo = read('scripts/amo-publish.js');
    const amoBe = amo.indexOf('assertBackendInjected(');
    const amoGate = amo.indexOf('assertReleaseMatrixReceipt(');
    const amoUp = amo.indexOf('const fd = new FormData()');
    ok(amoBe > 0 && amoGate > amoBe && amoUp > amoGate, 'amo-publish.js 门禁顺序不对');

    const ghFull = read('scripts/gh-release.js');
    const gh = ghFull.slice(ghFull.indexOf('if (require.main === module)'));
    const ghDmg = gh.indexOf('assertMacDmgShippable(');
    const ghGate = gh.indexOf('assertReleaseMatrixReceipt(');
    const ghUp = gh.indexOf('sh(`gh release create');
    ok(ghDmg > 0 && ghGate > ghDmg && ghUp > ghGate, 'gh-release.js 门禁顺序不对');

    const cli = read('scripts/release-matrix.js');
    ok(/require\('\.\/lib\/release-gate\.js'\)/.test(cli), 'release-matrix.js 未复用单一真源 release-gate.js');
  });
});
