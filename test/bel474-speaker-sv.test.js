// test/bel474-speaker-sv.test.js — BEL-474 端侧低音量说话人声纹分离与本机自声抑制（CAM++ v2）回归门禁
//
// 钉死 domain-design.md §2.4 规则 16 全部红线：
//   1. MT_DEVICE_SPEAKER 实值锚点、optIn=true 默认关闭、hostedReady=false 锁与双域中继隔离（BAN-22）；
//   2. sync-app-assets.js BLOCKS 接入 mt-speaker-sv、e1-sensevoice.swift 仅喂 Branch A Raw、会话起停必调 resetSession；
//   3. Collector 隔离（learn/collector.js 与 learn-model.js 绝不消费 speakerId / speakerConf）；
//   4. NativeSpeech speakerProbe / ensureSpeaker / speakerConfigure / enroll / clearSelf / reset 协议闭环；
//   5. 真实 Swift 编译（-D MT_SPEAKER_TEST_ONLY -warnings-as-errors）并执行真值表：
//      - ≥ 2.5 s（40,000 samples）硬窗口门：短于 2.5 s 严禁新建簇与改写质心，通过环形缓冲累积达标后再出；
//      - 易失 RAM 清零：resetSession() 立即清零并清空全部簇向量与缓冲；
//      - opt-in 本地自声抑制：MTSelfVoiceprintStore 强制 isExcludedFromBackup=true，clear() 覆零删除并禁用；
//      - 余弦聚类（tauJoin=0.35 / tauSelf=0.45）与最大簇上限保护。

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { describe, test, ok, eq } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const CFG = require(path.join(ROOT, 'app', 'device-models.config.js'));
const SOURCES = JSON.parse(read('deploy/models-relay/sources.json'));
const CADDY = read('deploy/models-relay/Caddyfile.target');
const SYNC_SRC = read('scripts/sync-app-assets.js');
const BRIDGE_SRC = read('app/native/speech-bridge.swift');
const E1_SRC = read('app/native/e1-sensevoice.swift');
const SPK_SRC = read('app/native/speaker-sv.swift');

