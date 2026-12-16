// test/vendor.test.js — vendored 第三方库门禁（第九期 C + CWS Red Titanium 根治）。
//
// ① 文件与 VERSION 里记的 sha256 逐字一致：AMO / CWS 审核会比对第三方库是不是官方原样，
//    我们自己也不许改一个字节（垫片前置在 loader / pdfjs-polyfill.mjs，不进 vendor 文件）；
// ② LICENSE 在（Apache-2.0 要署名）；
// ③ 中国合规 grep 同一条正则也扫 .mjs；CWS 可读性门禁（Red Titanium）对 .mjs 零命中；
// ④ 剥掉现代全局 API（模拟 Safari 16.4 / iOS 17.2 / Chrome 109 / Firefox 109 / Node 20）后，
//    applyPolyfills / POLYFILL / pdfjs-polyfill.mjs 仍可驱动官方现代 pdf.mjs + pdf.worker.mjs 读真 PDF。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');
const { execFileSync } = require('child_process');
const { describe, test, ok, eq } = require('./harness');
const ROOT = path.join(__dirname, '..');
const V = path.join(ROOT, 'extension/vendor/pdfjs');

describe('vendor/pdfjs', () => {
  test('VERSION 里的 sha256 与文件一致（原样、未改，且无 legacy/）', () => {
    ok(!fs.existsSync(path.join(V, 'legacy')), 'extension/vendor/pdfjs/legacy 必须删除，防止 Red Titanium 回潮');
    const lines = fs.readFileSync(path.join(V, 'VERSION'), 'utf8').split('\n').filter((l) => /^[0-9a-f]{64}\s/.test(l));
    ok(lines.length === 2, 'VERSION 应记两份文件的 sha256');
    for (const l of lines) {
      const [sum, rel] = l.trim().split(/\s+/);
      const actual = crypto.createHash('sha256').update(fs.readFileSync(path.join(V, rel))).digest('hex');
      eq(actual, sum, rel + ' 被改动过或版本不对');
    }
  });

  test('LICENSE 在，且是 Apache-2.0', () => {
    ok(/Apache License/.test(fs.readFileSync(path.join(V, 'LICENSE'), 'utf8')));
  });

  test('extension/vendor/ 全部第三方脚本均有 VERSION SHA-256 登记、LICENSE、且中国合规与 CWS 门禁零命中', () => {
    const build = fs.readFileSync(path.join(ROOT, 'build.js'), 'utf8');
    const G = require('../build/china-gate.js');
    const CWS = require('../build/cws-readability-gate.js');
    const vendorDir = path.join(ROOT, 'extension/vendor');
    ok(/require\('\.\/build\/china-gate\.js'\)/.test(build), 'build.js 的中国合规门没有走 build/china-gate.js');
    ok(/require\('\.\/build\/cws-readability-gate\.js'\)/.test(build), 'build.js 没有走 build/cws-readability-gate.js');
    const vHits = CWS.verifyVendorDir(vendorDir, { allowedGeneratedVendor: {} });
    eq(vHits.join('\n'), '', 'extension/vendor/ 登记校验失败：\n' + vHits.join('\n'));
    for (const f of CWS.collectJsFiles(vendorDir)) {
      ok(G.scan([f], { grantHost: '' }).length === 0, f.name + ' 含中国版禁止的品牌/端点字样');
      ok(CWS.scan([f]).length === 0, f.name + ' 未通过 CWS 可读性/防混淆门禁');
    }
    ok(/m\?js\|json\|html\|css\|txt/.test(build), 'build.js 的中国合规扫描要包含 .mjs');
  });

  test('loader 的垫片前置在 blob 文本里，不进 vendor 文件，且与 pdfjs-polyfill.mjs 保持一致', () => {
    const L = require('../extension/learn/pdfjs-loader.js');
    eq(L.LIB, 'vendor/pdfjs/build/pdf.mjs');
    eq(L.WORKER, 'vendor/pdfjs/build/pdf.worker.mjs');
    for (const tok of ['withResolvers', 'asyncIterator', 'getOrInsertComputed', 'sumPrecise', 'toHex', 'Iterator']) {
      ok(L.POLYFILL.includes(tok), 'POLYFILL 缺少 ' + tok);
    }
    const libHead = fs.readFileSync(path.join(V, 'build/pdf.mjs'), 'utf8').slice(0, 400);
    ok(!/withResolvers = function/.test(libHead), 'vendor 文件里不该有我们的垫片');

    // loader 的 applyPolyfills 与 pdfjs-polyfill.mjs 的 applyPolyfills 必须逐字等价（忽略外层缩进）
    const polySrc = fs.readFileSync(path.join(ROOT, 'extension/learn/pdfjs-polyfill.mjs'), 'utf8');
    const norm = (s) => s.replace(/^[ \t]+/gm, '').trim();
    const fnStart = polySrc.indexOf('function applyPolyfills(');
    const fnEnd = polySrc.lastIndexOf('\napplyPolyfills(');
    ok(fnStart >= 0 && fnEnd > fnStart, 'pdfjs-polyfill.mjs 应导出 applyPolyfills(g)');
    eq(norm(L.applyPolyfills.toString()), norm(polySrc.slice(fnStart, fnEnd)),
      'pdfjs-loader.js 与 pdfjs-polyfill.mjs 的 applyPolyfills 实现漂移');
  });

  test('App blob 路 L.POLYFILL 在剥掉现代 API 的 vm 上下文里能完整补齐', () => {
    const L = require('../extension/learn/pdfjs-loader.js');
    const ctx = {
      ReadableStream: function RS() {},
      Blob: function B() {},
      Response: function R() {},
      URL: function U(u, b) { return b !== undefined ? new URL(u, b) : new URL(u); },
      AbortController,
      AbortSignal: function AS() {},
    };
    ctx.ReadableStream.prototype = {};
    ctx.Blob.prototype = {};
    ctx.Response.prototype = {};
    vm.createContext(ctx);
    // 在新 vm 自己的 realm 上剥掉 ES2023–ES2026 API，确保测试真正测到垫片而非 V8 原生实现
    vm.runInContext(`
      delete globalThis.Iterator;
      const ip = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]()));
      for (const k of ['map', 'filter', 'take', 'drop', 'flatMap', 'some', 'every', 'find', 'forEach', 'reduce', 'toArray']) delete ip[k];
      for (const P of [Map.prototype, WeakMap.prototype]) { delete P.getOrInsert; delete P.getOrInsertComputed; }
      delete Math.sumPrecise;
      delete Promise.try;
      delete Promise.withResolvers;
      delete URL.parse;
      delete Uint8Array.fromBase64;
      delete Uint8Array.fromHex;
      delete Uint8Array.prototype.toBase64;
      delete Uint8Array.prototype.toHex;
      for (const k of ['intersection', 'union', 'difference', 'symmetricDifference', 'isSubsetOf', 'isSupersetOf', 'isDisjointFrom']) delete Set.prototype[k];
      delete AbortSignal.any;
      delete ArrayBuffer.prototype.transferToFixedLength;
    `, ctx);
    vm.runInContext(L.POLYFILL, ctx);

    const check = vm.runInContext(`({
      withResolvers: typeof Promise.withResolvers,
      promiseTry: typeof Promise.try,
      asyncIter: typeof ReadableStream.prototype[Symbol.asyncIterator],
      iterCtor: typeof Iterator,
      iterSome: typeof Iterator.prototype.some,
      iterChain: new Map([['a', 1], ['b', 2], ['c', 3]]).values().filter(x => x > 1).map(x => x * 10).toArray().join(','),
      mapUpsert: (() => { const m = new Map(); m.getOrInsert('x', 42); return m.getOrInsertComputed('y', k => k + '!') + ':' + m.get('x'); })(),
      sumPrecise: Math.sumPrecise([1, 2, 3, 0.1, 0.2]),
      sumCancel: Math.sumPrecise([1e16, 1, -1e16]),
      setInter: [...new Set([1, 2, 3]).intersection(new Set([2, 3, 4]))].join(','),
      urlParseOk: URL.parse('https://example.com/a')?.hostname,
      urlParseBad: URL.parse('not a url'),
      hex: new Uint8Array([0x0a, 0xff]).toHex(),
      b64RoundTrip: Uint8Array.fromBase64(new Uint8Array([72, 105, 33]).toBase64()).toHex(),
      abortAny: typeof AbortSignal.any,
      transferFixed: new ArrayBuffer(8).transferToFixedLength(4).byteLength,
      respBytes: typeof Response.prototype.bytes,
      blobBytes: typeof Blob.prototype.bytes,
    })`, ctx);

    eq(check.withResolvers, 'function');
    eq(check.promiseTry, 'function');
    eq(check.asyncIter, 'function');
    eq(check.iterCtor, 'function');
    eq(check.iterSome, 'function');
    eq(check.iterChain, '20,30');
    eq(check.mapUpsert, 'y!:42');
    eq(check.sumPrecise, 6.3);
    eq(check.sumCancel, 1);
    eq(check.setInter, '2,3');
    eq(check.urlParseOk, 'example.com');
    eq(check.urlParseBad, null);
    eq(check.hex, '0aff');
    eq(check.b64RoundTrip, '486921');
    eq(check.abortAny, 'function');
    eq(check.transferFixed, 4);
    eq(check.respBytes, 'function');
    eq(check.blobBytes, 'function');
  });

  test('剥掉现代标准库后，pdfjs-polyfill.mjs 仍能让 build/pdf.mjs + build/pdf.worker.mjs 读真 PDF', () => {
    const polyfillUrl = require('url').pathToFileURL(path.join(ROOT, 'extension/learn/pdfjs-polyfill.mjs')).href;
    const pdfUrl = require('url').pathToFileURL(path.join(V, 'build/pdf.mjs')).href;
    const workerUrl = require('url').pathToFileURL(path.join(V, 'build/pdf.worker.mjs')).href;
    const script = `
      delete globalThis.Iterator;
      const ip = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]()));
      for (const k of ['map', 'filter', 'take', 'drop', 'flatMap', 'some', 'every', 'find', 'forEach', 'reduce', 'toArray']) delete ip[k];
      for (const P of [Map.prototype, WeakMap.prototype]) { delete P.getOrInsert; delete P.getOrInsertComputed; }
      delete Math.sumPrecise;
      delete Promise.try;
      delete Promise.withResolvers;
      delete URL.parse;
      delete Uint8Array.fromBase64;
      delete Uint8Array.fromHex;
      delete Uint8Array.prototype.toBase64;
      delete Uint8Array.prototype.toHex;
      delete Set.prototype.intersection;
      delete AbortSignal.any;
      delete ArrayBuffer.prototype.transferToFixedLength;
      delete Response.prototype.bytes;
      delete Blob.prototype.bytes;
      delete ReadableStream.prototype[Symbol.asyncIterator];
      if (typeof process.getBuiltinModule !== 'function') {
        const { createRequire } = await import('node:module');
        const req = createRequire(import.meta.url);
        process.getBuiltinModule = (id) => req('node:' + id.replace(/^node:/, ''));
      }
      await import(${JSON.stringify(polyfillUrl)});
      const pdfjs = await import(${JSON.stringify(pdfUrl)});
      pdfjs.GlobalWorkerOptions.workerSrc = ${JSON.stringify(workerUrl)};
      const pdf = Buffer.from("%PDF-1.4\\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj\\n4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\\n5 0 obj << /Length 44 >>\\nstream\\nBT /F1 12 Tf 72 720 Td (Modern PDF OK) Tj ET\\nendstream\\nendobj\\nxref\\n0 6\\n0000000000 65535 f \\n0000000009 00000 n \\n0000000058 00000 n \\n0000000115 00000 n \\n0000000241 00000 n \\n0000000311 00000 n \\ntrailer << /Size 6 /Root 1 0 R >>\\nstartxref\\n405\\n%%EOF\\n", "latin1");
      const task = pdfjs.getDocument({ data: new Uint8Array(pdf), isEvalSupported: false });
      const doc = await task.promise;
      const p = await doc.getPage(1);
      const tc = await p.getTextContent({ includeMarkedContent: true });
      const out = { pages: doc.numPages, text: tc.items.map(i => i.str).join(' '), fp: doc.fingerprints };
      await task.destroy();
      process.stdout.write(JSON.stringify(out));
    `;
    const raw = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    const res = JSON.parse(raw);
    eq(res.pages, 1);
    ok(res.text.includes('Modern PDF OK'), 'unexpected text: ' + res.text);
    ok(Array.isArray(res.fp) && /^[0-9a-f]{32}$/.test(res.fp[0]), 'bad fingerprints: ' + JSON.stringify(res.fp));
  });
});
