#!/usr/bin/env node
'use strict';
// eval/bench/runners/web-subtitle.js — BM-Web Phase 2 Runner (BEL-384)
//
// Deterministic ($0, offline) benchmark exercising REAL production code:
//   - extension/content/translation-core.js (mergeSentences, createSubtitleEngine, createPager, WINDOW)
//   - extension/content/subtitle-adapter.js (createSubtitleUI, 250ms tick loop, pagesFor, renderOverlay)
//   - eval/bench/datasets/web-context-public-v1.json (CC BY-SA 4.0 multi-paragraph corpus + 3 timed tracks)
//   - test/layout/fixtures/ (45/45 real-site DOM layout fixture inventory check)
//
// Usage:
//   node eval/bench/runners/web-subtitle.js [--dry-run] [--out bench/results/web-v1.json]

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DATASET_PATH = path.join(ROOT, 'eval', 'bench', 'datasets', 'web-context-public-v1.json');
const DEFAULT_OUT = path.join(ROOT, 'bench', 'results', 'web-v1.json');

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

function loadDataset(datasetPath = DATASET_PATH) {
  return JSON.parse(fs.readFileSync(datasetPath, 'utf8'));
}

function verifyDataset(ds) {
  const errors = [];
  if (!ds || ds.schema !== 'belliedmonkey.bm-bench-web-dataset.v1') errors.push('invalid web dataset schema');
  if (!Array.isArray(ds.articles) || ds.articles.length === 0) errors.push('articles empty');
  if (!Array.isArray(ds.subtitleTracks) || ds.subtitleTracks.length === 0) errors.push('subtitleTracks empty');
  if (errors.length) return errors;

  if (ds.articleCount !== ds.articles.length) errors.push(`articleCount mismatch: ${ds.articleCount} vs ${ds.articles.length}`);
  const segCount = ds.articles.reduce((a, x) => a + (Array.isArray(x.segments) ? x.segments.length : 0), 0);
  if (ds.segmentCount !== segCount) errors.push(`segmentCount mismatch: ${ds.segmentCount} vs ${segCount}`);
  if (ds.subtitleTrackCount !== ds.subtitleTracks.length) errors.push('subtitleTrackCount mismatch');

  const actualSha = sha256(JSON.stringify({ articles: ds.articles, subtitleTracks: ds.subtitleTracks }));
  if (ds.itemsSha256 !== actualSha) errors.push(`itemsSha256 mismatch: expected ${ds.itemsSha256}, got ${actualSha}`);

  const seenArticles = new Set();
  for (const a of ds.articles) {
    if (!a.id || seenArticles.has(a.id)) errors.push(`duplicate/empty article id: ${a.id}`);
    seenArticles.add(a.id);
    if (sha256(a.fullParagraph) !== a.paragraphSha256) errors.push(`paragraphSha256 mismatch on ${a.id}`);
    if (!a.provenance || a.provenance.license !== 'CC BY-SA 4.0') errors.push(`invalid license on ${a.id}`);
    if (!Array.isArray(a.segments) || a.segments.length < 2) errors.push(`${a.id}: must have >= 2 segments`);
    for (const seg of a.segments || []) {
      if (sha256(seg.text) !== seg.sha256) errors.push(`segment sha256 mismatch on ${seg.id}`);
    }
  }
  for (const t of ds.subtitleTracks) {
    if (!t.id || !Array.isArray(t.cues) || t.cues.length === 0) errors.push(`invalid track ${t && t.id}`);
    if (!t.provenance || t.provenance.license !== 'CC BY-SA 4.0') errors.push(`invalid track license on ${t && t.id}`);
  }
  return errors;
}

// Deterministic character-width line wrapper matching CSS white-space:pre-wrap; overflow-wrap:anywhere; padding:0 10px
function charWidthPx(ch, fontPx) {
  if (ch === ' ' || ch === '\t') return fontPx * 0.30;
  if (/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch)) return fontPx * 1.0;
  if (/[A-Z0-9WM]/.test(ch)) return fontPx * 0.62;
  return fontPx * 0.52;
}

