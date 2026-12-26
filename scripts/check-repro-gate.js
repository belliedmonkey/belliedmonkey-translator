#!/usr/bin/env node
'use strict';
// scripts/check-repro-gate.js — Executable verification gate enforcing the
// "Reproduce Before Fix & Paired Before/After A/V Video" norm (pstack /correct, 2026-12-26).
//
// Mistake classes caught (reproduced in BEL-555 before operator pushback):
//   1. MISSING_REPRO_OR_HUMAN_PLAN: Fixing a reported bug from code inspection alone
//      without first reproducing it on a real pre-fix build/test OR obtaining explicit
//      human review sign-off on the proposed fix plan when unreproducible.
//   2. MISSING_BEFORE_VIDEO_REPRO: For interactive / visual / UI / audio bugs, recording
//      only a post-fix video without first recording a pre-fix baseline reproduction video
//      on the affected surface so before vs. after can be compared directly.
//   3. SAME_BUILD_BEFORE_AFTER: Pointing before & after checks at the same commit/bundle
//      or the same recording directory/timestamp.
//   4. INVALID_AV_BUNDLE / MISSING_SENSORY_AUDIT: Missing av-report.json, review.mp4,
//      frame_0000.png, contact-sheet.png, frozen/black video, or missing sensory-audit.md.
//
// Usage:
//   node scripts/check-repro-gate.js \
//     --mode reproduced --interactive-visual \
//     --before-dir <pre-fix-out> --before-ref <pre-fix-sha-or-md5> \
//     --after-dir <post-fix-out> --after-ref <post-fix-sha-or-md5>
//
//   node scripts/check-repro-gate.js \
//     --mode human-reviewed-plan \
//     --unreproducible-reason "<concrete blocker>" \
//     --human-plan-approval "<operator sign-off ref>"

const fs = require('fs');
const path = require('path');

const FATAL_AV_FLAGS = new Set([
  'BLACK_OR_LOCKED_FRAME0',
  'FROZEN_VIDEO',
  'VIDEO_STREAM_MISSING',
]);

