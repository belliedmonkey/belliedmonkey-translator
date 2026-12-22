// test/appstore-review-gates.test.js — App Store Review Guideline mechanical gates (pstack /correct).
//
// Prevents repeat rejections observed in 1.12.1 (Guideline 4), 1.24.0 iOS (Guideline 2.1(a) camera crash
// and Guideline 3.1.1 external API key purchase steering):
// 1. G1 (2.1(a) + Guideline 4): Any App UI `<input type="file">` accepting image MIME types or extensions
//    exposes iOS WKWebView's native "Take Photo" action, so `scripts/sync-app-assets.js` MUST declare
//    `NSCameraUsageDescription` (English default in `PLIST_KEYS`) AND localize every usage key across all
//    locales in `PLIST_L10N`.
// 2. G2 (3.1.1): App Store host sources (`src/app/`, `app/`) must not introduce external links steering users
//    to third-party commercial API key purchase/billing pages, and English UI copy must not describe external
//    API keys as unlocking paid features. Existing pre-PR-4 debt is ratcheted and expires on PR-4.
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const SYNC = require('../scripts/sync-app-assets.js');

const IMAGE_ACCEPT_RE = /(?:image\/|\.(?:png|jpe?g|webp|heic|heif|gif|bmp)\b)/i;
const FILE_INPUT_RE = /<input\b[^>]*\btype\s*=\s*["']file["'][^>]*>/gi;
const ACCEPT_ATTR_RE = /\baccept\s*=\s*["']([^"']+)["']/i;

const EXTERNAL_KEY_URL_RE = /(?:platform\.openai\.com\/api-keys|openrouter\.ai\/keys|console\.x\.ai|modelstudio\.console\.alibabacloud\.com|bailian\.console\.aliyun\.com|XAI_KEY_URL)/i;
const PAID_UNLOCK_COPY_RE = /\b(?:buy|purchase)\s+(?:an?\s+)?api\s+key\b|\bapi\s+keys?\s+to\s+unlock\s+paid\b|\bunlock\s+paid\s+functionalit/i;

// Ratchet allowlist for pre-PR-4 legacy lines in `src/app/` (expires when PR-4 removes iOS external key links).
const LEGACY_APP_KEY_LINK_ALLOWLIST = new Set([
  'src/app/settings-view.jsx:XAI_KEY_URL',
]);

function walkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(abs));
    else out.push(abs);
  }
  return out;
}

function stripComments(raw) {
  return raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function findImageFileInputs(files) {
  const hits = [];
  for (const { rel, text } of files) {
    const clean = stripComments(text);
    const matches = clean.match(FILE_INPUT_RE) || [];
    for (const tag of matches) {
      const m = tag.match(ACCEPT_ATTR_RE);
      if (m && IMAGE_ACCEPT_RE.test(m[1])) {
        hits.push({ rel, accept: m[1] });
      }
    }
  }
  return hits;
}

function auditCameraAndPermissionParity({ appFiles, plistKeys, plistL10nKeys, plistL10n, localeCount }) {
  const errors = [];
  const imageInputs = findImageFileInputs(appFiles);
  const keyMap = new Map(plistKeys.map((row) => [row.key, row]));

  if (imageInputs.length > 0) {
    const camRow = keyMap.get('NSCameraUsageDescription');
    if (!camRow) {
      errors.push(
        `App UI accepts images (${imageInputs.map((x) => x.rel).join(', ')}) which triggers iOS WKWebView "Take Photo", `
        + 'but NSCameraUsageDescription is missing from PLIST_KEYS in scripts/sync-app-assets.js.'
      );
    } else if (/[一-鿿]/.test(camRow.xml)) {
      errors.push('NSCameraUsageDescription default in scripts/sync-app-assets.js PLIST_KEYS must be English (Guideline 4).');
    }
    if (!plistL10nKeys.includes('NSCameraUsageDescription')) {
      errors.push('NSCameraUsageDescription must be included in PLIST_L10N_KEYS in scripts/sync-app-assets.js (13-locale parity).');
    }
  }

  for (const key of plistL10nKeys) {
    if (!keyMap.has(key)) {
      errors.push(`PLIST_L10N_KEYS declares ${key} but PLIST_KEYS in scripts/sync-app-assets.js does not emit it.`);
    }
  }

  const lprojs = Object.keys(plistL10n);
  if (lprojs.length !== localeCount) {
    errors.push(`PLIST_L10N has ${lprojs.length} locales, expected ${localeCount} to match extension/_locales.`);
  }
  for (const l of lprojs) {
    const rows = plistL10n[l];
    if (!Array.isArray(rows) || rows.length !== plistL10nKeys.length) {
      errors.push(`PLIST_L10N["${l}"] has ${rows ? rows.length : 0} entries, expected ${plistL10nKeys.length}.`);
      continue;
    }
    for (let i = 0; i < plistL10nKeys.length; i++) {
      if (typeof rows[i] !== 'string' || rows[i].trim().length < 10) {
        errors.push(`PLIST_L10N["${l}"][${i}] (${plistL10nKeys[i]}) is empty or too short.`);
      } else if (l !== 'en' && rows[i] === plistL10n.en[i]) {
        errors.push(`PLIST_L10N["${l}"][${i}] (${plistL10nKeys[i]}) is untranslated English (Guideline 4 risk).`);
      }
    }
  }
  return errors;
}

function auditAppExternalKeyLinks(appFiles, allowlist = LEGACY_APP_KEY_LINK_ALLOWLIST) {
  const violations = [];
  for (const { rel, text } of appFiles) {
    const clean = stripComments(text);
    const lines = clean.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(EXTERNAL_KEY_URL_RE);
      if (!m) continue;
      const sig = `${rel}:${m[0]}`;
      if (allowlist.has(sig)) continue;
      violations.push(
        `${rel}:${i + 1}: external API key URL reference (${m[0]}) violates App Store Guideline 3.1.1; `
        + 'remove external API key steering links from App Store host views.'
      );
    }
  }
  return violations;
}

