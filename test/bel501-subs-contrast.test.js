// test/bel501-subs-contrast.test.js — BEL-501：实时字幕主按钮「暂停 / 继续」在浅色与暖棕黑深色下均须过 WCAG AA（≥ 4.5:1）。
//
// 根因（v1.25.0 R6 真机 Stage B 检出）：
//   #app-listen.mode-subtitle #app-listen-actions.subs-actions-row #app-listen-toggle
//   使用 background: var(--sage-strong, #56633f) 且未显式声明 color，沿用通用按钮的 color: #fff。
//   深色暖棕黑下 --sage-strong 变为 #aebf92，白字配 #aebf92 仅 1.97:1（远低于 AA 4.5:1）。
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, test, ok } = require('./harness');
const { tokensCss } = require('../build/palette.config.js');
const { ratio, AA_TEXT } = require('../scripts/lib/contrast.js');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

function parseVars(block) {
  const out = {};
  for (const m of block.matchAll(/(--[a-z-]+)\s*:\s*([^;]+);/g)) {
    out[m[1]] = m[2].trim();
  }
  return out;
}

function resolveColor(val, vars, depth = 0) {
  if (!val || depth > 8) return val;
  const trimmed = val.trim();
  const m = /^var\(\s*(--[a-z-]+)(?:\s*,\s*([^)]+))?\s*\)$/.exec(trimmed);
  if (!m) return trimmed;
  const resolved = vars[m[1]];
  if (resolved) return resolveColor(resolved, vars, depth + 1);
  return m[2] ? resolveColor(m[2], vars, depth + 1) : '';
}

function appSchemes() {
  const shared = tokensCss();
  const sharedDarkAt = shared.indexOf('@media (prefers-color-scheme: dark)');
  const sharedLight = parseVars(shared.slice(0, sharedDarkAt));
  const sharedDark = Object.assign({}, sharedLight, parseVars(shared.slice(sharedDarkAt)));

  const appCss = stripComments(read('app/style.css'));
  const lightRoot = /:root\s*\{([\s\S]*?)\}/.exec(appCss);
  const darkRoot = /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([\s\S]*?)\}\s*\}/.exec(appCss);
  const light = Object.assign({}, sharedLight, lightRoot ? parseVars(lightRoot[1]) : {});
  const warmDark = Object.assign({}, sharedDark, lightRoot ? parseVars(lightRoot[1]) : {}, darkRoot ? parseVars(darkRoot[1]) : {});
  return { light, warmDark };
}

function declValue(declBlock, prop) {
  const re = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i');
  const m = re.exec(declBlock);
  return m ? m[1].trim() : '';
}

describe('BEL-501 · 实时字幕主按钮「暂停 / 继续」WCAG AA 对比度（浅色 + 暖棕黑深色）', () => {
  test('★ #app-listen.mode-subtitle #app-listen-actions.subs-actions-row #app-listen-toggle 浅/深双配色均 ≥ 4.5:1', () => {
    const css = stripComments(read('app/style.css'));
    const m = /#app-listen\.mode-subtitle\s+#app-listen-actions\.subs-actions-row\s+#app-listen-toggle\s*\{([^}]*)\}/.exec(css);
    ok(m, '未找到实时字幕进行中/暂停态主按钮 #app-listen-toggle 规则');
    const decl = m[1];
    const bgExpr = declValue(decl, 'background');
    const fgExpr = declValue(decl, 'color') || '#ffffff'; // 未声明 color 时沿用 :where(#app-listen) button 的 color: #fff
    ok(bgExpr, '规则缺少 background 声明');

    const schemes = appSchemes();
    for (const [name, vars] of Object.entries(schemes)) {
      const bg = resolveColor(bgExpr, vars);
      const fg = resolveColor(fgExpr, vars);
      const norm = (h) => (/^#[0-9a-f]{3}$/i.test(h)
        ? '#' + h[1] + h[1] + h[2] + h[2] + h[3] + h[3]
        : h);
      const r = ratio(norm(fg), norm(bg));
      ok(r >= AA_TEXT,
        `${name} 下实时字幕「暂停/继续」按钮对比度不足：${norm(fg)} on ${norm(bg)} = ${r.toFixed(2)}:1 < ${AA_TEXT}:1`);
    }
  });
});
