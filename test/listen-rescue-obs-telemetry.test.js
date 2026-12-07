// test/listen-rescue-obs-telemetry.test.js — listen_rescue_obs 本机钉（方案 §6 N1–N10）。
// 对 MTTelemetry.track 做假；不打生产 ingest。这些钉不是官方真机，也不能写成救援已证明。
const { test, ok, eq, loadSrc } = require('./harness');
const cfg = require('../build/telemetry.config.js');

const Mod = loadSrc('src/app/listen-rescue-obs.js', 'ListenRescueObs').ListenRescueObs;
const { makeListenRescueObs, isLeadPunctFinal, LEAD_PUNCT_HEAD } = Mod;

function tracked() {
  const calls = [];
  const obs = makeListenRescueObs({
    track: (name, props) => calls.push({ name, props }),
    getSurface: () => 'listen',
    getLocalePair: () => 'zh-en',
    enabled: () => true,
  });
  return { obs, calls };
}

test('字符类：含 ASCII ;，不含全角分号 U+FF1B', () => {
  ok(isLeadPunctFinal(', you.'), 'comma');
  ok(isLeadPunctFinal('. and send'), 'period');
  ok(isLeadPunctFinal('; wait'), 'ascii semicolon');
  ok(!isLeadPunctFinal('；wait'), 'fullwidth semicolon must NOT trigger');
  ok(!isLeadPunctFinal(' students'), 'leading space alone');
  ok(!/\uFF1B/.test(String(LEAD_PUNCT_HEAD)), 'regex source must not include U+FF1B');
});

test('N1 前置空 before', () => {
  const { obs, calls } = tracked();
  obs.noteEnFinal({ base: 'en', text: ', you came.', hasPartial: true, lead: '', fromPartial: false });
  obs.noteAdmit();
  obs.flush();
  eq(calls.length, 1);
  eq(calls[0].name, 'listen_rescue_obs');
  const p = calls[0].props;
  eq(p.lead_punct_seen, 'punct');
  eq(p.en_partial_at_punct, 'yes');
  eq(p.rescue_lead_before, 'empty');
  eq(p.rescue_kind, 'none');
  eq(p.rescue_lead_n, '0');
});

test('N2 真 rescue-lead', () => {
  const { obs, calls } = tracked();
  obs.noteEnFinal({ base: 'en', text: '. and send them.', hasPartial: true, lead: 'make 3 copies' });
  obs.noteAdmit();
  obs.noteDiagRescue('lead');
  obs.flush();
  eq(calls.length, 1);
  const p = calls[0].props;
  eq(p.rescue_lead_before, 'nonempty');
  eq(p.rescue_kind, 'lead');
  eq(p.rescue_lead_n, '1');
});

test('N3 无 partial', () => {
  const { obs, calls } = tracked();
  obs.noteEnFinal({ base: 'en', text: ', missing partial.', hasPartial: false, lead: null });
  obs.noteAdmit();
  obs.flush();
  eq(calls.length, 1);
  const p = calls[0].props;
  eq(p.en_partial_at_punct, 'no');
  eq(p.rescue_lead_before, 'no_partial');
  eq(p.rescue_kind, 'none');
});

test('N4 归属补收非救援', () => {
  const { obs, calls } = tracked();
  obs.noteEnFinal({ base: 'en', text: ', held.', hasPartial: true, lead: '' });
  obs.noteAttribHold();
  obs.noteAttribCatchup();
  obs.flush();
  eq(calls.length, 1);
  const p = calls[0].props;
  eq(p.attrib_catchup_seen, 'true');
  ok(p.intake_primary === 'attrib_catchup' || p.intake_primary === 'mixed', p.intake_primary);
  eq(p.rescue_kind, 'none');
});

test('N5 from-partial 分立（不是 rescue-lead）', () => {
  const { obs, calls } = tracked();
  obs.noteEnFinal({ base: 'en', text: 'to make...............', hasPartial: true, lead: null, fromPartial: true });
  obs.noteAdmit();
  obs.flush();
  eq(calls.length, 1);
  eq(calls[0].props.rescue_kind, 'from_partial');
});