function readJsonSafe(filePath) {
  try {
    return { ok: true, data: JSON.parse(fs.readFileSync(filePath, 'utf8')) };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

function validateAvDir(dirPath, label, opts) {
  const o = opts || {};
  const errors = [];
  if (!dirPath || typeof dirPath !== 'string' || !dirPath.trim()) {
    errors.push({
      code: label === 'before' ? 'MISSING_BEFORE_VIDEO_REPRO' : 'MISSING_AFTER_VIDEO_PROOF',
      message: `${label}: directory path is required for interactive/visual bug verification (run verify-app av-record.mjs on ${label === 'before' ? 'pre-fix baseline' : 'post-fix build'}).`,
    });
    return { ok: false, errors, report: null };
  }
  const abs = path.resolve(dirPath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    errors.push({
      code: label === 'before' ? 'MISSING_BEFORE_VIDEO_REPRO' : 'MISSING_AFTER_VIDEO_PROOF',
      message: `${label}: artifact directory does not exist: ${dirPath}`,
    });
    return { ok: false, errors, report: null };
  }

  const reportPath = path.join(abs, 'av-report.json');
  const reviewMp4 = path.join(abs, 'review.mp4');
  const frame0 = path.join(abs, 'frames', 'frame_0000.png');
  const contactSheet = path.join(abs, 'contact-sheet.png');

  if (!fs.existsSync(reportPath)) {
    errors.push({
      code: 'INVALID_AV_BUNDLE',
      message: `${label}: missing av-report.json in ${dirPath} (stop capture via av-record.mjs stop).`,
    });
    return { ok: false, errors, report: null };
  }

  const parsed = readJsonSafe(reportPath);
  if (!parsed.ok || !parsed.data || typeof parsed.data !== 'object') {
    errors.push({
      code: 'INVALID_AV_BUNDLE',
      message: `${label}: av-report.json is unreadable (${parsed.error}).`,
    });
    return { ok: false, errors, report: null };
  }
  const rep = parsed.data;
  if (rep.ok !== true) {
    errors.push({
      code: 'INVALID_AV_BUNDLE',
      message: `${label}: av-report.json reports ok !== true (flags=${JSON.stringify(rep.flags || [])}).`,
    });
  }
  const flags = Array.isArray(rep.flags) ? rep.flags : [];
  for (const fl of flags) {
    if (FATAL_AV_FLAGS.has(fl)) {
      errors.push({
        code: 'INVALID_AV_BUNDLE',
        message: `${label}: av-report.json has fatal capture flag ${fl}.`,
      });
    }
  }
  if (!rep.video || !(Number(rep.video.durationSec) > 0)) {
    errors.push({
      code: 'INVALID_AV_BUNDLE',
      message: `${label}: av-report.json missing positive video.durationSec.`,
    });
  }
  if (rep.video && rep.video.motionDetected === false) {
    errors.push({
      code: 'INVALID_AV_BUNDLE',
      message: `${label}: av-report.json reports motionDetected === false (frozen capture).`,
    });
  }

  if (!fs.existsSync(reviewMp4) || fs.statSync(reviewMp4).size <= 0) {
    errors.push({
      code: 'INVALID_AV_BUNDLE',
      message: `${label}: missing or empty review.mp4 in ${dirPath}.`,
    });
  }
  if (!fs.existsSync(frame0) || fs.statSync(frame0).size <= 0) {
    errors.push({
      code: 'INVALID_AV_BUNDLE',
      message: `${label}: missing frames/frame_0000.png for Frame-0 honesty check.`,
    });
  }
  if (!fs.existsSync(contactSheet) || fs.statSync(contactSheet).size <= 0) {
    errors.push({
      code: 'INVALID_AV_BUNDLE',
      message: `${label}: missing contact-sheet.png in ${dirPath}.`,
    });
  }

  if (o.requireSensoryAudit) {
    const auditPath = path.join(abs, 'sensory-audit.md');
    if (!fs.existsSync(auditPath)) {
      errors.push({
        code: 'MISSING_SENSORY_AUDIT',
        message: `${label}: missing Stage B sensory-audit.md in ${dirPath} (complete independent watch/listen audit).`,
      });
    } else {
      const txt = fs.readFileSync(auditPath, 'utf8').trim();
      if (txt.length < 80) {
        errors.push({
          code: 'MISSING_SENSORY_AUDIT',
          message: `${label}: sensory-audit.md is too short (<80 chars) to be a completed Stage B audit.`,
        });
      }
    }
  }

  return { ok: errors.length === 0, errors, report: rep, absDir: abs };
}

function auditBugFixEvidence(opts) {
  const o = opts || {};
  const mode = String(o.mode || '').trim();
  const interactiveVisual = !!o.interactiveVisual;
  const errors = [];

  if (mode !== 'reproduced' && mode !== 'human-reviewed-plan') {
    errors.push({
      code: 'MISSING_REPRO_OR_HUMAN_PLAN',
      message: 'Bug fixes require --mode reproduced (with pre-fix reproduction evidence) or --mode human-reviewed-plan (only when unreproducible, with explicit operator plan review before coding).',
    });
    return { ok: false, mode, interactiveVisual, errors };
  }

  if (mode === 'human-reviewed-plan') {
    const reason = String(o.unreproducibleReason || '').trim();
    const approval = String(o.humanPlanApproval || '').trim();
    if (reason.length < 10) {
      errors.push({
        code: 'MISSING_UNREPRODUCIBLE_REASON',
        message: 'human-reviewed-plan mode requires --unreproducible-reason (>=10 chars) explaining the concrete reproduction blocker.',
      });
    }
    if (!approval) {
      errors.push({
        code: 'MISSING_HUMAN_PLAN_REVIEW',
        message: 'When a bug cannot be reproduced before fixing, the fix plan MUST be reviewed and approved by the operator BEFORE implementation (--human-plan-approval required).',
      });
    }
    if (interactiveVisual && o.afterDir) {
      const afterCheck = validateAvDir(o.afterDir, 'after', { requireSensoryAudit: true });
      errors.push(...afterCheck.errors);
    }
    return { ok: errors.length === 0, mode, interactiveVisual, errors };
  }

  // mode === 'reproduced'
  const beforeRef = String(o.beforeRef || '').trim();
  const afterRef = String(o.afterRef || '').trim();

  if (interactiveVisual) {
    if (!beforeRef || !afterRef) {
      errors.push({
        code: 'MISSING_BUILD_REFS',
        message: 'Interactive/visual bug fixes require distinct --before-ref (pre-fix commit/MD5) and --after-ref (post-fix commit/MD5).',
      });
    } else if (beforeRef === afterRef) {
      errors.push({
        code: 'SAME_BUILD_BEFORE_AFTER',
        message: `before-ref and after-ref are identical (${beforeRef}); BEFORE video must come from a pre-fix baseline build and AFTER video from the fixed build.`,
      });
    }

    const beforeCheck = validateAvDir(o.beforeDir, 'before', { requireSensoryAudit: false });
    const afterCheck = validateAvDir(o.afterDir, 'after', { requireSensoryAudit: true });
    errors.push(...beforeCheck.errors, ...afterCheck.errors);

    if (beforeCheck.absDir && afterCheck.absDir && beforeCheck.absDir === afterCheck.absDir) {
      errors.push({
        code: 'SAME_BUILD_BEFORE_AFTER',
        message: 'before-dir and after-dir point to the exact same directory; BEFORE and AFTER videos must be separate recordings.',
      });
    }
    if (beforeCheck.report && afterCheck.report
        && beforeCheck.report.startedAt && afterCheck.report.startedAt
        && beforeCheck.report.startedAt === afterCheck.report.startedAt) {
      errors.push({
        code: 'SAME_BUILD_BEFORE_AFTER',
        message: `before and after av-report.json share identical startedAt (${beforeCheck.report.startedAt}); recordings must be distinct.`,
      });
    }
    return {
      ok: errors.length === 0,
      mode,
      interactiveVisual,
      beforeRef,
      afterRef,
      errors,
    };
  }

  // Non-visual reproduced bug (pure logic / backend / CLI): requires concrete pre-fix repro proof
  const beforeProof = String(o.beforeProof || '').trim();
  if (!beforeProof && !o.beforeDir) {
    errors.push({
      code: 'MISSING_BEFORE_REPRO_PROOF',
      message: 'Non-visual bug fixes in reproduced mode require --before-proof (failing test/log command output reproduced on pre-fix code) or --before-dir.',
    });
  }
  if (beforeRef && afterRef && beforeRef === afterRef) {
    errors.push({
      code: 'SAME_BUILD_BEFORE_AFTER',
      message: `before-ref and after-ref must be distinct (${beforeRef}).`,
    });
  }
  return { ok: errors.length === 0, mode, interactiveVisual, beforeRef, afterRef, errors };
}

function parseArgs(argv) {
  const out = { interactiveVisual: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--interactive-visual') { out.interactiveVisual = true; continue; }
    if (a === '--non-visual') { out.interactiveVisual = false; continue; }
    if (a === '--help' || a === '-h') { out.help = true; continue; }
    const val = argv[i + 1];
    if (a === '--mode') { out.mode = val; i++; }
    else if (a === '--before-dir') { out.beforeDir = val; i++; }
    else if (a === '--after-dir') { out.afterDir = val; i++; }
    else if (a === '--before-ref') { out.beforeRef = val; i++; }
    else if (a === '--after-ref') { out.afterRef = val; i++; }
    else if (a === '--before-proof') { out.beforeProof = val; i++; }
    else if (a === '--unreproducible-reason') { out.unreproducibleReason = val; i++; }
    else if (a === '--human-plan-approval') { out.humanPlanApproval = val; i++; }
  }
  return out;
}

if (require.main === module) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log([
      'Usage: node scripts/check-repro-gate.js --mode reproduced|human-reviewed-plan [options]',
      '  --interactive-visual              Enforce paired BEFORE + AFTER A/V video proof',
      '  --before-dir <dir>                Pre-fix verify-app artifact dir (av-report.json + review.mp4)',
      '  --after-dir <dir>                 Post-fix verify-app artifact dir (+ sensory-audit.md)',
      '  --before-ref <sha|md5>            Pre-fix commit SHA or bundle MD5',
      '  --after-ref <sha|md5>             Post-fix commit SHA or bundle MD5',
      '  --before-proof <text>             Non-visual pre-fix reproduction summary / failing test',
      '  --unreproducible-reason <text>    Concrete blocker (human-reviewed-plan mode only)',
      '  --human-plan-approval <ref>       Operator plan sign-off reference (human-reviewed-plan mode only)',
    ].join('\n'));
    process.exit(0);
  }
  const res = auditBugFixEvidence(opts);
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}

module.exports = { auditBugFixEvidence, validateAvDir, parseArgs, FATAL_AV_FLAGS };
