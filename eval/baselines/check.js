'use strict';

const fs = require('fs');
const path = require('path');
const { checkCatalog } = require('./default-chain-check.js');

const ROOT = path.join(__dirname, '..', '..');
const CELL_STATUS = new Set(['applies', 'not-applicable', 'pending', 'opt-in', 'route-dependent']);
const FORM_STATUS = new Set(['wired', 'adjacent']);
const ROLLUP = {
  applies: '适用',
  'route-dependent': '适用',
  'opt-in': '适用',
  'not-applicable': '不适用',
  pending: '待核',
};
const EXPECTED_ROLLUP = { '适用': 54, '不适用': 71, '待核': 7 };

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function readJson(rel) {
  return JSON.parse(read(rel));
}

function loadInventory() {
  return readJson('eval/baselines/inventory.json');
}

function packageVersion() {
  return JSON.parse(read('package.json')).version;
}

function sampleEligible(record) {
  if (!record || typeof record !== 'object') return { ok: false, reason: 'missing-record' };
  const kind = record.authorization && record.authorization.kind;
  if (kind === 'tool-only') return { ok: false, reason: 'tool-only' };
  if (kind !== 'user-consented' && kind !== 'public-license' && kind !== 'internal-review') {
    return { ok: false, reason: 'authorization' };
  }
  const red = record.redaction;
  if (!red || red.identity !== true) return { ok: false, reason: 'redaction-identity' };
  if (record.form == null || record.stage == null) return { ok: false, reason: 'form-stage' };
  if (!record.setVersion) return { ok: false, reason: 'set-version' };
  return { ok: true, reason: '' };
}

function checkInventory(inv) {
  const errors = [];
  const fail = (m) => errors.push(m);
  if (!inv || inv.schema !== 'belliedmonkey.baseline-inventory.v1') fail('schema');
  if (inv.measurement !== 'none') fail('measurement must stay none until a protocol run exists');
  if (inv.compositeScore !== null) fail('compositeScore must stay null');
  if (!Array.isArray(inv.thresholds) || inv.thresholds.length !== 0) fail('thresholds must stay empty');
  if (inv.sourceVersion !== packageVersion()) fail('sourceVersion ' + inv.sourceVersion + ' != package.json ' + packageVersion());
  if (inv.inventoryKind !== 'wiring-refresh') fail('inventoryKind must stay wiring-refresh until a measured run exists');
  if (inv.readOn !== '2026-12-01') fail('readOn');
  if (!/^[0-9a-f]{40}$/.test(inv.comparedTo || '')) fail('comparedTo');
  if (!(inv.stages || []).some((s) => s.id === 'cascade-segment-contract')) fail('missing cascade-segment-contract');

  const forms = inv.forms || [];
  const stages = inv.stages || [];
  const formIds = forms.map((f) => f.id);
  const stageIds = stages.map((s) => s.id);
  if (new Set(formIds).size !== formIds.length) fail('duplicate form id');
  if (new Set(stageIds).size !== stageIds.length) fail('duplicate stage id');
  for (const f of forms) {
    if (!FORM_STATUS.has(f.status)) fail('form status ' + f.id);
    if (f.measure !== 'pending') fail('form measure must be pending: ' + f.id);
    if (!Array.isArray(f.e2eDimensions) || f.e2eDimensions.length === 0) fail('e2e dimensions ' + f.id);
  }

  const pins = inv.pins || {};
  for (const [id, pin] of Object.entries(pins)) {
    if (!pin.path || !pin.excerpt) fail('pin shape ' + id);
    else {
      const abs = path.join(ROOT, pin.path);
      if (!fs.existsSync(abs)) fail('missing evidence file ' + pin.path);
      else if (!read(pin.path).includes(pin.excerpt)) fail('excerpt missing in ' + pin.path + ' for ' + id);
    }
  }
  for (const id of [].concat(inv.modelPins || [], inv.promptPins || [], inv.historical || [])) {
    if (!pins[id]) fail('unknown pin ' + id);
  }
  if (!(inv.historical || []).includes('P_WATER')) fail('historical waterline pin required');

  const seen = new Set();
  for (const cell of inv.cells || []) {
    if (!Array.isArray(cell) || cell.length !== 5) {
      fail('cell shape');
      continue;
    }
    const [form, stage, status, note, ev] = cell;
    const key = form + '×' + stage;
    if (seen.has(key)) fail('duplicate cell ' + key);
    seen.add(key);
    if (!formIds.includes(form)) fail('unknown form ' + form);
    if (!stageIds.includes(stage)) fail('unknown stage ' + stage);
    if (!CELL_STATUS.has(status)) fail('cell status ' + key);
    if (typeof note !== 'string' || note.length < 8) fail('cell note ' + key);
    if (!Array.isArray(ev) || ev.length === 0) fail('cell evidence ' + key);
    for (const id of ev) if (!pins[id]) fail('cell pin ' + key + ' ' + id);
  }
  for (const f of formIds) {
    for (const s of stageIds) {
      if (!seen.has(f + '×' + s)) fail('missing cell ' + f + '×' + s);
    }
  }
  const roll = { '适用': 0, '不适用': 0, '待核': 0 };
  for (const cell of inv.cells || []) {
    const bucket = ROLLUP[cell[2]];
    if (bucket) roll[bucket] += 1;
  }
  for (const key of Object.keys(EXPECTED_ROLLUP)) {
    if (!inv.rollup || inv.rollup[key] !== EXPECTED_ROLLUP[key] || roll[key] !== EXPECTED_ROLLUP[key]) {
      fail('rollup ' + key + ' field ' + (inv.rollup && inv.rollup[key]) + ' counted ' + roll[key]);
    }
  }
  if ((inv.cells || []).length !== 132) fail('cell count ' + (inv.cells || []).length);
  return errors;
}

