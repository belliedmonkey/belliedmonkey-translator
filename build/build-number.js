'use strict';
// t1284 — the only readers of a package build number.
//
// `CFBundleVersion` / `CURRENT_PROJECT_VERSION` is a build number. Marketing
// versions (1.23.4) are not acceptable substitutes: several archives share the
// same marketing version, so a field that repeats it answers the wrong question.
//
// The Safari wrapper passes MT_BUILD_NUMBER from its Xcode project. Other hosts
// leave it unset and continue to omit the optional `build` key.

function parsePositiveBuild(v) {
  const raw = String(v == null ? '' : v).trim();
  if (!/^[1-9]\d{0,9}$/.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n < 1e10 ? n : undefined;
}

function buildNumberFromEnv(env) {
  return parsePositiveBuild(env && env.MT_BUILD_NUMBER);
}

function buildNumberFromPbx(text) {
  const found = new Set();
  for (const m of String(text || '').matchAll(/CURRENT_PROJECT_VERSION\s*=\s*([^;]+);/g)) {
    const n = parsePositiveBuild(m[1]);
    if (n !== undefined) found.add(n);
  }
  // Multiple targets normally share one answer. Differing values are ambiguous:
  // omit the key rather than pick one target's number as the whole package's.
  return found.size === 1 ? [...found][0] : undefined;
}

module.exports = { buildNumberFromEnv, buildNumberFromPbx };