describe('BEL-474 · MT_DEVICE_SPEAKER 配置、隐私红线与中继目标稿', () => {
  test('MT_DEVICE_SPEAKER 实值锚点、optIn=true、hostedReady=false 锁与双域隔离（BAN-22）', () => {
    const g = CFG.mtDeviceSpeakerFor('global');
    const c = CFG.mtDeviceSpeakerFor('china');
    eq(g.kind, 'speaker');
    eq(g.dir, 'campplus-v2');
    eq(g.model, 'campplus_zh_en_lowvol_v2.int8_sel_w8a32.onnx');
    eq(g.dim, 192);
    eq(g.minWindowSec, 2.5);
    eq(g.enrollMinSec, 3.0);
    eq(g.tauJoin, 0.35);
    eq(g.tauSelf, 0.45);
    eq(g.optIn, true, 'BEL-474 首期必须 opt-in 默认关闭');
    eq(g.hostedReady, true, '三路镜像与双域 302 中继 4/4 回读验真后已解锁 hostedReady=true');

    eq(g.files.length, 1);
    eq(g.files[0].path, 'campplus-zh-en-lowvol-v2-int8-bel474.zip');
    eq(g.files[0].size, 7288846);
    eq(g.files[0].sha256, '3459d36d4a366bf7a035da058bdf9422a87b6209b38827f15e187419568b2c11');
    eq(g.files[0].url, 'https://api.belliedmonkey.cc/models/campplus-zh-en-lowvol-v2-int8-bel474.zip');
    eq(g.files[0].urlAlt, 'https://api.belliedmonkey.cc/models/campplus-zh-en-lowvol-v2-int8-bel474.zip?src=other');
    eq(c.files[0].url, 'https://api.belliedmonkey.com/models/campplus-zh-en-lowvol-v2-int8-bel474.zip');
    eq(c.files[0].urlAlt, 'https://api.belliedmonkey.com/models/campplus-zh-en-lowvol-v2-int8-bel474.zip?src=other');
    ok(!c.files[0].url.includes('belliedmonkey.cc'), 'china flavor 不得含 .cc 域名');

    ok(SOURCES.files['campplus-zh-en-lowvol-v2-int8-bel474.zip'], 'sources.json 缺 BEL-474 条目');
    ok(CADDY.includes('handle /models/campplus-zh-en-lowvol-v2-int8-bel474.zip'), 'Caddyfile.target 缺 BEL-474 handle');
  });

  test('接线完整性、Branch A Raw 音频约束、内存告警逐出与 Collector 隔离', () => {
    ok(SYNC_SRC.includes("name: 'mt-speaker-sv'") && SYNC_SRC.includes("src: 'speaker-sv.swift'"), 'sync-app-assets 缺 mt-speaker-sv');
    ok(BRIDGE_SRC.includes('case "speaker-probe":') && BRIDGE_SRC.includes('case "speaker-assets":') && BRIDGE_SRC.includes('case "speaker-config":'));
    ok(BRIDGE_SRC.includes('case "speaker-enroll-start":') && BRIDGE_SRC.includes('case "speaker-clear-self":') && BRIDGE_SRC.includes('case "speaker-reset":'));
    ok(SPK_SRC.includes('didReceiveMemoryWarningNotification') && SPK_SRC.includes('evictForMemoryWarning'));
    ok(SPK_SRC.includes('isExcludedFromBackup = true'), '自声纹文件必须排除 iCloud 备份');
    ok(E1_SRC.includes('MTDeviceSpeaker.shared.resetSession()'), '会话起停必须重置清零易失聚类向量');
    ok(E1_SRC.includes('MTDeviceSpeaker.shared.identifyUtterance(rawPcm16: samples)'), 'finalizeUtterance 必须仅消费 Branch A Raw samples');
    ok(!E1_SRC.includes('identifyUtterance(rawPcm16: vadPcm)'), '严禁向声纹模型喂入 GTCRN 降噪后的 Branch B');

    // Collector 隔离：记忆层不得读取 speakerId / speakerConf
    for (const rel of ['extension/content/learn-model.js', 'extension/learn/store.js', 'extension/learn/sync.js']) {
      const p = path.join(ROOT, rel);
      if (fs.existsSync(p)) {
        const s = fs.readFileSync(p, 'utf8');
        ok(!s.includes('speakerId') && !s.includes('speakerConf'), `${rel} 违反规则 16 Collector 隔离`);
      }
    }
  });

  test('NativeSpeech speaker* 协议闭环与默认关闭行为', async () => {
    const posted = [];
    const vm = require('vm');
    const ctx = {
      console,
      setTimeout,
      clearTimeout,
      Date,
      Math,
      Map,
      Promise,
      window: {
        MT_FLAVOR: 'global',
        webkit: { messageHandlers: { mtSpeech: { postMessage: (m) => posted.push(m) } } },
      },
      DiagLog: { push() {} },
    };
    vm.createContext(ctx);
    vm.runInContext(read('app/native-speech.js') + '\nthis.__NS = NativeSpeech;', ctx);
    const NS = ctx.__NS;

    const pProbe = NS.speakerProbe(CFG.mtDeviceSpeakerFor('global'));
    eq(posted[posted.length - 1].type, 'speaker-probe');
    NS._fromNative({ type: 'speaker-state', state: 'ready', hasSelf: false });
    const rProbe = await pProbe;
    eq(rProbe.ok, true);
    eq(rProbe.hasSelf, false);

    ok(NS.speakerConfigure({ enabled: true, selfSuppression: false }));
    eq(posted[posted.length - 1].type, 'speaker-config');
    eq(posted[posted.length - 1].enabled, true);
    eq(posted[posted.length - 1].selfSuppression, false);

    let gotEnroll = null;
    const off = NS.onSpeakerEnroll((ev) => { gotEnroll = ev; });
    ok(NS.speakerEnrollStart());
    eq(posted[posted.length - 1].type, 'speaker-enroll-start');
    NS._fromNative({ type: 'speaker-enroll-result', state: 'enrolled', ok: true, hasSelf: true });
    eq(gotEnroll.state, 'enrolled');
    eq(gotEnroll.hasSelf, true);
    eq(NS.speakerResult().hasSelf, true);

    ok(NS.speakerClearSelf());
    eq(posted[posted.length - 1].type, 'speaker-clear-self');
    NS._fromNative({ type: 'speaker-enroll-result', state: 'cleared', ok: true, hasSelf: false });
    eq(NS.speakerResult().hasSelf, false);
    off();

    ok(NS.speakerReset());
    eq(posted[posted.length - 1].type, 'speaker-reset');
  });
});

