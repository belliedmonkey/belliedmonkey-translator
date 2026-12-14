const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { describe, test, eq, deepEq, match } = require('./harness');

const ROOT = path.resolve(__dirname, '..');
const AUTH_HELPER_PATH = path.join(ROOT, '.claude/skills/verify-app/helpers/auth-helper.mjs');

async function loadHelper() {
  return import(pathToFileURL(AUTH_HELPER_PATH).href);
}

describe('verify-app auth-helper (Mail.app AX fallback, OTP parsing, BAN-21 redaction)', () => {
  test('extracts 6-digit and non-date 8-digit OTP codes while ignoring URLs, hex colors, and YYYYMMDD dates', async () => {
    const h = await loadHelper();

    eq(h.extractOtpFromText('Your BelliedMonkey verification code: 482913 (valid 10 min)'), '482913');
    eq(h.extractOtpFromText('登录验证码：739201\n请勿泄露给他人'), '739201');
    eq(h.extractOtpFromText('One-time code: 91827364\nIssued 20261214'), '91827364');
    eq(h.extractOtpFromText('Date 20261214 color #123456 link https://example.com/item/654321'), null);
    eq(h.extractOtpFromText(h.stripHtml('<div style="color:#654321"><p>验证码</p><p>504819</p></div>')), '504819');

    eq(h.isYyyyMmDd('20261214'), true);
    eq(h.isYyyyMmDd('19991231'), true);
    eq(h.isYyyyMmDd('20261345'), false);
    eq(h.isYyyyMmDd('91827364'), false);
  });

  test('extracts Mail.app AX candidates and picks only fresh post-send codes (preferring 6-digit)', async () => {
    const h = await loadHelper();

    const preTree = 'Inbox 20261214 old message 111222 and ref 33445566';
    const postTree = `${preTree}\nBelliedMonkey 验证码 829401\nbackup 77889900`;
    const preCodes = h.extractMailAppOtpCodes(preTree);
    const postCodes = h.extractMailAppOtpCodes(postTree);

    eq(preCodes.has('20261214'), false);
    eq(preCodes.has('111222'), true);
    eq(preCodes.has('33445566'), true);
    eq(h.pickFreshMailAppOtp(preCodes, preCodes), null);
    eq(h.pickFreshMailAppOtp(postCodes, preCodes), '829401');

    const post8Only = h.extractMailAppOtpCodes(`${preTree}\nNew code 77889900`);
    eq(h.pickFreshMailAppOtp(post8Only, preCodes), '77889900');
  });

  test('orders OTP sources cleanly across auto, gmail, and mail-app modes', async () => {
    const h = await loadHelper();

    deepEq(h.resolveOtpSourceOrder('auto', { gmailOk: true, mailAppOk: true }), ['gmail', 'mail-app']);
    deepEq(h.resolveOtpSourceOrder('auto', { gmailOk: true, mailAppOk: false }), ['gmail']);
    deepEq(h.resolveOtpSourceOrder('auto', { gmailOk: false, mailAppOk: true }), ['mail-app']);
    deepEq(h.resolveOtpSourceOrder('auto', { gmailOk: false, mailAppOk: false }), ['gmail', 'mail-app']);
    deepEq(h.resolveOtpSourceOrder('gmail', { gmailOk: false, mailAppOk: true }), ['gmail']);
    deepEq(h.resolveOtpSourceOrder('mail-app', { gmailOk: true, mailAppOk: false }), ['mail-app']);
  });

  test('masks emails/UDIDs/UIDs and scrubs registered secrets case-insensitively (BAN-21)', async () => {
    const h = await loadHelper();

    eq(h.maskEmail('alice+verify@example.com'), 'a***+verify@e***.com');
    eq(h.maskEmail('bob@domain.org'), 'b***@d***.org');
    eq(h.maskUdid('00008140-0011223344556677'), '000081…6677');
    eq(h.maskUid('abcdef12-3456-7890-abcd-ef1234567890'), 'abcdef12…');

    h.registerSecret('TestSecret+Verify@Example.COM');
    h.registerSecret('482913');
    const scrubbed = h.scrub('Error for testsecret+verify@example.com with code 482913');
    eq(scrubbed.includes('testsecret'), false);
    eq(scrubbed.includes('482913'), false);
    eq(scrubbed, 'Error for [REDACTED] with code [REDACTED]');
  });

  test('supports --help and validates --otp-source CLI flag cleanly', () => {
    const cleanEnv = { ...process.env };
    delete cleanEnv.NODE_OPTIONS;

    const helpRes = spawnSync(process.execPath, [AUTH_HELPER_PATH, '--help'], {
      encoding: 'utf8',
      env: cleanEnv,
    });
    eq(helpRes.status, 0);
    match(helpRes.stdout, /--otp-source auto\|gmail\|mail-app/);
    match(helpRes.stdout, /Mail\.app/);

    const badRes = spawnSync(process.execPath, [AUTH_HELPER_PATH, 'status', '--otp-source', 'bogus'], {
      encoding: 'utf8',
      env: cleanEnv,
    });
    eq(badRes.status, 2);
    match(badRes.stderr, /Invalid --otp-source/);
  });
});
