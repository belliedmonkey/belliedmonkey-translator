#!/usr/bin/env node
// scripts/verify-no-gpl-deps.js — Mechanical zero-GPL / zero-espeak dependency audit gate (BEL-525).
//
// Scans three layers so GPL-3.0 `espeak-ng` (and any unapproved third-party GPL/AGPL dependency)
// cannot silently creep into model manifests, packaging scripts, Swift native sources, license
// disclosures, or shipped Apple binaries (`.xcframework`, `.framework`, `.app`, `.a`, `.o`):
//
//   (a) Source & config audit:
//       - `app/device-models.config.js` (hard-fails on any espeak/GPL ref in default TTS, Kokoro K4b,
//         Mac flagship, or non-TTS models; tracks the 6 optional legacy EU Piper packs as transitional
//         debt and fails on them under `--strict-source` / `--strict`, or immediately if any new entry appears)
//       - `scripts/pack-device-models.js` (must not bundle `espeak-ng-data`)
//       - `app/native/**/*.swift` (hard-fails on any direct `espeak` / `espeak_ng` / `espeak-ng-data`
//         code reference; tracks legacy `SherpaOnnxOfflineTts` fallback in `speech-bridge.swift` only)
//   (b) License disclosure audit:
//       - `THIRD-PARTY.md` & `NOTICE` (hard-fails on any unapproved third-party GPL/AGPL/CC-BY-NC/espeak-ng entry)
//   (c) Binary symbol & string audit (`--binary <path>` or auto-discovered `app/native/vendor/*`):
//       - Runs `lipo -archs` + `nm -gU` + `strings` on Mach-O / static `ar` archives to count true
//         `espeak` / `espeak_ng` symbols (excluding `OfflineSpeaker` / `SpeakerEmbedding` false positives).
//       - Fails non-zero when `--strict-binary` (or `--strict`) is set and any scanned binary contains
//         > 0 `espeak` symbols/strings (or when no binary target could be scanned).
//
// Usage:
//   node scripts/verify-no-gpl-deps.js [--binary <path>] [--strict-binary] [--strict-source] [--strict] [--binary-only] [--root <dir>] [--json]
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const DEFAULT_ROOT = path.join(__dirname, '..');

// Exact 6 optional EU Piper 1.5 packs currently tracked as transitional legacy debt (covered by
// default Pokka Mini in BEL-518; retirement tracked in BEL-525 / docs/status/bel525-espeak-de-gpl-audit.md).
const TRACKED_LEGACY_PIPER_DIRS = new Set([
  'piper-de-thorsten',
  'piper-fr-siwis',
  'piper-es-davefx',
  'piper-it-paola',
  'piper-pt-faber',
  'piper-ru-dmitri',
]);

// ─── Comment stripping & pattern helpers ────────────────────────────────────

