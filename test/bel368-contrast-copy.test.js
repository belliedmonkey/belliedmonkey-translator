// test/bel368-contrast-copy.test.js — BEL-368 WCAG AA contrast (TST-15) & approved copy alignment.
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq } = require('./harness');
const { tokensCss } = require('../build/palette.config.js');
const { ratio, AA_TEXT } = require('../scripts/lib/contrast.js');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function blend(fgHex, bgHex, alpha) {
  const p = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const f = p(fgHex);
  const b = p(bgHex);
  const c = f.map((v, i) => Math.round(v * alpha + b[i] * (1 - alpha)));
  return '#' + c.map((x) => x.toString(16).padStart(2, '0')).join('');
}

function parseRule(css, selectorRe) {
  const m = selectorRe.exec(css);
  return m ? m[1] : '';
}

function parseOpacity(decl, fallback = 1) {
  const m = /opacity\s*:\s*([0-9]*\.?[0-9]+)/.exec(decl);
  return m ? parseFloat(m[1]) : fallback;
}

function sharedSchemes() {
  const css = tokensCss();
  const darkAt = css.indexOf('@media (prefers-color-scheme: dark)');
  const grab = (s) => {
    const out = {};
    for (const x of s.matchAll(/--([a-z-]+):\s*([^;]+);/g)) out[x[1]] = x[2].trim();
    return out;
  };
  const light = grab(css.slice(0, darkAt));
  return { light, dark: Object.assign({}, light, grab(css.slice(darkAt))) };
}

function appDarkTokens() {
  const css = read('app/style.css');
  const m = /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([\s\S]*?)\}\s*\}/.exec(css);
  const out = {};
  if (m) {
    for (const x of m[1].matchAll(/--([a-z-]+):\s*([^;]+);/g)) out[x[1]] = x[2].trim();
  }
  return out;
}

describe('BEL-368 — WCAG AA 对比度（TST-15）与核准文案对齐', () => {
  test('★ 扩展设置页 .mode-tab-muted 与 .mode-tab-hint 在浅/深色模式下均 ≥ 4.5:1（禁用低透明度灰化）', () => {
    const css = read('extension/options/options.css');
    const muted = parseRule(css, /\.mode-tabs\s+button\.mode-tab-muted\s*\{([^}]*)\}/);
    const hint = parseRule(css, /\.mode-tabs\s+\.mode-tab-hint\s*\{([^}]*)\}/);
    ok(muted, '未找到 .mode-tabs button.mode-tab-muted 规则');
    ok(hint, '未找到 .mode-tabs .mode-tab-hint 规则');

    const opMuted = parseOpacity(muted, 1);
    const opHint = parseOpacity(hint, 1);
    const S = sharedSchemes();
    for (const scheme of ['light', 'dark']) {
      const fg = S[scheme]['text-secondary'];
      for (const bgKey of ['bg', 'card-bg', 'section-bg']) {
        const bg = S[scheme][bgKey];
        const effMuted = blend(fg, bg, opMuted);
        const effHint = blend(fg, bg, opMuted * opHint);
        const rMuted = ratio(effMuted, bg);
        const rHint = ratio(effHint, bg);
        ok(rMuted >= AA_TEXT,
          `options.css ${scheme} .mode-tab-muted on --${bgKey}: ${rMuted.toFixed(2)}:1 < ${AA_TEXT}:1 (opacity=${opMuted})`);
        ok(rHint >= AA_TEXT,
          `options.css ${scheme} .mode-tab-hint on --${bgKey}: ${rHint.toFixed(2)}:1 < ${AA_TEXT}:1 (opacity=${opMuted}*${opHint})`);
      }
    }
  });

  test('★ 复习页 .badge.lit.stale 在 App 暖暗卡面 (#3a2f28)、扩展暗色卡面与浅色卡面上均 ≥ 4.8:1', () => {
    const css = read('extension/learn/review.css');
    const staleDecl = parseRule(css, /\.badge\.lit\.stale\s*\{([^}]*)\}/);
    ok(staleDecl, '未找到 .badge.lit.stale 规则');
    const op = parseOpacity(staleDecl, 1);
    const S = sharedSchemes();
    const appDark = appDarkTokens();

    const pairs = [
      ['App dark card', appDark['sage-text'] || S.dark['sage-text'], appDark['card-bg']],
      ['Ext dark card', S.dark['sage-text'], S.dark['card-bg']],
      ['Light card', S.light['sage-text'], S.light['card-bg']],
      ['Light bg', S.light['sage-text'], S.light.bg],
    ];
    for (const [label, fg, bg] of pairs) {
      const eff = blend(fg, bg, op);
      const r = ratio(eff, bg);
      ok(r >= 4.8, `review.css .badge.lit.stale (${label}): ${eff} on ${bg} = ${r.toFixed(2)}:1 < 4.8:1 (opacity=${op})`);
    }
  });

  test('★ listen_device_privacy（zh_CN 与 settings-view 兜底）对齐已核准文案稿「离线模型」', () => {
    const zh = JSON.parse(read('extension/_locales/zh_CN/messages.json'));
    const want = '本机转写：边说边出字；整句定稿后连同前几句上下文一起发去翻译：'
      + '自己配了 key 时直接发给你配的服务商，用免费额度时经我们的服务器转发，不保存文字。'
      + '选「设备内置朗读」时，语音在你的设备上合成，首次使用会下载一次离线模型。';
    eq(zh.listen_device_privacy && zh.listen_device_privacy.message, want);
    ok(read('src/app/settings-view.jsx').includes(want),
      'src/app/settings-view.jsx 的 listen_device_privacy 兜底文案应同步对齐「离线模型」');
  });
});
