// test/bel346-c1-exhausted-key-button.test.js — BEL-346 C1
//
// credit_exhausted 停机卡恢复「填自己的 Key」次按钮。主按钮仍是「去看额度」。
// 国区和国际都显示这次按钮。grant_unavailable 仍然只有主按钮。
const fs = require('fs');
const path = require('path');
const { describe, test, eq, ok, loadSrc, loadModule } = require('./harness');
const { makeChrome } = require('./stubs');

const ROOT = path.join(__dirname, '..');
const LOCALES = ['ar', 'de', 'en', 'es', 'fr', 'hi', 'ja', 'ko', 'pt_BR', 'ru', 'th', 'zh_CN', 'zh_TW'];
const FILL_KEY = {
  ar: 'أدخل مفتاحك',
  de: 'Eigenen Key eintragen',
  en: 'Enter your own key',
  es: 'Escribir mi Key',
  fr: 'Saisir ma clé',
  hi: 'अपनी Key भरें',
  ja: '自分の Key を入力',
  ko: '자신의 Key 입력',
  pt_BR: 'Informar minha Key',
  ru: 'Ввести свой Key',
  th: 'ใส่ Key ของคุณ',
  zh_CN: '填自己的 Key',
  zh_TW: '填自己的 Key',
};
const COPY_KEYS = ['fail_fill_key', 'fail_go_grant', 'fail_credit_next'];
const BANNED = ['今日', '每天', 'daily', '段'];

function readLocale(loc) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'extension/_locales', loc, 'messages.json'), 'utf8'));
}

function readBundle() {
  const raw = fs.readFileSync(path.join(ROOT, 'extension/content/i18n-messages.js'), 'utf8');
  const at = raw.indexOf('window.MT_I18N_MESSAGES = ');
  ok(at >= 0, 'i18n-messages.js 缺少生成表');
  return JSON.parse(raw.slice(at + 'window.MT_I18N_MESSAGES = '.length).replace(/;\s*$/, ''));
}

function loadFail(messages, uiLanguage) {
  const chrome = makeChrome({ uiLanguage: uiLanguage || 'en-US' });
  const window = { MT_I18N_MESSAGES: messages || {}, MT_FLAVOR: 'global' };
  const ctx = loadModule(['translation-core.js', 'fail-surface.js'], {
    window, chrome,
    document: { createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }), body: { appendChild() {} } },
    navigator: {},
  });
  return ctx.FailSurface;
}

const N = loadSrc('src/app/n26-session.js', 'N26').N26;
const t = (k, d) => d;

describe('BEL-346 C1 — 额度用完停机卡的填 Key 次按钮', () => {
  test('App 国区与国际都是去看额度 + 填自己的 Key；池子暂不可用没有次按钮', () => {
    for (const region of ['cn', 'global']) {
      const s = N.failSurface('credit_exhausted', { t, region });
      eq(s.primary.label, '去看额度', region);
      eq(s.primary.action, 'open', region);
      eq(s.primary.landing, 'grant-card', region);
      eq(s.secondary.label, '填自己的 Key', region);
      eq(s.secondary.action, 'open', region);
      eq(s.secondary.landing, 'notes-provider', region);
      const down = N.failSurface('grant_unavailable', { t, region });
      eq(down.primary.label, '去看额度', region);
      eq(down.primary.landing, 'grant-card', region);
      eq(down.secondary, null, region);
    }
  });

  test('扩展卡次按钮锚到 #engine，中英标签分别对上，卡上没有重试', () => {
    const zh = loadFail({}, 'zh-CN');
    for (const region of ['cn', 'global']) {
      const s = zh.surface('credit_exhausted', { region });
      eq(s.primary.label, '去看额度', region);
      eq(s.primary.anchor, '#grant', region);
      eq(s.secondary.label, '填自己的 Key', region);
      eq(s.secondary.action, 'open', region);
      eq(s.secondary.anchor, '#engine', region);
      ok(!/retry|重试/i.test(s.next + ' ' + s.primary.label + ' ' + s.secondary.label), region);
      eq(zh.surface('grant_unavailable', { region }).secondary, null, region);
    }
    const enJson = readLocale('en');
    const enBag = {};
    for (const [k, v] of Object.entries(enJson)) enBag[k] = v.message;
    const en = loadFail({ en: enBag }, 'en-US');
    const s = en.surface('credit_exhausted');
    eq(s.secondary.label, enBag.fail_fill_key);
    eq(s.secondary.label, 'Enter your own key');
    eq(s.secondary.anchor, '#engine');
    eq(s.primary.label, 'View credit');
  });

  test('13 个 locale 的填 Key 文案非空，与商店尖一致，三句都没有禁词', () => {
    const bundle = readBundle();
    for (const loc of LOCALES) {
      const json = readLocale(loc);
      const fill = json.fail_fill_key && json.fail_fill_key.message;
      ok(fill && String(fill).trim(), loc + ' fail_fill_key 为空');
      eq(fill, FILL_KEY[loc], loc);
      eq(bundle[loc].fail_fill_key, fill, loc + ' 生成表与 locale 不一致');
      for (const key of COPY_KEYS) {
        const msg = json[key] && json[key].message;
        ok(msg && String(msg).trim(), loc + ' ' + key + ' 为空');
        eq(bundle[loc][key], msg, loc + ' ' + key);
        const hit = BANNED.find((w) => String(msg).toLowerCase().includes(w.toLowerCase()));
        ok(!hit, loc + ' ' + key + ' 含禁词 ' + hit + '：' + msg);
      }
    }
    eq(readLocale('zh_CN').fail_go_grant.message, '去看额度');
    eq(readLocale('zh_CN').fail_credit_next.message, '打开免费额度卡，可查看额度、换账号，或改用自己的 Key。');
    eq(readLocale('en').fail_go_grant.message, 'View credit');
  });
});
