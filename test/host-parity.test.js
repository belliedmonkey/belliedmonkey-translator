// test/host-parity.test.js — 一个仓库，唯一共享指令/技能/MCP 表面。
//
// 为什么需要这道门禁：这个仓库的配置面靠"所有 agent 宿主都读同一份源"来工作，而那条
// 约定坏了的时候，没有别的东西会红。
//
//   · 有人给某个 skill 加了新目录，却建在 `.reasonix/skills/` 或 `.claude/skills/` 下 ——
//     形成第二份漂移副本。
//   · 有人把 `.mcp.json` 里的服务写成绝对路径或补一个 access_token —— 提交进公开仓库会泄密。
//   · 有人删掉某个 SKILL.md 的 `description:` —— 索引条目退化成占位描述，自动路由静默变差。
//
// 这里做静态一致性检查：文件在不在、声明全不全、有没有第二个副本。
const { describe, test, ok, eq } = require('./harness');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const MCP = '.mcp.json';
const SKILL_ROOT = '.agents/skills';
// 其余约定根目录必须留空，禁止第二份 skill 副本。
const OTHER_SKILL_ROOTS = ['.claude/skills', '.reasonix/skills', '.agent/skills'];
const ABS = (rel) => path.join(ROOT, rel);
const exists = (rel) => fs.existsSync(ABS(rel));

function parseFrontmatter(src) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(src);
  if (!m) return null;
  const out = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (kv) out[kv[1]] = kv[2].trim();
  }
  return out;
}

function walkStrings(v, fn, keyPath = '') {
  if (typeof v === 'string') return fn(v, keyPath);
  if (Array.isArray(v)) return v.forEach((x, i) => walkStrings(x, fn, `${keyPath}[${i}]`));
  if (v && typeof v === 'object') {
    return Object.keys(v).forEach((k) => walkStrings(v[k], fn, keyPath ? `${keyPath}.${k}` : k));
  }
}

function projectSkills() {
  if (!exists(SKILL_ROOT)) return [];
  return fs.readdirSync(ABS(SKILL_ROOT), { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(ABS(path.join(SKILL_ROOT, d.name, 'SKILL.md'))))
    .map((d) => d.name)
    .sort();
}

describe('agent host parity, single source', () => {
  test('.mcp.json exists, parses, and every server declares a transport', () => {
    ok(exists(MCP), '.mcp.json is missing — it is the single source for this repo\'s MCP servers. See AGENTS.md.');
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(ABS(MCP), 'utf8'));
    } catch (e) {
      throw new Error(`.mcp.json is not valid JSON: ${e.message}`);
    }
    ok(doc.mcpServers && typeof doc.mcpServers === 'object', '.mcp.json has no `mcpServers` object');
    const names = Object.keys(doc.mcpServers);
    ok(names.length > 0, '.mcp.json declares no servers');
    for (const name of names) {
      const s = doc.mcpServers[name];
      const hasCommand = typeof s.command === 'string' && s.command.length > 0;
      const hasUrl = typeof s.url === 'string' && s.url.length > 0;
      ok(hasCommand || hasUrl, `server "${name}" declares neither \`command\` nor \`url\` — `
        + 'it would register as a server that can never start');
      ok(!(hasCommand && hasUrl), `server "${name}" declares both \`command\` and \`url\``);
      if (s.type !== undefined) {
        ok(['stdio', 'http', 'sse'].includes(s.type), `server "${name}" has unknown transport type ${JSON.stringify(s.type)}`);
        ok(s.type !== 'stdio' || hasCommand, `server "${name}" is stdio but has no \`command\``);
      }
    }
  });

  test('.mcp.json carries no personal absolute path and no inline credential', () => {
    // A public repo: an absolute home path makes the file work on exactly one machine,
    // and an inline token makes it a leak. Both were written for real on 2026-09-26.
    const doc = JSON.parse(fs.readFileSync(ABS(MCP), 'utf8'));
    const offenders = [];
    walkStrings(doc, (v, kp) => {
      if (/(^|[^A-Za-z0-9_])\/(Users|home)\//.test(v)) offenders.push(`${kp} holds an absolute home path: ${v}`);
      if (/(access[_-]?token|api[_-]?key|apikey|secret|password|bearer\s)/i.test(v)) {
        offenders.push(`${kp} looks like it holds a credential: ${v.replace(/=.+$/, '=…')}`);
      }
    });
    eq(offenders.length, 0, offenders.join('; '));
  });

  test('every project skill has name + description frontmatter', () => {
    const skills = projectSkills();
    ok(skills.length > 0, `no skills under ${SKILL_ROOT}/ — project skills must live in the single root`);
    for (const dir of skills) {
      const src = fs.readFileSync(ABS(path.join(SKILL_ROOT, dir, 'SKILL.md')), 'utf8');
      const fm = parseFrontmatter(src);
      ok(fm, `${SKILL_ROOT}/${dir}/SKILL.md has no YAML frontmatter`);
      eq(fm.name, dir, `${SKILL_ROOT}/${dir}/SKILL.md frontmatter name is ${JSON.stringify(fm.name)}, `
        + `but the directory is ${JSON.stringify(dir)}`);
      ok(fm.description && fm.description.length >= 20,
        `${SKILL_ROOT}/${dir}/SKILL.md has no usable \`description:\``);
    }
  });

  test('no skill is defined in a second convention root (shadowing, not extension)', () => {
    const shared = new Set(projectSkills());
    const dupes = [];
    for (const root of OTHER_SKILL_ROOTS) {
      if (!exists(root)) continue;
      for (const d of fs.readdirSync(ABS(root), { withFileTypes: true })) {
        if (d.isDirectory() && shared.has(d.name)) dupes.push(`${root}/${d.name}`);
      }
    }
    eq(dupes.length, 0, `skill defined in two roots: ${dupes.join(', ')} — `
      + `keep one copy under ${SKILL_ROOT}/; a second root shadows, it does not extend`);
  });

  test('instruction surface stays one copy: no REASONIX.md and no CLAUDE.md', () => {
    ok(!exists('REASONIX.md'),
      'REASONIX.md appeared. Add project instructions to AGENTS.md instead.');
    ok(!exists('CLAUDE.md'),
      'CLAUDE.md appeared. Project instructions live solely in AGENTS.md (BEL-467).');
  });

  test('every skill path cited in AGENTS.md exists', () => {
    // The docs route work to skills by path. Renaming a skill directory is the moment
    // that reference rots — silently, because nothing reads the path until an agent does.
    const cited = new Set();
    for (const doc of ['AGENTS.md']) {
      if (!exists(doc)) continue;
      const src = fs.readFileSync(ABS(doc), 'utf8');
      for (const m of src.matchAll(/\.agents\/skills\/([A-Za-z0-9._-]+)\/SKILL\.md/g)) cited.add(m[1]);
    }
    const missing = [...cited].filter((name) => !exists(path.join(SKILL_ROOT, name, 'SKILL.md')));
    eq(missing.length, 0, `doc cites a skill that is not there: ${missing.map((n) => `${SKILL_ROOT}/${n}/SKILL.md`).join(', ')}`);
  });
});
