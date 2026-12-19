#!/usr/bin/env node
// scripts/gh-release.js —— 发 GitHub Release，并把直装资产挂上去。
//
// 用法：
//   node scripts/gh-release.js                    # 只打印计划（默认）
//   node scripts/gh-release.js --apply            # 真的发（对外动作）
//   node scripts/gh-release.js --apply --clobber  # 覆盖已存在的同名资产
//   node scripts/gh-release.js --dmg <路径>       # 随 Chrome ZIP 一起挂载国际版 macOS DMG + .sha256
//   node scripts/gh-release.js --dmg <路径> --dmg-only
//                                                 # 仅向对应版本 Release 补挂国际版 macOS DMG + .sha256
//   node scripts/gh-release.js --apply --prerelease
//                                                 # **内测包**：发成 prerelease。
//                                                 # GitHub 的 releases/latest 跳过
//                                                 # prerelease，所以官网首页那个下载
//                                                 # 按钮不会被顶掉 —— 这是「只给自己
//                                                 # 装来测，不给用户」唯一不靠自觉的
//                                                 # 做法。脚本会**回读 latest**确认它
//                                                 # 仍指向原来那条正式版。
//   node scripts/gh-release.js --allow-dirty      # 显式跳过版本完整性门禁
//   node scripts/gh-release.js --zip <路径> --tag v1.6.4-store --worktree <目录>
//                                                 # 从某个历史 tag 重出的正确产物：
//                                                 # 溯源被**说出来并验证**，不是跳过
//
// 资产名是**契约**：官网直链与 /download/mac 307 短链写死了固定文件名：
//   · belliedmonkey-translator-chrome.zip
//   · belliedmonkey-translator-macos.dmg
//   · belliedmonkey-translator-macos.dmg.sha256
// 改名等于把下载按钮变成 404，所以这里钉成常量，不接受参数覆盖。
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync, execFileSync } = require('child_process');
const {
  assertVersionIntegrity,
  versionInZip,
  assertBackendInjected,
  inspectMacDmg,
  assertMacDmgShippable,
  assertReleaseMatrixReceipt,
  MAC_DMG_ASSET_NAME,
  MAC_DMG_SHA_ASSET_NAME,
} = require('./lib/release-gate.js');

const ROOT = path.join(__dirname, '..');
const BUILT_ZIP = path.join(ROOT, 'belliedmonkeytranslator.zip');
const REPO_SLUG = 'belliedmonkey/belliedmonkey-translator';
// 官网 index.html 与 /download/mac 307 短链依赖这些固定资产名。
const ASSET_NAME = 'belliedmonkey-translator-chrome.zip';
const DMG_ASSET_NAME = MAC_DMG_ASSET_NAME;
const DMG_SHA_ASSET_NAME = MAC_DMG_SHA_ASSET_NAME;

const sh = (cmd, opts) => execSync(cmd, Object.assign({ encoding: 'utf8' }, opts || {}));