function measureWrappedLines(text, fontPx, boxWidthPx) {
  const s = String(text == null ? '' : text);
  if (!s) return 1;
  const innerW = Math.max(fontPx * 2, (Number(boxWidthPx) || 600) - 20);
  let totalLines = 0;
  for (const para of s.split('\n')) {
    if (!para) { totalLines += 1; continue; }
    // Tokenize preserving spaces so word wrapping matches browser layout
    const tokens = para.match(/(\s+|[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]|[^\s\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+)/g) || [para];
    let lines = 1;
    let curW = 0;
    for (const tok of tokens) {
      let tokW = 0;
      for (const ch of tok) tokW += charWidthPx(ch, fontPx);
      if (curW > 0 && curW + tokW > innerW) {
        lines += 1;
        curW = /^\s+$/.test(tok) ? 0 : tokW;
      } else {
        curW += tokW;
      }
      // overflow-wrap: anywhere breaks single super-long tokens
      while (curW > innerW) {
        lines += 1;
        curW -= innerW;
      }
    }
    totalLines += lines;
  }
  return Math.max(1, totalLines);
}

// Lightweight deterministic virtual clock for real setTimeout / setInterval / Date.now
function createVirtualClock(startMs = 1_000_000) {
  let now = startMs;
  let nextId = 1;
  const timers = new Map();

  const api = {
    get now() { return now; },
    DateNow() { return now; },
    setTimeout(fn, delay = 0) {
      const id = nextId++;
      timers.set(id, { id, fn, at: now + Math.max(0, Number(delay) || 0), interval: null });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    setInterval(fn, delay = 0) {
      const id = nextId++;
      const step = Math.max(1, Number(delay) || 1);
      timers.set(id, { id, fn, at: now + step, interval: step });
      return id;
    },
    clearInterval(id) { timers.delete(id); },
    async flushMicrotasks(rounds = 8) {
      for (let i = 0; i < rounds; i++) {
        await Promise.resolve();
      }
    },
    async advanceBy(ms) {
      const target = now + Math.max(0, ms);
      while (true) {
        let earliest = null;
        for (const t of timers.values()) {
          if (t.at <= target && (!earliest || t.at < earliest.at || (t.at === earliest.at && t.id < earliest.id))) {
            earliest = t;
          }
        }
        if (!earliest) break;
        now = earliest.at;
        if (earliest.interval != null) {
          earliest.at = now + earliest.interval;
        } else {
          timers.delete(earliest.id);
        }
        try { earliest.fn(); } catch (_) {}
        await api.flushMicrotasks(6);
      }
      now = target;
      await api.flushMicrotasks(6);
    },
    clearAll() { timers.clear(); },
  };
  return api;
}

function createFakeElement(tag, doc) {
  const el = {
    tagName: String(tag || 'DIV').toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    style: {},
    attrs: {},
    children: [],
    parentNode: null,
    onclick: null,
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k] || null; },
    appendChild(child) {
      if (child.parentNode && child.parentNode.children) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    remove() {
      if (this.parentNode && this.parentNode.children) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
    },
    querySelector(sel) {
      const wantClass = sel.startsWith('.') ? sel.slice(1) : null;
      const walk = (node) => {
        for (const c of node.children || []) {
          if (wantClass && c.className === wantClass) return c;
          const sub = walk(c);
          if (sub) return sub;
        }
        return null;
      };
      return walk(this);
    },
    contains(other) {
      if (other === this) return true;
      for (const c of this.children) if (c.contains && c.contains(other)) return true;
      return false;
    },
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect() { return { top: 600, bottom: 640, left: 700, right: 780, width: 80, height: 40 }; },
    get scrollHeight() {
      const fp = parseFloat(this.style.fontSize) || 18;
      const lh = Math.round(fp * (parseFloat(this.style.lineHeight) || 1.3));
      const w = parseFloat(this.style.width) || 600;
      return measureWrappedLines(this.textContent, fp, w) * lh;
    },
  };
  return el;
}

function createFakeDocument() {
  const doc = {
    title: 'BM-Web Simulation',
    body: null,
    documentElement: null,
    createElement(tag) { return createFakeElement(tag, doc); },
    getElementById(id) {
      const walk = (node) => {
        if (!node) return null;
        if (node.id === id) return node;
        for (const c of node.children || []) {
          const hit = walk(c);
          if (hit) return hit;
        }
        return null;
      };
      return walk(doc.body);
    },
    addEventListener() {},
    removeEventListener() {},
  };
  doc.body = createFakeElement('body', doc);
  doc.documentElement = doc.body;
  return doc;
}

// Load real production translation-core.js + subtitle-adapter.js in an isolated VM
function loadProductionSubtitleModules(rootDir, clock, documentObj) {
  const RealDate = Date;
  const FakeDate = function (...args) {
    if (args.length === 0) return new RealDate(clock.DateNow());
    return new RealDate(...args);
  };
  FakeDate.now = () => clock.DateNow();
  FakeDate.UTC = RealDate.UTC;
  FakeDate.parse = RealDate.parse;
  FakeDate.prototype = RealDate.prototype;

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    MT_PALETTE: {
      overlayRowBg: 'rgba(18,18,18,0.82)',
      overlayChipRadius: '6px',
      overlayEnText: '#ffffff',
      ytTextColor: '#fde68a',
      overlayFailText: '#fca5a5',
      overlayPendingText: '#d4d4d8',
      overlayControlRadius: '999px',
      roundBtnCss: () => 'background:#333;color:#fff;',
    },
    MT_I18N_MESSAGES: {},
    open() {},
    matchMedia() { return { matches: false }; },
  };
  const ctx = {
    console,
    Date: FakeDate,
    Math,
    Promise,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    RegExp,
    Error,
    setTimeout: (fn, d) => clock.setTimeout(fn, d),
    clearTimeout: (id) => clock.clearTimeout(id),
    setInterval: (fn, d) => clock.setInterval(fn, d),
    clearInterval: (id) => clock.clearInterval(id),
    document: documentObj,
    window: win,
    navigator: { maxTouchPoints: 0, userAgent: 'BM-Web-Sim' },
    TranslationAPI: { resolveProvider: (p) => p || 'deepseek' },
    chrome: {
      runtime: { getURL: (p) => 'chrome-extension://sim/' + p },
      storage: { local: { get() {} }, onChanged: { addListener() {} } },
    },
  };
  win.document = documentObj;
  vm.createContext(ctx);
  for (const rel of ['extension/content/translation-core.js', 'extension/content/subtitle-adapter.js']) {
    const abs = path.join(rootDir, rel);
    vm.runInContext(fs.readFileSync(abs, 'utf8'), ctx, { filename: rel });
  }
  return { TranslationCore: ctx.TranslationCore, SubtitleAdapter: ctx.SubtitleAdapter };
}

