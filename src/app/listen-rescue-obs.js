// src/app/listen-rescue-obs.js — 听译会话级救援路径旁证累加器（现网遥测 listen_rescue_obs）。
//
// 没有口播脚本时，现网遥测不能单独证明「前缀当时确实被定稿丢掉」；它只能证明
// 「真句首标点定稿 +（可选）partial 在/不在 + before 空/非空 + 有无 rescue-* + 其它收句路径旁证」。
//
// 句首标点字符类对齐 tip 源码 rescueLead / LEAD_PUNCT：含 ASCII `;`，不含全角「；」(U+FF1B)。
// 取值在客户端算好再 track；永不发音频、原文、partial / lead / remainder / 账本行。

/** 与 app/listen-core.js rescueLead 去空白后的真句首判定同源（不含全角分号）。 */
export const LEAD_PUNCT_HEAD = /^[,.\u2026;:!?、。，…]/u;

export function isLeadPunctFinal(text) {
  const ft = String(text == null ? '' : text);
  if (!ft) return false;
  const afterWs = ft.replace(/^\s+/u, '');
  return LEAD_PUNCT_HEAD.test(afterWs);
}

export function headCharClass(text) {
  const s = String(text == null ? '' : text).replace(/^\s+/u, '');
  if (!s) return 'none';
  return LEAD_PUNCT_HEAD.test(s) ? 'lead_punct_like' : 'other';
}

export function bucketCount(n) {
  const v = Number(n) || 0;
  if (v <= 0) return '0';
  if (v === 1) return '1';
  if (v === 2) return '2';
  return '3_plus';
}

function mixEnum(cur, next, mixed = 'mixed') {
  if (!next) return cur;
  if (!cur || cur === 'na' || cur === 'none' || cur === 'unknown') return next;
  if (cur === next) return cur;
  return mixed;
}

/**
 * 一场听译的内存累加器。每场至多 flush 一次；发送门全无则不 track。
 * @param {{ track?: Function, getSurface?: Function, getLocalePair?: Function, enabled?: Function }} deps
 */