function auditReviewCopy(messagesObj) {
  const violations = [];
  for (const [k, v] of Object.entries(messagesObj || {})) {
    const msg = String((v && v.message) || '');
    if (PAID_UNLOCK_COPY_RE.test(msg)) {
      violations.push(`extension/_locales/en/messages.json:${k}: copy "${msg}" triggers Guideline 3.1.1 paid-unlock framing.`);
    }
  }
  return violations;
}

describe('App Store Review mechanical gates (G1 2.1(a)/4 · G2 3.1.1)', () => {
  const appSourcePaths = [
    ...walkFiles(path.join(ROOT, 'src', 'app')),
    ...walkFiles(path.join(ROOT, 'app')),
  ].filter((p) => /\.(js|jsx|html)$/i.test(p)).sort();

  const appFiles = appSourcePaths.map((abs) => ({
    rel: path.relative(ROOT, abs),
    text: fs.readFileSync(abs, 'utf8'),
  }));
  const localeCount = fs.readdirSync(path.join(ROOT, 'extension', '_locales')).filter((d) => !d.startsWith('.')).length;

  test('G1: image-accepting App file inputs have English Info.plist + 13-locale NSCameraUsageDescription', () => {
    const inputs = findImageFileInputs(appFiles);
    ok(inputs.some((x) => x.rel === 'src/app/docs-view.jsx'), 'sanity: docs-view.jsx image input must be detected');
    const errs = auditCameraAndPermissionParity({
      appFiles,
      plistKeys: SYNC.PLIST_KEYS,
      plistL10nKeys: SYNC.PLIST_L10N_KEYS,
      plistL10n: SYNC.PLIST_L10N,
      localeCount,
    });
    eq(errs.join('\n'), '', errs.join('\n'));
  });

  test('G1 falsification: 1.24.0 real mistake (missing NSCameraUsageDescription) fails loudly', () => {
    const mutatedKeys = SYNC.PLIST_KEYS.filter((r) => r.key !== 'NSCameraUsageDescription');
    const mutatedL10nKeys = SYNC.PLIST_L10N_KEYS.filter((k) => k !== 'NSCameraUsageDescription');
    const mutatedL10n = Object.fromEntries(
      Object.entries(SYNC.PLIST_L10N).map(([l, rows]) => [l, rows.slice(0, mutatedL10nKeys.length)])
    );
    const errs = auditCameraAndPermissionParity({
      appFiles,
      plistKeys: mutatedKeys,
      plistL10nKeys: mutatedL10nKeys,
      plistL10n: mutatedL10n,
      localeCount,
    });
    ok(errs.some((e) => e.includes('NSCameraUsageDescription') && e.includes('scripts/sync-app-assets.js')),
      `expected actionable NSCameraUsageDescription error, got: ${errs.join(' | ')}`);
  });

  test('G2: App host sources introduce zero new third-party API key steering links', () => {
    const violations = auditAppExternalKeyLinks(appFiles);
    eq(violations.join('\n'), '', violations.join('\n'));
  });

  test('G2 falsification: adding a third-party API key link or paid-unlock copy fails loudly', () => {
    const linkErrs = auditAppExternalKeyLinks([
      { rel: 'src/app/new-card.jsx', text: 'const u = "https://platform.openai.com/api-keys"; openExternal(u);' },
    ], new Set());
    ok(linkErrs.length === 1 && linkErrs[0].includes('Guideline 3.1.1'), `expected 3.1.1 link violation, got: ${linkErrs}`);

    const copyErrs = auditReviewCopy({
      bad_key: { message: 'Buy an API key to unlock paid functionality.' },
    });
    ok(copyErrs.length === 1 && copyErrs[0].includes('Guideline 3.1.1'), `expected 3.1.1 copy violation, got: ${copyErrs}`);
  });

  test('G2: English locale carries zero direct 3.1.1 paid-unlock API key phrases', () => {
    const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', '_locales', 'en', 'messages.json'), 'utf8'));
    const violations = auditReviewCopy(en);
    eq(violations.join('\n'), '', violations.join('\n'));
  });
});
