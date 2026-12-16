// test/cws-readability-gate.test.js — CWS Code Readability Requirements (Red Titanium) 防回潮门禁。
//
// CWS 于 2026-12-16 拒审 1.23.6（Violation ID: Red Titanium / Routing ID: FZSL）：
// pdfjs-dist legacy/build/ 附带的 core-js IE6/IE8 垫片触发静态混淆/可疑拼接拦截。
// 本门禁确保：
//   1. build/cws-readability-gate.js 能真实命中 Red Titanium 已知特征（先红后绿）；
//   2. build.js 在打包每个扩展产物（global / china / firefox）时强制执行此门禁；
//   3. 源码树 extension/ 与构建产物 dist/ 零残留 legacy/ 及 Red Titanium 命中特征。
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const GATE = require('../build/cws-readability-gate.js');

describe('CWS Red Titanium 防回潮门禁', () => {
  test('★ 门禁本身能红：命中 core-js IE6/IE8 Red Titanium 特征并给出 file:line', () => {
    const samples = [
      ['activex-htmlfile', 'var n = new ActiveXObject("htmlfile");'],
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

  test('正常代码不误伤', () => {
    const clean = [
      { name: 'ok.mjs', text: 'const html = "<div>ok</div>";\nconst proto = Object.create(null);\n' },
    ];
    eq(GATE.scan(clean).length, 0);
  });

  test('build.js 接入了 build/cws-readability-gate.js', () => {
    const buildSrc = fs.readFileSync(path.join(ROOT, 'build.js'), 'utf8');
    ok(/require\(['"]\.\/build\/cws-readability-gate\.js['"]\)/.test(buildSrc), 'build.js 未引入 cws-readability-gate.js');
    ok(/cwsReadabilityGate\(DIST/.test(buildSrc), 'build.js 未对 DIST 运行 cwsReadabilityGate');
  });

  test('源码树 extension/ 零 legacy/ 且零 Red Titanium 特征', () => {
    ok(!fs.existsSync(path.join(ROOT, 'extension/vendor/pdfjs/legacy')),
      'extension/vendor/pdfjs/legacy 不可存在');
    const hits = GATE.scanDir(path.join(ROOT, 'extension'));
    eq(hits.join('\n'), '', 'extension/ 命中 Red Titanium 特征：\n' + hits.join('\n'));
  });

  test('★ Chrome dist/（及存在的 dist-china/ / dist-firefox/）零 Red Titanium 特征', () => {
    const distDir = path.join(ROOT, 'dist');
    // CI unit job 只跑 npm test 不跑 build.js；本机必建 dist/（与 ext-reg-gates X10 同口径）。
    if (!fs.existsSync(distDir)) {
      if (process.env.CI) return;
      ok(false, 'dist/ 不存在 —— 先跑 node build.js 再校验 Chrome 产物');
    }
    for (const name of ['dist', 'dist-china', 'dist-firefox']) {
      const dir = path.join(ROOT, name);
      if (!fs.existsSync(dir)) continue;
      ok(!fs.existsSync(path.join(dir, 'vendor/pdfjs/legacy')), `${name}/vendor/pdfjs/legacy 不应存在`);
      ok(fs.existsSync(path.join(dir, 'vendor/pdfjs/build/pdf.mjs')), `${name}/vendor/pdfjs/build/pdf.mjs 缺失`);
      ok(fs.existsSync(path.join(dir, 'vendor/pdfjs/build/pdf.worker.mjs')), `${name}/vendor/pdfjs/build/pdf.worker.mjs 缺失`);
      const hits = GATE.scanDir(dir);
      eq(hits.join('\n'), '', `${name}/ 命中 Red Titanium 特征：\n${hits.join('\n')}`);
    }
  });
});
