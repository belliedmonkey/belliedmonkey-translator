'use strict';
// eval/bench/lib/tts-roundtrip-metrics.js — BEL-551 Dual-WER TTS Round-Trip Scorer & CPU/RSS Profile Guard
//
// Splits TTS round-trip WER into two strictly separate metrics:
//   1. rawWer      — literal normalized word error rate (shows ASR surface noise)
//   2. semanticWer — strips verified ASR surface-formatting noise ONLY:
//                    * time notation: "3:45" / "3.45" / "345" (with am/pm or ref time) / "seven thirty" <-> "7:30"
//                    * month+day ordinal: "March 14th" <-> "March 14"
//                    * am/pm punctuation: "p.m." / "P. M." / "p m" <-> "pm"
//                    * thousands commas inside numbers/currency: "$1,280.50" <-> "$1280.50"
//                    * spoken currency/percent WHEN currency/percent word is actually spoken
//                    * year "2026" <-> "twenty twenty six"
//                  while HARD-CATCHING real TTS/frontend defects (NEVER masked):
//                    * missing "$" / "dollar(s)" / "cent(s)" when ref contains currency symbol
//                    * missing "%" / "percent" when ref contains percent sign
//                    * misread uppercase acronyms (e.g. "VAT" -> "via T", "SLA" -> "slay")
//                    * wrong/dropped digits
//
// Also enforces explicit CPU ISA stratification and native-vs-harness RSS separation so
// x86_64 AVX2 vs Apple AMX speeds and Python wrapper RSS vs native phys_footprint are never conflated.

const AsrScore = require(require('path').join(__dirname, '..', '..', 'baselines', 'asr', 'score.js'));

const MONTHS = '(?:january|february|march|april|may|june|july|august|september|october|november|december)';

