// test/baseline-runner.test.js — BEL-251 P0 extract runner.
// Proves set routing, input hashing, record refusal, and docx structure counts.
// It does not call a translation API and it does not score quality.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { describe, test, ok, eq } = require('./harness');
const { checkLicensedPublicSet } = require('../eval/baselines/check.js');
const { findSet } = require('../eval/baselines/runner/sets.js');
const { main, formatExtractLog } = require('../eval/baselines/runner/run.js');
const { loadDocProduct, extractDocx, compareAnchors, summarizeRun } = require('../eval/baselines/runner/adapters/document.js');
const { buildRecord, reviewRecord } = require('../eval/baselines/runner/record-writer.js');
const { compareRuns, main: repeatMain } = require('../eval/baselines/runner/repeatability.js');

const ROOT = path.join(__dirname, '..');
const S0 = 'bel251-set-20261201-s0';
const LP = 'bel251-lp-documents-20261208-v1';
const LP2 = 'bel251-lp-documents-20261208-v2';

function capture(fn) {
  const err = [];
  const out = [];
  const e = console.error;
  const l = console.log;
  console.error = (...args) => err.push(args.map(String).join(' '));
  console.log = (...args) => out.push(args.map(String).join(' '));
  return Promise.resolve()
    .then(fn)
    .then((value) => ({ value, err: err.join('\n'), out: out.join('\n') }))
    .finally(() => {
      console.error = e;
      console.log = l;
    });
}