// Deterministic offline pseudo-Chinese translation preserving proportional length & numbers (for line-budget & latency simulation)
function syntheticOfflineTranslation(text) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  const nums = (String(text || '').match(/\d+(?:[.,:/-]\d+)?%?/g) || []);
  const targetChars = Math.max(6, Math.round(words.length * 1.45));
  const stem = '译文内容测试基准段落术语对齐显示效果核验';
  let body = '';
  while (body.length < targetChars) body += stem;
  body = body.slice(0, targetChars);
  if (nums.length) body = body + '（' + nums.slice(0, 3).join('、') + '）';
  return body + '。';
}

async function simulateTrack(rootDir, track, { latencyMs, viewport }) {
  const clock = createVirtualClock(1_000_000);
  const doc = createFakeDocument();
  const { TranslationCore, SubtitleAdapter } = loadProductionSubtitleModules(rootDir, clock, doc);

  const expectedMerged = TranslationCore.mergeSentences(track.cues);
  const faultByText = new Map();
  for (const f of track.faults || []) {
    const target = expectedMerged[f.sentenceIndex];
    if (target) faultByText.set(target.text, { ...f, seenCount: 0 });
  }

  let playheadMs = 0;
  let apiCalls = 0;
  let sameLangApiCalls = 0;
  let transientRetryRecovered = false;
  let starvationRequests = 0;
  const activeEntryHits = [];
  const activeTickHits = [];
  const seenSentenceEntries = new Set();
  const renderedLineChecks = [];
  let silentDrops = 0;
  let postSeekRecoveryMs = null;
  let pendingSeekAt = null;
  let seekTriggered = false;

  const ui = SubtitleAdapter.createSubtitleUI({
    ids: {
      overlay: 'mt-yt-overlay',
      orig: 'mt-yt-orig',
      trans: 'mt-yt-trans',
      btn: 'mt-yt-btn',
      menu: 'mt-yt-menu',
      meas: 'mt-yt-meas',
    },
    hasMedia: () => true,
    mediaKey: () => track.id,
    getCurrentTime: () => playheadMs,
    isPlaying: () => true,
    acquire: async () => track.cues.map((c) => ({ ...c })),
    placeOverlay: () => true,
    fontPx: () => viewport.fontPx,
    textWidth: () => viewport.widthPx,
    labels: { btnTitle: '译', subOn: '开启字幕', subOff: '关闭字幕' },
    showButton: () => false,
    translate: (text) => {
      apiCalls += 1;
      if (TranslationCore.isAlreadyTargetLanguage(text, track.targetLang)) {
        sameLangApiCalls += 1;
      }
      const fault = faultByText.get(text);
      return new Promise((resolve, reject) => {
        clock.setTimeout(() => {
          if (fault) {
            fault.seenCount += 1;
            if (fault.kind === 'transient-http-500-once' && fault.seenCount === 1) {
              const e = new Error('simulated HTTP 500');
              e.status = 500;
              e.code = 'http';
              reject(e);
              return;
            }
            if (fault.kind === 'transient-http-500-once' && fault.seenCount >= 2) {
              transientRetryRecovered = true;
            }
            if (fault.kind === 'empty-body-starvation') {
              starvationRequests += 1;
              resolve(''); // Empty output -> UX-12 must enter visible error state, never silent drop
              return;
            }
          }
          resolve(syntheticOfflineTranslation(text));
        }, latencyMs);
      });
    },
  });

  ui.init({ targetLang: track.targetLang, provider: 'deepseek' });
  ui.setActive(true);

  const TICK = 250;
  // Let initial acquire + first pump settle at t=0
  await clock.advanceBy(TICK);

  let steps = 0;
  const maxSteps = Math.ceil((track.durationMs + 4000) / TICK);
  while (playheadMs <= track.durationMs && steps < maxSteps) {
    steps += 1;
    // Check scripted seek jump
    if (!seekTriggered && track.seekEvents && track.seekEvents.length) {
      const se = track.seekEvents[0];
      if (playheadMs >= se.atPlayheadMs) {
        seekTriggered = true;
        playheadMs = se.seekToMs;
        pendingSeekAt = clock.now;
      }
    }

    await clock.advanceBy(TICK);

    const ov = doc.getElementById('mt-yt-overlay');
    const origEl = ov ? ov.querySelector('.mt-yt-orig') : null;
    const transEl = ov ? ov.querySelector('.mt-yt-trans') : null;
    const items = (ui.engine && ui.engine.items) || [];

    // Locate currently active merged sentence (same rule as engine.activeAt)
    let activeSent = null;
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].start <= playheadMs) {
        let until = items[i].end;
        const next = items[i + 1];
        if (next && next.start < until) until = Math.max(items[i].end, next.start);
        if (playheadMs < until) activeSent = items[i];
        break;
      }
    }

    if (activeSent) {
      const isSameLang = TranslationCore.isAlreadyTargetLanguage(activeSent.text, track.targetLang);
      const fault = faultByText.get(activeSent.text);
      const isStarved = fault && fault.kind === 'empty-body-starvation';

      if (!isSameLang && !isStarved) {
        const ready = Boolean(activeSent.tr);
        const steady = playheadMs >= 2000;
        activeTickHits.push({ playheadMs, steady, ready });
        if (!seenSentenceEntries.has(activeSent.start)) {
          seenSentenceEntries.add(activeSent.start);
          activeEntryHits.push({ playheadMs, steady, ready });
        }
        if (pendingSeekAt != null && ready && postSeekRecoveryMs == null) {
          postSeekRecoveryMs = clock.now - pendingSeekAt;
        }
      }

      // Line-budget check on every actually rendered original and translated line (UX-09: max 1 line per lang)
      if (origEl && origEl.textContent) {
        const lines = measureWrappedLines(origEl.textContent, viewport.fontPx, viewport.widthPx);
        renderedLineChecks.push({ kind: 'orig', lines, textLen: origEl.textContent.length });
      }
      if (transEl && transEl.textContent && activeSent.tr) {
        const trFp = Math.round(viewport.fontPx * 0.95);
        const lines = measureWrappedLines(transEl.textContent, trFp, viewport.widthPx);
        renderedLineChecks.push({ kind: 'trans', lines, textLen: transEl.textContent.length });
      }

      // UX-12 zero silent drop check for starved / non-skipped items once past grace period
      if (!isSameLang && playheadMs - activeSent.start > 900) {
        const shownTrans = transEl ? String(transEl.textContent || '').trim() : '';
        if (!activeSent.tr && !shownTrans) {
          silentDrops += 1;
        }
      }
    }

    playheadMs += TICK;
  }

  // Final post-playback audit of all merged sentences
  const finalItems = (ui.engine && ui.engine.items) || [];
  if (!finalItems.length) {
    throw new Error(`Simulation failed: engine.items remained empty for track ${track.id}`);
  }
  let sameLangSkippedCount = 0;
  let starvationVisibleErrorCount = 0;
  for (const s of finalItems) {
    const isSameLang = TranslationCore.isAlreadyTargetLanguage(s.text, track.targetLang);
    const fault = faultByText.get(s.text);
    const isStarved = fault && fault.kind === 'empty-body-starvation';
    if (isSameLang) {
      if (s._done && !s.tr) sameLangSkippedCount += 1;
    } else if (isStarved) {
      if (s._err && !s.tr) starvationVisibleErrorCount += 1;
      else silentDrops += 1;
    } else if (!s.tr && !s._err) {
      // Only check sentences that entered playback window (in seek track, skipped middle cues never entered window)
      if (seenSentenceEntries.has(s.start)) silentDrops += 1;
    }
  }

  ui.setActive(false);
  clock.clearAll();

  const pct = (num, den) => (den > 0 ? Math.round((num / den) * 10000) / 100 : 100);
  const steadyEntries = activeEntryHits.filter((x) => x.steady);
  const steadyTicks = activeTickHits.filter((x) => x.steady);
  const overflows = renderedLineChecks.filter((c) => c.lines > 1).length;
  const maxLines = renderedLineChecks.reduce((m, c) => Math.max(m, c.lines), 0);

  return {
    trackId: track.id,
    scenario: track.scenario,
    viewportId: viewport.id,
    viewportWidthPx: viewport.widthPx,
    fontPx: viewport.fontPx,
    simulatedLatencyMs: latencyMs,
    rawCueCount: track.cues.length,
    mergedSentenceCount: finalItems.length,
    apiCalls,
    entryHitsTotal: activeEntryHits.filter((x) => x.ready).length,
    entryCountTotal: activeEntryHits.length,
    preTranslationHitRateOnEntryPct: pct(activeEntryHits.filter((x) => x.ready).length, activeEntryHits.length),
    steadyStateEntryHitRatePct: pct(steadyEntries.filter((x) => x.ready).length, steadyEntries.length),
    activeTickHitRatePct: pct(activeTickHits.filter((x) => x.ready).length, activeTickHits.length),
    steadyStateTickHitRatePct: pct(steadyTicks.filter((x) => x.ready).length, steadyTicks.length),
    postSeekRecoveryMs,
    sameLanguageSkippedCount: sameLangSkippedCount,
    sameLanguageApiCalls: sameLangApiCalls,
    transientRetryRecovered: (track.faults || []).some((f) => f.kind === 'transient-http-500-once') ? transientRetryRecovered : null,
    starvationVisibleErrorCount,
    starvationRequests,
    silentDrops,
    renderedLineChecks: renderedLineChecks.length,
    lineOverflowCount: overflows,
    maxObservedLines: maxLines,
    lineBudgetCompliancePct: pct(renderedLineChecks.length - overflows, renderedLineChecks.length),
  };
}

