// The Mac window is already on screen while WebKit is still painting its default
// white. A document that contains the loading sentence, and a shell that waits
// two frames before revealing home, still lets that white be the first content.
// This file fails that sequence. It does not treat a headless still of the
// document as the window's first frame.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { test, ok, eq } = require('./harness');
const {
  BLOCKS, patchViewController, patchMarkerBlockSwift, patchMacStoryboardXml,
} = require('../scripts/sync-app-assets.js');

const ROOT = path.join(__dirname, '..');
const LOADING_KEY = 'listen_prep_loading';

// The converter's macOS storyboard shape (wkWebView in the view controller scene).
// Abbreviated to the nodes the curtain patch keys on; the real template uses the
// same tags. See test/build-scripts.test.js TEMPLATE_STORYBOARD.
const STORYBOARD = `<?xml version="1.0" encoding="UTF-8"?>
<document type="com.apple.InterfaceBuilder3.Cocoa.Storyboard.XIB">
    <scenes>
        <scene sceneID="R2V-B0-nI4">
            <objects>
                <windowController id="B8D-0N-5wS" sceneMemberID="viewController">
                    <window key="window" title="BelliedMonkey Translator" restorable="NO" id="IQv-IB-iLA">
                        <windowStyleMask key="styleMask" titled="YES" closable="YES"/>
                        <windowCollectionBehavior key="collectionBehavior" fullScreenNone="YES"/>
                        <rect key="contentRect" x="196" y="240" width="425" height="325"/>
                        <rect key="screenRect" x="0.0" y="0.0" width="1680" height="1027"/>
                    </window>
                </windowController>
            </objects>
        </scene>
        <scene sceneID="hIz-AP-VOD">
            <objects>
                <viewController id="XfG-lQ-9wD" customClass="ViewController">
                    <view key="view" id="m2S-Jp-Qdl">
                        <rect key="frame" x="0.0" y="0.0" width="425" height="325"/>
                        <subviews>
                            <wkWebView wantsLayer="YES" fixedFrame="YES" id="eOr-cG-IQY">
                                <rect key="frame" x="0.0" y="0.0" width="425" height="325"/>
                                <autoresizingMask key="autoresizingMask" widthSizable="YES" heightSizable="YES"/>
                            </wkWebView>
                        </subviews>
                    </view>
                </viewController>
            </objects>
        </scene>
    </scenes>
</document>
`;

const VIEW_CONTROLLER = [
  'import WebKit',
  '',
  'class ViewController {',
  '    func viewDidLoad() {',
  '        super.viewDidLoad()',
  '',
  '        self.webView.navigationDelegate = self',
  '        self.webView.scrollView.isScrollEnabled = false',
  '        self.webView.configuration.userContentController.add(self, name: "controller")',
  '    }',
  '}',
  '',
].join('\n');

function messages(dir) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', '_locales', dir, 'messages.json'), 'utf8'));
}

function localeTable() {
  const out = {};
  for (const dir of fs.readdirSync(path.join(ROOT, 'extension', '_locales'))) {
    const msg = messages(dir)[LOADING_KEY];
    if (!msg || !msg.message) throw new Error(dir + ' has no ' + LOADING_KEY);
    out[dir] = msg.message;
  }
  return out;
}

function readSwiftLines(swift) {
  const at = swift.indexOf('static let lines');
  const open = swift.indexOf('= [', at);
  const end = swift.indexOf('\n    ]', open);
  const body = swift.slice(open, end);
  const out = {};
  const re = /"([A-Za-z0-9_]+)"\s*:\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(body))) out[m[1]] = m[2];
  return out;
}

// Mirrors MTBootCurtain.sentence(for:). zh* → zh_CN, then the base, then zh_CN.
function sentenceFor(tag, lines) {
  const s = String(tag || '').replace(/-/g, '_');
  if (lines[s]) return lines[s];
  const base = s.split('_')[0] || '';
  if (base === 'zh') return lines.zh_CN || lines.zh_TW || '';
  if (lines[base]) return lines[base];
  const key = Object.keys(lines).find((k) => k.split('_')[0] === base);
  if (key) return lines[key];
  return lines.zh_CN || '';
}