function makeZip(files) {
  const enc = (s) => Buffer.from(s, 'utf8');
  const parts = [];
  const central = [];
  let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = enc(text);
    const n = enc(name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt32LE(raw.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(n.length, 26);
    parts.push(lh, n, raw);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt32LE(raw.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(n.length, 28);
    ch.writeUInt32LE(off, 42);
    central.push(ch, n);
    off += lh.length + n.length + raw.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(off, 16);
  return new Uint8Array(Buffer.concat([...parts, cd, eocd]));
}

function cell(text, pr) {
  return `<w:tc>${pr ? `<w:tcPr>${pr}</w:tcPr>` : ''}<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
}

describe('baseline runner — extract only, not a quality pass', () => {
  test('s0 is empty and an unknown set is unknown', () => {
    const empty = findSet(ROOT, S0);
    eq(empty.ok, false);
    eq(empty.code, 2);
    eq(empty.status, 'blocked: empty-set');
    const missing = findSet(ROOT, 'bel251-no-such-set');
    eq(missing.ok, false);
    eq(missing.code, 3);
    eq(missing.status, 'unknown-set');
    const lp = findSet(ROOT, LP);
    eq(lp.ok, true);
    eq(lp.set.entries.length, 2);
    eq(lp.set.qualityPass, false);
    const v2 = findSet(ROOT, LP2);
    eq(v2.ok, true);
    eq(v2.set.entries.length, 4);
    eq(v2.set.qualityPass, false);
    eq(v2.set.officialRun, false);
    eq(v2.set.measurement, 'none');
    eq(v2.set.entries[2].sha256, 'b5fb17ca371d1c13cfcdc4ba8403ecce41e0e6844d4dfe26204054f553f21980');
    eq(v2.set.entries[3].sha256, 'c6652b14fa13f99871681bd36a04b10aa40889a56b6430781930083158fc2341');
    eq(v2.set.entries[3].bytes, 42664);
  });

  test('the CLI refuses s0, unknown sets, and translate', async () => {
    const out = path.join(os.tmpdir(), 'bel251-should-not-exist-' + process.pid);
    fs.rmSync(out, { recursive: true, force: true });
    const empty = await capture(() => main([
      '--set', S0, '--mode', 'extract', '--inputs', os.tmpdir(), '--out', out, '--product-root', ROOT,
    ]));
    eq(empty.value, 2);
    ok(empty.err.includes('blocked: empty-set'), empty.err);
    ok(!fs.existsSync(out));

    const unknown = await capture(() => main([
      '--set', 'bel251-no-such-set', '--mode', 'extract', '--inputs', os.tmpdir(), '--out', out, '--product-root', ROOT,
    ]));
    eq(unknown.value, 3);
    ok(unknown.err.includes('unknown-set'), unknown.err);

    const translated = await capture(() => main([
      '--set', LP, '--mode', 'translate', '--inputs', os.tmpdir(), '--out', out, '--product-root', ROOT,
    ]));
    eq(translated.value, 5);
    ok(translated.err.includes('blocked: translate-disabled'), translated.err);

    const allowed = await capture(() => main([
      '--set', LP, '--mode', 'translate', '--allow-translate', '--inputs', os.tmpdir(), '--out', out, '--product-root', ROOT,
    ]));
    eq(allowed.value, 5);
    ok(allowed.err.includes('blocked: translate-refused-no-paid-calls'), allowed.err);
    ok(!fs.existsSync(out));
  });

  test('a named input with the wrong hash fails and does not create the output', async () => {
    const inputs = fs.mkdtempSync(path.join(os.tmpdir(), 'bel251-in-'));
    const out = path.join(os.tmpdir(), 'bel251-out-' + process.pid + '-' + Date.now());
    fs.rmSync(out, { recursive: true, force: true });
    fs.writeFileSync(path.join(inputs, 'Consultation_outcome_report_CHs_final.docx'), 'not-the-ofsted-bytes');
    const run = await capture(() => main([
      '--set', LP, '--mode', 'extract', '--inputs', inputs, '--out', out, '--product-root', ROOT,
    ]));
    eq(run.value, 1);
    ok(run.err.includes('input-hash-mismatch'), run.err);
    ok(!fs.existsSync(out));
    fs.rmSync(inputs, { recursive: true, force: true });
  });

  test('an existing output directory is refused', async () => {
    const inputs = fs.mkdtempSync(path.join(os.tmpdir(), 'bel251-in-'));
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'bel251-out-'));
    const run = await capture(() => main([
      '--set', LP, '--mode', 'extract', '--inputs', inputs, '--out', out, '--product-root', ROOT,
    ]));
    eq(run.value, 1);
    ok(run.err.includes('out-exists'), run.err);
    fs.rmSync(inputs, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  });

  test('PDF inventory pages match when they are present, and extra grid pages stay visible', () => {
    const covered = compareAnchors(
      { visibleDataTablePages: [12, 14, 15, 16, 17, 18, 19, 20, 21] },
      { visibleDataTablePages: [1, 12, 14, 15, 16, 17, 18, 19, 20, 21] },
    );
    eq(covered.match, true);
    eq(covered.fields[0].missing.length, 0);
    eq(covered.fields[0].extra.join(','), '1');
    const missing = compareAnchors(
      { visibleDataTablePages: [12, 14] },
      { visibleDataTablePages: [12] },
    );
    eq(missing.match, false);
    eq(missing.fields[0].missing.join(','), '14');
    const exact = compareAnchors({ tables: 14, rows: 65 }, { tables: 14, rows: 64 });
    eq(exact.match, false);
    eq(exact.fields.find((field) => field.name === 'rows').match, false);
  });

  test('docx extract counts origin cells and keeps footer4 out of the body', async () => {
    const body = `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>`
      + `<w:p><w:r><w:t>Body.</w:t></w:r></w:p>`
      + `<w:tbl><w:tr>${cell('A')}${cell('B', '<w:vMerge w:val="restart"/>')}</w:tr>`
      + `<w:tr>${cell('C')}${cell('', '<w:vMerge/>')}</w:tr></w:tbl>`
      + `</w:body></w:document>`;
    const footer = `<?xml version="1.0"?><w:ftr xmlns:w="x"><w:tbl><w:tr>${cell('Licence')}</w:tr></w:tbl></w:ftr>`;
    const bytes = makeZip({ 'word/document.xml': body, 'word/footer4.xml': footer });
    const product = loadDocProduct(ROOT);
    const result = await extractDocx(product, bytes);
    eq(result.structure.tables, 1);
    eq(result.structure.rows, 2);
    eq(result.structure.cells, 3);
    eq(result.structure.rowspanSum, 4);
    eq(result.structure.nonemptyCells, 3);
    eq(result.structure.coveredEmptySlots, 1);
    eq(result.structure.footer4.tables, 1);
    eq(result.structure.footer4.rows, 1);
    eq(result.structure.footer4.cells, 1);
    const hash = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
    ok(result.units.some((unit) => unit.textSha256 === hash('A') && unit.kind === 'cell' && unit.region === 'body'));
    ok(result.units.some((unit) => unit.textSha256 === hash('Licence') && unit.region === 'footer'));
    ok(!result.units.some((unit) => unit.textSha256 === hash('')));
    ok(!result.units.some((unit) => Object.prototype.hasOwnProperty.call(unit, 'list') || unit.kind === 'list'));
    eq(result.observations.length, 1);
    eq(result.observations[0].name, 'docx-list');
    eq(result.observations[0].role, 'structure-only');
    eq(result.observations[0].notGold, true);
    eq(result.observations[0].unitsWithList, 0);
    eq(result.observations[0].bodyBlocksWithList, 0);
    eq(result.observations[0].footer4BlocksWithList, 0);
  });

  test('docx units keep optional list from the DocReader block, and kind stays heading or paragraph', async () => {
    const numbering = `<?xml version="1.0"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`
      + `<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>`
      + `<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="●"/></w:lvl>`
      + `<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="○"/></w:lvl></w:abstractNum>`
      + `<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>`
      + `<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>`
      + `</w:numbering>`;
    const rels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="custom-numbering.xml"/>`
      + `</Relationships>`;
    function para(text, numId, ilvl, style) {
      const styleXml = style ? `<w:pStyle w:val="${style}"/>` : '';
      const numXml = numId == null ? '' : `<w:numPr><w:numId w:val="${numId}"/><w:ilvl w:val="${ilvl || 0}"/></w:numPr>`;
      const pr = (styleXml || numXml) ? `<w:pPr>${styleXml}${numXml}</w:pPr>` : '';
      return `<w:p>${pr}<w:r><w:t>${text}</w:t></w:r></w:p>`;
    }
    const longTail = 'b'.repeat(1200);
    const body = `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>`
      + para('Section', 1, 0, 'Heading1')
      + para('Bullet', 2, 0)
      + para('Nested', 2, 1)
      + para('Plain.', null)
      + para('Zero', 0, 0)
      + para('Alpha. ' + longTail, 2, 0)
      + `</w:body></w:document>`;
    const footer = `<?xml version="1.0"?><w:ftr xmlns:w="x">${para('Foot', 2, 0)}</w:ftr>`;
    const files = {
      'word/document.xml': body,
      'word/footer4.xml': footer,
      'word/_rels/document.xml.rels': rels,
      'word/custom-numbering.xml': numbering,
    };
    const bytes = makeZip(files);
    const product = loadDocProduct(ROOT);
    const opened = await product.DocReader.openDocx(bytes);
    const page = await opened.textOf(1);
    const rawUnits = product.DocCore.unitsFor(1, page);
    ok(page.filter((block) => block.list).length >= 4, 'page blocks keep list');
    ok(rawUnits.length > 0 && rawUnits.every((unit) => !Object.prototype.hasOwnProperty.call(unit, 'list')));
    const result = await extractDocx(product, bytes);
    const hash = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
    const byHash = (text) => result.units.filter((unit) => unit.textSha256 === hash(text));
    const section = byHash('Section');
    eq(section.length, 1);
    eq(section[0].kind, 'heading');
    eq(section[0].region, 'body');
    eq(JSON.stringify(section[0].list), JSON.stringify({ numId: 1, ilvl: 0, fmt: 'decimal', marker: '1.' }));
    const bullet = byHash('Bullet');
    eq(bullet.length, 1);
    eq(bullet[0].kind, 'paragraph');
    eq(JSON.stringify(bullet[0].list), JSON.stringify({ numId: 2, ilvl: 0, fmt: 'bullet', marker: '●' }));
    const nested = byHash('Nested');
    eq(nested.length, 1);
    eq(nested[0].kind, 'paragraph');
    eq(JSON.stringify(nested[0].list), JSON.stringify({ numId: 2, ilvl: 1, fmt: 'bullet', marker: '○' }));
    const plain = byHash('Plain.');
    eq(plain.length, 1);
    ok(!Object.prototype.hasOwnProperty.call(plain[0], 'list'));
    const zero = byHash('Zero');
    eq(zero.length, 1);
    ok(!Object.prototype.hasOwnProperty.call(zero[0], 'list'));
    const split = byHash('Alpha.').concat(byHash(longTail));
    eq(split.length, 2);
    ok(split.every((unit) => unit.kind === 'paragraph' && unit.list && unit.list.fmt === 'bullet' && unit.list.marker === '●' && unit.list.numId === 2 && unit.list.ilvl === 0));
    const foot = byHash('Foot');
    eq(foot.length, 1);
    eq(foot[0].region, 'footer');
    eq(foot[0].kind, 'paragraph');
    eq(JSON.stringify(foot[0].list), JSON.stringify({ numId: 2, ilvl: 0, fmt: 'bullet', marker: '●' }));
    ok(!result.units.some((unit) => unit.kind === 'list'));
    const obs = result.observations[0];
    eq(obs.unitsWithList, 6);
    eq(obs.bullet, 5);
    eq(obs.decimal, 1);
    eq(obs.otherFmt, 0);
    eq(obs.bodyBlocksWithList, 4);
    eq(obs.bodyBullet, 3);
    eq(obs.bodyDecimal, 1);
    eq(obs.footer4BlocksWithList, 1);
    eq(obs.footer4Bullet, 1);
    eq(obs.footer4Decimal, 0);
    const summary = summarizeRun(
      { setVersion: 'fixture', entries: [] },
      [{
        entry: {
          id: 'mini-list',
          format: 'docx',
          sha256: 'ab',
          structureAnchors: {
            tables: 0, rows: 0, cells: 0, rowspanSum: 0, nonemptyCells: 0, coveredEmptySlots: 0,
            footer4: { tables: 0, rows: 0, cells: 0 },
          },
        },
        result,
      }],
    );
    eq(summary.officialRun, false);
    eq(summary.qualityPass, false);
    eq(summary.entries[0].observations[0].name, 'docx-list');
    eq(summary.entries[0].observations[0].unitsWithList, 6);
    eq(summary.entries[0].observations[0].notGold, true);
    ok(!Object.prototype.hasOwnProperty.call(summary.entries[0].actual, 'unitsWithList'));

    delete files['word/custom-numbering.xml'];
    delete files['word/_rels/document.xml.rels'];
    const bare = await extractDocx(product, makeZip(files));
    const bareBullet = bare.units.find((unit) => unit.textSha256 === hash('Bullet'));
    eq(bareBullet.list.fmt, 'decimal');
    eq(bareBullet.list.marker, '1.');
    eq(bareBullet.kind, 'paragraph');
    eq(bare.observations[0].bodyBullet, 0);
    eq(bare.observations[0].bodyDecimal, 4);
    eq(bare.observations[0].footer4Bullet, 0);
    eq(bare.observations[0].footer4Decimal, 1);
    eq(bare.observations[0].bullet, 0);
    eq(bare.observations[0].unitsWithList, 6);
  });

  test('a record with a blended field or a currency total is refused', () => {
    const pin = {
      gitRevision: 'a'.repeat(40),
      packageVersion: '1.23.5',
      flavor: 'global',
      platform: 'extension',
      providerId: 'not-applicable',
      model: 'not-applicable',
      promptPin: 'not-applicable',
      route: 'doc-text',
      setVersion: LP,
    };
    const quality = { status: '待测', semantic: '待测', semanticHumanReview: 0, qualityPass: false };
    const good = buildRecord({ pin, latencyMs: 1, quality });
    eq(reviewRecord(good).ok, true);
    eq(good.cost.requests, 0);
    eq(good.cost.billed, 'none');
    ok(!Object.prototype.hasOwnProperty.call(good.cost, 'usd'));
    const scored = buildRecord({ pin, latencyMs: 1, quality });
    scored.score = 1;
    eq(reviewRecord(scored).ok, false);
    const composite = buildRecord({ pin, latencyMs: 1, quality });
    composite.compositeScore = 0;
    eq(reviewRecord(composite).ok, false);
    const priced = buildRecord({ pin, latencyMs: 1, quality });
    priced.cost.usd = 0;
    eq(reviewRecord(priced).ok, false);
  });

  test('stdout from an extract run does not print a numeric result', () => {
    const log = formatExtractLog({
      setVersion: LP,
      structureMatch: false,
      docxStructureMatch: true,
      pdfStructureMatch: false,
      wallClockMs: 12,
    });
    ok(log.includes('qualityPass=false'));
    ok(log.includes('requests=0'));
    ok(log.includes('billed=none'));
    ok(!/\b(compositeScore|blendedScore|overall|score)\b\s*[:=]\s*-?\d/.test(log));
  });

  test('the runner sources do not call fetch or the translation transport', () => {
    const dir = path.join(ROOT, 'eval/baselines/runner');
    const files = [];
    const walk = (current) => {
      for (const name of fs.readdirSync(current)) {
        const abs = path.join(current, name);
        if (fs.statSync(abs).isDirectory()) walk(abs);
        else if (name.endsWith('.js')) files.push(abs);
      }
    };
    walk(dir);
    ok(files.length >= 5);
    for (const abs of files) {
      const text = fs.readFileSync(abs, 'utf8');
      ok(!/\bfetch\s*\(/.test(text), abs);
      ok(!/translation-api/.test(text), abs);
      ok(!/require\(['"]https?['"]\)/.test(text), abs);
      ok(!/https?:\/\//.test(text), abs);
    }
  });

  test('a licensed-public set that claims a quality pass is rejected', () => {
    const lp = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/baselines/frozen-sets', LP + '.json'), 'utf8'));
    eq(checkLicensedPublicSet(lp, LP + '.json').length, 0);
    const bad = JSON.parse(JSON.stringify(lp));
    bad.qualityPass = true;
    ok(checkLicensedPublicSet(bad, 'bad.json').some((item) => item.includes('qualityPass')));
    bad.qualityPass = false;
    bad.realUserFailureSet = true;
    ok(checkLicensedPublicSet(bad, 'bad.json').some((item) => item.includes('realUserFailureSet')));
  });

  test('repeatability ignores wall clock and input paths', () => {
    const a = fs.mkdtempSync(path.join(os.tmpdir(), 'bel251-a-'));
    const b = fs.mkdtempSync(path.join(os.tmpdir(), 'bel251-b-'));
    const record = {
      kind: 'licensed-public-input',
      mode: 'extract',
      runClass: 'licensed-input-pipeline',
      officialRun: false,
      qualityPass: false,
      semanticHumanReview: 0,
      realUserFailureSet: false,
      measurement: 'none',
      compositeScore: null,
      thresholds: [],
      pin: { setVersion: LP, gitRevision: 'abc' },
      quality: { status: '待测', mechanical: { structureMatch: true } },
      latency: { scope: 'extract-wall-clock', n: 1, wallClockMs: 5, note: 'extract' },
      cost: { requests: 0, billed: 'none' },
    };
    const structure = { match: true, entries: [{ id: 'docx', match: true }] };
    const units = { entries: [{ id: 'docx', units: [{ id: 'c#0', textSha256: 'aa' }] }] };
    const write = (dir, wall, inputPath) => {
      const copy = JSON.parse(JSON.stringify(record));
      copy.latency.wallClockMs = wall;
      fs.writeFileSync(path.join(dir, 'record.json'), JSON.stringify(copy));
      fs.writeFileSync(path.join(dir, 'structure-summary.json'), JSON.stringify(structure));
      fs.writeFileSync(path.join(dir, 'units.json'), JSON.stringify(units));
      fs.writeFileSync(path.join(dir, 'inputs-verified.json'), JSON.stringify({
        entries: [{ id: 'docx', format: 'docx', path: inputPath, bytes: 3, expectedSha256: 'aa', actualSha256: 'aa', match: true }],
      }));
      fs.writeFileSync(path.join(dir, 'cost.json'), JSON.stringify(copy.cost));
      fs.writeFileSync(path.join(dir, 'quality.json'), JSON.stringify(copy.quality));
    };
    write(a, 5, '/tmp/one/file.docx');
    write(b, 90, '/tmp/two/file.docx');
    const same = compareRuns(a, b);
    eq(same.match, true);
    eq(same.qualityPass, false);
    const changed = JSON.parse(fs.readFileSync(path.join(b, 'units.json'), 'utf8'));
    changed.entries[0].units[0].textSha256 = 'bb';
    fs.writeFileSync(path.join(b, 'units.json'), JSON.stringify(changed));
    const different = compareRuns(a, b);
    eq(different.match, false);
    const report = path.join(os.tmpdir(), 'bel251-repeat-' + process.pid + '.json');
    fs.rmSync(report, { force: true });
    const code = capture(() => repeatMain(['--a', a, '--b', b, '--out', report]));
    return code.then((result) => {
      eq(result.value, 1);
      ok(result.out.includes('qualityPass=false'), result.out);
      const body = JSON.parse(fs.readFileSync(report, 'utf8'));
      eq(body.match, false);
      eq(body.qualityPass, false);
      fs.rmSync(a, { recursive: true, force: true });
      fs.rmSync(b, { recursive: true, force: true });
      fs.rmSync(report, { force: true });
    });
  });
});