// Deterministic cross-paragraph terminology consistency scorer for multi-segment webpage translations
function evaluateTerminologyConsistency(article, translatedSegments) {
  const results = [];
  let consistentTerms = 0;
  for (const termSpec of article.recurringTerms || []) {
    const matchedForms = [];
    for (let i = 0; i < article.segments.length; i++) {
      const src = article.segments[i].text;
      const tr = translatedSegments[i] || '';
      if (!src.toLowerCase().includes(termSpec.term.toLowerCase())) continue;
      const hit = (termSpec.accept || [termSpec.term]).find((a) => tr.toLowerCase().includes(a.toLowerCase()));
      matchedForms.push({ segmentIndex: i, matched: hit || null });
    }
    const found = matchedForms.filter((m) => m.matched).map((m) => m.matched.toLowerCase());
    const uniqueForms = [...new Set(found)];
    const allPresent = matchedForms.length > 0 && found.length === matchedForms.length;
    const consistent = allPresent && uniqueForms.length === 1;
    if (consistent) consistentTerms += 1;
    results.push({
      term: termSpec.term,
      occurrences: matchedForms.length,
      presentCount: found.length,
      uniqueForms,
      consistent,
    });
  }
  const total = results.length;
  return {
    articleId: article.id,
    totalTerms: total,
    consistentTerms,
    consistencyPct: total ? Math.round((consistentTerms / total) * 10000) / 100 : 100,
    details: results,
  };
}

