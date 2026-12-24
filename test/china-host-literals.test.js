// test/china-host-literals.test.js — BEL-523 后 agent/credentials.js 本身零第三方品牌词，
// 同时保留 china-host-literals.js 对合成段内改写与段外拦截的防回潮守卫。

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq } = require('./harness');
const G = require('../build/china-gate.js');
const { rewriteCredentialsSource, rewriteBundledCredentials } = require('../build/china-host-literals.js');
const { buildOptions } = require('../build/run-esbuild.js');

const ROOT = path.join(__dirname, '..');
const SRC_PATH = path.join(ROOT, 'agent/credentials.js');

function loadCjs(src) {
  const module = { exports: {} };
  // eslint-disable-next-line no-new-func
  const fn = new Function('module', 'exports', src);
  fn(module, module.exports);
  return module.exports;
}

function bundle() {
  const esbuild = require('esbuild');
  return esbuild.buildSync(buildOptions({
    entryPoints: [SRC_PATH],
    write: false,
    sourcemap: false,
    format: 'cjs',
  })).outputFiles[0].text;
}

function scan(text) {
  return G.scan([{ name: 'Script.js', text }], { grantHost: '' });
}

describe('中国版 App：agent/credentials.js 零第三方字面量与改写器守卫', () => {
  const source = fs.readFileSync(SRC_PATH, 'utf8');
  const original = loadCjs(source);

  test('BEL-523：agent/credentials.js 原生零第三方品牌词，直接通过中国合规门', () => {
    const bare = bundle();
    eq(scan(bare).length, 0, 'agent/credentials.js 仍携带中国合规门禁词:\n' + scan(bare).join('\n'));
    ok(!/OPENAI_API_KEY|DEEPSEEK_API_KEY|OPENAI_ACCESS_TOKEN|CODEX_ACCESS_TOKEN|CODEX_API_KEY|DEEPSEEK_AUTH_TOKEN|\bbyok\b/i.test(source),
      'agent/credentials.js 不得残留第三方密钥环境变量或 byok 分支');
    eq(rewriteBundledCredentials(bare), bare, '本就干净的 credentials 段应原样放行');
  });

  test('改写器仍能改写合成的 credentials 品牌字面量，并保留段外泄漏给合规门', () => {
    const synthetic = '// agent/credentials.js\nvar synthetic = "OPENAI_API_KEY";\n// agent/after.js\nvar leak = "api.openai.com";\n';
    const out = rewriteBundledCredentials(synthetic);
    const hits = scan(out);
    eq(hits.length, 1, '段外泄漏应保留给合规门，段内合成字面量应被改写:\n' + hits.join('\n'));
    ok(hits[0].includes('api.openai.com'), '留下的不是段外那条泄漏');
    const cleanOnly = rewriteCredentialsSource('var a = "OPENAI_API_KEY";');
    eq(scan(cleanOnly).length, 0);
  });

  test('BEL-523：resolveCredential 仅认 readiness.grant === true，忽略一切第三方 env 与 byok', () => {
    const cases = [
      [{ env: { OPENAI_ACCESS_TOKEN: 's', OPENAI_API_KEY: 'k' }, readiness: { byok: true, grant: false } },
        { kind: 'none', via: '', host: '', provider: '' }],
      [{ env: { OPENAI_API_KEY: 'k' }, readiness: { byok: true, grant: true } },
        { kind: 'grant', via: 'grant', host: '', provider: '' }],
      [{ env: { CODEX_ACCESS_TOKEN: 's' }, readiness: {} },
        { kind: 'none', via: '', host: '', provider: '' }],
      [{ env: { DEEPSEEK_API_KEY: 'k' }, readiness: { engine: true, grant: false } },
        { kind: 'none', via: '', host: '', provider: '' }],
      [{ env: {}, readiness: { byok: true } },
        { kind: 'none', via: '', host: '', provider: '' }],
      [{ env: {}, readiness: { grant: true } },
        { kind: 'grant', via: 'grant', host: '', provider: '' }],
      [{ env: {}, readiness: {} },
        { kind: 'none', via: '', host: '', provider: '' }],
    ];
    for (const [input, want] of cases) {
      deepEq(original.resolveCredential(input), want);
      eq(original.runsWithoutAccount(want), false);
    }
  });

  test('开关只挂在中国版 App 的 esbuild 上', () => {
    const buildJs = fs.readFileSync(path.join(ROOT, 'build.js'), 'utf8');
    const bundleJs = fs.readFileSync(path.join(ROOT, 'build/app-bundle.js'), 'utf8');
    const call = buildJs.slice(buildJs.lastIndexOf('buildAppBundle('));
    ok(/rewriteHostLiterals: true/.test(call), 'build.js 的中国版没有打开 rewriteHostLiterals');
    ok(/: \{\}/.test(call), '国际版选项结构异常');
    ok(/if \(opts\.rewriteHostLiterals\) script = rewriteBundledCredentials\(script\)/.test(bundleJs),
      'app-bundle.js 没有把改写限定在 rewriteHostLiterals 上');
  });
});
