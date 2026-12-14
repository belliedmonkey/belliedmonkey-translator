// test/asr-entry.test.js — 弹窗「🎙 实时转写 + 翻译」的五态判定（第九期，2026-09-11）。
// interaction-spec「AI 转写字幕 › Offer」那张表逐行钉住；file_only 已随 Tier B 于 2026-09-16 下掉
//（domain-design §7：实时接口从这两个字段推导，不加 live 旗标）。
const { describe, test, eq, ok, loadModule } = require('./harness');
const A = loadModule(['content/stt-state.js', 'popup/asr-entry.js'], { window: {} }).AsrEntry;

// 夹具与真注册表同形：云端条目带 defaultEndpoint（判据在 content/stt-state.js，没端点会判成 no_base）；
// live* 字段自 2026-09-17 起注册表里没有了，这里也不再写。
const ENGINES = [
  { id: 'or', label: 'OpenRouter', needsKey: true, defaultEndpoint: 'https://or.example/v1/audio/transcriptions' },
  { id: 'oa', label: 'OpenAI', needsKey: true, defaultEndpoint: 'https://oa.example/v1/audio/transcriptions' },
  { id: 'local', label: 'Local', needsKey: false, requiresEndpoint: true, defaultEndpoint: null },
];
const media = { durationS: 120, live: false, ready: true, playing: true, srcKind: 'http', tag: 'audio' };
const blobMedia = { durationS: 120, live: false, ready: true, playing: true, srcKind: 'blob', tag: 'video' };
const hlsMedia = { durationS: 120, live: false, ready: true, playing: true, srcKind: 'manifest', tag: 'video' };

describe('AsrEntry.state — 媒体可拉取优先 + 五态', () => {
  test('no_script: 没有内容脚本（pageStatus 为空）', () => {
    eq(A.state({ pageStatus: null, settings: {}, engines: ENGINES }).kind, 'no_script');
  });
  test('3-A app_only: blob: / manifest 流媒体先于 SttState.fileReady 判不可拉取（即使未配引擎）', () => {
    eq(A.state({ pageStatus: { media: blobMedia }, settings: {}, engines: ENGINES }).kind, 'app_only');
    eq(A.state({ pageStatus: { media: hlsMedia }, settings: {}, engines: ENGINES }).kind, 'app_only');
    eq(A.state({ pageStatus: { media: blobMedia }, settings: { sttEngine: 'oa', sttApiKey: 'k' }, engines: ENGINES }).kind, 'app_only');
  });
  test('no_engine: 没选引擎 / 要 key 没 key / 要端点没端点', () => {
    eq(A.state({ pageStatus: { media }, settings: {}, engines: ENGINES }).kind, 'no_engine');
    eq(A.state({ pageStatus: { media }, settings: { sttEngine: 'oa', sttApiKey: '' }, engines: ENGINES }).kind, 'no_engine');
    eq(A.state({ pageStatus: { media }, settings: { sttEngine: 'local', sttBaseUrl: '' }, engines: ENGINES }).kind, 'no_engine');
  });
  // 2026-09-16：Tier B（实时档）从扩展端下掉（domain-design §2.4 第 3 条）之后，
  // 「这个引擎有没有实时接口」在扩展里不再是一个有意义的区分 —— 只剩整段转写，
  // 而整段转写对任何引擎都一样。配好了引擎 + 有媒体 = ready，就这么两条。
  //
  // 这条断言**反过来钉**：三个引擎（有实时接口的、没有的、本机的）必须给出**同一个**
  // kind。写成「都等于 ready」而不是删掉它，是因为区分回来的那天这里要红。
  test('引擎有没有实时接口，扩展端不再区分 —— 三个都是 ready', () => {
    eq(A.state({ pageStatus: { media }, settings: { sttEngine: 'oa', sttApiKey: 'k' }, engines: ENGINES }).kind, 'ready');
    eq(A.state({ pageStatus: { media }, settings: { sttEngine: 'or', sttApiKey: 'k' }, engines: ENGINES }).kind, 'ready');
    eq(A.state({ pageStatus: { media }, settings: { sttEngine: 'local', sttBaseUrl: 'http://x' }, engines: ENGINES }).kind, 'ready');
  });
  test('元数据未到（durationS 0、ready false）也是 ready —— 不再因 NaN 消失', () => {
    const st = A.state({ pageStatus: { media: { durationS: 0, live: false, ready: false } }, settings: { sttEngine: 'oa', sttApiKey: 'k' }, engines: ENGINES });
    eq(st.kind, 'ready');
    eq(A.durationText(st.media, (k, d) => d), '时长未知');
  });
  test('iframe_only: 顶层没有媒体、探针报了 frame ⇒ 给「新标签页打开」出口；否则 no_media', () => {
    const s = { sttEngine: 'oa', sttApiKey: 'k' };
    const st = A.state({ pageStatus: { media: null, frames: [{ href: 'https://player.example/e/1', media: { durationS: 300 } }] }, settings: s, engines: ENGINES });
    eq(st.kind, 'iframe_only'); eq(st.frames[0].href, 'https://player.example/e/1');
    eq(A.state({ pageStatus: { media: null, frames: [] }, settings: s, engines: ENGINES }).kind, 'no_media');
    eq(A.state({ pageStatus: { media: null }, settings: s, engines: ENGINES }).kind, 'no_media');
  });
  test('优先级：没配引擎排在有没有媒体之前', () => {
    eq(A.state({ pageStatus: { media: null, frames: [{ href: 'x' }] }, settings: {}, engines: ENGINES }).kind, 'no_engine');
  });
  test('durationText: 直播 / mm:ss / 时长未知', () => {
    const t = (k, d) => d;
    eq(A.durationText({ live: true }, t), '直播');
    eq(A.durationText({ durationS: 125 }, t), '2:05');
    eq(A.durationText({ durationS: 0 }, t), '时长未知');
    eq(A.durationText(null, t), '');
  });
});
