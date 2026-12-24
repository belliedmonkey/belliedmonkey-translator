#!/usr/bin/env node
// 把一个离线朗读模型目录打成 App 能下载的 zip，并打印 app/device-models.config.js 要的那一行
// （sha256 / size）。模型不进仓库、不进包：经自家中继（api.belliedmonkey.cc / .com）分发。
//
//   node scripts/pack-device-models.js kokoro-zh-en-k4b <模型目录> <model.int8.onnx>
//   node scripts/pack-device-models.js paradee-thai <模型目录> <model.int8.onnx>
//
// BEL-525 零 GPL/espeak 纪律：禁止打包任何 espeak-ng 数据目录。
// 现行离线 TTS 均走零 espeak 后端：Pokka Mini（Rust CPU+AMX）、Paradee-Thai（ORT）与
// Kokoro K4b（ORT + 零堆 mmap BML1 词典）。布局扁平，App 解到 Application Support/mt-speech/<dir>/。
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const [name, srcDir, modelFile] = process.argv.slice(2);
if (!name || !srcDir || !modelFile) {
  console.error('usage: pack-device-models.js <name> <dir> <model.onnx>');
  process.exit(1);
}

const FORBIDDEN_GPL_ENTRY_RE = /^espeak[-_]ng/i;
function assertNoGplAssets(dir) {
  for (const entry of fs.readdirSync(dir)) {
    if (FORBIDDEN_GPL_ENTRY_RE.test(entry)) {
      console.error(`✗ 拒绝打包 GPL-3.0 资产：${entry}（BEL-525 零 espeak 门禁）`);
      process.exit(1);
    }
  }
}

assertNoGplAssets(srcDir);

const OUT = path.join(__dirname, '..', '.local', 'device-models');
fs.mkdirSync(OUT, { recursive: true });
const zip = path.join(OUT, name + '.zip');

// Kokoro K4b 精简包（BEL-471 v2 / BEL-518）：零 espeak、零 jieba dict，仅含量化权重 + 7 声线 + BML1 词典。
const KOKORO_K4B = [modelFile, 'voices_7spk.bin', 'tokens.txt', 'lexicon_zh_en.bin'];
// Paradee-Thai（BEL-414）：Apache-2.0 权重 + config.json + FastThaiG2P 62k 词典。
const PARADEE = [modelFile, 'config.json', 'thai-lexicon.tsv'];

const isKokoro = /^kokoro/.test(name);
const isParadee = /^paradee/.test(name);
const want = isKokoro ? KOKORO_K4B : isParadee ? PARADEE : [modelFile, 'tokens.txt'];
for (const f of want) {
  if (!fs.existsSync(path.join(srcDir, f))) {
    console.error('✗ 缺 ' + f);
    process.exit(1);
  }
}
fs.rmSync(zip, { force: true });
// -X 去掉 macOS 的扩展属性；-r 递归；在源目录里打，路径才是扁平的
execFileSync('zip', ['-q', '-r', '-X', zip, ...want], { cwd: srcDir, stdio: 'inherit' });
const buf = fs.readFileSync(zip);
const sha = crypto.createHash('sha256').update(buf).digest('hex');
const row = {
  file: name + '.zip',
  size: buf.length,
  sha256: sha,
  type: isKokoro ? 'kokoro' : isParadee ? 'paradee' : 'vits',
  model: modelFile,
  tokens: isParadee ? 'config.json' : 'tokens.txt',
  dataDir: '',
};
if (isKokoro) {
  row.voices = 'voices_7spk.bin';
  row.dictDir = '';
  row.lexicon = 'lexicon_zh_en.bin';
}
if (isParadee) {
  row.lexicon = 'thai-lexicon.tsv';
}
console.log(JSON.stringify(row, null, 2));
console.log('→ ' + path.relative(process.cwd(), zip));
