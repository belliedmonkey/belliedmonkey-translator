#!/usr/bin/env node
// scripts/release-matrix.js — 发版全矩阵回归跑盘器与机器收据管理（pstack /correct，2026-12-19）。
//
// 单一真源：收据格式与校验逻辑全部在 scripts/lib/release-gate.js，对外入口
// （asc-submit / cws-publish / gh-release；amo-publish 已随 Firefox AMO 2026-12-24 退役留档）都校验同一份 JSON 收据。
//
// 用法：
//   node scripts/release-matrix.js init     --tag v1.24.0 --base v1.23.6 [--worktree <dir>] [--receipt <path>]
//   node scripts/release-matrix.js run-auto --tag v1.24.0 [--worktree <dir>] [--receipt <path>]
//   node scripts/release-matrix.js record   --tag v1.24.0 --row <ROW_ID> --status verified-live|na|waived \
//                                           [--evidence <p1,p2>] [--notes <text>] [--bel374-checked] \
//                                           [--waiver-reason <r> --waiver-expires YYYY-MM-DD --waiver-approved-by <u>]
//   node scripts/release-matrix.js check    --tag v1.24.0 [--worktree <dir>] [--receipt <path>] [--allow-matrix-waiver]
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const {
  RELEASE_MATRIX_SCHEMA,
  RELEASE_MATRIX_ROWS,
  defaultMatrixReceiptPath,
  detectBel374Required,
  checkReleaseMatrixReceipt,
} = require('./lib/release-gate.js');
const { mainLocalDir } = require('./lib/local-dir.js');

const ROOT = path.join(__dirname, '..');

// A0 自动化浏览器与 App 包回归套件（docs/release-checklist.md §0）
const AUTO_BROWSER_COMMANDS = Object.freeze([
  ['test:layout', ['run', 'test:layout']],
  ['test:app', ['run', 'test:app']],
  ['test:app:china', ['run', 'test:app:china']],
  ['test:docs', ['run', 'test:docs']],
  ['test:onboard', ['run', 'test:onboard']],
  ['test:wipe', ['run', 'test:wipe']],
  ['test:smoke', ['run', 'test:smoke']],
]);

function usage() {
  console.log(`用法:
  node scripts/release-matrix.js init     --tag v<ver> --base v<rfs> [--worktree <dir>] [--receipt <path>]
  node scripts/release-matrix.js run-auto --tag v<ver> [--worktree <dir>] [--receipt <path>]
  node scripts/release-matrix.js record   --tag v<ver> --row <ROW_ID> --status verified-live|na|waived [--evidence <p1,p2>] [--notes <txt>] [--bel374-checked] [--waiver-reason <r> --waiver-expires YYYY-MM-DD --waiver-approved-by <u>]
  node scripts/release-matrix.js check    --tag v<ver> [--worktree <dir>] [--receipt <path>] [--allow-matrix-waiver]

矩阵行 ID：
${RELEASE_MATRIX_ROWS.map((r) => `  ${r.id.padEnd(26)} ${r.label}${r.allowNa ? '' : ' [禁止 na]'}`).join('\n')}

已退役行（不纳入全矩阵收据）：
  R5_macos_firefox           5 · macOS Firefox 扩展 / Firefox AMO（2026-12-24 永久退役，BEL-526）
  R8_windows11_browsers      8 · Windows 11 Chrome / Edge / Firefox（2026-12-19 永久退役）`);
}

function parseArgs(argv) {
  const cmd = argv[0];
  const opts = { cmd, tag: null, base: null, worktree: ROOT, receipt: null, row: null, status: null, evidence: [], notes: '', bel374Checked: false, allowWaiver: false, waiverReason: '', waiverExpires: '', waiverApprovedBy: '' };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--tag') opts.tag = argv[++i];
    else if (a === '--base') opts.base = argv[++i];
    else if (a === '--worktree') opts.worktree = path.resolve(argv[++i] || '');
    else if (a === '--receipt') opts.receipt = path.resolve(argv[++i] || '');
    else if (a === '--row') opts.row = argv[++i];
    else if (a === '--status') opts.status = argv[++i];
    else if (a === '--evidence') opts.evidence = String(argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--notes') opts.notes = argv[++i] || '';
    else if (a === '--bel374-checked') opts.bel374Checked = true;
    else if (a === '--allow-matrix-waiver') opts.allowWaiver = true;
    else if (a === '--waiver-reason') opts.waiverReason = argv[++i] || '';
    else if (a === '--waiver-expires') opts.waiverExpires = argv[++i] || '';
    else if (a === '--waiver-approved-by') opts.waiverApprovedBy = argv[++i] || '';
    else throw new Error(`未知参数: ${a}`);
  }
  return opts;
}

