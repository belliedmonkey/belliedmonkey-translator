// test/bel327-vad-validate-load.test.js — BEL-327：VAD 下载校验加严 + load 失败上报
// + 手动「删掉本地候选再下」的一次限额。
//
// 结构门（真机网络在 npm test 里造不出来，行为真值表见 scripts/test-model-gate.swift）：
//   1. 哈希前先拦 HTTP 失败 / 明显非模型 Content-Type / 大小不符 / 短响应；
//   2. VAD installed() 只认 `.installed-<sha256>` 戳，不再只比大小；
//   3. 建检测器失败发 reason=load，且 ready 只能在指针建起来之后；
//   4. load/other 的手动重试只允许一次「删候选再下」，不是无限重载；
//   5. 现网 VAD / LID / TTS 锚点一个字节都没动。
const fs = require('fs');
const path = require('path');
const { describe, test, ok, eq, deepEq, loadSrc, loadModule } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const SWIFT = read('app/native/speech-bridge.swift');
const GATE = read('app/native/model-gate.swift');
const CFG = read('app/device-models.config.js');
const SHELL = read('src/app/shell-model.js');
const LISTEN = read('src/app/listen-model.js');

function sliceBetween(src, startNeedle, endNeedle) {
  const a = src.indexOf(startNeedle);
  ok(a >= 0, '找不到起点：' + startNeedle);
  const b = src.indexOf(endNeedle, a + startNeedle.length);
  ok(b > a, '找不到终点：' + endNeedle + '（起点 ' + startNeedle + '）');
  return src.slice(a, b);
}

const VAD = sliceBetween(SWIFT, 'final class MTDeviceVad', '#endif');
const VAD_INSTALLED = sliceBetween(VAD, 'private func installed(_ m: Model) -> Bool {', 'func probe(models v: Any?)');
const VAD_INSTALL = sliceBetween(VAD, 'func install(models v: Any?) {', '/// 建检测器');
const VAD_LOAD = sliceBetween(VAD, 'func load() -> Bool {', 'func resetCandidate(');
const VAD_RESET = sliceBetween(VAD, 'func resetCandidate(', 'func reset() {');
const GATE_ANCHOR = sliceBetween(GATE, 'static func validate(', 'static func validateDownloadedFile(');

describe('BEL-327 · 哈希前拦非模型正文（HTTP / MIME / 大小 / 短响应）', () => {
  test('闸门先看 HTTP 成功、Content-Type、声明长度与实际大小', () => {
    ok(/guard \(200\.\.<300\)\.contains\(status\)/.test(GATE_ANCHOR), '闸门没查 HTTP 2xx');
    ok(/isObviousNonModelMIME\(mime\)/.test(GATE_ANCHOR), '闸门没查明显非模型 Content-Type');
    ok(/declaredLength > 0 && declaredLength != expectedSize/.test(GATE_ANCHOR), '闸门没核对 HTTP 声明长度');
    ok(/actualSize != expectedSize/.test(GATE_ANCHOR), '闸门没核对落盘字节数（短响应）');
    ok(/looksLikeTextErrorPage\(head\)/.test(GATE_ANCHOR), '闸门没看正文前缀（Content-Type 撒谎时的 HTML/JSON 错误页）');
  });

  test('HTTP/正文错归 http、大小错归 sha；下载器在移交给哈希之前收尾', () => {
    ok(/case \.http\(let status\):[\s\S]{0,90}100\.\.\.599[\s\S]{0,60}"http:\\\(status\)"[\s\S]{0,30}"http"/.test(GATE),
      'HTTP 非 2xx 失败未按 100...599 归 http:<status> / http');
    ok(/case \.content: return "http"/.test(GATE), '正文失败没归 http');
    ok(/case \.size: return "sha"/.test(GATE), '大小不符/短响应没归 sha（既有 hash 分桶）');
    const finish = sliceBetween(SWIFT, 'didFinishDownloadingTo location: URL)', 'func urlSession(_ s: URLSession, task: URLSessionTask, didCompleteWithError');
    const gateAt = finish.indexOf('MTModelDownloadGate.validate(');
    const keepAt = finish.indexOf('moveItem(at: location, to: keep)');
    ok(gateAt >= 0 && keepAt > gateAt, '下载器没在返回临时文件之前过闸');
    ok(/removeItem\(at: location\)[\s\S]{0,120}settle\(downloadTask, \.failure\(error\)\)/.test(finish),
      '闸门失败后没有删临时文件并收尾');
    ok(/if let gate = error as\? MTModelGateFailure \{ return gate\.protocolCode \}/.test(SWIFT),
      'mtdlCode 没有把闸门的 http/sha 归因带出来');
  });

  test('VAD 走 MTStreamHash.verifyFile（内部先过 MTModelDownloadGate.validateDownloadedFile 再流式 SHA-256，零整包入内存）', () => {
    ok(/MTStreamHash\.verifyFile\(tmp, expectedSha256: f\.sha256, expectedSize: Int64\(f\.size\)\)/.test(VAD_INSTALL),
      'VAD install 没有走 MTStreamHash.verifyFile');
    ok(!/Data\(contentsOf: tmp\)/.test(VAD_INSTALL), 'VAD install 不得再把整文件一次读进内存');
    const verifyFn = sliceBetween(GATE, 'static func verifyFile(', 'enum MTStoragePreflight');
    const gateAt = verifyFn.indexOf('MTModelDownloadGate.validateDownloadedFile(url, expectedSize: expectedSize)');
    const hashAt = verifyFn.indexOf('sha256(fileAt: url)');
    ok(gateAt >= 0 && hashAt > gateAt, 'MTStreamHash.verifyFile 必须先过落盘复核再流式哈希');
    ok(/MTDeviceSpeech\.fetch\(url, expectedSize: Int64\(f\.size\)\)/.test(VAD_INSTALL),
      'VAD fetch 没把清单声明大小交给下载器');
  });
});

