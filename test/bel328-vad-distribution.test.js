// test/bel328-vad-distribution.test.js — BEL-328：VAD 与 LID 同一套分发/换边
//
// 本令只做「票面里、且不改生产分发」的部分：
//   1. 客户端 VAD 清单有 `urlAlt`（两个 flavor 都走同一条中继），mtDeviceVadFor 按 flavor 解成字符串；
//   2. VAD 下载走 LID 既有的 ModelSources urlAlt 链，不另起并行状态机；
//   3. 仓库里能看到 VAD 的中继选源目标稿，并写明现网仍是固定 302、?src=other 不换边；
//   4. TLS 排查有书面结论（未定因/未复现，不把小样本写成根因）。
//
// 这里钉的是**仓库与客户端**；不宣称现网已经换边、不宣称国际源已有对象。
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq, loadModule } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const CFG = read('app/device-models.config.js');
const SOURCES = read('app/model-sources.js');
const SHELL = read('src/app/shell-model.js');
const LISTEN = read('src/app/listen-model.js');
const RELAY = JSON.parse(read('deploy/models-relay/sources.json'));
const CADDY = read('deploy/models-relay/Caddyfile.target');
const RELAY_README = read('deploy/models-relay/README.md');
const TLS_DOC = read('docs/bel328-vad-relay-tls-triage.md');

const RELAY_VAD_CHINA = 'https://api.belliedmonkey.com/models/silero_vad_v5.onnx';
const RELAY_VAD_GLOBAL = 'https://api.belliedmonkey.cc/models/silero_vad_v5.onnx';
const RELAY_ALT_CHINA = RELAY_VAD_CHINA + '?src=other';
const RELAY_ALT_GLOBAL = RELAY_VAD_GLOBAL + '?src=other';
const VAD_SHA = '6b99cbfd39246b6706f98ec13c7c50c6b299181f2474fa05cbc8046acc274396';

