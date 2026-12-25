// test/bel551-tts-dual-wer.test.js — BEL-551 dual-WER TTS round-trip scorer (raw vs semantic)
// and CPU ISA / native-vs-harness RSS separation unit & mutation tests.
'use strict';

const { describe, test, ok, eq } = require('./harness');
const {
  scoreTtsDualWer,
  normalizeAsrSurfaceNoise,
  validateCpuBenchProfile,
} = require('../eval/bench/lib/tts-roundtrip-metrics.js');

describe('BEL-551 — TTS Dual-WER (Raw vs Semantic) & Defect Hard-Catch', () => {
  test('strips Whisper surface-formatting noise (3:45 vs 3.45 / March 14th / pm vs p.m.) cleanly', () => {
    const ref = 'The invoice total was $1,280.50 including 19% VAT, due on March 14th at 3:45 p.m.';
    const hypWhisperNoise = 'The invoice total was $1280.50 including 19% VAT, due on March 14 at 3.45 pm.';
    const r = scoreTtsDualWer(ref, hypWhisperNoise);
    ok(r.rawWer.errors > 0, `expected rawWer > 0 for Whisper surface noise, got ${r.rawWer.errors}`);
    eq(r.semanticWer.errors, 0);
    eq(r.semanticWer.ratePct, 0);
    eq(r.currencyIntact, true);
    eq(r.percentIntact, true);
    eq(r.acronymDefects.length, 0);
    eq(r.realDefects.length, 0);
    eq(r.noiseOnlyDifference, true);
    ok(r.surfaceNoiseErrorsRemoved >= 3, `expected >=3 noise errors stripped, got ${r.surfaceNoiseErrorsRemoved}`);

    // erogol Phonon "345P. M" surface format variance
    const r2 = scoreTtsDualWer('Meet at 3:45 pm tomorrow.', 'Meet at 345 P. M tomorrow.');
    eq(r2.semanticWer.ratePct, 0);
    eq(r2.noiseOnlyDifference, true);

    // Track-S "seven thirty" vs Parakeet "7.30"
    const r3 = scoreTtsDualWer(
      'Let us meet by the north entrance at seven thirty, right after the keynote ends.',
      'Let us meet by the north entrance at 7.30, right after the keynote ends.'
    );
    ok(r3.rawWer.errors > 0, 'raw WER must retain 7.30 vs seven thirty');
    eq(r3.semanticWer.ratePct, 0);
    eq(r3.noiseOnlyDifference, true);
  });

  test('equates spoken currency/percent/year ONLY when currency/percent markers are genuinely present', () => {
    const ref = 'The annual plan dropped from $29.99 to $19.99 in 2026, saving 33.3% while keeping 99.95% uptime.';
    const hypSpoken = 'The annual plan dropped from twenty-nine dollars and ninety-nine cents to nineteen dollars and ninety-nine cents in twenty twenty-six, saving thirty-three point three percent while keeping ninety-nine point nine five percent uptime.';
    const r = scoreTtsDualWer(ref, hypSpoken);
    eq(r.currencyIntact, true);
    eq(r.percentIntact, true);
    eq(r.realDefects.length, 0);
    // Glued "from$29.99" emitted by Parakeet TDT 0.6B v3 must still match currency!
    const rGlued = scoreTtsDualWer(ref, 'The annual plan dropped from$29.99 to$19.99 in 2026, saving 33.3% while keeping 99.95% uptime.');
    eq(rGlued.currencyIntact, true);
    eq(rGlued.percentIntact, true);
    eq(rGlued.semanticWer.ratePct, 0);
  });

  test('HARD-CATCHES real TTS/TN defects: dropped $, dropped %, VAT -> via T, SLA -> slay', () => {
    // Darian erogol_wer.json defect: dropped $ and %
    const ref = 'The invoice total was $1,280.50 including 19% VAT, due on March 14 at 3:45 pm.';
    const hypDroppedSymbols = 'The invoice total was 1280.50 including 19 VAT, due on March 14 at 3:45 pm.';
    const rSym = scoreTtsDualWer(ref, hypDroppedSymbols);
    eq(rSym.currencyIntact, false);
    eq(rSym.percentIntact, false);
    ok(rSym.realDefects.some((d) => d.kind === 'missing_currency'), 'must catch dropped $');
    ok(rSym.realDefects.some((d) => d.kind === 'missing_percent'), 'must catch dropped %');
    ok(rSym.semanticWer.errors > 0, 'semantic WER must NOT erase dropped $ / %');
    eq(rSym.noiseOnlyDifference, false);

    // PiVo-1.4M defect: VAT -> via T
    const rVat = scoreTtsDualWer(ref, 'The invoice total was $1,280.50 including 19% via T, due on March 14 at 3:45 pm.');
    ok(rVat.acronymDefects.includes('VAT'), 'must catch VAT -> via T');
    ok(rVat.realDefects.some((d) => d.kind === 'acronym_misread' && d.expected === 'VAT'));
    ok(rVat.semanticWer.errors > 0, 'semantic WER must penalize via T');

    // BEL-551 Darian Clear live catch: SLA -> slay
    const rSla = scoreTtsDualWer(
      'Our enterprise SLA guarantees 99.95% uptime for $29.99 per month in 2026.',
      'Our enterprise slay guarantees 99.95% uptime for $29.99 per month in 2026.'
    );
    ok(rSla.acronymDefects.includes('SLA'), 'must catch SLA -> slay');
    ok(rSla.semanticWer.errors > 0);
    // Whereas dotted S.L.A. spoken properly passes
    const rSlaOk = scoreTtsDualWer(
      'Our enterprise SLA guarantees 99.95% uptime for $29.99 per month in 2026.',
      'Our enterprise S.L.A. guarantees 99.95% uptime for $29.99 per month in 2026.'
    );
    eq(rSlaOk.acronymDefects.length, 0);
    eq(rSlaOk.semanticWer.ratePct, 0);
  });

  test('supports Unicode NFC + locale-aware tr-TR folding without combining U+0307 leaks', () => {
    const folded = normalizeAsrSurfaceNoise('İstanbul', { locale: 'tr-TR' });
    eq(folded, 'istanbul');
    ok(!folded.includes('\u0307'), 'tr-TR folding must not leak combining dot above');
  });
});

