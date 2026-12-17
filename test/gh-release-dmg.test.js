// test/gh-release-dmg.test.js — BEL-425 GitHub Release 国际版 DMG + SHA-256 资产契约与回读单测。
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { describe, test, ok, eq, deepEq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const GH = require('../scripts/gh-release.js');
const RG = require('../scripts/lib/release-gate.js');

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mt-gh-dmg-test-'));
}

describe('BEL-425 GitHub Release DMG 资产契约与校验', () => {
  test('固定资产常量与 release-gate 单一真源一致', () => {
    eq(GH.ASSET_NAME, 'belliedmonkey-translator-chrome.zip');
    eq(GH.DMG_ASSET_NAME, RG.MAC_DMG_ASSET_NAME);
    eq(GH.DMG_SHA_ASSET_NAME, RG.MAC_DMG_SHA_ASSET_NAME);
  });

  test('parseSha256File 校对 64 位十六进制与固定文件名契约', () => {
    const hex = 'a'.repeat(64);
    const parsed = GH.parseSha256File(`${hex}  belliedmonkey-translator-macos.dmg\n`);
    eq(parsed.hex, hex);
    eq(parsed.fileName, 'belliedmonkey-translator-macos.dmg');

    for (const [bad, label] of [
      ['short  belliedmonkey-translator-macos.dmg', '非 64 位 hex'],
      [`${hex}  wrong-name.dmg`, '文件名不匹配'],
      ['', '空文件'],
    ]) {
      let threw = false;
      try { GH.parseSha256File(bad); } catch (_) { threw = true; }
      ok(threw, `${label} 未被拒绝`);
    }
  });

  test('verifyOrBuildSha256 校验通过、篡改拦红、缺失时自动生成契约内容', () => {
    const dir = tmpdir();
    try {
      const dmg = path.join(dir, 'sample.dmg');
      const sha = dmg + '.sha256';
      fs.writeFileSync(dmg, 'hello-notarized-dmg');
      const wantHex = crypto.createHash('sha256').update('hello-notarized-dmg').digest('hex');

      // 缺失 .sha256 → 自动生成
      const auto = GH.verifyOrBuildSha256(dmg, sha);
      eq(auto.hex, wantHex);
      eq(auto.content, `${wantHex}  ${GH.DMG_ASSET_NAME}\n`);
      eq(auto.fromFile, null);

      // 合法 .sha256 → 校验通过
      fs.writeFileSync(sha, `${wantHex}  ${GH.DMG_ASSET_NAME}\n`);
      const matched = GH.verifyOrBuildSha256(dmg, sha);
      eq(matched.hex, wantHex);
      eq(matched.fromFile, sha);

      // 篡改 .sha256 → 必抛错
      fs.writeFileSync(sha, `${'0'.repeat(64)}  ${GH.DMG_ASSET_NAME}\n`);
      let threw = false;
      try { GH.verifyOrBuildSha256(dmg, sha); } catch (_) { threw = true; }
      ok(threw, '被篡改的 .sha256 未被拦红');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('planReleaseAssets 覆盖 ZIP-only / ZIP+DMG / DMG-only 与 clobber 冲突守卫', () => {
    const zipOnly = GH.planReleaseAssets({ zipPath: '/tmp/a.zip', existingAssets: [] });
    ok(zipOnly.ok);
    deepEq(zipOnly.assets.map((a) => a.name), [GH.ASSET_NAME]);

    const both = GH.planReleaseAssets({ zipPath: '/tmp/a.zip', dmgPath: '/tmp/a.dmg', existingAssets: [] });
    ok(both.ok);
    deepEq(both.assets.map((a) => a.name), [GH.ASSET_NAME, GH.DMG_ASSET_NAME, GH.DMG_SHA_ASSET_NAME]);

    // 已有 ZIP 时，--dmg-only 可以无冲突补挂 DMG + .sha256
    const backfill = GH.planReleaseAssets({
      dmgPath: '/tmp/a.dmg', dmgOnly: true, existingAssets: [GH.ASSET_NAME], clobber: false,
    });
    ok(backfill.ok);
    deepEq(backfill.assets.map((a) => a.name), [GH.DMG_ASSET_NAME, GH.DMG_SHA_ASSET_NAME]);

    // 已有 DMG 且无 --clobber → 阻断
    const clash = GH.planReleaseAssets({
      dmgPath: '/tmp/a.dmg', dmgOnly: true, existingAssets: [GH.DMG_ASSET_NAME], clobber: false,
    });
    ok(!clash.ok);
    deepEq(clash.collisions, [GH.DMG_ASSET_NAME]);

    // 带 --clobber → 放行
    const overwrite = GH.planReleaseAssets({
      dmgPath: '/tmp/a.dmg', dmgOnly: true, existingAssets: [GH.DMG_ASSET_NAME], clobber: true,
    });
    ok(overwrite.ok);
  });

  test('parseFinalHttpHead 正确解析 302 → 200 重定向链并提取最终 Content-Length', () => {
    const raw = [
      'HTTP/2 302',
      'location: https://objects.githubusercontent.com/file',
      'content-length: 0',
      '',
      'HTTP/2 200',
      'content-type: application/octet-stream',
      'Content-Length: 34806201',
      '',
    ].join('\r\n');
    const h = GH.parseFinalHttpHead(raw);
    eq(h.status, 200);
    eq(h.contentLength, 34806201);

    eq(GH.parseFinalHttpHead('HTTP/1.1 404 Not Found\r\nContent-Length: 9\r\n\r\n').status, 404);
  });

  test('gh-release.js 源码顺序：版本门 → 后端门 → DMG 公证门 → 上传 → 强回读', () => {
    const full = fs.readFileSync(path.join(ROOT, 'scripts/gh-release.js'), 'utf8');
    const src = full.slice(full.indexOf('if (require.main === module)'));
    const verAt = src.indexOf('assertVersionIntegrity(');
    const beAt = src.indexOf('assertBackendInjected(');
    const dmgAt = src.indexOf('assertMacDmgShippable(');
    const upAt = src.indexOf('sh(`gh release create');
    const rbAt = src.indexOf('readbackUrl(');
    ok(verAt > 0 && beAt > verAt && dmgAt > beAt && upAt > dmgAt && rbAt > upAt,
      'gh-release.js 门禁/上传/回读顺序不对');
    ok(/requireNotarized:\s*true/.test(src), 'DMG 发布前未强制 requireNotarized: true');
  });
});
