'use strict';
// Deterministic entity and number check for translation pairs.
//
// Why: the two LLM judges miss name/number errors systematically (calibration on
// 2026-11-18 put entities_numbers TPR at 38.5%, and both judges missed a brand
// name, a police rank and a transliteration). A mechanical check cannot cover
// every name, but it can cover the part that has an exact answer.
//
// Three levels, deliberately asymmetric:
//   fail  a number in the source has no counterpart in the translation
//   warn  a Latin token in a non-Latin source disappeared from the translation
//   info  a capitalised token in an English source is absent from a Chinese
//         translation (reading aid; legitimate transliteration trips this)
//
// The check never decides that a translation is good. It decides which pairs a
// human or judge must look at.
//
// No dependencies, no network. Pure functions so it can run in the test suite.

'use strict';

const MEASURES = [
  '个', '名', '位', '条', '次', '倍', '年', '月', '日', '天', '小时', '分钟', '秒',
  '米', '公里', '英寸', '英尺', '州', '种', '份', '张', '块', '页', '章', '人', '岁',
  '美元', '元', '度', '成',
  '円', '欧元', '英镑', '日元', '港元', '台币', 'ユーロ', 'ドル', '回', '件', '本', '台',
];

const EN_SMALL = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

const EN_SCALE = {
  hundred: 100, thousand: 1000, million: 1e6, billion: 1e9, trillion: 1e12,
};

const EN_ONES = Object.assign({}, EN_SMALL, EN_SCALE, { dozen: 12 });

const EN_EXP_WORDS = {
  one: 1, first: 1, two: 2, second: 2, three: 3, third: 3, four: 4, fourth: 4,
  five: 5, fifth: 5, six: 6, sixth: 6, seven: 7, seventh: 7, eight: 8, eighth: 8,
  nine: 9, ninth: 9, ten: 10, tenth: 10, eleven: 11, eleventh: 11, twelve: 12, twelfth: 12,
  thirteen: 13, thirteenth: 13, fourteen: 14, fourteenth: 14, fifteen: 15, fifteenth: 15,
  sixteen: 16, sixteenth: 16, seventeen: 17, seventeenth: 17, eighteen: 18, eighteenth: 18,
  nineteen: 19, nineteenth: 19, twenty: 20, twentieth: 20, thirty: 30, thirtieth: 30,
};

function parseEnExponent(raw) {
  const s = String(raw || '').trim().toLowerCase();
  const dm = /^(\d+)(?:st|nd|rd|th)?$/.exec(s);
  if (dm) {
    const n = Number(dm[1]);
    return n > 0 ? String(n) : null;
  }
  if (s in EN_EXP_WORDS) return String(EN_EXP_WORDS[s]);
  const parts = s.split('-');
  if (parts.length === 2 && (parts[0] === 'twenty' || parts[0] === 'thirty') && parts[1] in EN_EXP_WORDS) {
    const ones = EN_EXP_WORDS[parts[1]];
    if (ones >= 1 && ones <= 9) return String(EN_EXP_WORDS[parts[0]] + ones);
  }
  return null;
}

const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_UNIT = { 十: 10, 百: 100, 千: 1000, 万: 1e4, 亿: 1e8 };

const STOP_CAP = new Set(('The A An In It Its This That These Those He She They We I His Her Their Our Your My As At On For With But And Or If When While Although Because During After Before From To Of By Not No All Some Many Most Other Such Then There Here What Who Which How Why').split(' '));

function round(v) {
  if (Math.abs(v) >= 1e9) return Math.round(v);
  return Math.round(v * 1e6) / 1e6;
}

function cnScaleMultiplier(units) {
  let mult = 1;
  for (const ch of units) {
    if (!(ch in CN_UNIT)) return null;
    mult *= CN_UNIT[ch];
  }
  return mult;
}

// Chinese numerals: 十 / 十三 / 二十四 / 一百零五 / 两千 / 一百万 / 一亿五千万 / 一万亿 / 十二点五.
function cnNumber(s) {
  if (typeof s !== 'string' || !s) return null;
  if (s.includes('点')) {
    const m = /^([零〇一二两三四五六七八九十百千万亿]+)点([零〇一二两三四五六七八九]+)$/.exec(s);
    if (!m) return null;
    const intVal = cnNumber(m[1]);
    if (intVal == null) return null;
    let fracStr = '';
    for (const ch of m[2]) fracStr += String(CN_DIGIT[ch]);
    return round(intVal + Number('0.' + fracStr));
  }
  let grandTotal = 0, total = 0, section = 0, digit = 0, seen = false;
  for (const ch of s) {
    if (ch in CN_DIGIT) { digit = CN_DIGIT[ch]; seen = true; }
    else if (ch === '十') { section += (digit || 1) * 10; digit = 0; seen = true; }
    else if (ch === '百') { section += (digit || 1) * 100; digit = 0; seen = true; }
    else if (ch === '千') { section += (digit || 1) * 1000; digit = 0; seen = true; }
    else if (ch === '万') {
      const base = total + section + digit;
      if (base === 0) return null;
      total = base * 10000;
      section = 0;
      digit = 0;
      seen = true;
    } else if (ch === '亿') {
      const base = total + section + digit;
      if (base === 0) return null;
      grandTotal += base * 1e8;
      total = 0;
      section = 0;
      digit = 0;
      seen = true;
    } else return null;
  }
  return seen ? round(grandTotal + total + section + digit) : null;
}