function xmlUnescape(s) {
  return s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

// A nib curtain counts only when it is in front of a hidden web view and the
// string is the loading sentence. An opaque web view in front would still be white.
function nibCurtain(storyboard) {
  if (!storyboard || !storyboard.includes('<!-- mt-boot-curtain -->')) return null;
  const close = storyboard.indexOf('</wkWebView>');
  const mark = storyboard.indexOf('<!-- mt-boot-curtain -->');
  if (close < 0 || mark < close) return null;
  const open = storyboard.match(/<wkWebView\b[^>]*>/);
  if (!open || !/\bhidden="YES"/.test(open[0])) return null;
  const title = storyboard.slice(mark).match(/\btitle="([^"]*)"/);
  if (!title) return null;
  return xmlUnescape(title[1]);
}

function curtainTiming(controller) {
  const vdl = controller.indexOf('func viewDidLoad');
  const install = controller.indexOf('MTBootCurtain.shared.install');
  if (vdl < 0 || install < 0) return 'absent';
  const between = controller.slice(vdl + 'func viewDidLoad'.length, install);
  if (/\n\s*func\s/.test(between)) return 'after-display';
  const did = controller.indexOf('didFinish');
  if (did > vdl && install > did) return 'after-display';
  return 'before-display';
}

// What a person sees the moment the content window is visible.
// 'blank' is the recorded failure: the window is up, the sentence is not.
// 'blank-or-percent' is a curtain that is empty or a download template.
function firstContent(events) {
  let curtain = null;
  for (const ev of events) {
    if (ev.type === 'curtain') curtain = ev.text;
    if (ev.type === 'window') {
      if (curtain == null) return 'blank';
      const text = String(curtain).trim();
      if (!text || text.includes('%')) return 'blank-or-percent';
      return 'sentence';
    }
  }
  return 'blank';
}

function eventsFor(storyboard, controller, runtimeText) {
  const events = [];
  const nib = nibCurtain(storyboard);
  if (nib) events.push({ type: 'curtain', text: nib });
  const timing = curtainTiming(controller);
  if (timing === 'before-display') events.push({ type: 'curtain', text: runtimeText });
  events.push({ type: 'window' });
  if (timing === 'after-display') events.push({ type: 'curtain', text: runtimeText });
  events.push({ type: 'web' });
  return events;
}

function patchedController() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-boot-curtain-'));
  fs.writeFileSync(path.join(dir, 'ViewController.swift'), VIEW_CONTROLLER);
  patchViewController(dir);
  return fs.readFileSync(path.join(dir, 'ViewController.swift'), 'utf8');
}

function methodBody(swift, name) {
  const start = swift.indexOf('func ' + name);
  if (start < 0) return '';
  const rest = swift.slice(start + 1);
  const next = rest.search(/\n    (?:private |static )?func /);
  return swift.slice(start, start + 1 + (next < 0 ? rest.length : next));
}

test('a blank window, then the loading sentence, is not a passing first frame', () => {
  // The cold-start recording: the titled window is sampled with an empty white
  // content area, and the loading sentence is a later frame.
  const recorded = [
    { type: 'window' },
    { type: 'web', text: localeTable().zh_CN },
  ];
  eq(firstContent(recorded), 'blank');

  // The document-only fix. No native curtain, sentence arrives with the page.
  eq(firstContent(eventsFor(STORYBOARD, VIEW_CONTROLLER, localeTable().zh_CN)), 'blank');

  // Curtain installed from didFinish is after the window is already white.
  const late = [
    'func viewDidLoad() {',
    '    super.viewDidLoad()',
    '}',
    'func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {',
    '    MTBootCurtain.shared.install(hostView: self.view, webView: self.webView)',
    '}',
  ].join('\n');
  eq(firstContent(eventsFor(STORYBOARD, late, localeTable().zh_CN)), 'blank');

  // A curtain that shows a percent template is not the loading sentence.
  eq(firstContent([
    { type: 'curtain', text: '下载中 0%' },
    { type: 'window' },
  ]), 'blank-or-percent');
  eq(firstContent([
    { type: 'curtain', text: '下载中 0% · 已就绪' },
    { type: 'window' },
  ]), 'blank-or-percent');
});

