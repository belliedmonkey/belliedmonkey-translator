// learn/pdfjs-polyfill.mjs — pdf.js 现代构建（pdfjs-dist@6.3.289 build/）在旧引擎里缺的标准库垫片。
// 覆盖 Safari iOS 17.2+ / macOS 13.3+ (16.4+)、Chrome MV3 (<147)、Firefox 109+ (<144) 及 Node 20–26：
// 作为 ES 模块被 pdfjs-worker.mjs（及 Node 评测脚本）先于 vendor 模块导入，保证模块顶层求值前垫片已在。
// 内容与 pdfjs-loader.js 的 applyPolyfills 保持一致（那份给主线程与 App blob，这份给扩展 Worker 模块）。
export function applyPolyfills(g) {
  const G = g || globalThis;
  const def = (obj, key, val) => {
    try {
      if (G.Object && typeof G.Object.defineProperty === 'function') {
        G.Object.defineProperty(obj, key, { value: val, writable: true, configurable: true });
      } else {
        obj[key] = val;
      }
    } catch (_) {
      try { obj[key] = val; } catch (_2) {}
    }
  };
  try {
    if (G.Promise && typeof G.Promise.withResolvers !== 'function') {
      def(G.Promise, 'withResolvers', function () {
        let res, rej;
        const promise = new this((a, b) => { res = a; rej = b; });
        return { promise, resolve: res, reject: rej };
      });
    }
    if (G.Promise && typeof G.Promise.try !== 'function') {
      def(G.Promise, 'try', function (fn, ...args) {
        return new this((resolve) => { resolve(fn(...args)); });
      });
    }
    if (G.ReadableStream && G.ReadableStream.prototype && G.Symbol && G.Symbol.asyncIterator &&
        !G.ReadableStream.prototype[G.Symbol.asyncIterator]) {
      def(G.ReadableStream.prototype, G.Symbol.asyncIterator, async function* () {
        const r = this.getReader();
        try {
          for (;;) {
            const x = await r.read();
            if (x.done) return;
            yield x.value;
          }
        } finally {
          r.releaseLock();
        }
      });
    }
    const iterProto = (G.Array && G.Symbol && G.Symbol.iterator && G.Object)
      ? G.Object.getPrototypeOf(G.Object.getPrototypeOf([][G.Symbol.iterator]()))
      : null;
    if (typeof G.Iterator === 'undefined' && iterProto) {
      function Iterator() {}
      Iterator.prototype = iterProto;
      def(G, 'Iterator', Iterator);
    }
    if (iterProto) {
      if (typeof iterProto.map !== 'function') {
        def(iterProto, 'map', function* (fn) { let i = 0; for (const v of this) yield fn(v, i++); });
      }
      if (typeof iterProto.filter !== 'function') {
        def(iterProto, 'filter', function* (fn) { let i = 0; for (const v of this) if (fn(v, i++)) yield v; });
      }
      if (typeof iterProto.take !== 'function') {
        def(iterProto, 'take', function* (n) {
          const max = G.Number(n);
          let i = 0;
          if (max <= 0 || G.Number.isNaN(max)) return;
          for (const v of this) { yield v; if (++i >= max) return; }
        });
      }
      if (typeof iterProto.drop !== 'function') {
        def(iterProto, 'drop', function* (n) {
          const skip = G.Number(n);
          let i = 0;
          for (const v of this) { if (i++ >= skip) yield v; }
        });
      }
      if (typeof iterProto.flatMap !== 'function') {
        def(iterProto, 'flatMap', function* (fn) { let i = 0; for (const v of this) yield* fn(v, i++); });
      }
      if (typeof iterProto.some !== 'function') {
        def(iterProto, 'some', function (fn) { let i = 0; for (const v of this) if (fn(v, i++)) return true; return false; });
      }
      if (typeof iterProto.every !== 'function') {
        def(iterProto, 'every', function (fn) { let i = 0; for (const v of this) if (!fn(v, i++)) return false; return true; });
      }
      if (typeof iterProto.find !== 'function') {
        def(iterProto, 'find', function (fn) { let i = 0; for (const v of this) if (fn(v, i++)) return v; return undefined; });
      }
      if (typeof iterProto.forEach !== 'function') {
        def(iterProto, 'forEach', function (fn) { let i = 0; for (const v of this) fn(v, i++); });
      }
      if (typeof iterProto.reduce !== 'function') {
        def(iterProto, 'reduce', function (fn, init) {
          let acc = init, hasInit = arguments.length >= 2, i = 0;
          for (const v of this) {
            if (!hasInit) { acc = v; hasInit = true; i++; continue; }
            acc = fn(acc, v, i++);
          }
          if (!hasInit) throw new G.TypeError('Reduce of empty iterator with no initial value');
          return acc;
        });
      }
      if (typeof iterProto.toArray !== 'function') {
        def(iterProto, 'toArray', function () { return [...this]; });
      }
    }
    for (const Ctor of [G.Map, G.WeakMap]) {
      const P = Ctor && Ctor.prototype;
      if (!P) continue;
      if (typeof P.getOrInsert !== 'function') {
        def(P, 'getOrInsert', function (key, defaultValue) {
          if (this.has(key)) return this.get(key);
          this.set(key, defaultValue);
          return defaultValue;
        });
      }
      if (typeof P.getOrInsertComputed !== 'function') {
        def(P, 'getOrInsertComputed', function (key, callback) {
          if (this.has(key)) return this.get(key);
          const value = callback(key);
          this.set(key, value);
          return value;
        });
      }
    }
    if (G.Math && typeof G.Math.sumPrecise !== 'function') {
      def(G.Math, 'sumPrecise', function (items) {
        let sum = -0, comp = 0, posInf = false, negInf = false, hasNan = false;
        for (const raw of items) {
          if (typeof raw !== 'number') throw new G.TypeError('Math.sumPrecise requires numbers');
          if (G.Number.isNaN(raw)) { hasNan = true; continue; }
          if (raw === Infinity) { posInf = true; continue; }
          if (raw === -Infinity) { negInf = true; continue; }
          if (hasNan || (posInf && negInf)) continue;
          if (raw === 0 && sum === 0) {
            sum = (1 / raw === -Infinity && 1 / sum === -Infinity) ? -0 : 0;
            continue;
          }
          const t = sum + raw;
          if (G.Math.abs(sum) >= G.Math.abs(raw)) comp += (sum - t) + raw;
          else comp += (raw - t) + sum;
          sum = t;
        }
        if (hasNan || (posInf && negInf)) return NaN;
        if (posInf) return Infinity;
        if (negInf) return -Infinity;
        return sum + comp;
      });
    }
    if (G.Set && G.Set.prototype) {
      const SP = G.Set.prototype;
      const toSetLike = (o) => (o && typeof o.has === 'function' ? o : new G.Set(o));
      if (typeof SP.intersection !== 'function') {
        def(SP, 'intersection', function (other) {
          const o = toSetLike(other), out = new G.Set();
          for (const v of this) if (o.has(v)) out.add(v);
          return out;
        });
      }
      if (typeof SP.union !== 'function') {
        def(SP, 'union', function (other) {
          const out = new G.Set(this);
          for (const v of other) out.add(v);
          return out;
        });
      }
      if (typeof SP.difference !== 'function') {
        def(SP, 'difference', function (other) {
          const o = toSetLike(other), out = new G.Set();
          for (const v of this) if (!o.has(v)) out.add(v);
          return out;
        });
      }
      if (typeof SP.symmetricDifference !== 'function') {
        def(SP, 'symmetricDifference', function (other) {
          const out = new G.Set(this);
          for (const v of other) { if (out.has(v)) out.delete(v); else out.add(v); }
          return out;
        });
      }
      if (typeof SP.isSubsetOf !== 'function') {
        def(SP, 'isSubsetOf', function (other) {
          const o = toSetLike(other);
          for (const v of this) if (!o.has(v)) return false;
          return true;
        });
      }
      if (typeof SP.isSupersetOf !== 'function') {
        def(SP, 'isSupersetOf', function (other) {
          for (const v of other) if (!this.has(v)) return false;
          return true;
        });
      }
      if (typeof SP.isDisjointFrom !== 'function') {
        def(SP, 'isDisjointFrom', function (other) {
          const o = toSetLike(other);
          for (const v of this) if (o.has(v)) return false;
          return true;
        });
      }
    }
    if (G.URL && typeof G.URL.parse !== 'function') {
      def(G.URL, 'parse', function (url, base) {
        try { return arguments.length > 1 && base !== undefined ? new G.URL(url, base) : new G.URL(url); }
        catch (_) { return null; }
      });
    }
    if (G.Uint8Array && G.Uint8Array.prototype) {
      const U = G.Uint8Array, UP = U.prototype;
      const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
      if (typeof UP.toHex !== 'function') {
        def(UP, 'toHex', function () {
          let s = '';
          for (let i = 0; i < this.length; i++) s += this[i].toString(16).padStart(2, '0');
          return s;
        });
      }
      if (typeof U.fromHex !== 'function') {
        def(U, 'fromHex', function (hex) {
          const clean = G.String(hex);
          if (clean.length % 2 !== 0) throw new G.SyntaxError('Invalid hex string');
          const out = new U(clean.length / 2);
          for (let i = 0; i < out.length; i++) {
            const b = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
            if (G.Number.isNaN(b)) throw new G.SyntaxError('Invalid hex string');
            out[i] = b;
          }
          return out;
        });
      }
      if (typeof UP.toBase64 !== 'function') {
        def(UP, 'toBase64', function (opts) {
          const alph = opts && opts.alphabet === 'base64url' ? B64.slice(0, 62) + '-_' : B64;
          const omit = !!(opts && opts.omitPadding);
          let out = '';
          for (let i = 0; i < this.length; i += 3) {
            const a = this[i];
            const hb = i + 1 < this.length, b = hb ? this[i + 1] : 0;
            const hc = i + 2 < this.length, c = hc ? this[i + 2] : 0;
            const t = (a << 16) | (b << 8) | c;
            out += alph[(t >> 18) & 63] + alph[(t >> 12) & 63]
              + (hb ? alph[(t >> 6) & 63] : (omit ? '' : '='))
              + (hc ? alph[t & 63] : (omit ? '' : '='));
          }
          return out;
        });
      }
      if (typeof U.fromBase64 !== 'function') {
        def(U, 'fromBase64', function (str, opts) {
          let s = G.String(str).replace(/\s+/g, '');
          if (opts && opts.alphabet === 'base64url') s = s.replace(/-/g, '+').replace(/_/g, '/');
          s = s.replace(/=+$/, '');
          if (s.length % 4 === 1) throw new G.SyntaxError('Invalid base64 string');
          const out = new U(G.Math.floor((s.length * 3) / 4));
          let o = 0;
          for (let i = 0; i < s.length; i += 4) {
            const c0 = B64.indexOf(s[i]), c1 = B64.indexOf(s[i + 1]);
            const c2 = i + 2 < s.length ? B64.indexOf(s[i + 2]) : 0;
            const c3 = i + 3 < s.length ? B64.indexOf(s[i + 3]) : 0;
            if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) throw new G.SyntaxError('Invalid base64 string');
            out[o++] = (c0 << 2) | (c1 >> 4);
            if (i + 2 < s.length) out[o++] = ((c1 & 15) << 4) | (c2 >> 2);
            if (i + 3 < s.length) out[o++] = ((c2 & 3) << 6) | c3;
          }
          return out;
        });
      }
    }
    if (G.AbortSignal && typeof G.AbortSignal.any !== 'function' && typeof G.AbortController === 'function') {
      def(G.AbortSignal, 'any', function (signals) {
        const ac = new G.AbortController();
        const list = [...signals];
        for (const s of list) if (s && s.aborted) { ac.abort(s.reason); return ac.signal; }
        for (const s of list) {
          if (s && typeof s.addEventListener === 'function') {
            s.addEventListener('abort', () => ac.abort(s.reason), { once: true });
          }
        }
        return ac.signal;
      });
    }
    if (G.ArrayBuffer && G.ArrayBuffer.prototype && typeof G.ArrayBuffer.prototype.transferToFixedLength !== 'function') {
      def(G.ArrayBuffer.prototype, 'transferToFixedLength', function (newLen) {
        const len = newLen === undefined ? this.byteLength : G.Number(newLen);
        const out = new G.ArrayBuffer(len);
        new G.Uint8Array(out).set(new G.Uint8Array(this, 0, G.Math.min(len, this.byteLength)));
        return out;
      });
    }
    if (G.Response && G.Response.prototype && typeof G.Response.prototype.bytes !== 'function') {
      def(G.Response.prototype, 'bytes', async function () { return new G.Uint8Array(await this.arrayBuffer()); });
    }
    if (G.Blob && G.Blob.prototype && typeof G.Blob.prototype.bytes !== 'function') {
      def(G.Blob.prototype, 'bytes', async function () { return new G.Uint8Array(await this.arrayBuffer()); });
    }
    if (G.Array && G.Array.prototype && typeof G.Array.prototype.findLast !== 'function') {
      def(G.Array.prototype, 'findLast', function (fn, thisArg) {
        for (let i = this.length - 1; i >= 0; i--) {
          if (fn.call(thisArg, this[i], i, this)) return this[i];
        }
        return undefined;
      });
    }
  } catch (_) {}
}

applyPolyfills(globalThis);