// 把 store-assets/release-notes-<版本>.md 里「## 国际版 · en-US」与「## 国际版 · zh-Hans」
// 两个代码块拼成 Release 正文，写到临时文件；没有那份文件返回 null（走 --generate-notes）。
// 段落取法与 scripts/asc.js 的 parseNotes 同一条正则，别各写一份。
function releaseNotesFile(version) {
  const md = path.join(ROOT, 'store-assets', `release-notes-${version}.md`);
  if (!fs.existsSync(md)) return null;
  const src = fs.readFileSync(md, 'utf8');
  const pick = (locale) => {
    const re = new RegExp('^##\\s+国际版\\s*·\\s*' + locale + '\\s*$', 'm');
    const m = re.exec(src); if (!m) return '';
    const f = src.slice(m.index + m[0].length).match(/```[a-z]*\n([\s\S]*?)```/);
    return f ? f[1].trim() : '';
  };
  const en = pick('en-US'), zh = pick('zh-Hans');
  if (!en && !zh) return null;
  const body = [en, zh ? '---\n\n' + zh : ''].filter(Boolean).join('\n\n')
    + `\n\n**Full Changelog**: https://github.com/${REPO_SLUG}/compare/v${prevVersion(version)}...v${version}`;
  const out = path.join(os.tmpdir(), `release-notes-${version}.md`);
  fs.writeFileSync(out, body);
  return out;
}
function prevVersion(v) {
  try {
    const tags = sh('git tag --list "v*" --sort=-v:refname').split('\n').map((t) => t.trim()).filter(Boolean);
    const i = tags.indexOf('v' + v);
    return i >= 0 && tags[i + 1] ? tags[i + 1].slice(1) : v;
  } catch (_) { return v; }
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function parseSha256File(text, expectedName = DMG_ASSET_NAME) {
  const line = String(text || '').trim().split(/\r?\n/)[0] || '';
  const m = line.match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
  if (!m) throw new Error(`.sha256 格式非法：${line || '(空)'}`);
  const hex = m[1].toLowerCase();
  const fileName = m[2].trim();
  if (expectedName && fileName !== expectedName) {
    throw new Error(`.sha256 文件名契约不匹配：期望 ${expectedName}，实际 ${fileName}`);
  }
  return { hex, fileName };
}

function verifyOrBuildSha256(dmgPath, shaPath) {
  const actualHex = sha256File(dmgPath);
  if (shaPath && fs.existsSync(shaPath)) {
    const parsed = parseSha256File(fs.readFileSync(shaPath, 'utf8'), DMG_ASSET_NAME);
    if (parsed.hex !== actualHex) {
      throw new Error(`本地 .sha256 校验值与 DMG 字节不一致（文件=${parsed.hex.slice(0, 12)}…，实际=${actualHex.slice(0, 12)}…）`);
    }
    return { hex: actualHex, content: `${actualHex}  ${DMG_ASSET_NAME}\n`, fromFile: shaPath };
  }
  return { hex: actualHex, content: `${actualHex}  ${DMG_ASSET_NAME}\n`, fromFile: null };
}

// 解析 `curl -sIL` 的多跳响应头，取最后一跳（最终落地文件响应）的 HTTP 状态码与 Content-Length。
function parseFinalHttpHead(rawHeaders) {
  const blocks = String(rawHeaders || '')
    .split(/\r?\n\r?\n/)
    .map((b) => b.trim())
    .filter((b) => /^HTTP\/[\d.]+/i.test(b));
  if (!blocks.length) return { status: 0, contentLength: null };
  const last = blocks[blocks.length - 1];
  const lines = last.split(/\r?\n/);
  const statusMatch = lines[0].match(/^HTTP\/[\d.]+\s+(\d{3})/);
  const status = statusMatch ? Number(statusMatch[1]) : 0;
  let contentLength = null;
  for (const l of lines.slice(1)) {
    const m = l.match(/^content-length:\s*(\d+)\s*$/i);
    if (m) contentLength = Number(m[1]);
  }
  return { status, contentLength };
}

function planReleaseAssets({ zipPath, dmgPath, dmgOnly, existingAssets = [], clobber = false }) {
  const list = [];
  if (!dmgOnly) {
    if (!zipPath) throw new Error('缺少 Chrome ZIP 路径');
    list.push({ name: ASSET_NAME, kind: 'zip', srcPath: zipPath });
  }
  if (dmgPath) {
    list.push({ name: DMG_ASSET_NAME, kind: 'dmg', srcPath: dmgPath });
    list.push({ name: DMG_SHA_ASSET_NAME, kind: 'sha256', srcPath: null });
  }
  if (!list.length) throw new Error('没有可发布的资产（至少提供 ZIP 或 --dmg）');
  const existing = new Set(existingAssets);
  const collisions = list.filter((a) => existing.has(a.name)).map((a) => a.name);
  if (collisions.length && !clobber) {
    return { ok: false, assets: list, collisions };
  }
  return { ok: true, assets: list, collisions };
}

function readbackUrl(url, expectedBytes) {
  const raw = execFileSync('curl', ['-sIL', url], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const { status, contentLength } = parseFinalHttpHead(raw);
  if (status !== 200) {
    throw new Error(`直链 ${url} 返回 HTTP ${status}（期望 200）`);
  }
  if (expectedBytes != null && contentLength != null && contentLength !== expectedBytes) {
    throw new Error(`直链 ${url} Content-Length=${contentLength} 与本地字节 ${expectedBytes} 不一致`);
  }
  return { status, contentLength };
}

function buildMacLatestManifest({ version, sha256, minOs = '13.3', publishedAt }) {
  const v = String(version || '').trim().replace(/^v/i, '');
  const hex = String(sha256 || '').trim().toLowerCase();
  if (!/^\d+\.\d+\.\d+$/.test(v)) throw new Error(`mac-latest.json 版本号非法：${version}`);
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error(`mac-latest.json sha256 非法：${sha256}`);
  const day = publishedAt || new Date().toISOString().slice(0, 10);
  return {
    version: v,
    minOs: String(minOs || '13.3'),
    downloadUrl: 'https://belliedmonkey.cc/download/mac',
    notesUrl: `https://github.com/${REPO_SLUG}/releases/tag/v${v}`,
    sha256: hex,
    publishedAt: day,
  };
}

module.exports = {
  releaseNotesFile,
  ASSET_NAME,
  DMG_ASSET_NAME,
  DMG_SHA_ASSET_NAME,
  parseSha256File,
  verifyOrBuildSha256,
  parseFinalHttpHead,
  planReleaseAssets,
  buildMacLatestManifest,
};

if (require.main === module) (async () => {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const clobber = argv.includes('--clobber');
  const allowDirty = argv.includes('--allow-dirty');
  const prerelease = argv.includes('--prerelease');
  const dmgOnly = argv.includes('--dmg-only');
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
  const zipPath = opt('--zip') || BUILT_ZIP;
  const dmgPath = opt('--dmg') ? path.resolve(opt('--dmg')) : null;
  const shaOpt = opt('--dmg-sha') ? path.resolve(opt('--dmg-sha')) : (dmgPath ? dmgPath + '.sha256' : null);
  const tagOpt = opt('--tag');
  const worktree = opt('--worktree');
  const receiptOpt = opt('--receipt');
  const allowMatrixWaiver = argv.includes('--allow-matrix-waiver');

  if (dmgOnly && !dmgPath) {
    console.error('✗ --dmg-only 必须同时指定 --dmg <路径>');
    process.exit(1);
  }
  if (!dmgOnly && !fs.existsSync(zipPath)) {
    console.error(`✗ 找不到 ${zipPath} —— 先跑 node build.js`);
    process.exit(1);
  }
  if (dmgPath && !fs.existsSync(dmgPath)) {
    console.error(`✗ 找不到 DMG：${dmgPath}`);
    process.exit(1);
  }

  let version = null;
  if (!dmgOnly) {
    version = versionInZip(zipPath);
    if (!version) {
      console.error('✗ 读不出包内版本号（manifest.json）');
      process.exit(1);
    }
  } else {
    // 仅补挂 DMG 时，先从 DMG 内 Info.plist 读真实版本号（不信任 package.json）
    const probe = inspectMacDmg({ dmgPath, requireSigned: false, requireNotarized: false });
    version = probe.version;
    if (!version) {
      console.error('✗ 读不出 DMG 内版本号（Contents/Info.plist CFBundleShortVersionString）');
      process.exit(1);
    }
  }

  const tag = `v${version}`;
  console.log(apply ? '\x1b[1m模式：真的发布（对外动作）\x1b[0m' : '模式：只打印计划（加 --apply 才发）');
  if (!dmgOnly) {
    console.log(`  ZIP ${zipPath} · 版本 ${version} · ${(fs.statSync(zipPath).size / 1024).toFixed(0)} KB`);
  }
  let dmgShaInfo = null;
  if (dmgPath) {
    dmgShaInfo = verifyOrBuildSha256(dmgPath, shaOpt);
    console.log(`  DMG ${dmgPath} · 版本 ${version} · ${(fs.statSync(dmgPath).size / (1024 * 1024)).toFixed(2)} MB · sha256:${dmgShaInfo.hex.slice(0, 12)}…`);
  }

  // 门禁：和 CWS / AMO 同一份实现。
  assertVersionIntegrity({ version, what: '这次 Release', allowDirty, tag: tagOpt, cwd: worktree });

  // BEL-259：发布前读**包内**的 MT_BACKEND。占位后端在这里硬拦；版本门看不到后端。
  if (!dmgOnly) {
    assertBackendInjected({ artifact: zipPath, flavor: 'intl' });
  }
  if (dmgPath) {
    assertBackendInjected({ artifact: dmgPath, flavor: 'intl' });
    // BEL-423/425：DMG 发布前强制完整公证、装订、Gatekeeper、签名、Main.html 与版本一致门禁
    assertMacDmgShippable({ dmgPath, expectedVersion: version, requireSigned: true, requireNotarized: true });
  }

  // 发版全矩阵回归门禁（pstack /correct，2026-12-19）：正式版必查全矩阵收据，仅内测 --prerelease 豁免。
  if (!prerelease) {
    assertReleaseMatrixReceipt({
      version,
      tag: tagOpt || tag,
      receiptPath: receiptOpt,
      cwd: worktree || ROOT,
      allowWaiver: allowMatrixWaiver,
      dryRun: !apply,
      what: 'GitHub Release',
    });
  } else {
    console.log('  ⚑ 内测（prerelease）：跳过正式发版全矩阵门禁');
  }

  // Release 已存在？存在就只换/补挂资产，不重建（tag 与 notes 不该被一次重传改掉）。
  let exists = true;
  try { sh(`gh release view ${tag} -R ${REPO_SLUG} --json tagName`, { stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch (_) { exists = false; }

  const existingAssets = exists
    ? JSON.parse(sh(`gh release view ${tag} -R ${REPO_SLUG} --json assets`)).assets.map((a) => a.name)
    : [];
  const plan = planReleaseAssets({ zipPath, dmgPath, dmgOnly, existingAssets, clobber });

  if (exists) {
    console.log(`  Release ${tag} 已存在，资产：${existingAssets.join(', ') || '无'}`);
    if (!plan.ok) {
      console.error(`✗ ${plan.collisions.join(', ')} 已存在。要替换请加 --clobber（会覆盖用户当前下载到的那一份）。`);
      process.exit(1);
    }
    for (const a of plan.assets) {
      console.log(`  ${existingAssets.includes(a.name) ? '替换' : '新增'}资产 ${a.name}`);
    }
  } else {
    console.log(`  新建 Release ${tag}，并挂上 ${plan.assets.map((a) => a.name).join(', ')}`);
  }
  console.log(prerelease
    ? '  ⚑ 内测（prerelease）：releases/latest 不会改，官网首页的下载按钮仍指向当前正式版'
    : '  ⚑ 正式版：releases/latest 会指到这里，官网首页的下载按钮立刻跟着变');

  // 发之前先记下 latest 是谁。prerelease 的全部意义就是它不该变，而「不该变」
  // 只有拿发布前后两次读数比对才算数。
  let latestBefore = null;
  try { latestBefore = JSON.parse(sh(`gh release view -R ${REPO_SLUG} --json tagName`,
    { stdio: ['ignore', 'pipe', 'ignore'] })).tagName; } catch (_) { /* 一个 release 都没有 */ }
  console.log(`  当前 latest：${latestBefore || '（无）'}`);

  if (!apply) { console.log('\n（只是计划。确认无误后加 --apply）'); return; }

  // 用契约名暂存并上传：gh 按文件名决定资产名。
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-gh-release-'));
  const stagedFiles = [];
  const localSizes = new Map();
  try {
    for (const a of plan.assets) {
      const dst = path.join(stageDir, a.name);
      if (a.kind === 'sha256') {
        fs.writeFileSync(dst, dmgShaInfo.content, 'utf8');
      } else {
        fs.copyFileSync(a.srcPath, dst);
      }
      stagedFiles.push(dst);
      localSizes.set(a.name, fs.statSync(dst).size);
    }
    const quotedArgs = stagedFiles.map((f) => JSON.stringify(f)).join(' ');

    if (!exists) {
      // 发布说明：有 store-assets/release-notes-<版本>.md 就用它的 en-US + zh-Hans 两段
      // （与商店 whatsNew 同源），没有才退回 --generate-notes。
      const notesFile = releaseNotesFile(version);
      sh(`gh release create ${tag} -R ${REPO_SLUG} ${quotedArgs} --title ${JSON.stringify(tag)}`
        + (notesFile ? ` --notes-file ${JSON.stringify(notesFile)}` : ' --generate-notes')
        + (prerelease ? ' --prerelease' : ''), { stdio: 'inherit' });
    } else {
      sh(`gh release upload ${tag} -R ${REPO_SLUG} ${quotedArgs} ${clobber ? '--clobber' : ''}`, { stdio: 'inherit' });
    }
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }

  // 回读。**不是看 gh 有没有报错** —— 要确认每一份上传资产在 Release 里字节一致且直链 HTTP 200。
  const back = JSON.parse(sh(`gh release view ${tag} -R ${REPO_SLUG} --json tagName,assets,isPrerelease,isDraft`));
  if (back.isDraft) {
    console.error('✗ 回读：Release 是 Draft —— 直链是 404。多半是 tag 被移过：`gh release edit ' + tag + ' --draft=false`');
    process.exit(1);
  }
  if (prerelease && !back.isPrerelease) {
    console.error('✗ 回读：它不是 prerelease —— 这会把官网首页的下载按钮顶成内测包');
    process.exit(1);
  }

  for (const a of plan.assets) {
    const expectedBytes = localSizes.get(a.name);
    const asset = back.assets.find((x) => x.name === a.name);
    if (!asset) { console.error(`✗ 回读：资产 ${a.name} 不在 Release 里`); process.exit(1); }
    if (asset.size !== expectedBytes) {
      console.error(`✗ 回读：${a.name} 远端大小 ${asset.size} != 本地大小 ${expectedBytes}`);
      process.exit(1);
    }
    const tagUrl = `https://github.com/${REPO_SLUG}/releases/download/${tag}/${a.name}`;
    try {
      const head = readbackUrl(tagUrl, expectedBytes);
      console.log(`✓ ${back.tagName} → ${asset.name} (${asset.size} B · HTTP ${head.status} · Content-Length ${head.contentLength ?? 'chunked'})`);
    } catch (e) {
      console.error('✗ 回读直链失败：' + (e && e.message));
      process.exit(1);
    }
  }

  // latest 的回读。prerelease 时它必须没变；正式版时它必须变成这个 tag，且 latest/download 直链 HTTP 200。
  let latestAfter = null;
  try { latestAfter = JSON.parse(sh(`gh release view -R ${REPO_SLUG} --json tagName`,
    { stdio: ['ignore', 'pipe', 'ignore'] })).tagName; } catch (_) { /* 同上 */ }
  if (prerelease) {
    if (latestAfter !== latestBefore) {
      console.error(`✗ 回读：latest 从 ${latestBefore} 变成了 ${latestAfter} —— 官网首页被内测包顶了`);
      process.exit(1);
    }
    console.log(`✓ latest 仍是 ${latestAfter}（官网首页的下载按钮没被动过）`);
    for (const a of plan.assets) {
      console.log(`  内测直链：releases/download/${tag}/${a.name}`);
    }

    if (!dmgOnly) {
      try {
        sh(`node ${JSON.stringify(path.join(__dirname, 'gen-beta-page.js'))} --tag ${tag}`,
          { stdio: 'inherit' });
        const site = path.join(os.homedir(), 'belliedmonkey-cc');
        const dirty = sh('git status --porcelain beta.html', { cwd: site }).trim();
        if (dirty) {
          console.log('\n⚠ 官网内测页已更新但**还没推**。这一页不推的话，用户看到的仍是上一版：');
          console.log(`    cd ${site} && git add beta.html && git commit -m "chore: 内测包 ${tag}" && git push`);
        } else {
          console.log('  官网内测页：已经是 ' + tag + '，无需改动');
        }
      } catch (e) {
        console.log('\n⚠ 官网内测页没能更新（' + (e && e.message) + '）—— 手动跑 node scripts/gen-beta-page.js --tag ' + tag);
      }
    }
  } else {
    if (latestAfter !== tag) {
      console.error(`✗ 回读：latest 是 ${latestAfter}，不是 ${tag}`);
      process.exit(1);
    }
    for (const a of plan.assets) {
      const latestUrl = `https://github.com/${REPO_SLUG}/releases/latest/download/${a.name}`;
      const head = readbackUrl(latestUrl, localSizes.get(a.name));
      console.log(`✓ 官网 latest 直链 HTTP ${head.status}：${latestUrl}`);
    }
    if (dmgPath && dmgShaInfo) {
      const manifest = buildMacLatestManifest({ version, sha256: dmgShaInfo.hex });
      console.log('\n⚑ 下一步（BEL-424）：请同步更新 https://belliedmonkey.cc/mac-latest.json（确保直装 DMG 版本检查一致）：');
      console.log(JSON.stringify(manifest, null, 2));
    }
  }
})();

