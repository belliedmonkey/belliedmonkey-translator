// test/bel326-pack-retry-cooldown.test.js — BEL-326：语言包失败按原因分流、冷却与 24h 上限。
//
// 这一票的行为面（票面「成功标准」逐条）：
//   · packAttemptAllowed 既有来源闸保持；新增「5s 自动再跑窗口」与「冷却/上限」闸；
//   · 自动第二次只给 network / offline / http；timeout、hash/sha、load/other、
//     disk、unsupported 都停在第一次；
//   · 自动间隔钉死 5s；冷却窗口内 source=user 被拒绝；
//   · hash/sha 与 load/other：滑动 24h 最多 3 次手动重试，且至少 10 分钟冷却；
//   · 用户下载 5 次硬顶 / 用户+自动 8 次总顶；到顶后 skip 出口仍在；
//   · 系统识别包等待与到点无回执用票面指定文案（zh_CN 逐字）。
//
// 纯策略在 pack-retry-policy.js；UI 用真实 bootShell + 点击 #packs-go 钉住
// 「失败后按钮有倒计时、连点不连发」与「等待中能看到最多约 2 分钟」。
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq, loadSrc, rejects, tick } = require('./harness');
const { bootApp } = require('./lib/app-boot');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

function policyModule() {
  return loadSrc('src/app/pack-retry-policy.js', 'PackRetryPolicy').PackRetryPolicy;
}
function shellModule() {
  return loadSrc('src/app/shell-model.js', 'ShellModel', {
    window: {},
    document: {},
    chrome: { storage: { local: { get() {}, set() {} }, onChanged: { addListener() {} } } },
    navigator: {},
    localStorage: {},
  }).ShellModel;
}

const WAIT_COPY = '正在等待系统语言包，最多约 2 分钟';
const TIMEOUT_COPY = '系统语言包这 2 分钟里没有返回，可以再试一次。这不一定是网络断开。';

describe('BEL-326 · 失败原因分流', () => {
  const P = policyModule();

  test('六值归一：network / timeout / disk / hash / unsupported / other', () => {
    const cases = [
      [{ reason: 'offline' }, 'network'],
      [{ reason: 'http' }, 'network'],
      [{ reason: 'network' }, 'network'],
      [{ reason: 'sha' }, 'hash'],
      [{ reason: 'sha_mismatch' }, 'hash'],
      [{ reason: 'checksum mismatch' }, 'hash'],
      [{ reason: 'enospc' }, 'disk'],
      [{ reason: 'disk full' }, 'disk'],
      [{ reason: 'locale' }, 'unsupported'],
      [{ reason: 'load' }, 'other'],
      [{ reason: 'assets' }, 'other'],
      [Object.assign(new Error('stt-timeout'), { mtSttTimeout: true, reason: 'timeout' }), 'timeout'],
      [Object.assign(new Error('x'), { status: 504 }), 'timeout'],
      [Object.assign(new Error('x'), { status: 503 }), 'network'],
    ];
    for (const [err, want] of cases) eq(P.packFailureReason(err), want, JSON.stringify(err));
  });

  test('自动再跑只给 network / offline / http', () => {
    eq(P.packAutoRetryAllowed({ reason: 'offline' }), true);
    eq(P.packAutoRetryAllowed({ reason: 'http' }), true);
    eq(P.packAutoRetryAllowed({ reason: 'network' }), true);
    for (const reason of ['timeout', 'sha', 'hash', 'load', 'other', 'disk', 'unsupported']) {
      eq(P.packAutoRetryAllowed({ reason }), false, reason + ' 不该自动第二次');
    }
  });

  test('runPackAttempts：network 恰好再一次、间隔 5000ms', async () => {
    const Shell = shellModule();
    eq(Shell.PACK_AUTO_RETRY_DELAY_MS, 5000, '自动再跑间隔不是票面钉死的 5s');
    const sleeps = [];
    let attempts = 0;
    const e = await rejects(Shell.runPackAttempts(async () => {
      attempts++;
      throw new Error('ensureAssets: offline');
    }, { sleep: async (ms) => { sleeps.push(ms); } }), /offline/);
    ok(e, '两次都失败要把错误抛给失败态');
    eq(attempts, 2, 'network 没有自动恰好再一次');
    deepEq(sleeps, [5000], '自动再跑间隔不是恰好 5000ms');
  });

  test('runPackAttempts：timeout / hash / disk / unsupported 不走自动第二次', async () => {
    const Shell = shellModule();
    const cases = [
      ['timeout', Object.assign(new Error('stt-timeout'), { mtSttTimeout: true, reason: 'timeout' })],
      ['hash', Object.assign(new Error('sha mismatch'), { reason: 'sha' })],
      ['disk', Object.assign(new Error('disk full'), { reason: 'enospc' })],
      ['unsupported', Object.assign(new Error('locale'), { reason: 'locale' })],
    ];
    for (const [name, err] of cases) {
      let attempts = 0;
      let sleeps = 0;
      const got = await rejects(Shell.runPackAttempts(async () => {
        attempts++;
        throw err;
      }, { sleep: async () => { sleeps++; } }));
      eq(got, err, name + ' 抛回来的不是原错误');
      eq(attempts, 1, name + ' 仍然自动跑了第二次');
      eq(sleeps, 0, name + ' 仍然等了一次退避');
    }
  });
});

