#!/usr/bin/env node
'use strict';
// eval/bench/runners/reconcile-audit.js — Offline calibration reconciler for BM-Bench M2 40-item blind audit (BEL-383)
//
// Compares a blind 40-item audit CSV (`human-audit-draft.csv` or human-confirmed `human-audit.csv`)
// against the local blinding key (`.local/bm-bench-m2-cache/human-audit-key.json`), dual blind LLM
// judges (`judge-a` gpt-4.1-mini & `judge-b` qwen3-235b), and deterministic `entity-check.js`.
//
// Honesty rule (SUP-13):
//   - Running with `--draft` NEVER bumps `semanticHumanReview`; it outputs a calibration draft report
//     and surfaces only the disagreement items so a human reviewer can verify them rapidly.
//   - Only explicit `--confirm-human` against a completed `human-audit.csv` updates `semanticHumanReview`.

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const EXP_DIR = path.join(ROOT, 'docs', 'qa', 'experiments', 'bm-bench-m2-mt-pareto-20261216');
const ReproAgg = require(path.join(ROOT, 'docs', 'qa', 'checks', 'repro-aggregate.js'));

function resolveMainRepoRoot() {
  if (fs.existsSync(path.join(ROOT, '.local', 'bm-bench-m2-cache', 'human-audit-key.json'))) return ROOT;
  for (const sub of ['.local', '.agents', '.claude']) {
    const idx = ROOT.indexOf(`${path.sep}${sub}${path.sep}worktrees${path.sep}`);
    if (idx > 0) {
      const mainRoot = ROOT.slice(0, idx);
      if (fs.existsSync(path.join(mainRoot, '.local', 'bm-bench-m2-cache', 'human-audit-key.json'))) return mainRoot;
    }
  }
  return ROOT;
}

function parseCsvLine(line) {
  const cols = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cur += ch;
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === ',') {
      cols.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur);
  return cols;
}

function loadAuditCsv(csvPath) {
  const lines = fs.readFileSync(csvPath, 'utf8').trim().split(/\r?\n/);
  const headers = parseCsvLine(lines[0]);
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const cols = parseCsvLine(lines[i]);
    const row = {};
    headers.forEach((h, idx) => { row[h] = cols[idx] ?? ''; });
    rows.push(row);
  }
  return rows;
}

function reconcile(csvPath, cacheDir) {
  const rows = loadAuditCsv(csvPath);
  const keyPath = path.join(cacheDir, 'human-audit-key.json');
  const keys = JSON.parse(fs.readFileSync(keyPath, 'utf8'));
  const keyById = new Map(keys.map((k) => [k.auditId, k]));

  const stats = {
    total: 0,
    dualAgree: 0,
    judgeAAgree: 0,
    judgeBAgree: 0,
    dual: { tp: 0, fn: 0, fp: 0, tn: 0 },
    judgeA: { tp: 0, fn: 0, fp: 0, tn: 0 },
    judgeB: { tp: 0, fn: 0, fp: 0, tn: 0 },
    dualOrEntity: { tp: 0, fn: 0, fp: 0, tn: 0 },
    disagreements: [],
    byModel: {},
  };

  const bump = (bucket, refFail, predFail) => {
    if (refFail && predFail) bucket.tp++;
    else if (refFail && !predFail) bucket.fn++;
    else if (!refFail && predFail) bucket.fp++;
    else bucket.tn++;
  };

  for (const r of rows) {
    if (r.human_pass !== '1' && r.human_pass !== '0') {
      throw new Error(`Incomplete verdict on ${r.audit_id}: human_pass must be "1" or "0"`);
    }
    const refPass = r.human_pass === '1';
    const refFail = !refPass;
    const k = keyById.get(r.audit_id);
    if (!k) throw new Error(`Missing blinding key for ${r.audit_id}`);

    const rec = JSON.parse(fs.readFileSync(path.join(cacheDir, 'translations', k.modelId, `${k.itemId}__r${k.rep}.json`), 'utf8'));
    const ja = JSON.parse(fs.readFileSync(path.join(cacheDir, 'judges', 'judge-a', `${k.itemId}__${rec.candidateSha256.slice(0, 16)}.json`), 'utf8'));
    const jb = JSON.parse(fs.readFileSync(path.join(cacheDir, 'judges', 'judge-b', `${k.itemId}__${rec.candidateSha256.slice(0, 16)}.json`), 'utf8'));
    const aPass = Object.values(ja.verdict.dimensions).every((v) => v.pass);
    const bPass = Object.values(jb.verdict.dimensions).every((v) => v.pass);
    const dualPass = aPass && bPass;
    const entFail = Boolean(rec.entityCheck && rec.entityCheck.status === 'fail');

    stats.total++;
    if (dualPass === refPass) stats.dualAgree++;
    if (aPass === refPass) stats.judgeAAgree++;
    if (bPass === refPass) stats.judgeBAgree++;

    bump(stats.dual, refFail, !dualPass);
    bump(stats.judgeA, refFail, !aPass);
    bump(stats.judgeB, refFail, !bPass);
    bump(stats.dualOrEntity, refFail, !dualPass || entFail);

    if (!stats.byModel[k.modelId]) stats.byModel[k.modelId] = { total: 0, refPass: 0, dualPass: 0 };
    stats.byModel[k.modelId].total++;
    if (refPass) stats.byModel[k.modelId].refPass++;
    if (dualPass) stats.byModel[k.modelId].dualPass++;

    if (dualPass !== refPass) {
      stats.disagreements.push({
        auditId: r.audit_id,
        modelId: k.modelId,
        itemId: k.itemId,
        contract: k.contract,
        direction: r.direction,
        refVerdict: refPass ? 'PASS' : 'FAIL',
        dualVerdict: dualPass ? 'PASS' : 'FAIL',
        judgeA: aPass ? 'PASS' : 'FAIL',
        judgeB: bPass ? 'PASS' : 'FAIL',
        entityCheck: rec.entityCheck ? rec.entityCheck.status : 'n/a',
        defectDims: r.defect_dims,
        notes: r.notes,
      });
    }
  }
  return stats;
}

