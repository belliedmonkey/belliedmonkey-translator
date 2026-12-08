'use strict';

// Locates frozen-set inputs by sha256 under an external directory.
// A filename hint that exists with a different hash fails closed.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_BYTES = 32 * 1024 * 1024;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function walkFiles(dir, out) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === '.' || ent.name === '..') continue;
    const abs = path.join(dir, ent.name);
    let st;
    if (ent.isSymbolicLink()) {
      try { st = fs.statSync(abs); } catch (e) { continue; }
      if (!st.isFile()) continue;
    } else if (ent.isDirectory()) {
      walkFiles(abs, out);
      continue;
    } else if (!ent.isFile()) {
      continue;
    } else {
      st = fs.statSync(abs);
    }
    if (st.size > MAX_BYTES) continue;
    const buf = fs.readFileSync(abs);
    out.push({ path: abs, bytes: buf.length, sha256: sha256(buf), buf });
  }
}

function verifyInputs(inputsDir, entries) {
  if (!inputsDir || !fs.existsSync(inputsDir)) return { ok: false, status: 'inputs-missing' };
  const dirStat = fs.statSync(inputsDir);
  if (!dirStat.isDirectory()) return { ok: false, status: 'inputs-not-dir' };
  const files = [];
  walkFiles(inputsDir, files);
  const errors = [];
  const byId = {};
  const verifiedEntries = [];
  for (const entry of entries || []) {
    if (entry.filenameHint) {
      const named = files.filter((file) => path.basename(file.path) === entry.filenameHint);
      for (const file of named) {
        if (file.sha256 !== entry.sha256) {
          errors.push('input-hash-mismatch ' + entry.filenameHint + ' ' + file.sha256);
        }
      }
    }
    const matches = files.filter((file) => file.sha256 === entry.sha256).sort((a, b) => a.path.localeCompare(b.path));
    if (!matches.length) {
      errors.push('input-missing ' + entry.sha256);
      continue;
    }
    let pick = matches[0];
    if (entry.filenameHint) {
      const named = matches.find((file) => path.basename(file.path) === entry.filenameHint);
      if (named) pick = named;
    }
    if (Number.isInteger(entry.bytes) && pick.bytes !== entry.bytes) {
      errors.push('input-bytes ' + entry.sha256 + ' ' + pick.bytes);
    }
    byId[entry.id] = pick;
    verifiedEntries.push({
      id: entry.id,
      format: entry.format,
      path: pick.path,
      bytes: pick.bytes,
      expectedSha256: entry.sha256,
      actualSha256: pick.sha256,
      match: pick.sha256 === entry.sha256,
    });
  }
  if (errors.length || verifiedEntries.some((item) => item.match !== true)) {
    return { ok: false, status: errors.join('\n') || 'input-missing' };
  }
  return {
    ok: true,
    status: 'ok',
    verified: { entries: verifiedEntries },
    byId,
  };
}

module.exports = { verifyInputs, sha256 };