describe('BEL-326 · 冷却阶梯与 24h 上限（按 pack_id）', () => {
  const P = policyModule();

  function at(t) {
    let now = t;
    return { policy: P.createPackRetryPolicy({ now: () => now }), set: (x) => { now = x; }, get: () => now };
  }

  test('timeout/network：第 1/2/3 次失败后 15s / 60s / 5min，第 4 次仍 5min', () => {
    for (const reason of ['timeout', 'network']) {
      let now = 1000;
      const p = P.createPackRetryPolicy({ now: () => now });
      const wants = [15000, 60000, 300000, 300000];
      for (let i = 0; i < wants.length; i++) {
        p.noteFailure('asr_zh', reason, now);
        now += 1;
        const g = p.canAttempt('asr_zh', 'user', now);
        eq(g.code, 'cooldown', reason + ' 第 ' + (i + 1) + ' 次失败后没冷却');
        eq(g.retryAfterMs, wants[i] - 1, reason + ' 第 ' + (i + 1) + ' 档冷却不对');
        now += wants[i];
      }
    }
  });

  test('hash/sha 与 load/other：一律至少 10 分钟，覆盖前两档', () => {
    for (const reason of ['sha', 'hash', 'load', 'other']) {
      let now = 5000;
      const p = P.createPackRetryPolicy({ now: () => now });
      p.noteFailure('vad', reason, now);
      const g = p.canAttempt('vad', 'user', now + 1);
      eq(g.code, 'cooldown', reason + ' 没有冷却');
      eq(g.retryAfterMs, 10 * 60 * 1000 - 1, reason + ' 冷却不是至少 10 分钟');
      // 10 分钟内再点必须仍被拒。
      eq(p.canAttempt('vad', 'user', now + 9 * 60 * 1000).code, 'cooldown');
      eq(p.canAttempt('vad', 'user', now + 10 * 60 * 1000).ok, true);
    }
  });

  test('hash/other：滑动 24h 最多 3 次「失败后的手动重试」', () => {
    let now = 0;
    const p = P.createPackRetryPolicy({ now: () => now });
    p.noteAttempt('asr_zh', 'user', now);          // 第一次下载（不算重试）
    p.noteFailure('asr_zh', 'hash', now);
    for (let i = 1; i <= 3; i++) {
      now += 10 * 60 * 1000;                        // 等过 10 分钟冷却
      eq(p.canAttempt('asr_zh', 'user', now).ok, true, '第 ' + i + ' 次手动重试被提前挡住');
      p.noteAttempt('asr_zh', 'user', now);
      p.noteFailure('asr_zh', 'hash', now);
    }
    now += 10 * 60 * 1000;
    eq(p.canAttempt('asr_zh', 'user', now).code, 'manual-limit',
      '3 次手动重试之后仍能再发');
    // 24h 滑出后重新有额度。
    eq(p.canAttempt('asr_zh', 'user', now + 24 * 60 * 60 * 1000).ok, true,
      '滑出 24h 后没有恢复');
  });

  test('用户下载 5 次硬顶；用户+自动总尝试 8 次硬顶；自动不计入 5 次', () => {
    let now = 0;
    // 自动尝试不占 5 次用户硬顶：先记 1 次自动，仍能发满 5 次用户下载。
    const p = P.createPackRetryPolicy({ now: () => now });
    now += 1; p.noteAttempt('tts_zh_en', 'auto', now);
    for (let i = 0; i < 5; i++) {
      now += 1;
      eq(p.canAttempt('tts_zh_en', 'user', now).ok, true, '第 ' + (i + 1) + ' 次用户下载被提前挡住');
      p.noteAttempt('tts_zh_en', 'user', now);
    }
    eq(p.canAttempt('tts_zh_en', 'user', now + 1).code, 'user-limit', '5 次用户下载后仍能再发');

    // 总尝试：4 用户 + 4 自动 = 8，第 9 次（自动）被拒。
    const q = P.createPackRetryPolicy({ now: () => now });
    for (let i = 0; i < 4; i++) { now += 1; q.noteAttempt('asr_zh', 'user', now); }
    for (let i = 0; i < 4; i++) { now += 1; q.noteAttempt('asr_zh', 'auto', now); }
    eq(q.canAttempt('asr_zh', 'auto', now + 1).code, 'total-limit', '总尝试超过 8 次仍放行');
  });

  test('gateFor：多个 pack_id 取最严；上限优先于冷却', () => {
    let now = 0;
    const p = P.createPackRetryPolicy({ now: () => now });
    p.noteFailure('asr_zh', 'network', now);
    p.noteAttempt('asr_en', 'user', now);
    p.noteFailure('asr_en', 'hash', now);
    for (let i = 0; i < 3; i++) {
      now += 10 * 60 * 1000;
      p.noteAttempt('asr_en', 'user', now);
      p.noteFailure('asr_en', 'hash', now);
    }
    now += 10 * 60 * 1000;
    const g = p.gateFor(['asr_zh', 'asr_en'], 'user', now);
    eq(g.code, 'manual-limit', '多个 pack_id 没有取最严的上限');
    eq(g.packId, 'asr_en');
  });
});

