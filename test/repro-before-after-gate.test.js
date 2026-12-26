// test/repro-before-after-gate.test.js — pstack /correct gate:
// 必须先复现问题才能修复（无法复现则必须先交由人工 review 方案）；
// 涉及交互/视觉问题必须提供修复前（pre-fix）与修复后（post-fix）成对录屏验证。

const fs = require('fs');
const os = require('os');
const path = require('path');
const { describe, test, ok, eq } = require('./harness');
const { auditBugFixEvidence } = require('../scripts/check-repro-gate');

const REPO_ROOT = path.join(__dirname, '..');

function makeAvDir(root, name, opts) {
  const o = opts || {};
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, 'frames'), { recursive: true });
  if (!o.omitMp4) fs.writeFileSync(path.join(dir, 'review.mp4'), Buffer.from('fake-mp4-bytes'));
  if (!o.omitFrame0) fs.writeFileSync(path.join(dir, 'frames', 'frame_0000.png'), Buffer.from('fake-png'));
  if (!o.omitContact) fs.writeFileSync(path.join(dir, 'contact-sheet.png'), Buffer.from('fake-sheet'));
  if (!o.omitReport) {
    const rep = Object.assign({
      ok: true,
      startedAt: o.startedAt || '2026-12-26T00:00:00.000Z',
      video: { durationSec: 45.2, motionDetected: true },
      flags: [],
    }, o.report || {});
    fs.writeFileSync(path.join(dir, 'av-report.json'), JSON.stringify(rep, null, 2));
  }
  if (o.withAudit) {
    fs.writeFileSync(
      path.join(dir, 'sensory-audit.md'),
      '# Sensory Audit\n\nStage A & Stage B verified independently across frames and audio track. Zero blockers observed.\n'
    );
  }
  return dir;
}