test('the shipped window shows the loading sentence before it is visible', () => {
  const table = localeTable();
  const swift = fs.readFileSync(path.join(ROOT, 'app', 'native', 'boot-curtain.swift'), 'utf8');
  const lines = readSwiftLines(swift);
  eq(JSON.stringify(Object.keys(lines).sort()), JSON.stringify(Object.keys(table).sort()));
  for (const dir of Object.keys(table)) {
    eq(lines[dir], table[dir], dir);
    ok(!table[dir].includes('%'), dir + ' listen_prep_loading must not be a percent template');
  }

  const storyboard = patchMacStoryboardXml(STORYBOARD).xml;
  const again = patchMacStoryboardXml(storyboard);
  eq(again.xml, storyboard, 'storyboard curtain patch must be idempotent');
  eq(nibCurtain(storyboard), table.zh_CN);
  ok(storyboard.includes('width="820" height="640"'), 'curtain must cover the resized content rect');
  ok(!/width="425" height="325"/.test(storyboard.slice(storyboard.indexOf('<wkWebView'))),
    'the web view and the curtain must not keep the converter\'s 425×325 rect');
  const py = path.join(os.tmpdir(), 'mt-boot-curtain-storyboard.xml');
  fs.writeFileSync(py, storyboard);
  execFileSync('python3', ['-c', 'import xml.etree.ElementTree as ET,sys; ET.parse(sys.argv[1])', py]);

  const controller = patchedController();
  eq(curtainTiming(controller), 'before-display');
  const installAt = controller.indexOf('MTBootCurtain.shared.install');
  ok(installAt > controller.indexOf('func viewDidLoad'));
  ok(installAt < controller.indexOf('navigationDelegate'),
    'the curtain has to be installed before the rest of viewDidLoad loads the page');
  eq((controller.match(/MTBootCurtain\.shared\.install/g) || []).length, 1);

  for (const tag of ['zh-Hans-CN', 'zh-Hant-TW', 'en-US', 'pt-BR', 'fr', 'th', '']) {
    const text = sentenceFor(tag, lines);
    ok(text && !text.includes('%'), tag || '(empty)');
    eq(firstContent(eventsFor(storyboard, controller, text)), 'sentence', tag || '(empty)');
  }
  eq(sentenceFor('zh-Hans-CN', lines), table.zh_CN);
  eq(sentenceFor('zh-Hant-TW', lines), table.zh_CN);
  eq(sentenceFor('en-US', lines), table.en);
  eq(sentenceFor('pt-BR', lines), table.pt_BR);
  eq(sentenceFor('', lines), table.zh_CN);

  const fn = swift.slice(swift.indexOf('static func sentence'), swift.indexOf('func install'));
  const iExact = fn.indexOf('lines[s]');
  const iZh = fn.indexOf('base == "zh"');
  const iBase = fn.indexOf('lines[base]');
  const iFallback = fn.lastIndexOf('lines["zh_CN"]');
  ok(iExact >= 0 && iZh > iExact && iBase > iZh && iFallback > iBase,
    'sentence(for:) must resolve exact, then zh → zh_CN, then the base, then zh_CN');

  const install = methodBody(swift, 'install');
  ok(/isHidden = false/.test(install), 'the web view stays hidden until the curtain is in front');
  ok(/zPosition = 10/.test(install));
  ok(!/retire\(/.test(install), 'install must not take the curtain down before the window is shown');
  const handler = methodBody(swift, 'userContentController');
  ok(/"painted"/.test(handler) && /retire\(\)/.test(handler));
  ok(swift.includes('static let channel = "mtBootCurtain"'));
  ok(!/0%/.test(swift), 'the curtain file must not carry a percent template');

  ok(BLOCKS.some((b) => b.src === 'boot-curtain.swift' && b.name === 'mt-boot-curtain'));
});

test('the curtain mark compiles without assigning NSView.tag', () => {
  const swift = fs.readFileSync(path.join(ROOT, 'app', 'native', 'boot-curtain.swift'), 'utf8');
  ok(!/\.tag\s*=(?!=)/.test(swift), 'NSView.tag is get-only; the curtain must not assign it');
  ok(/static let mark = 7701/.test(swift));
  ok(/override var tag: Int \{\s*Self\.mark\s*\}/.test(swift),
    'the runtime curtain reports its mark by overriding the getter');
  const install = methodBody(swift, 'install');
  const retire = methodBody(swift, 'retire');
  ok(/sub\.tag == MTBootCurtainView\.mark/.test(install));
  ok(/identifier\?\.rawValue == "mt-boot-curtain"/.test(install));
  ok(/NSUserInterfaceItemIdentifier\("mt-boot-curtain"\)/.test(install));
  ok(!/\.tag\s*=(?!=)/.test(install));
  ok(/\$0\.tag == MTBootCurtainView\.mark/.test(retire));
  ok(/identifier\?\.rawValue == "mt-boot-curtain"/.test(retire));
  const controller = patchedController();
  ok(controller.includes('MTBootCurtain.shared.install'));
  ok(!/\.tag\s*=(?!=)/.test(controller), 'the viewDidLoad install patch must not assign tag');
  const block = BLOCKS.find((b) => b.name === 'mt-boot-curtain' && b.src === 'boot-curtain.swift');
  ok(block);
  const pasted = patchMarkerBlockSwift('import WebKit\n', swift, block).swift;
  ok(pasted.includes('override var tag: Int { Self.mark }'));
  ok(pasted.includes('NSUserInterfaceItemIdentifier("mt-boot-curtain")'));
  ok(!/\.tag\s*=(?!=)/.test(pasted), 'the synced curtain block must not assign tag');
  const storyboard = patchMacStoryboardXml(STORYBOARD).xml;
  ok(storyboard.includes('identifier="mt-boot-curtain"'));
  ok(storyboard.includes('tag="7701"'), 'the nib text field keeps a stored control mark');
});

test('curtain colors are the palette cream and the app shell dark override', () => {
  const swift = fs.readFileSync(path.join(ROOT, 'app', 'native', 'boot-curtain.swift'), 'utf8');
  const { ramps } = require('../build/palette.config.js');
  const hex = (name) => {
    const m = swift.match(new RegExp(name + ': UInt32 = 0x([0-9A-Fa-f]{6})'));
    ok(m, name);
    return '#' + m[1].toLowerCase();
  };
  eq(hex('lightBg'), ramps.cream.toLowerCase());
  eq(hex('lightFg'), ramps.ink.toLowerCase());
  const css = fs.readFileSync(path.join(ROOT, 'app', 'style.css'), 'utf8');
  const darkAt = css.indexOf('prefers-color-scheme: dark');
  const dark = css.slice(darkAt, darkAt + 900);
  eq(hex('darkBg'), dark.match(/--bg:\s*(#[0-9a-fA-F]{6})/)[1].toLowerCase());
  eq(hex('darkFg'), dark.match(/--text:\s*(#[0-9a-fA-F]{6})/)[1].toLowerCase());
  ok(hex('lightBg') !== '#ffffff');
});

test('the page lets the curtain go only after the loading line has had a frame', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'app', 'shell-model.js'), 'utf8');
  const signalAt = src.indexOf('function signalBootCurtainPainted');
  const signal = src.slice(signalAt, src.indexOf('function waitBootPrepFrame'));
  ok(signal.includes("text.indexOf('%')"));
  ok(signal.includes("handlers.mtBootCurtain"));
  ok(signal.includes("postMessage('painted')"));
  const wait = src.slice(src.indexOf('function waitBootPrepFrame'), src.indexOf('function waitBootPrepFrame') + 700);
  ok(wait.lastIndexOf('raf(') < wait.indexOf('signalBootCurtainPainted()'),
    'the curtain must not come down before the second frame');
  const boot = src.slice(src.indexOf('// ─── Boot'));
  ok(boot.indexOf('await waitBootPrepFrame()') >= 0);
  ok(boot.indexOf('await waitBootPrepFrame()') < boot.indexOf('show('));
});
