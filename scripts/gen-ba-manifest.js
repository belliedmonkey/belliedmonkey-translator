#!/usr/bin/env node
// scripts/gen-ba-manifest.js — BEL-455 Apple Background Assets 清单生成器。
//
// 从单一真源 `app/device-models.config.js` 派生指定 flavor 的 `ba-manifest.json`，
// 供 `api.belliedmonkey.cc/models/ba-manifest.json`（global）或
// `api.belliedmonkey.com/models/ba-manifest.json`（china）托管与 `BADownloaderExtension` 消费。
// 严格遵守 BAN-22（零上游第三方托管 URL）与合规隔离（中国版零 .cc / 禁用品牌）。
//
// 用法：
//   node scripts/gen-ba-manifest.js --flavor global [--out path/to/ba-manifest.json]
//   node scripts/gen-ba-manifest.js --flavor china  [--out path/to/ba-manifest.json]
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const DEFAULT_MAX_TOTAL_BYTES = 220 * 1024 * 1024; // 220 MiB

function loadDeviceModelsConfig(root = ROOT) {
  const file = path.join(root, 'app', 'device-models.config.js');
  const code = fs.readFileSync(file, 'utf8');
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(code, ctx, { filename: file });
  return ctx;
}

function buildBaManifest(flavor, opts = {}) {
  const f = flavor === 'china' ? 'china' : 'global';
  const cfg = loadDeviceModelsConfig(opts.root || ROOT);
  const relayBase = f === 'china' ? cfg.MT_MODEL_RELAY : cfg.MT_MODEL_RELAY_GLOBAL;
  const relayHost = new URL(relayBase).hostname;

  const entries = [];
  const pushModel = (id, kind, modelObj, essential) => {
    if (!modelObj || !Array.isArray(modelObj.files)) return;
    for (const file of modelObj.files) {
      if (!file || !file.path || !file.sha256 || !(file.size > 0)) continue;
      const url = relayBase + file.path;
      const host = new URL(url).hostname;
      if (host !== relayHost) {
        throw new Error(`BAN-22/BA 域名违例：${url} 不属于 ${relayHost}`);
      }
      entries.push({
        id,
        kind,
        dir: modelObj.dir,
        path: file.path,
        url,
        size: Number(file.size),
        sha256: String(file.sha256).toLowerCase(),
        essential: !!essential,
      });
    }
  };

  // 首启零摩擦核心集：Pack A（SenseVoice 153 MiB）+ 轻基础件（Silero VAD 2.2 MB + Smart Turn 9.8 MB + GTCRN 0.6 MB）
  pushModel('pack-a-sensevoice', 'sensevoice', cfg.mtDeviceSenseVoiceFor(f), true);
  pushModel('core-silero-vad', 'vad', cfg.mtDeviceVadFor(f), true);
  pushModel('core-smart-turn', 'turn', cfg.mtDeviceSmartTurnFor(f), false);
  if (typeof cfg.mtDeviceDenoiseFor === 'function') {
    pushModel('core-gtcrn-denoise', 'denoise', cfg.mtDeviceDenoiseFor(f), false);
  }

  const totalBytes = entries.reduce((sum, e) => sum + e.size, 0);
  const maxBytes = opts.maxTotalBytes || DEFAULT_MAX_TOTAL_BYTES;
  if (totalBytes > maxBytes) {
    throw new Error(`BA 清单总体积 ${totalBytes} 字节超过预算 ${maxBytes} 字节`);
  }

  return {
    schemaVersion: 1,
    flavor: f,
    relayHost,
    totalBytes,
    assets: entries,
  };
}

function main() {
  const args = process.argv.slice(2);
  let flavor = 'global';
  let outPath = '';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--flavor') flavor = args[++i] || 'global';
    else if (args[i] === '--out') outPath = args[++i] || '';
  }
  if (flavor !== 'global' && flavor !== 'china') {
    console.error(`✗ 未知 flavor：${flavor}（仅支持 global | china）`);
    process.exit(1);
  }
  const manifest = buildBaManifest(flavor);
  const json = JSON.stringify(manifest, null, 2) + '\n';
  if (outPath) {
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, json);
    console.log(`✓ 已生成 BA 清单 (${flavor}, ${manifest.assets.length} 项, ${(manifest.totalBytes / 1048576).toFixed(2)} MiB) → ${outPath}`);
  } else {
    process.stdout.write(json);
  }
}

if (require.main === module) main();

module.exports = { buildBaManifest, loadDeviceModelsConfig, DEFAULT_MAX_TOTAL_BYTES };