describe('BEL-328 · VAD 清单与 flavor 解析', () => {
  const M = loadModule('../app/device-models.config.js', { window: {} });

  test('VAD 两个 flavor 的 url / urlAlt 都只写对应自家中继；urlAlt 逐字是 ?src=other', () => {
    const raw = M.MT_DEVICE_VAD.files[0];
    deepEq(raw.url, { global: RELAY_VAD_GLOBAL, china: RELAY_VAD_CHINA });
    deepEq(raw.urlAlt, { global: RELAY_ALT_GLOBAL, china: RELAY_ALT_CHINA });
    for (const [flavor, wantUrl, wantAlt, wantPrefix] of [
      ['china', RELAY_VAD_CHINA, RELAY_ALT_CHINA, /^https:\/\/api\.belliedmonkey\.com\/models\//],
      ['global', RELAY_VAD_GLOBAL, RELAY_ALT_GLOBAL, /^https:\/\/api\.belliedmonkey\.cc\/models\//],
    ]) {
      const f = M.mtDeviceVadFor(flavor).files[0];
      eq(f.url, wantUrl, flavor + ' url');
      eq(f.urlAlt, wantAlt, flavor + ' urlAlt');
      ok(wantPrefix.test(f.url), flavor + ' url 不是预期中继');
      ok(wantPrefix.test(f.urlAlt), flavor + ' urlAlt 不是预期中继');
      if (flavor === 'china') {
        ok(!/api\.belliedmonkey\.cc/.test(f.url + f.urlAlt), 'china 泄漏了 api.belliedmonkey.cc');
      }
      ok(!/modelscope|huggingface|hf-mirror|cdn-lfs|github/i.test(f.url + f.urlAlt), flavor + ' 直连第三方托管');
    }
  });

  test('mtDeviceVadFor 把 urlAlt 解成字符串（与 mtDeviceLidModelsFor 同形）', () => {
    for (const flavor of ['china', 'global']) {
      const vad = M.mtDeviceVadFor(flavor).files[0];
      const lid = M.mtDeviceLidModelsFor(flavor).files[0];
      eq(typeof vad.url, 'string', flavor + ' VAD url 不是字符串');
      eq(typeof vad.urlAlt, 'string', flavor + ' VAD urlAlt 不是字符串');
      eq(typeof lid.urlAlt, 'string', flavor + ' LID urlAlt 不是字符串');
      ok(vad.urlAlt.indexOf('silero_vad_v5.onnx') >= 0, flavor + ' VAD urlAlt 路径不对');
    }
  });

  test('VAD v5 的 size / sha256 锚点（BEL-415 晋升）', () => {
    ok(/path: 'silero_vad_v5\.onnx', size: 2313101,\s*sha256: '6b99cbfd39246b6706f98ec13c7c50c6b299181f2474fa05cbc8046acc274396'/.test(CFG),
      'VAD v5 锚点被改动了');
    eq(M.MT_DEVICE_VAD.files[0].size, 2313101);
    eq(M.MT_DEVICE_VAD.files[0].sha256, VAD_SHA);
  });

  test('BEL-269 / 327 / 326 的既有锚点没被拆（LID / TTS / SenseVoice）', () => {
    const anchors = [
      [/path: 'speechbrain-ecapa-12lang-onnx-v3\.zip', size: 80105855,\s*sha256: '861e0db3f84f0b46a561ffd925d6c4c28f536591f9e123b4ccd9d48706830120'/, 'LID ECAPA ONNX v3'],
      [/path: 'kokoro-zh-en-k4b-bel471-v1\.zip', size: 65464127,\s*sha256: 'cb4db3d11b5a494667919c83eee493cf0ff2ee987f69e93851ed0109d475b9c3'/, 'TTS Kokoro K4b'],
      [/path: 'paradee-thai-int8-bel414-v1\.zip', size: 7868020,\s*sha256: '4ff5f453552de4c72026b4042d6b0d9afe6c8d09c8dcbc82e42b1cc93e8e7292'/, 'TTS Thai Paradee'],
      [/path: 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-bel473-v51\.zip',[\s\S]{0,220}?size: 160284411,[\s\S]{0,80}?sha256: 'd4ccb57add2b548bcbadb57bacb40e0e46b8dfc13ddb84ca933030c81f04d994'/, 'SenseVoice v5.1'],
    ];
    for (const [re, name] of anchors) ok(re.test(CFG), name + ' 的 size/sha256 锚点被改动了');
  });
});

describe('BEL-328 · VAD 下载走 LID 既有 urlAlt 链', () => {
  test('ModelSources 查表把 vad / turn / asr 与 tts/lid 放同一张表', () => {
    ok(/kind=in\.\(tts,lid,vad(?:,[^)]+)?\)/.test(SOURCES), 'bt_model_sources 查询没有 vad');
    ok(/kind=in\.\([^)]*\basr\b[^)]*\)/.test(SOURCES), 'bt_model_sources 查询没有 asr（BEL-455）');
    ok(/urlAlt/.test(SOURCES), 'ModelSources 里没有 urlAlt 兜底');
  });

  test('三处 VAD 下载入口都接 ModelSources.run(spec[0])，失败才回直调', () => {
    const entries = SHELL.match(/ModelSources\.run\(\[vad\][\s\S]{0,260}?NativeSpeech\.ensureVad\(spec\[0\]/g) || [];
    eq(entries.length, 1, '首启包屏 VAD 没走 ModelSources');
    const listenRuns = LISTEN.match(/ModelSources\.run\(\[(?:vad|vm)\][\s\S]{0,260}?NativeSpeech\.ensureVad\(spec\[0\]/g) || [];
    eq(listenRuns.length, 2, '听译页两处 VAD 下载没有都走 ModelSources');
    ok((SHELL.match(/packTierFromAttempts\(r\.attempts\)/g) || []).length >= 2, 'VAD/LID 失败 tier 没有记录');
    ok((LISTEN.match(/packTierFromAttempts\(r\.attempts\)/g) || []).length >= 2, '听译两处 VAD 失败 tier 没有记录');
    ok(/ModelSources\.run\(\[lid\]/.test(SHELL), '首启 LID 既有 ModelSources 路径被拆了');
    ok(/NativeSpeech\.ensureLid\(lm/.test(LISTEN), '听译 LID 既有直调路径被拆了');
  });

  test('BEL-327 的删候选预算 / 失败原因记录仍在', () => {
    ok(/vadRepairBudget\.take\(lastVadFailReason\)/.test(SHELL), '首启 VAD 删候选预算丢了');
    ok(/vadRepairBudget\.take\(lastVadFailReason\)/.test(LISTEN), '听译 VAD 删候选预算丢了');
    ok(/lastVadFailReason = String\(\(e && e\.reason\) \|\| ''\)/.test(SHELL), '首启 VAD 失败原因丢了');
    ok(/lastVadFailReason = String\(\(e && e\.reason\) \|\| ''\)/.test(LISTEN), '听译 VAD 失败原因丢了');
  });
});

describe('BEL-328 · 仓库里的中继选源目标稿（只写入仓库）', () => {
  test('VAD 与 LID 在 sources.json 里同形：同 kind 维度、默认/换边关系相反', () => {
    const lid = RELAY.files['speechbrain-ecapa-voxlingua107.zip'];
    const lidV3 = RELAY.files['speechbrain-ecapa-12lang-v3.zip'];
    const vad = RELAY.files['silero_vad.onnx'];
    const vadV5 = RELAY.files['silero_vad_v5.onnx'];
    ok(lid && lidV3 && vad && vadV5, 'sources.json 缺 LID(v1/v3) 或 VAD(v4/v5) 条目');
    deepEq(Object.keys(lidV3).sort(), Object.keys(lid).sort(), 'LID v3 与既有 LID 字段不同形');
    eq(lidV3.kind, 'lid');
    eq(lidV3.handle, '/models/speechbrain-ecapa-12lang-v3.zip');
    deepEq(lidV3.default, lid.default);
    deepEq(lidV3.other, lid.other);
    deepEq(Object.keys(vad).sort(), Object.keys(lid).sort(), 'VAD 与 LID 的选源字段不同形');
    deepEq(Object.keys(vadV5).sort(), Object.keys(lid).sort(), 'VAD v5 与 LID 的选源字段不同形');
    eq(vad.kind, 'vad');
    eq(vadV5.kind, 'vad');
    eq(lid.kind, 'lid');
    deepEq(vad.default, { china: 'cn', global: 'intl' });
    deepEq(vad.other, { china: 'intl', global: 'cn' });
    deepEq(vad.default, lid.default);
    deepEq(vad.other, lid.other);
    deepEq(vadV5.default, lid.default);
    deepEq(vadV5.other, lid.other);
    eq(vad.handle, '/models/silero_vad.onnx');
    eq(vadV5.handle, '/models/silero_vad_v5.onnx');
    eq(vad.response, '302');
    eq(vadV5.response, '302');
  });

  test('目标稿 Caddyfile 两条都是 reverse_proxy（不是固定 redir）', () => {
    ok(/handle \/models\/silero_vad\.onnx \{[\s\S]*?reverse_proxy bt-models:8000[\s\S]*?header_up X-Real-IP/.test(CADDY),
      'VAD handle 不是 bt-models 按 IP 选源');
    ok(/handle \/models\/silero_vad_v5\.onnx \{[\s\S]*?reverse_proxy bt-models:8000[\s\S]*?header_up X-Real-IP/.test(CADDY),
      'VAD v5 handle 不是 bt-models 按 IP 选源');
    ok(/handle \/models\/speechbrain-ecapa-voxlingua107\.zip \{[\s\S]*?reverse_proxy bt-models:8000[\s\S]*?header_up X-Real-IP/.test(CADDY),
      'LID handle 不是 bt-models 按 IP 选源');
    ok(/handle \/models\/speechbrain-ecapa-12lang-v3\.zip \{[\s\S]*?reverse_proxy bt-models:8000[\s\S]*?header_up X-Real-IP/.test(CADDY),
      'LID v3 handle 不是 bt-models 按 IP 选源');
    ok(!/^\s*redir\s/m.test(CADDY), '目标片段里仍有固定 redir');
  });

  test('README 写明现网差异：仍固定 302、?src=other 仍不换边、本 PR 未部署', () => {
    ok(/固定\s*302/.test(RELAY_README), 'README 没写现网仍是固定 302');
    ok(/\?src=other[^\n]*不(?:会)?换边|换边不生效/.test(RELAY_README), 'README 没写现网 ?src=other 仍不换边');
    ok(/不部署|未部署/.test(RELAY_README), 'README 没写本 PR 不部署');
    ok(/不重载 Caddy|不改生产/.test(RELAY_README), 'README 没写不改生产');
    ok(!/modelscope\.cn|huggingface\.co|hf-mirror/.test(read('deploy/models-relay/sources.json')
      + CADDY + RELAY_README), '公开目标稿写入了真实上游地址');
  });
});

describe('BEL-328 · TLS 只读排查书面结论', () => {
  test('结论是「未定因/未复现」，不把小样本写成根因', () => {
    ok(/没有定因|未定因/.test(TLS_DOC), 'TLS 文档没有明确「未定因」');
    ok(/没有复现|未复现/.test(TLS_DOC), 'TLS 文档没有明确「未复现」');
    ok(/不能写成「国际链路坏了」|不能写成「中继 VAD TLS 配置有错」/.test(TLS_DOC), 'TLS 文档没有禁止误结论');
    ok(/第一跳|目标 CDN/.test(TLS_DOC), 'TLS 文档没有区分第一跳/目标 CDN');
    ok(/2\/6|小样本/.test(TLS_DOC), 'TLS 文档没有交代小样本');
  });

  test('文档记录了杭州方向无断开与现网响应差异', () => {
    ok(/20× 302|20 次 HEAD/.test(TLS_DOC) || /30 次 HEAD/.test(TLS_DOC), 'TLS 文档缺少样本数');
    ok(/cache-control: no-store/.test(TLS_DOC) && /via/.test(TLS_DOC), 'TLS 文档缺少响应头差异');
    ok(/TLS 1\.3|TLSv1\.3/.test(TLS_DOC), 'TLS 文档缺少 TLS 版本');
  });
});