test('N6 remainder 形态；事件不含 remainder 原文', () => {
  const { obs, calls } = tracked();
  obs.noteRemainderMismatch(', you.');
  obs.flush();
  eq(calls.length, 1);
  const p = calls[0].props;
  eq(p.rem_mismatch_seen, 'true');
  eq(p.rem_head_class, 'lead_punct_like');
  ok(!Object.values(p).some((v) => String(v).includes(', you.')), 'no remainder text in props');
});

// N7：default_t0_join=yes ≠ 救援已证明（旁证；官方标准仍是真实 rescue-* + 完整口头单行）
test('N7 默认 t0 旁证（default_t0_join=yes ≠ 救援已证明）', () => {
  const { obs, calls } = tracked();
  obs.noteEnFinal({ base: 'en', text: 'first piece here', hasPartial: false });
  obs.noteEnFinal({ base: 'en', text: 'second piece here', hasPartial: false });
  obs.noteAdmit();
  obs.noteJoinSignal('yes');
  obs.noteRemainderMismatch('tail words'); // 过发送门；rem_head_class=other
  obs.flush();
  eq(calls.length, 1);
  const p = calls[0].props;
  eq(p.default_t0_join, 'yes');
  eq(p.rescue_kind, 'none');
});

test('N8 未知：不得默认回填 empty / yes', () => {
  const { obs, calls } = tracked();
  obs.markPunctUnsampled();
  obs.flush();
  eq(calls.length, 1);
  const p = calls[0].props;
  eq(p.en_partial_at_punct, 'unknown');
  eq(p.rescue_lead_before, 'unknown');
  ok(p.rescue_lead_before !== 'empty');
  ok(p.en_partial_at_punct !== 'yes');
});

test('N9 空场不发', () => {
  const { obs, calls } = tracked();
  obs.noteEnFinal({ base: 'en', text: 'plain words only', hasPartial: true, lead: null });
  obs.noteAdmit();
  obs.flush();
  eq(calls.length, 0, 'no punct/rescue/catchup/rem ⇒ no track');
});

test('N10 开关关则不入队不发送', () => {
  const calls = [];
  const obs = makeListenRescueObs({
    track: (name, props) => calls.push({ name, props }),
    getSurface: () => 'listen',
    enabled: () => false,
  });
  obs.noteEnFinal({ base: 'en', text: ', off.', hasPartial: true, lead: '' });
  obs.flush();
  eq(calls.length, 0);
});

test('注册表含 listen_rescue_obs 封闭字段', () => {
  const e = cfg.EVENTS.listen_rescue_obs;
  ok(!!e, 'event registered');
  eq(e.lead_punct_seen.join(','), 'none,punct,unknown');
  eq(e.en_partial_at_punct.join(','), 'yes,no,mixed,na,unknown');
  eq(e.rescue_lead_before.join(','), 'nonempty,empty,no_partial,na,unknown,mixed');
  eq(e.intake_primary.join(','), 'admit,attrib_hold,attrib_catchup,echo,other,mixed,unknown');
  eq(e.attrib_catchup_seen.join(','), 'true,false');
  eq(e.rescue_kind.join(','), 'none,lead,trim,nomatch,from_partial,multi');
  eq(e.default_t0_join.join(','), 'yes,no,unknown');
  eq(e.rem_head_class.join(','), 'none,lead_punct_like,other,unknown');
  eq(e.rem_mismatch_seen.join(','), 'true,false');
  eq(e.punct_final_n.join(','), '0,1,2,3_plus');
  eq(e.rescue_lead_n.join(','), '0,1,2,3_plus');
  eq(e.surface.join(','), 'listen,live_caption');
  eq(e.launch_id, 'id');
  eq(e.locale_pair, 'id');
});

test('每场至多一条：二次 flush 不发', () => {
  const { obs, calls } = tracked();
  obs.noteEnFinal({ base: 'en', text: ', once.', hasPartial: true, lead: '' });
  obs.flush();
  obs.flush();
  eq(calls.length, 1);
});
