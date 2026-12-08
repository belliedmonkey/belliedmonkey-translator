'use strict';

// Loads one frozen set by setVersion. s0 and any empty catalog are not runnable.
// Unknown versions are a different failure from the empty cut.

const fs = require('fs');
const path = require('path');

const S0 = 'bel251-set-20261201-s0';

function readJson(abs) {
  return JSON.parse(fs.readFileSync(abs, 'utf8'));
}

function classify(set) {
  const entries = set && Array.isArray(set.entries) ? set.entries : [];
  const empty = !set
    || set.id === S0
    || set.setVersion === S0
    || set.kind === 'authorized-empty-catalog'
    || entries.length === 0;
  if (empty) return { ok: false, code: 2, status: 'blocked: empty-set' };
  if (set.kind !== 'licensed-public-input' || set.realUserFailureSet !== false || set.qualityPass !== false || set.officialRun !== false) {
    return { ok: false, code: 1, status: 'set-markers' };
  }
  return { ok: true, code: 0, status: 'ok', set };
}

function findSet(productRoot, setVersion) {
  if (!setVersion || typeof setVersion !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(setVersion)) {
    return { ok: false, code: 3, status: 'unknown-set' };
  }
  const root = path.resolve(productRoot);
  const fileAbs = path.join(root, 'eval/baselines/frozen-sets', setVersion + '.json');
  try {
    if (fs.existsSync(fileAbs)) {
      const fromFile = readJson(fileAbs);
      if (!fromFile || (fromFile.setVersion !== setVersion && fromFile.id !== setVersion)) {
        return { ok: false, code: 3, status: 'unknown-set' };
      }
      return classify(fromFile);
    }
    const catalogAbs = path.join(root, 'eval/baselines/frozen-sets.json');
    const frozen = readJson(catalogAbs);
    const fromCatalog = (frozen.sets || []).find((item) => item && (item.setVersion === setVersion || item.id === setVersion));
    if (!fromCatalog) return { ok: false, code: 3, status: 'unknown-set' };
    return classify(fromCatalog);
  } catch (e) {
    return { ok: false, code: 1, status: 'set-json' };
  }
}

module.exports = { S0, findSet, classify };
