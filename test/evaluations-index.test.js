// test/evaluations-index.test.js — 守住「公开评测与实验台账由 README 索引」这条项目规范（BEL-351 / SUP-13）。
//
// 为什么需要门禁：评测与实验分布在 models/、docs/qa/experiments/、docs/baselines/、
// docs/model-recommendations.md 与 docs/benchmark-waterlevel.md 多处。如果没有门禁，
// 新增一次实验或拒选一个模型时很容易只写子目录而忘了挂进 docs/evaluations.md 或 README，
// 久而久之对外索引就烂成陈旧页面。
const { describe, test, ok } = require('./harness');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const EVAL_INDEX_PATH = path.join(ROOT, 'docs', 'evaluations.md');
const EVAL_INDEX = fs.readFileSync(EVAL_INDEX_PATH, 'utf8');
const README_EN = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
const README_ZH = fs.readFileSync(path.join(ROOT, 'README.zh-CN.md'), 'utf8');
const EXP_DIR = path.join(ROOT, 'docs', 'qa', 'experiments');
const EXP_README = fs.readFileSync(path.join(EXP_DIR, 'README.md'), 'utf8');
const MODELS_DIR = path.join(ROOT, 'models');

const REQUIRED_README_LINKS = [
  'docs/evaluations.md',
  'models/README.md',
  'docs/qa/experiments/README.md',
  'docs/model-recommendations.md',
  'docs/baselines/README.md',
  'docs/benchmark-waterlevel.md',
];

describe('docs/evaluations.md —— 公开评测与实验总索引（SUP-13）', () => {
  test('中英文 README 均索引了总索引与全部核心评测子入口', () => {
    for (const rel of REQUIRED_README_LINKS) {
      ok(README_EN.includes(rel), `README.md 缺少公开评测入口链接：${rel}`);
      ok(README_ZH.includes(rel), `README.zh-CN.md 缺少公开评测入口链接：${rel}`);
    }
  });

  test('docs/evaluations.md 中所有仓库内相对链接都指向真实存在的文件', () => {
    const links = [...EVAL_INDEX.matchAll(/\]\(([^)#\s]+)\)/g)]
      .map((m) => m[1])
      .filter((href) => !/^https?:\/\//i.test(href) && !/^mailto:/i.test(href));
    ok(links.length > 0, 'docs/evaluations.md 里没有任何仓库内相对链接');
    for (const href of links) {
      const resolved = path.resolve(path.dirname(EVAL_INDEX_PATH), href);
      ok(fs.existsSync(resolved), `docs/evaluations.md 存在死链：${href}（解析为 ${path.relative(ROOT, resolved)}）`);
    }
  });

  test('models/ 下每一条候选/拒选评测都挂进了 docs/evaluations.md', () => {
    const entries = fs.readdirSync(MODELS_DIR).filter((f) => f.endsWith('.md') && f !== 'README.md').sort();
    ok(entries.length > 0, 'models/ 下没有任何候选模型记录');
    for (const f of entries) {
      ok(
        EVAL_INDEX.includes(`models/${f}`),
        `models/${f} 未挂入 docs/evaluations.md —— 新增或修改模型评测必须同步更新总索引（SUP-13）`
      );
    }
  });

  test('docs/qa/experiments/ 下每一个实验目录都在子索引和总索引中登记', () => {
    const dirs = fs.readdirSync(EXP_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    ok(dirs.length > 0, 'docs/qa/experiments/ 下没有任何实验目录');
    for (const d of dirs) {
      ok(EXP_README.includes(d), `docs/qa/experiments/README.md 未登记实验目录：${d}`);
      ok(EVAL_INDEX.includes(d), `docs/evaluations.md 未登记实验目录：${d}（SUP-13）`);
    }
  });

  test('公开评测文档不含私域工作区路径或疑似密钥串', () => {
    const files = [
      EVAL_INDEX_PATH,
      ...fs.readdirSync(MODELS_DIR).filter((f) => f.endsWith('.md')).map((f) => path.join(MODELS_DIR, f)),
    ];
    for (const p of files) {
      const text = fs.readFileSync(p, 'utf8');
      const rel = path.relative(ROOT, p);
      ok(!/\/workspace\//.test(text), `${rel} 包含仅供私域箱子访问的 /workspace/ 路径`);
      ok(!/\bAIza[0-9A-Za-z_-]{20,}\b/.test(text), `${rel} 疑似包含 Google API Key`);
      ok(!/\bsk-[A-Za-z0-9]{20,}\b/.test(text), `${rel} 疑似包含 API Key`);
    }
  });
});