function parseCnOrArabicValue(raw) {
  return /^\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : cnNumber(raw);
}

// Parse a single Arabic/Chinese magnitude term at offset `pos` in `text`.
// Returns { value, unitScale, isDecimal, end, skip } or null (`skip` means a
// valid numeral run followed by "分之", so caller should jump past it).
function matchMagnitudeTerm(text, pos, requireMagChar) {
  const slice = text.slice(pos);
  // 1) Arabic number + Chinese unit chain (e.g. "100万", "1.5万亿", "2千", "2百", "5千万").
  const arM = /^(\d+(?:\.\d+)?)[ \t]*([十百千万亿]+)/.exec(slice);
  if (arM && /[百千万亿]/.test(arM[2])) {
    if (/^\s*分\s*之/.test(slice.slice(arM[0].length))) {
      return { skip: true, end: pos + arM[0].length };
    }
    const mult = cnScaleMultiplier(arM[2]);
    if (mult != null) {
      return {
        value: round(Number(arM[1]) * mult),
        unitScale: mult,
        isDecimal: arM[1].includes('.'),
        end: pos + arM[0].length,
      };
    }
  }
  // 2) Pure-Chinese decimal + unit chain (e.g. "一点五亿", "三点二万").
  const cdM = /^([零〇一二两三四五六七八九十百千万亿]+点[零〇一二两三四五六七八九]+)[ \t]*([十百千万亿]+)/.exec(slice);
  if (cdM && /[百千万亿]/.test(cdM[2])) {
    if (/^\s*分\s*之/.test(slice.slice(cdM[0].length))) {
      return { skip: true, end: pos + cdM[0].length };
    }
    const base = cnNumber(cdM[1]);
    const mult = cnScaleMultiplier(cdM[2]);
    if (base != null && mult != null) {
      return {
        value: round(base * mult),
        unitScale: mult,
        isDecimal: true,
        end: pos + cdM[0].length,
      };
    }
  }
  // 3) Pure-Chinese integer magnitude (e.g. "一百万", "一亿五千万", "三万五千", "两千").
  // Leading digit/十 prevents idioms like "千万别" / "万一" / "百般" from matching.
  const cnM = /^([零〇一二两三四五六七八九十][零〇一二两三四五六七八九十百千万亿]*)/.exec(slice);
  if (cnM) {
    const raw = cnM[1];
    if (/^\s*分\s*之/.test(slice.slice(raw.length))) {
      return { skip: true, end: pos + raw.length };
    }
    const hasTopMag = /[千万亿]/.test(raw);
    const hasAnyMag = /[百千万亿]/.test(raw);
    if (hasTopMag || (!requireMagChar && hasAnyMag)) {
      const val = cnNumber(raw);
      if (val != null) {
        const tailUnits = /[十百千万亿]+$/.exec(raw);
        const unitScale = tailUnits ? (cnScaleMultiplier(tailUnits[0]) || 1) : 1;
        return { value: val, unitScale, isDecimal: false, end: pos + raw.length };
      }
    }
  }
  return null;
}

// Replace Arabic/Chinese magnitude runs (including compound "1亿5千万", "1万2千",
// "2亿3000万") with spaces and collect their exact numeric values.
function extractCnMagnitudes(text) {
  const values = [];
  let out = '';
  let i = 0;
  while (i < text.length) {
    // Do not start a term inside the middle of a longer numeric/Chinese run.
    const prev = i > 0 ? text[i - 1] : '';
    const midArabic = /\d/.test(prev) || (prev === '.' && i > 1 && /\d/.test(text[i - 2]));
    const midCn = /[零〇一二两三四五六七八九十]/.test(prev);
    const term = (!midArabic && !midCn) ? matchMagnitudeTerm(text, i, true) : null;
    if (!term) {
      out += text[i];
      i += 1;
      continue;
    }
    if (term.skip) {
      out += text.slice(i, term.end);
      i = term.end;
      continue;
    }
    let total = term.value;
    let prevScale = term.unitScale;
    let allowMore = !term.isDecimal;
    let end = term.end;
    while (allowMore && end < text.length) {
      const next = matchMagnitudeTerm(text, end, false);
      if (!next || next.skip || next.value >= prevScale) break;
      total += next.value;
      prevScale = next.unitScale;
      allowMore = !next.isDecimal;
      end = next.end;
    }
    values.push(String(round(total)));
    out += ' ';
    i = end;
  }
  return { text: out, values };
}