const ONES = {
  zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

function parseSpokenUnder100(tokens, idx) {
  const t0 = tokens[idx];
  if (t0 in ONES) return { value: ONES[t0], consumed: 1 };
  if (t0 in TENS) {
    let val = TENS[t0];
    let consumed = 1;
    if (idx + 1 < tokens.length && tokens[idx + 1] in ONES && ONES[tokens[idx + 1]] > 0 && ONES[tokens[idx + 1]] < 10) {
      val += ONES[tokens[idx + 1]];
      consumed = 2;
    }
    return { value: val, consumed };
  }
  return null;
}

function parseSpokenInteger(tokens, startIdx) {
  let i = startIdx;
  let total = 0;
  let chunk = 0;
  let sawAny = false;
  while (i < tokens.length) {
    const w = tokens[i];
    if (w === 'and' && sawAny) {
      const peek = parseSpokenUnder100(tokens, i + 1);
      if (peek) { i += 1; continue; }
      break;
    }
    const u = parseSpokenUnder100(tokens, i);
    if (u) {
      // Detect year pair like "twenty twenty six" -> 2026
      if (u.value >= 10 && u.value <= 29 && chunk === 0 && total === 0 && i + u.consumed < tokens.length) {
        const u2 = parseSpokenUnder100(tokens, i + u.consumed);
        if (u2 && u2.value >= 10 && u2.value <= 99) {
          return { value: u.value * 100 + u2.value, consumed: u.consumed + u2.consumed };
        }
      }
      chunk += u.value;
      i += u.consumed;
      sawAny = true;
      continue;
    }
    if (w === 'hundred' && (chunk > 0 || sawAny)) {
      chunk = (chunk || 1) * 100;
      i += 1;
      sawAny = true;
      continue;
    }
    if (w === 'thousand' && (chunk > 0 || sawAny)) {
      total += (chunk || 1) * 1000;
      chunk = 0;
      i += 1;
      sawAny = true;
      continue;
    }
    if (w === 'million' && (chunk > 0 || sawAny)) {
      total += (chunk || 1) * 1e6;
      chunk = 0;
      i += 1;
      sawAny = true;
      continue;
    }
    break;
  }
  if (!sawAny) return null;
  return { value: total + chunk, consumed: i - startIdx };
}

function foldLocale(str, locale = 'en-US') {
  const nfc = String(str == null ? '' : str).normalize('NFC');
  if (!locale) return nfc.toLowerCase();
  try {
    return nfc.toLocaleLowerCase(locale);
  } catch (_) {
    return nfc.toLowerCase();
  }
}

function rawWordTokens(str, locale = 'en-US') {
  const s = foldLocale(str, locale)
    .replace(/[\u2018\u2019']/g, "'")
    .replace(/[^\p{L}\p{N}'$%]+/gu, ' ')
    .replace(/([a-z0-9])'([a-z])/gi, '$1$2')
    .replace(/'/g, ' ')
    .trim();
  if (!s) return [];
  // Split standalone symbols like "$29.99" kept cleanly in semantic mode; raw keeps whitespace-split alnum words
  const clean = foldLocale(str, locale)
    .replace(/[\u2018\u2019']/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return clean ? clean.split(/\s+/) : [];
}

function extractSpokenNumberWordString(str) {
  let s = str;
  // Handle spoken "point <digits>" decimal words (e.g. "ninety nine point nine five" -> "99 point 9 5" -> "99.95")
  const DIGIT_WORD = { zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' };
  s = s.replace(/\bpoint\s+((?:(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)\b[\s-]*)+)/gi, (_, digits) => {
    const mapped = digits.toLowerCase().replace(/-/g, ' ').trim().split(/\s+/).map((w) => DIGIT_WORD[w]).join('');
    return `point ${mapped} `;
  });
  s = s.replace(/(\d)-(\d)/g, '$1 $2');
  // Convert "thirty three" -> "33", "twenty twenty six" -> "2026", "one thousand two hundred eighty" -> "1280"
  // Never start a match with "and" so "dollars and ninety-nine cents" parses "ninety-nine" cleanly!
  const NUM_W = '(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)';
  const numWordRe = new RegExp(`\\b${NUM_W}(?:[\\s-]+(?:and[\\s-]+)?${NUM_W})*\\b`, 'gi');
  s = s.replace(numWordRe, (match) => {
    const toks = match.toLowerCase().replace(/-/g, ' ').split(/\s+/).filter(Boolean);
    if (!toks.length) return match;
    if (toks.length === 1 && (toks[0] === 'and' || toks[0] === 'oh')) return match;
    const parsed = parseSpokenInteger(toks, 0);
    if (!parsed || parsed.consumed !== toks.length) return match;
    return String(parsed.value);
  });
  // Handle "33 point 3" or "99 point 95" -> "33.3" / "99.95"
  s = s.replace(/\b(\d+)\s+point\s+(\d+)\b/gi, (_, a, b) => `${a}.${b}`);
  // Handle "29 dollars and 99 cents" -> " currusd29.99 " (only if dollars/cents/$ marker present!)
  s = s.replace(/\b(\d+)\s+dollars?\s+(?:and\s+)?(\d{1,2})\s+cents?\b/gi, (_, d, c) => ` currusd${d}.${String(c).padStart(2, '0')} `);
  s = s.replace(/\b(\d+)\s+dollars?\b/gi, (_, d) => ` currusd${d}.00 `);
  // "$29.99" or "from$29.99" or "$1280.50" (always pad spaces so glued "from$" stays separate!)
  s = s.replace(/\$\s*(\d+)(?:\.(\d{1,2}))?\b/g, (_, d, c) => ` currusd${d}.${(c || '00').padEnd(2, '0')} `);
  // "19 percent" / "19 per cent" / "19%" -> " pctnum19 " (only when % or percent present!)
  s = s.replace(/(\d+(?:\.\d+)?)\s*(?:%|percent\b|per\s+cent\b)/gi, (_, n) => ` pctnum${Number(n)} `);
  return s;
}

function normalizeAsrSurfaceNoise(text, { locale = 'en-US' } = {}) {
  let s = foldLocale(text, locale);
  // 1. Normalize smart apostrophes/dashes and separate glued word+currency ("from$29.99" -> "from $29.99")
  s = s.replace(/[\u2018\u2019]/g, "'").replace(/[\u2013\u2014]/g, ' ');
  s = s.replace(/([a-z])\$/gi, '$1 $');
  // 2. Strip thousands commas inside numbers ("1,280.50" -> "1280.50")
  s = s.replace(/(\d),(\d{3})(?!\d)/g, '$1$2');
  s = s.replace(/(\d),(\d{3})(?!\d)/g, '$1$2');
  // 3. Normalize am/pm punctuation variants ("p.m.", "P. M.", "p m" -> "pm")
  s = s.replace(/\b([ap])\s*\.?\s*m\s*\.?(?=$|[\s,.;:?!])/gi, (_, ap) => `${ap.toLowerCase()}m`);
  // 4. Normalize times:
  //    - "3:45" / "3.45" / "345pm" -> "3:45" (with am/pm attached cleanly as "3:45 pm")
  s = s.replace(/\b(\d{1,2})[:.](\d{2})\s*(am|pm)\b/gi, (_, h, m, ap) => `time${h}${m} ${ap.toLowerCase()}`);
  s = s.replace(/\b([1-9]|1[0-2])([0-5]\d)\s*(am|pm)\b/gi, (_, h, m, ap) => `time${h}${m} ${ap.toLowerCase()}`);
  //    - bare time "7:30" / "7.30" or "seven thirty"
  s = s.replace(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g, (_, h, m) => `time${Number(h)}${m}`);
  s = s.replace(/\bat\s+(seven|eight|nine|ten|eleven|twelve|one|two|three|four|five|six)\s+(thirty|fifteen|forty[\s-]?five|oh\s+[a-z]+)\b/gi, (full, hh, mm) => {
    const hv = ONES[hh.toLowerCase()];
    const mToks = mm.toLowerCase().replace(/-/g, ' ').split(/\s+/).filter(Boolean);
    let mv = null;
    if (mToks[0] === 'oh' && mToks[1] in ONES) mv = ONES[mToks[1]];
    else {
      const p = parseSpokenUnder100(mToks, 0);
      if (p) mv = p.value;
    }
    return mv == null ? full : `at time${hv}${String(mv).padStart(2, '0')}`;
  });
  s = s.replace(/\bat\s+([1-9]|1[0-2])\.([0-5]\d)\b/gi, (_, h, m) => `at time${Number(h)}${m}`);
  // 5. Normalize Month + Day ordinal ("March 14th" -> "march 14", "March fourteenth" -> "march 14")
  const ORD_WORDS = { first:1,second:2,third:3,fourth:4,fifth:5,sixth:6,seventh:7,eighth:8,ninth:9,tenth:10,eleventh:11,twelfth:12,thirteenth:13,fourteenth:14,fifteenth:15,sixteenth:16,seventeenth:17,eighteenth:18,nineteenth:19,twentieth:20,thirtieth:30 };
  s = s.replace(new RegExp(`\\b(${MONTHS})\\s+(\\d{1,2})(?:st|nd|rd|th)\\b`, 'gi'), (_, mon, day) => `${mon.toLowerCase()} ${Number(day)}`);
  s = s.replace(new RegExp(`\\b(${MONTHS})\\s+(${Object.keys(ORD_WORDS).join('|')})\\b`, 'gi'), (_, mon, ord) => `${mon.toLowerCase()} ${ORD_WORDS[ord.toLowerCase()]}`);
  // 6. Collapse spelled-out uppercase acronyms with dots ("S.L.A." -> "sla") or spaces ("S L A" -> "sla")
  s = s.replace(/\b([a-z])\.([a-z])\.([a-z])\.([a-z])\.(?=$|[\s,.;:?!])/gi, '$1$2$3$4');
  s = s.replace(/\b([a-z])\.([a-z])\.([a-z])\.(?=$|[\s,.;:?!])/gi, '$1$2$3');
  s = s.replace(/\b([a-z])\.([a-z])\.(?=$|[\s,.;:?!])/gi, '$1$2');
  s = s.replace(/\b([a-z])\s+([a-z])\s+([a-z])\s+([a-z])\b(?=$|[\s,.;:?!])/gi, (m, a, b, c, d) => `${a}${b}${c}${d}`);
  s = s.replace(/\b([a-z])\s+([a-z])\s+([a-z])\b(?=$|[\s,.;:?!])/gi, (m, a, b, c) => (a === 'a' || a === 'i') ? m : `${a}${b}${c}`);
  // 7. Convert spoken numbers/currency/percent (preserves currency & percent markers strictly!)
  s = extractSpokenNumberWordString(s);
  // 8. Final punctuation strip (keeping "." only inside decimal digits or currusdXX.YY / pctnumXX.Y)
  s = s.replace(/\bhttp\s*(\d{3})\b/gi, 'http $1');
  s = s.replace(/[^\p{L}\p{N}.]+/gu, ' ');
  // Strip dots not bounded by digits on both sides
  s = s.replace(/(?<!\d)\.|\.(?!\d)/g, ' ');
  // Split glued "$29.99" leftovers or extra spaces
  return s.replace(/\s+/g, ' ').trim();
}

function semanticTokens(text, opts = {}) {
  const s = normalizeAsrSurfaceNoise(text, opts);
  return s ? s.split(/\s+/) : [];
}

function detectRealDefects(ref, hyp, opts = {}) {
  const refStr = String(ref == null ? '' : ref).normalize('NFC');
  const hypStr = String(hyp == null ? '' : hyp).normalize('NFC');
  const refSem = normalizeAsrSurfaceNoise(refStr, opts);
  const hypSem = normalizeAsrSurfaceNoise(hypStr, opts);
  const defects = [];

  // 1. Hard-check USD currency preservation ("$1,280.50" -> must emit "$" / "dollar" / "dollars")
  const refUsdMatches = [...refSem.matchAll(/\bcurrusd(\d+\.\d{2})\b/g)].map((m) => m[1]);
  const hypUsdSet = new Set([...hypSem.matchAll(/\bcurrusd(\d+\.\d{2})\b/g)].map((m) => m[1]));
  const hypHasAnyCurrencyMarker = /\$|\bdollars?\b|\bcents?\b|\bcurrusd\b/i.test(hypSem + ' ' + hypStr);
  let currencyIntact = true;
  for (const amt of refUsdMatches) {
    if (!hypUsdSet.has(amt)) {
      currencyIntact = false;
      defects.push({
        kind: 'missing_currency',
        expected: `$${amt}`,
        detail: hypHasAnyCurrencyMarker
          ? `currency amount mismatch for $${amt}`
          : `missing currency symbol/word for $${amt} (dropped $ / dollars)`,
      });
    }
  }

  // 2. Hard-check percentage preservation ("19%" -> must emit "%" / "percent")
  const refPctMatches = [...refSem.matchAll(/\bpctnum(\d+(?:\.\d+)?)\b/g)].map((m) => m[1]);
  const hypPctSet = new Set([...hypSem.matchAll(/\bpctnum(\d+(?:\.\d+)?)\b/g)].map((m) => m[1]));
  const hypHasAnyPctMarker = /%|\bpercent\b|\bper\s+cent\b|\bpctnum\b/i.test(hypSem + ' ' + hypStr);
  let percentIntact = true;
  for (const pct of refPctMatches) {
    if (!hypPctSet.has(pct)) {
      percentIntact = false;
      defects.push({
        kind: 'missing_percent',
        expected: `${pct}%`,
        detail: hypHasAnyPctMarker
          ? `percent value mismatch for ${pct}%`
          : `missing percent symbol/word for ${pct}% (dropped % / percent)`,
      });
    }
  }

  // 3. Hard-check uppercase acronyms (2-5 chars, e.g. VAT, SLA, HTTP, API, CPU, CI, PR)
  const acronyms = [...new Set((refStr.match(/\b[A-Z]{2,5}\b/g) || []))];
  const hypLowerSpaced = foldLocale(hypStr, opts.locale || 'en-US')
    .replace(/\b([a-z])\.([a-z])\.([a-z])\.([a-z])\./gi, '$1$2$3$4')
    .replace(/\b([a-z])\.([a-z])\.([a-z])\./gi, '$1$2$3')
    .replace(/\b([a-z])\.([a-z])\./gi, '$1$2')
    .replace(/[^\p{L}\p{N}]+/gu, ' ');
  const acronymDefects = [];
  for (const acr of acronyms) {
    const lower = acr.toLowerCase();
    // Accept intact token ("vat", "http404"), dotted/spaced letters ("v a t", "s l a")
    const spaced = lower.split('').join('\\s*');
    const re = new RegExp(`(?:^|\\s)${spaced}(?:\\s|\\d|$)`, 'i');
    if (!re.test(` ${hypLowerSpaced} `)) {
      acronymDefects.push(acr);
      defects.push({
        kind: 'acronym_misread',
        expected: acr,
        detail: `acronym ${acr} missing or distorted in round-trip transcript`,
      });
    }
  }

  return { defects, currencyIntact, percentIntact, acronymDefects };
}

function scoreTtsDualWer(ref, hyp, opts = {}) {
  const locale = opts.locale || 'en-US';
  const rRaw = rawWordTokens(ref, locale);
  const hRaw = rawWordTokens(hyp, locale);
  const rawErrors = rRaw.length ? AsrScore.levenshtein(rRaw, hRaw) : (hRaw.length ? hRaw.length : 0);
  const rawRate = rRaw.length ? rawErrors / rRaw.length : 0;

  const rSem = semanticTokens(ref, { locale });
  const hSem = semanticTokens(hyp, { locale });
  const semErrors = rSem.length ? AsrScore.levenshtein(rSem, hSem) : (hSem.length ? hSem.length : 0);
  const semRate = rSem.length ? semErrors / rSem.length : 0;

  const { defects, currencyIntact, percentIntact, acronymDefects } = detectRealDefects(ref, hyp, { locale });
  const noiseRemoved = Math.max(0, rawErrors - semErrors);
  const noiseOnlyDifference = rawErrors > 0 && semErrors === 0 && defects.length === 0;

  return {
    rawWer: {
      errors: rawErrors,
      length: rRaw.length,
      rate: Math.round(rawRate * 10000) / 10000,
      ratePct: Math.round(rawRate * 10000) / 100,
    },
    semanticWer: {
      errors: semErrors,
      length: rSem.length,
      rate: Math.round(semRate * 10000) / 10000,
      ratePct: Math.round(semRate * 10000) / 100,
    },
    surfaceNoiseErrorsRemoved: noiseRemoved,
    realDefects: defects,
    currencyIntact,
    percentIntact,
    acronymDefects,
    noiseOnlyDifference,
    refSemanticTokens: rSem,
    hypSemanticTokens: hSem,
  };
}

const VALID_HARNESS_RUNTIMES = new Set([
  'native-cpp',
  'native-c-ort',
  'native-rust',
  'python-torch',
  'python-ort',
  'python-wrapper',
  'node-wasm',
  'browser-wasm',
]);

function validateCpuBenchProfile(profile) {
  const errors = [];
  if (!profile || typeof profile !== 'object') return ['profile must be an object'];
  if (!profile.cpuIsa || typeof profile.cpuIsa !== 'string' || profile.cpuIsa.trim().length < 4) {
    errors.push('cpuIsa is required (e.g. "x86_64-avx2-fma", "arm64-apple-amx-neon", "wasm32-simd128")');
  }
  if (typeof profile.threads !== 'number' || !Number.isInteger(profile.threads) || profile.threads < 1) {
    errors.push('threads must be an integer >= 1');
  }
  if (!VALID_HARNESS_RUNTIMES.has(profile.harnessRuntime)) {
    errors.push(`invalid harnessRuntime "${profile.harnessRuntime}"`);
  }
  const isPythonOrWasmHarness = /^python-|^node-|^browser-/.test(String(profile.harnessRuntime || ''));
  for (const field of ['nativeRssMB', 'nativePhysFootprintMB', 'harnessRssMB']) {
    if (profile[field] != null && (typeof profile[field] !== 'number' || !Number.isFinite(profile[field]) || profile[field] < 0)) {
      errors.push(`${field} must be null or a finite number >= 0`);
    }
  }
  if (isPythonOrWasmHarness && profile.harnessRssMB == null) {
    errors.push(`${profile.harnessRuntime} runs must report harnessRssMB (never pass Python/Node RSS off as nativeRssMB)`);
  }
  if (!isPythonOrWasmHarness && profile.nativeRssMB == null && profile.nativePhysFootprintMB == null) {
    errors.push(`${profile.harnessRuntime} runs must report nativeRssMB and/or nativePhysFootprintMB`);
  }
  return errors;
}

module.exports = {
  normalizeAsrSurfaceNoise,
  semanticTokens,
  rawWordTokens,
  detectRealDefects,
  scoreTtsDualWer,
  validateCpuBenchProfile,
  VALID_HARNESS_RUNTIMES,
};
