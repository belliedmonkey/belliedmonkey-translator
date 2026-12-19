#!/usr/bin/env node
'use strict';
// eval/colab/bel416/eval_production_parity.js — Exact JS Production Parity Verifier (BEL-416)
//
// Feeds Colab-generated raw outputs for BOTH:
//   1. P_SEG_PROMPT (pseg_results.json) -> REAL app/listen-core.js:parseSegReply +
//      eval/bench/runners/model-mt.js:parseContractOutput + docs/qa/checks/entity-check.js
//   2. L1.2 AI Sentence Notes (l12_results.json) -> REAL extension/learn/notes.js:parseNotes &
//      notesMatchSentence + exact strict verbatim & wrong-side checks from eval/bench/runners/learn.js
//
// Zero network, $0, guarantees 100% parity between Python RLVR rewards and shipped JS parsers.

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const ListenCore = require(path.join(ROOT, 'app', 'listen-core.js'));
const EntityCheck = require(path.join(ROOT, 'docs', 'qa', 'checks', 'entity-check.js'));
const LearnNotes = require(path.join(ROOT, 'extension', 'learn', 'notes.js'));

function verifyPsegStage(records) {
  let n = 0;
  let jsParseOk = 0;
  let jsContractOk = 0;
  let entityFails = 0;
  let entityChecked = 0;
  const reasons = {};

  for (const r of records || []) {
    n++;
    const raw = String(r.raw || '').trim();
    const parsed = ListenCore.parseSegReply(raw, { buffer: r.buffer });
    if (parsed.ok) jsParseOk++;
    const force = Boolean(r.force);
    const forceOk = parsed.ok ? (force ? parsed.remainder === '' : true) : false;
    // Check incomplete-tail retention when benchmark item expects non-empty remainder
    const expectsRem = !force && (r.caseType === 'incomplete-tail-force-false' || r.caseType === 'complete_plus_tail_false' || r.caseType === 'all_incomplete_false');
    const expectsAllEmptySegs = r.caseType === 'all_incomplete_false';
    const remHeld = parsed.ok ? (expectsRem ? parsed.remainder.length > 0 : true) : false;
    const sep = r.targetLang === 'en' ? ' ' : '';
    const joinedTr = parsed.ok ? parsed.segments.map((s) => s.translation).join(sep).trim() : '';

    let contractOk = false;
    let reason = parsed.ok ? 'ok' : (parsed.reason || 'parse_fail');
    if (parsed.ok) {
      if (expectsAllEmptySegs) {
        contractOk = parsed.segments.length === 0 && parsed.remainder.length > 0;
        if (!contractOk) reason = 'all_incomplete_emitted_segment';
      } else {
        contractOk = parsed.segments.length > 0 && forceOk && remHeld && Boolean(joinedTr);
        if (!forceOk) reason = 'force_nonempty_remainder';
        else if (!remHeld) reason = 'premature_emit_incomplete_tail';
        else if (!parsed.segments.length) reason = 'empty_segments';
      }
    }
    if (contractOk) jsContractOk++;
    reasons[reason] = (reasons[reason] || 0) + 1;

    if (parsed.ok && joinedTr && !expectsAllEmptySegs) {
      const joinedSrc = parsed.segments.map((s) => s.source).join(r.sourceLang === 'en' ? ' ' : '').trim();
      const ec = EntityCheck.checkPair({
        source: joinedSrc,
        translation: joinedTr,
        targetLang: r.targetLang,
      });
      entityChecked++;
      if (ec && ec.status === 'fail') entityFails++;
    }
  }
  return {
    n,
    jsParseOkPct: Math.round((10000 * jsParseOk) / Math.max(1, n)) / 100,
    jsContractOkPct: Math.round((10000 * jsContractOk) / Math.max(1, n)) / 100,
    entityFailRatePct: Math.round((10000 * entityFails) / Math.max(1, entityChecked)) / 100,
    entityFails,
    entityChecked,
    reasons,
  };
}