function stripJsComments(src) {
  // Remove /* ... */ block comments and // line comments while preserving line count.
  let out = '';
  let i = 0;
  let quote = null;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < src.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function stripSwiftComments(src) {
  // Same line-preserving stripper for Swift // and /* ... */ comments.
  return stripJsComments(src);
}

// Accurate espeak symbol matcher: catches all real espeak / espeak_ng / piper-phonemize symbols
// while explicitly excluding SherpaOnnx `OfflineSpeaker*` / `SpeakerEmbedding*` (which contain
// the substring `eSpeak` from `Offline` + `Speak`).
function isEspeakSymbol(sym) {
  if (!sym) return false;
  if (/(?:Offline|Online)?Speaker(?:Embedding|Diarization|Segmentation|Id|Manager)/i.test(sym)) return false;
  if (/makeSpeak/i.test(sym)) return false;
  return /(?:^|[^a-zA-Z])_?(?:sync_)?espeak(?:_ng)?(?:[A-Za-z0-9_]|$)|(?:Init|CallPhonemize|With)Espeak|eSpeakPhonemeConfig|phonemize_eSpeak|espeak[-_]ng/i.test(sym);
}

function isEspeakNgSymbol(sym) {
  if (!isEspeakSymbol(sym)) return false;
  return /espeak[-_]ng/i.test(sym);
}

function isEspeakString(line) {
  if (!line) return false;
  if (/(?:Offline|Online)?Speaker(?:Embedding|Diarization|Segmentation|Id|Manager)/i.test(line)) return false;
  return /espeak[-_]ng(?:-data)?|Wrong version of espeak|libespeak|espeak_Initialize|espeak_ng_Initialize/i.test(line);
}

// ─── (a) Source & config audit ──────────────────────────────────────────────

function evalDeviceModelsConfig(filePath) {
  const src = fs.readFileSync(filePath, 'utf8');
  const mod = { exports: {} };
  const ctx = vm.createContext({ module: mod, exports: mod.exports });
  vm.runInContext(src, ctx, { filename: filePath });
  return mod.exports;
}

function inspectModelEntry(entry, listName, fileRel, findings, strictSource) {
  if (!entry || typeof entry !== 'object') return;
  const fields = [
    ['dataDir', entry.dataDir],
    ['dir', entry.dir],
    ['model', entry.model],
    ['tokens', entry.tokens],
    ['lexicon', entry.lexicon],
    ['dictDir', entry.dictDir],
  ];
  if (Array.isArray(entry.files)) {
    for (const f of entry.files) {
      if (!f) continue;
      fields.push(['files.path', f.path]);
      if (typeof f.url === 'string') fields.push(['files.url', f.url]);
      else if (f.url && typeof f.url === 'object') {
        for (const [fl, u] of Object.entries(f.url)) fields.push([`files.url.${fl}`, u]);
      }
    }
  }
  const isTrackedLegacy = listName === 'MT_DEVICE_TTS_EU_MODELS'
    && entry.optional === true
    && TRACKED_LEGACY_PIPER_DIRS.has(entry.dir);

  for (const [field, val] of fields) {
    if (typeof val !== 'string' || !val) continue;
    if (/espeak[-_]?ng|espeak-ng-data|libespeak/i.test(val)) {
      findings.push({
        severity: isTrackedLegacy && !strictSource ? 'legacy' : 'error',
        file: fileRel,
        rule: 'device-models-espeak',
        match: `${listName}[${entry.dir || entry.lang || '?'}].${field}=${val}`,
        detail: isTrackedLegacy
          ? 'Tracked optional legacy EU Piper pack (superseded by BEL-518 Pokka Mini; fails under --strict-source)'
          : 'Forbidden espeak/GPL data reference in model manifest',
      });
    }
  }
}

function scanSourceTree(rootDir, opts = {}) {
  const strictSource = Boolean(opts.strictSource);
  const findings = [];
  const scannedFiles = [];

  // 1. app/device-models.config.js
  const cfgRel = 'app/device-models.config.js';
  const cfgAbs = path.join(rootDir, cfgRel);
  if (fs.existsSync(cfgAbs)) {
    scannedFiles.push(cfgRel);
    let evaluated = false;
    try {
      const exported = evalDeviceModelsConfig(cfgAbs);
      if (exported && Object.keys(exported).length > 0) {
        evaluated = true;
        const checkedObjs = new Set();
        for (const [key, val] of Object.entries(exported)) {
          if (typeof val === 'function') continue;
          if (Array.isArray(val)) {
            for (const item of val) {
              if (item && typeof item === 'object' && !checkedObjs.has(item)) {
                checkedObjs.add(item);
                inspectModelEntry(item, key, cfgRel, findings, strictSource);
              }
            }
          } else if (val && typeof val === 'object' && !checkedObjs.has(val)) {
            checkedObjs.add(val);
            inspectModelEntry(val, key, cfgRel, findings, strictSource);
          }
        }
      }
    } catch (_) {
      evaluated = false;
    }
    if (!evaluated) {
      // Fallback text scan for minimal synthetic fixtures that do not export module.exports.
      const stripped = stripJsComments(fs.readFileSync(cfgAbs, 'utf8'));
      const lines = stripped.split('\n');
      lines.forEach((line, idx) => {
        if (/espeak[-_]?ng(?:-data)?|libespeak|GPL-?3|AGPL/i.test(line)) {
          findings.push({
            severity: 'error',
            file: cfgRel,
            line: idx + 1,
            rule: 'device-models-espeak-text',
            match: line.trim().slice(0, 120),
            detail: 'Forbidden espeak/GPL reference in app/device-models.config.js',
          });
        }
      });
    }
  }

  // 2. scripts/pack-device-models.js
  const packRel = 'scripts/pack-device-models.js';
  const packAbs = path.join(rootDir, packRel);
  if (fs.existsSync(packAbs)) {
    scannedFiles.push(packRel);
    const stripped = stripJsComments(fs.readFileSync(packAbs, 'utf8'));
    const lines = stripped.split('\n');
    lines.forEach((line, idx) => {
      // Allow explicit blocklist regex guards (e.g., FORBIDDEN_GPL_ENTRY_RE = /^espeak[-_]ng/i)
      if (/FORBIDDEN_GPL_ENTRY_RE/.test(line)) return;
      if (/espeak-ng-data|libespeak|espeak_Initialize|espeak_ng_/i.test(line)) {
        findings.push({
          severity: 'error',
          file: packRel,
          line: idx + 1,
          rule: 'pack-script-espeak',
          match: line.trim().slice(0, 120),
          detail: 'Packaging script must not bundle espeak-ng-data or GPL assets',
        });
      }
    });
  }

  // 3. app/native/**/*.swift
  const nativeDir = path.join(rootDir, 'app', 'native');
  if (fs.existsSync(nativeDir)) {
    const swiftFiles = [];
    const walkSwift = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'vendor' || e.name.startsWith('.')) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walkSwift(p);
        else if (e.isFile() && e.name.endsWith('.swift')) swiftFiles.push(p);
      }
    };
    walkSwift(nativeDir);
    swiftFiles.sort();

    for (const abs of swiftFiles) {
      const rel = path.relative(rootDir, abs).split(path.sep).join('/');
      scannedFiles.push(rel);
      const stripped = stripSwiftComments(fs.readFileSync(abs, 'utf8'));
      const lines = stripped.split('\n');
      lines.forEach((line, idx) => {
        // Direct espeak / espeak-ng / libespeak code usage is unconditionally forbidden.
        if (/(?:espeak-ng-data|espeak_Initialize|espeak_ng_|libespeak|import\s+espeak)/i.test(line)) {
          findings.push({
            severity: 'error',
            file: rel,
            line: idx + 1,
            rule: 'swift-espeak-ref',
            match: line.trim().slice(0, 120),
            detail: 'Forbidden direct espeak/espeak-ng reference in Swift code',
          });
        }
        // SherpaOnnxOfflineTts usage: tracked legacy fallback in speech-bridge.swift only; forbidden elsewhere.
        if (/\bSherpaOnnxOfflineTts|\bsherpaOnnxOfflineTts/i.test(line)) {
          const isLegacyBridge = rel === 'app/native/speech-bridge.swift';
          findings.push({
            severity: isLegacyBridge && !strictSource ? 'legacy' : 'error',
            file: rel,
            line: idx + 1,
            rule: 'swift-sherpa-offline-tts',
            match: line.trim().slice(0, 120),
            detail: isLegacyBridge
              ? 'Tracked legacy SherpaOnnxOfflineTts fallback (retire after optional EU Piper removal & custom -DSHERPA_ONNX_ENABLE_TTS=OFF xcframework)'
              : 'New SherpaOnnxOfflineTts callsite forbidden outside tracked legacy fallback',
          });
        }
      });
    }
  }

  return {
    scannedFiles,
    findings,
    errorCount: findings.filter((f) => f.severity === 'error').length,
    legacyCount: findings.filter((f) => f.severity === 'legacy').length,
  };
}

