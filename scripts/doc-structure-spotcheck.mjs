// BEL-317 spot check. Reads the frozen Ofsted 2015 PDF from OFSTED_PDF
// (default /tmp/ofsted/Consultation_outcome_report_CHs_final.pdf) and checks
// that tagged tables stay grids. Does not score translation quality.
import fs from 'fs';
import vm from 'vm';
import { pathToFileURL } from 'url';

const pdfPath = process.env.OFSTED_PDF || '/tmp/ofsted/Consultation_outcome_report_CHs_final.pdf';
if (!fs.existsSync(pdfPath)) {
  console.error('missing PDF: ' + pdfPath);
  process.exit(2);
}
const expected = '73a7e9c0f9df3de7426e6694ced841a6217128782a096bc794d6f95e07a61022';
const { createHash } = await import('crypto');
const bytes = fs.readFileSync(pdfPath);
const got = createHash('sha256').update(bytes).digest('hex');
if (got !== expected) {
  console.error('PDF hash ' + got + ' != ' + expected);
  process.exit(2);
}

const context = { console, window: {} };
vm.createContext(context);
vm.runInContext(fs.readFileSync(new URL('../extension/learn/doc-core.js', import.meta.url), 'utf8'), context, { filename: 'doc-core.js' });
const DocCore = context.DocCore;

await import(pathToFileURL(new URL('../extension/learn/pdfjs-polyfill.mjs', import.meta.url).pathname).href);
const pdfjs = await import(pathToFileURL(new URL('../extension/vendor/pdfjs/build/pdf.mjs', import.meta.url).pathname).href);
pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(new URL('../extension/vendor/pdfjs/build/pdf.worker.mjs', import.meta.url).pathname).href;

const task = pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false });
const doc = await task.promise;
let tables = 0;
let structChars = 0;
let flatChars = 0;
const notes = [];

function walkText(blocks, into) {
  for (const b of blocks || []) {
    if (!b) continue;
    if (b.kind === 'table') {
      for (const row of b.rows || []) for (const cell of row.cells || []) {
        into.push(cell.text || '');
        walkText(cell.nested, into);
      }
    } else into.push(b.text || '');
  }
}

for (let n = 1; n <= doc.numPages; n++) {
  const page = await doc.getPage(n);
  let tree = null;
  try { tree = await page.getStructTree(); } catch (_) { tree = null; }
  const tc = await page.getTextContent({ includeMarkedContent: true });
  const items = tc.items || [];
  const blocks = DocCore.blocksFromStruct(tree, items, n);
  const grid = DocCore.hasGrid(blocks);
  if (grid) tables += DocCore.gridCounts(blocks).tables;
  const texts = [];
  walkText(grid ? blocks : [], texts);
  structChars += texts.join('').length;
  const plain = items.filter((it) => it && typeof it.str === 'string');
  const flat = DocCore.paragraphsFromTextItems(plain).map((p) => p.text).join('');
  flatChars += flat.length;
  if (n === 12 || n === 16) notes.push({ n, grid, blocks, flat });
}

function table0(blocks) {
  return (blocks || []).find((b) => b.kind === 'table');
}
function fail(msg) { console.error('FAIL ' + msg); process.exitCode = 1; }

const p16 = notes.find((x) => x.n === 16);
const p12 = notes.find((x) => x.n === 12);
const t16 = table0(p16 && p16.blocks);
const t12 = table0(p12 && p12.blocks);
if (!t16) fail('page 16 has no table');
else {
  const widths = t16.rows.map((r) => r.cells.length);
  if (t16.rows.length !== 5) fail('page 16 table 0 rows ' + t16.rows.length + ' widths ' + widths.join(','));
  if (widths[0] !== 7) fail('page 16 table 0 is not 7 columns: ' + widths.join(','));
  const cells = t16.rows.flatMap((r) => r.cells.map((c) => c.text));
  const joined = cells.join('\n');
  if (!joined.includes('How well the home is doing')) fail('page 16 missing "How well the home is doing"');
  if (!joined.includes('What the home does well')) fail('page 16 missing "What the home does well"');
  if (cells.some((c) => c.includes('41') && c.includes('87%'))) fail('page 16 put 41 and 87% in one cell');
  if (!cells.includes('41') || !cells.includes('87%')) fail('page 16 cells lost 41 or 87%: ' + JSON.stringify(cells.slice(0, 14)));
  const home = cells.find((c) => /hom/.test(c) && /after we/.test(c));
  if (home && /hom e/.test(home)) fail('page 16 joined a line as "hom e": ' + home);
  const units = DocCore.unitsFor(16, p16.blocks).filter((u) => u.kind === 'cell');
  if (units.some((u) => u.text.includes('41') && u.text.includes('87%'))) fail('page 16 unit merged 41 with 87%');
}
if (!t12) fail('page 12 has no table');
else {
  if (t12.rows.length !== 6 || t12.rows[0].cells.length !== 3) {
    fail('page 12 table 0 is ' + t12.rows.length + 'x' + (t12.rows[0] && t12.rows[0].cells.length));
  }
  const cells = t12.rows.flatMap((r) => r.cells.map((c) => c.text));
  if (cells.some((c) => c.includes('23') && c.includes('47'))) fail('page 12 put 23 and 47 in one cell');
  if (!cells.includes('23') || !cells.includes('47')) fail('page 12 cells: ' + JSON.stringify(cells));
}
if (tables !== 14) fail('tagged table count ' + tables + ' != 14');

const p19page = await doc.getPage(19);
const p19tree = await p19page.getStructTree();
const p19tc = await p19page.getTextContent({ includeMarkedContent: true });
const p19blocks = DocCore.blocksFromStruct(p19tree, p19tc.items || [], 19);
const p19table = table0(p19blocks);
const p19cells = p19table ? p19table.rows.flatMap((r) => r.cells.map((c) => c.text)) : [];
if (!p19table) fail('page 19 has no table');
else if (p19cells.some((c) => c.includes('73') && c.includes('90%'))) fail('page 19 put 73 and 90% in one cell');
else if (!p19cells.includes('73') || !p19cells.includes('90%')) fail('page 19 cells lost 73 or 90%');

console.log(JSON.stringify({
  pages: doc.numPages,
  tables,
  structChars,
  flatChars,
  p16: t16 && t16.rows.map((r) => r.cells.map((c) => c.text)),
  p12: t12 && t12.rows.map((r) => r.cells.map((c) => c.text)),
}, null, 2));
if (process.exitCode) process.exit(process.exitCode);
console.log('spotcheck ok');
