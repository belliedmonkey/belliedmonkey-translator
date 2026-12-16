// CWS 于 2026-12-16 拒审 1.23.6（Violation ID: Red Titanium / Routing ID: FZSL）：
// pdfjs-dist legacy/build/ 附带的 core-js IE6/IE8 垫片触发静态混淆/可疑拼接拦截。
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { describe, test, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const GATE = require('../build/cws-readability-gate.js');
const sentryInject = require('../build/sentry-inject.js');

function sha256(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function withTmpVendor(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-cws-vendor-'));
  try { return fn(tmp); }
  finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function writeCleanVendorPkg(root, pkgName, files) {
  const pkgDir = path.join(root, 'vendor', pkgName);
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(path.join(pkgDir, 'LICENSE'), 'Apache License, Version 2.0\n');
  const lines = [`${pkgName} 1.0.0 (unmodified)`];
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(pkgDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    lines.push(`${sha256(Buffer.from(content, 'utf8'))}  ${rel}`);
  }
  fs.writeFileSync(path.join(pkgDir, 'VERSION'), lines.join('\n') + '\n');
}

describe('CWS Readability & Vendor SHA-256 防回潮门禁', () => {
  test('★ 门禁本身能红：命中 Red Titanium 6 条特征并给出 file:line', () => {
    const samples = [
      ['activex-htmlfile', 'var n = new ActiveXObject("htmlfile");'],
      ['activex-ctor', 'var x = new ActiveXObject("Scripting.FileSystemObject");'],
      ['null-proto-activex', 'var NullProtoObjectViaActiveX = function (e) { e.write(""); };'],
      ['script-tag-concat', 'var scriptTag = function (e) { return "<" + u + ">" + e + "</" + u + ">"; };'],
      ['java-scheme-concat', 'var i = "java" + u + ":";'],
      ['doc-f-object', 't.write(scriptTag("document.F=Object"));'],
    ];
    for (const [expectedRule, line] of samples) {
      const hits = GATE.scan([{ name: 'bad.mjs', text: 'ok();\n' + line }]);
      eq(hits.length, 1, `样本 ${expectedRule} 未命中：${line}`);
      ok(hits[0].startsWith('bad.mjs:2  [' + expectedRule + ']'), `返回格式不对：${hits[0]}`);
    }
  });

  test('★ 门禁本身能红：命中通用 CWS 动态执行、混淆器与压缩单行红线', () => {
    const lineSamples = [
      ['eval-call', 'const out = eval(payload);'],
      ['indirect-eval', 'const out = (0, eval)(payload);'],
      ['indirect-eval', 'const fn = window["eval"](payload);'],
      ['new-function', 'const fn = new Function("a", "return a + 1");'],
      ['exec-script', 'execScript("alert(1)");'],
      ['document-write', 'document.write("<script src=x></script>");'],
      ['obfuscator-hex-ident', 'var _0x4a2f = ["foo", "bar"];'],
      ['packer-eval', 'eval(function(p,a,c,k,e,d){return p}("0",1,1,"a".split("|"),0,{}));'],
      ['jsfuck-obfuscation', 'const x = [][(![]+[])[+[]]];'],
      ['fromcharcode-payload', 'const s = String.fromCharCode(104, 116, 116, 112, 115, 58, 47, 47, 120);'],
      ['hex-keyword-escape', 'const m = "\\x65\\x76\\x61\\x6c";'],
      ['eval-atob', 'eval(atob(encodedPayload));'],
    ];
    for (const [expectedRule, line] of lineSamples) {
      const hits = GATE.scan([{ name: 'vendor/foo/bad.js', text: 'const ok = 1;\n' + line }]);
      ok(hits.some((h) => h.includes(`[${expectedRule}]`)), `样本 ${expectedRule} 未命中：\n  line=${line}\n  hits=${hits.join(' | ')}`);
    }

    const minNameHits = GATE.scan([{ name: 'vendor/foo/lib.min.js', text: 'export const x = 1;\nexport const y = 2;\n' }]);
    ok(minNameHits.some((h) => h.includes('[vendor-minified-filename]')), 'vendor/*.min.js 未命中');

    const singleLine = 'export function f(a){return a+1;}' + 'var x=1;var y=2;'.repeat(30);
    const singleLineHits = GATE.scan([{ name: 'vendor/foo/packed.js', text: singleLine }]);
    ok(singleLineHits.some((h) => h.includes('[compressed-single-line]')), '全文件压缩单行未命中');

    const headerThenMinified = '// Apache-2.0\n'.repeat(20) + 'function a(x){return x+1;}'.repeat(80);
    const hiddenMinHits = GATE.scan([{ name: 'vendor/foo/hybrid.js', text: headerThenMinified }]);
    ok(hiddenMinHits.some((h) => h.includes('[compressed-single-line]')), '注释头+压缩长代码行未命中');
  });

  test('★ 门禁本身能红：未登记 / 篡改 / 缺 VERSION / 缺 LICENSE / 残留 legacy 的 vendor 必拦', () => {
    withTmpVendor((dir) => {
      writeCleanVendorPkg(dir, 'goodlib', { 'index.mjs': 'export function ok() {\n  return 42;\n}\n' });
      eq(GATE.auditDir(dir).join('\n'), '');
    });

    withTmpVendor((dir) => {
      writeCleanVendorPkg(dir, 'goodlib', { 'index.mjs': 'export const ok = 1;\n' });
      fs.writeFileSync(path.join(dir, 'vendor', 'stray.js'), 'export const bad = 1;\n');
      const hits = GATE.verifyVendorDir(path.join(dir, 'vendor'));
      ok(hits.some((h) => h.includes('stray.js')), '散落 vendor/stray.js 未被拦：' + hits.join('\n'));
    });

    withTmpVendor((dir) => {
      const pkg = path.join(dir, 'vendor', 'noversion');
      fs.mkdirSync(pkg, { recursive: true });
      fs.writeFileSync(path.join(pkg, 'lib.js'), 'export const x = 1;\n');
      fs.writeFileSync(path.join(pkg, 'LICENSE'), 'MIT\n');
      const hits = GATE.verifyVendorDir(path.join(dir, 'vendor'));
      ok(hits.some((h) => h.includes('VERSION')), '缺 VERSION 未被拦：' + hits.join('\n'));
    });
    withTmpVendor((dir) => {
      writeCleanVendorPkg(dir, 'nolicense', { 'lib.js': 'export const x = 1;\n' });
      fs.unlinkSync(path.join(dir, 'vendor', 'nolicense', 'LICENSE'));
      const hits = GATE.verifyVendorDir(path.join(dir, 'vendor'));
      ok(hits.some((h) => h.includes('LICENSE')), '缺 LICENSE 未被拦：' + hits.join('\n'));
    });

    withTmpVendor((dir) => {
      writeCleanVendorPkg(dir, 'goodlib', { 'index.mjs': 'export const ok = 1;\n' });
      fs.writeFileSync(path.join(dir, 'vendor', 'goodlib', 'sneaky.mjs'), 'export const s = 1;\n');
      const hits = GATE.verifyVendorDir(path.join(dir, 'vendor'));
      ok(hits.some((h) => h.includes('sneaky.mjs')), '未登记 sneaky.mjs 未被拦：' + hits.join('\n'));
    });

    withTmpVendor((dir) => {
      writeCleanVendorPkg(dir, 'goodlib', { 'index.mjs': 'export const ok = 1;\n' });
      fs.writeFileSync(path.join(dir, 'vendor', 'goodlib', 'index.mjs'), 'export const ok = 2;\n');
      const hits = GATE.verifyVendorDir(path.join(dir, 'vendor'));
      ok(hits.some((h) => h.includes('SHA-256')), 'SHA-256 篡改未被拦：' + hits.join('\n'));
    });

    withTmpVendor((dir) => {
      writeCleanVendorPkg(dir, 'goodlib', { 'index.mjs': 'export const ok = 1;\n' });
      fs.unlinkSync(path.join(dir, 'vendor', 'goodlib', 'index.mjs'));
      const hits = GATE.verifyVendorDir(path.join(dir, 'vendor'));
      ok(hits.some((h) => h.includes('missing')), '缺失已登记文件未被拦：' + hits.join('\n'));
    });

    withTmpVendor((dir) => {
      writeCleanVendorPkg(dir, 'goodlib', { 'index.mjs': 'export const ok = 1;\n' });
      fs.writeFileSync(path.join(dir, 'vendor', 'sentry.min.js'), sentryInject.vendorSource());
      const hits = GATE.auditDir(dir, { allowedGeneratedVendor: {} });
      ok(hits.some((h) => h.includes('sentry.min.js')), '未授权的 vendor/sentry.min.js 未被拦：' + hits.join('\n'));
    });

    withTmpVendor((dir) => {
      writeCleanVendorPkg(dir, 'goodlib', { 'index.mjs': 'export const ok = 1;\n' });
      fs.writeFileSync(path.join(dir, 'vendor', 'sentry.min.js'), sentryInject.vendorSource());
      const allowed = GATE.expectedGeneratedVendor('global', sentryInject);
      eq(GATE.auditDir(dir, { allowedGeneratedVendor: allowed }).join('\n'), '');
      fs.writeFileSync(path.join(dir, 'vendor', 'sentry.min.js'), sentryInject.vendorSource() + ';/*tamper*/');
      const bad = GATE.auditDir(dir, { allowedGeneratedVendor: allowed });
      ok(bad.some((h) => h.includes('sentry.min.js')), '篡改 sentry.min.js 未被拦：' + bad.join('\n'));
    });
  });

  test('正常代码不误伤', () => {
    const clean = [
      { name: 'ok.mjs', text: 'const html = "<div>ok</div>";\nconst proto = Object.create(null);\n// CSP blocks eval in pages\nconst s = String.fromCharCode(c >> 8, c & 0xff);\n' },
    ];
    eq(GATE.scan(clean).length, 0);
  });

  test('build.js 接入了 build/cws-readability-gate.js', () => {
    const buildSrc = fs.readFileSync(path.join(ROOT, 'build.js'), 'utf8');
    ok(/require\(['"]\.\/build\/cws-readability-gate\.js['"]\)/.test(buildSrc), 'build.js 未引入 cws-readability-gate.js');
    ok(/cwsReadabilityGate\(DIST/.test(buildSrc), 'build.js 未对 DIST 运行 cwsReadabilityGate');
    ok(/auditDir|verifyVendorDir/.test(fs.readFileSync(path.join(ROOT, 'build/cws-readability-gate.js'), 'utf8')),
      'cws-readability-gate.js 缺少通用 vendor 审计入口');
  });

  test('源码树 extension/ 零 legacy/ 且通过全量可读性与 vendor SHA-256 门禁', () => {
    ok(!fs.existsSync(path.join(ROOT, 'extension/vendor/pdfjs/legacy')),
      'extension/vendor/pdfjs/legacy 不可存在');
    const hits = GATE.auditDir(path.join(ROOT, 'extension'));
    eq(hits.join('\n'), '', 'extension/ 未通过 CWS 可读性 / vendor 门禁：\n' + hits.join('\n'));
  });

  test('★ Chrome dist/（及存在的 dist-china/ / dist-firefox/）与源码树共用同一套门禁判据', () => {
    const distDir = path.join(ROOT, 'dist');
    // CI unit job 只跑 npm test 不跑 build.js；本机必建 dist/（与 ext-reg-gates X10 同口径）。
    if (!fs.existsSync(distDir)) {
      if (process.env.CI) return;
      ok(false, 'dist/ 不存在 —— 先跑 node build.js 再校验 Chrome 产物');
    }
    for (const [name, flavor] of [['dist', 'global'], ['dist-china', 'china'], ['dist-firefox', 'global']]) {
      const dir = path.join(ROOT, name);
      if (!fs.existsSync(dir)) continue;
      ok(!fs.existsSync(path.join(dir, 'vendor/pdfjs/legacy')), `${name}/vendor/pdfjs/legacy 不应存在`);
      ok(fs.existsSync(path.join(dir, 'vendor/pdfjs/build/pdf.mjs')), `${name}/vendor/pdfjs/build/pdf.mjs 缺失`);
      ok(fs.existsSync(path.join(dir, 'vendor/pdfjs/build/pdf.worker.mjs')), `${name}/vendor/pdfjs/build/pdf.worker.mjs 缺失`);
      const allowedGeneratedVendor = GATE.expectedGeneratedVendor(flavor, sentryInject);
      const hits = GATE.auditDir(dir, { allowedGeneratedVendor });
      eq(hits.join('\n'), '', `${name}/ 未通过 CWS 可读性 / vendor 门禁：\n${hits.join('\n')}`);
    }
  });
});