// Extract spelled-out English word numbers (including multi-word scales such as
// "one hundred thousand", "a million", "twenty-five", and "fifty percent").
function extractEnWordNumbers(text) {
  const values = [];
  const percents = [];
  const tokens = [...text.matchAll(/[A-Za-z]+|\d+(?:\.\d+)?|[-]|[^\sA-Za-z0-9-]+/g)].map((m) => ({
    raw: m[0],
    lower: m[0].toLowerCase(),
    start: m.index,
    end: m.index + m[0].length,
  }));

  const isEnSmall = (w) => w in EN_SMALL;
  const isEnScale = (w) => w in EN_SCALE;
  const isTens = (w) => ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'].includes(w);
  const isOnes1to9 = (w) => ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'].includes(w);

  const isPercentAt = (idx) => {
    if (idx >= tokens.length) return 0;
    const t0 = tokens[idx];
    if (t0.raw === '%' || t0.raw === '％' || t0.lower === 'percent' || t0.lower === 'pct') return 1;
    if (t0.lower === 'per' && idx + 1 < tokens.length && tokens[idx + 1].lower === 'cent') return 2;
    return 0;
  };

  let i = 0;
  while (i < tokens.length) {
    const tk = tokens[i];
    // Handle "a/an <scale>" (e.g. "a million", "a billion", "a hundred").
    const isArticleScale = (tk.lower === 'a' || tk.lower === 'an')
      && i + 1 < tokens.length && isEnScale(tokens[i + 1].lower);
    if (tk.lower === 'dozen') {
      values.push('12');
      i += 1;
      continue;
    }
    if (!isArticleScale && !isEnSmall(tk.lower) && !isEnScale(tk.lower)) {
      i += 1;
      continue;
    }

    let j = i;
    let total = 0;
    let current = 0;
    let prevKind = null; // 'article' | 'small' | 'tens' | 'hundred' | 'bigscale'
    let lastBigScale = Infinity;
    let wordCount = 0;

    while (j < tokens.length) {
      const cur = tokens[j];
      const w = cur.lower;
      // Allow single hyphen between tens and ones (e.g. "twenty-five").
      if (w === '-' && j + 1 < tokens.length && prevKind === 'tens' && isOnes1to9(tokens[j + 1].lower)
          && cur.start === tokens[j - 1].end && tokens[j + 1].start === cur.end) {
        j += 1;
        continue;
      }
      // Allow "and" only when followed by a smaller number word after a scale word.
      if (w === 'and' && (prevKind === 'hundred' || prevKind === 'bigscale') && j + 1 < tokens.length
          && (isEnSmall(tokens[j + 1].lower) || isEnScale(tokens[j + 1].lower))) {
        j += 1;
        continue;
      }
      if (wordCount === 0 && (w === 'a' || w === 'an') && j + 1 < tokens.length && isEnScale(tokens[j + 1].lower)) {
        current = 1;
        prevKind = 'article';
        wordCount += 1;
        j += 1;
        continue;
      }
      if (isEnSmall(w)) {
        const val = EN_SMALL[w];
        if (wordCount === 0) {
          current = val;
        } else if (prevKind === 'tens' && isOnes1to9(w)) {
          current += val;
        } else if (prevKind === 'hundred' || prevKind === 'bigscale') {
          current += val;
        } else {
          break; // separate adjacent number words (e.g. "two three")
        }
        prevKind = isTens(w) ? 'tens' : 'small';
        wordCount += 1;
        j += 1;
        continue;
      }
      if (w === 'hundred') {
        if (wordCount > 0 && prevKind === 'hundred') break;
        current = (current || 1) * 100;
        prevKind = 'hundred';
        wordCount += 1;
        j += 1;
        continue;
      }
      if (isEnScale(w)) {
        const scale = EN_SCALE[w];
        if (scale >= lastBigScale && current === 0) break;
        total += (current || 1) * scale;
        current = 0;
        lastBigScale = scale;
        prevKind = 'bigscale';
        wordCount += 1;
        j += 1;
        continue;
      }
      break;
    }

    const startChar = tokens[i].start;
    const endChar = tokens[j - 1].end;
    const before = text.slice(Math.max(0, startChar - 14), startChar);
    const after = text.slice(endChar, endChar + 10);
    // Keep existing pronoun guard for standalone "one" ("no one", "one of").
    if (wordCount === 1 && tk.lower === 'one'
        && (/\b(no|any|every|some|each)\s+$/i.test(before) || /^\s+of\b/i.test(after))) {
      i = j;
      continue;
    }
    const finalVal = round(total + current);
    const pctLen = isPercentAt(j);
    if (pctLen > 0) {
      percents.push(String(finalVal) + '%');
      i = j + pctLen;
    } else {
      values.push(String(finalVal));
      i = j;
    }
  }
  return { values, percents };
}

// Spelled-out Italian / French / German spoken numerals (BEL-562 spoken numeral zero-drop guard).
// Consumes matched spans in descending magnitude order (millions -> compound thousands ->
// standalone mille/tausend -> compound hundreds) so phrases like "quatre mille" never double-count.
const IT_WORD_NUM = {
  un: 1, uno: 1, una: 1, due: 2, tre: 3, quattro: 4, cinque: 5, sei: 6, sette: 7, otto: 8, nove: 9,
  dieci: 10, undici: 11, dodici: 12, tredici: 13, quattordici: 14, quindici: 15, sedici: 16,
  diciassette: 17, diciotto: 18, diciannove: 19, venti: 20, venticinque: 25, trenta: 30,
  quaranta: 40, cinquanta: 50, sessanta: 60, settanta: 70, ottanta: 80, novanta: 90,
  cento: 100, duecento: 200, trecento: 300, quattrocento: 400, cinquecento: 500,
  seicento: 600, settecento: 700, ottocento: 800, novecento: 900,
};
const FR_WORD_NUM = {
  un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8, neuf: 9,
  dix: 10, onze: 11, douze: 12, treize: 13, quatorze: 14, quinze: 15, seize: 16,
  vingt: 20, trente: 30, quarante: 40, cinquante: 50, soixante: 60, cent: 100,
  'deux cents': 200, 'deux cent': 200, 'trois cents': 300, 'trois cent': 300,
  'quatre cents': 400, 'quatre cent': 400, 'cinq cents': 500, 'cinq cent': 500,
};
const DE_WORD_NUM = {
  ein: 1, eine: 1, zwei: 2, drei: 3, vier: 4, fünf: 5, fuenf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9,
  zehn: 10, elf: 11, zwölf: 12, zwoelf: 12, fünfzehn: 15, fuenfzehn: 15,
  zwanzig: 20, dreißig: 30, dreissig: 30, vierzig: 40, fünfzig: 50, fuenfzig: 50,
  sechzig: 60, siebzig: 70, achtzig: 80, neunzig: 90, hundert: 100,
  zweihundert: 200, dreihundert: 300, vierhundert: 400, fünfhundert: 500, fuenfhundert: 500,
};