// ─── (b) License disclosure audit (THIRD-PARTY.md & NOTICE) ─────────────────

// Lines explicitly describing the repository's own root LICENSE or stating absence of third-party GPL.
const ALLOWED_SELF_LICENSE_PATTERNS = [
  /产品本体的许可见根.*GPL-3\.0-or-later/,
  /The project license at this branch is[\s\S]*GPL-3\.0-or-later/i,
  /No third-party GPL-only source/i,
  /A scan for GNU GPL license text outside the project's own `LICENSE` found no third-party/i,
  /outside the project's own `LICENSE` found no third-party\s+GPL-only source/i,
  /本分支为\s*GPL-3\.0-or-later/,
];

const UNAPPROVED_LICENSE_RE = /\b(A?GPL(?:v?[23](?:\.\d)?)?(?:-or-later|-only)?|LGPL(?:v?[23](?:\.\d)?)?|SSPL|CC-BY-NC(?:-[0-9.]+)?|espeak-ng|ucd-tools)\b/i;

function scanLicenseDocs(rootDir) {
  const findings = [];
  const scannedFiles = [];
  const targets = ['THIRD-PARTY.md', 'NOTICE'];

  for (const rel of targets) {
    const abs = path.join(rootDir, rel);
    if (!fs.existsSync(abs)) continue;
    scannedFiles.push(rel);
    const text = fs.readFileSync(abs, 'utf8');
    const lines = text.split('\n');
    lines.forEach((rawLine, idx) => {
      const line = rawLine.trim();
      const prevLine = idx > 0 ? lines[idx - 1].trim() : '';
      const nextLine = idx + 1 < lines.length ? lines[idx + 1].trim() : '';
      const windowText = `${prevLine} ${line} ${nextLine}`;
      if (!line) return;
      // Ignore struck-through withdrawn rows (e.g. `| ~~**VITS MMS-tha**~~ | ... | ~~**CC-BY-NC-4.0**~~ |`).
      if (/^\|?\s*~~/.test(line) && /~~/.test(line.slice(3))) return;
      if (ALLOWED_SELF_LICENSE_PATTERNS.some((re) => re.test(line) || re.test(windowText))) return;
      // Ignore prose explicitly documenting a withdrawn component ("已于 2026-10-04 撤下").
      if (/已于.*撤下|已撤下|withdrawn|removed/i.test(line) && !line.startsWith('|')) return;

      const m = line.match(UNAPPROVED_LICENSE_RE);
      if (m) {
        findings.push({
          severity: 'error',
          file: rel,
          line: idx + 1,
          rule: 'unapproved-third-party-license',
          match: m[0],
          detail: `Unapproved third-party GPL/AGPL/non-commercial entry in ${rel}: ${line.slice(0, 120)}`,
        });
      }
    });
  }

  return {
    scannedFiles,
    findings,
    errorCount: findings.length,
  };
}

