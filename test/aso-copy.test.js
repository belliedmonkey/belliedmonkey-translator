// test/aso-copy.test.js — App Store 商店文案（store-assets/aso.md）的本地门禁。
//
// 为什么这道门禁比 build.js 的 nameLengthGate 优先级更高：
//
//   extension_name 超限   → altool 上传时被拒 → 分钟级反馈 → 重传即可
//   keywords/描述有问题   → **提审后数天**被 App Review 拒 → 排队位置清零
//                          （中国版首提排过 40 天）
//
// 两者都是「本地没门禁 ⇒ 唯一会告诉你的是最贵的那一环」，但这一条的「最贵」贵得多。
//
// 2026-08-30 促成它的具体缺陷：国际版 iOS 的 zh-Hans keywords 与 description **整份
// 是英文**（macOS 同一 locale 是中文的）。它不报错、不被拒，只是安静地把一个市场的
// 搜索量清零 —— 这正是最难发现的一类。所以下面有一条按语种查的断言。
const { describe, test, ok, eq } = require('./harness');
const fs = require('fs');
const path = require('path');
const RED = require('./lib/copy-redlines');

const MD = fs.readFileSync(path.join(__dirname, '..', 'store-assets', 'aso.md'), 'utf8');

// Apple 的上限。数**码点**不数字节，和它的报错口径一致（同 build.js 的 nameLengthGate）。
const LIMITS = { name: 30, subtitle: 30, keywords: 100, promotionalText: 170, description: 4000 };

// 竞品全称绝不能进 keywords —— Metadata Rejection 里最典型的一类。
// 「沉浸式」是通用形容词，可以；「沉浸式翻译」是竞品全称，不行。
const COMPETITORS = ['沉浸式翻译', '彩云小译', 'DeepL', 'Immersive Translate', 'Trancy', 'Language Reactor', '欧路', '有道'];

function parseAso(md) {
  const out = {};
  const re = /^##\s+(国际版|中国版)\s*·\s*([A-Za-z-]+)\s*·\s*(\w+)\s*$/gm;
  let m;
  while ((m = re.exec(md))) {
    const rest = md.slice(m.index + m[0].length);
    const f = rest.match(/```[a-z]*\n([\s\S]*?)```/);
    if (!f) continue;
    const key = `${m[1]}·${m[2]}`;
    (out[key] || (out[key] = {}))[m[3]] = f[1].trim();
  }
  return out;
}

const ASO = parseAso(MD);
const GROUPS = Object.keys(ASO);

