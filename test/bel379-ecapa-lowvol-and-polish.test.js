// test/bel379-ecapa-lowvol-and-polish.test.js — BEL-379 regression guards:
//   1. ECAPA LID trailing sliding window + bounded mel buffer + directional changeCap sign check
//   2. iOS cold-launch adaptive canvas (zero <0.5s white WKWebView flash) & Home pre-reveal hydration
//   3. Single checkmark on Live Subtitles capture toggle (no `[☑] ✓` duplicate)
//   4. MTSubtitleBar & subShow defense-in-depth against blank partial flash during pending MT
//   5. Conversation empty-state copy updated across all 13 locales (zero stale `↔` / `双方随便说`)
//   6. Narrow `#signin-why` orphan prevention (`text-wrap: pretty`) & wide `.subs-stage` overflow guard
const fs = require('fs');
const os = require('os');
const path = require('path');
const { describe, test, ok, eq } = require('./harness');
const { patchViewController, patchIosWebViewStoryboard } = require('../scripts/sync-app-assets.js');

const ROOT = path.join(__dirname, '..');
const LOCALES = ['ar', 'de', 'en', 'es', 'fr', 'hi', 'ja', 'ko', 'pt_BR', 'ru', 'th', 'zh_CN', 'zh_TW'];
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

describe('BEL-379 · ECAPA LID trailing window & directional switch guard', () => {
  const lidSwift = read('app/native/lid-ecapa.swift');

  test('MTEcapaLid.scores reads trailing capFrames slice (not frame-0 prefix) and bounds mel growth', () => {
    const scoresStart = lidSwift.indexOf('private func scores(capFrames: Int)');
    ok(scoresStart >= 0, 'scores(capFrames:) missing in lid-ecapa.swift');
    const scoresBody = lidSwift.slice(scoresStart, scoresStart + 900);
    ok(/melFrames\s*-\s*capFrames/.test(scoresBody),
      'scores(capFrames:) must slice the trailing window (melFrames - capFrames), not fixed frame-0 prefix');
    ok(/maxMelFrames/.test(lidSwift),
      'MTEcapaLid must cap rolling mel buffer with maxMelFrames so continuous speech stays O(1)');
  });

  test('MTLidPolicy.decide verifies changeCap LLR agrees in direction with primary window', () => {
    const decideStart = lidSwift.indexOf('static func decide(_ i: Input)');
    ok(decideStart >= 0, 'MTLidPolicy.decide missing');
    const decideBody = lidSwift.slice(decideStart, decideStart + 1400);
    ok(!/abs\(s2\.llr\)\s*>=\s*changeThreshold/.test(decideBody),
      'changeCap guard must check signed direction, not unsigned abs(s2.llr) >= changeThreshold');
    ok(/s2\.llr\s*>=\s*changeThreshold/.test(decideBody) && /s2\.llr\s*<=\s*-changeThreshold/.test(decideBody),
      'changeCap guard must enforce signed threshold matching sc.llr direction');
  });
});

