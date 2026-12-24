// test/bel520-pokka-v105-hardset.test.js — BEL-520 PokkaCore 1.0.5 TN boundary, Gradium Track-P dataset & HF Leaderboard anchor gate
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { describe, test, ok, eq, deepEq } = require('./harness');
const chinaGate = require('../build/china-gate.js');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function sha256Canonical(obj) {
  const raw = JSON.stringify(obj, Object.keys(obj).sort());
  void raw;
  const sortDeep = (x) => {
    if (Array.isArray(x)) return x.map(sortDeep);
    if (x && typeof x === 'object') {
      const o = {};
      for (const k of Object.keys(x).sort()) o[k] = sortDeep(x[k]);
      return o;
    }
    return x;
  };
  return crypto.createHash('sha256').update(JSON.stringify(sortDeep(obj))).digest('hex');
}

describe('BEL-520 · Gradium Track-P 冻结难句集与 8 语伴随集完整性', () => {
  test('tts-hard-sentences-v1.json 满足双集隔离、SHA-256 锁定、零隐私/禁词', () => {
    const raw = read('eval/bench/datasets/tts-hard-sentences-v1.json');
    const ds = JSON.parse(raw);
    eq(ds.schema, 'belliedmonkey.bm-bench-tts-hard-dataset.v1');
    eq(ds.datasetTrack, 'Track-P');
    eq(ds.compositeScore, null);
    eq(ds.gradiumSource.license, 'CC-BY-4.0');
    eq(ds.gradiumItems.length, 200);
    eq(ds.companion8LangItems.length, 32);

    const byLang = {};
    for (const it of ds.gradiumItems) {
      byLang[it.lang] = (byLang[it.lang] || 0) + 1;
    }
    deepEq(byLang, { en: 40, fr: 40, es: 40, pt: 40, de: 40 });

    const cmpByLang = {};
    for (const it of ds.companion8LangItems) {
      cmpByLang[it.lang] = (cmpByLang[it.lang] || 0) + 1;
    }
    deepEq(cmpByLang, { zh: 4, ja: 4, ko: 4, it: 4, ru: 4, ar: 4, th: 4, yue: 4 });

    eq(sha256Canonical(ds.gradiumItems), ds.gradiumItemsSha256, 'gradiumItems SHA-256 drift');
    eq(sha256Canonical(ds.companion8LangItems), ds.companionItemsSha256, 'companion8LangItems SHA-256 drift');
    ok(!/\/workspace\/|\/Users\/|sk-[A-Za-z0-9]{20,}/.test(raw), 'dataset must not leak private paths or keys');
    deepEq(chinaGate.scan([{ name: 'tts-hard-sentences-v1.json', text: raw }]), [], 'dataset hit china-gate');
  });
});

describe('BEL-520 · Swift ↔ PokkaCore 1.0.5 TN 职责边界与幂等门禁', () => {
  test('pokka-tts.swift 移除 pt 重复规则交由 Rust 1.0.5，严守 it/ru/ar/zh 增量与零 Metal', () => {
    const swift = read('app/native/pokka-tts.swift');
    ok(!/case\s+"pt"\s*:/.test(swift), 'pt 必须交由 pokka-core 1.0.5 处理，防止破坏千分位/日期/货币');
    ok(!/func\s+intToPt\b/.test(swift), '移除已废弃的 intToPt');
    ok(/case\s+"it"\s*:/.test(swift) && /case\s+"ru"\s*:/.test(swift) && /case\s+"ar"\s*:/.test(swift) && /case\s+"zh"\s*:/.test(swift),
      '必须保留上游 1.0.5 仍未覆盖的 it/ru/ar/zh 增量');
    ok(/forbiddenLangs:\s*Set<String>\s*=\s*\["th"\]/.test(swift), '泰语永久保留 Paradee-Thai');
    ok(!/import Metal\b|MTLCreateSystemDefaultDevice/.test(swift), '严禁引入 Metal');

    const unit = read('scripts/test-pokka-tts.swift');
    ok(/idempotencySamples/.test(unit) && /normalize must be idempotent/.test(unit), 'Swift 单测必须锁住全语种幂等性');
  });
});

describe('BEL-520 · HF Open TTS Leaderboard 锚点与商用许可解耦登记', () => {
  test('models/pokka-tts.md 与 docs/benchmarks.md 同步记录 third-party 锚点与非商用标签', () => {
    for (const rel of ['models/pokka-tts.md', 'docs/benchmarks.md']) {
      const txt = read(rel);
      ok(/Hugging Face Open TTS Leaderboard/i.test(txt), `${rel} 缺少 HF Open TTS Leaderboard 来源`);
      ok(/third-party/i.test(txt), `${rel} 必须标注 third-party 口径`);
      ok(/OmniVoice/.test(txt) && /Drama-3/.test(txt) && /phonon-40m-de/.test(txt) && /phonon-40m-es/.test(txt),
        `${rel} 缺少关键前沿参考模型`);
      ok(/benchmark-reference-only · non-commercial/.test(txt), `${rel} 缺少非商用参考锚点标签`);
      ok(/Paradee-8M-v1\.3/.test(txt) && /ZONOS3-Mini/.test(txt), `${rel} 缺少 Apache-2.0 对照锚点`);
      ok(/3\.03%/.test(txt) && /3\.09%/.test(txt) && /11\.40%/.test(txt), `${rel} 缺少关键榜单或 1.0.5 实测指标`);
    }
  });
});