function extractEuWordNumbers(text) {
  const values = [];
  let t = String(text || '');

  // 1) Millions (IT / FR / DE)
  t = t.replace(/\b(un|uno|una|due|tre|quattro|cinque|sei|sette|otto|nove|dieci|venti|cinquanta|cento)\s+milion[ei]\b/gi, (_, p) => {
    const v = IT_WORD_NUM[p.toLowerCase()];
    if (v != null) { values.push(String(round(v * 1e6))); return ' '; }
    return _;
  });
  t = t.replace(/\b(un|une|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|vingt|cinquante|cent)[\s\-]+millions?\b/gi, (_, p) => {
    const v = FR_WORD_NUM[p.toLowerCase()];
    if (v != null) { values.push(String(round(v * 1e6))); return ' '; }
    return _;
  });
  t = t.replace(/\b(eine|zwei|drei|vier|fünf|fuenf|sechs|sieben|acht|neun|zehn|zwanzig|fünfzig|hundert)\s+million(?:en)?\b/gi, (_, p) => {
    const v = DE_WORD_NUM[p.toLowerCase()];
    if (v != null) { values.push(String(round(v * 1e6))); return ' '; }
    return _;
  });

  // 2) Compound thousands (IT "<prefix>mila", FR "<prefix> mille", DE "<prefix>tausend")
  t = t.replace(
    /\b(due|tre|quattro|cinque|sei|sette|otto|nove|dieci|undici|dodici|tredici|quattordici|quindici|sedici|diciassette|diciotto|diciannove|venti|venticinque|trenta|quaranta|cinquanta|sessanta|settanta|ottanta|novanta|cento|duecento|trecento|quattrocento|cinquecento|seicento|settecento|ottocento|novecento)mila\b/gi,
    (_, p) => {
      const v = IT_WORD_NUM[p.toLowerCase()];
      if (v != null) { values.push(String(round(v * 1000))); return ' '; }
      return _;
    }
  );
  t = t.replace(
    /\b(deux[\s\-]cents?|trois[\s\-]cents?|quatre[\s\-]cents?|cinq[\s\-]cents?|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|onze|douze|treize|quatorze|quinze|seize|vingt|trente|quarante|cinquante|soixante|cent)[\s\-]+mille\b/gi,
    (_, p) => {
      const key = p.toLowerCase().replace(/-/g, ' ').replace(/\s+/g, ' ');
      const v = FR_WORD_NUM[key];
      if (v != null) { values.push(String(round(v * 1000))); return ' '; }
      return _;
    }
  );
  t = t.replace(
    /\b(ein|zwei|drei|vier|fünf|fuenf|sechs|sieben|acht|neun|zehn|elf|zwölf|zwoelf|fünfzehn|fuenfzehn|zwanzig|dreißig|dreissig|vierzig|fünfzig|fuenfzig|sechzig|siebzig|achtzig|neunzig|hundert|zweihundert|dreihundert|vierhundert|fünfhundert|fuenfhundert)?tausend\b/gi,
    (_, p) => {
      const v = p ? DE_WORD_NUM[p.toLowerCase()] : 1;
      if (v != null) { values.push(String(round(v * 1000))); return ' '; }
      return _;
    }
  );

  // 3) Standalone IT/FR "mille" (= 1000)
  t = t.replace(/\bmille\b/gi, () => {
    values.push('1000');
    return ' ';
  });

  // 4) Compound hundreds (IT "<prefix>cento", FR "<prefix> cent(s)", DE "<prefix>hundert")
  t = t.replace(/\b(due|tre|quattro|cinque|sei|sette|otto|nove)cento\b/gi, (_, p) => {
    const v = IT_WORD_NUM[p.toLowerCase()];
    if (v != null) { values.push(String(round(v * 100))); return ' '; }
    return _;
  });
  t = t.replace(/\b(deux|trois|quatre|cinq|six|sept|huit|neuf)[\s\-]+cents?\b/gi, (_, p) => {
    const v = FR_WORD_NUM[p.toLowerCase()];
    if (v != null) { values.push(String(round(v * 100))); return ' '; }
    return _;
  });
  t = t.replace(/\b(ein|zwei|drei|vier|fünf|fuenf|sechs|sieben|acht|neun)hundert\b/gi, (_, p) => {
    const v = DE_WORD_NUM[p.toLowerCase()];
    if (v != null) { values.push(String(round(v * 100))); return ' '; }
    return _;
  });

  return { text: t, values };
}