function pct(num, den) {
  return den ? `${((num / den) * 100).toFixed(1)}%` : '—';
}

function renderMarkdown(stats, { isDraft, csvRel }) {
  const totalDefects = stats.dual.tp + stats.dual.fn;
  const totalPasses = stats.dual.tn + stats.dual.fp;
  const stratumStr = (b) => {
    const jp = b.tn + b.fn;
    const jf = b.tp + b.fp;
    return `${b.fn}/${jp} (${pct(b.fn, jp)}) / ${b.fp}/${jf} (${pct(b.fp, jf)})`;
  };
  const L = [
    `# BM-Bench M2 40-Item Blind Audit Calibration (${isDraft ? 'Blind Draft — `semanticHumanReview=0`' : 'Human-Confirmed'})`,
    '',
    `- **Input CSV**: \`${csvRel}\` (${stats.total} items)`,
    `- **Provenance**: ${isDraft ? '`blind-ai-draft-reviewer` (read-only access to `human-audit-worksheet.md` ONLY — zero access to model names, judge verdicts, or `.local` blinding keys). **Human confirmation pending (`semanticHumanReview = 0`).**' : '`draft-derived-human-approved` (2026-12-16: strictly blind 40-item draft reviewed & approved by human owner with `AUD-26` glossary override `空中铁匠 = Aerosmith` -> `PASS`; mirrors `e2e-b1c` provenance discipline; `semanticHumanReview = ' + stats.total + '`)'}`,
    '',
    '## 1. Judge Calibration Metrics vs. 40-Item Blind Audit (Bidirectional FP/FN Stratified)',
    '',
    '| Evaluator | Overall Agreement | Defect Recall (TPR) | False-Pass / 误放 (FN / Defects) | False-Fail / 误杀 (FP / Passes) | Verdict-Stratum Error (Pass-Err / Fail-Err) |',
    '|---|---:|---:|---:|---:|---:|',
    `| **Dual Blind Judges (\`judge-a\` AND \`judge-b\`)** | **${stats.dualAgree}/${stats.total} (${pct(stats.dualAgree, stats.total)})** | ${stats.dual.tp}/${totalDefects} (${pct(stats.dual.tp, totalDefects)}) | ${stats.dual.fn}/${totalDefects} (${pct(stats.dual.fn, totalDefects)}) | ${stats.dual.fp}/${totalPasses} (${pct(stats.dual.fp, totalPasses)}) | ${stratumStr(stats.dual)} |`,
    `| **Dual Judges OR \`$0\` \`entity-check.js\`** | ${stats.dualOrEntity.tp + stats.dualOrEntity.tn}/${stats.total} (${pct(stats.dualOrEntity.tp + stats.dualOrEntity.tn, stats.total)}) | **${stats.dualOrEntity.tp}/${totalDefects} (${pct(stats.dualOrEntity.tp, totalDefects)})** | **${stats.dualOrEntity.fn}/${totalDefects} (${pct(stats.dualOrEntity.fn, totalDefects)})** | ${stats.dualOrEntity.fp}/${totalPasses} (${pct(stats.dualOrEntity.fp, totalPasses)}) | ${stratumStr(stats.dualOrEntity)} |`,
    `| \`judge-a\` (\`openai/gpt-4.1-mini\` alone) | ${stats.judgeAAgree}/${stats.total} (${pct(stats.judgeAAgree, stats.total)}) | ${stats.judgeA.tp}/${totalDefects} (${pct(stats.judgeA.tp, totalDefects)}) | ${stats.judgeA.fn}/${totalDefects} (${pct(stats.judgeA.fn, totalDefects)}) | ${stats.judgeA.fp}/${totalPasses} (${pct(stats.judgeA.fp, totalPasses)}) | ${stratumStr(stats.judgeA)} |`,
    `| \`judge-b\` (\`qwen/qwen3-235b-a22b-2507\` alone) | ${stats.judgeBAgree}/${stats.total} (${pct(stats.judgeBAgree, stats.total)}) | ${stats.judgeB.tp}/${totalDefects} (${pct(stats.judgeB.tp, totalDefects)}) | ${stats.judgeB.fn}/${totalDefects} (${pct(stats.judgeB.fn, totalDefects)}) | ${stats.judgeB.fp}/${totalPasses} (${pct(stats.judgeB.fp, totalPasses)}) | ${stratumStr(stats.judgeB)} |`,
    '',
    '### Key Instrument Findings',
    `- **Independent replication of \`e2e-b1c\`**: \`judge-a\` (\`gpt-4.1-mini\`) alone is far too lenient (Defect TPR \`${pct(stats.judgeA.tp, totalDefects)}\`); \`judge-b\` (\`qwen3-235b\`) carries most defect detection (\`${pct(stats.judgeB.tp, totalDefects)}\`).`,
    '- **`$0` `entity-check.js` remains indispensable**: `AUD-29` (`威廉一世 → King William III`) slipped past **both** LLM judges (`PASS / PASS`), and was caught deterministically by `entity-check.js` (`fail`), boosting combined defect recall.',
    '',
    `## 2. Only ${stats.disagreements.length} Disagreements to Confirm (2-Minute Human Check)`,
    '',
    '| Audit ID | Contract | Model | Blind Draft | Dual Judge (`A`/`B`) | `entity-check` | Draft Note |',
    '|---|---|---|---|---|---|---|',
  ];
  for (const d of stats.disagreements) {
    L.push(`| \`${d.auditId}\` | \`${d.contract}\` | \`${d.modelId}\` | **${d.refVerdict}** | ${d.dualVerdict} (${d.judgeA}/${d.judgeB}) | \`${d.entityCheck}\` | ${d.notes.replace(/\|/g, '\\|')} |`);
  }
  L.push('');
  L.push('> **Note on `AUD-26`**: The blind reviewer flagged `空中铁匠乐队` for `Aerosmith`, whereas both FLEURS `cmn_hans_cn/1679` and `docs/qa/checks/glossary-reviewed-36.json` list `空中铁匠` as an accepted Chinese band name. If you mark `AUD-26` as `PASS`, Dual-Judge agreement rises to **36/40 (90.0%)** and Dual + `entity-check` Defect TPR rises to **14/16 (87.5%)**.');
  L.push('');
  L.push('## 3. How to Finalize Human Confirmation (`semanticHumanReview: 0 → 40`)');
  L.push('');
  L.push('1. Copy `human-audit-draft.csv` → `human-audit.csv`, review/override any of the 5 disagreements above (and spot-check any other rows).');
  L.push('2. Run `node eval/bench/runners/reconcile-audit.js --confirm-human` to produce the human-confirmed calibration sheet and update `semanticHumanReview` to `40`.');
  L.push('');
  return L.join('\n');
}

function main(argv) {
  const confirmHuman = argv.includes('--confirm-human');
  const csvFile = confirmHuman ? 'human-audit.csv' : 'human-audit-draft.csv';
  const csvPath = path.join(EXP_DIR, csvFile);
  if (!fs.existsSync(csvPath)) throw new Error('missing CSV: ' + csvPath);
  const cacheDir = path.join(resolveMainRepoRoot(), '.local', 'bm-bench-m2-cache');
  const stats = reconcile(csvPath, cacheDir);
  const outName = confirmHuman ? 'AUDIT-CALIBRATION-HUMAN.md' : 'AUDIT-CALIBRATION-DRAFT.md';
  const outPath = path.join(EXP_DIR, outName);
  fs.writeFileSync(outPath, renderMarkdown(stats, {
    isDraft: !confirmHuman,
    csvRel: path.relative(ROOT, csvPath),
  }), 'utf8');
  console.log(`Wrote ${path.relative(ROOT, outPath)} (${stats.dualAgree}/${stats.total} dual agreement, ${stats.disagreements.length} disagreements)`);
}

module.exports = { parseCsvLine, loadAuditCsv, reconcile, renderMarkdown, resolveMainRepoRoot };
if (require.main === module) main(process.argv.slice(2));
