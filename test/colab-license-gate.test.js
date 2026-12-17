'use strict';
const { describe, test, ok } = require('./harness');
const { execFileSync, spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.resolve(__dirname, '..');
const GATE = path.join(ROOT, 'eval', 'colab', 'check_license.py');
const MANIFEST_DIR = path.join(ROOT, 'eval', 'colab', 'manifests');

describe('BEL-411 — Colab training/eval license & ToS pre-flight gate', () => {
  test('all shipped Colab run manifests pass license & ToS pre-flight gate', () => {
    const files = fs.readdirSync(MANIFEST_DIR).filter((f) => f.endsWith('.json')).sort();
    ok(files.length >= 2, 'expected at least bel411 and bel412 manifests');
    for (const f of files) {
      const out = execFileSync('python3', [GATE, path.join(MANIFEST_DIR, f)], { encoding: 'utf8' });
      ok(/^PASS:/.test(out), `manifest ${f} should pass, got: ${out}`);
    }
  });

  test('rejects Gemini distillation, CC-BY-NC commercial, user data, and China brand leaks', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-colab-gate-'));
    const badCases = [
      {
        name: 'gemini-distill.json',
        data: {
          target: 'commercial_shippable',
          mode: 'train',
          contains_user_data: false,
          teachers: [{ name: 'g', license: 'Apache-2.0', source_type: 'gemini_api_output' }],
        },
        expect: /gemini_api_output/,
      },
      {
        name: 'cc-by-nc.json',
        data: {
          target: 'commercial_shippable',
          mode: 'train',
          contains_user_data: false,
          datasets: [{ name: 'mms-tha', license: 'CC-BY-NC-4.0', source_type: 'open_public' }],
        },
        expect: /CC-BY-NC-4\.0/,
      },
      {
        name: 'user-data.json',
        data: {
          target: 'research_eval_only',
          mode: 'eval',
          contains_user_data: true,
          datasets: [],
        },
        expect: /contains_user_data/,
      },
      {
        name: 'china-brand.json',
        data: {
          target: 'commercial_shippable',
          mode: 'train',
          contains_user_data: false,
          china_compatible: true,
          base_models: [{ name: 'ChatGPT-mock', license: 'MIT', source_type: 'open_public' }],
        },
        expect: /ChatGPT/,
      },
    ];
    try {
      for (const c of badCases) {
        const p = path.join(tmpDir, c.name);
        fs.writeFileSync(p, JSON.stringify(c.data));
        const res = spawnSync('python3', [GATE, p], { encoding: 'utf8' });
        ok(res.status !== 0, `${c.name} must fail gate`);
        ok(c.expect.test(res.stderr), `${c.name} stderr mismatch: ${res.stderr}`);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