describe('pstack /correct — 修前必复现 & 交互视觉前后双录闸（scripts/check-repro-gate.js）', () => {
  test('证伪 BEL-555 真实失误：交互/视觉问题只给修后视频、缺修前复现视频必须响亮失败', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'repro-gate-'));
    try {
      const afterDir = makeAvDir(tmp, 'after-only', { startedAt: '2026-12-26T00:10:00Z', withAudit: true });
      const res = auditBugFixEvidence({
        mode: 'reproduced',
        interactiveVisual: true,
        beforeRef: 'b01c2ae5',
        afterRef: '70bd2727',
        beforeDir: '',
        afterDir,
      });
      eq(res.ok, false, '缺少修前复现视频时门禁必须失败');
      ok(res.errors.some((e) => e.code === 'MISSING_BEFORE_VIDEO_REPRO'),
        '必须给出 MISSING_BEFORE_VIDEO_REPRO 错误码：' + JSON.stringify(res.errors));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('证伪冒充前后对照：beforeRef === afterRef 或复用同一录屏目录/时间戳必须失败', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'repro-gate-same-'));
    try {
      const d1 = makeAvDir(tmp, 'before', { startedAt: '2026-12-26T00:05:00Z' });
      const d2 = makeAvDir(tmp, 'after', { startedAt: '2026-12-26T00:05:00Z', withAudit: true });

      const sameRef = auditBugFixEvidence({
        mode: 'reproduced',
        interactiveVisual: true,
        beforeRef: '70bd2727',
        afterRef: '70bd2727',
        beforeDir: d1,
        afterDir: d2,
      });
      eq(sameRef.ok, false, '同一 commit/MD5 不可冒充修前与修后');
      ok(sameRef.errors.some((e) => e.code === 'SAME_BUILD_BEFORE_AFTER'));

      const sameDir = auditBugFixEvidence({
        mode: 'reproduced',
        interactiveVisual: true,
        beforeRef: 'b01c2ae5',
        afterRef: '70bd2727',
        beforeDir: d2,
        afterDir: d2,
      });
      eq(sameDir.ok, false, '复用同一目录不可通过前后双录闸');
      ok(sameDir.errors.some((e) => e.code === 'SAME_BUILD_BEFORE_AFTER'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('证伪未经人工 review 直接改码：无法复现却缺少 humanPlanApproval 必须失败', () => {
    const res = auditBugFixEvidence({
      mode: 'human-reviewed-plan',
      interactiveVisual: true,
      unreproducibleReason: 'Production-only race condition cannot be triggered locally',
      humanPlanApproval: '',
    });
    eq(res.ok, false, '无法复现且未获用户方案 review 不得放行');
    ok(res.errors.some((e) => e.code === 'MISSING_HUMAN_PLAN_REVIEW'));
  });

  test('证伪坏视频/缺 Stage B 感官审计：冻帧或缺失 sensory-audit.md 必须失败', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'repro-gate-badav-'));
    try {
      const beforeDir = makeAvDir(tmp, 'before', {
        startedAt: '2026-12-26T00:01:00Z',
        report: { ok: false, flags: ['FROZEN_VIDEO'], video: { durationSec: 20, motionDetected: false } },
      });
      const afterDir = makeAvDir(tmp, 'after', {
        startedAt: '2026-12-26T00:05:00Z',
        withAudit: false,
      });
      const res = auditBugFixEvidence({
        mode: 'reproduced',
        interactiveVisual: true,
        beforeRef: 'b01c2ae5',
        afterRef: '70bd2727',
        beforeDir,
        afterDir,
      });
      eq(res.ok, false);
      ok(res.errors.some((e) => e.code === 'INVALID_AV_BUNDLE'));
      ok(res.errors.some((e) => e.code === 'MISSING_SENSORY_AUDIT'));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('正例通过：合法前后双录（独立基线 + 独立修后 + Stage B 审计）与合法人工方案 review 放行', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'repro-gate-ok-'));
    try {
      const beforeDir = makeAvDir(tmp, 'before', { startedAt: '2026-12-26T00:07:25Z' });
      const afterDir = makeAvDir(tmp, 'after', { startedAt: '2026-12-25T23:42:48Z', withAudit: true });

      const paired = auditBugFixEvidence({
        mode: 'reproduced',
        interactiveVisual: true,
        beforeRef: 'b01c2ae5',
        afterRef: '70bd2727',
        beforeDir,
        afterDir,
      });
      eq(paired.ok, true, '完整前后双录应通过：' + JSON.stringify(paired.errors));

      const reviewed = auditBugFixEvidence({
        mode: 'human-reviewed-plan',
        interactiveVisual: false,
        unreproducibleReason: 'Intermittent carrier NAT drop outside lab network',
        humanPlanApproval: 'operator approved plan in chat 2026-12-26',
      });
      eq(reviewed.ok, true, '经人工 review 方案的无法复现路径应通过：' + JSON.stringify(reviewed.errors));

      const logicRepro = auditBugFixEvidence({
        mode: 'reproduced',
        interactiveVisual: false,
        beforeRef: 'b01c2ae5',
        afterRef: '70bd2727',
        beforeProof: 'node test/bel555.test.js failed 9/9 on b01c2ae5 before fix',
      });
      eq(logicRepro.ok, true, '非视觉逻辑问题提供修前红灯复现证明应通过');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('单源对账：docs/verification-spec.md、verify-app/SKILL.md 与 AGENTS.md 均已登记该规范与门禁脚本', () => {
    const spec = fs.readFileSync(path.join(REPO_ROOT, 'docs/verification-spec.md'), 'utf8');
    const skill = fs.readFileSync(path.join(REPO_ROOT, '.agents/skills/verify-app/SKILL.md'), 'utf8');
    const agents = fs.readFileSync(path.join(REPO_ROOT, 'AGENTS.md'), 'utf8');

    ok(spec.includes('§0.1.0') || spec.includes('### 0.1.0'), 'docs/verification-spec.md 缺少 0.1.0 修前必复现与前后双录规范');
    ok(spec.includes('scripts/check-repro-gate.js'), 'docs/verification-spec.md 须指向 scripts/check-repro-gate.js');
    ok(skill.includes('scripts/check-repro-gate.js'), 'verify-app/SKILL.md 须登记 scripts/check-repro-gate.js');
    ok(agents.includes('scripts/check-repro-gate.js') && agents.includes('test/repro-before-after-gate.test.js'),
      'AGENTS.md Rule ↔ Enforcement 表须登记 check-repro-gate.js 与 repro-before-after-gate.test.js');
  });
});
