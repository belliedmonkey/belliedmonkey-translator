// test/doc-structure.test.js — BEL-317：表是格子，不是被拍扁的段落。
const { describe, test, ok, eq, deepEq, loadModule } = require('./harness');

function load() {
  const ctx = loadModule(['content/learn-model.js', 'learn/doc-core.js', 'learn/doc-reader.js'],
    { window: {}, DecompressionStream, Response, TextDecoder, TextEncoder, Blob, Uint8Array });
  return ctx;
}
const ctx = load();
const D = ctx.DocCore;
const R = ctx.DocReader;

function cell(text, pr) {
  return `<w:tc>${pr ? `<w:tcPr>${pr}</w:tcPr>` : ''}<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
}
function table(matrix, opt) {
  const o = opt || {};
  const rows = matrix.map((row, ri) => {
    const cells = row.map((spec) => {
      const text = spec && typeof spec === 'object' ? spec.text : spec;
      const pr = [];
      if (spec && spec.span) pr.push(`<w:gridSpan w:val="${spec.span}"/>`);
      if (spec && spec.vmerge) pr.push(`<w:vMerge w:val="${spec.vmerge}"/>`);
      return cell(text == null ? '' : text, pr.join(''));
    }).join('');
    const header = o.header && o.header.includes(ri) ? '<w:trPr><w:tblHeader/></w:trPr>' : '';
    return `<w:tr>${header}${cells}</w:tr>`;
  }).join('');
  return `<w:tbl><w:tblPr/>${rows}</w:tbl>`;
}
function blocksOf(xml) { return D.assignBlockIds(D.blocksFromDocumentXml(xml)); }
function cellTexts(block) {
  const out = [];
  for (const row of block.rows || []) for (const c of row.cells || []) out.push(c.text);
  return out;
}
function unitTexts(blocks) { return D.unitsFor(1, blocks).map((u) => u.text); }

describe('DocCore.blocksFromDocumentXml — 格子不拍扁', () => {
  test('Idea 4 的 5×7：两行问句和六个数字各自独立', () => {
    const header = ['Question', 'YES', '%', 'No', '%', "Don't know", '%'];
    const rows = [
      header,
      ['How well the home is doing (47 replies)', '41', '87%', '4', '9%', '2', '4%'],
      ['What the home does well (48 replies)', '30', '63%', '10', '21%', '8', '17%'],
      ['Something else', '1', '2%', '2', '4%', '3', '6%'],
      ['And a last row', '5', '10%', '6', '12%', '7', '14%'],
    ];
    const b = blocksOf(table(rows, { header: [0] }));
    eq(b.length, 1);
    eq(b[0].rows.length, 5);
    eq(b[0].rows[0].cells.length, 7);
    eq(b[0].rows[1].cells[0].text, 'How well the home is doing (47 replies)');
    eq(b[0].rows[2].cells[0].text, 'What the home does well (48 replies)');
    ok(b[0].rows[0].cells.every((c) => c.header), 'tblHeader 的行是表头');
    const units = D.unitsFor(1, b);
    eq(units.length, 35);
    ok(units.every((u) => u.kind === 'cell' && u.atomic));
    ok(!units.some((u) => u.text.includes('41') && u.text.includes('87%')));
    ok(units.some((u) => u.text === '41') && units.some((u) => u.text === '87%'));
  });

  test('Likert 6×3：同意程度和人数不在同一格', () => {
    const rows = [
      ['', 'No of YP (49)', '%'],
      ['I strongly agree', '23', '47'],
      ['I agree', '16', '33'],
      ['I neither agree nor disagree', '6', '12'],
      ['I disagree', '3', '6'],
      ['I strongly disagree', '1', '2'],
    ];
    const b = blocksOf(table(rows));
    eq(b[0].rows.length, 6);
    eq(b[0].rows[0].cells.length, 3);
    deepEq(cellTexts(b[0]), rows.flat());
    const units = unitTexts(b);
    ok(units.includes('I strongly agree') && units.includes('23') && units.includes('47'));
    ok(!units.some((u) => u.includes('23') && u.includes('47')));
  });

  test('gridSpan / vMerge：合并格不重复成第二个单元', () => {
    const xml = table([
      [{ text: 'Across', span: 2 }, 'Right'],
      [{ text: 'Down', vmerge: 'restart' }, 'B1', 'B2'],
      [{ text: '', vmerge: 'continue' }, 'C1', 'C2'],
    ]);
    const b = blocksOf(xml);
    const row0 = b[0].rows[0].cells;
    eq(row0.length, 2);
    eq(row0[0].colspan, 2);
    eq(row0[0].text, 'Across');
    const down = b[0].rows[1].cells[0];
    eq(down.text, 'Down');
    eq(down.rowspan, 2);
    eq(b[0].rows[2].cells.map((c) => c.text).join('|'), 'C1|C2');
    const texts = unitTexts(b);
    eq(texts.filter((t) => t === 'Down').length, 1);
    eq(texts.filter((t) => t === 'Across').length, 1);
    ok(!texts.includes(''));
  });

  test('嵌套表留在格子里，不写进父格的字符串', () => {
    const xml = `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>outer</w:t></w:r></w:p>`
      + `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>inner</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`
      + `</w:tc></w:tr></w:tbl>`;
    const b = blocksOf(xml);
    eq(b[0].rows[0].cells.length, 1);
    eq(b[0].rows[0].cells[0].text, 'outer');
    eq(b[0].rows[0].cells[0].nested[0].rows[0].cells[0].text, 'inner');
    deepEq(unitTexts(b).sort(), ['inner', 'outer']);
    const nodes = D.viewNodes(b, D.unitsFor(1, b));
    eq(nodes[0].rows[0].cells[0].nested.length, 1);
    eq(D.gridCounts(b).tables, 2);
  });

  test('一百行的表按行换页，格子文本不被拼起来', () => {
    const rows = Array.from({ length: 100 }, (_, i) => [`c${i}`]);
    const b = blocksOf(table(rows));
    const pages = D.paginateBlocks(b);
    ok(pages.length >= 2);
    const seen = [];
    pages.forEach((page, i) => {
      const units = D.unitsFor(i + 1, page);
      ok(units.length <= D.CAPS.PAGE_MAX_UNITS, 'page ' + (i + 1) + ' has ' + units.length);
      for (const u of units) {
        ok(/^c\d+$/.test(u.text), u.text);
        ok(u.atomic);
        seen.push(u.text);
      }
    });
    deepEq(seen, rows.map((r) => r[0]));
  });

  test('一行超过 80 格时整行留下，仍然不合并', () => {
    const row = [Array.from({ length: 90 }, (_, i) => `h${i}`)];
    const pages = D.paginateBlocks(blocksOf(table(row)));
    eq(pages.length, 1);
    const units = D.unitsFor(1, pages[0]);
    eq(units.length, 90);
    ok(units.every((u) => u.atomic && /^h\d+$/.test(u.text)));
  });

  test('纯段落的 200 段合并行为不变', () => {
    const many = D.unitsFor(1, Array.from({ length: 200 }, (_, i) => ({ text: 'p' + i })));
    eq(many.length, D.CAPS.PAGE_MAX_UNITS);
    ok(/p199$/.test(many[many.length - 1].text));
  });

  test('文本框里的自闭合 w:p 不截断后面的表', () => {
    const drawing = `<w:p w:rsidR="0034746F" w:rsidRDefault="00D20D24"><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>`
      + `<w:r><mc:AlternateContent><mc:Choice><w:drawing><w:txbxContent>`
      + `<w:p w:rsidR="00F1133F" w:rsidRDefault="00F1133F"/>`
      + `<w:p w:rsidR="00F1133F" />`
      + `<w:p><w:r><w:t>Inside the text box</w:t></w:r></w:p>`
      + `</w:txbxContent></w:drawing></mc:Choice>`
      + `<mc:Fallback><w:pict><w:txbxContent><w:p w:rsidR="00F1133F"/></w:txbxContent></w:pict></mc:Fallback>`
      + `</mc:AlternateContent></w:r></w:p>`;
    const xml = `<w:document><w:body>`
      + `<w:p><w:r><w:t>Before the drawing</w:t></w:r></w:p>`
      + drawing
      + table([['No of YP', '%'], ['23', '47'], ['', '2']])
      + `<w:p w:rsidR="002E55A9"/>`
      + `<w:p><w:r><w:t>After the table</w:t></w:r></w:p>`
      + `</w:body></w:document>`;
    const b = blocksOf(xml);
    const tables = b.filter((x) => x.kind === 'table');
    eq(tables.length, 1);
    eq(tables[0].rows.length, 3);
    eq(tables[0].rows[0].cells.length, 2);
    eq(tables[0].rows[1].cells[0].text, '23');
    eq(tables[0].rows[1].cells[1].text, '47');
    eq(tables[0].rows[2].cells.map((c) => c.text).join('|'), '|2');
    ok(b.some((x) => x.text === 'Before the drawing'));
    ok(b.some((x) => x.text === 'Inside the text box'));
    ok(b.some((x) => x.text === 'After the table'));
    const nodes = D.viewNodes(tables, D.unitsFor(1, tables));
    eq(nodes[0].type, 'table');
    eq(nodes[0].rows.length, 3);
    eq(nodes[0].rows[2].cells.length, 2);
    eq(D.gridCounts(b).tables, 1);
    eq(D.gridCounts(b).rows, 3);
    eq(D.gridCounts(b).cells, 6);
  });
});

describe('DocCore.blocksFromStruct — 同一行拼接，不同行加空格', () => {
  test('hom+e 在同一 y；that 与 we 不在同一行；数字不进同一格', () => {
    const tree = {
      role: 'Document',
      children: [{
        role: 'Table',
        children: [{
          role: 'TR',
          children: [
            { role: 'TD', children: [{ type: 'content', id: 'home' }] },
            { role: 'TD', children: [{ type: 'content', id: 'n1' }] },
            { role: 'TD', children: [{ type: 'content', id: 'n2' }] },
          ],
        }, {
          role: 'TR',
          children: [
            { role: 'TD', children: [{ type: 'content', id: 'wrapA' }, { type: 'content', id: 'wrapB' }] },
          ],
        }],
      }, {
        role: 'P',
        children: [{ type: 'content', id: 'para' }],
      }],
    };
    const mark = (id, str, y) => [
      { type: 'beginMarkedContentProps', id },
      { str, transform: [12, 0, 0, 12, 10, y] },
      { type: 'endMarkedContent' },
    ];
    const items = [
      ...mark('home', 'hom', 680.9),
      ...mark('home2', 'ignored', 1),
      { type: 'beginMarkedContentProps', id: 'home' },
      { str: 'e after we', transform: [12, 0, 0, 12, 40, 680.9] },
      { type: 'endMarkedContent' },
      ...mark('n1', '41', 680),
      ...mark('n2', '87%', 680),
      ...mark('wrapA', 'that', 707.5),
      ...mark('wrapB', 'we write', 694.2),
      ...mark('para', 'A body paragraph.', 640),
    ];
    const blocks = D.blocksFromStruct(tree, items, 16);
    eq(blocks[0].kind, 'table');
    eq(blocks[0].rows[0].cells[0].text, 'home after we');
    eq(blocks[0].rows[0].cells[0].col, 0);
    eq(blocks[0].rows[0].cells[0].colspan, 1);
    eq(blocks[0].rows[0].cells[0].rowspan, 1);
    eq(blocks[0].rows[0].cells[1].text, '41');
    eq(blocks[0].rows[0].cells[1].col, 1);
    eq(blocks[0].rows[0].cells[2].text, '87%');
    eq(blocks[0].rows[0].cells[2].col, 2);
    eq(blocks[0].rows[1].cells[0].text, 'that we write');
    eq(blocks[1].text, 'A body paragraph.');
    ok(!blocks[0].rows[0].cells.some((c) => c.text.includes('41') && c.text.includes('87%')));
    ok(blocks[0].rows[0].cells.every((c) => c.colspan === 1 && c.rowspan === 1));
    eq(blocks[0].rows[1].cells[0].colspan, 1);
    const nodes = D.viewNodes(blocks, D.unitsFor(16, blocks));
    eq(nodes[0].type, 'table');
    eq(nodes[0].rows[0].cells[1].units[0].text, '41');
    eq(nodes[1].type, 'unit');
    eq(D.gridCounts(blocks).cells, 4);
  });

  function markAt(id, str, x, y, extra) {
    const item = { str, transform: [12, 0, 0, 12, x, y], height: 12 };
    if (extra) Object.assign(item, extra);
    return [
      { type: 'beginMarkedContentProps', id },
      item,
      { type: 'endMarkedContent' },
    ];
  }
  function td(id) { return { role: 'TD', children: [{ type: 'content', id }] }; }

  test('没有能分开的列坐标时，短表头不编造 colspan', () => {
    const tree = { role: 'Table', children: [
      { role: 'TR', children: [td('a'), td('b')] },
      { role: 'TR', children: [td('c'), td('d'), td('e'), td('f')] },
    ] };
    const items = ['a', 'b', 'c', 'd', 'e', 'f'].flatMap((id) => markAt(id, id, 10, 40));
    const blocks = D.blocksFromStruct(tree, items, 1);
    ok(blocks[0].rows.every((r) => r.cells.every((c) => c.colspan === 1)));
    eq(blocks[0].rows.map((r) => r.cells.length).join(','), '2,4');
  });

  test('节点自带 colSpan / rowSpan 时照抄，不用坐标把下一行改成跨列', () => {
    const tree = { role: 'Table', children: [
      { role: 'TR', children: [
        { role: 'TD', rowSpan: 2, children: [{ type: 'content', id: 'down' }] },
        { role: 'TD', children: [{ type: 'content', id: 'b1' }] },
        { role: 'TD', children: [{ type: 'content', id: 'b2' }] },
      ] },
      { role: 'TR', children: [
        { role: 'TD', children: [{ type: 'content', id: 'c1' }] },
        { role: 'TD', children: [{ type: 'content', id: 'c2' }] },
      ] },
    ] };
    const items = [
      ...markAt('down', 'Down', 0, 100),
      ...markAt('b1', 'B1', 100, 100),
      ...markAt('b2', 'B2', 200, 100),
      ...markAt('c1', 'C1', 100, 80),
      ...markAt('c2', 'C2', 200, 80),
    ];
    const blocks = D.blocksFromStruct(tree, items, 1);
    eq(blocks[0].rows[0].cells[0].rowspan, 2);
    eq(blocks[0].rows[0].cells[0].text, 'Down');
    eq(blocks[0].rows[1].cells.map((c) => c.colspan).join(','), '1,1');
    eq(blocks[0].rows[1].cells.map((c) => c.text).join('|'), 'C1|C2');
    const spanned = { role: 'Table', children: [
      { role: 'TR', children: [
        { role: 'TD', colSpan: 2, children: [{ type: 'content', id: 'across' }] },
        { role: 'TD', children: [{ type: 'content', id: 'right' }] },
      ] },
      { role: 'TR', children: [td('x'), td('y'), td('z')] },
    ] };
    const items2 = [
      ...markAt('across', 'Across', 0, 40),
      ...markAt('right', 'Right', 0, 40),
      ...markAt('x', '1', 0, 20),
      ...markAt('y', '2', 0, 20),
      ...markAt('z', '3', 0, 20),
    ];
    const b2 = D.blocksFromStruct(spanned, items2, 1);
    eq(b2[0].rows[0].cells[0].colspan, 2);
    eq(b2[0].rows[0].cells[0].col, 0);
    eq(b2[0].rows[0].cells[1].col, 2);
    eq(b2[0].rows[0].cells.map((c) => c.text).join('|'), 'Across|Right');
    ok(b2[0].rows[1].cells.every((c) => c.colspan === 1));
  });
});

function structItems(rows) {
  const items = [];
  for (const row of rows) for (const cell of row) {
    if (cell.childless) continue;
    const runs = cell.runs || [{ text: cell.text, x: cell.x, w: cell.w, y: cell.y }];
    items.push({ type: 'beginMarkedContentProps', id: cell.id });
    for (const run of runs) {
      const item = {
        str: run.text == null ? '' : run.text,
        transform: [12, 0, 0, 12, run.x == null ? 10 : run.x, run.y == null ? 100 : run.y],
      };
      if (run.w != null) item.width = run.w;
      items.push(item);
    }
    items.push({ type: 'endMarkedContent' });
  }
  return items;
}
function structTree(rows) {
  return {
    role: 'Document',
    children: [{
      role: 'Table',
      children: [
        { role: 'THead', children: [{ role: 'TR', children: rows[0].map(structCell) }] },
        { role: 'TBody', children: rows.slice(1).map((row) => ({ role: 'TR', children: row.map(structCell) })) },
      ],
    }],
  };
}
function structCell(cell) {
  const node = { role: cell.role || 'TD' };
  if (!cell.childless) node.children = [{ type: 'content', id: cell.id }];
  if (cell.colSpan != null) node.colSpan = cell.colSpan;
  if (cell.rowSpan != null) node.rowSpan = cell.rowSpan;
  if (cell.ColSpan != null) node.ColSpan = cell.ColSpan;
  if (cell.RowSpan != null) node.RowSpan = cell.RowSpan;
  if (cell.extra) Object.assign(node, cell.extra);
  return node;
}

describe('DocCore.blocksFromStruct — 只抄结构树上的跨列跨行', () => {
  test('pdf.js 的 colSpan / rowSpan 写入格子，下一行跳过被占的列', () => {
    const rows = [
      [
        { id: 'across', text: 'Across', role: 'TH', colSpan: 2, rowSpan: 2, x: 10 },
        { id: 'yes', text: 'YES', role: 'TH', x: 200 },
      ],
      [
        { id: 'n73', text: '73', x: 200, y: 80 },
      ],
    ];
    const blocks = D.blocksFromStruct(structTree(rows), structItems(rows), 19);
    eq(blocks.length, 1);
    const row0 = blocks[0].rows[0].cells;
    eq(row0.length, 2);
    eq(row0[0].text, 'Across');
    eq(row0[0].col, 0);
    eq(row0[0].colspan, 2);
    eq(row0[0].rowspan, 2);
    eq(row0[0].header, true);
    eq(row0[1].text, 'YES');
    eq(row0[1].col, 2);
    eq(row0[1].colspan, 1);
    eq(row0[1].rowspan, 1);
    const row1 = blocks[0].rows[1].cells;
    eq(row1.length, 1);
    eq(row1[0].text, '73');
    eq(row1[0].col, 2);
    eq(row1[0].colspan, 1);
    eq(row1[0].rowspan, 1);
    eq(row1[0].header, false);
    const texts = unitTexts(blocks);
    eq(texts.filter((t) => t === 'Across').length, 1);
    eq(texts.filter((t) => t === '73').length, 1);
    ok(!texts.some((t) => t.includes('Across') && t.includes('73')));
    const nodes = D.viewNodes(blocks, D.unitsFor(19, blocks));
    eq(nodes[0].rows[0].cells[0].colspan, 2);
    eq(nodes[0].rows[0].cells[0].rowspan, 2);
    eq(nodes[0].rows[1].cells[0].colspan, 1);
    eq(nodes[0].rows[0].cells[0].id, 'p19t0r0c0');
    eq(nodes[0].rows[1].cells[0].id, 'p19t0r1c2');
  });

  test('PDF 名 ColSpan / RowSpan 同样生效', () => {
    const rows = [
      [{ id: 'g', text: 'Group', ColSpan: 3, x: 4 }],
      [
        { id: 'a', text: '73', x: 4, y: 40 },
        { id: 'b', text: '90%', x: 80, y: 40 },
        { id: 'c', text: '4', x: 120, y: 40 },
      ],
    ];
    const blocks = D.blocksFromStruct(structTree(rows), structItems(rows), 3);
    eq(blocks[0].rows[0].cells.length, 1);
    eq(blocks[0].rows[0].cells[0].colspan, 3);
    eq(blocks[0].rows[0].cells[0].col, 0);
    eq(blocks[0].rows[1].cells.map((c) => c.col).join(','), '0,1,2');
    eq(blocks[0].rows[1].cells.map((c) => c.text).join('|'), '73|90%|4');
  });

  test('表头比数据行少格、又没有 span 时不补跨列', () => {
    const header = ['Group', 'Yes', '%', 'No'].map((text, i) => ({
      id: 'h' + i, text, x: 10 + i * 40, extra: { bbox: [i, 0, i + 1, 1] },
    }));
    const data = ['How well', '73', '90%', '4', '9%', '2', '4%'].map((text, i) => ({
      id: 'd' + i, text, x: 10 + i * 30, y: 40,
      colSpan: i === 0 ? '2' : 1,
      rowSpan: i === 1 ? 2.5 : 0,
    }));
    const rows = [header, data];
    const blocks = D.blocksFromStruct(structTree(rows), structItems(rows), 19);
    eq(blocks[0].rows.map((r) => r.cells.length).join(','), '4,7');
    ok(blocks[0].rows.every((r) => r.cells.every((c) => c.colspan === 1 && c.rowspan === 1)));
    eq(blocks[0].rows[1].cells[1].text, '73');
    eq(blocks[0].rows[1].cells[2].text, '90%');
    eq(blocks[0].rows[1].cells.map((c) => c.col).join(','), '0,1,2,3,4,5,6');
    const texts = unitTexts(blocks);
    ok(texts.includes('73') && texts.includes('90%'));
    ok(!texts.some((t) => t.includes('73') && t.includes('90%')));
  });

  test('大于 256 的整数不当成跨列', () => {
    const rows = [[{ id: 'wide', text: 'Wide', colSpan: 257 }]];
    const blocks = D.blocksFromStruct(structTree(rows), structItems(rows), 1);
    eq(blocks[0].rows[0].cells.length, 1);
    eq(blocks[0].rows[0].cells[0].colspan, 1);
    eq(blocks[0].rows[0].cells[0].rowspan, 1);
  });

  test('4 格表头按几何对齐到 7 格数据行，空白跑不占列', () => {
    const header = [
      { id: 'h0', text: 'Response', x: 0, w: 20 },
      { id: 'h1', text: 'Q3', runs: [{ text: ' ', x: 15, w: 14 }, { text: 'Q3', x: 30, w: 50 }] },
      { id: 'h2', text: 'Q6', x: 90, w: 50 },
      { id: 'h3', text: 'Q9', x: 150, w: 50 },
    ];
    const data = (tag, y) => [10, 40, 70, 100, 130, 160, 190].map((x, i) => ({
      id: tag + i,
      text: i === 1 ? '73' : i === 2 ? '90%' : ('n' + i),
      x: x - 5, w: 10, y,
    }));
    const rows = [header, data('a', 40), data('b', 20)];
    const tree = structTree(rows);
    const before = JSON.stringify(tree);
    const blocks = D.blocksFromStruct(tree, structItems(rows), 19);
    eq(JSON.stringify(tree), before);
    const h = blocks[0].rows[0].cells;
    eq(h.map((c) => c.colspan).join(','), '1,2,2,2');
    eq(h.map((c) => c.col).join(','), '0,1,3,5');
    eq(blocks[0].rows[1].cells.map((c) => c.text).join('|'), 'n0|73|90%|n3|n4|n5|n6');
    eq(blocks[0].rows[1].cells.map((c) => c.colspan).join(','), '1,1,1,1,1,1,1');
    eq(blocks[0].rows[1].cells.map((c) => c.col).join(','), '0,1,2,3,4,5,6');
    const texts = unitTexts(blocks);
    ok(texts.includes('73') && texts.includes('90%'));
    ok(!texts.some((t) => t.includes('73') && t.includes('90%')));
    const nodes = D.viewNodes(blocks, D.unitsFor(19, blocks));
    eq(nodes[0].rows[0].cells.map((c) => c.colspan).join(','), '1,2,2,2');
    eq(nodes[0].rows[1].cells[1].units[0].text, '73');
    eq(nodes[0].rows[1].cells[2].units[0].text, '90%');
  });

  test('3 格表头按几何对齐到 5 格数据行', () => {
    const header = [
      { id: 'h0', text: 'Response', x: 0, w: 20 },
      { id: 'h1', text: 'Q1', x: 30, w: 50 },
      { id: 'h2', text: 'Q2', x: 90, w: 50 },
    ];
    const data = (tag, y) => [10, 40, 70, 100, 130].map((x, i) => ({
      id: tag + i, text: 'd' + i, x: x - 5, w: 10, y,
    }));
    const rows = [header, data('a', 40), data('b', 20)];
    const blocks = D.blocksFromStruct(structTree(rows), structItems(rows), 18);
    eq(blocks[0].rows[0].cells.map((c) => c.colspan).join(','), '1,2,2');
    eq(blocks[0].rows[0].cells.map((c) => c.col).join(','), '0,1,3');
    eq(blocks[0].rows[1].cells.length, 5);
    ok(blocks[0].rows[1].cells.every((c) => c.colspan === 1 && c.rowspan === 1));
    eq(blocks[0].rows[2].cells.map((c) => c.col).join(','), '0,1,2,3,4');
  });

  test('没有整数 RowSpan 时，无内容子节点的延续格并进正上方，colspan 仍按墨迹', () => {
    const header = [
      { id: 'h0', text: 'Response', x: 0, w: 20 },
      { id: 'h1', text: 'Q3', runs: [{ text: ' ', x: 15, w: 14 }, { text: 'Q3', x: 30, w: 50 }] },
      { id: 'h2', text: 'Q6', x: 90, w: 50 },
      { id: 'h3', text: 'Q9', x: 150, w: 50 },
    ];
    const sub = [{ id: 'cont', childless: true }].concat(
      ['Number', '%', 'Number', '%', 'Number', '%'].map((text, i) => ({
        id: 's' + i, text, x: 40 + i * 30, w: 20, y: 70,
      }))
    );
    const data = (tag, y) => [10, 40, 70, 100, 130, 160, 190].map((x, i) => ({
      id: tag + i,
      text: i === 1 ? '73' : i === 2 ? '90%' : ('n' + i),
      x: x - 5, w: 10, y,
    }));
    const rows = [header, sub, data('a', 40), data('b', 20)];
    const tree = structTree(rows);
    const before = JSON.stringify(tree);
    const blocks = D.blocksFromStruct(tree, structItems(rows), 19);
    eq(JSON.stringify(tree), before);
    const h = blocks[0].rows[0].cells;
    eq(h.map((c) => c.colspan).join(','), '1,2,2,2');
    eq(h.map((c) => c.col).join(','), '0,1,3,5');
    eq(h[0].text, 'Response');
    eq(h[0].rowspan, 2);
    eq(h.slice(1).every((c) => c.rowspan === 1), true);
    const row1 = blocks[0].rows[1].cells;
    eq(row1.length, 6);
    eq(row1.map((c) => c.col).join(','), '1,2,3,4,5,6');
    eq(row1.map((c) => c.text).join('|'), 'Number|%|Number|%|Number|%');
    ok(row1.every((c) => c.rowspan === 1 && c.colspan === 1));
    eq(blocks[0].rows[2].cells.map((c) => c.text).join('|'), 'n0|73|90%|n3|n4|n5|n6');
    eq(blocks[0].rows[2].cells[0].col, 0);
    eq(blocks[0].rows[2].cells[0].rowspan, 1);
    const texts = unitTexts(blocks);
    eq(texts.filter((t) => t === 'Response').length, 1);
    ok(texts.includes('73') && texts.includes('90%'));
    ok(!texts.some((t) => t.includes('73') && t.includes('90%')));
    const nodes = D.viewNodes(blocks, D.unitsFor(19, blocks));
    eq(nodes[0].rows[0].cells[0].rowspan, 2);
    eq(nodes[0].rows[0].cells.map((c) => c.colspan).join(','), '1,2,2,2');
    eq(nodes[0].rows[1].cells[0].text, 'Number');
    eq(nodes[0].rows[1].cells[0].colspan, 1);
  });

  test('3 格表头下的空延续格并成 rowspan 2，数据行不并', () => {
    const header = [
      { id: 'h0', text: 'Response', x: 0, w: 20 },
      { id: 'h1', text: 'Q1', x: 30, w: 50 },
      { id: 'h2', text: 'Q2', x: 90, w: 50 },
    ];
    const sub = [{ id: 'cont', childless: true }].concat(
      ['Number', '%', 'Number', '%'].map((text, i) => ({
        id: 's' + i, text, x: 40 + i * 30, w: 20, y: 70,
      }))
    );
    const data = (tag, y) => [10, 40, 70, 100, 130].map((x, i) => ({
      id: tag + i, text: 'd' + i, x: x - 5, w: 10, y,
    }));
    const rows = [header, sub, data('a', 40)];
    const blocks = D.blocksFromStruct(structTree(rows), structItems(rows), 18);
    eq(blocks[0].rows[0].cells.map((c) => c.colspan).join(','), '1,2,2');
    eq(blocks[0].rows[0].cells[0].rowspan, 2);
    eq(blocks[0].rows[0].cells[0].text, 'Response');
    eq(blocks[0].rows[1].cells.map((c) => c.text).join('|'), 'Number|%|Number|%');
    eq(blocks[0].rows[1].cells.map((c) => c.col).join(','), '1,2,3,4');
    eq(blocks[0].rows[2].cells.length, 5);
    eq(blocks[0].rows[2].cells[0].text, 'd0');
    eq(blocks[0].rows[2].cells[0].rowspan, 1);
  });

  test('只有空白文字的格子不并成 rowspan', () => {
    const rows = [
      [
        { id: 'h', text: 'Response', x: 0, w: 40 },
        { id: 'q', text: 'Q', x: 80, w: 20 },
      ],
      [
        { id: 'blank', text: ' ', x: 0, w: 10, y: 40 },
        { id: 'n', text: '73', x: 80, w: 10, y: 40 },
      ],
    ];
    const blocks = D.blocksFromStruct(structTree(rows), structItems(rows), 19);
    eq(blocks[0].rows[0].cells[0].rowspan, 1);
    eq(blocks[0].rows[1].cells.length, 2);
    eq(blocks[0].rows[1].cells[0].text, '');
    eq(blocks[0].rows[1].cells[0].col, 0);
    eq(blocks[0].rows[1].cells[1].text, '73');
  });

  test('连续两个无内容延续格叠成 rowspan 3', () => {
    const rows = [
      [
        { id: 'a', text: 'Response', x: 0, w: 30 },
        { id: 'b', text: 'Q', x: 60, w: 20 },
      ],
      [
        { id: 'v1', childless: true },
        { id: 'c', text: 'n', x: 60, w: 10, y: 40 },
      ],
      [
        { id: 'v2', childless: true },
        { id: 'd', text: 'm', x: 60, w: 10, y: 20 },
      ],
    ];
    const blocks = D.blocksFromStruct(structTree(rows), structItems(rows), 19);
    eq(blocks[0].rows[0].cells[0].text, 'Response');
    eq(blocks[0].rows[0].cells[0].rowspan, 3);
    eq(blocks[0].rows[0].cells[1].rowspan, 1);
    eq(blocks[0].rows[1].cells.map((c) => c.text).join('|'), 'n');
    eq(blocks[0].rows[1].cells[0].col, 1);
    eq(blocks[0].rows[2].cells.map((c) => c.text).join('|'), 'm');
    eq(blocks[0].rows[2].cells[0].col, 1);
  });

  test('表里已有整数 RowSpan 时，不再把无内容格并上去', () => {
    const rows = [
      [
        { id: 'a', text: 'Down', rowSpan: 2, x: 0, w: 20 },
        { id: 'b', text: 'B', x: 40, w: 10 },
        { id: 'c', text: 'C', x: 80, w: 10 },
      ],
      [
        { id: 'v', childless: true },
        { id: 'd', text: 'D', x: 80, w: 10, y: 40 },
      ],
      [
        { id: 'e', text: 'E', x: 0, w: 10, y: 20 },
        { id: 'f', text: 'F', x: 40, w: 10, y: 20 },
        { id: 'g', text: 'G', x: 80, w: 10, y: 20 },
      ],
    ];
    const blocks = D.blocksFromStruct(structTree(rows), structItems(rows), 4);
    eq(blocks[0].rows[0].cells[0].rowspan, 2);
    eq(blocks[0].rows[0].cells[0].text, 'Down');
    eq(blocks[0].rows[0].cells[1].rowspan, 1);
    eq(blocks[0].rows[1].cells.map((c) => c.text).join('|'), '|D');
    eq(blocks[0].rows[1].cells[0].col, 1);
    eq(blocks[0].rows[1].cells[0].rowspan, 1);
    eq(blocks[0].rows[2].cells.map((c) => c.text).join('|'), 'E|F|G');
  });

  test('真实 ColSpan 不被几何改写，也不写回节点', () => {
    const rows = [
      [
        { id: 'g', text: 'Group', ColSpan: 2, x: 0, w: 80 },
        { id: 'end', text: 'End', x: 90, w: 20 },
      ],
      [0, 1, 2, 3].map((i) => ({ id: 'a' + i, text: 'A' + i, x: 10 + i * 30 - 5, w: 10, y: 40 })),
      [0, 1, 2, 3].map((i) => ({ id: 'b' + i, text: 'B' + i, x: 10 + i * 30 - 5, w: 10, y: 20 })),
    ];
    const tree = structTree(rows);
    const before = JSON.stringify(tree);
    const blocks = D.blocksFromStruct(tree, structItems(rows), 4);
    eq(JSON.stringify(tree), before);
    eq(blocks[0].rows[0].cells[0].colspan, 2);
    eq(blocks[0].rows[0].cells[0].col, 0);
    eq(blocks[0].rows[0].cells[1].text, 'End');
    eq(blocks[0].rows[0].cells[1].col, 2);
    eq(blocks[0].rows[0].cells[1].colspan, 1);
    ok(blocks[0].rows[1].cells.every((c) => c.colspan === 1));
    eq(blocks[0].rows[1].cells.map((c) => c.col).join(','), '0,1,2,3');
  });

  test('列对不齐时不猜跨列', () => {
    const header = [
      { id: 'h0', text: 'A', x: 0, w: 50 },
      { id: 'h1', text: 'B', x: 0, w: 50 },
      { id: 'h2', text: 'C', x: 60, w: 20 },
      { id: 'h3', text: 'D', x: 90, w: 110 },
    ];
    const data = (tag, y) => [10, 40, 70, 100, 130, 160, 190].map((x, i) => ({
      id: tag + i, text: 'n' + i, x: x - 5, w: 10, y,
    }));
    const rows = [header, data('a', 40), data('b', 20)];
    const blocks = D.blocksFromStruct(structTree(rows), structItems(rows), 19);
    eq(blocks[0].rows.map((r) => r.cells.length).join(','), '4,7,7');
    ok(blocks[0].rows.every((r) => r.cells.every((c) => c.colspan === 1 && c.rowspan === 1)));
    eq(blocks[0].rows[0].cells.map((c) => c.col).join(','), '0,1,2,3');
    eq(blocks[0].rows[1].cells.map((c) => c.col).join(','), '0,1,2,3,4,5,6');
  });
});

function makeZip(files) {
  const enc = (s) => Buffer.from(s, 'utf8');
  const parts = [], central = []; let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = enc(text); const n = enc(name);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4);
    lh.writeUInt32LE(raw.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(n.length, 26);
    parts.push(lh, n, raw);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 6);
    ch.writeUInt32LE(raw.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
    central.push(ch, n);
    off += lh.length + n.length + raw.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8); eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(off, 16);
  return new Uint8Array(Buffer.concat([...parts, cd, eocd]));
}

describe('DocReader.openDocx — 页眉页脚单独成页', () => {
  test('footer4 的表不混进正文，也不丢掉', async () => {
    const body = `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>`
      + `<w:p><w:r><w:t>Body paragraph.</w:t></w:r></w:p>`
      + table([['Body cell']])
      + `</w:body></w:document>`;
    const footer = `<?xml version="1.0"?><w:ftr xmlns:w="x"><w:p><w:r><w:t>Open Government Licence</w:t></w:r></w:p>`
      + table([['Licence cell']]) + `</w:ftr>`;
    const d = await R.openDocx(makeZip({ 'word/document.xml': body, 'word/footer4.xml': footer }));
    eq(d.pages, 2);
    const p1 = await d.textOf(1);
    const p2 = await d.textOf(2);
    ok(p1.every((b) => b.region === 'body'));
    ok(!JSON.stringify(p1).includes('Licence cell'));
    ok(!JSON.stringify(p1).includes('Open Government Licence'));
    eq(p2[0].region, 'footer');
    ok(p2.some((b) => b.kind === 'table' && b.rows[0].cells[0].text === 'Licence cell'));
    const units = D.unitsFor(2, p2);
    ok(units.some((u) => u.text === 'Licence cell' && u.kind === 'cell'));
  });
});

const NUM_XML = `<?xml version="1.0"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="0">
    <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
    <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="○"/></w:lvl>
  </w:abstractNum>
  <w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="●"/></w:lvl>
  </w:abstractNum>
  <w:abstractNum w:abstractNumId="2">
    <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="&#xF0B7;"/></w:lvl>
    <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="&#xF0B7;"/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
  <w:num w:numId="3"><w:abstractNumId w:val="2"/></w:num>
  <w:num w:numId="4"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="5"/></w:lvlOverride></w:num>
</w:numbering>`;
function numPara(text, numId, ilvl) {
  const pr = numId == null ? '' : `<w:pPr><w:numPr><w:numId w:val="${numId}"/><w:ilvl w:val="${ilvl || 0}"/></w:numPr></w:pPr>`;
  return `<w:p>${pr}<w:r><w:t>${text}</w:t></w:r></w:p>`;
}

describe('DocCore DOCX numPr — BEL-343', () => {
  const body = [
    numPara('Use clear, simple design', 1, 0),
    numPara('Make sure the service works', 1, 0),
    numPara('accessibility is baked into', 1, 1),
    numPara('workarounds', 1, 1),
    numPara('Makes sure', null),
    numPara('how non-compliant', 3, 1),
    numPara('A plain sentence', null),
    numPara('Policy ask', 2, 0),
    numPara('Between', null),
    numPara('Restarted', 4, 0),
    numPara('Not a list', 0, 0),
  ].join('');

  test('decimal / bullet / ilvl 1，标记不进单元文本', () => {
    const blocks = D.blocksFromDocumentXml(`<w:document><w:body>${body}</w:body></w:document>`, NUM_XML);
    const lists = blocks.filter((b) => b.list);
    deepEq(lists.map((b) => b.list.marker), ['1.', '2.', '○', '○', '○', '●', '5.']);
    deepEq(lists.map((b) => b.list.fmt), ['decimal', 'decimal', 'bullet', 'bullet', 'bullet', 'bullet', 'decimal']);
    deepEq(lists.map((b) => b.list.ilvl), [0, 0, 1, 1, 1, 0, 0]);
    ok(blocks.some((b) => b.text === 'Makes sure' && !b.list));
    ok(blocks.some((b) => b.text === 'A plain sentence' && !b.list));
    ok(blocks.some((b) => b.text === 'Not a list' && !b.list));
    const units = D.unitsFor(1, blocks);
    ok(units.some((u) => u.text === 'Use clear, simple design'));
    ok(!units.some((u) => /^\d+\./.test(u.text) || u.text.includes('○') || u.text.includes('●')));
  });

  test('没有 numbering.xml 时 numPr 仍按 decimal 计数，不拍成普通段', () => {
    const xml = `<w:body>${numPara('One', 1, 0)}${numPara('Two', 1, 0)}</w:body>`;
    const blocks = D.blocksFromDocumentXml(xml);
    deepEq(blocks.map((b) => b.list && b.list.marker), ['1.', '2.']);
  });

  test('viewNodes 把连续列表收成树，二级挂在前一条下，中间普通段拆开', () => {
    const blocks = D.assignBlockIds(D.blocksFromDocumentXml(`<w:body>${body}</w:body>`, NUM_XML));
    const nodes = D.viewNodes(blocks, D.unitsFor(1, blocks));
    const lists = nodes.filter((n) => n.type === 'list');
    eq(lists.length, 4);
    eq(lists[0].items.length, 2);
    eq(lists[0].items[0].marker, '1.');
    eq(lists[0].items[0].children.length, 0);
    eq(lists[0].items[1].marker, '2.');
    eq(lists[0].items[1].children.length, 2);
    eq(lists[0].items[1].children[0].marker, '○');
    eq(lists[0].items[1].children[0].ilvl, 1);
    eq(lists[0].items[1].children[1].marker, '○');
    ok(nodes.some((n) => n.type === 'unit' && n.unit.text === 'Makes sure'));
    eq(lists[1].items.length, 1);
    eq(lists[1].items[0].ilvl, 1);
    eq(lists[1].items[0].marker, '○');
    eq(lists[2].items[0].marker, '●');
    eq(lists[3].items[0].marker, '5.');
    ok(lists[0].items[0].unit.text === 'Use clear, simple design');
  });

  test('openDocx 读 rels 指向的 numbering.xml', async () => {
    const rels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>`
      + `</Relationships>`;
    const doc = `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>`
      + numPara('Use clear, simple design', 1, 0)
      + numPara('Make sure the service works', 1, 0)
      + numPara('accessibility is baked into', 1, 1)
      + `</w:body></w:document>`;
    const d = await R.openDocx(makeZip({
      'word/document.xml': doc,
      'word/_rels/document.xml.rels': rels,
      'word/numbering.xml': NUM_XML,
    }));
    const page = await d.textOf(1);
    deepEq(page.map((b) => b.list && b.list.marker), ['1.', '2.', '○']);
    eq(page[2].list.ilvl, 1);
    eq(page[2].list.fmt, 'bullet');
  });
});
