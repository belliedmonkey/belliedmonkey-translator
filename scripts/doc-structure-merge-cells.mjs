// BEL-317 merge-cell probe. Separate from scripts/doc-structure-spotcheck.mjs.
// The spotcheck still owns "key cells are not concatenated" and must stay exit 0
// with last line `spotcheck ok`. This file adds the colspan assertions.
// It reads the product parser's grid. It does not treat pdfinfo's page count
// as a product denominator, and it does not claim a raw /Table name in the file bytes.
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

function fail(msg) { console.error('FAIL ' + msg); process.exitCode = 1; }
function cellsOf(table) {
  return table.rows.flatMap((r) => r.cells.map((c) => c.text));
}
function summary(table) {
  return {
    rows: table.rows.length,
    widths: table.rows.map((r) => r.cells.length),
    colspans: table.rows.map((r) => r.cells.map((c) => c.colspan || 1)),
    rowspans: table.rows.map((r) => r.cells.map((c) => c.rowspan || 1)),
  };
}

const visible = [12, 14, 15, 16, 17, 18, 19, 20, 21];
const pages = {};
for (const n of visible) {
  if (n > doc.numPages) { fail('parser has no page ' + n + ' (numPages ' + doc.numPages + ')'); continue; }
  const page = await doc.getPage(n);
  const tree = await page.getStructTree();
  const tc = await page.getTextContent({ includeMarkedContent: true });
  const blocks = DocCore.blocksFromStruct(tree, tc.items || [], n);
  pages[n] = blocks.filter((b) => b && b.kind === 'table').map(summary);
}

function tableAt(n, i) {
  const list = pages[n] || [];
  return list[i] || null;
}
function expectWidths(n, i, widths) {
  const t = tableAt(n, i);
  if (!t) { fail('page ' + n + ' table ' + i + ' missing'); return; }
  if (t.widths.join(',') !== widths) fail('page ' + n + ' table ' + i + ' widths ' + t.widths.join(',') + ' != ' + widths);
}
function expectHeaderSpans(n, spans) {
  const t = tableAt(n, 0);
  if (!t) { fail('page ' + n + ' header table missing'); return; }
  const gotSpans = (t.colspans[0] || []).join(',');
  if (gotSpans !== spans) fail('page ' + n + ' header colspans ' + gotSpans + ' != ' + spans);
  const sum = (t.colspans[0] || []).reduce((a, b) => a + b, 0);
  const data = t.widths[1];
  if (sum !== data) fail('page ' + n + ' header span sum ' + sum + ' != data columns ' + data);
  for (let r = 1; r < t.colspans.length; r++) {
    if (t.colspans[r].some((s) => s !== 1)) fail('page ' + n + ' data row ' + r + ' colspan ' + t.colspans[r].join(','));
    if (t.rowspans[r].some((s) => s !== 1)) fail('page ' + n + ' data row ' + r + ' rowspan ' + t.rowspans[r].join(','));
  }
}
function expectUniform(n, i) {
  const t = tableAt(n, i);
  if (!t) { fail('page ' + n + ' table ' + i + ' missing'); return; }
  for (const row of t.colspans) if (row.some((s) => s !== 1)) fail('page ' + n + ' table ' + i + ' gained a colspan ' + JSON.stringify(t.colspans));
  for (const row of t.rowspans) if (row.some((s) => s !== 1)) fail('page ' + n + ' table ' + i + ' gained a rowspan ' + JSON.stringify(t.rowspans));
}
function expectApart(n, i, a, b) {
  const cells = ((texts[n] || [])[i] || []).map((c) => String(c));
  const exact = (s) => cells.some((c) => c.trim() === s);
  if (!exact(a) || !exact(b)) fail('page ' + n + ' lost a separate cell ' + JSON.stringify(a) + ' or ' + JSON.stringify(b));
  if (cells.some((c) => c.includes(a) && c.includes(b) && c.trim() !== a && c.trim() !== b)) {
    fail('page ' + n + ' put ' + JSON.stringify(a) + ' and ' + JSON.stringify(b) + ' in one cell');
  }
}

const texts = {};
for (const n of visible) {
  if (n > doc.numPages) continue;
  const page = await doc.getPage(n);
  const tree = await page.getStructTree();
  const tc = await page.getTextContent({ includeMarkedContent: true });
  const blocks = DocCore.blocksFromStruct(tree, tc.items || [], n);
  texts[n] = blocks.filter((b) => b && b.kind === 'table').map((t) => cellsOf(t));
}
expectWidths(12, 0, '3,3,3,3,3,3');
expectWidths(12, 1, '2');
expectUniform(12, 0);
expectUniform(12, 1);
expectApart(12, 0, '23', '47');

expectWidths(14, 0, '3,3,3,3,3,3');
expectWidths(14, 1, '2');
expectUniform(14, 0);
expectUniform(14, 1);
expectApart(14, 0, '19', '39%');

expectWidths(15, 0, '3,3,3,3,3,3');
expectWidths(15, 1, '2');
expectUniform(15, 0);
expectUniform(15, 1);
expectApart(15, 0, '26', '57%');

expectWidths(16, 0, '7,7,7,7,7');
expectWidths(16, 1, '2');
expectUniform(16, 0);
expectUniform(16, 1);
expectApart(16, 0, '41', '87%');
expectApart(16, 0, 'How well the home is doing (47 replies)', 'What the home does well (48 replies)');

expectWidths(17, 0, '2,2,2,2,2,2,2,2,2,2');
expectUniform(17, 0);
expectApart(17, 0, 'The registered manager of a children’s home', '24');

expectWidths(18, 0, '3,5,5,5,5,5');
expectHeaderSpans(18, '1,2,2');
expectApart(18, 0, '49', '61%');

expectWidths(19, 0, '4,7,7,7,7,7,7');
expectHeaderSpans(19, '1,2,2,2');
expectApart(19, 0, '73', '90%');
if ((pages[19] || []).length !== 1) fail('page 19 table count ' + (pages[19] || []).length);

expectWidths(20, 0, '3,5,5,5,5,5,5,5');
expectHeaderSpans(20, '1,2,2');
expectApart(20, 0, '75', '93%');

expectWidths(21, 0, '3,5,5,5,5,5');
expectHeaderSpans(21, '1,2,2');
expectApart(21, 0, '8', '80%');

const report = { numPages: doc.numPages, pdfSha256: got, pages };
console.log(JSON.stringify(report, null, 2));
if (process.exitCode) process.exit(process.exitCode);
console.log('merge-cells ok');