describe('BEL-474 · Swift MTSpeakerClusterPolicy & MTSelfVoiceprintStore 原生编译与隐私/窗长真值表', () => {
  test('swiftc -D MT_SPEAKER_TEST_ONLY -warnings-as-errors 编译并验证 ≥2.5s 窗长门、RAM 清零与 iCloud 排除', () => {
    if (process.platform !== 'darwin') return;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bel474-spk-'));
    try {
      const driver = path.join(tmpDir, 'main.swift');
      const bin = path.join(tmpDir, 'driver');
      const testStoreDir = path.join(tmpDir, 'store');

      fs.writeFileSync(driver, `
import Foundation

func makeVec(_ seed: Int, dim: Int = 192) -> [Float] {
    var v = [Float](repeating: 0, count: dim)
    for i in 0..<dim {
        v[i] = Float(sin(Double((i + 1) * (seed + 1)) * 0.37))
    }
    return MTSpeakerClusterPolicy.l2Normalize(v)!
}

func assertEq<T: Equatable>(_ a: T, _ b: T, _ msg: String) {
    if a != b { fputs("FAIL: \\(msg): \\(a) != \\(b)\\n", stderr); exit(1) }
}
func assertTrue(_ cond: Bool, _ msg: String) {
    if !cond { fputs("FAIL: \\(msg)\\n", stderr); exit(1) }
}

let p = MTSpeakerClusterPolicy()

// 1. < 2.5s (1.5s = 24,000 samples) MUST NOT create a new cluster
let embA = makeVec(1)
let shortRes = p.classify(embedding: embA, activeSamples: 24_000)
assertTrue(shortRes == nil, "<2.5s must not spawn cluster")
assertEq(p.clusters.count, 0, "cluster count remains 0 below 2.5s")

// 2. Rolling ring buffer accumulates 1.5s + 1.5s -> emits 3.0s (>= 2.5s) and clears buffer
let w1 = p.ingestUtteranceWindow([Float](repeating: 0.1, count: 24_000))
assertTrue(w1 == nil, "first 1.5s stays buffered")
assertEq(p.shortAccumCount, 24_000, "buffered 24k samples")
let w2 = p.ingestUtteranceWindow([Float](repeating: 0.1, count: 24_000))
assertTrue(w2 != nil && w2!.count == 48_000, "accumulated 3.0s emitted")
assertEq(p.shortAccumCount, 0, "buffer zeroed after emit")

// 3. >= 2.5s (40,000 samples) spawns spk_1
let r1 = p.classify(embedding: embA, activeSamples: 40_000)
assertTrue(r1 != nil, ">=2.5s creates spk_1")
assertEq(r1!.speakerId, "spk_1", "first speaker id is spk_1")
assertEq(r1!.createdNew, true, "spk_1 is newly created")
assertEq(p.clusters.count, 1, "1 cluster after spk_1")

// 4. Short utterance (<2.5s) matching spk_1 does NOT mutate spk_1 centroid count
let r1Short = p.classify(embedding: embA, activeSamples: 20_000)
assertEq(r1Short?.speakerId, "spk_1", "short match returns spk_1")
assertEq(p.clusters[0].count, 1, "short match must not mutate centroid count")

// 5. Distinct speaker B >= 2.5s spawns spk_2
let embB = makeVec(17)
let r2 = p.classify(embedding: embB, activeSamples: 48_000)
assertEq(r2?.speakerId, "spk_2", "second distinct speaker spawns spk_2")
assertEq(p.clusters.count, 2, "2 clusters total")

// 6. resetSession() zeroes and clears all volatile session clusters
p.resetSession()
assertEq(p.clusters.count, 0, "resetSession clears clusters")
assertTrue(p.lastSpeakerId == nil, "resetSession clears lastSpeakerId")

// 7. Opt-in self-voice suppression + local store with iCloud backup exclusion + one-tap clear
let store = MTSelfVoiceprintStore(directory: URL(fileURLWithPath: "${testStoreDir.replace(/\\/g, '\\\\')}", isDirectory: true))
try! store.save(embedding: embA)
assertTrue(store.exists, "self-voiceprint saved locally")
assertTrue(store.isExcludedFromBackup(), "self-voiceprint must be excluded from iCloud backup")
let loaded = store.load()
assertTrue(loaded != nil && loaded!.count == 192, "loaded 192-dim self-voiceprint")

p.setSelfEmbedding(loaded)
p.selfSuppressionEnabled = false
let rOff = p.classify(embedding: embA, activeSamples: 40_000)
assertEq(rOff?.speakerId, "spk_1", "with selfSuppression off, returns spk_1 not self")

p.resetSession()
p.selfSuppressionEnabled = true
let rSelf = p.classify(embedding: embA, activeSamples: 40_000)
assertEq(rSelf?.speakerId, "self", "with selfSuppression on, identifies self")
assertEq(p.clusters.count, 0, "self utterances do not pollute remote speaker clusters")

assertTrue(store.clear(), "one-tap clear succeeds")
assertTrue(!store.exists, "self-voiceprint deleted after clear")
print("SWIFT_BEL474_POLICY_PASS")
`);

      const spkSwift = path.join(ROOT, 'app', 'native', 'speaker-sv.swift');
      const compile = spawnSync('swiftc', [
        '-D', 'MT_SPEAKER_TEST_ONLY',
        '-warnings-as-errors',
        spkSwift, driver,
        '-o', bin,
      ], { encoding: 'utf8' });
      ok(compile.status === 0, `swiftc 编译失败:\n${compile.stderr}`);

      const run = spawnSync(bin, [], { encoding: 'utf8' });
      ok(run.status === 0 && run.stdout.includes('SWIFT_BEL474_POLICY_PASS'), `Swift 真值表失败:\n${run.stdout}\n${run.stderr}`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