// ─── (c) Binary symbol & string audit (nm -gU + strings) ────────────────────

function isBinaryArtifactFile(filePath) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size < 8) return false;
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(8);
    fs.readSync(fd, buf, 0, 8, 0);
    fs.closeSync(fd);
    // Static archive: "!<arch>\n"
    if (buf.subarray(0, 8).toString('ascii') === '!<arch>\n') return true;
    // Mach-O 32/64 & Fat Universal magic numbers (LE and BE)
    const u32 = buf.readUInt32BE(0);
    if (
      u32 === 0xfeedface || u32 === 0xfeedfacf ||
      u32 === 0xcefaedfe || u32 === 0xcffaedfe ||
      u32 === 0xcafebabe || u32 === 0xbebafeca
    ) {
      return true;
    }
    return false;
  } catch (_) {
    return false;
  }
}

function collectBinaryFiles(targetPath) {
  if (!fs.existsSync(targetPath)) return [];
  const st = fs.statSync(targetPath);
  if (st.isFile()) return [targetPath];
  const results = [];
  const seenReal = new Set();
  const walk = (dir) => {
    let realDir;
    try { realDir = fs.realpathSync(dir); } catch (_) { return; }
    if (seenReal.has(realDir)) return;
    seenReal.add(realDir);
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue; // avoid symlink loops & double-counting Versions/Current
      if (e.isDirectory()) {
        if (e.name === 'Headers' || e.name === 'Modules' || e.name === 'Resources' || e.name === '_CodeSignature' || e.name === '.swiftpm') continue;
        walk(p);
      } else if (e.isFile() && isBinaryArtifactFile(p)) {
        try {
          const rf = fs.realpathSync(p);
          if (!seenReal.has(rf)) {
            seenReal.add(rf);
            results.push(p);
          }
        } catch (_) {
          // ignore unreadable entry
        }
      }
    }
  };
  walk(targetPath);
  return results.sort();
}