describe('BEL-326 · 来源闸扩展与 skip 出口', () => {
  const Shell = shellModule();

  test('既有来源闸保持；5s 自动窗口与冷却/上限另外挡住 user', () => {
    eq(Shell.packAttemptAllowed({ busy: false, skipped: false, source: 'user' }), true);
    eq(Shell.packAttemptAllowed({ busy: false, skipped: false, source: 'resume' }), true);
    eq(Shell.packAttemptAllowed({ busy: false, skipped: false, source: 'heartbeat' }), false);
    eq(Shell.packAttemptAllowed({ busy: false, skipped: false, source: 'repaint' }), false);
    eq(Shell.packAttemptAllowed({ busy: true, skipped: false, source: 'user' }), false);
    eq(Shell.packAttemptAllowed({ busy: false, skipped: true, source: 'heartbeat' }), false);
    eq(Shell.packAttemptAllowed({ busy: false, skipped: true, source: 'user' }), true);
    // BEL-326 新增：自动再跑窗口内用户连点被拒。
    eq(Shell.packAttemptAllowed({ busy: false, skipped: false, source: 'user', autoWindow: true }), false,
      '5s 自动再跑窗口内用户手势仍能并发下载');
    // 冷却 / 上限闸。
    eq(Shell.packAttemptAllowed({
      busy: false, skipped: false, source: 'user',
      retryGate: { ok: false, code: 'cooldown', retryAfterMs: 15000 },
    }), false, '冷却窗口内 source=user 没有被拒');
    eq(Shell.packAttemptAllowed({
      busy: false, skipped: false, source: 'user',
      retryGate: { ok: false, code: 'manual-limit' },
    }), false, '24h 手动重试上限后 source=user 没有被拒');
  });

  test('到顶后「稍后补包，先进入」仍在：失败态同时给 retry 与 skip', () => {
    deepEq(Shell.packsFailureActions({ failed: true, busy: false, manage: false, phase: 'pick' }),
      { retry: true, skip: true }, '到顶后 skip 出口被拆掉了');
  });

  test('按钮/文案接线：倒计时、稍后在设置里再试、校验失败、空间/不支持', () => {
    const model = stripComments(read('src/app/shell-model.js'));
    ok(/firstrun_packs_retry_cooldown/.test(model), '按钮没有冷却倒计时文案');
    ok(/firstrun_packs_retry_later_settings/.test(model), '到顶后按钮没改成「稍后在设置里再试」');
    ok(/firstrun_packs_verify_failed/.test(model), 'hash/load 失败没有「校验没通过」说明');
    ok(/firstrun_packs_disk_full/.test(model), 'disk 失败没有空间不足提示');
    ok(/firstrun_packs_unsupported/.test(model), 'unsupported 失败没有系统不支持提示');
    ok(!/多半是网络问题/.test(model.slice(model.indexOf('firstrun_packs_verify_failed'), model.indexOf('firstrun_packs_verify_failed') + 200)),
      'hash/load 的说明被写成了「多半是网络问题」');
    ok(/onRetry: \(\) => \{ packAutoWindow = true; \}/.test(model),
      '失败与自动再跑之间没有立 5s 自动窗口');
    ok(/autoWindow: packAutoWindow/.test(model), '自动窗口没有接进 packAttemptAllowed');
    ok(/firstrun_packs_system_wait/.test(model) && /firstrun_packs_system_timeout/.test(model),
      '系统识别包等待/到点文案没接到包屏');
    const listen = stripComments(read('src/app/listen-model.js'));
    ok(/firstrun_packs_system_wait/.test(listen) && /firstrun_packs_system_timeout/.test(listen),
      '听译页没有共用系统识别包等待/到点文案');
    ok(/firstrun_packs_disk_full/.test(listen) && /firstrun_packs_unsupported/.test(listen),
      '听译页没有 disk / unsupported 的对应提示');
    ok(/packRetryShared\(\)/.test(listen), '听译页没有与首启共用冷却/上限账本');
  });

  test('文案逐字：zh_CN 与 en 都是票面两句', () => {
    const zh = JSON.parse(read('extension/_locales/zh_CN/messages.json'));
    const en = JSON.parse(read('extension/_locales/en/messages.json'));
    eq(zh.firstrun_packs_system_wait.message, WAIT_COPY);
    eq(zh.firstrun_packs_system_timeout.message, TIMEOUT_COPY);
    ok(en.firstrun_packs_system_wait.message.length > 0);
    ok(en.firstrun_packs_system_timeout.message.length > 0);
  });
});