const FROZEN_SET_ID = 'bel251-set-20261201-s0';
const FROZEN_PIN = 'f9f804ecdcd82618b0e5c43854651233195dba6c';
const STRUCTURE_TIP = 'a14ec5d550c92ab55183f8db25da18f0abdf6a51';
const PDF_SHA = '73a7e9c0f9df3de7426e6694ced841a6217128782a096bc794d6f95e07a61022';
const DOCX_SHA = '60b1171cd91b2481dc230b34bb889867a65dff37a98f99343956b456dc946881';
const OUT_OF_GOLD = [
  'listenTranslate',
  'ocr',
  'untaggedRuledPdfGeometry',
  'currentTipTranslation',
  'currentTipUi',
  'currentTipLatency',
  'currentTipCost',
];

function sameInts(got, expected) {
  return Array.isArray(got) && got.length === expected.length && got.every((n, i) => n === expected[i]);
}

function checkFrozenSet(frozen) {
  const errors = [];
  if (!frozen || frozen.schema !== 'belliedmonkey.baseline-frozen-sets.v1') errors.push('frozen schema');
  if (!Array.isArray(frozen.sets) || frozen.sets.length !== 1) {
    errors.push('frozen sets must be the one authorized empty cut');
    return errors;
  }
  const set = frozen.sets[0];
  if (!set || set.id !== FROZEN_SET_ID || set.setVersion !== FROZEN_SET_ID) errors.push('frozen set id');
  if (set.kind !== 'authorized-empty-catalog') errors.push('frozen set kind');
  if (set.productPin !== FROZEN_PIN) errors.push('frozen set pin');
  if (!set.pinDrift || set.pinDrift.requestedTip !== STRUCTURE_TIP || set.pinDrift.pinnedTip !== FROZEN_PIN) {
    errors.push('frozen set pin drift');
  }
  if (set.packageVersionIsReleaseClaim !== false) errors.push('package version must not be a release claim');
  if (set.realUserFailureSampleCount !== 0 || set.confirmedEmptyCatalog !== true) errors.push('real-user count');
  if (set.zeroFilledByLicensedOrPublicMaterials !== false) errors.push('licensed material must not fill the zero');
  const catalog = set.catalog || {};
  if (catalog.version !== 'samples-0' || catalog.records !== 0 || catalog.status !== 'confirmed-empty') {
    errors.push('frozen catalog');
  }
  const auth = set.authorization || {};
  if (auth.widget !== 't178s1328' || auth.allowsCutAtZero !== true || auth.confirmsNoRealSamples !== true) {
    errors.push('frozen authorization');
  }
  if (set.officialRun !== false || set.qualityPass !== false) errors.push('frozen set is not a run or a quality pass');
  if (set.semanticHumanReview !== 0 || set.goldTranslations !== 0) errors.push('no gold');
  if (set.measurement !== 'none' || set.compositeScore !== null) errors.push('frozen set must not carry a score');
  if (!Array.isArray(set.thresholds) || set.thresholds.length !== 0) errors.push('frozen set thresholds must stay empty');
  const anchors = set.structureAnchors || {};
  if (anchors.independentlyVerifiedOn !== STRUCTURE_TIP || anchors.remeasuredOnThisPin !== false) {
    errors.push('structure anchors were not remeasured on this pin');
  }
  if (anchors.officialFilesInTree !== false) errors.push('official source files must stay out of the tree');
  const pdf = anchors.pdf || {};
  const docx = anchors.docx || {};
  if (pdf.sha256 !== PDF_SHA || pdf.bytes !== 454719 || pdf.taggedTables !== 14) errors.push('pdf structure anchor');
  if (!sameInts(pdf.page19HeaderColspan, [1, 2, 2, 2]) || !sameInts(pdf.page19HeaderColumns, [0, 1, 3, 5])) {
    errors.push('pdf page 19 header');
  }
  if (!sameInts(pdf.pages18HeaderColspan, [1, 2, 2]) || !sameInts(pdf.pages20HeaderColspan, [1, 2, 2]) || !sameInts(pdf.pages21HeaderColspan, [1, 2, 2])) {
    errors.push('pdf short headers');
  }
  const footer = docx.footer4 || {};
  if (docx.sha256 !== DOCX_SHA || docx.bytes !== 625592 || docx.bodyTables !== 14 || docx.bodyRows !== 65 || docx.bodyCellElements !== 254 || docx.coveredEmptySlots !== 4 || docx.rowspanSum !== 258) {
    errors.push('docx structure anchor');
  }
  if (footer.tables !== 1 || footer.rows !== 3 || footer.cells !== 5) errors.push('docx footer anchor');
  const out = set.outOfGold || {};
  for (const key of OUT_OF_GOLD) {
    if (out[key] !== 'not-passed') errors.push('out of gold ' + key);
  }
  if (!frozen.blocked || /cannot be cut until samples-0 is replaced/.test(frozen.blocked)) {
    errors.push('blocked still forbids the authorized cut');
  }
  if (!/new version id/.test(frozen.blocked) || !frozen.blocked.includes(FROZEN_SET_ID)) {
    errors.push('blocked must name this set and keep the new-version rule');
  }
  return errors;
}