describe('BEL-379 · Defect 1: iOS cold-launch white flash & Home hydration shift', () => {
  const IOS_STORYBOARD = `<?xml version="1.0" encoding="UTF-8"?>
<document type="com.apple.InterfaceBuilder3.CocoaTouch.Storyboard.XIB" version="3.0">
    <scenes>
        <scene sceneID="tne-QT-ifu">
            <objects>
                <viewController id="BYZ-38-t0r" customClass="ViewController">
                    <view key="view" contentMode="scaleToFill" id="8bC-Xf-vdC">
                        <rect key="frame" x="0.0" y="0.0" width="414" height="896"/>
                        <subviews>
                            <wkWebView contentMode="scaleToFill" fixedFrame="YES" translatesAutoresizingMaskIntoConstraints="NO" id="RDB-ib-igF">
                                <rect key="frame" x="0.0" y="0.0" width="414" height="896"/>
                            </wkWebView>
                        </subviews>
                        <viewLayoutGuide key="safeArea" id="6Tk-OE-BBY"/>
                    </view>
                </viewController>
            </objects>
        </scene>
    </scenes>
</document>`;

  const VC_TEMPLATE = [
    'import WebKit',
    'class ViewController {',
    '    func viewDidLoad() {',
    '        super.viewDidLoad()',
    '',
    '        self.webView.navigationDelegate = self',
    '        self.webView.scrollView.isScrollEnabled = false',
    '        self.webView.configuration.userContentController.add(self, name: "controller")',
    '    }',
    '}',
  ].join('\n');

  test('patchViewController configures adaptive Organic canvas and non-opaque WKWebView on iOS', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-bel379-vc-'));
    fs.writeFileSync(path.join(dir, 'ViewController.swift'), VC_TEMPLATE);
    patchViewController(dir);
    const out = fs.readFileSync(path.join(dir, 'ViewController.swift'), 'utf8');
    ok(out.includes('mtFresh.isOpaque = false'), 'iOS WKWebView must set isOpaque = false to prevent white backing flash');
    ok(out.includes('mtFresh.backgroundColor = mtCanvas'), 'iOS WKWebView must use adaptive mtCanvas background');
    ok(out.includes('mtFresh.scrollView.backgroundColor = mtCanvas'), 'iOS scrollView must use adaptive mtCanvas');
    ok(out.includes('self.view.backgroundColor = mtCanvas'), 'iOS root view must use adaptive mtCanvas');
    ok(out.includes('underPageBackgroundColor = mtCanvas'), 'iOS WKWebView must set underPageBackgroundColor for dark status bar');
    const second = patchViewController(dir);
    const out2 = fs.readFileSync(path.join(dir, 'ViewController.swift'), 'utf8');
    eq(out2, out, 'iOS canvas patch must be idempotent: ' + second);
  });

  test('patchIosWebViewStoryboard assigns adaptive systemBackgroundColor on root view', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-bel379-sb-'));
    const sbDir = path.join(root, 'iOS (App)', 'Base.lproj');
    fs.mkdirSync(sbDir, { recursive: true });
    const sbPath = path.join(sbDir, 'Main.storyboard');
    fs.writeFileSync(sbPath, IOS_STORYBOARD);
    patchIosWebViewStoryboard(root);
    const xml = fs.readFileSync(sbPath, 'utf8');
    ok(xml.includes('systemColor="systemBackgroundColor"'),
      'iOS Main.storyboard root view must declare adaptive systemBackgroundColor to match LaunchScreen in Dark Mode');
  });

  test('#engine-status starts hidden and show(session) hydrates counts & avatar before revealing #signed-in', () => {
    const shellJsx = read('src/app/AppShell.jsx');
    ok(/<div className="status" id="engine-status" hidden>/.test(shellJsx),
      '#engine-status must start hidden so signed-in Home does not shift upward by 38px after reveal');
    const shellModel = read('src/app/shell-model.js');
    const hydStart = shellModel.indexOf('async function hydrateSignedInHome(session)');
    ok(hydStart > 0, 'hydrateSignedInHome helper missing');
    const hydBody = shellModel.slice(hydStart, hydStart + 600);
    ok(hydBody.includes('paintCounts()') && hydBody.includes('paintEngineStatus()') && hydBody.includes('acct-initials'),
      'hydrateSignedInHome must populate avatar initials, local counts, and engine status');
    const showStart = shellModel.indexOf('async function show(session)');
    const showBody = shellModel.slice(showStart, showStart + 4200);
    const revealIdx = showBody.indexOf("showOnlySection(document, 'signed-in')");
    const hydIdx = showBody.indexOf('await hydrateSignedInHome(session)');
    ok(revealIdx > 0, 'showOnlySection(signed-in) missing');
    ok(hydIdx > 0 && hydIdx < revealIdx,
      'show(session) must run hydrateSignedInHome(session) before revealing #signed-in');
  });
});

describe('BEL-379 · Defect 2: Single checkmark on Live Subtitles review toggle', () => {
  test('#app-subs-prep does not render a duplicate literal ✓ next to the checkbox', () => {
    const lv = read('src/app/listen-view.jsx');
    const idx = lv.indexOf('id="app-subs-capture"');
    ok(idx >= 0, '#app-subs-capture missing in listen-view.jsx');
    const block = lv.slice(idx - 80, idx + 320);
    ok(!block.includes('>✓<'), 'duplicate literal ✓ icon beside #app-subs-capture checkbox must be removed');
  });
});