describe('ASO 文案 — store-assets/aso.md', () => {
  // 口径红线（2026-09-15，1.11.0 前审文案时补；来由见 test/lib/copy-redlines.js）。
  // 只查面向读者的三个字段 —— keywords 是索引词，name 是品牌名，都不是陈述句。
  const PROSE = ['subtitle', 'description', 'promotionalText'];

  test('口径红线：不说「没有追踪 / 没有埋点」、不说不加限定的「完全免费」、不提「免费额度」（Guideline 2.3.7）', () => {
    for (const g of GROUPS) {
      for (const f of PROSE) {
        const v = ASO[g][f] || '';
        const t = RED.firstHit(RED.NO_TRACKING, v);
        ok(!t, `${g} · ${f} 说了「没有追踪」类绝对话（命中 ${t}）—— 我们发匿名用量事件，只能说清楚发什么、怎么关`);
        const fr = RED.firstHit(RED.FULLY_FREE, v);
        ok(!fr, `${g} · ${f} 说了不加限定的「完全免费」（命中 ${fr}）—— 自带 key 付服务商的钱，免费额度有上限`);
        const fc = RED.firstHit(RED.FREE_CREDIT, v);
        ok(!fc, `${g} · ${f} 提到了「免费额度」（命中 ${fc}）—— Guideline 2.3.7 价格引用拒审红线，仅留 App 内体验`);
      }
    }
  });

  test('口径红线（国际版）：不说「翻译路径上没有我们的服务器」、不点名服务商', () => {
    for (const g of GROUPS.filter((x) => x.startsWith('国际版'))) {
      for (const f of PROSE) {
        const v = ASO[g][f] || '';
        const s = RED.firstHit(RED.NO_SERVER_OF_OURS, v);
        ok(!s, `${g} · ${f} 说「路径上没有我们的服务器」（命中 ${s}）—— 免费额度经我们的中继，要按路径说`);
        const b = v.match(RED.PROVIDER_BRANDS);
        ok(!b, `${g} · ${f} 点名了服务商「${b && b[0]}」—— 注册表变了这里不会跟着变`);
      }
    }
  });

  // 1.11.0 起 App 的主打是这两个；1.8.0 上线的「对话 · 实时听译」在商店页上一个字都没出现过。
  // 按语种查写法太脆，只钉住英文与中文三组（其余语种由人审）。
  test('主打功能写进了描述：实时字幕 + 对话听译（en-US / zh-Hans ×2 / zh-Hant）', () => {
    const MUST = {
      '国际版·en-US': [/Live Subtitles/, /conversation/i],
      '国际版·zh-Hans': [/实时字幕/, /对话/],
      '国际版·zh-Hant': [/即時字幕/, /對話/],
      '中国版·zh-Hans': [/实时字幕/, /对话/],
    };
    for (const [g, res] of Object.entries(MUST)) {
      for (const re of res) ok(re.test((ASO[g] || {}).description || ''), `${g} · description 没写到 ${re}`);
    }
  });

  // 2026-08-30 从 3 组扩到 12 组：国际版补齐产品自己的 11 种语言（此前 ja/ko/de/fr/es/
  // ru/pt/ar/zh-Hant 的用户在商店页读英文，装完却是母语 App —— 决定要不要装的那一页
  // 是断的）。中国版只有 zh-Hans，那是它的储区决定的，不是漏了。
  const EXPECTED = [
    '国际版·en-US', '国际版·zh-Hans', '国际版·zh-Hant', '国际版·ja', '国际版·ko',
    '国际版·de-DE', '国际版·fr-FR', '国际版·es-ES', '国际版·es-MX', '国际版·ru', '国际版·pt-BR', '国际版·ar-SA',
    // 2026-09-04 加的四个：**按下载数据选的，不是按产品自己的 i18n 语言选的**。
    // 实测 30 天里 IT 18 次（第 3 名）· TR 9 · VN 6 · PL 4 = 国际版的 21.5%，
    // 而这四个市场当时既没有商店文案也没有界面语言。
    // 现状会由 `node scripts/store-stats.js` 的「市场缺口」一节持续报出来。
    '国际版·it', '国际版·tr', '国际版·vi', '国际版·pl', '国际版·th',
    '中国版·zh-Hans',
  ];

  test('locale 齐全（商店上真实存在的全集）', () => {
    for (const g of EXPECTED) {
      ok(GROUPS.includes(g), `缺少「${g}」—— 商店上有这个 locale，文案文件里没有`);
    }
    const extra = GROUPS.filter((g) => !EXPECTED.includes(g));
    eq(extra.length, 0, `文件里多出商店上没有的组：${extra.join(', ')}`);
  });

  test('每组五个字段一个都不缺', () => {
    // 少写一个字段不会报错，只会让 asc.js 静默跳过它 —— 商店上那一格就永远停在旧值
    // 或空着。中国版的 description 就是这样在单一来源之外活了很久。
    for (const g of EXPECTED) {
      for (const f of ['name', 'subtitle', 'keywords', 'description', 'promotionalText']) {
        ok(ASO[g] && ASO[g][f], `${g} 缺 ${f} —— asc.js 会静默跳过，商店上那一格不受任何门禁管`);
      }
    }
  });

  // 每个语种必须真的用它自己的文字写。这是「zh-Hans 整份是英文」那个 bug 的推广形式：
  // 不报错、不被拒，只是安静地把一个市场的搜索量清零。
  const SCRIPTS = {
    ja: /[぀-ヿ]/,          // 假名 —— 汉字不够，中文也有
    ko: /[가-힯]/,          // 谚文
    ru: /[Ѐ-ӿ]/,          // 西里尔
    'ar-SA': /[؀-ۿ]/,      // 阿拉伯文
    th: /[\u0E00-\u0E7F]/,  // 泰文
    'zh-Hans': /[一-鿿]/,
    'zh-Hant': /[一-鿿]/,
  };

  test('每个语种用它自己的文字写，且描述不是 en-US 的副本', () => {
    for (const g of EXPECTED) {
      const loc = g.split('·')[1];
      const re = SCRIPTS[loc];
      if (re) {
        for (const f of ['subtitle', 'description', 'promotionalText']) {
          ok(re.test(ASO[g][f]), `${g} · ${f} 里没有该语系的字符 —— 多半是粘成了英文`);
        }
      }
      if (g !== '国际版·en-US') {
        ok(ASO[g].description !== ASO['国际版·en-US'].description, `${g} 的描述与 en-US 逐字相同 —— 漏译`);
      }
    }
  });

  test('繁简不是同一份，es-MX 与 es-ES 不是同一份', () => {
    ok(ASO['国际版·zh-Hant'].description !== ASO['国际版·zh-Hans'].description, 'zh-Hant 与 zh-Hans 描述逐字相同');
    ok(/[複習網頁擴]/.test(ASO['国际版·zh-Hant'].description), 'zh-Hant 里没有繁体字形 —— 疑似简繁未转');
    ok(ASO['国际版·es-MX'].description !== ASO['国际版·es-ES'].description, 'es-MX 与 es-ES 描述逐字相同 —— 需墨西哥西语本地化');
  });

  test('每个字段都在 Apple 的上限内', () => {
    for (const g of GROUPS) {
      for (const [field, v] of Object.entries(ASO[g])) {
        const lim = LIMITS[field];
        ok(lim, `${g} 出现未知字段 ${field}`);
        const n = [...v].length;
        ok(n <= lim, `${g} · ${field}: ${n} 字，超过上限 ${lim}`);
        ok(n > 0, `${g} · ${field} 是空的`);
      }
    }
  });

  test('keywords：逗号两侧无空格、无空 token、无重复', () => {
    for (const g of GROUPS) {
      const kw = ASO[g].keywords;
      if (!kw) continue;
      // 空格计入那 100 个字符，而且会让 Apple 把 " 双语" 当成一个**另外的**词。
      ok(!/,\s|\s,/.test(kw), `${g} · keywords 的逗号两侧有空格 —— 会浪费字符且切错词`);
      const toks = kw.split(',');
      ok(toks.every((t) => t.length > 0), `${g} · keywords 有空 token（连续逗号或首尾逗号）`);
      eq(new Set(toks).size, toks.length, `${g} · keywords 有重复词 —— 重复即浪费`);
    }
  });

  test('keywords 不与同 locale 的 name/subtitle 重复（同一个索引池，重复即浪费）', () => {
    for (const g of GROUPS) {
      const { keywords, name, subtitle } = ASO[g];
      if (!keywords) continue;
      const pool = ((name || '') + ' ' + (subtitle || '')).toLowerCase();
      for (const t of keywords.split(',')) {
        ok(!pool.includes(t.toLowerCase()),
          `${g} · keywords 里的「${t}」已出现在 name/subtitle 里 —— 它们是同一个索引池`);
      }
    }
  });

  test('keywords 里没有竞品全称', () => {
    for (const g of GROUPS) {
      const kw = (ASO[g].keywords || '').toLowerCase();
      for (const c of COMPETITORS) {
        ok(!kw.includes(c.toLowerCase()), `${g} · keywords 含竞品名「${c}」—— 会被 Metadata Rejection`);
      }
    }
  });

  // 这一条就是 2026-08-30 那个 bug 的机器判据。
  test('zh-* 的文案必须是中文（ASCII 字母占比 < 80%）', () => {
    for (const g of GROUPS) {
      if (!/·zh-/.test(g)) continue;
      for (const field of ['keywords', 'subtitle', 'description']) {
        const v = ASO[g][field];
        if (!v) continue;
        const letters = [...v].filter((c) => /[A-Za-z一-鿿぀-ヿ]/.test(c));
        if (!letters.length) continue;
        const ascii = letters.filter((c) => /[A-Za-z]/.test(c)).length / letters.length;
        ok(ascii < 0.8,
          `${g} · ${field} 的 ASCII 字母占比 ${(ascii * 100).toFixed(0)}% —— 中文 locale 下写成了英文，`
          + '这不会被拒，只会安静地把一个市场的搜索量清零');
      }
    }
  });

  test('没有 emoji（Apple 在这些字段拒 emoji）', () => {
    for (const g of GROUPS) {
      for (const [field, v] of Object.entries(ASO[g])) {
        ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(v), `${g} · ${field} 含 emoji`);
      }
    }
  });
});