function gitOut(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function resolveTagContext(opts) {
  const cwd = opts.worktree || ROOT;
  const pkgVer = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')).version;
  const tag = opts.tag || `v${pkgVer}`;
  const version = tag.replace(/^v/, '');
  const tagSha = gitOut(['rev-list', '-n1', tag], cwd);
  const receiptPath = opts.receipt || defaultMatrixReceiptPath({ version, tagSha, root: cwd });
  return { cwd, version, tag, tagSha, receiptPath };
}

function runBelScans({ cwd, baseSha, tagSha, outDir }) {
  fs.mkdirSync(outDir, { recursive: true });
  const base8 = baseSha.slice(0, 8);
  const head8 = tagSha.slice(0, 8);
  const scan1 = path.join(outDir, `main-first-scan-${base8}-vs-${head8}.md`);
  const scan2 = path.join(outDir, `tip-user-visible-diff-${base8}-vs-${head8}.md`);

  const runCopy = (script, args, target) => {
    const r = spawnSync('bash', [path.join(cwd, 'scripts', script), ...args], { cwd, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`${script} 失败: ${(r.stderr || r.stdout || '').trim()}`);
    const firstLine = (r.stdout || '').trim().split('\n')[0].trim();
    const src = path.resolve(cwd, firstLine);
    if (!fs.existsSync(src)) throw new Error(`${script} 未生成预期文件: ${src}`);
    fs.copyFileSync(src, target);
    // 清理未跟踪的临时副本，防止污染干净的 release tag 工作树
    try {
      const tracked = spawnSync('git', ['ls-files', '--error-unmatch', firstLine], { cwd, stdio: 'ignore' }).status === 0;
      if (!tracked) fs.unlinkSync(src);
    } catch (_) {}
    return target;
  };

  return {
    bel125MainFirst: runCopy('main-first-user-visible-scan.sh', [baseSha, tagSha], scan1),
    bel124TipDiff: runCopy('tip-user-visible-diff.sh', [baseSha, tagSha], scan2),
  };
}

function cmdInit(opts) {
  const ctx = resolveTagContext(opts);
  if (!opts.base) throw new Error('init 需要 --base v<上一正式上架RFS版本>（例如 --base v1.23.6）');
  const baseSha = gitOut(['rev-list', '-n1', opts.base], ctx.cwd);
  const matrixDir = path.dirname(ctx.receiptPath);
  const scansDir = path.join(matrixDir, `v${ctx.version}-${ctx.tagSha.slice(0, 8)}-scans`);
  const gates = runBelScans({ cwd: ctx.cwd, baseSha, tagSha: ctx.tagSha, outDir: scansDir });
  const bel374Required = detectBel374Required({ baseRfsSha: baseSha, tagSha: ctx.tagSha, cwd: ctx.cwd });

  let existing = null;
  if (fs.existsSync(ctx.receiptPath)) {
    try { existing = JSON.parse(fs.readFileSync(ctx.receiptPath, 'utf8')); } catch (_) {}
  }
  const rows = (existing && existing.rows) ? { ...existing.rows } : {};
  for (const r of RELEASE_MATRIX_ROWS) {
    if (!rows[r.id]) {
      rows[r.id] = r.id === 'R11_cli'
        ? { status: 'na', notes: 'CLI 宿主尚未对外出货（verification-spec.md §1）' }
        : { status: 'pending', evidence: [], notes: '' };
    }
  }

  const doc = {
    schema: RELEASE_MATRIX_SCHEMA,
    version: ctx.version,
    tag: ctx.tag,
    tagSha: ctx.tagSha,
    baseRfsTag: opts.base,
    baseRfsSha: baseSha,
    bel374Required,
    createdAt: (existing && existing.createdAt) || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    gates,
    rows,
  };
  fs.mkdirSync(matrixDir, { recursive: true });
  fs.writeFileSync(ctx.receiptPath, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  console.log(`✓ 已初始化全矩阵收据：${ctx.receiptPath}`);
  console.log(`  tag=${ctx.tag} (${ctx.tagSha.slice(0, 8)}) · base=${opts.base} (${baseSha.slice(0, 8)}) · bel374Required=${bel374Required}`);
  console.log(`  BEL-124=${gates.bel124TipDiff}`);
  console.log(`  BEL-125=${gates.bel125MainFirst}`);
}

function cmdRunAuto(opts) {
  const ctx = resolveTagContext(opts);
  if (!fs.existsSync(ctx.receiptPath)) {
    throw new Error(`收据尚未初始化，请先跑：node scripts/release-matrix.js init --tag ${ctx.tag} --base v<上一RFS版本>`);
  }
  const logDir = path.join(path.dirname(ctx.receiptPath), `v${ctx.version}-${ctx.tagSha.slice(0, 8)}-auto-logs`);
  fs.mkdirSync(logDir, { recursive: true });
  const env = { ...process.env };
  delete env.NODE_OPTIONS;

  const summary = [];
  let failed = 0;
  for (const [name, args] of AUTO_BROWSER_COMMANDS) {
    const t0 = Date.now();
    console.log(`▶ [A0] npm ${args.join(' ')} ...`);
    const r = spawnSync('npm', args, { cwd: ctx.cwd, env, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
    const ms = Date.now() - t0;
    const logPath = path.join(logDir, `${name.replace(/:/g, '-')}.log`);
    fs.writeFileSync(logPath, `$ npm ${args.join(' ')}\nexit=${r.status} dur=${ms}ms\n\n--- STDOUT ---\n${r.stdout || ''}\n--- STDERR ---\n${r.stderr || ''}\n`, 'utf8');
    const ok = r.status === 0;
    summary.push({ name, ok, exit: r.status, ms, logPath });
    console.log(`  ${ok ? '✓' : '✗'} ${name} (exit=${r.status}, ${(ms / 1000).toFixed(1)}s) -> ${logPath}`);
    if (!ok) failed++;
  }

  const summaryPath = path.join(logDir, 'a0-summary.json');
  fs.writeFileSync(summaryPath, JSON.stringify({ tag: ctx.tag, tagSha: ctx.tagSha, ranAt: new Date().toISOString(), failed, summary }, null, 2) + '\n', 'utf8');

  const doc = JSON.parse(fs.readFileSync(ctx.receiptPath, 'utf8'));
  if (failed === 0) {
    doc.rows.A0_auto_browser_gates = {
      status: 'verified-live',
      evidence: [summaryPath, ...summary.map((s) => s.logPath)],
      notes: `全部 ${summary.length} 项自动化浏览器/App 门禁通过（${summary.map((s) => s.name).join(', ')}）`,
      updatedAt: new Date().toISOString(),
    };
  } else {
    doc.rows.A0_auto_browser_gates = {
      status: 'failed',
      evidence: [summaryPath],
      notes: `${failed}/${summary.length} 项失败：${summary.filter((s) => !s.ok).map((s) => s.name).join(', ')}`,
      updatedAt: new Date().toISOString(),
    };
  }
  doc.updatedAt = new Date().toISOString();
  fs.writeFileSync(ctx.receiptPath, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  if (failed > 0) process.exit(1);
  console.log(`✓ A0_auto_browser_gates 已落盘：${summaryPath}`);
}

function cmdRecord(opts) {
  const ctx = resolveTagContext(opts);
  if (!fs.existsSync(ctx.receiptPath)) {
    throw new Error(`收据尚未初始化，请先跑 init：${ctx.receiptPath}`);
  }
  const def = RELEASE_MATRIX_ROWS.find((r) => r.id === opts.row);
  if (!def) throw new Error(`未知矩阵行 --row ${opts.row}，可选：${RELEASE_MATRIX_ROWS.map((r) => r.id).join(', ')}`);
  if (!['verified-live', 'na', 'waived'].includes(opts.status)) {
    throw new Error(`--status 仅支持 verified-live | na | waived（收到 ${opts.status}）`);
  }
  const doc = JSON.parse(fs.readFileSync(ctx.receiptPath, 'utf8'));
  const entry = {
    status: opts.status,
    evidence: opts.evidence,
    notes: opts.notes,
    updatedAt: new Date().toISOString(),
  };
  if (opts.bel374Checked) entry.bel374Checked = true;
  if (opts.status === 'waived') {
    entry.waiver = {
      reason: opts.waiverReason,
      expiresOn: opts.waiverExpires,
      approvedBy: opts.waiverApprovedBy,
    };
  }
  doc.rows[def.id] = entry;
  doc.updatedAt = new Date().toISOString();
  fs.writeFileSync(ctx.receiptPath, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  const check = checkReleaseMatrixReceipt({
    version: ctx.version,
    tag: ctx.tag,
    tagSha: ctx.tagSha,
    receiptPath: ctx.receiptPath,
    cwd: ctx.cwd,
    allowWaiver: opts.status === 'waived' ? true : opts.allowWaiver,
  });
  const r = check.rowResults[def.id];
  if (!r || !r.ok) {
    console.error(`✗ ${def.id} 写入后校验未通过：${(r && r.reason) || '未知错误'}`);
    process.exit(1);
  }
  console.log(`✓ 已记录并校验 ${def.id} => ${opts.status}`);
}

function cmdCheck(opts) {
  const ctx = resolveTagContext(opts);
  const res = checkReleaseMatrixReceipt({
    version: ctx.version,
    tag: ctx.tag,
    tagSha: ctx.tagSha,
    receiptPath: ctx.receiptPath,
    cwd: ctx.cwd,
    allowWaiver: opts.allowWaiver,
  });
  console.log(`\n发版全矩阵回归门禁 · ${res.tag} (${(res.tagSha || '?').slice(0, 8)})`);
  console.log(`收据：${res.receiptPath}`);
  console.log(`BEL-374 物理 iPhone 门：${res.bel374Required ? '必需' : '未触发'}\n`);
  for (const def of RELEASE_MATRIX_ROWS) {
    const r = res.rowResults[def.id] || { ok: false, status: 'missing', reason: '未登记' };
    const mark = r.ok ? (r.waived ? '⚠' : '✓') : '✗';
    const detail = r.ok
      ? (r.waived ? 'WAIVED' : r.status === 'na' ? `N/A (${r.notes})` : `verified-live (${r.evidenceCount} 份证据)`)
      : `${r.status}: ${r.reason}`;
    console.log(`  ${mark} ${def.id.padEnd(26)} ${detail}`);
  }
  if (!res.ok) {
    console.error(`\n✗ 阻断：共 ${res.errors.length} 项未通过。补齐前禁止提审 / 上传扩展 / 发正式 GitHub Release。`);
    for (const e of res.errors) console.error(`  · ${e}`);
    process.exit(1);
  }
  if (res.waivedRows.length) {
    console.log(`\n⚠ 带人工豁免放行（${res.waivedRows.length} 行豁免，非全绿）`);
  } else {
    console.log('\n✓ 全矩阵回归收据 100% 通过，允许进入对外发布/提审。');
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.cmd) { usage(); return; }
  if (opts.cmd === 'init') cmdInit(opts);
  else if (opts.cmd === 'run-auto') cmdRunAuto(opts);
  else if (opts.cmd === 'record') cmdRecord(opts);
  else if (opts.cmd === 'check') cmdCheck(opts);
  else { usage(); process.exit(2); }
}

module.exports = { AUTO_BROWSER_COMMANDS };
if (require.main === module) {
  try { main(); }
  catch (e) { console.error(`✗ ${e.message || e}`); process.exit(1); }
}