const LP_SCHEMA = 'belliedmonkey.baseline-licensed-public-set.v1';

function checkLicensedPublicSet(set, label) {
  const errors = [];
  const where = label || 'licensed-public set';
  if (!set || typeof set !== 'object' || Array.isArray(set)) {
    errors.push(where + ' missing');
    return errors;
  }
  if (set.schema !== LP_SCHEMA) errors.push(where + ' schema');
  if (!set.id || set.id !== set.setVersion) errors.push(where + ' id');
  if (set.id === FROZEN_SET_ID || set.setVersion === FROZEN_SET_ID) errors.push(where + ' must not rewrite s0');
  if (set.kind !== 'licensed-public-input') errors.push(where + ' kind');
  if (set.realUserFailureSet !== false) errors.push(where + ' realUserFailureSet');
  if (set.realUserFailureSampleCount !== 0) errors.push(where + ' realUserFailureSampleCount');
  if (set.fillsRealUserZero !== false) errors.push(where + ' fillsRealUserZero');
  if (set.goldTranslations !== 0) errors.push(where + ' goldTranslations');
  if (set.officialRun !== false) errors.push(where + ' officialRun');
  if (set.qualityPass !== false) errors.push(where + ' qualityPass');
  if (set.semanticHumanReview !== 0) errors.push(where + ' semanticHumanReview');
  if (set.measurement !== 'none') errors.push(where + ' measurement');
  if (set.compositeScore !== null) errors.push(where + ' compositeScore');
  if (!Array.isArray(set.thresholds) || set.thresholds.length !== 0) errors.push(where + ' thresholds');
  if (set.officialFilesInTree !== false) errors.push(where + ' official files must stay out of the tree');
  const license = set.license;
  if (!license || typeof license !== 'object' || typeof license.name !== 'string' || !license.name) {
    errors.push(where + ' license');
  } else if (typeof license.url !== 'string' || !/^https?:\/\//.test(license.url)) {
    errors.push(where + ' license url');
  }
  if (!Array.isArray(set.entries) || set.entries.length === 0) errors.push(where + ' entries');
  else {
    const seen = new Set();
    for (const entry of set.entries) {
      if (!entry || typeof entry !== 'object') {
        errors.push(where + ' entry');
        continue;
      }
      if (!entry.id || seen.has(entry.id)) errors.push(where + ' entry id');
      seen.add(entry.id);
      if (entry.kind !== 'licensed-public-input') errors.push(where + ' entry kind ' + entry.id);
      if (!/^[0-9a-f]{64}$/.test(entry.sha256 || '')) errors.push(where + ' entry sha256 ' + entry.id);
      if (!Number.isInteger(entry.bytes) || entry.bytes <= 0) errors.push(where + ' entry bytes ' + entry.id);
      if (typeof entry.format !== 'string' || !entry.format) errors.push(where + ' entry format ' + entry.id);
      if (entry.realUserFailureSet !== false) errors.push(where + ' entry realUserFailureSet ' + entry.id);
      if (entry.fillsRealUserZero !== false) errors.push(where + ' entry fillsRealUserZero ' + entry.id);
      if (entry.goldTranslations !== 0) errors.push(where + ' entry goldTranslations ' + entry.id);
      if (entry.officialRun !== false) errors.push(where + ' entry officialRun ' + entry.id);
      if (entry.qualityPass !== false) errors.push(where + ' entry qualityPass ' + entry.id);
      if (entry.semanticHumanReview !== 0) errors.push(where + ' entry semanticHumanReview ' + entry.id);
      if (entry.measurement !== 'none') errors.push(where + ' entry measurement ' + entry.id);
      if (entry.compositeScore !== null) errors.push(where + ' entry compositeScore ' + entry.id);
      const anchors = entry.structureAnchors;
      if (!anchors || typeof anchors !== 'object' || Array.isArray(anchors)) {
        errors.push(where + ' entry anchors ' + entry.id);
      }
    }
  }
  return errors;
}