export function makeListenRescueObs(deps) {
  const d = deps || {};
  let flushed = false;
  let punctFinalN = 0;
  let rescueLeadN = 0;
  let enFinalPieces = 0;
  let joinSeen = false;
  let joinUnknown = false;

  let leadPunctSeen = 'unknown'; // none | punct | unknown
  let enPartialAtPunct = 'na'; // yes | no | mixed | na | unknown
  let rescueLeadBefore = 'na'; // nonempty | empty | no_partial | na | unknown | mixed
  let intakePrimary = 'unknown'; // admit | attrib_hold | attrib_catchup | echo | other | mixed | unknown
  let attribCatchupSeen = false;
  let rescueKind = 'none'; // none | lead | trim | nomatch | from_partial | multi
  let remHeadClass = 'none'; // none | lead_punct_like | other | unknown
  let remMismatchSeen = false;
  let defaultT0Join = 'unknown'; // yes | no | unknown
  let hadEnFinal = false;
  let hadNonPunctEnFinal = false;

  function noteRescueKind(kind) {
    const k = String(kind || '');
    if (!k || k === 'none') return;
    const map = {
      lead: 'lead',
      trim: 'trim',
      nomatch: 'nomatch',
      'from-partial': 'from_partial',
      from_partial: 'from_partial',
    };
    const next = map[k] || null;
    if (!next) return;
    if (rescueKind === 'none') rescueKind = next;
    else if (rescueKind !== next) rescueKind = 'multi';
    if (next === 'lead') rescueLeadN += 1;
  }

  function noteIntakeReason(reason) {
    const r = String(reason || '');
    let next = 'other';
    if (r === 'admit' || r === '') next = 'admit';
    else if (r === 'attrib') next = 'attrib_hold';
    else if (r === 'attrib-catchup' || r === 'attrib_catchup') next = 'attrib_catchup';
    else if (r === 'echo') next = 'echo';
    intakePrimary = mixEnum(intakePrimary === 'unknown' ? '' : intakePrimary, next);
  }

  /**
   * 钩在 listen-model intakeFinal 的 en 分支（ACCEPT：字符类对齐 rescueLead）。
   * @param {{ text: string, base: string, hasPartial: boolean|null, lead: string|null, fromPartial?: boolean, sampled?: boolean }} o
   */
  function noteEnFinal(o) {
    const opt = o || {};
    if (String(opt.base || '') !== 'en') return;
    hadEnFinal = true;
    enFinalPieces += 1;
    const text = opt.text;
    const punct = isLeadPunctFinal(text);
    if (punct) {
      leadPunctSeen = 'punct';
      punctFinalN += 1;
      // partial 观测：不可观测 ⇒ no_partial / no / unknown，不得回填
      if (opt.sampled === false) {
        enPartialAtPunct = mixEnum(enPartialAtPunct === 'na' ? '' : enPartialAtPunct, 'unknown');
        rescueLeadBefore = mixEnum(rescueLeadBefore === 'na' ? '' : rescueLeadBefore, 'unknown');
      } else if (opt.hasPartial === true) {
        enPartialAtPunct = mixEnum(enPartialAtPunct === 'na' ? '' : enPartialAtPunct, 'yes');
        if (opt.lead == null) {
          // 有 partial 但调用方未给出 lead 结果 ⇒ unknown（不要猜 empty）
          rescueLeadBefore = mixEnum(rescueLeadBefore === 'na' ? '' : rescueLeadBefore, 'unknown');
        } else if (String(opt.lead)) {
          rescueLeadBefore = mixEnum(rescueLeadBefore === 'na' ? '' : rescueLeadBefore, 'nonempty');
        } else {
          rescueLeadBefore = mixEnum(rescueLeadBefore === 'na' ? '' : rescueLeadBefore, 'empty');
        }
      } else if (opt.hasPartial === false) {
        enPartialAtPunct = mixEnum(enPartialAtPunct === 'na' ? '' : enPartialAtPunct, 'no');
        rescueLeadBefore = mixEnum(rescueLeadBefore === 'na' ? '' : rescueLeadBefore, 'no_partial');
      } else {
        enPartialAtPunct = mixEnum(enPartialAtPunct === 'na' ? '' : enPartialAtPunct, 'unknown');
        rescueLeadBefore = mixEnum(rescueLeadBefore === 'na' ? '' : rescueLeadBefore, 'unknown');
      }
    } else {
      hadNonPunctEnFinal = true;
      if (leadPunctSeen === 'unknown') leadPunctSeen = 'none';
    }
    if (opt.fromPartial) noteRescueKind('from_partial');
  }

  function noteAdmit() { noteIntakeReason('admit'); }
  function noteAttribHold() { noteIntakeReason('attrib'); }
  function noteAttribCatchup() {
    attribCatchupSeen = true;
    noteIntakeReason('attrib-catchup');
  }
  function noteEcho() { noteIntakeReason('echo'); }
  function noteIntakeOther(reason) { noteIntakeReason(reason || 'other'); }

  function noteDiagRescue(kind) { noteRescueKind(kind); }

  function noteRemainderMismatch(remainder) {
    remMismatchSeen = true;
    if (remainder == null) {
      if (remHeadClass === 'none') remHeadClass = 'unknown';
      else if (remHeadClass !== 'unknown') remHeadClass = remHeadClass; // keep prior concrete
      else remHeadClass = 'unknown';
      return;
    }
    const cls = headCharClass(remainder);
    if (remHeadClass === 'none' || remHeadClass === 'unknown') remHeadClass = cls;
    else if (remHeadClass !== cls) {
      // 多种形态并存时保留 lead_punct_like 优先，否则 other
      if (cls === 'lead_punct_like' || remHeadClass === 'lead_punct_like') remHeadClass = 'lead_punct_like';
      else remHeadClass = 'other';
    }
  }

  /** 默认 t0 收句旁证；不可观测标 unknown，不得编造 yes。N7: yes ≠ 救援已证明。 */
  function noteJoinSignal(kind) {
    const k = String(kind || '');
    if (k === 'yes') joinSeen = true;
    else if (k === 'unknown') joinUnknown = true;
  }

  function computeDefaultT0Join() {
    if (rescueKind !== 'none') return 'no';
    if (enFinalPieces >= 2 && joinSeen) return 'yes';
    if (enFinalPieces >= 2 && joinUnknown) return 'unknown';
    if (enFinalPieces >= 2) return 'unknown';
    if (enFinalPieces < 2) return 'no';
    return 'unknown';
  }

  function shouldSend(props) {
    if (props.lead_punct_seen && props.lead_punct_seen !== 'none') return true;
    if (props.rescue_kind && props.rescue_kind !== 'none') return true;
    if (props.attrib_catchup_seen === 'true') return true;
    if (props.rem_mismatch_seen === 'true') return true;
    return false;
  }

  function buildProps() {
    if (leadPunctSeen === 'unknown' && hadEnFinal && hadNonPunctEnFinal && punctFinalN === 0) {
      leadPunctSeen = 'none';
    }
    if (leadPunctSeen === 'unknown' && hadEnFinal && punctFinalN === 0) {
      leadPunctSeen = 'none';
    }
    defaultT0Join = computeDefaultT0Join();
    const props = {
      lead_punct_seen: leadPunctSeen,
      en_partial_at_punct: enPartialAtPunct,
      rescue_lead_before: rescueLeadBefore,
      intake_primary: intakePrimary || 'unknown',
      attrib_catchup_seen: attribCatchupSeen ? 'true' : 'false',
      rescue_kind: rescueKind,
      default_t0_join: defaultT0Join,
      rem_head_class: remHeadClass,
      rem_mismatch_seen: remMismatchSeen ? 'true' : 'false',
      punct_final_n: bucketCount(punctFinalN),
      rescue_lead_n: bucketCount(rescueLeadN),
    };
    try {
      const surface = d.getSurface && d.getSurface();
      if (surface === 'listen' || surface === 'live_caption') props.surface = surface;
    } catch (_) {}
    try {
      const pair = d.getLocalePair && d.getLocalePair();
      if (pair) props.locale_pair = pair;
    } catch (_) {}
    return props;
  }

  function flush() {
    if (flushed) return null;
    flushed = true;
    let enabled = true;
    try {
      if (typeof d.enabled === 'function') enabled = !!d.enabled();
    } catch (_) { enabled = true; }
    if (!enabled) return null;
    const props = buildProps();
    if (!shouldSend(props)) return null;
    try {
      if (typeof d.track === 'function') d.track('listen_rescue_obs', props);
    } catch (_) {}
    return props;
  }

  function snapshot() {
    return {
      flushed,
      punctFinalN,
      rescueLeadN,
      enFinalPieces,
      leadPunctSeen,
      enPartialAtPunct,
      rescueLeadBefore,
      intakePrimary,
      attribCatchupSeen,
      rescueKind,
      remHeadClass,
      remMismatchSeen,
      joinSeen,
    };
  }

  return {
    noteEnFinal,
    noteAdmit,
    noteAttribHold,
    noteAttribCatchup,
    noteEcho,
    noteIntakeOther,
    noteDiagRescue,
    noteRemainderMismatch,
    noteJoinSignal,
    flush,
    buildProps,
    shouldSend,
    snapshot,
    // 测试钩：标记本场已有 en final 但未取样 punct（N8）
    markPunctUnsampled() {
      leadPunctSeen = 'punct';
      punctFinalN += 1;
      enPartialAtPunct = 'unknown';
      rescueLeadBefore = 'unknown';
    },
  };
}

export default { LEAD_PUNCT_HEAD, isLeadPunctFinal, headCharClass, bucketCount, makeListenRescueObs };