function runCommandSafe(cmd, args) {
  try {
    const out = execFileSync(cmd, args, {
      encoding: 'utf8',
      maxBuffer: 128 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, stdout: out };
  } catch (err) {
    return { ok: false, stdout: (err && err.stdout ? String(err.stdout) : ''), error: err && err.message };
  }
}

function parseNmOutput(stdout) {
  const syms = [];
  for (const raw of stdout.split('\n')) {
    const line = raw.trim();
    if (!line || line.endsWith(':')) continue;
    const parts = line.split(/\s+/);
    const sym = parts[parts.length - 1];
    if (isEspeakSymbol(sym)) syms.push(sym);
  }
  const unique = Array.from(new Set(syms)).sort();
  const uniqueNg = unique.filter(isEspeakNgSymbol);
  return {
    total: syms.length,
    uniqueCount: unique.length,
    espeakNgUniqueCount: uniqueNg.length,
    uniqueSymbols: unique,
    espeakNgSymbols: uniqueNg,
  };
}

function scanSingleBinary(binPath) {
  const archRes = runCommandSafe('lipo', ['-archs', binPath]);
  const archs = archRes.ok && archRes.stdout.trim()
    ? archRes.stdout.trim().split(/\s+/).filter(Boolean)
    : [];

  let nmAvailable = false;
  const perArch = {};
  const allUniqueSyms = new Set();
  const allUniqueNgSyms = new Set();

  if (archs.length > 0) {
    for (const arch of archs) {
      const r = runCommandSafe('nm', ['-arch', arch, '-gU', binPath]);
      if (r.ok) {
        nmAvailable = true;
        const parsed = parseNmOutput(r.stdout);
        perArch[arch] = {
          total: parsed.total,
          unique: parsed.uniqueCount,
          espeakNgUnique: parsed.espeakNgUniqueCount,
          samples: parsed.uniqueSymbols.slice(0, 15),
        };
        for (const s of parsed.uniqueSymbols) allUniqueSyms.add(s);
        for (const s of parsed.espeakNgSymbols) allUniqueNgSyms.add(s);
      }
    }
  } else {
    const r = runCommandSafe('nm', ['-gU', binPath]);
    if (r.ok) {
      nmAvailable = true;
      const parsed = parseNmOutput(r.stdout);
      perArch.default = {
        total: parsed.total,
        unique: parsed.uniqueCount,
        espeakNgUnique: parsed.espeakNgUniqueCount,
        samples: parsed.uniqueSymbols.slice(0, 15),
      };
      for (const s of parsed.uniqueSymbols) allUniqueSyms.add(s);
      for (const s of parsed.espeakNgSymbols) allUniqueNgSyms.add(s);
    }
  }

  // Always run `strings` as belt-and-suspenders (also catches synthetic/raw binary fixtures
  // and embedded `espeak-ng-data` path literals even if symbols were stripped).
  const strRes = runCommandSafe('strings', [binPath]);
  let rawStrings = strRes.ok ? strRes.stdout : '';
  if (!strRes.ok) {
    try { rawStrings = fs.readFileSync(binPath).toString('latin1'); } catch (_) { rawStrings = ''; }
  }
  const matchedStrings = [];
  for (const line of rawStrings.split(/\r?\n/)) {
    if (isEspeakString(line)) matchedStrings.push(line.trim());
  }
  const uniqueStrings = Array.from(new Set(matchedStrings)).sort();

  const espeakSymbolCount = allUniqueSyms.size;
  const espeakNgSymbolCount = allUniqueNgSyms.size;
  const espeakStringCount = uniqueStrings.length;
  const clean = espeakSymbolCount === 0 && espeakStringCount === 0;

  return {
    path: binPath,
    archs: archs.length ? archs : ['single'],
    nmAvailable,
    espeakSymbolCount,
    espeakNgSymbolCount,
    espeakSymbolSamples: Array.from(allUniqueSyms).sort().slice(0, 20),
    perArch,
    espeakStringCount,
    espeakStringSamples: uniqueStrings.slice(0, 15),
    status: clean ? 'CLEAN' : 'DIRTY',
  };
}

function scanBinaryTargets(pathsToScan) {
  const binaries = [];
  const missingTargets = [];
  for (const target of pathsToScan) {
    if (!fs.existsSync(target)) {
      missingTargets.push(target);
      continue;
    }
    const files = collectBinaryFiles(target);
    for (const f of files) binaries.push(scanSingleBinary(f));
  }
  const dirtyCount = binaries.filter((b) => b.status !== 'CLEAN').length;
  const totalEspeakSymbols = binaries.reduce((acc, b) => acc + b.espeakSymbolCount, 0);
  const totalEspeakStrings = binaries.reduce((acc, b) => acc + b.espeakStringCount, 0);
  return {
    binaries,
    missingTargets,
    dirtyCount,
    totalEspeakSymbols,
    totalEspeakStrings,
  };
}

function discoverDefaultVendorBinaries(rootDir) {
  const vendorDir = path.join(rootDir, 'app', 'native', 'vendor');
  const candidates = [
    path.join(vendorDir, 'sherpa-onnx'),
    path.join(vendorDir, 'onnxruntime-libs'),
    path.join(vendorDir, 'pokka-core'),
  ];
  return candidates.filter((p) => fs.existsSync(p));
}

// ─── Full gate runner ───────────────────────────────────────────────────────

function runAudit(options = {}) {
  const rootDir = path.resolve(options.root || DEFAULT_ROOT);
  const strictBinary = Boolean(options.strictBinary || options.strict);
  const strictSource = Boolean(options.strictSource || options.strict);
  const binaryOnly = Boolean(options.binaryOnly);
  const explicitBinaries = Array.isArray(options.binaries) ? options.binaries : [];

  const source = binaryOnly ? { scannedFiles: [], findings: [], errorCount: 0, legacyCount: 0 }
    : scanSourceTree(rootDir, { strictSource });
  const license = binaryOnly ? { scannedFiles: [], findings: [], errorCount: 0 }
    : scanLicenseDocs(rootDir);

  const binaryTargets = explicitBinaries.length > 0
    ? explicitBinaries.map((p) => path.resolve(p))
    : discoverDefaultVendorBinaries(rootDir);

  const binary = scanBinaryTargets(binaryTargets);

  let binaryFailed = false;
  let binaryFailureReason = null;
  if (strictBinary) {
    if (binary.missingTargets.length > 0) {
      binaryFailed = true;
      binaryFailureReason = `Missing --binary target(s): ${binary.missingTargets.join(', ')}`;
    } else if (binary.binaries.length === 0) {
      binaryFailed = true;
      binaryFailureReason = 'No Mach-O / archive binaries found to verify under --strict-binary';
    } else if (binary.dirtyCount > 0) {
      binaryFailed = true;
      binaryFailureReason = `${binary.dirtyCount} binary slice(s) still contain espeak symbols/strings`;
    }
  } else if (explicitBinaries.length > 0 && binary.missingTargets.length > 0) {
    binaryFailed = true;
    binaryFailureReason = `Missing --binary target(s): ${binary.missingTargets.join(', ')}`;
  }

  const ok = source.errorCount === 0 && license.errorCount === 0 && !binaryFailed;

  return {
    ok,
    mode: { strictBinary, strictSource, binaryOnly },
    source,
    license,
    binary: { ...binary, failed: binaryFailed, failureReason: binaryFailureReason },
  };
}

// ─── CLI ────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const opts = { binaries: [], strictBinary: false, strictSource: false, strict: false, binaryOnly: false, json: false, root: DEFAULT_ROOT };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--binary' && argv[i + 1]) { opts.binaries.push(argv[++i]); }
    else if (a === '--strict-binary') { opts.strictBinary = true; }
    else if (a === '--strict-source') { opts.strictSource = true; }
    else if (a === '--strict') { opts.strict = true; }
    else if (a === '--binary-only') { opts.binaryOnly = true; }
    else if (a === '--json') { opts.json = true; }
    else if (a === '--root' && argv[i + 1]) { opts.root = argv[++i]; }
    else if (a === '--help' || a === '-h') {
      console.log('Usage: node scripts/verify-no-gpl-deps.js [--binary <path>] [--strict-binary] [--strict-source] [--strict] [--binary-only] [--root <dir>] [--json]');
      process.exit(0);
    }
  }
  return opts;
}