function checkExtraFrozenSets() {
  const dir = path.join(ROOT, 'eval/baselines/frozen-sets');
  if (!fs.existsSync(dir)) return [];
  const errors = [];
  const seen = new Set();
  const names = fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
  for (const name of names) {
    let set = null;
    try {
      set = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    } catch (e) {
      errors.push(name + ' json');
      continue;
    }
    if (!set || name !== set.setVersion + '.json') errors.push(name + ' filename');
    if (set && seen.has(set.setVersion)) errors.push(name + ' duplicate setVersion');
    if (set && set.setVersion) seen.add(set.setVersion);
    errors.push(...checkLicensedPublicSet(set, name));
  }
  return errors;
}

function licensedPublicSetCount() {
  const dir = path.join(ROOT, 'eval/baselines/frozen-sets');
  if (!fs.existsSync(dir)) return 0;
  return fs.readdirSync(dir).filter((name) => name.endsWith('.json')).length;
}

function checkCatalogs() {
  const errors = [];
  const samples = readJson('eval/baselines/samples.json');
  const frozen = readJson('eval/baselines/frozen-sets.json');
  const tool = readJson('eval/baselines/fixtures/tool-only-sample.json');
  const chain = checkCatalog();
  if (samples.schema !== 'belliedmonkey.baseline-samples.v1') errors.push('samples schema');
  if (samples.version !== 'samples-0') errors.push('samples version must stay samples-0');
  if (!Array.isArray(samples.records) || samples.records.length !== 0) errors.push('samples catalog must stay empty');
  if (!samples.blocked || !samples.blocked.includes('t178s1328')) errors.push('samples blocked reason');
  errors.push(...checkFrozenSet(frozen));
  errors.push(...checkExtraFrozenSets());
  const gate = sampleEligible(tool);
  if (gate.ok || gate.reason !== 'tool-only') errors.push('tool-only fixture must be rejected');
  const unlabeled = sampleEligible({
    form: 'webpage-text', stage: 'translation', text: 'x',
    authorization: { kind: 'tool-only' }, redaction: { identity: true }, setVersion: 'x',
  });
  if (unlabeled.ok) errors.push('tool-only must never become eligible');
  if (chain.status !== 'blocked' || chain.actualCount !== 0 || chain.realFailures !== 0 || chain.productMetric !== null || chain.e2eMetric !== null) {
    errors.push('default-chain catalog must stay blocked with no product score');
  }
  return errors;
}