describe('BEL-327 · VAD installed() 与 LID 同一条 sha 戳', () => {
  test('installed() 必须见到 .installed-<sha256>，不再只比 size', () => {
    ok(/\.installed-/.test(VAD_INSTALLED), 'VAD installed() 没读安装戳');
    ok(/f\.sha256\.lowercased\(\)/.test(VAD_INSTALLED), '安装戳名没用清单 sha256');
    ok(/attributesOfItem/.test(VAD_INSTALLED), 'installed() 没做文件存在/大小自检');
    ok(!/return fm\.fileExists\(atPath: d\.appendingPathComponent\(m\.model\)\.path\)\s*$/.test(VAD_INSTALLED.trim()),
      'installed() 看起来仍只看模型文件是否存在');
  });

  test('install() 哈希通过后才写戳；同大小坏文件不会带戳', () => {
    const hashGuard = VAD_INSTALL.indexOf('MTStreamHash.verifyFile(tmp, expectedSha256: f.sha256, expectedSize: Int64(f.size))');
    const stamp = VAD_INSTALL.indexOf('createFile(atPath: d.appendingPathComponent(".installed-" + f.sha256.lowercased())');
    ok(hashGuard >= 0 && stamp > hashGuard, '安装戳不是哈希通过后才写');
  });

  test('LID / TTS 既有 .installed-<sha256> 戳逻辑没被拆掉', () => {
    const LID = sliceBetween(SWIFT, 'final class MTDeviceLid', '\n#endif');
    const TTS = sliceBetween(SWIFT, 'final class MTDeviceSpeech', 'static func fetch(');
    ok(/\.installed-" \+ f\.sha256\.lowercased\(\)/.test(LID), 'LID installed() 的 sha 戳丢了');
    ok(/\.installed-" \+ f\.sha256\.lowercased\(\)/.test(TTS), 'TTS installed() 的 sha 戳丢了');
    ok(/createFile\(atPath: stage\.appendingPathComponent\("\.installed-" \+ f\.sha256\.lowercased\(\)\)/.test(LID),
      'LID 解包后的安装戳写入丢了');
  });

  test('现网锚点未改（VAD / LID / TTS）', () => {
    const anchors = [
      [/path: 'silero_vad_v5\.onnx', size: 2313101,\s*sha256: '6b99cbfd39246b6706f98ec13c7c50c6b299181f2474fa05cbc8046acc274396'/, 'VAD v5'],
      [/path: 'speechbrain-ecapa-12lang-onnx-v3\.zip', size: 80105855,\s*sha256: '861e0db3f84f0b46a561ffd925d6c4c28f536591f9e123b4ccd9d48706830120'/, 'LID ECAPA ONNX v3'],
      [/path: 'kokoro-zh-en-k4b-bel471-v1\.zip', size: 65464127,\s*sha256: 'cb4db3d11b5a494667919c83eee493cf0ff2ee987f69e93851ed0109d475b9c3'/, 'TTS Kokoro K4b'],
      [/path: 'paradee-thai-int8-bel414-v1\.zip', size: 7868020,\s*sha256: '4ff5f453552de4c72026b4042d6b0d9afe6c8d09c8dcbc82e42b1cc93e8e7292'/, 'TTS Thai Paradee'],
    ];
    for (const [re, name] of anchors) ok(re.test(CFG), name + ' 的 size/sha256 锚点被改动了');
  });
});

describe('BEL-327 · 建检测器失败 reason=load，不得先报 ready', () => {
  test('load() 失败发 assets-progress failed + vad-state failed 且都是 reason=load', () => {
    ok(/SherpaOnnxCreateVoiceActivityDetector/.test(VAD_LOAD), 'load() 没调 sherpa 建检测器');
    ok(/guard let v = SherpaOnnxCreateVoiceActivityDetector/.test(VAD_LOAD), 'load() 没把建检测器失败当失败分支');
    const failed = VAD_LOAD.slice(VAD_LOAD.indexOf('guard let v = SherpaOnnxCreateVoiceActivityDetector'));
    ok(/"state": "failed", "reason": "load"/.test(failed), 'load 失败没发资产失败 reason=load');
    ok(/vad-state", "state": "failed", "reason": "load"/.test(failed), 'load 失败没发 vad-state failed reason=load');
    ok(failed.indexOf('vad = v') >= 0, '失败分支之前没有成功赋值点，结构可疑');
  });

  test('ready 只在检测器指针建起来之后发；probe/install 不再抢发', () => {
    const create = VAD_LOAD.indexOf('guard let v = SherpaOnnxCreateVoiceActivityDetector');
    const assign = VAD_LOAD.indexOf('vad = v');
    const ready = VAD_LOAD.indexOf('"type": "vad-state", "state": "ready"', assign);
    ok(assign >= 0 && ready > assign, 'load() 在检测器建起来之后没有发 ready');
    ok(!/"state": "ready"/.test(VAD_LOAD.slice(create, assign)),
      'load() 在建检测器/失败分支里抢发了 ready');
    ok(!/"state": "ready"/.test(VAD_INSTALL), 'install() 还在直接发 ready（会绕过 load 失败）');
    ok(!/"state": ok \? "ready" : "assets"/.test(VAD), 'probe() 还在把 installed 直接当 ready');
  });

  test('detector 为空时 accept() 仍退回能量门（不静默改听译行为）', () => {
    ok(/guard let v = vad else \{ return fallback \}/.test(VAD), 'accept() 的 fallback 被拆了');
  });
});

describe('BEL-327 · load/other 手动「删候选再下」只走一次', () => {
  function budgetModule() {
    return loadSrc('src/app/pack-unit.js', 'PackUnit', {}).PackUnit;
  }

  test('预算：load/other 只放行一次；成功后才有下一次；网络失败不放行', () => {
    const b = budgetModule().createVadRepairBudget();
    eq(b.take('load'), true, '第一次 load 应允许删候选');
    eq(b.take('load'), false, '第二次 load 不该再删候选');
    eq(b.take('other'), false, '预算花掉后 other 也不该再删候选');
    eq(b.isSpent(), true, 'isSpent 没反映已花掉');
    b.settle(true);
    eq(b.take('other'), true, '成功装好之后新的失败应重新有且仅有一次机会');
    eq(b.take('other'), false, '重新武装后仍只能一次');
    const c = budgetModule().createVadRepairBudget();
    eq(c.take('network'), false, 'network 不该走删候选');
    eq(c.take('sha'), false, 'sha/hash 不该走删候选（哈希不符会正常再下）');
  });

  test('两个手动重试入口只在用户手势里消费预算', () => {
    const shellGo = sliceBetween(SHELL, 'async function onPacksGo()', 'function onCellWait()');
    ok(/vadRepairBudget\.take\(lastVadFailReason\)/.test(shellGo), '首启包屏手动重试没接删候选预算');
    const listenRetry = sliceBetween(LISTEN, 'async function retryPacks()', '/** 点一下：开 / 停收音');
    ok(/vadRepairBudget\.take\(lastVadFailReason\)/.test(listenRetry), '听译页 retryPacks 没接删候选预算');
    eq((SHELL.match(/vadRepairBudget\.take\(/g) || []).length, 1, '首启路径只应有一个消费点');
    eq((LISTEN.match(/vadRepairBudget\.take\(/g) || []).length, 1, '听译路径只应有一个消费点');
    ok(/lastVadFailReason = String\(\(e && e\.reason\) \|\| ''\)/.test(SHELL), '首启 VAD 失败没记 reason');
    ok(/lastVadFailReason = String\(\(e && e\.reason\) \|\| ''\)/.test(LISTEN), '听译 VAD 失败没记 reason');
    ok(/vadRepairBudget\.settle\(true\)/.test(SHELL) && /vadRepairBudget\.settle\(true\)/.test(LISTEN),
      '成功装好后没有重新武装预算');
  });

  test('原生 vad-reset 只删 VAD 自己的目录并回执；不改 LID/TTS', () => {
    ok(/try\? FileManager\.default\.removeItem\(at: d\)/.test(VAD_RESET), 'vad-reset 没删本地候选');
    ok(/appendingPathComponent\("mt-vad"/.test(VAD), 'VAD 根目录变了（不该碰 mt-lid / TTS）');
    ok(/"type": "vad-reset-done", "req": req/.test(VAD_RESET), 'vad-reset 没有回执');
    ok(/case "vad-reset":/.test(SWIFT), '消息分发里没有 vad-reset');
  });

  test('NativeSpeech.resetVad 等原生回执后才 resolve；失败原因可透传', async () => {
    const posted = [];
    const window = { webkit: { messageHandlers: { mtSpeech: { postMessage: (m) => posted.push(m) } } } };
    const NS = loadModule('../app/native-speech.js', { window }).NativeSpeech;
    const p = NS.resetVad({ dir: 'silero-vad' });
    eq(posted.length, 1, 'resetVad 没发消息');
    eq(posted[0].type, 'vad-reset', 'resetVad 发的不是 vad-reset');
    ok(posted[0].req, 'resetVad 没带 req');
    NS._fromNative({ type: 'vad-reset-done', req: posted[0].req });
    eq(await p, true, '回执到了 resetVad 还应 resolve true');
    eq(NS.vadResult().reason, 'assets', '删完候选后探测结论仍是旧的 ready/load');
  });

  test('ensureVad 收到 reason=load 的失败事件会 reject load（不会假成功）', async () => {
    const posted = [];
    const window = { webkit: { messageHandlers: { mtSpeech: { postMessage: (m) => posted.push(m) } } } };
    const NS = loadModule('../app/native-speech.js', { window }).NativeSpeech;
    const p = NS.ensureVad({ dir: 'silero-vad' }, () => {});
    NS._fromNative({ type: 'assets-progress', kind: 'vad', locale: 'vad', fraction: 0, state: 'failed', reason: 'load' });
    NS._fromNative({ type: 'vad-state', state: 'failed', reason: 'load' });
    let err = null;
    await p.then(() => {}, (e) => { err = e; });
    ok(err && err.reason === 'load', 'ensureVad 没把 reason=load 带出来：' + JSON.stringify(err));
  });
});

describe('BEL-327 · 构建接线', () => {
  test('model-gate 随 speech-bridge 一起贴进 ViewController，且在它之前', () => {
    const sync = read('scripts/sync-app-assets.js');
    const gate = sync.indexOf("src: 'model-gate.swift'");
    const speech = sync.indexOf("src: 'speech-bridge.swift'");
    ok(gate >= 0, 'BLOCKS 里没有 model-gate.swift');
    ok(gate < speech, 'model-gate 必须在 speech-bridge 之前贴入');
    ok(/mt-model-gate/.test(sync), 'BLOCKS 的 name 不是 mt-model-gate');
  });
  test('真值表有可重复的编译入口（npm run test:model-gate）', () => {
    const pkg = JSON.parse(read('package.json'));
    ok(/swiftc app\/native\/model-gate\.swift scripts\/test-model-gate\.swift/.test(pkg.scripts['test:model-gate']),
      'package.json 缺 test:model-gate');
  });
});
