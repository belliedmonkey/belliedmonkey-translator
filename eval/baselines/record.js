'use strict';

// Validates a future run record. It does not score, and it does not call a model.
// Quality, latency, and cost stay separate objects. A blended score is rejected.

const ROUTES = new Set([
  'conv-model-seg',
  'conv-legacy-pass',
  'subtitle-pass',
  'page-translate',
  'caption-translate',
  'doc-text',
  'doc-ocr',
]);

const PIN_KEYS = [
  'gitRevision',
  'packageVersion',
  'flavor',
  'platform',
  'providerId',
  'model',
  'promptPin',
  'route',
  'setVersion',
];

function validateRunRecord(rec) {
  const errors = [];
  const fail = (m) => errors.push(m);
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return { ok: false, errors: ['record'] };
  if (rec.compositeScore != null) fail('compositeScore must stay null');
  if (rec.score != null || rec.blendedScore != null || rec.overall != null) fail('blended score fields are rejected');
  for (const key of ['quality', 'latency', 'cost']) {
    if (!rec[key] || typeof rec[key] !== 'object' || Array.isArray(rec[key])) fail(key + ' must be its own object');
  }
  if (rec.quality && rec.quality.compositeScore != null) fail('quality.compositeScore');
  const pin = rec.pin;
  if (!pin || typeof pin !== 'object') fail('pin');
  else {
    for (const key of PIN_KEYS) {
      if (pin[key] == null || pin[key] === '') fail('pin.' + key);
    }
    if (pin.flavor !== 'global' && pin.flavor !== 'china') fail('pin.flavor');
    if (!ROUTES.has(pin.route)) fail('pin.route');
  }
  if (!Array.isArray(rec.thresholds)) fail('thresholds');
  else {
    for (const t of rec.thresholds) {
      if (!t || t.suggestion !== true || t.gate !== false) fail('threshold must be a suggestion and not a gate');
    }
  }
  if (rec.kind === 'public-comparison' && rec.realUserFailureSet === true) {
    fail('public-comparison is not a real-user failure set');
  }
  return { ok: errors.length === 0, errors };
}

function setVersionMustChange(previousItems, nextItems, previousVersion, nextVersion) {
  const changed = JSON.stringify(previousItems) !== JSON.stringify(nextItems);
  if (!changed) return { ok: true, changed: false };
  if (!nextVersion || nextVersion === previousVersion) return { ok: false, changed: true, reason: 'set-version' };
  return { ok: true, changed: true };
}

function main() {
  const demo = validateRunRecord({
    kind: 'schema-demo',
    pin: {
      gitRevision: '0'.repeat(40),
      packageVersion: '0',
      flavor: 'global',
      platform: 'extension',
      providerId: 'unset',
      model: 'unset',
      promptPin: 'P_PAGE',
      route: 'page-translate',
      setVersion: 'none',
    },
    quality: { status: '待测' },
    latency: { status: '待测' },
    cost: { status: '待测' },
    thresholds: [],
    compositeScore: null,
  });
  console.log(JSON.stringify({ ok: demo.ok, errors: demo.errors, scores: false, measurement: 'none' }));
  process.exit(demo.ok ? 0 : 1);
}

if (require.main === module) main();

module.exports = { ROUTES, validateRunRecord, setVersionMustChange };
