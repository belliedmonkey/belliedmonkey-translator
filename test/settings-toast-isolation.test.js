// test/settings-toast-isolation.test.js — Class 2 gate (BEL-376 / BEL-371 r10).
//
// Invariant enforced:
// Inside `#app-settings`, field/card/toast actions (`guardManualGrantPaste`,
// `clearAudioCache`, `paintGovernance`, engine-switch handlers, `CorpusDataSection.onNotify`,
// `#delete-account` progress/errors) MUST report via in-page `<SettingsToast>` (`showToast(...)`)
// and MUST NOT call global `#status` (`say`, `h.say`, `hooks.say`), because `#status` sits
// outside `#app-settings` in `app/index.html` and bleeds across sub-screens / back nav.
// Only `grantAction` (`restore`/`claim`) and post-delete sign-out (`app_set_deleted`) may use `hooks.say`.
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');

function sliceBlock(src, anchor) {
  const start = src.indexOf(anchor);
  ok(start >= 0, `Missing expected anchor in settings-view.jsx: ${anchor}`);
  let depth = 0;
  let opened = false;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') { depth++; opened = true; }
    else if (ch === '}') {
      depth--;
      if (opened && depth === 0) return src.slice(start, i + 1);
    }
  }
  return src.slice(start);
}

describe('BEL-376 Class 2 — Settings #status isolation (<SettingsToast> only)', () => {
  const raw = fs.readFileSync(path.join(ROOT, 'src/app/settings-view.jsx'), 'utf8');
  const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

  test('guardManualGrantPaste, clearAudioCache, paintGovernance, and CorpusDataSection.onNotify route only to showToast (never say / h.say)', () => {
    const fnAnchors = [
      ['async function clearAudioCache(', 'clearAudioCache'],
      ['async function paintGovernance(', 'paintGovernance'],
      ['async function guardManualGrantPaste(', 'guardManualGrantPaste'],
    ];
    for (const [anchor, label] of fnAnchors) {
      const body = sliceBlock(code, anchor);
      eq(/\b(?:h\.|hooks\.)?say\s*\(/.test(body), false,
        `${label} must report via showToast(), not global #status say()`);
      ok(/\bshowToast\s*\(/.test(body), `${label} must call showToast(...)`);
    }

    const notifyIdx = code.indexOf('onNotify={');
    ok(notifyIdx >= 0, 'Missing CorpusDataSection onNotify prop');
    const notifySlice = code.slice(notifyIdx, code.indexOf('/>', notifyIdx));
    eq(/\b(?:h\.|hooks\.)?say\s*\(/.test(notifySlice), false,
      'CorpusDataSection.onNotify must NOT leak to h.say / global #status');
    ok(/\bshowToast\s*\(/.test(notifySlice), 'CorpusDataSection.onNotify must call showToast(...)');
  });

  test('engine-switch handlers (tts-engine / notes-provider / explain-provider / stt-engine) never write global #status', () => {
    const ids = ['tts-engine', 'notes-provider', 'explain-provider', 'stt-engine'];
    for (const id of ids) {
      const anchor = `$('${id}').addEventListener('change'`;
      const body = sliceBlock(code, anchor);
      eq(/\b(?:h\.|hooks\.)?say\s*\(/.test(body), false,
        `${id} change handler must use showToast(), not say() / h.say()`);
      ok(/\bshowToast\s*\(/.test(body), `${id} change handler must call showToast(...)`);
    }
  });

  test('shell-level say() hooks inside settings-view.jsx are restricted to grantAction and post-delete signOut', () => {
    const allSayHits = [...code.matchAll(/\b(?:h\.|hooks\.)?say\s*\(/g)].map((m) => {
      const line = code.slice(0, m.index).split('\n').length;
      const snippet = code.slice(Math.max(0, m.index - 24), m.index + 48).replace(/\s+/g, ' ').trim();
      return { line, snippet };
    });
    const allowedRe = /claimAndApply|fail\.copy|app_set_deleted/;
    const disallowed = allSayHits.filter((h) => !allowedRe.test(h.snippet));
    eq(disallowed.map((h) => `line ${h.line}: ${h.snippet}`).join('\n'), '',
      `Unexpected global #status say() call inside settings-view.jsx:\n${disallowed.map((h) => `line ${h.line}: ${h.snippet}`).join('\n')}`);
  });
});