function checkDocs() {
  const errors = [];
  const inv = loadInventory();
  const inventoryDoc = read('docs/baselines/inventory.md');
  const index = read('docs/baselines/README.md');
  for (const f of inv.forms) {
    if (!inventoryDoc.includes(f.id)) errors.push('inventory.md missing ' + f.id);
  }
  for (const s of inv.stages) {
    if (!inventoryDoc.includes(s.id)) errors.push('inventory.md missing stage ' + s.id);
  }
  for (const name of ['README.md', 'README.zh-CN.md']) {
    const text = read(name);
    if (!text.includes('docs/baselines/README.md')) errors.push(name + ' missing baseline index link');
    if (!text.includes('docs/benchmark-waterlevel.md')) errors.push(name + ' dropped the historical waterline link');
  }
  const tree = [
    'docs/baselines/README.md',
    'docs/baselines/inventory.md',
    'docs/baselines/samples.md',
    'docs/baselines/protocol.md',
    'docs/baselines/forms/realtime.md',
    'docs/baselines/forms/web.md',
    'docs/baselines/forms/documents.md',
    'docs/baselines/asr-public.md',
    'docs/baselines/reviewed-36.md',
    'docs/baselines/llm-judge.md',
    'docs/baselines/attribution.md',
    'docs/baselines/regression.md',
    'docs/baselines/version-governance.md',
    'docs/baselines/evidence-pointers.md',
  ];
  for (const rel of tree) {
    const text = read(rel);
    if (text.includes('基线已达标')) errors.push(rel + ' claims the baseline is met');
    if (!text.includes('待测')) errors.push(rel + ' missing 待测');
  }
  if (!index.includes('docs/benchmark-waterlevel.md')) errors.push('index missing waterline relationship');
  if (!read('docs/benchmark-waterlevel.md').includes('docs/baselines/README.md')) {
    errors.push('waterline snapshot missing pointer to the baseline index');
  }
  const water = read('docs/benchmark-waterlevel.md');
  if (water.includes('This file is the 2026-10 snapshot. It is not the current per-form baseline.')) {
    errors.push('waterline file was rewritten with the closed-PR banner');
  }
  errors.push(...checkRelativeLinks('docs/baselines'));
  return errors;
}

function checkRelativeLinks(dirRel) {
  const errors = [];
  const absDir = path.join(ROOT, dirRel);
  const files = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const abs = path.join(dir, name);
      if (fs.statSync(abs).isDirectory()) walk(abs);
      else if (name.endsWith('.md')) files.push(abs);
    }
  };
  walk(absDir);
  const re = /\[[^\]]*\]\(([^)]+)\)/g;
  for (const abs of files) {
    const text = fs.readFileSync(abs, 'utf8');
    const rel = path.relative(ROOT, abs);
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      let href = m[1].trim();
      if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#')) continue;
      href = href.split('#')[0];
      if (!href) continue;
      const target = path.resolve(path.dirname(abs), href);
      if (!fs.existsSync(target)) errors.push(rel + ' dangling ' + m[1]);
    }
  }
  return errors;
}

function checkAll() {
  return checkInventory(loadInventory()).concat(checkCatalogs(), checkDocs());
}

function main() {
  const errors = checkAll();
  if (errors.length) {
    for (const e of errors) console.error(e);
    console.error(errors.length + ' baseline check error(s)');
    process.exit(1);
  }
  const inv = loadInventory();
  console.log('baseline protocol check ok');
  console.log('forms ' + inv.forms.length + ' · stages ' + inv.stages.length + ' · cells ' + inv.cells.length);
  const extra = licensedPublicSetCount();
  console.log('measurement ' + inv.measurement + ' · samples 0 · frozen sets 1 (' + FROZEN_SET_ID + ', not a quality pass) · licensed-public input sets ' + extra + ' (not a quality pass, not official) · thresholds 0');
}

if (require.main === module) main();

module.exports = {
  ROOT,
  loadInventory,
  sampleEligible,
  checkInventory,
  checkLicensedPublicSet,
  checkExtraFrozenSets,
  licensedPublicSetCount,
  checkCatalogs,
  checkDocs,
  checkAll,
};