describe('BEL-326 · 真 boot：失败后倒计时、连点不连发、等待文案', () => {
  async function bootPacks(nativeSpeech) {
    const app = bootApp({ store: { onboardSeen: 1 }, ready: false, nativeSpeech });
    app.boot();
    ok(await app.waitForScreen('packs'), `冷启没落在包屏（实际 ${app.screen()}）`);
    await tick(20);
    return app;
  }

  test('人为可恢复失败（timeout）后按钮有倒计时，连点不连发', async () => {
    let calls = 0;
    const app = await bootPacks({
      ensureAssets: async () => {
        calls++;
        throw Object.assign(new Error('stt-timeout'), { mtSttTimeout: true, reason: 'timeout' });
      },
    });
    app.el('packs-go').click();
    ok(await app.waitFor(() => app.el('packs-err').hidden === false, 800),
      '失败后没有画失败态');
    eq(app.el('packs-err').textContent, TIMEOUT_COPY, 'timeout 没有用票面「到点无回执」文案');
    ok(/秒后可重试/.test(app.el('packs-go').textContent),
      '失败后按钮没有倒计时（实际 ' + JSON.stringify(app.el('packs-go').textContent) + '）');
    eq(app.el('packs-go').disabled, true, '倒计时期间按钮仍可点');
    eq(calls, 1, '第一次点击没有恰好发一次 ensureAssets');
    // 连点：冷却窗口内第二次点击不得再发下载。
    app.el('packs-go').click();
    await tick(80);
    eq(calls, 1, '冷却窗口内连点又发了一次下载');
  });

  test('系统识别包等待中能看到「最多约 2 分钟」', async () => {
    let resolveAssets = null;
    const app = await bootPacks({
      ensureAssets: () => new Promise((res) => { resolveAssets = res; }),
    });
    app.el('packs-go').click();
    ok(await app.waitFor(() => /正在等待系统语言包/.test(app.el('packs-foot').textContent), 800),
      '等待系统识别包时没有主文案（实际 ' + JSON.stringify(app.el('packs-foot').textContent) + '）');
    eq(app.el('packs-foot').textContent, WAIT_COPY, '等待主文案不是票面逐字');
    if (resolveAssets) resolveAssets();
  });

  test('24h 硬顶到顶：按钮改「稍后在设置里再试」，skip 仍在且不再发下载', async () => {
    const P = policyModule();
    const now = Date.now();
    const store = {
      onboardSeen: 1,
      [P.PACK_RETRY_STORAGE_KEY]: {
        v: 1,
        packs: {
          asr_zh: {
            userAt: [now - 5000, now - 4000, now - 3000, now - 2000, now - 1000],
            autoAt: [], retryAt: [], failCount: 1, cooldownUntil: 0, lastReason: 'hash',
          },
          asr_en: {
            userAt: [now - 5000, now - 4000, now - 3000, now - 2000, now - 1000],
            autoAt: [], retryAt: [], failCount: 1, cooldownUntil: 0, lastReason: 'hash',
          },
        },
      },
    };
    let calls = 0;
    const app = bootApp({
      store, ready: false,
      nativeSpeech: { ensureAssets: async () => { calls++; return {}; } },
    });
    app.boot();
    ok(await app.waitForScreen('packs'), `冷启没落在包屏（实际 ${app.screen()}）`);
    await tick(30);
    app.el('packs-go').click();
    ok(await app.waitFor(() => app.el('packs-go').textContent === '稍后在设置里再试', 800),
      '到顶后按钮不是「稍后在设置里再试」（实际 ' + JSON.stringify(app.el('packs-go').textContent) + '）');
    eq(app.el('packs-go').disabled, true, '到顶后按钮仍可点');
    eq(app.el('packs-skip').hidden, false, '到顶后「稍后补包，先进入」出口不见了');
    eq(app.el('packs-skip').textContent, '稍后补包，先进入', 'skip 文案被改了');
    app.el('packs-go').click();
    await tick(60);
    eq(calls, 0, '到顶后仍发起了下载');
  });
});