// Every numeric value the text asserts. Ratios stay whole ("3:2") because 3 and
// 2 on their own are not numbers the translation has to repeat.
function extractNumbers(text) {
  const out = [];
  let t = String(text == null ? '' : text);

  // Fullwidth ASCII digits (０-９) and fullwidth thousands comma (，) in CJK/JA transcripts (BEL-562).
  t = t.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFF10 + 48))
    .replace(/(?<=\d)，(?=\d{3}\b)/g, ',');

  // Superscript digits and the unicode minus appear in science text.
  t = t.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (c) => '0123456789'['⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(c)])
    .replace(/[−–]/g, '-').replace(/⁻/g, '-').replace(/⁺/g, '+');

  const exponents = [];
  // Spoken / prose negative base-10 exponents (BEL-388):
  //   EN: "10 to the power of negative 12", "10 to the minus 12", "10 to the -12 power",
  //       "ten to the negative twelfth power", "10 raised to -12"
  //   ZH: "10的负12次方", "10 的负 12 次幂", "十的负十二次方", "10的-12次方"
  // Positive exponents ("10 to the 12th power") and plain ranges ("from 10 to -12 degrees")
  // are deliberately NOT matched so missing signs or non-exponents still fail honestly.
  t = t.replace(
    /\b(?:10|ten)\s+(?:raised\s+to\s+(?:the\s+)?(?:power\s+(?:of\s+)?)?|to\s+(?:the\s+(?:power\s+(?:of\s+)?)?|power\s+(?:of\s+)?))(?:negative\s+|minus\s+|-\s*)(\d+(?:st|nd|rd|th)?|[a-z]+(?:-[a-z]+)?)(?:\s+power)?\b/gi,
    (m, rawExp) => {
      const e = parseEnExponent(rawExp);
      if (!e) return m;
      exponents.push('10^-' + e);
      return ' ';
    }
  );
  t = t.replace(
    /(?:10|十)\s*的\s*(?:负|-)\s*(\d+|[零〇一二两三四五六七八九十百]+)\s*次[方幂]/g,
    (m, rawExp) => {
      const n = /^\d+$/.test(rawExp) ? Number(rawExp) : cnNumber(rawExp);
      if (n == null || n <= 0) return m;
      exponents.push('10^-' + n);
      return ' ';
    }
  );
  t = t.replace(/10\s*\^\s*[({]\s*-\s*(\d+)\s*[)}]/g, (m, e) => { exponents.push('10^-' + e); return ' '; });
  t = t.replace(/10\s*\^\s*-\s*(\d+)/g, (m, e) => { exponents.push('10^-' + e); return ' '; });
  // Bare "10-12" / "10−12" matches negative exponents unless it is a percentage
  // range like "10–20%" or "10–20.5%".
  t = t.replace(/10\s*-\s*(\d+)(?![\d]|\.\d|\s*[%％])/g, (m, e) => { exponents.push('10^-' + e); return ' '; });

  // Normalise composed fractions and mixed fractions to decimals.
  // Chinese fractions: 29又四分之三, 24有二分之一.
  t = t.replace(/(\d+)\s*又\s*([零〇一二两三四五六七八九十百]+)\s*分\s*之\s*([零〇一二两三四五六七八九十百]+)/g,
    (m, a, b, c) => { const d = cnNumber(b), e = cnNumber(c); return d && e ? ' ' + round(Number(a) + e / d) + ' ' : m; })
    .replace(/(\d+)\s*,\s*(\d+)\s*\/\s*(\d+)/g, (_, a, b, c) => ' ' + round(Number(a) + Number(b) / Number(c)) + ' ')
    .replace(/(\d+)\s+and\s+(?:a\s+)?half/gi, (_, a) => ' ' + round(Number(a) + 0.5) + ' ')
    .replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+and\s+(?:a\s+)?half\b/gi,
      (_, w) => ' ' + round(EN_ONES[w.toLowerCase()] + 0.5) + ' ')
    .replace(/(\d+)\s*有\s*([零〇一二两三四五六七八九十百]+)\s*分\s*之\s*([零〇一二两三四五六七八九十百]+)/g,
    (m, a, b, c) => { const d = cnNumber(b), e = cnNumber(c); return d && e ? ' ' + round(Number(a) + e / d) + ' ' : m; })
    .replace(/(\d+)\s*¾/g, (_, a) => ' ' + round(Number(a) + 0.75) + ' ')
    .replace(/(\d+)\s*½/g, (_, a) => ' ' + round(Number(a) + 0.5) + ' ')
    .replace(/(\d+)\s*¼/g, (_, a) => ' ' + round(Number(a) + 0.25) + ' ')
    .replace(/¾/g, ' 0.75 ').replace(/½/g, ' 0.5 ').replace(/¼/g, ' 0.25 ')
    .replace(/(\d+)\s*又\s*(\d+)\s*\/\s*(\d+)/g, (_, a, b, c) => ' ' + round(Number(a) + Number(b) / Number(c)) + ' ')
    .replace(/(\d+)\s+(\d+)\s*\/\s*(\d+)/g, (_, a, b, c) => ' ' + round(Number(a) + Number(b) / Number(c)) + ' ')
    .replace(/(\d+)\s*有\s*(\d+)\s*分\s*之\s*(\d+)/g, (_, a, b, c) => ' ' + round(Number(a) + Number(c) / Number(b)) + ' ');

  // Regnal numbers: 威廉一世 <-> William III.
  for (const m of String(text).matchAll(/([\u4e00-\u9fff]{1,6})([一二三四五六七八九十]{1,3})世(?!纪)/g)) {
    const v = cnNumber(m[2]);
    if (v != null) out.push(String(round(v)));
  }
  const roman = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10 };
  for (const m of String(text).matchAll(/\b([A-Z][a-z]+)\s+(I|II|III|IV|V|VI|VII|VIII|IX|X)\b/g)) out.push(String(roman[m[2]]));
  // BEL-542: CJK-adjacent Roman numerals (e.g., 《巴塞尔协议III》《巴塞尔协议II》《巴塞尔协议I》, 光合系统II)
  // prevent False-Fail retries on faithful EN->ZH translations of Basel III / Photosystem II.
  for (const m of String(text).matchAll(/([\u4e00-\u9fff])\s*(II|III|IV|VI|VII|VIII|IX|X)(?![A-Za-z])/g)) {
    out.push(String(roman[m[2]]));
  }
  for (const m of String(text).matchAll(/(?:协议|系统|阶段|期|代|型|级|版|卷|部|章|号|世)\s*(I|V)(?![A-Za-z])/g)) {
    out.push(String(roman[m[1]]));
  }

  // Ratios first, then remove them so their parts are not counted twice.
  const ratios = [];
  t = t.replace(/(\d+(?:\.\d+)?)\s*[:：]\s*(\d+(?:\.\d+)?)/g, (m, a, b) => {
    ratios.push(a + ':' + b);
    return ' ';
  });

  // Plain decimals, with thousands separators (EN/ZH/JA commas, IT/DE dots, FR NBSP/NNBSP/space).
  t = t.replace(/(?<=\d),(?=\d{3}\b)/g, '');
  t = t.replace(/(?<![vV.\d])(\d{1,3}(?:\.\d{3}){2,})(?![.\d])/g, (m) => m.replace(/\./g, ''));
  t = t.replace(/(?<![vV.\d])([1-9]\d{0,2})\.000(?![.\d])/g, '$1000');
  t = t.replace(/(?<![vV.\d])([1-9]\d{0,2})\.(\d{3})(?=\s*(?:€|EUR\b|euros?\b|Euro\b|CHF\b|Franken\b|Dollar\b|USD\b|Personen\b|persone\b))/g, '$1$2');
  t = t.replace(/(?<![.\d])([1-9]\d{0,2})((?:[\u00A0\u202F]\d{3})+)(?![.\d])/g, (m) => m.replace(/[\u00A0\u202F]/g, ''));
  t = t.replace(/(?<![.\d])([1-9]\d{0,2})((?: 000)+)(?![.\d])/g, (m) => m.replace(/ /g, ''));
  t = t.replace(/(?<![.\d])([1-9]\d{0,2}) (\d{3})(?=\s*(?:€|EUR\b|euros?\b|francs?\b|dollars?\b|USD\b|personnes?\b))/gi, '$1$2');

  // Percentages (BEL-540): normalize Arabic, English, and Chinese percentage forms
  // to "<value>%" so "50%" <-> "百分之五十" <-> "50 percent" <-> "fifty percent" match,
  // while "50%" vs "50倍" or "50%" vs "50" still fail honestly.
  const percents = [];
  const CN_OR_AR_NUM = '(\\d+(?:\\.\\d+)?|[零〇一二两三四五六七八九十百千万亿]+(?:点[零〇一二两三四五六七八九]+)?)';
  t = t.replace(
    new RegExp('百分之\\s*' + CN_OR_AR_NUM + '\\s*(?:[-~]|到|至)\\s*(?!百分之)' + CN_OR_AR_NUM, 'g'),
    (m, a, b) => {
      const va = parseCnOrArabicValue(a);
      const vb = parseCnOrArabicValue(b);
      if (va == null || vb == null) return m;
      percents.push(String(round(va)) + '%', String(round(vb)) + '%');
      return ' ';
    }
  );
  t = t.replace(
    new RegExp('百分之\\s*' + CN_OR_AR_NUM, 'g'),
    (m, a) => {
      const v = parseCnOrArabicValue(a);
      if (v == null) return m;
      percents.push(String(round(v)) + '%');
      return ' ';
    }
  );
  t = t.replace(
    /(\d+(?:\.\d+)?)\s*(?:[%％])?\s*(?:[-~]|\bto\b|至|到)\s*(\d+(?:\.\d+)?)\s*[%％]/gi,
    (m, a, b) => {
      percents.push(String(round(Number(a))) + '%', String(round(Number(b))) + '%');
      return ' ';
    }
  );
  t = t.replace(
    /(\d+(?:\.\d+)?)(?:\s*[%％]|\s+(?:per\s+cent|percent|pct)\b)/gi,
    (m, a) => {
      percents.push(String(round(Number(a))) + '%');
      return ' ';
    }
  );

  // English digits + scale word(s) (BEL-540): "1.5 billion", "2.5 million", "100 thousand".
  const scaled = [];
  t = t.replace(
    /\b(\d+(?:\.\d+)?)((?:[ \t\-]+(?:hundred|thousand|million|billion|trillion)\b)+)(\s*(?:[%％]|(?:per\s+cent|percent|pct)\b))?/gi,
    (m, num, scaleRun, pctSuffix) => {
      let val = Number(num);
      for (const sm of scaleRun.matchAll(/(hundred|thousand|million|billion|trillion)/gi)) {
        val *= EN_SCALE[sm[1].toLowerCase()];
      }
      if (pctSuffix) percents.push(String(round(val)) + '%');
      else scaled.push(String(round(val)));
      return ' ';
    }
  );

  // Arabic/Chinese magnitude runs (BEL-540): "100万美元", "1.5亿", "1.5万亿",
  // "1亿5千万", "一百万", "三万五千", "一点五亿".
  const magRes = extractCnMagnitudes(t);
  t = magRes.text;
  for (const v of magRes.values) scaled.push(v);

  // Bare Japanese currency magnitudes ("百円"=100, "千円"=1000, "万円"=10000).
  t = t.replace(/(?<![零〇一二两三四五六七八九十百千万亿\d])(百|千|万)\s*円/g, (_, u) => {
    scaled.push(String(CN_UNIT[u]));
    return ' 円';
  });

  // Spelled-out Italian / French / German spoken numerals (BEL-562).
  const euWords = extractEuWordNumbers(t);
  t = euWords.text;
  for (const v of euWords.values) scaled.push(v);

  for (const m of t.matchAll(/\d+(?:\.\d+)?/g)) out.push(m[0]);

  for (const r of ratios) out.push(r);
  for (const e of exponents) out.push(e);
  for (const p of percents) out.push(p);
  for (const s of scaled) out.push(s);

  // English number words (including compound phrases and "<word> percent").
  const enWords = extractEnWordNumbers(t);
  for (const v of enWords.values) out.push(v);
  for (const p of enWords.percents) out.push(p);

  // Chinese numerals, only when a measure word or unit follows, to keep 一些 and
  // 第一 out of the set.
  const cnRe = new RegExp('([零〇一二两三四五六七八九十百千万亿]{1,8})\\s*(?:' + MEASURES.join('|') + ')', 'g');
  for (const m of t.matchAll(cnRe)) {
    if (m[1] === '一') continue; // 一张 / 一个 = an indefinite article, not the number 1
    const v = cnNumber(m[1]);
    if (v != null) out.push(String(round(v)));
  }

  return [...new Set(out.map((x) => {
    if (x.includes(':') || x.includes('^')) return x;
    if (x.endsWith('%')) return String(round(Number(x.slice(0, -1)))) + '%';
    return String(round(Number(x)));
  }))];
}