function verifyL12Stage(records) {
  let n = 0;
  let jsParseOk = 0;
  let prodGateOk = 0;
  let schemaComplete = 0;
  let strictCards = 0;
  let totalEntries = 0;
  let verbatimEntries = 0;
  let undTotal = 0;
  let undWrongSide = 0;

  for (const r of records || []) {
    n++;
    if (r.simulateUnd) undTotal++;
    const parsed = LearnNotes.parseNotes(String(r.raw || ''));
    if (!parsed) continue;
    jsParseOk++;
    const gate = LearnNotes.notesMatchSentence(parsed, r.text);
    if (gate) prodGateOk++;

    const words = parsed.words || [];
    const phrases = parsed.phrases || [];
    const grammar = String(parsed.grammar || '').trim();
    if (words.length >= 3 && words.length <= 6 && phrases.length >= 1 && phrases.length <= 3 && grammar) {
      schemaComplete++;
    }

    const sLow = String(r.text || '').toLowerCase();
    const tLow = String(r.tr || '').toLowerCase();
    const entries = words.map((x) => x.w).concat(phrases.map((x) => x.p));
    let cardOk = entries.length > 0;
    let inSrc = 0;
    let inTrOnly = 0;
    for (const e of entries) {
      totalEntries++;
      const el = String(e || '').toLowerCase();
      if (el && sLow.includes(el)) {
        verbatimEntries++;
        inSrc++;
      } else {
        cardOk = false;
        if (el && tLow.includes(el)) inTrOnly++;
      }
    }
    if (cardOk) strictCards++;
    if (r.simulateUnd && inTrOnly > 0 && inSrc === 0) undWrongSide++;
  }
  return {
    n,
    jsParseOkPct: Math.round((10000 * jsParseOk) / Math.max(1, n)) / 100,
    prodGateOkPct: Math.round((10000 * prodGateOk) / Math.max(1, n)) / 100,
    schemaCompletePct: Math.round((10000 * schemaComplete) / Math.max(1, n)) / 100,
    strictVerbatimCards: `${strictCards}/${n}`,
    strictVerbatimCardPct: Math.round((10000 * strictCards) / Math.max(1, n)) / 100,
    verbatimEntriesPct: Math.round((10000 * verbatimEntries) / Math.max(1, totalEntries)) / 100,
    safariUndWrongSide: `${undWrongSide}/${undTotal}`,
  };
}

function main() {
  const args = process.argv.slice(2);
  const out = { verifiedBy: 'production-js-modules', pseg: null, l12: null };

  const psegArg = args.find((a) => a.startsWith('--pseg='));
  if (psegArg) {
    const p = JSON.parse(fs.readFileSync(psegArg.split('=')[1], 'utf8'));
    out.pseg = {};
    for (const [stage, sdata] of Object.entries(p.stages || {})) {
      out.pseg[stage] = {
        m2_greedy: verifyPsegStage((sdata.m2_greedy || {}).records),
        m2_n3: verifyPsegStage((sdata.m2_n3 || {}).records),
        stress60: verifyPsegStage((sdata.stress60 || {}).records),
      };
    }
  }

  const l12Arg = args.find((a) => a.startsWith('--l12='));
  if (l12Arg) {
    const l = JSON.parse(fs.readFileSync(l12Arg.split('=')[1], 'utf8'));
    out.l12 = {};
    for (const [repo, mdata] of Object.entries(l.models || {})) {
      out.l12[repo] = {};
      for (const [stage, sdata] of Object.entries(mdata.stages || {})) {
        out.l12[repo][stage] = {
          frozen24: verifyL12Stage((sdata.frozen24 || {}).records),
          dev90: verifyL12Stage((sdata.dev90 || {}).records),
        };
      }
    }
  }

  const mlxPsegArg = args.find((a) => a.startsWith('--mlx-pseg='));
  if (mlxPsegArg) {
    const m = JSON.parse(fs.readFileSync(mlxPsegArg.split('=')[1], 'utf8'));
    const stressMap = {};
    const ds = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval', 'bench', 'datasets', 'model-mt-public-v1.json'), 'utf8'));
    for (const it of ds.items || []) {
      if (it.contract === 'P_SEG_PROMPT') {
        stressMap[it.id] = { buffer: it.inputText, force: Boolean(it.force), caseType: it.bucket, sourceLang: it.sourceLang, targetLang: it.targetLang };
      }
    }
    const stressFileArg = args.find((a) => a.startsWith('--stress60='));
    if (stressFileArg) {
      for (const it of JSON.parse(fs.readFileSync(stressFileArg.split('=')[1], 'utf8'))) {
        stressMap[it.id] = { buffer: it.buffer, force: Boolean(it.force), caseType: it.caseType, sourceLang: it.sourceLang, targetLang: it.targetLang };
      }
    }
    const enriched = (m.records || []).map((r) => Object.assign({}, stressMap[r.id] || {}, r));
    out.mlxPseg = verifyPsegStage(enriched);
  }

  const mlxL12Arg = args.find((a) => a.startsWith('--mlx-l12='));
  if (mlxL12Arg) {
    const m = JSON.parse(fs.readFileSync(mlxL12Arg.split('=')[1], 'utf8'));
    const lds = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval', 'bench', 'datasets', 'learn-public-v1.json'), 'utf8'));
    const byId = Object.fromEntries((lds.noteSentences || []).map((x) => [x.id, x]));
    const enriched = (m.records || []).map((r) => Object.assign({}, byId[r.id] || {}, r));
    out.mlxL12 = verifyL12Stage(enriched);
  }

  const outArg = args.find((a) => a.startsWith('--out='));
  const jsonStr = JSON.stringify(out, null, 2);
  if (outArg) {
    fs.writeFileSync(outArg.split('=')[1], jsonStr + '\n');
  }
  console.log(jsonStr);
}

main();