function printHumanReport(report) {
  const { source, license, binary, mode } = report;
  if (!mode.binaryOnly) {
    console.log(`[source] scanned ${source.scannedFiles.length} file(s): ${source.errorCount} error(s), ${source.legacyCount} tracked legacy debt item(s)`);
    for (const f of source.findings) {
      const tag = f.severity === 'error' ? '✗' : '⚠';
      const loc = f.line ? `${f.file}:${f.line}` : f.file;
      console.log(`  ${tag} [${f.severity}:${f.rule}] ${loc} — ${f.match} (${f.detail})`);
    }
    console.log(`[license] scanned ${license.scannedFiles.length} file(s): ${license.errorCount} error(s)`);
    for (const f of license.findings) {
      console.log(`  ✗ [${f.rule}] ${f.file}:${f.line} — ${f.detail}`);
    }
  }
  if (binary.binaries.length > 0 || binary.missingTargets.length > 0) {
    console.log(`[binary] scanned ${binary.binaries.length} slice(s): ${binary.dirtyCount} dirty, ${binary.totalEspeakSymbols} unique espeak symbol(s), ${binary.totalEspeakStrings} unique espeak string(s)`);
    for (const b of binary.binaries) {
      const tag = b.status === 'CLEAN' ? '✓' : (mode.strictBinary ? '✗' : '⚠');
      console.log(`  ${tag} [${b.status}] ${b.path} (archs=${b.archs.join(',')}, espeak_syms=${b.espeakSymbolCount}, espeak_ng_syms=${b.espeakNgSymbolCount}, strings=${b.espeakStringCount})`);
    }
    if (binary.failureReason) console.error(`  ✗ ${binary.failureReason}`);
  } else {
    console.log('[binary] no vendored or --binary artifacts found (pass --binary <path> --strict-binary to gate a binary)');
    if (binary.failureReason) console.error(`  ✗ ${binary.failureReason}`);
  }
  if (report.ok) {
    console.log('✓ verify-no-gpl-deps: PASS');
  } else {
    console.error('✗ verify-no-gpl-deps: FAIL');
  }
}

if (require.main === module) {
  const opts = parseArgs(process.argv.slice(2));
  const report = runAudit(opts);
  if (opts.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    printHumanReport(report);
  }
  process.exit(report.ok ? 0 : 1);
}

module.exports = {
  runAudit,
  scanSourceTree,
  scanLicenseDocs,
  scanSingleBinary,
  scanBinaryTargets,
  parseNmOutput,
  isEspeakSymbol,
  isEspeakNgSymbol,
  isEspeakString,
  stripJsComments,
  stripSwiftComments,
  TRACKED_LEGACY_PIPER_DIRS,
};