function extractLatinTokens(text) {
  const out = new Set();
  for (const m of String(text == null ? '' : text).matchAll(/[A-Za-z][A-Za-z0-9'’.\-]*/g)) {
    if (m[0].length >= 2) out.add(m[0]);
  }
  return [...out];
}

// Capitalised tokens that are not sentence-initial and not a common word.
function extractProperish(text) {
  const out = new Set();
  const s = String(text == null ? '' : text);
  for (const m of s.matchAll(/[A-Za-z][A-Za-z0-9'’.\-]*/g)) {
    const w = m[0];
    const before = s.slice(0, m.index).replace(/\s+$/, '');
    if (w.length < 2) continue;
    if (/\d/.test(w)) { out.add(w); continue; }
    if (w === w.toUpperCase() && /^[A-Z]{2,6}$/.test(w)) { out.add(w); continue; }
    if (!/^[A-Z]/.test(w)) continue;
    if (STOP_CAP.has(w)) continue;
    if (!before || /[.!?:"“”]$/.test(before)) continue;
    out.add(w);
  }
  return [...out];
}

function hasToken(haystack, needle) {
  const n = String(needle);
  if (/^[\x00-\x7F\s]+$/.test(n)) {
    const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(^|[^A-Za-z0-9])' + esc + '($|[^A-Za-z0-9])', 'i').test(String(haystack));
  }
  return String(haystack).includes(n);
}

function isExactPowerOf10(ratio) {
  if (!Number.isFinite(ratio) || ratio < 10 - 1e-9) return 0;
  for (const p of [10, 100, 1000, 10000, 1e5, 1e6]) {
    if (Math.abs(ratio - p) / p < 1e-9) return p;
  }
  return 0;
}

// Detect factor-of-10 spoken numeral zero-drop / zero-inflation (e.g. 4,000 -> 400, 20,000 -> 2,000).
function detectNumeralZeroDrop(source, target) {
  const srcNums = extractNumbers(source);
  const tgtNums = extractNumbers(target);
  const srcSet = new Set(srcNums);
  const tgtSet = new Set(tgtNums);
  const missingNumbers = srcNums.filter((n) => !tgtSet.has(n));
  const plainNum = (x) => (/^\d+(?:\.\d+)?$/.test(x) ? Number(x) : null);
  const tgtPlain = tgtNums.map((s) => ({ raw: s, val: plainNum(s) })).filter((x) => x.val != null && x.val > 0);
  const drops = [];

  for (const rawExpected of missingNumbers) {
    const expVal = plainNum(rawExpected);
    if (expVal == null || expVal <= 0) continue;
    for (const obs of tgtPlain) {
      if (srcSet.has(obs.raw)) continue;
      const downFactor = isExactPowerOf10(expVal / obs.val);
      if (downFactor > 0) {
        drops.push({
          expected: rawExpected,
          observed: obs.raw,
          factor: downFactor,
          direction: 'zero_dropped',
        });
        break;
      }
      const upFactor = isExactPowerOf10(obs.val / expVal);
      if (upFactor > 0) {
        drops.push({
          expected: rawExpected,
          observed: obs.raw,
          factor: upFactor,
          direction: 'zero_inflated',
        });
        break;
      }
    }
  }

  return {
    hasZeroDrop: drops.length > 0,
    drops,
    missingNumbers,
    sourceNumbers: srcNums,
    targetNumbers: tgtNums,
  };
}

/**
 * @param {{source:string, translation:string, targetLang?:string, glossary?:Array<string|{term:string,accept?:string[]}>}} pair
 * @returns {{status:'ok'|'warn'|'fail', missingNumbers:string[], zeroDrops:Array<{expected:string,observed:string,factor:number,direction:string}>, missingTerms:string[], infoNames:string[], checked:{numbers:number, terms:number}}}
 */
function checkPair(pair) {
  const source = pair.source || '';
  const translation = pair.translation || '';
  const targetLang = pair.targetLang || '';
  const glossary = Array.isArray(pair.glossary) ? pair.glossary : [];

  const srcNums = extractNumbers(source);
  const tgtNums = new Set(extractNumbers(translation));
  let missingNumbers = srcNums.filter((n) => !tgtNums.has(n));
  const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  missingNumbers = missingNumbers.filter((n) => {
    const v = Number(n);
    if (!Number.isInteger(v) || v < 1 || v > 12) return true;
    if (!new RegExp('(^|[^0-9])' + v + '\\s*月').test(source)) return true;
    const m = MONTHS[v - 1];
    return !new RegExp('\\b' + m + '\\b|\\b' + m.slice(0, 3) + '\\b', 'i').test(translation);
  });

  // "a card" / "一张卡" / "one of" all assert the value 1 without a digit.
  const regnalSource = /[一二三四五六七八九十]{1,3}世(?!纪)/.test(source)
    || /\b[A-Z][a-z]+\s+(?:I|II|III|IV|V|VI|VII|VIII|IX|X)\b/.test(source);
  if (!regnalSource && missingNumbers.includes('1') && /(一个|一名|一项|一种|一张|一位|一条|\bone\b|\ba\b|\ban\b)/i.test(translation)) {
    missingNumbers = missingNumbers.filter((n) => n !== '1');
  }

  let missingTerms = [];
  let checkedTerms = 0;

  // Latin tokens in a non-Latin source are names, brands or codes: the
  // translation is expected to carry them through.
  const cjk = (source.match(/[\u4e00-\u9fff]/g) || []).length;
  const latinLetters = (source.match(/[A-Za-z]/g) || []).length;
  const sourceIsLatin = cjk === 0;
  // Mixed-language (code-switch) sources put ordinary English words next to
  // Chinese; those get translated, so only a mostly-Chinese source is checked for
  // Latin tokens that must survive.
  const mostlyCjk = cjk > 0 && cjk / (cjk + latinLetters) > 0.6;
  if (!sourceIsLatin && mostlyCjk) {
    const latin = extractLatinTokens(source);
    const DELIM = /[\s（(「“\"',.;:!?、，。；：！？）)」”]/;
    const keep = [];
    for (const m of source.matchAll(/[A-Za-z][A-Za-z0-9'’.\-]*/g)) {
      if (m[0].length < 2) continue;
      const prev = m.index === 0 ? '' : source[m.index - 1];
      const next = source[m.index + m[0].length] || '';
      const isolated = (!prev || DELIM.test(prev)) && (!next || DELIM.test(next));
      if (isolated || /[A-Z0-9]/.test(m[0])) keep.push(m[0]);
    }
    const checked = [...new Set(keep)];
    checkedTerms += checked.length;
    missingTerms = missingTerms.concat(checked.filter((t) => !hasToken(translation, t)));
  }

  for (const entry of glossary) {
    const term = typeof entry === 'string' ? entry : entry && entry.term;
    if (!term || !hasToken(source, term)) continue;
    checkedTerms += 1;
    const accept = (typeof entry === 'string' ? [term] : [term].concat(entry.accept || []));
    if (!accept.some((a) => hasToken(translation, a))) missingTerms.push(term);
  }

  // Latin that appears in a Chinese translation but nowhere in the source is a
  // fabricated name until proven otherwise.
  const fabricated = [];
  if (/[\u4e00-\u9fff]/.test(translation)) {
    for (const m of translation.matchAll(/[A-Za-z][A-Za-z0-9'’.\-]*/g)) {
      if (m[0].length < 3) continue;
      if (!hasToken(source, m[0])) fabricated.push(m[0]);
    }
  }

  let infoNames = [];
  if (sourceIsLatin && /[\u4e00-\u9fff]/.test(translation)) {
    infoNames = extractProperish(source).filter((t) => !hasToken(translation, t));
  }

  // Deduplicate while keeping order.
  missingTerms = [...new Set(missingTerms)];
  const status = missingNumbers.length ? 'fail' : missingTerms.length ? 'warn' : 'ok';
  if (fabricated.length && status === 'ok') {
    // do not change status here; surfaced separately below
  }
  const zeroDropCheck = missingNumbers.length ? detectNumeralZeroDrop(source, translation) : { drops: [] };

  return {
    status: status === 'ok' && fabricated.length ? 'warn' : status,
    missingNumbers,
    zeroDrops: zeroDropCheck.drops,
    missingTerms: missingTerms.concat(fabricated.length ? ['unexplained-latin:' + [...new Set(fabricated)].join(',')] : []),
    infoNames,
    checked: { numbers: srcNums.length, terms: checkedTerms },
  };
}

module.exports = { checkPair, extractNumbers, extractLatinTokens, extractProperish, cnNumber, detectNumeralZeroDrop };