function inspectLayoutGate(rootDir = ROOT) {
  const fixturesDir = path.join(rootDir, 'test', 'layout', 'fixtures');
  const files = fs.readdirSync(fixturesDir).filter((f) => f.endsWith('.html')).sort();
  const domProc = fs.readFileSync(path.join(rootDir, 'extension', 'content', 'dom-processor.js'), 'utf8');
  const sitePattern = /\b(youtube\.com|twitter\.com|x\.com|reddit\.com|substack\.com|nytimes\.com|bbc\.co\.uk)\b/gi;
  const siteMatches = domProc.match(sitePattern) || [];
  return {
    fixturesDir: 'test/layout/fixtures',
    fixtureCount: files.length,
    expectedCount: 45,
    countCheckPassed: files.length === 45,
    siteSpecificDomSegmenterMatches: siteMatches.length,
    zeroPerSiteSelectors: siteMatches.length === 0,
  };
}

async function runBenchmark({ rootDir = ROOT, datasetPath = DATASET_PATH, outPath = DEFAULT_OUT, write = true } = {}) {
  const ds = loadDataset(datasetPath);
  const dsErrors = verifyDataset(ds);
  if (dsErrors.length) {
    throw new Error('Invalid web-context dataset: ' + dsErrors.join('; '));
  }

  const layoutGate = inspectLayoutGate(rootDir);
  const latencyProfiles = [
    { id: 'fast-deepseek-980ms', latencyMs: 980, note: 'Matches BM-Model M2 deepseek-v4-flash P_PAGE P50 (979ms)' },
    { id: 'medium-2500ms', latencyMs: 2500, note: 'Matches BM-Model M2 gemini-3.7-flash P_PAGE P50 (2,494ms)' },
  ];
  const viewports = ds.protocol.viewportsTested;

  const runs = [];
  for (const prof of latencyProfiles) {
    for (const vp of viewports) {
      for (const track of ds.subtitleTracks) {
        const res = await simulateTrack(rootDir, track, { latencyMs: prof.latencyMs, viewport: vp });
        runs.push({ profileId: prof.id, ...res });
      }
    }
  }

  // Headline aggregates
  const steadyFastRuns = runs.filter((r) => r.profileId === 'fast-deepseek-980ms' && r.trackId === 'yt-en-steady-180s');
  const steadyMedRuns = runs.filter((r) => r.profileId === 'medium-2500ms' && r.trackId === 'yt-en-steady-180s');
  const seekFastRuns = runs.filter((r) => r.profileId === 'fast-deepseek-980ms' && r.trackId === 'yt-en-seek-240s');
  const mixedRuns = runs.filter((r) => r.trackId === 'yt-mixed-skip-fault-180s');
  const totalSilentDrops = runs.reduce((a, r) => a + r.silentDrops, 0);
  const totalLineChecks = runs.reduce((a, r) => a + r.renderedLineChecks, 0);
  const totalLineOverflows = runs.reduce((a, r) => a + r.lineOverflowCount, 0);
  const totalSameLangApiCalls = mixedRuns.reduce((a, r) => a + r.sameLanguageApiCalls, 0);
  const allTransientRecovered = mixedRuns.every((r) => r.transientRetryRecovered === true);
  const allStarvationVisible = mixedRuns.every((r) => r.starvationVisibleErrorCount >= 1);

  const avg = (arr, fn) => arr.length ? Math.round((arr.reduce((a, x) => a + fn(x), 0) / arr.length) * 100) / 100 : null;

  const report = {
    schema: 'belliedmonkey.bm-bench-web.v1',
    generatedOn: '2026-12-16',
    benchVersion: '1.0.0-phase2',
    suite: 'BM-Web',
    tracks: ['Track-P', 'Track-R'],
    provenance: 'self-measured',
    freeCreditSpendUsd: 0,
    costUsd: 0,
    semanticHumanReview: 0,
    dataset: {
      path: 'eval/bench/datasets/web-context-public-v1.json',
      id: ds.id,
      setVersion: ds.setVersion,
      itemsSha256: ds.itemsSha256,
      license: ds.license.name,
      articleCount: ds.articleCount,
      segmentCount: ds.segmentCount,
      recurringTermCount: ds.articles.reduce((a, x) => a + x.recurringTerms.length, 0),
      subtitleTrackCount: ds.subtitleTrackCount,
    },
    layoutGate,
    productionConstants: {
      aheadWindowMs: 60000,
      maxPerTick: 6,
      graceMs: 700,
      maxRetries: 2,
      tickMs: 250,
    },
    summary: {
      totalSimulationRuns: runs.length,
      steadyPreTranslationHitRateFastPct: avg(steadyFastRuns, (r) => r.steadyStateEntryHitRatePct),
      steadyPreTranslationHitRateMediumPct: avg(steadyMedRuns, (r) => r.steadyStateEntryHitRatePct),
      steadyActiveTickHitRateFastPct: avg(steadyFastRuns, (r) => r.steadyStateTickHitRatePct),
      steadyActiveTickHitRateMediumPct: avg(steadyMedRuns, (r) => r.steadyStateTickHitRatePct),
      seekJumpRecoveryFastMs: avg(seekFastRuns, (r) => r.postSeekRecoveryMs),
      totalSilentDrops,
      zeroSilentDrops: totalSilentDrops === 0,
      totalRenderedLineChecks: totalLineChecks,
      totalLineOverflows,
      lineBudgetCompliancePct: totalLineChecks ? Math.round(((totalLineChecks - totalLineOverflows) / totalLineChecks) * 10000) / 100 : 100,
      sameLanguageSkippedApiCalls: totalSameLangApiCalls,
      sameLanguageZeroLeak: totalSameLangApiCalls === 0,
      transientHttp500RetryRecoveredAll: allTransientRecovered,
      starvationVisibleErrorSurfacedAll: allStarvationVisible,
      layoutFixtureCount: layoutGate.fixtureCount,
      layoutFixtureCountPassed: layoutGate.countCheckPassed,
    },
    runs,
    limitations: [
      'Subtitle pre-translation hit rate and caption line-budget compliance run offline ($0) using real production TranslationCore and SubtitleAdapter with a virtual clock and deterministic font-metric line wrapper; real browser font kerning and live YouTube /api/timedtext network jitter are verified separately by test:layout and real-browser verification.',
      'Webpage cross-paragraph terminology consistency corpus (12 CC BY-SA 4.0 articles / 60 segments / 30 recurring terms) is frozen and deterministically validated; live multi-model semantic scoring on this corpus remains semanticHumanReview=0.',
    ],
  };

  if (write) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  return report;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const outArg = args.find((a) => a.startsWith('--out='));
  const outPath = outArg ? path.resolve(ROOT, outArg.slice(6)) : DEFAULT_OUT;
  runBenchmark({ write: !dryRun, outPath }).then((r) => {
    console.log(`BM-Web (${dryRun ? 'dry-run' : path.relative(ROOT, outPath)})`);
    console.log(`  Dataset: ${r.dataset.id} (${r.dataset.articleCount} articles / ${r.dataset.segmentCount} segments / ${r.dataset.recurringTermCount} recurring terms / ${r.dataset.subtitleTrackCount} tracks)`);
    console.log(`  Layout fixtures: ${r.layoutGate.fixtureCount}/${r.layoutGate.expectedCount} (zeroPerSiteSelectors=${r.layoutGate.zeroPerSiteSelectors})`);
    console.log(`  Steady 60s pre-translation hit rate: fast(980ms)=${r.summary.steadyPreTranslationHitRateFastPct}% | medium(2500ms)=${r.summary.steadyPreTranslationHitRateMediumPct}%`);
    console.log(`  Mid-video +105s seek recovery (980ms): ${r.summary.seekJumpRecoveryFastMs}ms`);
    console.log(`  UX-12 silent drops: ${r.summary.totalSilentDrops} | UX-09 line-budget compliance: ${r.summary.lineBudgetCompliancePct}% (${r.summary.totalRenderedLineChecks} checks, ${r.summary.totalLineOverflows} overflows)`);
    console.log(`  UX-13 same-lang leaked API calls: ${r.summary.sameLanguageSkippedApiCalls} | transient retry ok: ${r.summary.transientHttp500RetryRecoveredAll} | starvation visible error: ${r.summary.starvationVisibleErrorSurfacedAll}`);
  }).catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
  });
}

module.exports = {
  ROOT,
  DATASET_PATH,
  loadDataset,
  verifyDataset,
  measureWrappedLines,
  evaluateTerminologyConsistency,
  inspectLayoutGate,
  runBenchmark,
};