describe('BEL-551 — CPU ISA Stratification & Native vs Harness RSS Guard', () => {
  test('accepts properly stratified native and python/wasm profiles', () => {
    eq(validateCpuBenchProfile({
      cpuIsa: 'arm64-apple-amx-neon',
      threads: 1,
      harnessRuntime: 'native-cpp',
      nativeRssMB: 4.08,
      nativePhysFootprintMB: 2.13,
      harnessRssMB: null,
    }).length, 0);

    eq(validateCpuBenchProfile({
      cpuIsa: 'x86_64-avx2-fma',
      threads: 1,
      harnessRuntime: 'python-torch',
      nativeRssMB: 4.8,
      nativePhysFootprintMB: null,
      harnessRssMB: 41.0,
    }).length, 0);

    eq(validateCpuBenchProfile({
      cpuIsa: 'wasm32-simd128',
      threads: 1,
      harnessRuntime: 'node-wasm',
      nativeRssMB: null,
      nativePhysFootprintMB: null,
      harnessRssMB: 91.1,
    }).length, 0);
  });

  test('rejects missing cpuIsa, conflated python RSS without harnessRssMB, and invalid runtime', () => {
    ok(validateCpuBenchProfile({
      threads: 1,
      harnessRuntime: 'native-cpp',
      nativeRssMB: 4.0,
    }).some((e) => e.includes('cpuIsa')));

    ok(validateCpuBenchProfile({
      cpuIsa: 'x86_64-avx2-fma',
      threads: 1,
      harnessRuntime: 'python-ort',
      nativeRssMB: 600,
    }).some((e) => e.includes('harnessRssMB')));

    ok(validateCpuBenchProfile({
      cpuIsa: 'arm64-apple-amx-neon',
      threads: 1,
      harnessRuntime: 'native-c-ort',
    }).some((e) => e.includes('nativeRssMB')));
  });
});