describe('BEL-379 · Defect 3: MTSubtitleBar & subShow pending-translation placeholder flash guard', () => {
  test('MTSubtitleBar.show preserves existing caption when receiving an empty partial payload', () => {
    const barSwift = read('app/native/subtitle-bar.swift');
    const fnStart = barSwift.indexOf('func show(_ body: [String: Any])');
    ok(fnStart >= 0, 'MTSubtitleBar.show missing');
    const fnBody = barSwift.slice(fnStart, fnStart + 650);
    ok(/if\s+incomingPartial\s*&&/.test(fnBody) || /guard\s+!\(incomingPartial/.test(fnBody),
      'MTSubtitleBar.show must ignore blank partial payloads while a caption is on screen');
  });

  test('listen-model subShow ignores blank/punctuation-only partial payloads', () => {
    const lm = read('src/app/listen-model.js');
    const fnStart = lm.indexOf('function subShow(');
    ok(fnStart >= 0, 'subShow missing');
    const fnBody = lm.slice(fnStart, fnStart + 350);
    ok(fnBody.includes('LETTER_RE'), 'subShow must guard blank/punctuation-only partial updates with LETTER_RE');
  });
});

describe('BEL-379 · Defect 4: Conversation empty-state copy has no stale ↔ reference', () => {
  test('all 13 locales and listen-model.js fallback omit ↔ and 双方随便说 in listen_history_empty', () => {
    for (const l of LOCALES) {
      const m = JSON.parse(read(`extension/_locales/${l}/messages.json`));
      const val = m.listen_history_empty && m.listen_history_empty.message;
      ok(val && val.trim().length > 0, `${l} listen_history_empty missing`);
      ok(val.indexOf('↔') < 0, `${l} listen_history_empty still mentions ↔: ${val}`);
      ok(val.indexOf('双方随便说') < 0, `${l} listen_history_empty still has stale 双方随便说`);
    }
    const lm = read('src/app/listen-model.js');
    const line = lm.split('\n').find((s) => s.includes("t('listen_history_empty'")) || '';
    ok(line.length > 0 && !line.includes('↔') && !line.includes('双方随便说'),
      'listen-model.js fallback for listen_history_empty still contains stale ↔/双方随便说');
  });
});

describe('BEL-379 · Defect 5 & Bonus: Narrow #signin-why orphan wrap & wide .subs-stage overflow', () => {
  const css = read('app/style.css');

  test('#signin-why enables text-wrap: pretty to prevent single-character orphan line wraps', () => {
    const m = /#signin-why\s*\{([^}]*)\}/.exec(css);
    ok(m && /text-wrap:\s*pretty/.test(m[1]), '#signin-why must declare text-wrap: pretty');
  });

  test('wide >=720px Live Subtitles .subs-stage does not hardcode height: 100% over sibling meter', () => {
    const wide = css.slice(css.indexOf('@media (min-width: 720px) {\n  /* BEL-29 captionDesk'));
    const m = /#app-listen\.mode-subtitle\s+\.subs-stage\s*\{([^}]*)\}/.exec(wide);
    ok(m, 'wide .subs-stage rule missing');
    ok(!/height:\s*100%/.test(m[1]),
      'wide .subs-stage height: 100% overflows sibling #app-listen-meter onto 视频语言 controls');
  });

  test('leave-confirm dialog .ld-msg enables text-wrap: pretty to avoid single-character orphan wrap', () => {
    const dlg = read('src/shared/dialog.jsx');
    const m = /\.ld-msg\s*\{([^}]*)\}/.exec(dlg);
    ok(m && /text-wrap:\s*pretty/.test(m[1]), '.ld-msg must declare text-wrap: pretty');
  });
});

describe('BEL-379 · Physical iPhone 4:5 PiP U4 forensics: rescued prefix dedup & multi-line PiP late-rid ordering', () => {
  test('makeStreamCutter drops leading formal chunks after rescued full sentence without flashing truncated pending', () => {
    const C = require('../app/listen-core.js');
    const emitted = [];
    let nowMs = 10000;
    const cut = C.makeStreamCutter((loc, sent) => emitted.push({ loc, sent }), { now: () => nowMs });
    cut.add('en-US', 'The quote already includes freight and insurance, but not customs duties.', { rescued: true, t0: 17000, t1: 17200 });
    eq(emitted.length, 1);
    eq(cut.pending(), '');
    nowMs += 11;
    cut.add('en-US', 'The ', { t0: 17200, t1: 17500 });
    eq(cut.pending(), '', 'short leading prefix chunk after rescued sentence must be dropped instead of refilling pending');
    nowMs += 2;
    cut.add('en-US', 'quote already includes ', { t0: 17500, t1: 19000 });
    eq(cut.pending(), '');
    nowMs += 2;
    cut.add('en-US', 'freight and ', { t0: 19000, t1: 19800 });
    eq(cut.pending(), '');
    nowMs += 1;
    cut.add('en-US', 'insurance, but not customs duties.', { t0: 19800, t1: 21200 });
    eq(emitted.length, 1, 'duplicate formal chunks after rescued sentence must not re-emit');
    eq(cut.pending(), '');
  });

  test('iOS multi-line PiP forwards rid and does not drop late-resolving rows behind faster newer rows', () => {
    const lm = read('src/app/listen-model.js');
    const fnStart = lm.indexOf('function subFinal(');
    ok(fnStart >= 0, 'subFinal missing');
    const fnBody = lm.slice(fnStart, fnStart + 1100);
    ok(fnBody.includes("system === 'unsupported'"),
      'subFinal must distinguish multi-line iOS PiP (system === unsupported) from single-line macOS bar');
    ok(fnBody.includes('rid'), 'subFinal must forward rid in subtitleShow payload');

    const na = read('app/native-audio.js');
    const showStart = na.indexOf('function subtitleShow(');
    const showBody = na.slice(showStart, showStart + 450);
    ok(showBody.includes('rid'), 'native-audio subtitleShow must pass rid to native bridge');

    const pip = read('app/native/subtitle-pip.swift');
    ok(pip.includes('rid: Int'), 'MTSubtitlePip finals must track rid for chronological insertion');
    ok(pip.includes('firstIndex(where: { $0.rid > rid })'),
      'MTSubtitlePip must insert out-of-order late finals in ascending rid order');
  });
});
